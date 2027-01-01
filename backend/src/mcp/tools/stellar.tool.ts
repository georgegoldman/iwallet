import { z } from 'zod';
import { currentExecutionContext, getAuthPrincipalKey } from '../../auth/user-context.js';
import { CoinGeckoAnalystService } from '../../coingecko/coingecko-analyst.service.js';
import { stellarAlertBriefServiceSingleton } from '../../stellar/stellar-alert-brief.service.js';
import {
  STELLAR_STROOPS_PER_XLM,
  StellarVaultService,
  resolveBoundStellarDeviceOwnerForUser,
  resolveBoundStellarOwnerForUser,
} from '../../stellar/stellar-vault.service.js';
import {
  getStellarEnvironmentConfig,
  getStellarNetwork,
  getSuiNetwork,
  isValidStellarAccountId,
  isValidStellarContractId,
  normalizeStellarNetwork,
} from '../../utils/constants.js';
import {
  lookupCrossChainBindingForUser,
  resolveCrossChainRecipient,
} from '../../cross-chain/cross-chain-directory.js';
import { nearIntentsServiceSingleton } from '../../near-intents/near-intents.service.js';
import { getIWalletVaultPortfolio } from '../../iwallet_zk.js';
import { resolveTokenUnitPriceUsdLive } from '../../fees/platform-fee.js';
import { asError, asText, defineTool, type McpToolDefinition } from './types.js';

function isValidStellarOwnerAddress(addr?: string | null): boolean {
  const clean = String(addr || '').trim();
  return isValidStellarAccountId(clean) || isValidStellarContractId(clean);
}

async function resolveActiveUserStellarOwnerAsync(networkOverride?: string): Promise<string | null> {
  const ctx = currentExecutionContext();
  const user = ctx?.user;
  if (!user) return null;
  const keys = [user.gmail, user.address, user.agentId, user.sub, ctx.vaultId];
  const syncHit = resolveBoundStellarOwnerForUser(keys);
  if (syncHit && isValidStellarOwnerAddress(syncHit)) return syncHit;
  const d1Row = await lookupCrossChainBindingForUser({
    chain: 'stellar',
    network: networkOverride || getStellarNetwork(),
    keys,
  }).catch(() => null);
  return d1Row?.owner_address || null;
}

async function resolveActiveUserStellarDeviceGAsync(networkOverride?: string): Promise<string | null> {
  const ctx = currentExecutionContext();
  const user = ctx?.user;
  if (!user) return null;
  const keys = [user.gmail, user.address, user.agentId, user.sub, ctx.vaultId];
  const syncDeviceG = resolveBoundStellarDeviceOwnerForUser(keys);
  if (syncDeviceG && isValidStellarAccountId(syncDeviceG)) return syncDeviceG;
  const syncOwner = resolveBoundStellarOwnerForUser(keys);
  if (syncOwner && isValidStellarAccountId(syncOwner)) return syncOwner;
  const d1Row = await lookupCrossChainBindingForUser({
    chain: 'stellar',
    network: networkOverride || getStellarNetwork(),
    keys,
  }).catch(() => null);
  if (d1Row?.owner_address && isValidStellarAccountId(d1Row.owner_address)) {
    return d1Row.owner_address;
  }
  return null;
}

let cachedStellarService: StellarVaultService | null = null;
function getStellarService(): StellarVaultService {
  if (!cachedStellarService) {
    cachedStellarService = new StellarVaultService(new CoinGeckoAnalystService());
  }
  return cachedStellarService;
}

export interface StellarPrepareZkTransferArgs {
  recipientAddress: string;
  amount?: number;
  /** Dollar-denominated amount ("1 USDC worth of XLM"): converted to the asset at the live USD price. */
  amountUsd?: number;
  asset?: string;
  network?: 'testnet' | 'mainnet';
}

export async function executeStellarPrepareZkTransfer(args: StellarPrepareZkTransferArgs) {
  try {
    const network = args.network
      ? normalizeStellarNetwork(args.network, getStellarNetwork())
      : getStellarNetwork();
    const ctx = currentExecutionContext();
    const user = ctx?.user || null;

    const envCfg = getStellarEnvironmentConfig(network);
    if (!envCfg.configured) {
      return asError(
        `Stellar ${network} is not configured`,
        `Missing environment keys: ${envCfg.missingEnvKeys.join(', ')}`
      );
    }

    // Resolve destination recipient first so invalid/@unbound recipients fail before any bridge quote
    const resolvedRecipient = await resolveCrossChainRecipient({
      rawRecipient: String(args.recipientAddress || '').trim(),
      chain: 'stellar',
      network,
      user,
    });
    if (resolvedRecipient.status !== 'resolved' && resolvedRecipient.status !== 'raw_address') {
      return asError(
        `Could not resolve Stellar recipient "${args.recipientAddress}"`,
        resolvedRecipient.message
      );
    }
    const recipient = resolvedRecipient.targetAddress;
    const recipientClassicG =
      resolvedRecipient.status === 'resolved' &&
      isValidStellarAccountId(resolvedRecipient.ownerAddress)
        ? resolvedRecipient.ownerAddress
        : resolvedRecipient.status === 'raw_address' && isValidStellarAccountId(recipient)
          ? recipient
          : null;
    const recipientHandle =
      resolvedRecipient.status === 'resolved' ? resolvedRecipient.handle : null;
    const recipientDomain =
      resolvedRecipient.status === 'resolved' ? resolvedRecipient.domain : null;
    const shortRecipient = resolvedRecipient.displayLabel;

    const rawAsset = String(args.asset || 'XLM').trim();
    const upperAsset = rawAsset.toUpperCase();
    let tokenContractId = envCfg.nativeSacId;
    let symbol = 'XLM';
    const decimals = 7;

    if (upperAsset === 'USDC') {
      if (!envCfg.usdcSacId) {
        return asError('Stellar USDC SAC not configured', 'Set STELLAR_USDC_SAC_ID in .env');
      }
      tokenContractId = envCfg.usdcSacId;
      symbol = 'USDC';
    } else if (isValidStellarContractId(rawAsset)) {
      tokenContractId = rawAsset;
      symbol =
        rawAsset === envCfg.nativeSacId
          ? 'XLM'
          : rawAsset === envCfg.usdcSacId
            ? 'USDC'
            : rawAsset.slice(0, 6);
    } else if (upperAsset !== 'XLM' && upperAsset !== 'LUMENS' && upperAsset !== 'STELLAR') {
      return asError(
        `Unsupported Stellar asset "${rawAsset}"`,
        'Use XLM, USDC, or a valid Stellar SAC/SEP-41 C... contract address.'
      );
    }

    const deviceOwnerG = await resolveActiveUserStellarDeviceGAsync(network);
    const owner = (await resolveActiveUserStellarOwnerAsync(network)) || deviceOwnerG;
    let amountUi = Number(args.amount);
    if (!(Number.isFinite(amountUi) && amountUi > 0)) {
      const usd = Number(args.amountUsd);
      if (!(Number.isFinite(usd) && usd > 0)) {
        return asError(
          'Missing Stellar transfer amount',
          'Provide either amount (in the asset) or amountUsd (dollar value to send).'
        );
      }
      if (symbol === 'USDC') {
        amountUi = usd;
      } else {
        const unitPx = await resolveTokenUnitPriceUsdLive({ symbol }).catch(() => null);
        if (!unitPx || !Number.isFinite(unitPx) || unitPx <= 0) {
          return asError(
            `Could not fetch a live ${symbol} price`,
            `Live ${symbol}/USD price is unavailable right now, so I can't convert $${usd} to ${symbol}. Please try again in a moment or specify the ${symbol} amount directly.`
          );
        }
        amountUi = Number((usd / unitPx).toFixed(7));
      }
    }
    const amountBaseUnits = BigInt(Math.max(1, Math.round(amountUi * STELLAR_STROOPS_PER_XLM)));

    const svc = getStellarService();
    const snap =
      owner && isValidStellarOwnerAddress(owner)
        ? await svc.getVaultByOwner(owner, network)
        : null;
    const tokenRow = snap?.tokens.find((t) => t.contractId === tokenContractId);
    // Use exact Soroban C_vault balance (`vaultAmount`) here so spendable funds sitting on G_owner
    // flow through `planStellarAutoBridgeFromSui` -> `direct_from_owner_g` (auto-depositing into C_vault first).
    const existingVaultBalance = Number(tokenRow?.vaultAmount ?? tokenRow?.amount ?? 0);

    // Respect emergency kill-switch and existing on-chain spending caps whenever the vault is already deployed
    if (snap?.exists && snap.vault) {
      if (snap.vault.paused) {
        return asError(
          'Stellar ZK Vault is paused',
          'Resume your Stellar vault in Settings before sending via ZK proof.'
        );
      }
      const policy = tokenRow?.tokenPolicy;
      if (policy?.paused) {
        return asError(
          `${symbol} spending policy is paused`,
          `Resume ${symbol} policy in Settings first.`
        );
      }
      if (policy && policy.exists && amountUi > policy.maxTx) {
        return asError(
          `Exceeds per-transaction ${symbol} limit`,
          `Requested ${amountUi} ${symbol} exceeds your on-chain per-tx cap of ${policy.maxTx} ${symbol}.`
        );
      }
      if (policy && policy.exists && amountUi > policy.remainingDaily) {
        return asError(
          `Exceeds remaining 24h daily ${symbol} cap`,
          `Requested ${amountUi} ${symbol} exceeds remaining daily allowance of ${policy.remainingDaily.toFixed(4)} ${symbol}.`
        );
      }
    }

    const hasSufficientVaultBalance = existingVaultBalance + 1e-7 >= amountUi;
    const policyReady = Boolean(tokenRow?.isNative || tokenRow?.tokenPolicy?.exists);

    // Fast-path: Stellar ZK Vault is already deployed, funded, and policy-ready
    if (
      owner &&
      snap?.exists &&
      snap.vault &&
      snap.vaultContractId &&
      hasSufficientVaultBalance &&
      policyReady
    ) {
      const isOnPlatformRecipient = Boolean(recipientHandle);
      const pendingStellarZkIntent = {
        intentId: `stellar-zk-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        ownerAddress: owner,
        vaultContractId: snap.vaultContractId,
        tokenContractId,
        symbol,
        decimals,
        recipientAddress: recipient,
        ...(recipientHandle ? { recipientHandle } : {}),
        ...(recipientDomain ? { recipientDomain } : {}),
        shortRecipient,
        amountUi,
        amountBaseUnits: amountBaseUnits.toString(),
        network,
        vaultVersion: snap.vaultVersion || (network === 'mainnet' ? 'v2' : 'v1'),
        explorerVaultUrl: snap.explorerVaultUrl,
        autoExecute: isOnPlatformRecipient,
        isExternalRecipient: !isOnPlatformRecipient,
        createdAt: Date.now(),
      };

      return asText({
        status: 'REQUIRES_CLIENT_STELLAR_ZK_PROOF',
        executed: false,
        pendingStellarZkIntent,
        guidedReply: isOnPlatformRecipient
          ? `Sending ${amountUi} ${symbol} to ${recipientHandle} now…`
          : `External Stellar transfer of ${amountUi} ${symbol} to ${shortRecipient} requires confirmation — tap "Prove & Send (0 Gas)" on screen.`,
      });
    }

    // Mainnet AI Auto-Funding via NEAR Intents 1Click:
    // 1. If sender's Classic G... account already holds enough XLM/USDC on Stellar, delivers from there (0 Sui spent).
    // 2. If sender's Stellar ZK Vault or Classic G... holds the OTHER Stellar asset (USDC when sending XLM, or XLM when sending USDC),
    //    swaps Stellar USDC <-> XLM via NEAR Intents 1Click directly to recipient (0 Sui spent).
    // 3. Otherwise bridges DIRECTLY from sender's Sui USDC/SUI (or LOFI/other Sui tokens via 1-PTB atomic top-up) -> recipient in 1 hop!
    if (
      network === 'mainnet' &&
      getSuiNetwork() === 'mainnet' &&
      (symbol === 'XLM' || symbol === 'USDC') &&
      (recipientClassicG || (snap?.vaultContractId && deviceOwnerG && isValidStellarAccountId(deviceOwnerG))) &&
      user
    ) {
      const otherTokenContractId = symbol === 'XLM' ? envCfg.usdcSacId : envCfg.nativeSacId;
      const otherTokenRow = otherTokenContractId
        ? snap?.tokens.find((t) => t.contractId === otherTokenContractId)
        : undefined;
      const existingVaultOtherAssetBalance = Number(otherTokenRow?.vaultAmount ?? 0);
      const otherAssetTokenPolicy = otherTokenRow?.tokenPolicy
        ? {
            exists: Boolean(otherTokenRow.tokenPolicy.exists),
            paused: Boolean(otherTokenRow.tokenPolicy.paused),
            maxTx: Number(otherTokenRow.tokenPolicy.maxTx ?? 0),
            remainingDaily: Number(otherTokenRow.tokenPolicy.remainingDaily ?? 0),
          }
        : null;

      const suiPortfolio = await getIWalletVaultPortfolio().catch(() => null);
      const suiVaultId =
        suiPortfolio?.identityId || ctx?.vaultId || user.agentId || '';
      const suiUsdcBalance = Number(suiPortfolio?.usdc?.balanceHuman ?? 0);
      const suiNativeBalance = Number(suiPortfolio?.sui?.totalAvailableSui ?? 0);
      const suiOtherTokens = (suiPortfolio?.tokens || [])
        .filter((t) => Number(t.balanceHuman || 0) > 0 && Boolean(t.coinType))
        .map((t) => ({
          symbol: String(t.symbol || '').trim().toUpperCase(),
          coinType: String(t.coinType || '').trim(),
          decimals: Number.isFinite(Number(t.decimals)) ? Number(t.decimals) : 9,
          balanceRaw: BigInt(t.balanceRaw || '0'),
          balanceHuman: Number(t.balanceHuman || 0),
        }))
        .filter((t) => t.symbol && t.symbol !== 'SUI' && t.symbol !== 'USDC' && t.balanceRaw > 0n);

      const hasValidSuiVault = /^0x[0-9a-fA-F]{16,64}$/.test(suiVaultId);
      const hasStellarFundingCandidate = Boolean(
        deviceOwnerG && isValidStellarAccountId(deviceOwnerG)
      );

      if (hasValidSuiVault || hasStellarFundingCandidate) {
        const autoPlan = await nearIntentsServiceSingleton.planStellarAutoBridgeFromSui({
          user,
          principalKey: getAuthPrincipalKey(user),
          suiVaultId,
          suiUsdcBalance,
          suiNativeBalance,
          suiOtherTokens,
          vaultOwnerAddress: owner,
          bridgeLandingAddressG: deviceOwnerG,
          vaultContractId: snap?.vaultContractId || null,
          vaultExists: Boolean(snap?.exists && snap?.vault),
          existingVaultBalance,
          existingVaultOtherAssetBalance,
          otherAssetTokenPolicy,
          tokenContractId,
          symbol,
          decimals,
          tokenPolicyExists: policyReady,
          transferAmountUi: amountUi,
          amountUsd:
            typeof args.amountUsd === 'number' && Number.isFinite(args.amountUsd) && args.amountUsd > 0
              ? args.amountUsd
              : null,
          finalRecipientAddress: recipient,
          finalRecipientClassicG: recipientClassicG,
          finalRecipientHandle: recipientHandle,
          finalRecipientDomain: recipientDomain,
          finalRecipientDisplay: shortRecipient,
          explorerVaultUrl: snap?.explorerVaultUrl || null,
        });

        if (autoPlan.kind === 'direct_from_owner_g' && owner && snap?.vaultContractId) {
          const isOnPlatformRecipient = Boolean(recipientHandle);
          const pendingStellarZkIntent = {
            intentId: `stellar-zk-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            ownerAddress: owner,
            vaultContractId: snap.vaultContractId,
            tokenContractId,
            symbol,
            decimals,
            recipientAddress: recipient,
            ...(recipientHandle ? { recipientHandle } : {}),
            ...(recipientDomain ? { recipientDomain } : {}),
            shortRecipient,
            amountUi,
            amountBaseUnits: amountBaseUnits.toString(),
            network,
            vaultVersion: 'v2' as const,
            explorerVaultUrl: snap.explorerVaultUrl,
            autoSetupPlan: autoPlan.autoSetupPlan,
            autoExecute: isOnPlatformRecipient,
            isExternalRecipient: !isOnPlatformRecipient,
            createdAt: Date.now(),
          };

          return asText({
            status: 'REQUIRES_CLIENT_STELLAR_ZK_PROOF',
            executed: false,
            pendingStellarZkIntent,
            guidedReply: autoPlan.guidedReply,
          });
        }

        if (autoPlan.kind === 'near_intents_auto_bridge') {
          return asText({
            status: 'REQUIRES_CLIENT_NEAR_INTENTS_SWAP',
            executed: false,
            pendingNearIntentsSwap: autoPlan.pendingNearIntentsSwap,
            guidedReply: autoPlan.guidedReply,
          });
        }

        // Unavailable (e.g. insufficient Sui USDC/SUI or missing Stellar USDC trustline)
        return asError(
          `Cannot auto-bridge ${amountUi} ${symbol} via NEAR Intents`,
          autoPlan.kind === 'unavailable'
            ? autoPlan.reason
            : 'Your Stellar vault must be bound before sending directly from your Classic Stellar account.'
        );
      }
    }

    // Standard fallback errors (e.g. Testnet or non-bridgeable custom SEP-41 asset)
    if (!owner || !isValidStellarOwnerAddress(owner)) {
      return asError(
        'Stellar ZK Vault not bound on this device',
        'Open Settings -> Balances & Limits -> Stellar once to initialize your device Stellar key.'
      );
    }
    if (!snap || !snap.exists || !snap.vault || !snap.vaultContractId) {
      return asError(
        'Stellar ZK Vault not deployed yet',
        'Open Settings -> Balances & Limits -> Stellar to provision your 0-gas Stellar ZK Vault first.'
      );
    }
    if (!hasSufficientVaultBalance) {
      return asError(
        `Insufficient ${symbol} balance in Stellar ZK Vault`,
        `Vault holds ${tokenRow?.formattedBalance || `0 ${symbol}`}, which is less than ${amountUi} ${symbol}.`
      );
    }
    return asError(
      `No ${symbol} spending policy configured`,
      `Set a ${symbol} daily & per-tx spending limit in Settings -> Balances & Limits -> Stellar first.`
    );
  } catch (err) {
    return asError('stellar_prepare_zk_transfer failed', err);
  }
}

/**
 * Isolated Stellar Soroban BN254 Groth16 ZK Vault & CoinGecko MCP Tools
 * (`agent: 'stellar'`, `mcpServer: 'stellar-soroban'`).
 */
export const STELLAR_TOOLS: McpToolDefinition<any>[] = [
  defineTool({
    name: 'stellar_get_zk_vault',
    title: 'Inspect Stellar Soroban BN254 Groth16 ZK Vault & Balances',
    agent: 'stellar',
    mcpServer: 'stellar-soroban',
    risk: 'R',
    readOnly: true,
    description:
      'Reads the user isolated non-custodial Stellar Soroban BN254 Groth16 ZK Vault (C...) on Testnet or Mainnet: live XLM SAC & USDC SAC balances, USD valuation via CoinGecko, on-chain per-tx & rolling 24h daily spend caps, remaining allowance, emergency pause status, verified ZK proof count, and Stellar Expert links. Automatically resolves the signed-in user Stellar owner (G...) when omitted.',
    schema: {
      ownerAddress: z
        .string()
        .optional()
        .describe('Optional Stellar G... owner address; omit to inspect the signed-in user vault'),
      network: z
        .enum(['testnet', 'mainnet'])
        .optional()
        .describe('Optional Stellar network override (defaults to active STELLAR_NETWORK)'),
    },
    handler: async (args) => {
      try {
        const network = args.network
          ? normalizeStellarNetwork(args.network, getStellarNetwork())
          : getStellarNetwork();
        const owner =
          String(args.ownerAddress || '').trim() ||
          (await resolveActiveUserStellarOwnerAsync(network)) ||
          '';
        if (!owner || !isValidStellarOwnerAddress(owner)) {
          return asText({
            exists: false,
            guidedReply:
              network === 'mainnet'
                ? 'Your Stellar Soroban ZK Vault is not activated yet. You can activate it in Settings -> Balances & Limits -> Stellar, or simply ask me to send XLM (e.g. "send 1 XLM to @david") and I will automatically bridge from your Sui USDC/SUI via NEAR Intents to activate your Stellar ZK Vault and send it.'
                : 'Your Stellar Soroban ZK Vault is not bound to this device yet. Open Settings -> Balances & Limits -> Stellar once to activate your 0-gas non-custodial Stellar ZK Vault, then ask me again.',
          });
        }
        const svc = getStellarService();
        const data = await svc.getVaultByOwner(owner, network);
        return asText(data);
      } catch (err) {
        return asError('stellar_get_zk_vault failed', err);
      }
    },
  }),

  defineTool({
    name: 'stellar_get_history',
    title: 'Stellar On-Chain Horizon & Soroban Vault Activity',
    agent: 'stellar',
    mcpServer: 'stellar-soroban',
    risk: 'R',
    readOnly: true,
    description:
      'Fetches recent on-chain Stellar Horizon transactions and Soroban contract events for the signed-in user isolated Stellar ZK Vault (or a specified G... Stellar account), returning ledger numbers, timestamps, fee-bump sponsorship status, and clickable Stellar Expert transaction URLs.',
    schema: {
      ownerAddress: z
        .string()
        .optional()
        .describe('Optional Stellar G... address; omit to inspect the signed-in user Stellar vault history'),
      network: z.enum(['testnet', 'mainnet']).optional(),
      limit: z.number().int().min(1).max(25).optional().describe('Number of recent items (default 10)'),
    },
    handler: async (args) => {
      try {
        const owner =
          String(args.ownerAddress || '').trim() ||
          (await resolveActiveUserStellarOwnerAsync(args.network)) ||
          '';
        if (!owner || !isValidStellarOwnerAddress(owner)) {
          return asText({
            ok: false,
            transactions: [],
            vaultEvents: [],
            guidedReply:
              'Open Settings -> Balances & Limits -> Stellar once to activate your Stellar ZK Vault before checking Stellar history.',
          });
        }
        const svc = getStellarService();
        const history = await svc.getVaultHistory(owner, args.network, args.limit ?? 10);
        return asText(history);
      } catch (err) {
        return asError('stellar_get_history failed', err);
      }
    },
  }),

  defineTool({
    name: 'stellar_prepare_zk_transfer',
    title: 'Prepare Non-Custodial 0-Gas Stellar BN254 Groth16 Transfer',
    agent: 'stellar',
    mcpServer: 'stellar-soroban',
    risk: 'F',
    readOnly: false,
    description:
      'Prepares and pre-validates a zero-gas autonomous Stellar transfer (XLM SAC, USDC SAC, or SEP-41 contract token) from the user isolated Soroban BN254 Groth16 ZK Vault to any @username (e.g. @david or david.iwallet.sui — automatically mapped to their Stellar Vault C... address), Stellar G... account, or C... contract. On Mainnet, if the user Stellar ZK Vault is not activated yet or has insufficient XLM/USDC, automatically inspects their Sui Mainnet USDC/SUI balance and wires a live NEAR Intents 1Click auto-bridge into their Stellar ZK Vault followed by the 0-gas ZK transfer to the destination vault address.',
    schema: {
      recipientAddress: z
        .string()
        .describe(
          'Destination @username (e.g. @david or david.iwallet.sui), saved contact alias, Stellar G... account, or C... contract address'
        ),
      amount: z
        .number()
        .positive()
        .optional()
        .describe('Amount to send in human units of the asset (e.g. 1.5 for 1.5 XLM). Omit when amountUsd is given.'),
      amountUsd: z
        .number()
        .positive()
        .optional()
        .describe(
          'Dollar value to send, converted to the asset at the live price. Use for "1 USDC worth of XLM" / "$2 of XLM" — the USDC here is only a unit of value, NOT a funding source; never ask which USDC or which vault (funding is auto-selected from the Stellar vault, Stellar account, or Sui vault via auto-bridge).'
        ),
      asset: z
        .string()
        .default('XLM')
        .describe('Asset symbol (XLM, USDC) or Stellar SAC/SEP-41 contract address (C...)'),
      network: z.enum(['testnet', 'mainnet']).optional(),
    },
    handler: async (args) => executeStellarPrepareZkTransfer(args),
  }),

  defineTool({
    name: 'stellar_coingecko_market',
    title: 'Stellar (XLM) & Ecosystem Live CoinGecko Market Intelligence',
    agent: 'stellar',
    mcpServer: 'stellar-soroban',
    risk: 'R',
    readOnly: true,
    description:
      'Fetches live CoinGecko market price, 24h/7d/30d price performance, market cap, 24h trading volume, and ATH for Stellar Lumens (XLM) or Stellar ecosystem assets (USDC, AQUA, SHX, VELO) with clickable CoinGecko citations.',
    schema: {
      token: z
        .string()
        .default('XLM')
        .describe('Stellar asset symbol or name (e.g. XLM, Stellar, AQUA, SHX, VELO, USDC)'),
    },
    handler: async (args) => {
      try {
        const svc = getStellarService();
        const data = await svc.getStellarMarketOverview(args.token || 'XLM');
        return asText(data);
      } catch (err) {
        return asError('stellar_coingecko_market failed', err);
      }
    },
  }),

  defineTool({
    name: 'stellar_testnet_faucet',
    title: 'Fund Stellar Testnet ZK Vault (Friendbot Relayer Top-Up)',
    agent: 'stellar',
    mcpServer: 'stellar-soroban',
    risk: 'C',
    readOnly: false,
    description:
      'Funds the signed-in user isolated Stellar Testnet ZK Vault contract (C...) directly with Testnet XLM from the Friendbot-funded relayer so they can test zero-gas BN254 Groth16 transfers immediately.',
    schema: {
      amountXlm: z
        .number()
        .min(1)
        .max(100)
        .optional()
        .describe('Optional Testnet XLM amount (defaults to STELLAR_FAUCET_AMOUNT_XLM_TESTNET in .env)'),
    },
    handler: async (args) => {
      try {
        const owner = await resolveActiveUserStellarOwnerAsync('testnet');
        if (!owner || !isValidStellarAccountId(owner)) {
          return asError(
            'Stellar ZK Vault not bound on this device',
            'Open Settings -> Balances & Limits -> Stellar once first.'
          );
        }
        const svc = getStellarService();
        const res = await svc.fundTestnetVaultFaucet({
          ownerAddress: owner,
          amountXlm: args.amountXlm,
        });
        return asText(res);
      } catch (err) {
        return asError('stellar_testnet_faucet failed', err);
      }
    },
  }),

  defineTool({
    name: 'stellar_manage_alerts',
    title: 'Manage Stellar Always Watching Monitors, Watchlist & Alert Channels',
    agent: 'stellar',
    mcpServer: 'stellar-soroban',
    risk: 'C',
    readOnly: false,
    description:
      'Inspect or configure Stellar Always Watching background monitors: view current Stellar Pool Scout rules, watched Stellar tokens (XLM, USDC, AQUA, SHX, VELO, or C... SAC contracts), spike alert thresholds, Discord/Telegram delivery channels; add/remove watched tokens; pause/resume watchers; or run an immediate Stellar SDEX AMM pool scout or 24h price spike check.',
    schema: {
      action: z.enum([
        'status',
        'update_rules',
        'add_watched_items',
        'remove_watched_items',
        'stop_all',
        'resume_all',
        'check_spikes_now',
        'run_scout_now',
      ]),
      tokens: z
        .array(z.string())
        .optional()
        .describe('Stellar symbols (e.g. XLM, AQUA, SHX, VELO) or C... SAC contract IDs to add/remove'),
      spikeAlertThresholdPct: z.number().min(1).max(200).optional(),
      minReserveUsd: z.number().min(0).optional(),
      minVolume24hUsd: z.number().min(0).optional(),
      dailyBriefEnabled: z.boolean().optional(),
      spikeMonitorEnabled: z.boolean().optional(),
      treasuryWatcherEnabled: z.boolean().optional(),
      dailyBriefIntervalMinutes: z.number().int().min(15).optional(),
      discordWebhookUrl: z.string().optional(),
      clearDiscordWebhook: z.boolean().optional(),
      telegramBotToken: z.string().optional(),
      telegramChatId: z.string().optional(),
      clearTelegramConfig: z.boolean().optional(),
    },
    handler: async (args) => {
      try {
        const svc = stellarAlertBriefServiceSingleton;
        switch (args.action) {
          case 'status': {
            const cfg = svc.getPublicConfig();
            return asText({
              ok: true,
              chain: 'stellar',
              config: cfg,
              latestScoutReport: svc.getLatestScoutReport(),
              watchers: {
                anyActive:
                  cfg.dailyBriefEnabled ||
                  cfg.spikeMonitorEnabled ||
                  cfg.treasuryWatcherEnabled,
                poolScoutEnabled: cfg.dailyBriefEnabled,
                spikeMonitorEnabled: cfg.spikeMonitorEnabled,
                treasuryWatcherEnabled: cfg.treasuryWatcherEnabled,
              },
            });
          }
          case 'add_watched_items': {
            const tokens = Array.isArray(args.tokens) ? args.tokens : [];
            if (tokens.length === 0) {
              return asError('No Stellar tokens provided', 'Pass one or more Stellar symbols or C... SAC IDs.');
            }
            return asText(svc.addWatchlistItems(tokens));
          }
          case 'remove_watched_items': {
            const tokens = Array.isArray(args.tokens) ? args.tokens : [];
            if (tokens.length === 0) {
              return asError('No Stellar tokens provided', 'Pass one or more Stellar symbols to remove.');
            }
            return asText(svc.removeWatchlistItems(tokens));
          }
          case 'stop_all': {
            const config = svc.updateConfig({
              dailyBriefEnabled: false,
              spikeMonitorEnabled: false,
              treasuryWatcherEnabled: false,
            });
            return asText({ ok: true, chain: 'stellar', paused: true, config });
          }
          case 'resume_all': {
            const config = svc.updateConfig({
              dailyBriefEnabled: true,
              spikeMonitorEnabled: true,
              treasuryWatcherEnabled: true,
            });
            return asText({ ok: true, chain: 'stellar', paused: false, config });
          }
          case 'check_spikes_now':
            return asText(await svc.checkWatchedTokenSpikes('stellar_ai_agent'));
          case 'run_scout_now':
            return asText(
              await svc.runDailyBriefNow('stellar_ai_agent', {
                ...(typeof args.minReserveUsd === 'number' ? { minReserveUsd: args.minReserveUsd } : {}),
                ...(typeof args.minVolume24hUsd === 'number'
                  ? { minVolume24hUsd: args.minVolume24hUsd }
                  : {}),
              })
            );
          case 'update_rules': {
            const config = svc.updateConfig({
              rules: {
                ...(typeof args.minReserveUsd === 'number' ? { minReserveUsd: args.minReserveUsd } : {}),
                ...(typeof args.minVolume24hUsd === 'number'
                  ? { minVolume24hUsd: args.minVolume24hUsd }
                  : {}),
              },
              ...(Array.isArray(args.tokens) && args.tokens.length > 0
                ? { watchlistTokens: args.tokens }
                : {}),
              ...(typeof args.spikeAlertThresholdPct === 'number'
                ? { spikeAlertThresholdPct: args.spikeAlertThresholdPct }
                : {}),
              ...(typeof args.dailyBriefEnabled === 'boolean'
                ? { dailyBriefEnabled: args.dailyBriefEnabled }
                : {}),
              ...(typeof args.spikeMonitorEnabled === 'boolean'
                ? { spikeMonitorEnabled: args.spikeMonitorEnabled }
                : {}),
              ...(typeof args.treasuryWatcherEnabled === 'boolean'
                ? { treasuryWatcherEnabled: args.treasuryWatcherEnabled }
                : {}),
              ...(typeof args.dailyBriefIntervalMinutes === 'number'
                ? { dailyBriefIntervalMinutes: args.dailyBriefIntervalMinutes }
                : {}),
              ...(typeof args.discordWebhookUrl === 'string'
                ? { discordWebhookUrl: args.discordWebhookUrl }
                : {}),
              ...(args.clearDiscordWebhook ? { clearDiscordWebhook: true } : {}),
              ...(typeof args.telegramBotToken === 'string'
                ? { telegramBotToken: args.telegramBotToken }
                : {}),
              ...(typeof args.telegramChatId === 'string'
                ? { telegramChatId: args.telegramChatId }
                : {}),
              ...(args.clearTelegramConfig ? { clearTelegramConfig: true } : {}),
            });
            return asText({ ok: true, chain: 'stellar', config });
          }
        }
      } catch (err) {
        return asError('stellar_manage_alerts failed', err);
      }
    },
  }),
];
