import { z } from 'zod';
import { currentExecutionContext } from '../../auth/user-context.js';
import { CoinGeckoAnalystService } from '../../solana/coingecko-analyst.service.js';
import { stellarAlertBriefServiceSingleton } from '../../stellar/stellar-alert-brief.service.js';
import {
  STELLAR_STROOPS_PER_XLM,
  StellarVaultService,
  resolveBoundStellarOwnerForUser,
} from '../../stellar/stellar-vault.service.js';
import {
  getStellarEnvironmentConfig,
  getStellarNetwork,
  isValidStellarAccountId,
  isValidStellarContractId,
  normalizeStellarNetwork,
} from '../../utils/constants.js';
import {
  lookupCrossChainBindingForUser,
  resolveCrossChainRecipient,
} from '../../cross-chain/cross-chain-directory.js';
import { asError, asText, defineTool, type McpToolDefinition } from './types.js';

async function resolveActiveUserStellarOwnerAsync(networkOverride?: string): Promise<string | null> {
  const ctx = currentExecutionContext();
  const user = ctx?.user;
  if (!user) return null;
  const keys = [user.gmail, user.address, user.agentId, user.sub, ctx.vaultId];
  const syncHit = resolveBoundStellarOwnerForUser(keys);
  if (syncHit) return syncHit;
  const d1Row = await lookupCrossChainBindingForUser({
    chain: 'stellar',
    network: networkOverride || getStellarNetwork(),
    keys,
  }).catch(() => null);
  return d1Row?.owner_address || null;
}

let cachedStellarService: StellarVaultService | null = null;
function getStellarService(): StellarVaultService {
  if (!cachedStellarService) {
    cachedStellarService = new StellarVaultService(new CoinGeckoAnalystService());
  }
  return cachedStellarService;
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
        if (!owner || !isValidStellarAccountId(owner)) {
          return asText({
            exists: false,
            guidedReply:
              'Your Stellar Soroban ZK Vault is not bound to this device yet. Open Settings -> Balances & Limits -> Stellar once to activate your 0-gas non-custodial Stellar ZK Vault, then ask me again.',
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
        if (!owner || !isValidStellarAccountId(owner)) {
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
      'Prepares and pre-validates a zero-gas autonomous Stellar transfer (XLM SAC, USDC SAC, or SEP-41 contract token) from the user isolated Soroban BN254 Groth16 ZK Vault to any @username (e.g. @david or david.iwallet.sui — automatically mapped to their Stellar Vault C... address), Stellar G... account, or C... contract. Pre-checks vault existence, pause kill-switch, per-tx cap, rolling 24h daily cap, and live balance on-chain, then returns REQUIRES_CLIENT_STELLAR_ZK_PROOF so the user browser generates the BN254 Groth16 proof locally (zero private keys leave device) and settles via the 0-gas relayer.',
    schema: {
      recipientAddress: z
        .string()
        .describe(
          'Destination @username (e.g. @david or david.iwallet.sui), saved contact alias, Stellar G... account, or C... contract address'
        ),
      amount: z.number().positive().describe('Amount to send in human units (e.g. 1.5 for 1.5 XLM)'),
      asset: z
        .string()
        .default('XLM')
        .describe('Asset symbol (XLM, USDC) or Stellar SAC/SEP-41 contract address (C...)'),
      network: z.enum(['testnet', 'mainnet']).optional(),
    },
    handler: async (args) => {
      try {
        const network = args.network
          ? normalizeStellarNetwork(args.network, getStellarNetwork())
          : getStellarNetwork();
        const owner = await resolveActiveUserStellarOwnerAsync(network);
        if (!owner || !isValidStellarAccountId(owner)) {
          return asError(
            'Stellar ZK Vault not bound on this device',
            'Open Settings -> Balances & Limits -> Stellar once to activate your non-custodial Stellar ZK Vault.'
          );
        }

        const ctx = currentExecutionContext();
        const resolvedRecipient = await resolveCrossChainRecipient({
          rawRecipient: String(args.recipientAddress || '').trim(),
          chain: 'stellar',
          network,
          user: ctx?.user || null,
        });
        if (resolvedRecipient.status !== 'resolved' && resolvedRecipient.status !== 'raw_address') {
          return asError(
            `Could not resolve Stellar recipient "${args.recipientAddress}"`,
            resolvedRecipient.message
          );
        }
        const recipient = resolvedRecipient.targetAddress;
        const recipientHandle =
          resolvedRecipient.status === 'resolved' ? resolvedRecipient.handle : null;
        const recipientDomain =
          resolvedRecipient.status === 'resolved' ? resolvedRecipient.domain : null;
        const shortRecipient = resolvedRecipient.displayLabel;
        const envCfg = getStellarEnvironmentConfig(network);
        if (!envCfg.configured) {
          return asError(
            `Stellar ${network} is not configured`,
            `Missing environment keys: ${envCfg.missingEnvKeys.join(', ')}`
          );
        }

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

        const svc = getStellarService();
        const snap = await svc.getVaultByOwner(owner, network);
        if (!snap.exists || !snap.vault || !snap.vaultContractId) {
          return asError(
            'Stellar ZK Vault not deployed yet',
            'Open Settings -> Balances & Limits -> Stellar to provision your 0-gas Stellar ZK Vault first.'
          );
        }
        if (snap.vault.paused) {
          return asError(
            'Stellar ZK Vault is paused',
            'Resume your Stellar vault in Settings before sending via ZK proof.'
          );
        }

        const tokenRow = snap.tokens.find((t) => t.contractId === tokenContractId);
        const amountUi = Number(args.amount);
        if (tokenRow && tokenRow.amount < amountUi) {
          return asError(
            `Insufficient ${symbol} balance in Stellar ZK Vault`,
            `Vault holds ${tokenRow.formattedBalance}, which is less than ${amountUi} ${symbol}.`
          );
        }

        const policy = tokenRow?.tokenPolicy;
        if (!tokenRow?.isNative && (!policy || !policy.exists)) {
          return asError(
            `No ${symbol} spending policy configured`,
            `Set a ${symbol} daily & per-tx spending limit in Settings -> Balances & Limits -> Stellar first.`
          );
        }
        if (policy?.paused) {
          return asError(`${symbol} spending policy is paused`, `Resume ${symbol} policy in Settings first.`);
        }
        if (policy && amountUi > policy.maxTx) {
          return asError(
            `Exceeds per-transaction ${symbol} limit`,
            `Requested ${amountUi} ${symbol} exceeds your on-chain per-tx cap of ${policy.maxTx} ${symbol}.`
          );
        }
        if (policy && amountUi > policy.remainingDaily) {
          return asError(
            `Exceeds remaining 24h daily ${symbol} cap`,
            `Requested ${amountUi} ${symbol} exceeds remaining daily allowance of ${policy.remainingDaily.toFixed(4)} ${symbol}.`
          );
        }

        const amountBaseUnits = BigInt(Math.max(1, Math.round(amountUi * STELLAR_STROOPS_PER_XLM)));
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
          createdAt: Date.now(),
        };

        return asText({
          status: 'REQUIRES_CLIENT_STELLAR_ZK_PROOF',
          executed: false,
          pendingStellarZkIntent,
          guidedReply: `Ready to send ${amountUi} ${symbol} on Stellar ${network} to ${shortRecipient} with 0 gas via your Soroban BN254 Groth16 ZK Vault. Tap "Prove & Send (0 Gas)" on screen (or let browser auto-proving complete it).`,
        });
      } catch (err) {
        return asError('stellar_prepare_zk_transfer failed', err);
      }
    },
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
