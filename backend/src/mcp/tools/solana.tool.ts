import { z } from 'zod';
import { currentExecutionContext, getAuthPrincipalKey } from '../../auth/user-context.js';
import { getIWalletVaultPortfolio } from '../../iwallet_zk.js';
import { nearIntentsServiceSingleton } from '../../near-intents/near-intents.service.js';
import { CoinGeckoAnalystService } from '../../solana/coingecko-analyst.service.js';
import { SolanaGuardService } from '../../solana/solana-guard.service.js';
import {
  SolanaPtbService,
  type SolanaPtbLegInput,
} from '../../solana/solana-ptb.service.js';
import {
  SolanaVaultService,
  resolveBoundSolanaOwnerForUser,
} from '../../solana/solana-vault.service.js';
import {
  StellarVaultService,
  resolveBoundStellarDeviceOwnerForUser,
  resolveBoundStellarOwnerForUser,
} from '../../stellar/stellar-vault.service.js';
import {
  getSolanaCluster,
  getSolanaEnvironmentConfig,
  getSolanaUsdcMint,
  getStellarNetwork,
  getSuiNetwork,
  isValidStellarAccountId,
  isValidStellarContractId,
  normalizeSolanaCluster,
} from '../../utils/constants.js';
import {
  isValidSolanaBase58Address,
  lookupCrossChainBindingForUser,
  resolveCrossChainRecipient,
} from '../../cross-chain/cross-chain-directory.js';
import { asError, asText, defineTool, type McpToolDefinition } from './types.js';

function resolveActiveUserSolanaOwner(): string | null {
  const ctx = currentExecutionContext();
  const user = ctx?.user;
  if (!user) return null;
  return resolveBoundSolanaOwnerForUser([
    user.gmail,
    user.address,
    user.agentId,
    user.sub,
    ctx.vaultId,
  ]);
}

async function resolveActiveUserSolanaOwnerAsync(clusterOverride?: string): Promise<string | null> {
  const syncHit = resolveActiveUserSolanaOwner();
  if (syncHit) return syncHit;
  const ctx = currentExecutionContext();
  const user = ctx?.user;
  if (!user) return null;
  const d1Row = await lookupCrossChainBindingForUser({
    chain: 'solana',
    network: clusterOverride || getSolanaCluster(),
    keys: [user.gmail, user.address, user.agentId, user.sub, ctx.vaultId],
  }).catch(() => null);
  return d1Row?.owner_address || null;
}

let cachedServices: {
  coingecko: CoinGeckoAnalystService;
  guard: SolanaGuardService;
  vault: SolanaVaultService;
  ptb: SolanaPtbService;
} | null = null;

function getSolanaServices() {
  if (!cachedServices) {
    const coingecko = new CoinGeckoAnalystService();
    const guard = new SolanaGuardService(coingecko);
    const vault = new SolanaVaultService(coingecko);
    const ptb = new SolanaPtbService(coingecko, guard);
    cachedServices = { coingecko, guard, vault, ptb };
  }
  return cachedServices;
}

/**
 * Isolated Solana Rail + CoinGecko Analyst MCP Tools (`agent: 'solana'`, `mcpServer: 'solana-coingecko'`).
 * Zero Sui entanglement: every call delegates exclusively to `backend/src/solana/*`.
 */
export const SOLANA_TOOLS: McpToolDefinition<any>[] = [
  defineTool({
    name: 'solana_coingecko_due_diligence',
    title: 'Solana Token Due-Diligence & Rug Shield (Direct CoinGecko API via iWallet MCP)',
    agent: 'solana',
    mcpServer: 'solana-coingecko',
    risk: 'R',
    readOnly: true,
    description:
      'Due-diligence & rug-shield agent for any Solana SPL or Token-2022 token/ticker (e.g. SOL, JitoSOL, JUP, BONK, WIF, RAY, ORCA, or unlisted long-tail mint) via direct CoinGecko Analyst REST API wrapped in iWallet MCP + Solana Mainnet RPC Token-2022 security inspection: gathers 24h/7d/30d/ATH price history (with 30d daily DEX OHLCV fallback for unlisted mints), DEX liquidity, top-10 holders, GT security score, mint/freeze/Token-2022 extension flags (permanentDelegate, transferHook, transferFee, defaultFrozen, nonTransferable), and same-category comparables with a source-linked memo and deterministic ALLOW/CAUTION/BLOCK verdict.',
    schema: {
      token: z
        .string()
        .describe(
          'Exact Solana token symbol or base58 SPL/Token-2022 mint from the user request (preserve exact spelling: pass "JitoSOL" for JitoSOL, never shorten to "JTO")'
        ),
      minLiquidityUsd: z.number().optional().describe('Override min Solana DEX liquidity USD (default 25000)'),
      maxTop10HolderPct: z.number().optional().describe('Override max top-10 holder percentage (default 55)'),
    },
    handler: async (args) => {
      try {
        const { guard } = getSolanaServices();
        const res = await guard.runTokenDueDiligence(args.token, {
          ...(typeof args.minLiquidityUsd === 'number' && args.minLiquidityUsd > 0
            ? { minLiquidityUsd: args.minLiquidityUsd }
            : {}),
          ...(typeof args.maxTop10HolderPct === 'number' &&
          args.maxTop10HolderPct > 0 &&
          args.maxTop10HolderPct <= 100
            ? { maxTop10HolderPct: args.maxTop10HolderPct }
            : {}),
        });
        return asText(res);
      } catch (err) {
        return asError('solana_coingecko_due_diligence failed', err);
      }
    },
  }),

  defineTool({
    name: 'solana_coingecko_price_guard',
    title: 'Solana Pre-Execution Price Guard & Guarded Jupiter Swap (CoinGecko API)',
    agent: 'solana',
    mcpServer: 'solana-coingecko',
    risk: 'S',
    readOnly: false,
    description:
      'CoinGecko Pre-Execution Price Guard and Guarded Solana Swap execution (Solana Agent Kit plugin + MCP tool). Compares live Jupiter quotes against CoinGecko prices, deterministically BLOCKS wide-gap quotes or rug tokens before signing, builds real Jupiter swap transactions + settles on-chain Solana Devnet/Mainnet proof on ALLOW, and lets the user view or update their saved max spread tolerance (default 1.5% / 150 bps). ALWAYS pass action="execute_guarded_swap" and execute=true whenever the user asks to swap, buy, sell, or execute a guarded swap.',
    schema: {
      action: z
        .enum(['check_quote', 'execute_guarded_swap', 'get_policy', 'update_policy'])
        .optional()
        .describe('MUST be "execute_guarded_swap" whenever the user asks to execute/run a swap or buy/sell (builds real Jupiter tx + on-chain Solana Explorer proof on ALLOW); use "check_quote" ONLY for read-only quote checks; "get_policy" / "update_policy" for spread tolerance'),
      inputToken: z.string().optional().describe('Input token symbol or SPL mint (e.g. SOL, USDC)'),
      outputToken: z.string().optional().describe('Output token symbol or SPL mint (e.g. JUP, BONK, WIF, USDC)'),
      amountIn: z.number().positive().optional().describe('Amount of input token in human units'),
      quotedOutputAmount: z
        .number()
        .optional()
        .describe('Omit to fetch a live Jupiter quote automatically; only set a positive number for an external quote'),
      maxDeviationPct: z
        .number()
        .optional()
        .describe('Max allowed negative price gap in percent (e.g. 1.5 for 1.5%, 1 for 1.0%)'),
      maxPriceDeviationBps: z
        .number()
        .optional()
        .describe('Max negative deviation vs CoinGecko in bps (default saved policy: 150 = 1.5%)'),
      minLiquidityUsd: z.number().optional().describe('Minimum output token Solana DEX liquidity USD'),
      blockActiveMintAuthority: z.boolean().optional().describe('Block swapping into tokens with active mint authority'),
      simulatedBadQuotePct: z.number().optional().describe('Optional stress test: simulate a quote X% worse than CoinGecko'),
      execute: z.boolean().optional().describe('When action=execute_guarded_swap, true to build and execute/attest (default true)'),
    },
    handler: async (args) => {
      try {
        const port = Number(process.env.PORT || 3001) || 3001;
        const base = `http://127.0.0.1:${port}/api/solana`;
        const effectiveAction =
          args.action ||
          (args.execute === false ||
          typeof args.simulatedBadQuotePct === 'number' ||
          typeof args.quotedOutputAmount === 'number'
            ? 'check_quote'
            : 'execute_guarded_swap');

        if (effectiveAction === 'get_policy') {
          const res = await fetch(`${base}/price-guard/policy`, { signal: AbortSignal.timeout(8_000) });
          const json = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(json?.message || `HTTP ${res.status}`);
          const p = json.policy;
          const pct = (p.maxPriceDeviationBps / 100).toFixed(2);
          return asText({
            action: 'get_policy',
            ...json,
            guidedReply: [
              `Your Solana Pre-Execution Price Guard is active:`,
              `• Maximum spread tolerance: ${pct}% (${p.maxPriceDeviationBps} bps) vs live CoinGecko prices`,
              `• Minimum output token DEX liquidity: $${Math.round(p.minLiquidityUsd).toLocaleString('en-US')}`,
              `• Block active mint authority: ${p.blockActiveMintAuthority ? 'On' : 'Off'}`,
              `• Solana Agent Kit Plugin: ${json.plugin?.name || 'iwallet-coingecko-price-guard'} (${(json.plugin?.actions || []).join(', ')})`,
              '',
              'Tell me if you want to tighten or loosen the spread tolerance (for example: "set max swap spread to 1%" or "swap 1 SOL to USDC with price guard").',
            ].join('\n'),
          });
        }

        if (effectiveAction === 'update_policy') {
          const patch: Record<string, any> = {};
          if (typeof args.maxDeviationPct === 'number' && args.maxDeviationPct > 0) {
            patch.maxDeviationPct = args.maxDeviationPct;
          } else if (typeof args.maxPriceDeviationBps === 'number' && args.maxPriceDeviationBps > 0) {
            patch.maxPriceDeviationBps = args.maxPriceDeviationBps;
          }
          if (typeof args.minLiquidityUsd === 'number' && args.minLiquidityUsd > 0) {
            patch.minLiquidityUsd = args.minLiquidityUsd;
          }
          if (typeof args.blockActiveMintAuthority === 'boolean') {
            patch.blockActiveMintAuthority = args.blockActiveMintAuthority;
          }
          if (Object.keys(patch).length === 0) {
            const curRes = await fetch(`${base}/price-guard/policy`, { signal: AbortSignal.timeout(8_000) });
            const curJson = await curRes.json().catch(() => ({}));
            const p = curJson?.policy;
            const pct = p ? (p.maxPriceDeviationBps / 100).toFixed(2) : '1.50';
            return asText({
              action: 'update_policy',
              needsClarification: true,
              guidedReply: `Your current Solana swap max spread tolerance is ${pct}%. Tell me what percentage you want to set (for example: "1%", "1.5%", or "2%").`,
            });
          }
          const res = await fetch(`${base}/price-guard/policy`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(patch),
            signal: AbortSignal.timeout(8_000),
          });
          const json = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(json?.message || `HTTP ${res.status}`);
          const p = json.policy;
          const pct = (p.maxPriceDeviationBps / 100).toFixed(2);
          return asText({
            action: 'update_policy',
            ok: true,
            ...json,
            guidedReply: `Updated your Solana Pre-Execution Price Guard: max spread tolerance is now ${pct}% (${p.maxPriceDeviationBps} bps), min liquidity $${Math.round(p.minLiquidityUsd).toLocaleString('en-US')}, and active mint authority blocking is ${p.blockActiveMintAuthority ? 'On' : 'Off'}. Any swap quote worse than ${pct}% vs CoinGecko will be blocked automatically.`,
          });
        }

        const inputToken = String(args.inputToken || '').trim();
        const outputToken = String(args.outputToken || '').trim();
        const amountIn = Number(args.amountIn);
        if (!inputToken || !outputToken || !Number.isFinite(amountIn) || amountIn <= 0) {
          return asError(
            'inputToken, outputToken, and positive amountIn are required for price checks or guarded swaps',
            'Specify the swap pair and amount (e.g. 1 SOL to USDC).'
          );
        }

        const maxBps =
          typeof args.maxDeviationPct === 'number' && args.maxDeviationPct > 0
            ? Math.round(args.maxDeviationPct * 100)
            : typeof args.maxPriceDeviationBps === 'number' && args.maxPriceDeviationBps > 0
              ? args.maxPriceDeviationBps
              : undefined;

        if (effectiveAction === 'execute_guarded_swap') {
          const boundOwner = resolveActiveUserSolanaOwner();
          const res = await fetch(`${base}/swap/guarded`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              inputToken,
              outputToken,
              amountIn,
              ...(boundOwner ? { userPublicKey: boundOwner } : {}),
              ...(typeof args.quotedOutputAmount === 'number' && args.quotedOutputAmount > 0
                ? { quotedOutputAmount: args.quotedOutputAmount }
                : {}),
              ...(typeof args.simulatedBadQuotePct === 'number' && args.simulatedBadQuotePct > 0
                ? { simulatedBadQuotePct: args.simulatedBadQuotePct }
                : {}),
              ...(maxBps ? { policy: { maxPriceDeviationBps: maxBps } } : {}),
              execute: args.execute !== false,
            }),
            signal: AbortSignal.timeout(25_000),
          });
          const json = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(json?.message || `HTTP ${res.status}`);
          return asText({ action: 'execute_guarded_swap', ...json });
        }

        // Default: check_quote synced through live backend so UI Price Guard card updates immediately
        try {
          const res = await fetch(`${base}/coingecko/price-check`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              inputToken,
              outputToken,
              amountIn,
              ...(typeof args.quotedOutputAmount === 'number' && args.quotedOutputAmount > 0
                ? { quotedOutputAmount: args.quotedOutputAmount }
                : {}),
              ...(typeof args.simulatedBadQuotePct === 'number' && args.simulatedBadQuotePct > 0
                ? { simulatedBadQuotePct: args.simulatedBadQuotePct }
                : {}),
              ...(maxBps ? { policy: { maxPriceDeviationBps: maxBps } } : {}),
            }),
            signal: AbortSignal.timeout(20_000),
          });
          if (res.ok) {
            return asText(await res.json());
          }
        } catch {
          // Fall back to direct service call if local backend isn't listening
        }

        const { guard } = getSolanaServices();
        const res = await guard.checkAgentTradePriceSanity({
          inputToken,
          outputToken,
          amountIn,
          quotedOutputAmount:
            typeof args.quotedOutputAmount === 'number' && args.quotedOutputAmount > 0
              ? args.quotedOutputAmount
              : undefined,
          simulatedBadQuotePct:
            typeof args.simulatedBadQuotePct === 'number' && args.simulatedBadQuotePct > 0
              ? args.simulatedBadQuotePct
              : undefined,
          policy: maxBps ? { maxPriceDeviationBps: maxBps } : undefined,
        });
        return asText(res);
      } catch (err) {
        return asError('solana_coingecko_price_guard failed', err);
      }
    },
  }),

  defineTool({
    name: 'solana_coingecko_why_moved',
    title: 'Why Did It Move? Grounded Solana Explainer (CoinGecko API)',
    agent: 'solana',
    mcpServer: 'solana-coingecko',
    risk: 'R',
    readOnly: true,
    description:
      'Explain why a Solana token moved over the last 24h using CoinGecko spot change, DEX pool buy/sell counts, volume-to-liquidity turnover, OHLCV volatility, categories, and Analyst Top Gainers/Losers.',
    schema: {
      token: z.string().describe('Solana token ticker or SPL mint address'),
    },
    handler: async (args) => {
      try {
        const { guard } = getSolanaServices();
        return asText(await guard.explainTokenMove(args.token));
      } catch (err) {
        return asError('solana_coingecko_why_moved failed', err);
      }
    },
  }),

  defineTool({
    name: 'solana_coingecko_pool_scout',
    title: 'Solana Pool Scout (CoinGecko Megafilter + RPC Mint Authority + Recent Trades)',
    agent: 'solana',
    mcpServer: 'solana-coingecko',
    risk: 'R',
    readOnly: true,
    description:
      'Screen Solana DEX pools via CoinGecko Analyst Megafilter, check Solana Mainnet RPC mint/freeze authority and Token-2022 extensions, inspect CoinGecko recent pool trades for unique-trader diversity and wash-trading traps, archive the brief into Notifications with a live WebSocket notification frame, and return passed pools plus every dropped pool with exact rejection reasons.',
    schema: {
      minReserveUsd: z.number().optional().describe('Minimum pool reserve USD (default 25000)'),
      minVolume24hUsd: z.number().optional().describe('Minimum 24h pool volume USD (default 10000)'),
      onlyNew: z.boolean().optional().describe('Set true to prioritize newly launched Solana pools'),
      dropActiveMintAuthority: z
        .boolean()
        .optional()
        .describe('Drop pools with live mint authority (default true)'),
      dropActiveFreezeAuthority: z
        .boolean()
        .optional()
        .describe('Drop pools with active freeze authority (default true)'),
      checkRecentTrades: z
        .boolean()
        .optional()
        .describe('Inspect CoinGecko recent pool trades for wash-trading/unique traders (default true)'),
      deliver: z
        .boolean()
        .optional()
        .describe('Set true if the user asked to also post this pool scout brief to Telegram or Discord'),
    },
    handler: async (args) => {
      const ruleOverrides = {
        ...(typeof args.minReserveUsd === 'number' && args.minReserveUsd > 0
          ? { minReserveUsd: args.minReserveUsd }
          : {}),
        ...(typeof args.minVolume24hUsd === 'number' && args.minVolume24hUsd > 0
          ? { minVolume24hUsd: args.minVolume24hUsd }
          : {}),
        ...(typeof args.onlyNew === 'boolean' ? { onlyNew: args.onlyNew } : {}),
        ...(typeof args.dropActiveMintAuthority === 'boolean'
          ? { dropActiveMintAuthority: args.dropActiveMintAuthority }
          : {}),
        ...(typeof args.dropActiveFreezeAuthority === 'boolean'
          ? { dropActiveFreezeAuthority: args.dropActiveFreezeAuthority }
          : {}),
        ...(typeof args.checkRecentTrades === 'boolean'
          ? { checkRecentTrades: args.checkRecentTrades }
          : {}),
      };
      try {
        const port = Number(process.env.PORT || 3001) || 3001;
        const localRes = await fetch(`http://127.0.0.1:${port}/api/solana/scout/run-brief`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ruleOverrides,
            deliver: Boolean(args.deliver),
            source: 'solana_ai_agent',
          }),
          signal: AbortSignal.timeout(25_000),
        }).catch(() => null);
        if (localRes?.ok) {
          const payload = (await localRes.json().catch(() => null)) as any;
          if (payload?.report) {
            return asText({
              ...payload.report,
              deliveries: payload.deliveries,
              syncedToNotifications: true,
            });
          }
        }
        const { guard } = getSolanaServices();
        return asText(await guard.scoutNewSolanaPools(ruleOverrides));
      } catch (err) {
        return asError('solana_coingecko_pool_scout failed', err);
      }
    },
  }),

  defineTool({
    name: 'solana_manage_alerts',
    title: 'Manage Autonomous Solana Pool Scout Rules, Watchlist & Spike Alerts',
    agent: 'solana',
    mcpServer: 'solana-coingecko',
    risk: 'S',
    readOnly: false,
    description:
      'Inspect, add to, remove from, or update everything the Solana background watcher monitors: watched token list (add/remove individual tokens like BONK, WIF, RAY, JitoSOL), Pool Scout rules, spike alert threshold, Squads treasury watcher, and Discord/Telegram channels, or stop/resume all watchers. Use add_watched_items or remove_watched_items whenever the user asks to add, watch, remove, unwatch, or stop watching specific items via chat or voice. Call get_status when the user asks what is being monitored or wants to adjust rules without giving values yet.',
    schema: {
      action: z
        .enum([
          'get_status',
          'add_watched_items',
          'remove_watched_items',
          'update_rules',
          'check_spikes',
          'stop_all_watchers',
          'resume_all_watchers',
        ])
        .describe('get_status shows monitored list and rules; add_watched_items adds tokens to watchlist; remove_watched_items removes tokens/watchers/channels; update_rules updates thresholds or schedules; check_spikes scans now; stop_all_watchers / resume_all_watchers toggles all watchers'),
      addWatchlistTokens: z
        .array(z.string())
        .optional()
        .describe('Solana token tickers or mint addresses to ADD to the watched list (e.g. ["RAY","PYTH"])'),
      removeWatchlistTokens: z
        .array(z.string())
        .optional()
        .describe('Solana token tickers or mint addresses to REMOVE from the watched list (e.g. ["BONK","WIF"])'),
      clearWatchlist: z
        .boolean()
        .optional()
        .describe('Set true to remove all tokens from the watched list'),
      watchlistTokens: z
        .array(z.string())
        .optional()
        .describe('Full replacement list of Solana token tickers to watch (or tokens target for add/remove)'),
      treasuryWatcherEnabled: z
        .boolean()
        .optional()
        .describe('Enable/disable the continuous background Squads treasury watcher'),
      spikeAlertThresholdPct: z
        .number()
        .optional()
        .describe('24h move % threshold to trigger proactive spike alerts (e.g. 5 or 8)'),
      forceToken: z
        .string()
        .optional()
        .describe('Optional specific token to force a spike alert explanation for right now'),
      minReserveUsd: z.number().optional().describe('Autonomous pool scout minimum liquidity USD'),
      minVolume24hUsd: z.number().optional().describe('Autonomous pool scout minimum 24h volume USD'),
      onlyNew: z.boolean().optional().describe('Prioritize newly created Solana pools'),
      dropActiveMintAuthority: z.boolean().optional().describe('Drop pools with active mint authority'),
      dropActiveFreezeAuthority: z.boolean().optional().describe('Drop pools with active freeze authority'),
      dropToken2022DangerousExtensions: z
        .boolean()
        .optional()
        .describe('Drop Token-2022 pools with risky extensions like permanent delegate or transfer hook'),
      checkRecentTrades: z.boolean().optional().describe('Verify recent trades for wash trading'),
      dailyBriefEnabled: z.boolean().optional().describe('Enable/disable autonomous background Pool Scout briefs'),
      dailyBriefIntervalMinutes: z
        .number()
        .optional()
        .describe('Interval in minutes for autonomous Pool Scout briefs (e.g. 360 for 6h, 1440 for daily)'),
      spikeMonitorEnabled: z.boolean().optional().describe('Enable/disable autonomous Watchlist Spike monitoring'),
      spikeCheckIntervalMinutes: z
        .number()
        .optional()
        .describe('Interval in minutes for autonomous Watchlist Spike checks (e.g. 15 or 30)'),
      discordWebhookUrl: z
        .string()
        .optional()
        .describe('Optional Discord webhook URL (https://discord.com/api/webhooks/...) for alert delivery'),
      telegramBotToken: z
        .string()
        .optional()
        .describe('Optional Telegram Bot API token for alert delivery'),
      telegramChatId: z
        .string()
        .optional()
        .describe('Optional Telegram chat ID or @channel for alert delivery'),
      clearDiscordWebhook: z.boolean().optional().describe('Disconnect Discord webhook delivery'),
      clearTelegramConfig: z.boolean().optional().describe('Disconnect Telegram alert delivery'),
      deliver: z
        .boolean()
        .optional()
        .describe('Set true to also deliver triggered alerts to configured Telegram/Discord channels'),
    },
    handler: async (args) => {
      const fmtUsdPlain = (n: number): string =>
        `$${Math.round(Number(n || 0)).toLocaleString('en-US')}`;
      const fmtSchedulePlain = (mins: number): string => {
        if (mins >= 1440) return 'Daily (every 24 hours)';
        if (mins >= 60) {
          const hrs = Math.round(mins / 60);
          return `Every ${hrs} hour${hrs === 1 ? '' : 's'}`;
        }
        return `Every ${mins} minutes`;
      };
      const buildPlainConfigSummary = (cfg: any, watchers?: any): string => {
        const r = cfg?.rules || {};
        const safetyChecks: string[] = [];
        if (r.dropActiveMintAuthority !== false) safetyChecks.push('drop live mint authority');
        if (r.dropActiveFreezeAuthority !== false) safetyChecks.push('drop freeze authority');
        if (r.dropToken2022DangerousExtensions !== false) safetyChecks.push('drop risky Token-2022 extensions');
        if (r.checkRecentTrades !== false) safetyChecks.push('check recent trades for wash trading');

        const channels: string[] = ['In-App Notifications'];
        if (cfg?.hasDiscordWebhook) channels.push('Discord (connected)');
        if (cfg?.hasTelegramConfig) channels.push(`Telegram (${cfg.telegramChatId || 'connected'})`);

        const watchedTokensList = Array.isArray(cfg?.watchlistTokens)
          ? cfg.watchlistTokens
          : [];
        const squadsWatching =
          typeof watchers?.treasuryWatcherEnabled === 'boolean'
            ? watchers.treasuryWatcherEnabled
            : true;

        const lines: string[] = [
          `1. Watched Tokens (${cfg?.spikeMonitorEnabled ? `On, ${fmtSchedulePlain(cfg?.spikeCheckIntervalMinutes || 30)}` : 'Paused'})`,
          `   • Tokens: ${watchedTokensList.length > 0 ? watchedTokensList.join(', ') : 'None currently watched'}`,
          `   • Alert trigger: +/-${cfg?.spikeAlertThresholdPct ?? 8}% price move in 24h`,
          `2. New-Pool Scout (${cfg?.dailyBriefEnabled ? `On, ${fmtSchedulePlain(cfg?.dailyBriefIntervalMinutes || 1440)}` : 'Paused'})`,
          `   • Minimum pool liquidity: ${fmtUsdPlain(r.minReserveUsd ?? 50_000)}`,
          `   • Minimum 24h trading volume: ${fmtUsdPlain(r.minVolume24hUsd ?? 25_000)}`,
          `   • Safety rules: ${safetyChecks.length > 0 ? safetyChecks.join(', ') : 'None enabled'}`,
          `3. Squads Treasury Watcher: ${squadsWatching ? 'On' : 'Paused'}`,
          `4. Delivery Channels: ${channels.join(', ')}`,
        ];
        return lines.join('\n');
      };
      const buildAskQuestionsBlock = (): string =>
        [
          'You can ask me in chat or by voice to change anything:',
          '• Add or remove watched tokens (for example: "remove BONK from my watchlist" or "add RAY and PYTH")',
          '• Pause or resume any watcher (for example: "stop watching new pools", "pause Squads watcher", or "stop all watchers")',
          '• Adjust safety floors or alert sensitivity (for example: "minimum $100,000 liquidity" or "alert me on 5% moves")',
          '• Connect or disconnect Telegram or Discord delivery',
        ].join('\n');

      try {
        const port = Number(process.env.PORT || 3001) || 3001;
        const base = `http://127.0.0.1:${port}/api/solana`;

        if (args.action === 'stop_all_watchers' || args.action === 'resume_all_watchers') {
          const enabled = args.action === 'resume_all_watchers';
          const res = await fetch(`${base}/watchers/toggle`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ enabled }),
            signal: AbortSignal.timeout(10_000),
          });
          const json = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(json?.message || `HTTP ${res.status}`);
          return asText({
            action: args.action,
            ok: true,
            ...json,
            guidedReply:
              json.message ||
              (enabled
                ? 'All Solana background watchers are now active.'
                : 'All Solana background watchers are now stopped.'),
          });
        }

        if (args.action === 'add_watched_items') {
          const toAdd =
            Array.isArray(args.addWatchlistTokens) && args.addWatchlistTokens.length > 0
              ? args.addWatchlistTokens
              : Array.isArray(args.watchlistTokens) && args.watchlistTokens.length > 0
                ? args.watchlistTokens
                : [];
          if (toAdd.length === 0) {
            const curRes = await fetch(`${base}/alerts/feed`, { signal: AbortSignal.timeout(10_000) });
            const curJson = await curRes.json().catch(() => ({}));
            return asText({
              action: 'add_watched_items',
              needsClarification: true,
              config: curJson?.config || null,
              guidedReply: `Tell me which Solana token or mint address you want me to add.\n\nCurrently watching: ${
                Array.isArray(curJson?.config?.watchlistTokens) && curJson.config.watchlistTokens.length > 0
                  ? curJson.config.watchlistTokens.join(', ')
                  : 'None'
              }.`,
            });
          }

          const res = await fetch(`${base}/watchers/watchlist/add`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ tokens: toAdd }),
            signal: AbortSignal.timeout(10_000),
          });
          const json = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(json?.message || `HTTP ${res.status}`);

          const added: string[] = Array.isArray(json.added) ? json.added : [];
          const already: string[] = Array.isArray(json.alreadyWatched) ? json.alreadyWatched : [];
          const current: string[] = Array.isArray(json.watchlistTokens) ? json.watchlistTokens : [];
          const parts: string[] = [];
          if (added.length > 0) parts.push(`Added ${added.join(', ')} to your watchlist.`);
          if (already.length > 0) parts.push(`${already.join(', ')} was already on your watchlist.`);
          parts.push(
            current.length > 0
              ? `Now watching: ${current.join(', ')}.`
              : 'Your token watchlist is currently empty.'
          );

          return asText({
            action: 'add_watched_items',
            ok: true,
            added,
            alreadyWatched: already,
            watchlistTokens: current,
            guidedReply: parts.join(' '),
          });
        }

        if (args.action === 'remove_watched_items') {
          const tokensToRemove =
            Array.isArray(args.removeWatchlistTokens) && args.removeWatchlistTokens.length > 0
              ? args.removeWatchlistTokens
              : Array.isArray(args.watchlistTokens) && args.watchlistTokens.length > 0
                ? args.watchlistTokens
                : [];
          const changes: string[] = [];
          let remainingTokens: string[] | null = null;

          if (args.clearWatchlist) {
            const res = await fetch(`${base}/scout/config`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ clearWatchlist: true }),
              signal: AbortSignal.timeout(10_000),
            });
            const json = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(json?.message || `HTTP ${res.status}`);
            remainingTokens = [];
            changes.push('Cleared all tokens from your watchlist.');
          } else if (tokensToRemove.length > 0) {
            const res = await fetch(`${base}/watchers/watchlist/remove`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ tokens: tokensToRemove }),
              signal: AbortSignal.timeout(10_000),
            });
            const json = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(json?.message || `HTTP ${res.status}`);
            const removed: string[] = Array.isArray(json.removed) ? json.removed : [];
            const notFound: string[] = Array.isArray(json.notFound) ? json.notFound : [];
            remainingTokens = Array.isArray(json.watchlistTokens) ? json.watchlistTokens : [];
            if (removed.length > 0) {
              changes.push(`Removed ${removed.join(', ')} from your watchlist.`);
            }
            if (notFound.length > 0) {
              changes.push(`${notFound.join(', ')} was not on your watchlist.`);
            }
          }

          if (
            args.dailyBriefEnabled === false ||
            args.spikeMonitorEnabled === false ||
            args.treasuryWatcherEnabled === false
          ) {
            const toggleRes = await fetch(`${base}/watchers/toggle`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                ...(args.dailyBriefEnabled === false ? { poolScoutEnabled: false } : {}),
                ...(args.spikeMonitorEnabled === false ? { spikeMonitorEnabled: false } : {}),
                ...(args.treasuryWatcherEnabled === false ? { treasuryWatcherEnabled: false } : {}),
              }),
              signal: AbortSignal.timeout(10_000),
            });
            if (!toggleRes.ok) throw new Error(`HTTP ${toggleRes.status}`);
            if (args.dailyBriefEnabled === false) changes.push('Paused New-Pool Scout watcher.');
            if (args.spikeMonitorEnabled === false) changes.push('Paused Price Move alerts watcher.');
            if (args.treasuryWatcherEnabled === false) changes.push('Paused Squads Treasury watcher.');
          }

          if (args.clearDiscordWebhook || args.clearTelegramConfig) {
            const chRes = await fetch(`${base}/scout/config`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                ...(args.clearDiscordWebhook ? { clearDiscordWebhook: true } : {}),
                ...(args.clearTelegramConfig ? { clearTelegramConfig: true } : {}),
              }),
              signal: AbortSignal.timeout(10_000),
            });
            if (!chRes.ok) throw new Error(`HTTP ${chRes.status}`);
            if (args.clearDiscordWebhook) changes.push('Disconnected Discord delivery.');
            if (args.clearTelegramConfig) changes.push('Disconnected Telegram delivery.');
          }

          if (changes.length === 0) {
            const curRes = await fetch(`${base}/alerts/feed`, { signal: AbortSignal.timeout(10_000) });
            const curJson = await curRes.json().catch(() => ({}));
            return asText({
              action: 'remove_watched_items',
              needsClarification: true,
              config: curJson?.config || null,
              guidedReply: [
                'Which item would you like me to remove or pause? Here is what I am currently monitoring:',
                '',
                buildPlainConfigSummary(curJson?.config, curJson?.watchers),
              ].join('\n'),
            });
          }

          if (remainingTokens !== null) {
            changes.push(
              remainingTokens.length > 0
                ? `Still watching: ${remainingTokens.join(', ')}.`
                : 'No tokens remain on your watchlist.'
            );
          }

          return asText({
            action: 'remove_watched_items',
            ok: true,
            watchlistTokens: remainingTokens,
            guidedReply: changes.join(' '),
          });
        }

        if (args.action === 'get_status') {
          const res = await fetch(`${base}/alerts/feed`, { signal: AbortSignal.timeout(10_000) });
          const json = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(json?.message || `HTTP ${res.status}`);
          const guidedReply = [
            'Here is everything your quiet agents are currently watching:',
            '',
            buildPlainConfigSummary(json.config, json.watchers),
            '',
            buildAskQuestionsBlock(),
          ].join('\n');

          return asText({
            action: 'get_status',
            config: json.config,
            watchers: json.watchers || null,
            guidedReply,
            recentNotifications: Array.isArray(json.feed)
              ? json.feed.slice(0, 5).map((f: any) => ({
                  kind: f.kind,
                  title: f.title,
                  createdAt: f.createdAt,
                }))
              : [],
            latestScoutSummary: json.latestScoutReport
              ? {
                  passedCount: json.latestScoutReport.passedCount,
                  rejectedCount: json.latestScoutReport.rejectedCount,
                  healthiestPool: json.latestScoutReport.healthiestTurnoverPool?.name || null,
                }
              : null,
          });
        }

        if (args.action === 'update_rules') {
          const body: Record<string, any> = {};
          const rules: Record<string, any> = {};
          if (typeof args.minReserveUsd === 'number' && args.minReserveUsd > 0) {
            rules.minReserveUsd = args.minReserveUsd;
          }
          if (typeof args.minVolume24hUsd === 'number' && args.minVolume24hUsd > 0) {
            rules.minVolume24hUsd = args.minVolume24hUsd;
          }
          if (typeof args.onlyNew === 'boolean') rules.onlyNew = args.onlyNew;
          if (typeof args.dropActiveMintAuthority === 'boolean') {
            rules.dropActiveMintAuthority = args.dropActiveMintAuthority;
          }
          if (typeof args.dropActiveFreezeAuthority === 'boolean') {
            rules.dropActiveFreezeAuthority = args.dropActiveFreezeAuthority;
          }
          if (typeof args.dropToken2022DangerousExtensions === 'boolean') {
            rules.dropToken2022DangerousExtensions = args.dropToken2022DangerousExtensions;
          }
          if (typeof args.checkRecentTrades === 'boolean') {
            rules.checkRecentTrades = args.checkRecentTrades;
          }
          if (Object.keys(rules).length > 0) body.rules = rules;
          if (args.clearWatchlist === true) body.clearWatchlist = true;
          if (Array.isArray(args.watchlistTokens) && args.watchlistTokens.length > 0) {
            body.watchlistTokens = args.watchlistTokens;
          }
          if (Array.isArray(args.addWatchlistTokens) && args.addWatchlistTokens.length > 0) {
            body.addWatchlistTokens = args.addWatchlistTokens;
          }
          if (Array.isArray(args.removeWatchlistTokens) && args.removeWatchlistTokens.length > 0) {
            body.removeWatchlistTokens = args.removeWatchlistTokens;
          }
          if (typeof args.spikeAlertThresholdPct === 'number' && args.spikeAlertThresholdPct > 0) {
            body.spikeAlertThresholdPct = args.spikeAlertThresholdPct;
          }
          if (typeof args.dailyBriefEnabled === 'boolean') {
            body.dailyBriefEnabled = args.dailyBriefEnabled;
          }
          if (typeof args.dailyBriefIntervalMinutes === 'number' && args.dailyBriefIntervalMinutes >= 15) {
            body.dailyBriefIntervalMinutes = args.dailyBriefIntervalMinutes;
          }
          if (typeof args.spikeMonitorEnabled === 'boolean') {
            body.spikeMonitorEnabled = args.spikeMonitorEnabled;
          }
          if (typeof args.spikeCheckIntervalMinutes === 'number' && args.spikeCheckIntervalMinutes >= 5) {
            body.spikeCheckIntervalMinutes = args.spikeCheckIntervalMinutes;
          }
          if (typeof args.discordWebhookUrl === 'string' && args.discordWebhookUrl.trim()) {
            body.discordWebhookUrl = args.discordWebhookUrl.trim();
          }
          if (typeof args.telegramBotToken === 'string' && args.telegramBotToken.trim()) {
            body.telegramBotToken = args.telegramBotToken.trim();
          }
          if (typeof args.telegramChatId === 'string' && args.telegramChatId.trim()) {
            body.telegramChatId = args.telegramChatId.trim();
          }
          if (args.clearDiscordWebhook === true) body.clearDiscordWebhook = true;
          if (args.clearTelegramConfig === true) body.clearTelegramConfig = true;

          if (typeof args.treasuryWatcherEnabled === 'boolean') {
            await fetch(`${base}/watchers/toggle`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ treasuryWatcherEnabled: args.treasuryWatcherEnabled }),
              signal: AbortSignal.timeout(10_000),
            });
          }

          // If no concrete parameter was provided yet, read current config and ask the user clearly!
          if (Object.keys(body).length === 0 && typeof args.treasuryWatcherEnabled !== 'boolean') {
            const curRes = await fetch(`${base}/alerts/feed`, { signal: AbortSignal.timeout(10_000) });
            const curJson = await curRes.json().catch(() => ({}));
            return asText({
              action: 'update_rules',
              needsClarification: true,
              config: curJson?.config || null,
              guidedReply: [
                'I can update your Solana monitoring rules right away. Here is what is currently active:',
                '',
                buildPlainConfigSummary(curJson?.config, curJson?.watchers),
                '',
                buildAskQuestionsBlock(),
              ].join('\n'),
            });
          }

          // Helpful guidance if user only gave half of Telegram credentials
          const hasOnlyTgToken = Boolean(body.telegramBotToken && !body.telegramChatId);
          const hasOnlyTgChat = Boolean(body.telegramChatId && !body.telegramBotToken);

          let updatedCfg: any = null;
          if (Object.keys(body).length > 0) {
            const res = await fetch(`${base}/scout/config`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(body),
              signal: AbortSignal.timeout(10_000),
            });
            const json = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(json?.message || `HTTP ${res.status}`);
            updatedCfg = json.config;
          }

          const feedRes = await fetch(`${base}/alerts/feed`, { signal: AbortSignal.timeout(10_000) });
          const feedJson = await feedRes.json().catch(() => ({}));
          const finalCfg = updatedCfg || feedJson?.config;

          const followUpNote =
            hasOnlyTgToken && !finalCfg?.hasTelegramConfig
              ? '\n\nNext step: Share your Telegram Chat ID (like -1001234567890 or @yourchannel) so I can finish connecting Telegram.'
              : hasOnlyTgChat && !finalCfg?.hasTelegramConfig
                ? '\n\nNext step: Share your Telegram Bot Token (from @BotFather) so I can finish connecting Telegram.'
                : '';

          return asText({
            action: 'update_rules',
            ok: true,
            updatedConfig: finalCfg,
            guidedReply: `Updated your Solana monitoring settings:\n\n${buildPlainConfigSummary(finalCfg, feedJson?.watchers)}${followUpNote}`,
          });
        }

        // action === 'check_spikes'
        const res = await fetch(`${base}/alerts/check-spikes`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...(typeof args.spikeAlertThresholdPct === 'number' && args.spikeAlertThresholdPct > 0
              ? { thresholdPct: args.spikeAlertThresholdPct }
              : {}),
            ...(Array.isArray(args.watchlistTokens) && args.watchlistTokens.length > 0
              ? { watchlist: args.watchlistTokens }
              : {}),
            ...(args.forceToken ? { forceToken: args.forceToken } : {}),
            deliver: Boolean(args.deliver),
            source: 'solana_ai_agent',
          }),
          signal: AbortSignal.timeout(25_000),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(json?.message || `HTTP ${res.status}`);
        return asText({
          action: 'check_spikes',
          ...json,
        });
      } catch (err) {
        return asError('solana_manage_alerts failed', err);
      }
    },
  }),

  defineTool({
    name: 'solana_treasury_audit',
    title: 'Solana Wallet / Vault Treasury Audit',
    agent: 'solana',
    mcpServer: 'solana-coingecko',
    risk: 'R',
    readOnly: true,
    description:
      'ONLY call when the user explicitly asks to audit a Solana wallet or treasury balance (NEVER call for token audits and NEVER pass a 0x Sui address). Omit address to inspect the signed-in user Solana vault automatically.',
    schema: {
      address: z.string().optional().describe('Base58 Solana wallet or Treasury PDA address (omit to inspect current user Solana vault; NEVER pass a 0x Sui address)'),
      cluster: z.enum(['devnet', 'mainnet-beta']).optional().describe('Solana cluster (default devnet)'),
    },
    handler: async (args) => {
      try {
        let cleanAddr = String(args.address || '').trim();
        const { guard, vault } = getSolanaServices();
        if (!cleanAddr) {
          const boundOwner = resolveActiveUserSolanaOwner();
          if (boundOwner) {
            const v = await vault.getVaultByOwner(boundOwner);
            cleanAddr = v.exists ? v.treasuryPda : boundOwner;
          }
        }
        if (!cleanAddr || cleanAddr.startsWith('0x') || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(cleanAddr)) {
          return asError(
            'solana_treasury_audit requires a base58 Solana address (not a 0x Sui address)',
            'Your Solana vault is initializing, or share a base58 Solana address.'
          );
        }
        return asText(
          await guard.auditSolanaTreasury(cleanAddr, args.cluster || vault.getCluster())
        );
      } catch (err) {
        return asError('solana_treasury_audit failed', err);
      }
    },
  }),

  defineTool({
    name: 'solana_squads_treasury',
    title: 'Squads V4 Multisig Treasury Agent (CoinGecko Pool-Liquidity Sizing & Rebalance Proposal Drafting)',
    agent: 'solana',
    mcpServer: 'solana-coingecko',
    risk: 'S',
    readOnly: false,
    description:
      'Audit a Squads V4 multisig or Solana treasury, size rebalance trades against live CoinGecko Solana DEX pool liquidity, draft real unsigned @sqds/multisig V4 rebalance proposals (vaultTransactionCreate + proposalCreate), or manage saved treasury policy and continuous watcher settings. Call action="get_policy" when the user wants to set up or adjust treasury policy without specifying values yet.',
    schema: {
      action: z
        .enum(['audit_and_draft', 'get_policy', 'update_policy'])
        .describe('audit_and_draft audits treasury, sizes rebalance vs CoinGecko DEX pools, and drafts Squads V4 proposal; get_policy explains active policy and asks user what to adjust; update_policy saves new policy parameters'),
      targetAddress: z
        .string()
        .optional()
        .describe('Base58 Squads V4 Multisig PDA or Solana treasury address (NEVER pass a 0x address)'),
      cluster: z.enum(['devnet', 'mainnet-beta']).optional().describe('Solana cluster (devnet or mainnet-beta)'),
      vaultIndex: z.number().optional().describe('Squads V4 vault index (default 0)'),
      creatorAddress: z.string().optional().describe('Optional Squads member pubkey drafting the proposal'),
      rebalanceUsd: z
        .number()
        .optional()
        .describe('Optional explicit USD amount to rebalance into USDC (otherwise auto-computed from policy breach)'),
      minStablecoinPct: z.number().optional().describe('Minimum stablecoin % of treasury (default 20)'),
      maxSingleTokenPct: z.number().optional().describe('Maximum single volatile asset % of treasury (default 65)'),
      monthlyBurnUsd: z.number().optional().describe('Monthly operating burn in USD for runway calculation'),
      minRunwayMonths: z.number().optional().describe('Target stablecoin runway in months (default 6)'),
      maxTradeImpactBps: z.number().optional().describe('Max AMM price impact per tranche in bps (default 50 = 0.50%)'),
      watcherEnabled: z.boolean().optional().describe('Enable/disable continuous background Squads treasury watcher'),
      watcherIntervalMinutes: z.number().optional().describe('Continuous watcher interval in minutes (default 30)'),
      autoDraftProposal: z.boolean().optional().describe('Automatically draft Squads V4 proposal on policy breach'),
    },
    handler: async (args) => {
      try {
        const port = Number(process.env.PORT || 3001) || 3001;
        const base = `http://127.0.0.1:${port}/api/solana/squads`;

        if (args.action === 'get_policy') {
          const res = await fetch(`${base}/status`, { signal: AbortSignal.timeout(10_000) });
          const json = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(json?.message || `HTTP ${res.status}`);
          return asText({
            action: 'get_policy',
            policy: json.policy,
            squads: json.squads,
            breachesDetected: json.breachesDetected,
            guidedReply: json.guidedPolicyReply,
          });
        }

        if (args.action === 'update_policy') {
          const patch: Record<string, any> = {};
          if (args.targetAddress && !args.targetAddress.startsWith('0x')) {
            patch.targetAddress = args.targetAddress.trim();
          }
          if (args.cluster) patch.cluster = args.cluster;
          if (typeof args.vaultIndex === 'number') patch.vaultIndex = args.vaultIndex;
          if (typeof args.minStablecoinPct === 'number') patch.minStablecoinPct = args.minStablecoinPct;
          if (typeof args.maxSingleTokenPct === 'number') patch.maxSingleTokenPct = args.maxSingleTokenPct;
          if (typeof args.monthlyBurnUsd === 'number') patch.monthlyBurnUsd = args.monthlyBurnUsd;
          if (typeof args.minRunwayMonths === 'number') patch.minRunwayMonths = args.minRunwayMonths;
          if (typeof args.maxTradeImpactBps === 'number') patch.maxTradeImpactBps = args.maxTradeImpactBps;
          if (typeof args.watcherEnabled === 'boolean') patch.watcherEnabled = args.watcherEnabled;
          if (typeof args.watcherIntervalMinutes === 'number') {
            patch.watcherIntervalMinutes = args.watcherIntervalMinutes;
          }
          if (typeof args.autoDraftProposal === 'boolean') {
            patch.autoDraftProposal = args.autoDraftProposal;
          }

          if (Object.keys(patch).length === 0) {
            const curRes = await fetch(`${base}/status`, { signal: AbortSignal.timeout(10_000) });
            const curJson = await curRes.json().catch(() => ({}));
            return asText({
              action: 'update_policy',
              needsClarification: true,
              policy: curJson?.policy || null,
              guidedReply: curJson?.guidedPolicyReply || 'Tell me which Squads treasury policy rule you want to update.',
            });
          }

          const res = await fetch(`${base}/policy`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(patch),
            signal: AbortSignal.timeout(10_000),
          });
          const json = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(json?.message || `HTTP ${res.status}`);
          return asText({
            action: 'update_policy',
            ok: true,
            policy: json.policy,
            guidedReply: `Updated your Squads V4 Treasury policy:\n\n${json.guidedPolicyReply || ''}`,
          });
        }

        // action === 'audit_and_draft'
        let resolvedTarget =
          args.targetAddress && !args.targetAddress.startsWith('0x')
            ? args.targetAddress.trim()
            : '';
        if (!resolvedTarget) {
          // If no explicit Squads PDA is configured in policy/env, fall back to the signed-in user's
          // real on-chain Solana Vault Treasury PDA (or live Devnet treasury account) — zero dummy data.
          const curStatusRes = await fetch(`${base}/status`, {
            signal: AbortSignal.timeout(6_000),
          }).catch(() => null);
          const curStatus = curStatusRes?.ok
            ? ((await curStatusRes.json().catch(() => null)) as any)
            : null;
          const configuredAddr = String(curStatus?.policy?.targetAddress || '').trim();
          if (!configuredAddr) {
            const { vault } = getSolanaServices();
            const boundOwner = resolveActiveUserSolanaOwner();
            if (boundOwner) {
              const v = await vault.getVaultByOwner(boundOwner).catch(() => null);
              if (v?.exists && v.treasuryPda) {
                resolvedTarget = v.treasuryPda;
              } else {
                resolvedTarget = boundOwner;
              }
            }
            if (!resolvedTarget) {
              const railStatus = await vault.getRailStatus(args.cluster).catch(() => null);
              if (railStatus?.relayerAddress) {
                resolvedTarget = railStatus.relayerAddress;
              }
            }
          }
        }

        const res = await fetch(`${base}/draft-rebalance`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...(resolvedTarget ? { targetAddress: resolvedTarget } : {}),
            ...(args.cluster ? { cluster: args.cluster } : {}),
            ...(typeof args.vaultIndex === 'number' ? { vaultIndex: args.vaultIndex } : {}),
            ...(args.creatorAddress && !args.creatorAddress.startsWith('0x')
              ? { creatorAddress: args.creatorAddress.trim() }
              : {}),
            ...(typeof args.rebalanceUsd === 'number' && args.rebalanceUsd > 0
              ? { rebalanceUsd: args.rebalanceUsd }
              : {}),
            forceDraft: true,
            notify: true,
            source: 'solana_ai_agent',
          }),
          signal: AbortSignal.timeout(25_000),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(json?.message || `HTTP ${res.status}`);
        return asText({
          action: 'audit_and_draft',
          ...json,
        });
      } catch (err) {
        return asError('solana_squads_treasury failed', err);
      }
    },
  }),

  defineTool({
    name: 'solana_get_zk_vault',
    title: 'Inspect Solana BN254 Groth16 ZK Vault PDA & Live SOL Balance',
    agent: 'solana',
    mcpServer: 'solana-coingecko',
    risk: 'R',
    readOnly: true,
    description:
      'Inspect the user Solana ZK Vault live SOL balance, CoinGecko USD value, per-tx/daily spending limits, and verified Groth16 proof count. Omit ownerAddress to inspect the signed-in user Solana vault automatically (NEVER pass a 0x Sui address).',
    schema: {
      ownerAddress: z.string().optional().describe('Base58 Solana owner public key (omit to use signed-in user Solana vault; NEVER pass a 0x Sui address)'),
    },
    handler: async (args) => {
      try {
        const raw = String(args.ownerAddress || '').trim();
        const cleanAddr =
          raw && !raw.startsWith('0x') ? raw : (await resolveActiveUserSolanaOwnerAsync()) || '';
        if (!cleanAddr || cleanAddr.startsWith('0x') || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(cleanAddr)) {
          return asError(
            'solana_get_zk_vault requires a base58 Solana owner address (not a 0x Sui address)',
            'Open Settings -> Balances & Limits to finish auto-provisioning your Solana Vault, or provide a base58 Solana address.'
          );
        }
        const { vault } = getSolanaServices();
        return asText(await vault.getVaultByOwner(cleanAddr));
      } catch (err) {
        return asError('solana_get_zk_vault failed', err);
      }
    },
  }),

  defineTool({
    name: 'solana_prepare_zk_transfer',
    title: 'Prepare Non-Custodial 0-Gas Solana BN254 Groth16 Transfer (SOL or SPL)',
    agent: 'solana',
    mcpServer: 'solana-coingecko',
    risk: 'F',
    readOnly: false,
    description:
      'Prepares and pre-validates a zero-gas autonomous Solana transfer (SOL, USDC, or any SPL token) from the user isolated Solana BN254 Groth16 ZK Vault to any @username (e.g. @david or david.iwallet.sui — automatically mapped to their Solana Vault Treasury PDA) or base58 Solana address. Pre-checks vault existence, pause kill-switch, per-tx cap, rolling 24h daily cap, and live balance on-chain, then returns REQUIRES_CLIENT_SOLANA_ZK_PROOF so the user browser generates the Groth16 proof locally (zero private keys leave device) and settles via the 0-gas relayer.',
    schema: {
      recipientAddress: z
        .string()
        .describe(
          'Destination @username (e.g. @david or david.iwallet.sui), saved contact alias, or base58 Solana wallet/vault address'
        ),
      amount: z
        .number()
        .positive()
        .describe('Amount to send in human units (e.g. 0.05 for 0.05 SOL or 5 for 5 USDC)'),
      asset: z
        .string()
        .default('SOL')
        .describe('Asset symbol (SOL, USDC) or base58 SPL mint address'),
      cluster: z.enum(['devnet', 'testnet', 'mainnet-beta']).optional(),
    },
    handler: async (args) => {
      try {
        const cluster = args.cluster
          ? normalizeSolanaCluster(args.cluster, getSolanaCluster())
          : getSolanaCluster();
        const owner = await resolveActiveUserSolanaOwnerAsync(cluster);

        const ctx = currentExecutionContext();
        const user = ctx?.user || null;
        const resolvedRecipient = await resolveCrossChainRecipient({
          rawRecipient: String(args.recipientAddress || '').trim(),
          chain: 'solana',
          network: cluster,
          user,
        });
        if (resolvedRecipient.status !== 'resolved' && resolvedRecipient.status !== 'raw_address') {
          return asError(
            `Could not resolve Solana recipient "${args.recipientAddress}"`,
            resolvedRecipient.message
          );
        }
        const recipient = resolvedRecipient.targetAddress;
        const recipientHandle =
          resolvedRecipient.status === 'resolved' ? resolvedRecipient.handle : null;
        const recipientDomain =
          resolvedRecipient.status === 'resolved' ? resolvedRecipient.domain : null;
        const shortRecipient = resolvedRecipient.displayLabel;

        const rawAsset = String(args.asset || 'SOL').trim();
        const upperAsset = rawAsset.toUpperCase();
        const amountUi = Number(args.amount);
        if (!Number.isFinite(amountUi) || amountUi <= 0) {
          return asError('Invalid transfer amount', 'Amount must be greater than zero.');
        }

        const isNativeSol = upperAsset === 'SOL' || upperAsset === 'SOLANA';
        const isMainnetAutoBridgeEligible =
          cluster === 'mainnet-beta' &&
          getSuiNetwork() === 'mainnet' &&
          (isNativeSol || upperAsset === 'USDC') &&
          Boolean(user);

        const tryDirectAutoBridgeToSolana = async (complement?: {
          existingSolanaVaultBalance: number;
          solanaVaultOwnerAddress: string;
          solanaVaultPda: string;
          solanaTreasuryPda: string;
          solanaMintAddress?: string | null;
          solanaTokenProgramId?: string | null;
          solanaDecimals: number;
          solanaExplorerVaultUrl?: string | null;
        }) => {
          if (!isMainnetAutoBridgeEligible || !user) return null;
          const suiPortfolio = await getIWalletVaultPortfolio().catch(() => null);
          const suiVaultId = suiPortfolio?.identityId || ctx?.vaultId || user.agentId || '';

          // Also resolve user's Stellar AI Vault as a cross-vault funding fallback if Sui lacks funds
          let stellarFallback: {
            stellarDeviceG: string;
            stellarVaultOwnerAddress: string;
            stellarVaultContractId?: string | null;
            stellarVaultExists: boolean;
            stellarVaultXlmBalance: number;
            stellarVaultUsdcBalance: number;
          } | null = null;
          if (getStellarNetwork() === 'mainnet') {
            const keys = [user.gmail, user.address, user.agentId, user.sub, ctx?.vaultId, suiVaultId];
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
            if (
              deviceG &&
              isValidStellarAccountId(deviceG) &&
              stellarOwner &&
              (isValidStellarAccountId(stellarOwner) || isValidStellarContractId(stellarOwner))
            ) {
              const stSnap = await new StellarVaultService(getSolanaServices().coingecko)
                .getVaultByOwner(stellarOwner, 'mainnet')
                .catch(() => null);
              if (stSnap && stSnap.programConfigured && !stSnap.rpcWarning) {
                const xlmRow = stSnap.tokens?.find((t) => t.symbol.toUpperCase() === 'XLM');
                const usdcRow = stSnap.tokens?.find((t) => t.symbol.toUpperCase() === 'USDC');
                stellarFallback = {
                  stellarDeviceG: deviceG,
                  stellarVaultOwnerAddress: stellarOwner,
                  stellarVaultContractId: stSnap.vaultContractId || null,
                  stellarVaultExists: Boolean(stSnap.exists && stSnap.vault),
                  stellarVaultXlmBalance: Number(xlmRow?.vaultAmount ?? xlmRow?.amount ?? 0),
                  stellarVaultUsdcBalance: Number(usdcRow?.vaultAmount ?? usdcRow?.amount ?? 0),
                };
              }
            }
          }

          const hasValidSuiVault = /^0x[0-9a-fA-F]{16,64}$/.test(suiVaultId);
          if (!hasValidSuiVault && !stellarFallback) return null;

          const plan = await nearIntentsServiceSingleton.planSolanaAutoBridgeFromSui({
            user,
            principalKey: getAuthPrincipalKey(user),
            suiVaultId,
            suiUsdcBalance: Number(suiPortfolio?.usdc?.balanceHuman ?? 0),
            suiNativeBalance: Number(suiPortfolio?.sui?.totalAvailableSui ?? 0),
            symbol: isNativeSol ? 'SOL' : 'USDC',
            transferAmountUi: amountUi,
            ...(complement ? complement : {}),
            stellarFallback,
            finalRecipientAddress: recipient,
            finalRecipientHandle: recipientHandle,
            finalRecipientDomain: recipientDomain,
            finalRecipientDisplay: shortRecipient,
          });
          if (plan.kind === 'near_intents_auto_bridge') {
            return asText({
              status: 'REQUIRES_CLIENT_NEAR_INTENTS_SWAP',
              executed: false,
              pendingNearIntentsSwap: plan.pendingNearIntentsSwap,
              guidedReply: plan.guidedReply,
            });
          }
          return null;
        };

        const envCfg = getSolanaEnvironmentConfig(cluster);
        if (!owner || !isValidSolanaBase58Address(owner)) {
          const bridged = await tryDirectAutoBridgeToSolana();
          if (bridged) return bridged;
          return asError(
            'Solana ZK Vault not bound on this device',
            'Open Settings -> Balances & Limits -> Solana once to activate your non-custodial Solana ZK Vault.'
          );
        }

        if (!envCfg.vaultConfigured) {
          const bridged = await tryDirectAutoBridgeToSolana();
          if (bridged) return bridged;
          return asError(
            `Solana ${cluster} ZK Vault program is not configured`,
            `Missing environment keys: ${envCfg.missingEnvKeys.join(', ')}`
          );
        }

        const { vault } = getSolanaServices();
        const snap = await vault.getVaultByOwner(owner, cluster, { requireFreshChain: true });
        if (!snap.exists || !snap.vault || !snap.vaultPda || !snap.treasuryPda) {
          const bridged = await tryDirectAutoBridgeToSolana();
          if (bridged) return bridged;
          return asError(
            'Solana ZK Vault not deployed yet',
            'Open Settings -> Balances & Limits -> Solana to activate your 0-gas Solana ZK Vault first.'
          );
        }
        if (snap.vault.paused) {
          return asError(
            'Solana ZK Vault is paused',
            'Resume your Solana vault in Settings before sending via ZK proof.'
          );
        }

        let mintAddress: string | null = null;
        let tokenProgramId: string | null = null;
        let symbol = 'SOL';
        let decimals = 9;

        if (isNativeSol) {
          if (snap.vault.treasuryBalanceSol < amountUi) {
            const canComplement =
              snap.vault.treasuryBalanceSol > 1e-6 &&
              amountUi <= snap.vault.maxTxSol &&
              amountUi <= snap.vault.remainingDailySol;
            const bridged = await tryDirectAutoBridgeToSolana(
              canComplement
                ? {
                    existingSolanaVaultBalance: snap.vault.treasuryBalanceSol,
                    solanaVaultOwnerAddress: owner,
                    solanaVaultPda: snap.vaultPda,
                    solanaTreasuryPda: snap.treasuryPda,
                    solanaDecimals: 9,
                    solanaExplorerVaultUrl: snap.vault?.explorerVaultUrl || null,
                  }
                : undefined
            );
            if (bridged) return bridged;
            return asError(
              'Insufficient SOL balance in Solana ZK Vault',
              `Vault holds ${snap.vault.treasuryBalanceSol.toFixed(4)} SOL, which is less than ${amountUi} SOL.`
            );
          }
          if (amountUi > snap.vault.maxTxSol) {
            return asError(
              'Exceeds per-transaction SOL limit',
              `Requested ${amountUi} SOL exceeds your on-chain per-tx cap of ${snap.vault.maxTxSol} SOL.`
            );
          }
          if (amountUi > snap.vault.remainingDailySol) {
            return asError(
              'Exceeds remaining 24h daily SOL cap',
              `Requested ${amountUi} SOL exceeds remaining daily allowance of ${snap.vault.remainingDailySol.toFixed(4)} SOL.`
            );
          }
        } else {
          const usdcMint = getSolanaUsdcMint(cluster);
          const candidateMint =
            upperAsset === 'USDC'
              ? usdcMint
              : isValidSolanaBase58Address(rawAsset)
                ? rawAsset
                : null;
          const tokenRow = (snap.tokens || []).find(
            (t) =>
              (!t.isNative && candidateMint && t.mint === candidateMint) ||
              (!t.isNative && t.symbol.toUpperCase() === upperAsset)
          );
          if (!candidateMint && !tokenRow) {
            return asError(
              `Unsupported Solana asset "${rawAsset}"`,
              'Use SOL, USDC, or a valid base58 SPL token mint address.'
            );
          }
          mintAddress = tokenRow?.mint || candidateMint!;
          tokenProgramId = tokenRow?.tokenProgramId || null;
          symbol = tokenRow?.symbol || (upperAsset === 'USDC' ? 'USDC' : mintAddress.slice(0, 6));
          decimals = tokenRow?.decimals ?? (upperAsset === 'USDC' ? 6 : 6);

          if (!tokenRow || tokenRow.amount < amountUi) {
            const splPol = tokenRow?.splPolicy;
            const canComplementSpl = Boolean(
              tokenRow &&
                tokenRow.amount > 1e-6 &&
                splPol?.exists &&
                !splPol.paused &&
                amountUi <= splPol.maxTx &&
                amountUi <= splPol.remainingDaily
            );
            const bridged = await tryDirectAutoBridgeToSolana(
              canComplementSpl && tokenRow
                ? {
                    existingSolanaVaultBalance: tokenRow.amount,
                    solanaVaultOwnerAddress: owner,
                    solanaVaultPda: snap.vaultPda,
                    solanaTreasuryPda: snap.treasuryPda,
                    solanaMintAddress: mintAddress,
                    solanaTokenProgramId: tokenProgramId,
                    solanaDecimals: decimals,
                    solanaExplorerVaultUrl: snap.vault?.explorerVaultUrl || null,
                  }
                : undefined
            );
            if (bridged) return bridged;
            return asError(
              `Insufficient ${symbol} balance in Solana ZK Vault`,
              `Vault holds ${tokenRow ? tokenRow.formattedBalance : `0 ${symbol}`}, which is less than ${amountUi} ${symbol}.`
            );
          }
          const splPolicy = tokenRow.splPolicy;
          if (!splPolicy || !splPolicy.exists) {
            return asError(
              `No ${symbol} spending policy configured`,
              `Set a ${symbol} daily & per-tx spending limit in Settings -> Balances & Limits -> Solana first.`
            );
          }
          if (splPolicy.paused) {
            return asError(`${symbol} spending policy is paused`, `Resume ${symbol} policy in Settings first.`);
          }
          if (amountUi > splPolicy.maxTx) {
            return asError(
              `Exceeds per-transaction ${symbol} limit`,
              `Requested ${amountUi} ${symbol} exceeds your on-chain per-tx cap of ${splPolicy.maxTx} ${symbol}.`
            );
          }
          if (amountUi > splPolicy.remainingDaily) {
            return asError(
              `Exceeds remaining 24h daily ${symbol} cap`,
              `Requested ${amountUi} ${symbol} exceeds remaining daily allowance of ${splPolicy.remainingDaily.toFixed(4)} ${symbol}.`
            );
          }
        }

        const scale = 10 ** Math.max(0, Math.min(12, decimals));
        const amountBaseUnits = BigInt(Math.max(1, Math.round(amountUi * scale)));
        const pendingSolanaZkIntent = {
          intentId: `solana-zk-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          ownerAddress: owner,
          vaultPda: snap.vaultPda,
          treasuryPda: snap.treasuryPda,
          isNative: isNativeSol,
          ...(mintAddress ? { mintAddress } : {}),
          ...(tokenProgramId ? { tokenProgramId } : {}),
          symbol,
          decimals,
          recipientAddress: recipient,
          ...(recipientHandle ? { recipientHandle } : {}),
          ...(recipientDomain ? { recipientDomain } : {}),
          shortRecipient,
          amountUi,
          amountBaseUnits: amountBaseUnits.toString(),
          cluster,
          explorerVaultUrl: snap.vault?.explorerVaultUrl || null,
          createdAt: Date.now(),
        };

        return asText({
          status: 'REQUIRES_CLIENT_SOLANA_ZK_PROOF',
          executed: false,
          pendingSolanaZkIntent,
          guidedReply: `Ready to send ${amountUi} ${symbol} on Solana ${cluster} to ${shortRecipient} with 0 gas via your Solana BN254 Groth16 ZK Vault. Tap "Prove & Send (0 Gas)" on screen to generate your proof locally.`,
        });
      } catch (err) {
        return asError('solana_prepare_zk_transfer failed', err);
      }
    },
  }),

  defineTool({
    name: 'solana_execute_atomic_ptb',
    title: 'Solana Atomic Programmable Transaction Block (PTB) Router & Cost Optimizer',
    agent: 'solana',
    mcpServer: 'solana-coingecko',
    risk: 'F',
    readOnly: false,
    description:
      'Compose, CoinGecko-guard, simulate, optimize (ceil(unitsConsumed * 1.1) CU limit + writable-account dynamic priority fee), and build atomic multi-step Solana Programmable Transaction Blocks (PTBs) routed through the on-chain Pinocchio PTB Router with dynamic BalanceDelta / ReturnData output piping, deterministic PolicyConfig guardrails (program whitelist + max spend cap), and V1 (4KB) / V0+ALT serialization. Also supports inspecting or building InitPolicy / UpdatePolicy transactions.',
    schema: {
      action: z
        .enum(['build_and_simulate', 'inspect_policy', 'init_policy', 'update_policy'])
        .optional()
        .describe(
          'build_and_simulate (default): build, guard, simulate & optimize an atomic multi-step Solana PTB; inspect_policy: read on-chain PolicyConfig PDA; init_policy / update_policy: build unsigned policy PDA transaction'
        ),
      authority: z
        .string()
        .optional()
        .describe(
          'Base58 Solana authority wallet public key (omit to use signed-in user Solana address; NEVER pass a 0x Sui address)'
        ),
      cluster: z.enum(['devnet', 'mainnet-beta']).optional().describe('Target Solana cluster (default devnet)'),
      preferV1: z
        .boolean()
        .optional()
        .describe('Prefer SIMD-0385 V1 4KB wire format when cluster supports it, falling back cleanly to V0 + ALTs (default true)'),
      maxSpendCap: z
        .union([z.string(), z.number()])
        .optional()
        .describe('For init_policy / update_policy: max lamport/SPL base-unit spend cap per PTB transaction'),
      paused: z.boolean().optional().describe('For update_policy: pause or unpause PTB execution'),
      whitelistedPrograms: z
        .array(z.string())
        .optional()
        .describe('For init_policy / update_policy: base58 target program IDs whitelisted in PolicyConfig'),
      legs: z
        .array(
          z.discriminatedUnion('kind', [
            z.object({
              kind: z.literal('sol_transfer'),
              to: z.string().describe('Recipient base58 Solana public key'),
              amountSol: z.number().positive().describe('SOL amount to transfer'),
              from: z.string().optional(),
            }),
            z.object({
              kind: z.literal('spl_transfer'),
              sourceTokenAccount: z.string().describe('Source SPL Token account base58 address'),
              destinationTokenAccount: z.string().describe('Destination SPL Token account base58 address'),
              amountBaseUnits: z
                .union([z.string(), z.number()])
                .optional()
                .describe('Base units to transfer (omit or set 0 when pipeFromPrevious is set)'),
              owner: z.string().optional(),
              tokenProgramId: z.string().optional(),
              pipeFromPrevious: z
                .union([
                  z.object({
                    kind: z.literal('balance_delta'),
                    tokenAccount: z.string().optional(),
                    dataOffset: z.number().int().min(0).optional(),
                  }),
                  z.object({
                    kind: z.literal('return_data'),
                    dataOffset: z.number().int().min(0).optional(),
                    length: z.number().int().positive().optional(),
                  }),
                ])
                .optional()
                .describe('Dynamically pipe post_balance - pre_balance (BalanceDelta) or sol_get_return_data (ReturnData) from previous step'),
            }),
            z.object({
              kind: z.literal('jupiter_swap'),
              inputToken: z.string().describe('Input Solana token symbol or SPL mint (e.g. SOL, USDC)'),
              outputToken: z.string().describe('Output Solana token symbol or SPL mint (e.g. USDC, JUP, BONK)'),
              amountIn: z.number().positive().describe('Human-readable input token amount'),
              slippageBps: z.number().int().min(1).max(5000).optional(),
              maxPriceDeviationBps: z.number().int().min(10).max(5000).optional(),
              simulatedBadQuotePct: z.number().optional(),
            }),
            z.object({
              kind: z.literal('memo'),
              message: z.string().min(1).max(1024).describe('UTF-8 memo message'),
              signer: z.string().optional(),
            }),
            z.object({
              kind: z.literal('custom_cpi'),
              programId: z.string().describe('Target executable Solana program base58 ID'),
              accounts: z.array(
                z.object({
                  pubkey: z.string(),
                  isSigner: z.boolean(),
                  isWritable: z.boolean(),
                })
              ),
              dataBase64: z.string().describe('Base64-encoded instruction data'),
              pipeFromPrevious: z
                .union([
                  z.object({
                    kind: z.literal('balance_delta'),
                    tokenAccount: z.string(),
                    dataOffset: z.number().int().min(0),
                  }),
                  z.object({
                    kind: z.literal('return_data'),
                    dataOffset: z.number().int().min(0),
                    length: z.number().int().positive(),
                  }),
                ])
                .optional(),
            }),
          ])
        )
        .optional()
        .describe('Ordered list of atomic Solana PTB legs (evaluated sequentially with dynamic output piping)'),
    },
    handler: async (args) => {
      try {
        const rawAuth = String(args.authority || '').trim();
        const cleanAuth =
          rawAuth && !rawAuth.startsWith('0x') ? rawAuth : resolveActiveUserSolanaOwner() || '';
        if (
          !cleanAuth ||
          cleanAuth.startsWith('0x') ||
          !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(cleanAuth)
        ) {
          return asError(
            'solana_execute_atomic_ptb requires a valid base58 Solana authority address (not a 0x Sui address)',
            'Provide a base58 Solana authority wallet address or bind your Solana vault in Settings -> Balances & Limits.'
          );
        }

        const { ptb } = getSolanaServices();
        const action = args.action || 'build_and_simulate';
        const cluster: 'devnet' | 'mainnet-beta' =
          args.cluster === 'mainnet-beta' ? 'mainnet-beta' : 'devnet';

        if (action === 'inspect_policy') {
          return asText(await ptb.inspectPolicy({ authority: cleanAuth, cluster }));
        }

        if (action === 'init_policy' || action === 'update_policy') {
          const port = Number(process.env.PORT || 3001) || 3001;
          const payload = {
            action: action === 'init_policy' ? ('init' as const) : ('update' as const),
            authority: cleanAuth,
            maxSpendCap: String(args.maxSpendCap ?? '1000000000'),
            paused: Boolean(args.paused),
            ...(Array.isArray(args.whitelistedPrograms)
              ? { whitelistedPrograms: args.whitelistedPrograms }
              : {}),
            cluster,
          };
          // Issue the Passkey approval ticket through the live NestJS backend when running so
          // the browser's POST /api/solana/ptb/policy/commit validates the exact ticket in-process.
          try {
            const res = await fetch(`http://127.0.0.1:${port}/api/solana/ptb/policy/build`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(payload),
              signal: AbortSignal.timeout(10_000),
            });
            if (res.ok) {
              return asText(await res.json());
            }
          } catch {
            // Fall back to direct in-process builder in isolated test environments.
          }
          return asText(await ptb.buildPolicyTransaction(payload));
        }

        const legs = (args.legs || []) as SolanaPtbLegInput[];
        if (legs.length === 0) {
          return asError(
            'solana_execute_atomic_ptb requires at least one leg in legs[] for build_and_simulate',
            'Pass one or more legs (sol_transfer, spl_transfer, jupiter_swap, memo, custom_cpi) with optional pipeFromPrevious.'
          );
        }

        return asText(
          await ptb.buildAndSimulatePtb({
            authority: cleanAuth,
            cluster,
            preferV1: args.preferV1,
            legs,
          })
        );
      } catch (err) {
        return asError('solana_execute_atomic_ptb failed', err);
      }
    },
  }),
];
