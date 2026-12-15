import { z } from 'zod';
import {
  suiAlertBriefServiceSingleton,
  type SuiAlertBriefService,
} from '../../sui-guard/sui-alert-brief.service.js';
import {
  suiGuardServiceSingleton,
  type SuiGuardService,
} from '../../sui-guard/sui-guard.service.js';
import {
  suiMultisigTreasuryServiceSingleton,
  type SuiMultisigTreasuryService,
} from '../../sui-guard/sui-multisig-treasury.service.js';
import { asError, asText, defineTool, type McpToolDefinition } from './types.js';

export interface SuiGuardToolDeps {
  guard?: SuiGuardService;
  alerts?: SuiAlertBriefService;
  treasury?: SuiMultisigTreasuryService;
}

export async function executeSuiTokenDueDiligence(
  args: { token: string; minLiquidityUsd?: number; maxTop10HolderPct?: number },
  deps?: SuiGuardToolDeps
) {
  try {
    const guard = deps?.guard ?? suiGuardServiceSingleton;
    const res = await guard.auditSuiTokenDueDiligence(args.token, {
      ...(typeof args.minLiquidityUsd === 'number' ? { minLiquidityUsd: args.minLiquidityUsd } : {}),
      ...(typeof args.maxTop10HolderPct === 'number' ? { maxTop10HolderPct: args.maxTop10HolderPct } : {}),
    });
    return asText(res);
  } catch (err) {
    return asError('Error auditing Sui token due diligence', err);
  }
}

export async function executeSuiPriceGuard(
  args: {
    action?: 'check_quote' | 'execute_guarded_swap' | 'get_config' | 'update_config';
    fromAsset?: string;
    toAsset?: string;
    amountIn?: number;
    quotedOutputOverride?: number;
    maxSpreadPct?: number;
    slippageBps?: number;
  },
  deps?: SuiGuardToolDeps
) {
  try {
    const guard = deps?.guard ?? suiGuardServiceSingleton;
    const action = args.action || 'check_quote';
    if (action === 'get_config') {
      return asText(guard.getPriceGuardConfig());
    }
    if (action === 'update_config') {
      return asText(guard.updatePriceGuardConfig({ maxSpreadPct: args.maxSpreadPct }));
    }
    if (!args.fromAsset || !args.toAsset || !args.amountIn || args.amountIn <= 0) {
      return asError('Invalid Sui Price Guard parameters', 'Provide fromAsset, toAsset, and positive amountIn.');
    }
    if (action === 'execute_guarded_swap') {
      const res = await guard.executeGuardedSuiSwap({
        fromAsset: args.fromAsset,
        toAsset: args.toAsset,
        amountIn: args.amountIn,
        quotedOutputOverride: args.quotedOutputOverride,
        maxSpreadPctOverride: args.maxSpreadPct,
        slippageBps: args.slippageBps,
      });
      return asText(res);
    }
    const res = await guard.checkSuiPriceSanity({
      fromAsset: args.fromAsset,
      toAsset: args.toAsset,
      amountIn: args.amountIn,
      quotedOutputOverride: args.quotedOutputOverride,
      maxSpreadPctOverride: args.maxSpreadPct,
    });
    return asText(res);
  } catch (err) {
    return asError('Error evaluating Sui Price Guard', err);
  }
}

export async function executeSuiWhyMoved(args: { token: string }, deps?: SuiGuardToolDeps) {
  try {
    const guard = deps?.guard ?? suiGuardServiceSingleton;
    const res = await guard.explainWhySuiTokenMoved(args.token);
    return asText(res);
  } catch (err) {
    return asError('Error explaining Sui token movement', err);
  }
}

export async function executeSuiPoolScout(
  args: {
    minReserveUsd?: number;
    minVolume24hUsd?: number;
    minTx24h?: number;
    onlyNew?: boolean;
    requireOnChainCoinMetadata?: boolean;
    checkRecentTrades?: boolean;
    pushNotification?: boolean;
  },
  deps?: SuiGuardToolDeps
) {
  try {
    const guard = deps?.guard ?? suiGuardServiceSingleton;
    const alerts = deps?.alerts ?? suiAlertBriefServiceSingleton;
    if (args.pushNotification !== false) {
      const res = await alerts.runDailyBriefNow('sui_ai_agent', {
        ...(typeof args.minReserveUsd === 'number' ? { minReserveUsd: args.minReserveUsd } : {}),
        ...(typeof args.minVolume24hUsd === 'number' ? { minVolume24hUsd: args.minVolume24hUsd } : {}),
        ...(typeof args.minTx24h === 'number' ? { minTx24h: args.minTx24h } : {}),
        ...(typeof args.onlyNew === 'boolean' ? { onlyNew: args.onlyNew } : {}),
        ...(typeof args.requireOnChainCoinMetadata === 'boolean'
          ? { requireOnChainCoinMetadata: args.requireOnChainCoinMetadata }
          : {}),
        ...(typeof args.checkRecentTrades === 'boolean' ? { checkRecentTrades: args.checkRecentTrades } : {}),
      });
      return asText({ ...res.report, alertDispatched: true });
    }
    const report = await guard.scoutSuiPools({
      ...(typeof args.minReserveUsd === 'number' ? { minReserveUsd: args.minReserveUsd } : {}),
      ...(typeof args.minVolume24hUsd === 'number' ? { minVolume24hUsd: args.minVolume24hUsd } : {}),
      ...(typeof args.minTx24h === 'number' ? { minTx24h: args.minTx24h } : {}),
      ...(typeof args.onlyNew === 'boolean' ? { onlyNew: args.onlyNew } : {}),
      ...(typeof args.requireOnChainCoinMetadata === 'boolean'
        ? { requireOnChainCoinMetadata: args.requireOnChainCoinMetadata }
        : {}),
      ...(typeof args.checkRecentTrades === 'boolean' ? { checkRecentTrades: args.checkRecentTrades } : {}),
    });
    return asText(report);
  } catch (err) {
    return asError('Error running Sui Pool Scout', err);
  }
}

export async function executeSuiManageAlerts(
  args: {
    action:
      | 'status'
      | 'update_rules'
      | 'add_watched_items'
      | 'remove_watched_items'
      | 'stop_all'
      | 'resume_all'
      | 'check_spikes_now'
      | 'run_scout_now';
    tokens?: string[];
    spikeAlertThresholdPct?: number;
    minReserveUsd?: number;
    minVolume24hUsd?: number;
    dailyBriefEnabled?: boolean;
    spikeMonitorEnabled?: boolean;
    treasuryWatcherEnabled?: boolean;
    dailyBriefIntervalMinutes?: number;
    discordWebhookUrl?: string;
    telegramBotToken?: string;
    telegramChatId?: string;
  },
  deps?: SuiGuardToolDeps
) {
  try {
    const alerts = deps?.alerts ?? suiAlertBriefServiceSingleton;
    const treasury = deps?.treasury ?? suiMultisigTreasuryServiceSingleton;

    switch (args.action) {
      case 'status': {
        const cfg = alerts.getPublicConfig();
        const tp = treasury.getPolicy();
        return asText({
          ok: true,
          chain: 'sui',
          config: cfg,
          treasuryWatcherEnabled: tp.watcherEnabled,
          anyActive: cfg.dailyBriefEnabled || cfg.spikeMonitorEnabled || tp.watcherEnabled,
        });
      }
      case 'add_watched_items':
        return asText(alerts.addWatchlistItems(args.tokens || []));
      case 'remove_watched_items':
        return asText(alerts.removeWatchlistItems(args.tokens || []));
      case 'stop_all':
        alerts.updateConfig({ dailyBriefEnabled: false, spikeMonitorEnabled: false });
        treasury.updatePolicy({ watcherEnabled: false });
        return asText({ ok: true, chain: 'sui', stoppedAll: true, config: alerts.getPublicConfig() });
      case 'resume_all':
        alerts.updateConfig({ dailyBriefEnabled: true, spikeMonitorEnabled: true });
        return asText({ ok: true, chain: 'sui', resumedAll: true, config: alerts.getPublicConfig() });
      case 'check_spikes_now':
        return asText(await alerts.checkWatchlistSpikesNow('sui_ai_agent'));
      case 'run_scout_now':
        return asText(await alerts.runDailyBriefNow('sui_ai_agent'));
      case 'update_rules': {
        const nextCfg = alerts.updateConfig({
          ...(typeof args.spikeAlertThresholdPct === 'number'
            ? { spikeAlertThresholdPct: args.spikeAlertThresholdPct }
            : {}),
          ...(typeof args.dailyBriefEnabled === 'boolean'
            ? { dailyBriefEnabled: args.dailyBriefEnabled }
            : {}),
          ...(typeof args.spikeMonitorEnabled === 'boolean'
            ? { spikeMonitorEnabled: args.spikeMonitorEnabled }
            : {}),
          ...(typeof args.dailyBriefIntervalMinutes === 'number'
            ? { dailyBriefIntervalMinutes: args.dailyBriefIntervalMinutes }
            : {}),
          ...(args.discordWebhookUrl ? { discordWebhookUrl: args.discordWebhookUrl } : {}),
          ...(args.telegramBotToken ? { telegramBotToken: args.telegramBotToken } : {}),
          ...(args.telegramChatId ? { telegramChatId: args.telegramChatId } : {}),
          ...(typeof args.minReserveUsd === 'number' || typeof args.minVolume24hUsd === 'number'
            ? {
                rules: {
                  ...(typeof args.minReserveUsd === 'number' ? { minReserveUsd: args.minReserveUsd } : {}),
                  ...(typeof args.minVolume24hUsd === 'number' ? { minVolume24hUsd: args.minVolume24hUsd } : {}),
                },
              }
            : {}),
        });
        if (typeof args.treasuryWatcherEnabled === 'boolean') {
          treasury.updatePolicy({ watcherEnabled: args.treasuryWatcherEnabled });
        }
        return asText({ ok: true, chain: 'sui', config: nextCfg });
      }
    }
  } catch (err) {
    return asError('Error managing Sui watchers', err);
  }
}

export async function executeSuiTreasuryAudit(
  args: { address: string; network?: 'mainnet' | 'testnet' },
  deps?: SuiGuardToolDeps
) {
  try {
    const guard = deps?.guard ?? suiGuardServiceSingleton;
    const res = await guard.auditSuiTreasury(args.address, args.network || 'mainnet');
    return asText(res);
  } catch (err) {
    return asError('Error auditing Sui treasury', err);
  }
}

export async function executeSuiMultisigTreasury(
  args: {
    action: 'status' | 'update_policy' | 'check_now' | 'draft_proposal';
    targetAddress?: string;
    network?: 'mainnet' | 'testnet';
    threshold?: number;
    minStablecoinPct?: number;
    maxSingleTokenPct?: number;
    monthlyBurnUsd?: number;
    minRunwayMonths?: number;
    maxTradeImpactBps?: number;
    watcherEnabled?: boolean;
    autoDraftProposal?: boolean;
    sellSymbol?: string;
    rebalanceUsd?: number;
  },
  deps?: SuiGuardToolDeps
) {
  try {
    const treasury = deps?.treasury ?? suiMultisigTreasuryServiceSingleton;
    switch (args.action) {
      case 'status':
        return asText({ ok: true, ...treasury.getStatus() });
      case 'update_policy': {
        const policy = treasury.updatePolicy({
          ...(args.targetAddress ? { targetAddress: args.targetAddress } : {}),
          ...(args.network ? { network: args.network } : {}),
          ...(typeof args.threshold === 'number' ? { threshold: args.threshold } : {}),
          ...(typeof args.minStablecoinPct === 'number' ? { minStablecoinPct: args.minStablecoinPct } : {}),
          ...(typeof args.maxSingleTokenPct === 'number' ? { maxSingleTokenPct: args.maxSingleTokenPct } : {}),
          ...(typeof args.monthlyBurnUsd === 'number' ? { monthlyBurnUsd: args.monthlyBurnUsd } : {}),
          ...(typeof args.minRunwayMonths === 'number' ? { minRunwayMonths: args.minRunwayMonths } : {}),
          ...(typeof args.maxTradeImpactBps === 'number' ? { maxTradeImpactBps: args.maxTradeImpactBps } : {}),
          ...(typeof args.watcherEnabled === 'boolean' ? { watcherEnabled: args.watcherEnabled } : {}),
          ...(typeof args.autoDraftProposal === 'boolean' ? { autoDraftProposal: args.autoDraftProposal } : {}),
        });
        return asText({ ok: true, chain: 'sui', policy, multisig: treasury.deriveMultisigMetadata(policy) });
      }
      case 'check_now':
        return asText(await treasury.checkTreasuryNow('sui_ai_agent', args.targetAddress));
      case 'draft_proposal': {
        const proposal = await treasury.draftRebalanceProposal({
          source: 'sui_ai_agent',
          sellSymbol: args.sellSymbol,
          rebalanceUsd: args.rebalanceUsd,
        });
        return asText({ ok: true, chain: 'sui', proposal });
      }
    }
  } catch (err) {
    return asError('Error running Sui MultiSig Treasury agent', err);
  }
}

export const SUI_GUARD_TOOLS: McpToolDefinition<any>[] = [
  defineTool({
    name: 'sui_token_due_diligence',
    title: 'Sui Token Due-Diligence & Rug Shield',
    agent: 'market',
    risk: 'R',
    readOnly: true,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    description:
      'Runs institutional Sui token due diligence & rug risk audit combining Sui RPC Move contract checks (CoinMetadata, TotalSupply, Package immutability) with live CoinGecko/GeckoTerminal sui-network DEX pools, 24h/7d/30d/ATH price history, top-10 holder share, and Sui ecosystem comparables.',
    schema: {
      token: z.string().min(1).describe('Sui token symbol (e.g. DEEP, CETUS, WAL, NAVX, SUI, LOFI) or Move CoinType (0x...::mod::Struct)'),
      minLiquidityUsd: z.number().optional().describe('Optional minimum DEX liquidity USD policy override'),
      maxTop10HolderPct: z.number().optional().describe('Optional maximum top-10 holder concentration % override'),
    },
    handler: async (args) => executeSuiTokenDueDiligence(args),
  }),

  defineTool({
    name: 'sui_price_guard',
    title: 'Sui Pre-Execution Price-Sanity Guard & Guarded Swap',
    agent: 'deepbook',
    risk: 'F',
    readOnly: false,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    description:
      'Pre-execution spread guard for Sui swaps: races Cetus, Aftermath, 7K, Bluefin, and DeepBook V3 quotes against live CoinGecko fair value, hard-BLOCKS bad quotes exceeding your editable max spread tolerance (default 1.5%), or executes guarded swaps when ALLOW.',
    schema: {
      action: z
        .enum(['check_quote', 'execute_guarded_swap', 'get_config', 'update_config'])
        .default('check_quote')
        .describe('check_quote | execute_guarded_swap | get_config | update_config'),
      fromAsset: z.string().optional().describe('Input Sui asset symbol or Move CoinType (e.g. SUI, USDC)'),
      toAsset: z.string().optional().describe('Output Sui asset symbol or Move CoinType (e.g. DEEP, CETUS, USDC)'),
      amountIn: z.number().positive().optional().describe('Human-readable input amount'),
      quotedOutputOverride: z.number().positive().optional().describe('Optional custom/simulated DEX output quote to stress-test the guard'),
      maxSpreadPct: z.number().min(0.1).max(15).optional().describe('Max allowed spread % below CoinGecko fair value (default 1.5%)'),
      slippageBps: z.number().int().min(10).max(500).optional().describe('Optional swap slippage bps'),
    },
    handler: async (args) => executeSuiPriceGuard(args),
  }),

  defineTool({
    name: 'sui_why_moved',
    title: 'Explain Why a Sui Token Moved (24h Drivers)',
    agent: 'market',
    risk: 'R',
    readOnly: true,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    description:
      'Explains why any Sui ecosystem token moved in the last 24h using CoinGecko market stats, Sui ecosystem sector moves, GeckoTerminal sui-network DEX buy/sell order flow, turnover ratio, and new Sui pool activity.',
    schema: {
      token: z.string().min(1).describe('Sui token symbol or Move CoinType (e.g. SUI, DEEP, CETUS, WAL, NAVX)'),
    },
    handler: async (args) => executeSuiWhyMoved(args),
  }),

  defineTool({
    name: 'sui_pool_scout',
    title: 'Sui New-Pool Scout & Wash-Trade Screener',
    agent: 'market',
    risk: 'R',
    readOnly: true,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    description:
      'Screens Sui DEX pools (Cetus, Turbos, Bluefin, Aftermath, FlowX) via CoinGecko/GeckoTerminal sui-network, Sui CoinMetadata checks, and wash-trading / one-sided sell-lock / spoofed-reserve filters; pushes live in-app notification.',
    schema: {
      minReserveUsd: z.number().optional().describe('Minimum pool liquidity USD (default 25000)'),
      minVolume24hUsd: z.number().optional().describe('Minimum 24h volume USD (default 10000)'),
      minTx24h: z.number().int().optional().describe('Minimum 24h transactions (default 25)'),
      onlyNew: z.boolean().optional().describe('Screen newly created Sui pools only'),
      requireOnChainCoinMetadata: z.boolean().optional().describe('Require on-chain Sui CoinMetadata<T>'),
      checkRecentTrades: z.boolean().optional().describe('Verify unique recent traders against wash-trading'),
      pushNotification: z.boolean().optional().describe('Push notification brief to inbox (default true)'),
    },
    handler: async (args) => executeSuiPoolScout(args),
  }),

  defineTool({
    name: 'sui_manage_alerts',
    title: 'Manage Sui Background Watchers & Watchlist',
    agent: 'policy',
    risk: 'C',
    readOnly: false,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    description:
      'Inspect or configure Sui Always-Watching monitors: add/remove Sui tokens from watchlist (SUI, DEEP, CETUS, WAL, NAVX), update spike threshold or Pool Scout rules, pause/resume Sui watchers, or run an immediate spike/scout sweep.',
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
      tokens: z.array(z.string()).optional().describe('Sui token symbols or Move CoinTypes to add/remove'),
      spikeAlertThresholdPct: z.number().min(1).max(50).optional().describe('24h move % alert threshold (default 8)'),
      minReserveUsd: z.number().optional(),
      minVolume24hUsd: z.number().optional(),
      dailyBriefEnabled: z.boolean().optional(),
      spikeMonitorEnabled: z.boolean().optional(),
      treasuryWatcherEnabled: z.boolean().optional(),
      dailyBriefIntervalMinutes: z.number().int().optional(),
      discordWebhookUrl: z.string().optional(),
      telegramBotToken: z.string().optional(),
      telegramChatId: z.string().optional(),
    },
    handler: async (args) => executeSuiManageAlerts(args),
  }),

  defineTool({
    name: 'sui_treasury_audit',
    title: 'Audit Sui Wallet or DAO Treasury Allocation & Risk',
    agent: 'wallet',
    risk: 'R',
    readOnly: true,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    description:
      'Audits any Sui 0x wallet, vault, or MultiSig treasury address via Sui RPC + CoinGecko pricing: returns all Coin<T> balances, USD valuations, stablecoin buffer %, single-asset concentration %, and risk alerts.',
    schema: {
      address: z.string().min(10).describe('Sui 0x address (wallet, vault, or MultiSig treasury)'),
      network: z.enum(['mainnet', 'testnet']).default('mainnet').describe('Sui network (default mainnet)'),
    },
    handler: async (args) => executeSuiTreasuryAudit(args),
  }),

  defineTool({
    name: 'sui_multisig_treasury',
    title: 'Sui MultiSig Treasury Policy, TWAP Sizing & Proposal Agent',
    agent: 'policy',
    risk: 'C',
    readOnly: false,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    description:
      'Native Sui k-of-n MultiSig Treasury Agent: inspect/update treasury policy & continuous watcher, size rebalance trades against Cetus/Bluefin/DeepBook liquidity using TWAP tranches, and draft unsigned Sui MultiSig rebalance PTBs.',
    schema: {
      action: z.enum(['status', 'update_policy', 'check_now', 'draft_proposal']),
      targetAddress: z.string().optional().describe('Sui MultiSig or treasury 0x address'),
      network: z.enum(['mainnet', 'testnet']).optional(),
      threshold: z.number().int().min(1).optional().describe('MultiSig signer weight threshold k'),
      minStablecoinPct: z.number().min(0).max(95).optional(),
      maxSingleTokenPct: z.number().min(10).max(100).optional(),
      monthlyBurnUsd: z.number().min(0).optional(),
      minRunwayMonths: z.number().min(0).max(60).optional(),
      maxTradeImpactBps: z.number().int().min(10).max(500).optional(),
      watcherEnabled: z.boolean().optional(),
      autoDraftProposal: z.boolean().optional(),
      sellSymbol: z.string().optional().describe('Asset to rebalance into USDC (default dominant non-stable or SUI)'),
      rebalanceUsd: z.number().positive().optional().describe('Optional USD amount to size & draft'),
    },
    handler: async (args) => executeSuiMultisigTreasury(args),
  }),
];
