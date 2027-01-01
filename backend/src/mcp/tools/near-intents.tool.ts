import { z } from 'zod';
import { currentExecutionContext, getAuthPrincipalKey } from '../../auth/user-context.js';
import {
  nearIntentsServiceSingleton,
  normalizeNearIntentsChain,
} from '../../near-intents/near-intents.service.js';
import {
  StellarVaultService,
  resolveBoundStellarDeviceOwnerForUser,
  resolveBoundStellarOwnerForUser,
} from '../../stellar/stellar-vault.service.js';
import { CoinGeckoAnalystService } from '../../coingecko/coingecko-analyst.service.js';
import {
  lookupCrossChainBindingForUser,
  resolveCrossChainRecipient,
} from '../../cross-chain/cross-chain-directory.js';
import {
  SUI_USDC_MAINNET_TYPE,
  getStellarEnvironmentConfig,
  getStellarNetwork,
  getSuiNetwork,
  isValidStellarAccountId,
  isValidStellarContractId,
} from '../../utils/constants.js';
import { getIWalletVaultPortfolio } from '../../iwallet_zk.js';
import { spotProtocolRouterSingleton } from '../../router/spot-router.service.js';
import { resolveTransferRecipient } from '../../suins_match.js';
import { asError, asText, defineTool, type McpToolDefinition } from './types.js';

let cachedNearIntentsStellarSvc: StellarVaultService | null = null;
function getStellarSvcForNearIntents(): StellarVaultService {
  if (!cachedNearIntentsStellarSvc) {
    cachedNearIntentsStellarSvc = new StellarVaultService(new CoinGeckoAnalystService());
  }
  return cachedNearIntentsStellarSvc;
}

/**
 * NEAR Intents (1Click Cross-Chain Swap API) MCP Tools (`agent: 'wallet'`, `mcpServer: 'wallet-kiosk-launch'`).
 * Enables non-custodial cross-chain swaps across 39+ blockchains including Sui, Stellar, Solana,
 * Ethereum, Base, Arbitrum, Optimism, BSC, Polygon, Bitcoin, and NEAR.
 */
export const NEAR_INTENTS_TOOLS: McpToolDefinition<any>[] = [
  defineTool({
    name: 'near_intents_list_tokens',
    title: 'List Supported NEAR Intents Cross-Chain Tokens & Chains',
    agent: 'wallet',
    mcpServer: 'wallet-kiosk-launch',
    risk: 'R',
    readOnly: true,
    description:
      'Queries the live unified cross-chain token registry (250+ assets across 39 blockchains including Sui + Sui DEX tokens like LOFI/DEEP/WAL/BLUB, Stellar + Stellar SDEX tokens like AQUA/SHX, Solana, Base, Ethereum, Arbitrum, Optimism, Polygon, BNB, Bitcoin, Cardano, TON, TRON, XRP, DOGE, Aptos, Litecoin, Zcash, Starknet, Monad, Berachain & NEAR) to inspect supported symbols, chains, decimals, and live USD prices.',
    schema: {
      chain: z
        .string()
        .optional()
        .describe('Optional chain filter (e.g. sui, stellar, sol, eth, base, arb, btc, ton, xrp, doge, near)'),
      query: z
        .string()
        .optional()
        .describe('Optional symbol or chain search string (e.g. USDC, XLM, LOFI, AQUA, SHX, TON, XRP, DOGE, SOL)'),
    },
    handler: async (args) => {
      try {
        const tokens = await nearIntentsServiceSingleton.getUnifiedTokens({
          chain: args.chain,
          query: args.query,
        });
        const chains = Array.from(new Set(tokens.map((t) => t.blockchain))).sort();
        return asText({
          ok: true,
          provider: 'NEAR Intents 1Click + Sui DEX + Stellar SDEX',
          totalMatches: tokens.length,
          chains,
          tokens: tokens.slice(0, 40).map((t) => ({
            symbol: t.symbol,
            blockchain: t.blockchain,
            assetId: t.assetId,
            decimals: t.decimals,
            priceUsd: t.price,
            viaDexFallback: Boolean(t.viaDexFallback),
          })),
        });
      } catch (err) {
        return asError('near_intents_list_tokens failed', err);
      }
    },
  }),

  defineTool({
    name: 'near_intents_quote_swap',
    title: 'Get Live Cross-Chain Swap Quote via NEAR Intents 1Click',
    agent: 'wallet',
    mcpServer: 'wallet-kiosk-launch',
    risk: 'R',
    readOnly: true,
    description:
      'Fetches a live non-binding cross-chain swap quote (dry run) via NEAR Intents 1Click between ANY two supported blockchains (e.g. Sui SUI/USDC <-> Stellar XLM/USDC <-> Solana SOL/USDC <-> ETH/Base/BTC/NEAR). Returns exact output amount, USD values, min output after slippage, estimated settlement time in seconds, and Stellar trustline pre-checks.',
    schema: {
      originAsset: z
        .string()
        .describe('Source token symbol or NEAR Intents assetId (e.g. SUI, XLM, USDC, SOL)'),
      originChain: z
        .string()
        .optional()
        .describe('Source blockchain (e.g. sui, stellar, sol, base, eth) — required for multi-chain tokens like USDC'),
      destinationAsset: z
        .string()
        .describe('Target token symbol or NEAR Intents assetId (e.g. XLM, SUI, SOL, USDC, ETH)'),
      destinationChain: z
        .string()
        .optional()
        .describe('Target blockchain (e.g. stellar, sui, sol, base, eth) — required for multi-chain tokens like USDC'),
      amount: z
        .number()
        .positive()
        .describe(
          'Amount to swap in human units (originAsset amount when swapType="EXACT_INPUT", or target destinationAsset amount when swapType="EXACT_OUTPUT")'
        ),
      swapType: z
        .enum(['EXACT_INPUT', 'EXACT_OUTPUT'])
        .optional()
        .describe('Use EXACT_OUTPUT when user specifies exact target amount (e.g. "send 1 XLM using Sui USDC"); default EXACT_INPUT'),
      slippageBps: z
        .number()
        .int()
        .min(10)
        .max(5000)
        .optional()
        .describe('Max slippage in basis points (default 100 = 1.0%)'),
      recipient: z
        .string()
        .optional()
        .describe('Optional recipient @username (e.g. @david) or destination wallet address; omit to deliver to your own vault'),
      refundTo: z
        .string()
        .optional()
        .describe('Optional origin-chain refund address; omit to use your own origin vault'),
      fundingAsset: z
        .string()
        .optional()
        .describe(
          'Optional held Sui vault token (e.g. "LOFI" or "USDC") to swap atomically into SUI/USDC inside ONE Sui PTB if the primary origin balance is short.'
        ),
    },
    handler: async (args, user) => {
      try {
        const ctx = currentExecutionContext();
        const principal = getAuthPrincipalKey(user);
        const unified = await nearIntentsServiceSingleton.quoteOrPrepareUnifiedSwap({
          originAsset: args.originAsset,
          originChain: args.originChain,
          destinationAsset: args.destinationAsset,
          destinationChain: args.destinationChain,
          amount: args.amount,
          swapType: args.swapType,
          slippageBps: args.slippageBps,
          dry: true,
          recipient: args.recipient || null,
          refundTo: args.refundTo || null,
          principalKey: principal,
          user,
          suiVaultId: ctx?.vaultId || user.agentId || null,
        });

        const originLabel = `${unified.amountInFormatted} ${unified.originSymbol} (${unified.originChain.toUpperCase()})`;
        const destLabel = `${unified.amountOutFormatted} ${unified.destinationSymbol} (${unified.destinationChain.toUpperCase()})`;
        const usdNote =
          unified.amountInUsd && unified.amountOutUsd
            ? ` (~$${Number(unified.amountInUsd).toFixed(2)} -> ~$${Number(unified.amountOutUsd).toFixed(2)})`
            : '';
        const etaNote = unified.timeEstimateSec ? ` in ~${unified.timeEstimateSec}s` : '';
        const warnText =
          unified.warnings.length > 0 ? `\n\nNote: ${unified.warnings.join(' ')}` : '';
        const modeLabel =
          unified.routeKind === 'same_chain_sui_dex'
            ? `Sui DEX (${unified.suiDexPlan?.dexProtocol || 'Best Route'})`
            : unified.routeKind === 'same_chain_stellar_sdex'
              ? 'Stellar SDEX (0 Gas)'
              : unified.routeKind === 'composed_dex_near_intents'
                ? `Auto-Composed (${unified.routeSummary})`
                : 'NEAR Intents 1Click';

        return asText({
          ...unified,
          guidedReply: `${modeLabel} Quote: ${originLabel} -> ~${destLabel}${usdNote}${etaNote} (min received: ${unified.minAmountOutFormatted} ${unified.destinationSymbol}, ${(unified.slippageBps / 100).toFixed(2)}% max slippage). Delivering to ${unified.recipientDisplay}.${warnText}\n\nSay "confirm swap" or ask me to execute it whenever you're ready.`,
        });
      } catch (err) {
        return asError('near_intents_quote_swap failed', err);
      }
    },
  }),

  defineTool({
    name: 'near_intents_prepare_swap',
    title: 'Prepare Executable Cross-Chain Swap via NEAR Intents 1Click',
    agent: 'wallet',
    mcpServer: 'wallet-kiosk-launch',
    risk: 'F',
    readOnly: false,
    description:
      'Creates a live executable NEAR Intents 1Click cross-chain swap quote (locks depositAddress + optional Stellar depositMemo + deadline, persists in D1) and returns REQUIRES_CLIENT_NEAR_INTENTS_SWAP so the user confirms & funds it non-custodially on-device (0-gas Passkey on Sui, 0-gas Fee-Bump on Stellar, or QR/deposit for external chains) with real-time settlement tracking. NEVER call this tool with a guessed/placeholder amount or an assumed Sui vs Stellar destination vault when the user has not specified them — ask the user first. When bridging from Sui to a Stellar @username or C... Vault address with swapType="EXACT_OUTPUT", automatically bridges to the sender Stellar ZK Vault (auto-activating it if needed) and then ZK-sends to the destination vault address.',
    schema: {
      originAsset: z
        .string()
        .describe('Source token symbol or NEAR Intents assetId explicitly chosen by the user (e.g. SUI, XLM, USDC, ETH, BNB, BTC, SOL)'),
      originChain: z
        .string()
        .optional()
        .describe('Source blockchain (e.g. sui, stellar, sol, base, eth, bsc, btc, cardano)'),
      destinationAsset: z
        .string()
        .describe('Target token symbol or NEAR Intents assetId (e.g. USDC, SUI, XLM, SOL)'),
      destinationChain: z
        .string()
        .optional()
        .describe('Target destination vault blockchain chosen by the user (e.g. sui or stellar); do not guess for self-funding if unspecified'),
      amount: z
        .number()
        .positive()
        .describe(
          'Exact user-specified amount in human units (never fabricate a default amount like 10). Origin amount for EXACT_INPUT, or destination amount for EXACT_OUTPUT.'
        ),
      swapType: z
        .enum(['EXACT_INPUT', 'EXACT_OUTPUT'])
        .optional()
        .describe('Use EXACT_OUTPUT when the user specifies an exact destination amount (e.g. "bridge Sui USDC to send 1 XLM to @david")'),
      slippageBps: z
        .number()
        .int()
        .min(10)
        .max(5000)
        .optional()
        .describe('Max slippage in basis points (default 100 = 1.0%)'),
      recipient: z
        .string()
        .optional()
        .describe('Optional recipient @username (e.g. @david) or destination address; omit to deliver to your own vault'),
      refundTo: z
        .string()
        .optional()
        .describe('Optional origin-chain refund address; omit to use your own origin vault'),
      fundingAsset: z
        .string()
        .optional()
        .describe(
          'Optional held Sui vault token (e.g. "LOFI" or "USDC") to swap atomically into SUI/USDC inside ONE Sui PTB if the primary origin balance is short.'
        ),
    },
    handler: async (args, user) => {
      try {
        const ctx = currentExecutionContext();
        const principal = getAuthPrincipalKey(user);
        const originSymUpper = String(args.originAsset || '').trim().toUpperCase();
        const destSymUpper = String(args.destinationAsset || '').trim().toUpperCase();
        const inferChainFromSym = (sym: string): string => {
          if (
            sym === 'SUI' ||
            sym === 'DEEP' ||
            sym === 'WAL' ||
            sym === 'CETUS' ||
            sym === 'LOFI' ||
            sym === 'BLUE' ||
            sym === 'BLUB' ||
            sym === 'HIPPO' ||
            sym === 'FUD' ||
            sym === 'NS' ||
            sym === 'NAVX' ||
            sym === 'SCA' ||
            sym === 'BUCK' ||
            sym === 'TURBOS' ||
            sym === 'AFSUI' ||
            sym === 'HASUI'
          ) {
            return 'sui';
          }
          if (sym === 'XLM' || sym === 'AQUA' || sym === 'SHX') return 'stellar';
          if (sym === 'SOL' || sym === 'JUP' || sym === 'BONK' || sym === 'WIF' || sym === 'PENGU') return 'sol';
          if (sym === 'BNB') return 'bsc';
          if (sym === 'ADA') return 'cardano';
          if (sym === 'BTC' || sym === 'WBTC') return 'btc';
          if (sym === 'ETH' || sym === 'WETH') return 'eth';
          if (sym === 'POL' || sym === 'MATIC') return 'pol';
          if (sym === 'ARB') return 'arb';
          if (sym === 'OP') return 'op';
          if (sym === 'AVAX') return 'avax';
          if (sym === 'NEAR' || sym === 'WNEAR') return 'near';
          if (sym === 'TON') return 'ton';
          if (sym === 'TRX') return 'tron';
          if (sym === 'XRP') return 'xrp';
          if (sym === 'DOGE') return 'doge';
          if (sym === 'APT') return 'aptos';
          if (sym === 'LTC') return 'ltc';
          if (sym === 'BCH') return 'bch';
          if (sym === 'ZEC') return 'zec';
          if (sym === 'DASH') return 'dash';
          if (sym === 'STRK') return 'starknet';
          if (sym === 'XDAI') return 'gnosis';
          if (sym === 'BERA') return 'bera';
          if (sym === 'MON') return 'monad';
          if (sym === 'MOVE') return 'movement';
          if (sym === 'ALEO') return 'aleo';
          if (sym === 'HYPE') return 'hypercore';
          if (sym === 'XPL') return 'plasma';
          return '';
        };
        const normOriginChain = normalizeNearIntentsChain(
          args.originChain || inferChainFromSym(originSymUpper)
        );
        const normDestChain = normalizeNearIntentsChain(
          args.destinationChain || inferChainFromSym(destSymUpper)
        );

        // Intelligent Sui -> Stellar auto-bridge guard:
        // Handles ALL phrasings & tool-call patterns when delivering XLM/USDC to a Stellar @username or C... vault:
        // 1. Explicit EXACT_OUTPUT (e.g. origin=USDC on sui, dest=XLM on stellar, amount=1, recipient=@test2)
        // 2. LLM mistakenly passed originAsset="XLM" on originChain="sui" (auto-selects user's Sui USDC/SUI!)
        // 3. LLM passed originAsset="USDC"/"SUI" on sui -> dest="XLM" on stellar to an @username/C... vault
        // IMPORTANT: Do NOT trap Sui DEX origin tokens (LOFI, DEEP, WAL, CETUS, etc.) under EXACT_INPUT —
        // let them flow straight into `quoteOrPrepareUnifiedSwap` (Mode 3: 1 atomic PTB LOFI -> USDC -> XLM -> recipient)!
        const mistakenlyPutXlmOnSui =
          originSymUpper === 'XLM' &&
          (normOriginChain === 'sui' || destSymUpper === 'XLM') &&
          Boolean(args.recipient);
        const isSuiToStellarVaultDelivery =
          getSuiNetwork() === 'mainnet' &&
          Boolean(args.recipient) &&
          (mistakenlyPutXlmOnSui ||
            (normOriginChain === 'sui' &&
              normDestChain === 'stellar' &&
              (destSymUpper === 'XLM' || destSymUpper === 'USDC') &&
              (args.swapType === 'EXACT_OUTPUT' ||
                originSymUpper === 'USDC' ||
                originSymUpper === 'SUI')));

        if (isSuiToStellarVaultDelivery) {
          const targetDestSymbol: 'XLM' | 'USDC' = destSymUpper === 'USDC' ? 'USDC' : 'XLM';
          const resolvedDest = await resolveCrossChainRecipient({
            rawRecipient: String(args.recipient).trim(),
            chain: 'stellar',
            network: 'mainnet',
            user,
          });
          if (
            resolvedDest.status === 'resolved' ||
            resolvedDest.status === 'raw_address'
          ) {
            const destClassicG =
              resolvedDest.status === 'resolved' &&
              isValidStellarAccountId(resolvedDest.ownerAddress)
                ? resolvedDest.ownerAddress
                : resolvedDest.status === 'raw_address' &&
                    isValidStellarAccountId(resolvedDest.targetAddress)
                  ? resolvedDest.targetAddress
                  : null;
            const keys = [user.gmail, user.address, user.agentId, user.sub, ctx?.vaultId];
            let deviceG = resolveBoundStellarDeviceOwnerForUser(keys);
            let vaultOwner = resolveBoundStellarOwnerForUser(keys) || deviceG;
            if (!deviceG) {
              const d1 = await lookupCrossChainBindingForUser({
                chain: 'stellar',
                network: 'mainnet',
                keys,
              }).catch(() => null);
              if (d1?.owner_address && isValidStellarAccountId(d1.owner_address)) {
                deviceG = d1.owner_address;
                if (!vaultOwner) vaultOwner = d1.owner_address;
              }
            }
            const envCfg = getStellarEnvironmentConfig('mainnet');
            const tokenContractId =
              targetDestSymbol === 'USDC' ? envCfg.usdcSacId : envCfg.nativeSacId;
            if ((destClassicG || (deviceG && vaultOwner)) && envCfg.configured && tokenContractId) {
              const [snap, suiPortfolio] = await Promise.all([
                vaultOwner
                  ? getStellarSvcForNearIntents().getVaultByOwner(vaultOwner, 'mainnet').catch(() => null)
                  : Promise.resolve(null),
                getIWalletVaultPortfolio().catch(() => null),
              ]);
              const suiVaultId =
                suiPortfolio?.identityId || ctx?.vaultId || user.agentId || '';
              if (suiVaultId && /^0x[0-9a-fA-F]{16,64}$/.test(suiVaultId)) {
                const tokenRow = snap?.tokens.find((t) => t.contractId === tokenContractId);
                let targetTransferAmountUi = Number(args.amount);
                // If caller explicitly gave an EXACT_INPUT Sui amount (e.g. "bridge 2 USDC from Sui to XLM for @test2"),
                // preview how much XLM/USDC that buys so we deliver directly to the recipient.
                if (
                  !mistakenlyPutXlmOnSui &&
                  args.swapType === 'EXACT_INPUT' &&
                  (originSymUpper === 'USDC' || originSymUpper === 'SUI')
                ) {
                  const previewRecipient = destClassicG || deviceG || '';
                  const preview = previewRecipient
                    ? await nearIntentsServiceSingleton
                        .requestQuote({
                          originAsset: originSymUpper,
                          originChain: 'sui',
                          destinationAsset: targetDestSymbol,
                          destinationChain: 'stellar',
                          amount: Number(args.amount),
                          swapType: 'EXACT_INPUT',
                          slippageBps: args.slippageBps,
                          dry: true,
                          recipient: previewRecipient,
                          refundTo: suiVaultId,
                          principalKey: principal,
                          user,
                          suiVaultId,
                          stellarOwnerAddress: previewRecipient,
                        })
                        .catch(() => null)
                    : null;
                  if (preview) {
                    const estOut = Number(preview.minAmountOutFormatted || preview.amountOutFormatted);
                    if (destClassicG) {
                      if (estOut > 0.01) targetTransferAmountUi = Number(estOut.toFixed(4));
                    } else if (deviceG) {
                      const hInfo = await nearIntentsServiceSingleton.inspectStellarAccountOnHorizon(deviceG);
                      const reserve = !hInfo.exists && targetDestSymbol === 'XLM' ? 1.15 : 0;
                      const deliverable = Number((estOut - reserve).toFixed(4));
                      if (deliverable > 0.01) {
                        targetTransferAmountUi = deliverable;
                      }
                    }
                  }
                }

                const existingStellarVaultBal = Number(tokenRow?.vaultAmount ?? tokenRow?.amount ?? 0);
                const stellarPolicyOk = Boolean(
                  tokenRow?.isNative ||
                    (tokenRow?.tokenPolicy?.exists &&
                      !tokenRow.tokenPolicy.paused &&
                      targetTransferAmountUi <= tokenRow.tokenPolicy.maxTx &&
                      targetTransferAmountUi <= tokenRow.tokenPolicy.remainingDaily)
                );
                // Smart Vault-First Check: if user's Stellar AI Vault ALREADY holds enough of the
                // target asset and user did not explicitly specify spending a Sui asset, send directly
                // via 0-gas Stellar BN254 Groth16 ZK proof with ZERO bridging!
                if (
                  mistakenlyPutXlmOnSui &&
                  vaultOwner &&
                  snap?.exists &&
                  snap.vault &&
                  !snap.vault.paused &&
                  snap.vaultContractId &&
                  existingStellarVaultBal + 1e-7 >= targetTransferAmountUi &&
                  stellarPolicyOk
                ) {
                  const amountBaseUnits = BigInt(
                    Math.max(1, Math.round(targetTransferAmountUi * 1e7))
                  );
                  const isOnPlatform = resolvedDest.status === 'resolved';
                  return asText({
                    status: 'REQUIRES_CLIENT_STELLAR_ZK_PROOF',
                    executed: false,
                    pendingStellarZkIntent: {
                      intentId: `stellar-zk-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                      ownerAddress: vaultOwner,
                      vaultContractId: snap.vaultContractId,
                      tokenContractId,
                      symbol: targetDestSymbol,
                      decimals: 7,
                      recipientAddress: resolvedDest.targetAddress,
                      ...(resolvedDest.status === 'resolved'
                        ? {
                            recipientHandle: resolvedDest.handle,
                            recipientDomain: resolvedDest.domain,
                          }
                        : {}),
                      shortRecipient: resolvedDest.displayLabel,
                      amountUi: targetTransferAmountUi,
                      amountBaseUnits: amountBaseUnits.toString(),
                      network: 'mainnet',
                      vaultVersion: snap.vaultVersion || 'v2',
                      explorerVaultUrl: snap.explorerVaultUrl,
                      autoExecute: isOnPlatform,
                      isExternalRecipient: !isOnPlatform,
                      createdAt: Date.now(),
                    },
                    guidedReply: isOnPlatform
                      ? `Sending ${targetTransferAmountUi} ${targetDestSymbol} to ${resolvedDest.displayLabel} from your Stellar AI Vault (0 gas, no bridge needed)…`
                      : `External Stellar transfer of ${targetTransferAmountUi} ${targetDestSymbol} to ${resolvedDest.displayLabel} requires confirmation — tap confirm on screen.`,
                  });
                }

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

                const otherStellarTokenContractId =
                  targetDestSymbol === 'XLM' ? envCfg.usdcSacId : envCfg.nativeSacId;
                const otherStellarTokenRow = otherStellarTokenContractId
                  ? snap?.tokens.find((t) => t.contractId === otherStellarTokenContractId)
                  : undefined;
                const existingVaultOtherAssetBalance = Number(
                  otherStellarTokenRow?.vaultAmount ?? 0
                );
                const otherAssetTokenPolicy = otherStellarTokenRow?.tokenPolicy
                  ? {
                      exists: Boolean(otherStellarTokenRow.tokenPolicy.exists),
                      paused: Boolean(otherStellarTokenRow.tokenPolicy.paused),
                      maxTx: Number(otherStellarTokenRow.tokenPolicy.maxTx ?? 0),
                      remainingDaily: Number(
                        otherStellarTokenRow.tokenPolicy.remainingDaily ?? 0
                      ),
                    }
                  : null;

                const plan = await nearIntentsServiceSingleton.planStellarAutoBridgeFromSui({
                  user,
                  principalKey: principal,
                  suiVaultId,
                  suiUsdcBalance: Number(suiPortfolio?.usdc?.balanceHuman ?? 0),
                  suiNativeBalance: Number(suiPortfolio?.sui?.totalAvailableSui ?? 0),
                  suiOtherTokens,
                  preferredFundingAsset:
                    args.fundingAsset ||
                    (originSymUpper &&
                    originSymUpper !== 'XLM' &&
                    originSymUpper !== 'SUI' &&
                    originSymUpper !== 'USDC'
                      ? originSymUpper
                      : null),
                  vaultOwnerAddress: vaultOwner,
                  bridgeLandingAddressG: deviceG,
                  vaultContractId: snap?.vaultContractId || null,
                  vaultExists: Boolean(snap?.exists && snap?.vault),
                  existingVaultBalance: existingStellarVaultBal,
                  existingVaultOtherAssetBalance,
                  otherAssetTokenPolicy,
                  tokenContractId,
                  symbol: targetDestSymbol,
                  decimals: 7,
                  tokenPolicyExists: Boolean(tokenRow?.isNative || tokenRow?.tokenPolicy?.exists),
                  transferAmountUi: targetTransferAmountUi,
                  finalRecipientAddress: resolvedDest.targetAddress,
                  finalRecipientClassicG: destClassicG,
                  finalRecipientHandle:
                    resolvedDest.status === 'resolved' ? resolvedDest.handle : null,
                  finalRecipientDomain:
                    resolvedDest.status === 'resolved' ? resolvedDest.domain : null,
                  finalRecipientDisplay: resolvedDest.displayLabel,
                  explorerVaultUrl: snap?.explorerVaultUrl || null,
                  preferredOriginAsset:
                    originSymUpper === 'SUI' ? 'SUI' : originSymUpper === 'USDC' ? 'USDC' : null,
                  preferDirectBridgeFromOrigin:
                    !mistakenlyPutXlmOnSui && (originSymUpper === 'USDC' || originSymUpper === 'SUI'),
                  slippageBps: args.slippageBps,
                });

                if (plan.kind === 'near_intents_auto_bridge') {
                  return asText({
                    status: 'REQUIRES_CLIENT_NEAR_INTENTS_SWAP',
                    executed: false,
                    pendingNearIntentsSwap: plan.pendingNearIntentsSwap,
                    guidedReply: plan.guidedReply,
                  });
                }
                if (plan.kind === 'direct_from_owner_g' && vaultOwner && snap?.vaultContractId) {
                  const amountBaseUnits = BigInt(
                    Math.max(1, Math.round(targetTransferAmountUi * 1e7))
                  );
                  const isOnPlatform = resolvedDest.status === 'resolved';
                  return asText({
                    status: 'REQUIRES_CLIENT_STELLAR_ZK_PROOF',
                    executed: false,
                    pendingStellarZkIntent: {
                      intentId: `stellar-zk-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                      ownerAddress: vaultOwner,
                      vaultContractId: snap.vaultContractId,
                      tokenContractId,
                      symbol: targetDestSymbol,
                      decimals: 7,
                      recipientAddress: resolvedDest.targetAddress,
                      ...(resolvedDest.status === 'resolved'
                        ? {
                            recipientHandle: resolvedDest.handle,
                            recipientDomain: resolvedDest.domain,
                          }
                        : {}),
                      shortRecipient: resolvedDest.displayLabel,
                      amountUi: targetTransferAmountUi,
                      amountBaseUnits: amountBaseUnits.toString(),
                      network: 'mainnet',
                      vaultVersion: 'v2',
                      explorerVaultUrl: snap.explorerVaultUrl,
                      autoSetupPlan: plan.autoSetupPlan,
                      autoExecute: isOnPlatform,
                      isExternalRecipient: !isOnPlatform,
                      createdAt: Date.now(),
                    },
                    guidedReply: plan.guidedReply,
                  });
                }
                return asError(
                  'near_intents_prepare_swap failed',
                  plan.kind === 'unavailable'
                    ? plan.reason
                    : 'Your Stellar vault must be bound before sending directly from your Classic Stellar account.'
                );
              }
            }
          }
        }

        // Intelligent Stellar -> Sui Bridge -> Convert (if non-bridging Sui asset like DEEP/WAL) -> Deliver guard:
        // Handles BOTH EXACT_OUTPUT (e.g. "send 1 SUI from XLM to @test") AND EXACT_INPUT equivalent
        // sends (e.g. "send SUI equivalent to 1 XLM to @test", "bridge 2 XLM to SUI for @test") —
        // never requiring any SUI or USDC balance on the sender's Sui vault!
        const isStellarToSuiDelivery =
          getSuiNetwork() === 'mainnet' &&
          getStellarNetwork() === 'mainnet' &&
          normOriginChain === 'stellar' &&
          normDestChain === 'sui' &&
          Boolean(args.recipient);

        if (isStellarToSuiDelivery) {
          const suiVaultId = ctx?.vaultId || user.agentId || '';
          const suiRes = await resolveTransferRecipient(String(args.recipient).trim(), {
            selfVaultId: suiVaultId || null,
          }).catch(() => null);
          if (
            suiRes &&
            (suiRes.status === 'platform_exact' ||
              suiRes.status === 'address' ||
              suiRes.status === 'external_suins') &&
            suiVaultId &&
            /^0x[0-9a-fA-F]{16,64}$/.test(suiVaultId)
          ) {
            const keys = [user.gmail, user.address, user.agentId, user.sub, suiVaultId];
            let deviceG = resolveBoundStellarDeviceOwnerForUser(keys);
            let stellarOwner = resolveBoundStellarOwnerForUser(keys) || deviceG;
            if (!deviceG || !stellarOwner) {
              const d1 = await lookupCrossChainBindingForUser({
                chain: 'stellar',
                network: 'mainnet',
                keys,
              }).catch(() => null);
              if (d1?.owner_address) {
                if (!stellarOwner) stellarOwner = d1.owner_address;
                if (!deviceG && isValidStellarAccountId(d1.owner_address)) {
                  deviceG = d1.owner_address;
                }
              }
            }
            // Recover RecoveryEd25519 G... signer on-chain for CAP-0051 Passkey Smart-Account (`C...`) owners
            if (!deviceG && stellarOwner && isValidStellarContractId(stellarOwner)) {
              const { StellarPasskeyService } = await import('../../stellar/stellar-passkey.service.js');
              const pkStatus = await new StellarPasskeyService()
                .getPasskeyAccountStatus(stellarOwner, 'mainnet')
                .catch(() => null);
              if (pkStatus?.recoveryAccountId && isValidStellarAccountId(pkStatus.recoveryAccountId)) {
                deviceG = pkStatus.recoveryAccountId;
              }
            }
            if (
              deviceG &&
              isValidStellarAccountId(deviceG) &&
              stellarOwner &&
              (isValidStellarAccountId(stellarOwner) || isValidStellarContractId(stellarOwner))
            ) {
              let stellarSnapError: string | null = null;
              const [stellarSnap, suiPortfolio] = await Promise.all([
                getStellarSvcForNearIntents()
                  .getVaultByOwner(stellarOwner, 'mainnet')
                  .catch((err) => {
                    stellarSnapError = err instanceof Error ? err.message : String(err);
                    return null;
                  }),
                getIWalletVaultPortfolio().catch(() => null),
              ]);
              if (!stellarSnap || stellarSnap.rpcWarning) {
                return asError(
                  'near_intents_prepare_swap failed',
                  `I couldn't verify your Stellar vault balance right now because the Stellar Soroban RPC is temporarily unreachable (${stellarSnap?.rpcWarning || stellarSnapError || 'connection error'}). Please try again in a moment.`
                );
              }
              const xlmRow = stellarSnap?.tokens?.find((t) => t.symbol.toUpperCase() === 'XLM');
              const usdcRow = stellarSnap?.tokens?.find((t) => t.symbol.toUpperCase() === 'USDC');
              const rawDest = String(args.destinationAsset || 'SUI').trim();
              const isDirectBridgeSuiAsset =
                destSymUpper === 'SUI' ||
                /^0x0*2::sui::SUI$/i.test(rawDest) ||
                destSymUpper === 'USDC' ||
                rawDest.toLowerCase() === SUI_USDC_MAINNET_TYPE.toLowerCase();

              const isExactInputFromStellar =
                args.swapType !== 'EXACT_OUTPUT' &&
                (originSymUpper === 'XLM' || originSymUpper === 'USDC');

              let targetSuiAmountUi = Number(args.amount);
              let desiredSymbol = destSymUpper || 'SUI';
              let estimatedBridgeUsdcNeeded: number | null = null;

              if (isExactInputFromStellar) {
                const originInputUi = Number(args.amount);
                const bridgeDestSym: 'SUI' | 'USDC' =
                  destSymUpper === 'SUI' || /^0x0*2::sui::SUI$/i.test(rawDest) ? 'SUI' : 'USDC';

                // 1. Try live dry EXACT_INPUT quote first (succeeds whenever originInputUi >= 1Click bridge min)
                const preview = await nearIntentsServiceSingleton
                  .requestQuote({
                    originAsset: originSymUpper,
                    originChain: 'stellar',
                    destinationAsset: bridgeDestSym,
                    destinationChain: 'sui',
                    amount: originInputUi,
                    swapType: 'EXACT_INPUT',
                    slippageBps: args.slippageBps,
                    dry: true,
                    recipient: suiRes.targetAddress,
                    refundTo: deviceG,
                    principalKey: principal,
                    user,
                    suiVaultId,
                    stellarOwnerAddress: stellarOwner,
                  })
                  .catch(() => null);

                let equivalentBridgeDestUi = Number(
                  preview?.amountOutFormatted || preview?.minAmountOutFormatted || 0
                );

                // 2. If originInputUi is below 1Click's single-hop minimum (e.g. 1 XLM < 1.1 XLM),
                //    compute the exact live market equivalent from 1Click token USD prices so
                //    planSuiAutoBridgeFromStellar bridges the protocol min into sender's Sui vault
                //    and ZK-sends the exact equivalent to the recipient!
                if (!Number.isFinite(equivalentBridgeDestUi) || equivalentBridgeDestUi <= 0) {
                  const allToks = await nearIntentsServiceSingleton.getTokens().catch(() => []);
                  const originTok = allToks.find(
                    (t) =>
                      t.blockchain === 'stellar' &&
                      t.symbol.toUpperCase() === originSymUpper &&
                      typeof t.price === 'number' &&
                      t.price > 0
                  );
                  const destTok = allToks.find(
                    (t) =>
                      t.blockchain === 'sui' &&
                      t.symbol.toUpperCase() === bridgeDestSym &&
                      typeof t.price === 'number' &&
                      t.price > 0
                  );
                  if (originTok?.price && destTok?.price) {
                    equivalentBridgeDestUi = Number(
                      ((originInputUi * originTok.price) / destTok.price).toFixed(6)
                    );
                  }
                }

                if (Number.isFinite(equivalentBridgeDestUi) && equivalentBridgeDestUi > 0) {
                  if (isDirectBridgeSuiAsset) {
                    targetSuiAmountUi = equivalentBridgeDestUi;
                  } else {
                    // Non-bridging Sui DEX asset (e.g. "send DEEP equivalent to 5 XLM to @test"):
                    estimatedBridgeUsdcNeeded = Number(equivalentBridgeDestUi.toFixed(4));
                    const dexQuote = await spotProtocolRouterSingleton
                      .getBestSwapQuote({
                        fromAsset: 'USDC',
                        toAsset: rawDest,
                        amount: equivalentBridgeDestUi,
                        slippageBps: 150,
                      })
                      .catch(() => null);
                    if (dexQuote?.bestRoute?.estimatedOutput && dexQuote.bestRoute.estimatedOutput > 0) {
                      desiredSymbol = dexQuote.toToken.symbol || destSymUpper;
                      targetSuiAmountUi = Number((dexQuote.bestRoute.estimatedOutput * 0.98).toFixed(6));
                    }
                  }
                }
              }

              let existingSuiVaultBalance = 0;
              if (suiPortfolio && !isExactInputFromStellar) {
                if (destSymUpper === 'SUI' || /^0x0*2::sui::SUI$/i.test(rawDest)) {
                  existingSuiVaultBalance = Number(suiPortfolio.sui?.totalAvailableSui ?? 0);
                } else if (
                  destSymUpper === 'USDC' ||
                  rawDest.toLowerCase() === SUI_USDC_MAINNET_TYPE.toLowerCase()
                ) {
                  existingSuiVaultBalance = Number(suiPortfolio.usdc?.balanceHuman ?? 0);
                }
              }
              const suiShortfallUi =
                existingSuiVaultBalance > 1e-6 && existingSuiVaultBalance + 1e-7 < targetSuiAmountUi
                  ? Math.max(0.0001, Number((targetSuiAmountUi - existingSuiVaultBalance).toFixed(6)))
                  : targetSuiAmountUi;

              if (!isDirectBridgeSuiAsset && !estimatedBridgeUsdcNeeded) {
                const spotQuote = await spotProtocolRouterSingleton
                  .getBestSwapQuote({
                    fromAsset: rawDest,
                    toAsset: 'USDC',
                    amount: suiShortfallUi,
                    slippageBps: 150,
                  })
                  .catch(() => null);
                if (spotQuote?.bestRoute?.estimatedOutput && spotQuote.bestRoute.estimatedOutput > 0) {
                  desiredSymbol = spotQuote.fromToken.symbol || destSymUpper;
                  estimatedBridgeUsdcNeeded = Number(
                    (spotQuote.bestRoute.estimatedOutput * 1.06).toFixed(4)
                  );
                }
              }

              const plan = await nearIntentsServiceSingleton.planSuiAutoBridgeFromStellar({
                user,
                principalKey: principal,
                suiVaultId,
                existingSuiVaultBalance,
                stellarVaultOwnerAddress: stellarOwner,
                stellarDeviceG: deviceG,
                stellarVaultContractId: stellarSnap?.vaultContractId || null,
                stellarVaultExists: Boolean(stellarSnap?.exists && stellarSnap?.vault),
                stellarVaultXlmBalance: Number(xlmRow?.vaultAmount ?? xlmRow?.amount ?? 0),
                stellarVaultUsdcBalance: Number(usdcRow?.vaultAmount ?? usdcRow?.amount ?? 0),
                desiredAsset: rawDest,
                desiredSymbol,
                transferAmountUi: targetSuiAmountUi,
                estimatedBridgeUsdcNeeded,
                finalRecipientAddress: suiRes.targetAddress,
                finalRecipientHandle:
                  suiRes.status === 'platform_exact' ? `@${suiRes.label}` : null,
                finalRecipientDomain:
                  suiRes.status === 'platform_exact' || suiRes.status === 'external_suins'
                    ? suiRes.domain
                    : null,
                finalRecipientDisplay: suiRes.displayLabel,
                isExternalRecipient: suiRes.isExternal,
                slippageBps: args.slippageBps,
              });

              if (plan.kind === 'near_intents_auto_bridge') {
                return asText({
                  status: 'REQUIRES_CLIENT_NEAR_INTENTS_SWAP',
                  executed: false,
                  pendingNearIntentsSwap: plan.pendingNearIntentsSwap,
                  guidedReply: plan.guidedReply,
                });
              }
              return asError('near_intents_prepare_swap failed', plan.reason);
            }
          }
        }

        const fallbackStellarKeys = [user.gmail, user.address, user.agentId, user.sub, ctx?.vaultId];
        const fallbackStellarOwner = resolveBoundStellarOwnerForUser(fallbackStellarKeys);
        const unified = await nearIntentsServiceSingleton.quoteOrPrepareUnifiedSwap({
          originAsset: args.originAsset,
          originChain: args.originChain,
          destinationAsset: args.destinationAsset,
          destinationChain: args.destinationChain,
          amount: args.amount,
          swapType: args.swapType,
          slippageBps: args.slippageBps,
          dry: false,
          recipient: args.recipient || null,
          refundTo: args.refundTo || null,
          principalKey: principal,
          user,
          suiVaultId: ctx?.vaultId || user.agentId || null,
          stellarOwnerAddress: fallbackStellarOwner || null,
          preferredFundingAsset: args.fundingAsset || null,
        });

        // Same-chain Sui -> Sui: execute directly on Sui DEX Aggregator (ZERO NEAR Intents!)
        if (unified.routeKind === 'same_chain_sui_dex' && unified.suiDexPlan) {
          const spotRes = await spotProtocolRouterSingleton.executeSpotSwap({
            fromAsset: unified.suiDexPlan.fromAsset,
            toAsset: unified.suiDexPlan.toAsset,
            amount: unified.suiDexPlan.amount,
            slippageBps: unified.suiDexPlan.slippageBps,
          });
          return asText(spotRes);
        }

        // Same-chain Stellar XLM <-> USDC: execute directly on Stellar SDEX (ZERO NEAR Intents!)
        if (unified.routeKind === 'same_chain_stellar_sdex' && unified.stellarSdexPlan) {
          return asText({
            status: 'REQUIRES_CLIENT_NEAR_INTENTS_SWAP',
            executed: false,
            pendingNearIntentsSwap: {
              swapId: `stellar-sdex-${Date.now()}`,
              routeKind: 'same_chain_stellar_sdex',
              autoExecute: true,
              isExternalRecipient: false,
              originChain: 'stellar',
              originSymbol: unified.originSymbol,
              originDecimals: 7,
              amountInFormatted: unified.amountInFormatted,
              destinationChain: 'stellar',
              destinationSymbol: unified.destinationSymbol,
              amountOutFormatted: unified.amountOutFormatted,
              minAmountOutFormatted: unified.minAmountOutFormatted,
              slippageBps: unified.slippageBps,
              timeEstimateSec: 5,
              recipientAddress: unified.stellarSdexPlan.ownerAddress,
              recipientDisplay: unified.recipientDisplay,
              stellarSdexPlan: unified.stellarSdexPlan,
            },
            guidedReply: `Swapping ${unified.amountInFormatted} ${unified.originSymbol} to ${unified.destinationSymbol} on Stellar SDEX (0 gas) now…`,
          });
        }

        const quote = unified.nearIntentsQuote;
        if (!quote) {
          throw new Error('Could not build cross-chain swap route.');
        }

        const isOnPlatformTarget = !args.recipient || Boolean(quote.recipientHandle) || Boolean(unified.postBridgeSuiSend?.finalRecipientHandle);
        const canAutoExecute =
          isOnPlatformTarget &&
          (quote.fundingPlan?.rail === 'sui_vault' ||
            quote.fundingPlan?.rail === 'stellar_memo_payment');

        const pendingNearIntentsSwap = {
          swapId: quote.swapId,
          correlationId: quote.correlationId,
          swapType: quote.swapType,
          routeKind: unified.routeKind,
          routeSummary: unified.routeSummary,
          autoExecute: canAutoExecute,
          isExternalRecipient: !isOnPlatformTarget,
          originChain: unified.originChain,
          originSymbol: unified.originSymbol,
          originDecimals: quote.originToken.decimals,
          originAssetId: quote.originToken.assetId,
          amountIn: quote.amountIn,
          amountInFormatted: unified.amountInFormatted,
          amountInUsd: unified.amountInUsd,
          destinationChain: unified.destinationChain,
          destinationSymbol: unified.destinationSymbol,
          destinationDecimals: quote.destinationToken.decimals,
          destinationAssetId: quote.destinationToken.assetId,
          amountOut: quote.amountOut,
          amountOutFormatted: unified.amountOutFormatted,
          amountOutUsd: unified.amountOutUsd,
          minAmountOutFormatted: unified.minAmountOutFormatted,
          slippageBps: unified.slippageBps,
          timeEstimateSec: unified.timeEstimateSec,
          depositMode: quote.depositMode,
          depositAddress: quote.depositAddress,
          depositMemo: quote.depositMemo,
          deadline: quote.deadline,
          recipientAddress: quote.recipientAddress,
          recipientHandle: quote.recipientHandle || unified.postBridgeSuiSend?.finalRecipientHandle || null,
          recipientDisplay: unified.recipientDisplay,
          refundTo: quote.refundTo,
          warnings: unified.warnings,
          fundingPlan: quote.fundingPlan,
          explorerIntentsUrl: quote.explorerIntentsUrl,
          ...(unified.preBridgeSuiSwap ? { preBridgeSuiSwap: unified.preBridgeSuiSwap } : {}),
          ...(unified.postBridgeSuiSend ? { postBridgeSuiSend: unified.postBridgeSuiSend } : {}),
          ...(unified.postBridgeStellarSdexConvert
            ? { postBridgeStellarSdexConvert: unified.postBridgeStellarSdexConvert }
            : {}),
        };

        const isDirectRecipientBridge = Boolean(
          args.recipient && !unified.postBridgeSuiSend && !unified.postBridgeStellarSdexConvert
        );
        const actionCta =
          quote.fundingPlan?.rail === 'sui_vault'
            ? isDirectRecipientBridge
              ? 'Tap "Authorize with Passkey & Send (0 Gas)" on screen to approve and deliver directly.'
              : 'Tap "Authorize & Swap (0 Gas)" on screen to sign with Passkey and execute.'
            : quote.fundingPlan?.rail === 'stellar_memo_payment'
              ? isDirectRecipientBridge
                ? 'Tap "Sign & Send via Stellar (0 Gas)" on screen to deliver directly.'
                : 'Tap "Sign & Swap via Stellar (0 Gas)" on screen to submit your memo-tagged deposit.'
              : `Send ${quote.amountInFormatted} ${quote.originToken.symbol} on ${quote.originToken.blockchain.toUpperCase()} to the deposit address shown on screen to complete the swap.`;

        const guidedReply = canAutoExecute
          ? isDirectRecipientBridge
            ? quote.swapType === 'EXACT_OUTPUT'
              ? `Sending ${unified.amountOutFormatted} ${unified.destinationSymbol} directly to ${unified.recipientDisplay} from your ${unified.originChain.toUpperCase()} ${unified.originSymbol} via NEAR Intents…`
              : `Bridging ${unified.amountInFormatted} ${unified.originSymbol} (${unified.originChain.toUpperCase()}) directly to ${unified.recipientDisplay} as ~${unified.amountOutFormatted} ${unified.destinationSymbol} (${unified.destinationChain.toUpperCase()}) via NEAR Intents…`
            : `Swapping ${unified.amountInFormatted} ${unified.originSymbol} (${unified.originChain.toUpperCase()}) to ${unified.destinationSymbol} (${unified.destinationChain.toUpperCase()}) now…`
          : isDirectRecipientBridge
            ? `External transfer ready: ${unified.amountInFormatted} ${unified.originSymbol} (${unified.originChain.toUpperCase()}) → ~${unified.amountOutFormatted} ${unified.destinationSymbol} (${unified.destinationChain.toUpperCase()}) directly to ${unified.recipientDisplay}. ${actionCta}`
            : `External cross-chain swap ready: ${unified.amountInFormatted} ${unified.originSymbol} (${unified.originChain.toUpperCase()}) -> ~${unified.amountOutFormatted} ${unified.destinationSymbol} (${unified.destinationChain.toUpperCase()}) to ${unified.recipientDisplay}. ${actionCta}`;

        return asText({
          status: 'REQUIRES_CLIENT_NEAR_INTENTS_SWAP',
          executed: false,
          pendingNearIntentsSwap,
          guidedReply,
        });
      } catch (err) {
        return asError('near_intents_prepare_swap failed', err);
      }
    },
  }),

  defineTool({
    name: 'near_intents_swap_status',
    title: 'Check Live NEAR Intents Cross-Chain Swap Status',
    agent: 'wallet',
    mcpServer: 'wallet-kiosk-launch',
    risk: 'R',
    readOnly: true,
    description:
      'Checks live settlement status (PENDING_DEPOSIT, KNOWN_DEPOSIT_TX, PROCESSING, SUCCESS, REFUNDED, FAILED) and origin/destination explorer links for a NEAR Intents 1Click swap by depositAddress, or lists your most recent cross-chain swaps when depositAddress is omitted.',
    schema: {
      depositAddress: z
        .string()
        .optional()
        .describe('Optional NEAR Intents depositAddress; omit to inspect your most recent cross-chain swap'),
    },
    handler: async (args, user) => {
      try {
        const principal = getAuthPrincipalKey(user);
        let depositAddress = String(args.depositAddress || '').trim();
        let depositMemo: string | null = null;

        if (!depositAddress) {
          const recent = await nearIntentsServiceSingleton.listUserSwaps(principal, 5);
          if (recent.length === 0) {
            return asText({
              ok: true,
              swaps: [],
              guidedReply: 'You have not started any NEAR Intents cross-chain swaps yet.',
            });
          }
          depositAddress = recent[0]!.deposit_address;
          depositMemo = recent[0]!.deposit_memo;
        }

        const status = await nearIntentsServiceSingleton.getSwapStatus({
          depositAddress,
          depositMemo,
        });
        const destLink = status.destinationExplorerUrls[0]
          ? ` ([Destination Tx](${status.destinationExplorerUrls[0]}))`
          : '';
        return asText({
          ...status,
          guidedReply: `NEAR Intents Swap Status: **${status.status}** (${status.amountInFormatted ?? ''} ${status.originSymbol ?? ''} -> ${status.amountOutFormatted ?? ''} ${status.destinationSymbol ?? ''})${destLink}. [Track on NEAR Intents Explorer](${status.intentsExplorerUrl})`,
        });
      } catch (err) {
        return asError('near_intents_swap_status failed', err);
      }
    },
  }),
];
