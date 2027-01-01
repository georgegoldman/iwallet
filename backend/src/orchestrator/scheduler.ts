import {
  classifyTurnDomains,
  groundCrossChainIntent,
  isPlatformBuyDiscoveryQuery,
  parseBrowseNftMarketplaceFastPath,
  parseOpenNftArtStudioFastPath,
  parsePureDeepBookReadFastPath,
  parsePureHistoryFastPath,
  parsePureSuiPriceFastPath,
  selectBillPaymentSubIntentTools,
  selectNearIntentsSubIntentTools,
  selectSchedulerSubIntentCapability,
  selectStellarSubIntentTools,
  type TurnDomain,
} from '../agent/context-engine.js';
import { buildReceiptFromStep } from '../agent/receipts.js';
import { parseUsdDenominatedAssetSend } from '../agent/cross-chain-intent.js';
import type { AgentId } from '../mcp/tools/types.js';
import type { OrchestratorBlackboard } from './blackboard.js';
import { MAX_REPLAN_ITERATIONS, MAX_TASKS_PER_RUN } from './capability-cards.js';
import type { OrchestratorPlanner } from './planner.js';
import {
  checkTasksFusibility,
  isFusibleOnChainTask,
  prepareOrExecuteAtomicPtbBundle,
  type PtbLegSpec,
} from './ptb-assembler.js';
import { resolveTransferRecipient } from '../suins_match.js';
import { findIWalletAgentStrict } from '../index.js';
import { evaluateRiskGuard } from './risk-guard.js';
import {
  inferMissingSwapAssetFromHistory,
  isValidSwapAssetSymbol,
  type SpecialistRegistry,
} from './specialists/registry.js';
import type { TransactionFlowBlueprint } from './transaction-flow.js';
import type {
  OrchestratorNarrationPhase,
  OrchestratorNarrationPriority,
  OrchestratorPlan,
  PlannedTaskSpec,
  TaskResult,
} from './types.js';

export type PtbBundleExecutor = (
  legs: PtbLegSpec[],
  tasks: PlannedTaskSpec[],
  input: SchedulerRunInput
) => Promise<TaskResult | null>;

async function defaultPtbBundleExecutor(
  legs: PtbLegSpec[],
  tasks: PlannedTaskSpec[],
  input: SchedulerRunInput
): Promise<TaskResult | null> {
  if (String(process.env.ORCHESTRATOR_PTB_FUSION || '').trim().toLowerCase() === 'false') {
    return null;
  }
  if (input.signal.aborted) {
    return {
      taskId: tasks.map((t) => t.id).join('+'),
      specialist: 'wallet',
      capability: 'atomic_ptb_bundle',
      status: 'cancelled',
      reply: 'Atomic PTB bundle cancelled.',
    };
  }

  const out = await prepareOrExecuteAtomicPtbBundle({
    legs,
    dryRunBeforeExecute: true,
    allowSingleLeg: tasks.length >= 2,
  });

  if (out.status === 'REQUIRES_CLIENT_ZK_PROOF_BUNDLE') {
    return {
      taskId: tasks.map((t) => t.id).join('+'),
      specialist: 'wallet',
      capability: 'atomic_ptb_bundle',
      status: 'awaiting_device',
      reply: out.message,
      pendingZkIntents: [out.pendingZkIntentCompat],
      data: {
        fusedTaskIds: tasks.map((t) => t.id),
        bundleId: out.pendingZkBundle.bundleId,
        proofCount: out.pendingZkBundle.proofRequests.length,
        legsSummary: out.pendingZkBundle.legsSummary,
      },
    };
  }

  const step = {
    tool: 'atomic_ptb_bundle',
    args: { legs, legsSummary: out.legsSummary },
    result: JSON.stringify(out),
  };
  const receipt = buildReceiptFromStep(step);
  return {
    taskId: tasks.map((t) => t.id).join('+'),
    specialist: 'wallet',
    capability: 'atomic_ptb_bundle',
    status: 'done',
    reply: out.summary,
    steps: [step],
    receipts: receipt ? [receipt] : [],
    data: {
      fusedTaskIds: tasks.map((t) => t.id),
      digest: out.digest,
      suiscanUrl: out.suiscanUrl,
      legsSummary: out.legsSummary,
    },
  };
}

export interface FastLaneMatch {
  specialist: AgentId;
  capability: string;
  domain: TurnDomain;
}

const EXPLICIT_PREDICTION_BET_QUERY_RE =
  /\b(?:prediction\s+markets?|polymarket|kelly(?:\s+sizing)?|on-chain\s+prediction|place\s+a\s+bet|\bbets?\b|\bwagers?\b|yes\s*\/\s*no|\bodds\b)\b/i;

const SINGLE_READ_FAST_LANE_MAP: Partial<Record<TurnDomain, { specialist: AgentId; capability: string }>> = {
  wallet_balance: { specialist: 'wallet', capability: 'check_balance' },
  scheduled_payments: { specialist: 'scheduler', capability: 'list_scheduled_obligations' },
  history: { specialist: 'wallet', capability: 'view_history' },
  market_price: { specialist: 'market', capability: 'get_sui_price' },
  market_intel: { specialist: 'market', capability: 'analyze_market' },
  market_forecast: { specialist: 'market', capability: 'predict_market_outlook' },
  chart_viz: { specialist: 'market', capability: 'render_chart' },
  nft: { specialist: 'nft', capability: 'monitor_nfts' },
  launchpad_curve: { specialist: 'launchpad', capability: 'token_market_feed' },
  stellar_rail: { specialist: 'stellar', capability: 'stellar_get_zk_vault' },
};

const MUTATING_OR_COMPOUND_HINT_RE =
  /\b(?:and\s+then|then\s+|after\s+that|remember|forget|send|transfer|pay|bulk|payroll|payout|batch|split|swap|buy|sell|launch|deploy|mint|limit\s+order|market\s+order|(?:place|submit|create)\s+(?:a\s+)?(?:limit|market)?\s*order|cancel|deposit|withdraw|stage|allowlist|policy|confirm|close\s+tunnel|graduate)\b/i;

const DIRECT_COMMIT_COMPOUND_OR_ALIAS_RE =
  /\b(?:and\b|then\b|after\b|also\b|remember\b|forget\b|if\b|when\b|plus\b|before\b|while\b|or\b|brother|sister|friend|wife|husband|partner|mom|mother|dad|father|boss|colleague|slush|personal\s+wallet|external\s+wallet|contact|alias|passkey|direct\s+send|limit\s+order|worth\s+of|quote|estimate|simulate|how\s+much|what(?:'s|\s+is)|should\s+i|can\s+i|check|show)\b|[$€£₦¥₹]/i;

const FIAT_CODES_SET = new Set([
  'USD',
  'DOLLAR',
  'DOLLARS',
  'NGN',
  'NAIRA',
  'EUR',
  'EURO',
  'EUROS',
  'GBP',
  'POUND',
  'POUNDS',
  'CAD',
  'AUD',
  'JPY',
  'YEN',
  'KES',
  'INR',
  'ZAR',
  'GHS',
]);

const MAJOR_SPOT_TOKEN_SET = new Set([
  'SUI',
  'USDC',
  'DBUSDC',
  'USDT',
  'DBUSDT',
  'DEEP',
  'WAL',
  'CETUS',
  'BLUE',
  'NAVX',
  'NAVI',
  'SCA',
  'NS',
  'SUINS',
  'BUCK',
  'SEND',
  'AFSUI',
  'HASUI',
  'VSUI',
  'SSUI',
  'TURBOS',
  'FLOWX',
  'BTC',
  'WBTC',
  'XBTC',
  'DBTC',
]);

const NON_SUI_DIRECT_FAST_LANE_ASSETS = new Set([
  'XLM',
  'LUMENS',
  'STELLAR',
  'AQUA',
  'SHX',
  'YXLM',
  'YUSDC',
  'BLND',
  'SOL',
  'SOLANA',
  'JUP',
  'BONK',
  'WIF',
  'JITOSOL',
  'ETH',
  'WETH',
  'NEAR',
  'WNEAR',
  'AVAX',
  'POL',
  'MATIC',
  'ARB',
  'OP',
  'TRX',
  'TRON',
  'TON',
  'APT',
  'BNB',
  'DOGE',
  'XRP',
  'ADA',
  'LTC',
]);

function pickNearIntentsFastLaneCapability(request: string): string {
  const picked = selectNearIntentsSubIntentTools(request);
  return picked[0] || 'near_intents_prepare_swap';
}

const CONVERSATIONAL_CONFIRM_FOLLOWUP_RE =
  /^\s*(?:(?:yes|yeah|yep|yup|ya|sure|ok(?:ay)?|confirm(?:ed)?|approve[ds]?|proceed|go\s+ahead|do\s+it|send\s+it|execute(?:\s+it)?|that(?:'s|\s+is)\s+(?:right|correct|the\s+(?:right|correct|current)\s+(?:recipient|recipe|one|person|address)))\b|.*\b(?:confirm(?:ation)?|approve|widget\s+that\s+i\s+can\s+click|click\s+to\s+confirm)\b)/i;

function isConversationalConfirmationOrFollowup(request: string): boolean {
  const clean = String(request || '').trim();
  if (!clean) return false;
  return CONVERSATIONAL_CONFIRM_FOLLOWUP_RE.test(clean);
}

function scrubPlannerInternalReason(raw?: string | null): string {
  const clean = String(raw || '')
    .replace(/\b(?:the\s+)?iWallet\s+Orchestrator\s+Agent\b/gi, 'iWallet')
    .replace(/\bOrchestrator\s+Agent\b/gi, 'iWallet')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return clean;
}

/**
 * Prevents the lightweight planner from mistakenly routing everyday spot buys/sells of major
 * Sui tokens (e.g. "buy 1 SUI", "sell 2 SUI", "buy 5 USDC") into Launchpad bonding-curve tools,
 * which ONLY trade custom launched `$TOKEN` bonding curves against SUI.
 */
export function normalizeMisroutedSpotCurveTasks(
  tasks: readonly PlannedTaskSpec[],
  userRequest: string
): PlannedTaskSpec[] {
  const explicitCurveIntent = /\b(?:bonding\s*curve|launchpad|tunnel)\b/i.test(userRequest);
  return tasks.map((task) => {
    if (
      task.specialist !== 'launchpad' ||
      (task.capability !== 'buy_from_curve' && task.capability !== 'sell_to_curve')
    ) {
      return task;
    }

    const inputs = task.inputs || {};
    const rawSym = String(
      inputs.tokenSymbol || inputs.toAsset || inputs.asset || inputs.symbol || ''
    ).trim();
    const hasDollarPrefix = rawSym.startsWith('$');
    let sym = rawSym.replace(/^\$/, '').toUpperCase();

    if (!sym) {
      const m = `${task.goal} ${userRequest}`.match(
        /\b(?:buy|purchase|sell)\s+(?:[0-9]+(?:\.[0-9]+)?\s+)?\$?([a-z0-9]{2,12})\b/i
      );
      if (m?.[1]) sym = m[1].toUpperCase();
    }

    // Buying SUI itself on a bonding curve is ALWAYS impossible (curves trade $TOKEN <-> SUI).
    // For other major spot tokens, rewrite to wallet.swap unless the user explicitly asked for a bonding curve / $TOKEN.
    const isImpossibleSuiCurve = sym === 'SUI';
    const isMajorSpotWithoutCurve =
      Boolean(sym) &&
      MAJOR_SPOT_TOKEN_SET.has(sym) &&
      !explicitCurveIntent &&
      !hasDollarPrefix;

    if (!isImpossibleSuiCurve && !isMajorSpotWithoutCurve) {
      return task;
    }

    const rawAmt = Number(
      inputs.amount ?? inputs.targetAmount ?? inputs.buyAmount ?? inputs.amountSui ?? inputs.tokenAmount
    );
    let parsedAmt = Number.isFinite(rawAmt) && rawAmt > 0 ? rawAmt : undefined;
    if (parsedAmt === undefined) {
      const amtMatch = `${userRequest} ${task.goal}`.match(
        /\b(?:buy|purchase|sell)\s+([0-9]+(?:\.[0-9]+)?)\s+\$?[a-z0-9]{2,12}\b/i
      );
      if (amtMatch?.[1]) {
        const n = Number(amtMatch[1]);
        if (Number.isFinite(n) && n > 0) parsedAmt = n;
      }
    }

    const isBuy = task.capability === 'buy_from_curve';
    if (isBuy) {
      const explicitFrom = String(inputs.fromAsset || '').trim().toUpperCase();
      const fromAsset =
        explicitFrom && explicitFrom !== sym
          ? explicitFrom
          : sym === 'SUI'
            ? 'USDC'
            : 'SUI';
      const spendMatched = /\b(?:worth\s+of|spend|using\s+[0-9]|with\s+[0-9])\b/i.test(userRequest);
      return {
        ...task,
        specialist: 'wallet',
        capability: 'swap',
        kind: 'commit',
        inputs: {
          fromAsset,
          toAsset: sym,
          ...(parsedAmt !== undefined
            ? spendMatched
              ? { amount: parsedAmt }
              : { targetAmount: parsedAmt }
            : {}),
        },
      };
    }

    const explicitTo = String(inputs.toAsset || '').trim().toUpperCase();
    const toAsset =
      explicitTo && explicitTo !== sym ? explicitTo : sym === 'SUI' ? 'USDC' : 'SUI';
    return {
      ...task,
      specialist: 'wallet',
      capability: 'swap',
      kind: 'commit',
      inputs: {
        fromAsset: sym,
        toAsset,
        ...(parsedAmt !== undefined ? { amount: parsedAmt } : {}),
      },
    };
  });
}

const FAST_LANE_COMMIT_CAPABILITIES = new Set<string>([
  'stellar_prepare_zk_transfer',
  'near_intents_prepare_swap',
  'naira_offramp_create',
  'vtu_buy_airtime',
  'vtu_buy_data',
  'vtu_pay_utility_bill',
]);

function pickBillPaymentCapability(request: string): string {
  const picked = selectBillPaymentSubIntentTools(request);
  return picked[0] || 'vtu_list_catalog';
}

function pickNairaOnrampCapability(
  request: string
): 'naira_onramp_create' | 'naira_onramp_quote' | 'naira_onramp_status' {
  const isStatus =
    /\b(?:status|sta\s*tus|check|track|pending|did\s+(?:it|my)|history|orders?|update(?:\s+(?:in|of|on))?\s+(?:the\s+|my\s+)?(?:transaction|deposit|order|on[- ]?ramp)|what(?:'s|\s+is|\s+was)\s+the\s+update)\b/i.test(
      request
    );
  const isQuoteOnly =
    /\b(?:rate|quote|how\s+much|price|estimate)\b/i.test(request) &&
    !/\b(?:deposit|fund|top\s*up|buy|create|generate|open|start|on[- ]?ramp|pay|send)\b/i.test(request);
  return isStatus ? 'naira_onramp_status' : isQuoteOnly ? 'naira_onramp_quote' : 'naira_onramp_create';
}

function pickNairaOfframpCapability(
  request: string
): 'naira_offramp_create' | 'naira_offramp_quote' | 'naira_offramp_status' {
  const isStatus =
    /\b(?:status|sta\s*tus|check|track|pending|did\s+(?:it|my)|history|orders?|update(?:\s+(?:in|of|on))?\s+(?:the\s+|my\s+)?(?:transaction|payout|order|cash[- ]?out|off[- ]?ramp)|what(?:'s|\s+is|\s+was)\s+the\s+update)\b/i.test(
      request
    ) &&
    !/\b(?:opay|o\s*pay|palmpay|kuda|moniepoint|gtbank|gtb|uba|access|zenith|first\s*bank|\d{10})\b/i.test(
      request
    );
  const isQuoteOnly =
    /\b(?:rate|quote|how\s+much|price|estimate)\b/i.test(request) &&
    !/\b(?:off[- ]?ramp|cash\s*out|withdraw|send|create|start|pay)\b/i.test(request);
  return isStatus ? 'naira_offramp_status' : isQuoteOnly ? 'naira_offramp_quote' : 'naira_offramp_create';
}

/**
 * Fast-lane detector for single read-only domains (balance, price, forecast, intel, chart,
 * history, read-only DeepBook, read-only NFT intel, read-only launchpad curve feed).
 * Runs with 0 ms planner latency.
 * Never returns fund-moving commit capabilities (those route through `detectDirectSingleCommitFastLane`
 * -> `executeDag` so deterministic Risk Guard approves them and sets `riskGuardApproved: true`).
 */
export function detectReadOnlyFastLane(
  request: string,
  history?: Array<{ role: 'user' | 'assistant'; content: string }>,
  sourceTool?: string,
  selectedNftArtwork?: any
): FastLaneMatch | null {
  // Pure Stellar/XLM and cross-chain NEAR Intents READ-ONLY turns route
  // to their isolated specialist before Sui-only fast-paths or `delegate_market_research`.
  const preDomains = classifyTurnDomains(request, history);
  if (preDomains.size === 1 && preDomains.has('stellar_rail')) {
    const pickedStellarTools = selectStellarSubIntentTools(request);
    const capability = pickedStellarTools[0] || 'stellar_get_zk_vault';
    if (FAST_LANE_COMMIT_CAPABILITIES.has(capability)) return null;
    return {
      specialist: 'stellar',
      capability,
      domain: 'stellar_rail',
    };
  }
  if (preDomains.size === 1 && preDomains.has('near_intents')) {
    const capability = pickNearIntentsFastLaneCapability(request);
    if (FAST_LANE_COMMIT_CAPABILITIES.has(capability)) return null;
    return {
      specialist: 'wallet',
      capability,
      domain: 'near_intents',
    };
  }
  if (preDomains.size === 1 && preDomains.has('naira_onramp')) {
    const capability = pickNairaOnrampCapability(request);
    return {
      specialist: 'onramp',
      capability,
      domain: 'naira_onramp',
    };
  }
  if (preDomains.size === 1 && preDomains.has('bill_payment')) {
    const capability = pickBillPaymentCapability(request);
    if (FAST_LANE_COMMIT_CAPABILITIES.has(capability)) return null;
    return {
      specialist: 'billpay',
      capability,
      domain: 'bill_payment',
    };
  }
  if (preDomains.size === 1 && preDomains.has('naira_offramp')) {
    const capability = pickNairaOfframpCapability(request);
    if (FAST_LANE_COMMIT_CAPABILITIES.has(capability)) return null;
    return {
      specialist: 'offramp',
      capability,
      domain: 'naira_offramp',
    };
  }
  if (preDomains.size === 1 && preDomains.has('scheduled_payments')) {
    const capability = selectSchedulerSubIntentCapability(request);
    if (capability === 'list_scheduled_obligations') {
      return {
        specialist: 'scheduler',
        capability,
        domain: 'scheduled_payments',
      };
    }
    return null;
  }

  if (sourceTool === 'delegate_market_research') {
    return {
      specialist: 'market',
      capability: 'predict_market_outlook',
      domain: 'market_forecast',
    };
  }

  if (parseBrowseNftMarketplaceFastPath(request)) {
    return {
      specialist: 'nft',
      capability: 'browse_nft_marketplace',
      domain: 'nft',
    };
  }

  if (parseOpenNftArtStudioFastPath(request, selectedNftArtwork)) {
    return {
      specialist: 'nft',
      capability: 'browse_nft_art_styles',
      domain: 'nft',
    };
  }

  // Dedicated zero-LLM read parsers take priority even when multi-label keywords overlap
  // (e.g. "How much is my SUI worth in USD?" or "Show @david's history" or DeepBook orderbook/open orders).
  if (parsePureSuiPriceFastPath(request)) {
    return {
      specialist: 'market',
      capability: 'get_sui_price',
      domain: 'market_price',
    };
  }
  if (parsePureHistoryFastPath(request)) {
    return {
      specialist: 'wallet',
      capability: 'view_history',
      domain: 'history',
    };
  }
  const pureDeepBook = parsePureDeepBookReadFastPath(request);
  if (pureDeepBook) {
    const capMap: Record<typeof pureDeepBook.tool, string> = {
      get_best_swap_quote: 'spot_quote',
      get_deepbook_pools: 'deepbook_pools',
      get_deepbook_quote: 'deepbook_quote',
      get_deepbook_orderbook: 'deepbook_orderbook',
      get_deepbook_orders: 'deepbook_orders',
    };
    return {
      specialist: 'deepbook',
      capability: capMap[pureDeepBook.tool],
      domain: 'deepbook_trade',
    };
  }

  if (MUTATING_OR_COMPOUND_HINT_RE.test(request)) {
    return null;
  }

  const domains = preDomains;
  if (domains.size !== 1) return null;
  const [onlyDomain] = Array.from(domains);
  if (!onlyDomain) return null;

  if (onlyDomain === 'market_forecast' && EXPLICIT_PREDICTION_BET_QUERY_RE.test(request)) {
    return {
      specialist: 'prediction',
      capability: 'list_prediction_markets',
      domain: 'market_forecast',
    };
  }

  if (onlyDomain === 'launchpad_curve') {
    // Only fast-lane explicit read-only bonding curve / token feed requests
    if (!/\b(?:feed|market\s+feed|reserves?|spot\s+price|graduation|bonding\s*curve|launched\s+tokens?|token\s+feed)\b/i.test(request)) {
      return null;
    }
  }

  const mapped = SINGLE_READ_FAST_LANE_MAP[onlyDomain];
  if (!mapped) return null;
  return {
    specialist: mapped.specialist,
    capability: mapped.capability,
    domain: onlyDomain,
  };
}

/**
 * Zero-planner single-step commit fast-lane detector for unambiguous single swaps and
 * explicit `@handle`/`.sui`/`0x` transfers.
 * Routes straight into `executeDag` so Risk Guard, external confirmation pauses, 3s voice
 * cancel window, subprocess isolation, and SPLIT_BAG_BALANCE auto-recovery all run identically.
 */
export function detectDirectSingleCommitFastLane(
  request: string,
  history?: Array<{ role: 'user' | 'assistant'; content: string }>,
  pendingConfirmation?: unknown
): PlannedTaskSpec | null {
  if (pendingConfirmation) return null;
  const clean = String(request || '').trim();
  if (!clean) return null;

  // 0. Isolated non-Sui / cross-chain commit fast-lanes (Stellar ZK / auto-bridge, Solana ZK, NEAR Intents)
  // Feed straight into `executeDag` so deterministic Risk Guard evaluates them and sets `riskGuardApproved: true`!
  const preDomains = classifyTurnDomains(clean, history);
  if (preDomains.size === 1 && preDomains.has('stellar_rail')) {
    const pickedStellar = selectStellarSubIntentTools(clean);
    const capability = pickedStellar[0] || 'stellar_get_zk_vault';
    const usdSend = parseUsdDenominatedAssetSend(clean);
    if (usdSend && usdSend.recipient) {
      // "send 1 USDC worth of XLM to G..." -> USDC is only the unit of value; the Stellar send tool
      // converts dollars -> XLM and auto-selects/bridges the funding vault (Stellar vault, Stellar
      // account, or Sui vault). Never ask which USDC/vault to use.
      return {
        id: 'fast_stellar_1',
        specialist: 'stellar',
        capability: 'stellar_prepare_zk_transfer',
        goal: `Send $${usdSend.amountUsd} worth of XLM to ${usdSend.recipient} (stellar_prepare_zk_transfer amountUsd=${usdSend.amountUsd}, asset=XLM; funding vault is auto-selected, do not ask which USDC or vault)`,
        inputs: {
          recipientAddress: usdSend.recipient,
          amountUsd: usdSend.amountUsd,
          asset: 'XLM',
        },
        dependsOn: [],
        kind: 'commit',
      };
    }
    if (FAST_LANE_COMMIT_CAPABILITIES.has(capability)) {
      return {
        id: 'fast_stellar_1',
        specialist: 'stellar',
        capability,
        goal: clean,
        inputs: {},
        dependsOn: [],
        kind: 'commit',
      };
    }
    return null;
  }
  if (preDomains.size === 1 && preDomains.has('near_intents')) {
    const capability = pickNearIntentsFastLaneCapability(clean);
    if (FAST_LANE_COMMIT_CAPABILITIES.has(capability)) {
      const grounded = groundCrossChainIntent(clean);
      const groundedInputs: Record<string, unknown> =
        grounded &&
        grounded.confidence === 'exact' &&
        grounded.originAsset &&
        grounded.destinationAsset &&
        typeof grounded.amount === 'number' &&
        grounded.amount > 0
          ? {
              originAsset: grounded.originAsset,
              ...(grounded.originChain ? { originChain: grounded.originChain } : {}),
              destinationAsset: grounded.destinationAsset,
              ...(grounded.destinationChain ? { destinationChain: grounded.destinationChain } : {}),
              amount: grounded.amount,
              ...(grounded.swapType ? { swapType: grounded.swapType } : {}),
              ...(grounded.recipient ? { recipient: grounded.recipient } : {}),
              _groundedCrossChain: grounded,
            }
          : {};
      return {
        id: 'fast_near_intents_1',
        specialist: 'wallet',
        capability,
        goal: clean,
        inputs: groundedInputs,
        dependsOn: [],
        kind: 'commit',
      };
    }
    return null;
  }

  if (preDomains.size === 1 && preDomains.has('bill_payment')) {
    const capability = pickBillPaymentCapability(clean);
    if (FAST_LANE_COMMIT_CAPABILITIES.has(capability)) {
      return {
        id: 'fast_billpay_1',
        specialist: 'billpay',
        capability,
        goal: clean,
        inputs: {},
        dependsOn: [],
        kind: 'commit',
      };
    }
    return null;
  }

  if (preDomains.size === 1 && preDomains.has('naira_offramp')) {
    const capability = pickNairaOfframpCapability(clean);
    if (FAST_LANE_COMMIT_CAPABILITIES.has(capability)) {
      return {
        id: 'fast_naira_offramp_1',
        specialist: 'offramp',
        capability,
        goal: clean,
        inputs: {},
        dependsOn: [],
        kind: 'commit',
      };
    }
    return null;
  }

  if (preDomains.size === 1 && preDomains.has('scheduled_payments')) {
    const capability = selectSchedulerSubIntentCapability(clean);
    if (capability !== 'list_scheduled_obligations') {
      return {
        id: 'fast_scheduler_1',
        specialist: 'scheduler',
        capability,
        goal: clean,
        inputs: {},
        dependsOn: [],
        kind: 'prepare',
      };
    }
    return null;
  }

  if (preDomains.size === 1 && preDomains.has('policy_budget')) {
    return {
      id: 'fast_policy_budget_1',
      specialist: 'policy',
      capability: 'prepare_policy_budget_update',
      goal: clean,
      inputs: {},
      dependsOn: [],
      kind: 'prepare',
    };
  }

  if (clean.length > 160) return null;
  if (DIRECT_COMMIT_COMPOUND_OR_ALIAS_RE.test(clean)) return null;
  // Never hijack scheduled payments, Stellar/XLM, or cross-chain NEAR Intents requests onto Sui-only immediate commits
  if (
    preDomains.has('scheduled_payments') ||
    preDomains.has('stellar_rail') ||
    preDomains.has('near_intents') ||
    preDomains.has('bill_payment')
  ) {
    return null;
  }

  // 1. Direct single swap ("Swap 2 SUI to USDC", "Convert 5 SUI into DEEP", "Convert 200 LOFI to USDC into my vault")
  const swapMatch = clean.match(
    /^(?:please\s+)?(?:swap|convert|exchange)\s+([0-9]+(?:\.[0-9]+)?)\s+\$?([a-z0-9]{2,12})(?:\s+tokens?)?\s+(?:to|into|for)\s+\$?([a-z0-9]{2,12})(?:\s+on\s+(deepbook|curve|launchpad))?(?:\s+(?:(?:in)?to\s+my\s+(?:iwallet\s+|sui\s+)?(?:vault|wallet|account)|for\s+me))?\s*[.!]?$/i
  );
  if (swapMatch) {
    const amount = Number(swapMatch[1]);
    const fromAsset = swapMatch[2]!.toUpperCase();
    const toAsset = swapMatch[3]!.toUpperCase();
    const venueRaw = swapMatch[4]?.toLowerCase();
    if (
      Number.isFinite(amount) &&
      amount > 0 &&
      fromAsset !== toAsset &&
      !FIAT_CODES_SET.has(fromAsset) &&
      !FIAT_CODES_SET.has(toAsset) &&
      !NON_SUI_DIRECT_FAST_LANE_ASSETS.has(fromAsset) &&
      !NON_SUI_DIRECT_FAST_LANE_ASSETS.has(toAsset)
    ) {
      const preferredVenue =
        venueRaw === 'deepbook'
          ? 'deepbook'
          : venueRaw === 'curve' || venueRaw === 'launchpad'
            ? 'launchpad'
            : undefined;
      return {
        id: 'fast_swap_1',
        specialist: 'wallet',
        capability: 'swap',
        goal: clean,
        inputs: {
          fromAsset,
          toAsset,
          amount,
          ...(preferredVenue ? { preferredVenue } : {}),
        },
        dependsOn: [],
        kind: 'commit',
      };
    }
  }

  // 1B. Direct single target-output swap ("Convert my LOFI to 5 USDC", "Swap LOFI for 5 USDC into my vault")
  const swapTargetMatch = clean.match(
    /^(?:please\s+)?(?:swap|convert|exchange)\s+(?:my\s+|some\s+)?\$?([a-z0-9]{2,12})(?:\s+tokens?)?\s+(?:to|into|for)\s+([0-9]+(?:\.[0-9]+)?)\s+\$?([a-z0-9]{2,12})(?:\s+on\s+(deepbook|curve|launchpad))?(?:\s+(?:(?:in)?to\s+my\s+(?:iwallet\s+|sui\s+)?(?:vault|wallet|account)|for\s+me))?\s*[.!]?$/i
  );
  if (swapTargetMatch) {
    const fromAsset = swapTargetMatch[1]!.toUpperCase();
    const targetAmount = Number(swapTargetMatch[2]);
    const toAsset = swapTargetMatch[3]!.toUpperCase();
    const venueRaw = swapTargetMatch[4]?.toLowerCase();
    if (
      Number.isFinite(targetAmount) &&
      targetAmount > 0 &&
      fromAsset !== toAsset &&
      !FIAT_CODES_SET.has(fromAsset) &&
      !FIAT_CODES_SET.has(toAsset) &&
      !NON_SUI_DIRECT_FAST_LANE_ASSETS.has(fromAsset) &&
      !NON_SUI_DIRECT_FAST_LANE_ASSETS.has(toAsset)
    ) {
      const preferredVenue =
        venueRaw === 'deepbook'
          ? 'deepbook'
          : venueRaw === 'curve' || venueRaw === 'launchpad'
            ? 'launchpad'
            : undefined;
      return {
        id: 'fast_swap_target_1',
        specialist: 'wallet',
        capability: 'swap',
        goal: clean,
        inputs: {
          fromAsset,
          toAsset,
          targetAmount,
          ...(preferredVenue ? { preferredVenue } : {}),
        },
        dependsOn: [],
        kind: 'commit',
      };
    }
  }

  // 1C. Direct single swap-all ("Swap all my LOFI to USDC", "Swap the LOFI to USDC", "Please swap all the LOFI to USDC",
  //     "Convert 100% of my LOFI into USDC", "Please swap all the LOFI together" with recent destination)
  const swapAllPairMatch = clean.match(
    /^(?:please\s+)?(?:swap|convert|exchange|sell)\s+(?:(?:(?:100%|all)(?:\s+of)?|entire|full|whole|max(?:imum)?)\s+(?:my\s+|the\s+|remaining\s+)?|(?:my\s+|the\s+)(?:(?:entire|full|whole|remaining)\s+)?)\$?([a-z0-9]{2,12})(?:\s+(?:tokens?|balance|holdings?))?(?:\s+together)?\s+(?:to|into|for)\s+\$?([a-z0-9]{2,12})(?:\s+on\s+(deepbook|curve|launchpad))?(?:\s+(?:(?:in)?to\s+my\s+(?:iwallet\s+|sui\s+)?(?:vault|wallet|account)|for\s+me))?\s*[.!]?$/i
  );
  if (swapAllPairMatch) {
    const fromAsset = swapAllPairMatch[1]!.toUpperCase();
    const toAsset = swapAllPairMatch[2]!.toUpperCase();
    const venueRaw = swapAllPairMatch[3]?.toLowerCase();
    if (
      isValidSwapAssetSymbol(fromAsset) &&
      isValidSwapAssetSymbol(toAsset) &&
      fromAsset !== toAsset &&
      !FIAT_CODES_SET.has(fromAsset) &&
      !FIAT_CODES_SET.has(toAsset) &&
      !NON_SUI_DIRECT_FAST_LANE_ASSETS.has(fromAsset) &&
      !NON_SUI_DIRECT_FAST_LANE_ASSETS.has(toAsset)
    ) {
      const preferredVenue =
        venueRaw === 'deepbook'
          ? 'deepbook'
          : venueRaw === 'curve' || venueRaw === 'launchpad'
            ? 'launchpad'
            : undefined;
      return {
        id: 'fast_swap_all_1',
        specialist: 'wallet',
        capability: 'swap',
        goal: clean,
        inputs: {
          fromAsset,
          toAsset,
          swapAll: true,
          ...(preferredVenue ? { preferredVenue } : {}),
        },
        dependsOn: [],
        kind: 'commit',
      };
    }
  }

  const swapAllFromOnlyMatch = clean.match(
    /^(?:please\s+)?(?:swap|convert|exchange|sell)\s+(?:(?:(?:100%|all)(?:\s+of)?|entire|full|whole|max(?:imum)?)\s+(?:my\s+|the\s+|remaining\s+)?|(?:my\s+|the\s+)(?:entire|full|whole|remaining)\s+)\$?([a-z0-9]{2,12})(?:\s+(?:tokens?|balance|holdings?))?(?:\s+together)?(?:\s+(?:(?:in)?to\s+my\s+(?:iwallet\s+|sui\s+)?(?:vault|wallet|account)|for\s+me))?\s*[.!]?$/i
  );
  if (swapAllFromOnlyMatch) {
    const fromAsset = swapAllFromOnlyMatch[1]!.toUpperCase();
    if (
      isValidSwapAssetSymbol(fromAsset) &&
      !FIAT_CODES_SET.has(fromAsset) &&
      !NON_SUI_DIRECT_FAST_LANE_ASSETS.has(fromAsset)
    ) {
      const inferredTo = inferMissingSwapAssetFromHistory(history, {
        excludeSymbol: fromAsset,
        wantSide: 'to',
      });
      if (
        inferredTo &&
        inferredTo !== fromAsset &&
        !FIAT_CODES_SET.has(inferredTo) &&
        !NON_SUI_DIRECT_FAST_LANE_ASSETS.has(inferredTo)
      ) {
        return {
          id: 'fast_swap_all_1',
          specialist: 'wallet',
          capability: 'swap',
          goal: clean,
          inputs: {
            fromAsset,
            toAsset: inferredTo,
            swapAll: true,
          },
          dependsOn: [],
          kind: 'commit',
        };
      }
    }
  }

  const swapAllToOnlyMatch = clean.match(
    /^(?:please\s+)?(?:swap|convert|exchange|sell)\s+(?:(?:100%|all)(?:\s+of)?(?:\s+(?:it|that|them|my\s+(?:tokens?|balance)|that\s+token))?|everything|max(?:imum)?)\s+(?:to|into|for)\s+\$?([a-z0-9]{2,12})(?:\s+(?:(?:in)?to\s+my\s+(?:iwallet\s+|sui\s+)?(?:vault|wallet|account)|for\s+me))?\s*[.!]?$/i
  );
  if (swapAllToOnlyMatch) {
    const toAsset = swapAllToOnlyMatch[1]!.toUpperCase();
    if (
      isValidSwapAssetSymbol(toAsset) &&
      !FIAT_CODES_SET.has(toAsset) &&
      !NON_SUI_DIRECT_FAST_LANE_ASSETS.has(toAsset)
    ) {
      const inferredFrom = inferMissingSwapAssetFromHistory(history, {
        excludeSymbol: toAsset,
        wantSide: 'from',
      });
      if (
        inferredFrom &&
        inferredFrom !== toAsset &&
        !FIAT_CODES_SET.has(inferredFrom) &&
        !NON_SUI_DIRECT_FAST_LANE_ASSETS.has(inferredFrom)
      ) {
        return {
          id: 'fast_swap_all_1',
          specialist: 'wallet',
          capability: 'swap',
          goal: clean,
          inputs: {
            fromAsset: inferredFrom,
            toAsset,
            swapAll: true,
          },
          dependsOn: [],
          kind: 'commit',
        };
      }
    }
  }

  // 2. Direct single spot buy/sell ("Buy 1 SUI", "Buy 5 SUI with USDC", "Sell 2 SUI")
  const spotBuyMatch = clean.match(
    /^(?:please\s+)?(?:buy|purchase)\s+([0-9]+(?:\.[0-9]+)?)\s+([a-z0-9]{2,12})(?:\s+(?:with|using)\s+([a-z0-9]{2,12}))?\s*[.!]?$/i
  );
  if (spotBuyMatch) {
    const targetAmount = Number(spotBuyMatch[1]);
    const toAsset = spotBuyMatch[2]!.toUpperCase();
    const fromAsset = (spotBuyMatch[3]?.toUpperCase() || (toAsset === 'SUI' ? 'USDC' : 'SUI'));
    if (
      Number.isFinite(targetAmount) &&
      targetAmount > 0 &&
      MAJOR_SPOT_TOKEN_SET.has(toAsset) &&
      MAJOR_SPOT_TOKEN_SET.has(fromAsset) &&
      fromAsset !== toAsset
    ) {
      return {
        id: 'fast_spot_buy_1',
        specialist: 'wallet',
        capability: 'swap',
        goal: clean,
        inputs: {
          fromAsset,
          toAsset,
          targetAmount,
        },
        dependsOn: [],
        kind: 'commit',
      };
    }
  }

  const spotSellMatch = clean.match(
    /^(?:please\s+)?sell\s+([0-9]+(?:\.[0-9]+)?)\s+([a-z0-9]{2,12})(?:\s+(?:for|to|into)\s+([a-z0-9]{2,12}))?\s*[.!]?$/i
  );
  if (spotSellMatch) {
    const amount = Number(spotSellMatch[1]);
    const fromAsset = spotSellMatch[2]!.toUpperCase();
    const toAsset = (spotSellMatch[3]?.toUpperCase() || (fromAsset === 'SUI' ? 'USDC' : 'SUI'));
    if (
      Number.isFinite(amount) &&
      amount > 0 &&
      MAJOR_SPOT_TOKEN_SET.has(fromAsset) &&
      MAJOR_SPOT_TOKEN_SET.has(toAsset) &&
      fromAsset !== toAsset
    ) {
      return {
        id: 'fast_spot_sell_1',
        specialist: 'wallet',
        capability: 'swap',
        goal: clean,
        inputs: {
          fromAsset,
          toAsset,
          amount,
        },
        dependsOn: [],
        kind: 'commit',
      };
    }
  }

  // 3. Direct explicit single send ("Send 1 SUI to @david", "send 0.02 sui @test", "Transfer 2.5 USDC to alice.sui", "Send 0.2 SUI to 0x...")
  const sendMatch = clean.match(
    /^(?:please\s+)?(?:send|transfer|pay|tip)\s+([0-9]+(?:\.[0-9]+)?)\s+\$?([a-z0-9]{2,12})\s+(?:to\s+)?(@[a-z0-9_-]{2,}|[a-z0-9-]{2,}\.(?:iwallet\.)?sui|0x[a-f0-9]{16,64})\s*[.!]?$/i
  );
  if (sendMatch) {
    const amount = Number(sendMatch[1]);
    const asset = sendMatch[2]!.toUpperCase();
    const recipient = sendMatch[3]!.trim();
    if (
      Number.isFinite(amount) &&
      amount > 0 &&
      !FIAT_CODES_SET.has(asset) &&
      !NON_SUI_DIRECT_FAST_LANE_ASSETS.has(asset)
    ) {
      return {
        id: 'fast_send_1',
        specialist: 'wallet',
        capability: 'send_asset',
        goal: clean,
        inputs: {
          recipientAddress: recipient,
          recipient,
          amount,
          asset,
        },
        dependsOn: [],
        kind: 'commit',
      };
    }
  }

  return null;
}

export interface SchedulerRunInput {
  user: Parameters<SpecialistRegistry['get']>[0] extends never ? never : any;
  sessionId: string;
  request: string;
  sourceTool: 'execute_iwallet_action' | 'delegate_market_research' | 'user_decision';
  toolArgs?: Record<string, unknown>;
  artifactId?: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  pendingConfirmation?: any;
  activeHistoryContext?: any;
  selectedNftArtwork?: any;
  blackboard: OrchestratorBlackboard;
  flowBlueprint?: TransactionFlowBlueprint | null;
  policyMaxAmount?: number | null;
  trustedRecipients?: string[];
  onProgress?: (event: any) => void;
  onMemoryAdvance?: (nextState: any) => void;
  onTaskStatus?: (task: PlannedTaskSpec, status: string, result?: TaskResult) => void;
  onOrchestrationEvent?: (event: {
    phase: OrchestratorNarrationPhase;
    priority: OrchestratorNarrationPriority;
    specialist?: AgentId;
    capability?: string;
    detail?: string;
    taskCount?: number;
  }) => void;
  signal: AbortSignal;
  cancelWindow?: { ms: number; releaseSignal?: AbortSignal };
}

export interface SchedulerRunOutput {
  status: 'done' | 'awaiting_user' | 'awaiting_device' | 'failed' | 'cancelled' | 'out_of_scope' | 'fallback_legacy';
  fallbackReason?: string;
  usedFastLane: boolean;
  plannerMs: number;
  iterations: number;
  results: TaskResult[];
  /** Unexecuted downstream tasks saved when an upstream task enters `awaiting_device` (sequential saga). */
  pendingChainTasks: PlannedTaskSpec[];
  outOfScopeReason?: string;
  clarifyQuestion?: string;
}

/**
 * Parallel DAG Scheduler with:
 * - Speculative fast-lane read execution (0 ms added latency for read queries).
 * - Parallel dispatch of independent DAG nodes + topological sequencing for `dependsOn`.
 * - Deterministic Risk Guard check before every `commit` task.
 * - Automatic safe prep recovery (`SPLIT_BAG_BALANCE` -> stage_received_assets -> retry once).
 * - Bounded LLM replanning (<= 3 iterations, <= 6 total tasks executed).
 * - Sequential saga pause on `awaiting_device` (remaining dependent tasks execute on settlement).
 */
export type RecipientPreResolver = (
  rawRecipient: string
) => Promise<{ address: string; domain?: string; isExternal?: boolean } | null>;

function isTestRunnerEnv(): boolean {
  return (
    process.env.NODE_ENV === 'test' ||
    process.argv.some((a) => a.includes('--test') || a.endsWith('.spec.ts'))
  );
}

const SELF_RECIPIENT_PHRASE_RE =
  /^(?:me|myself|self|owner|user|my\s+(?:own\s+)?(?:sui\s+|iwallet\s+)?(?:vault|wallet|account|balance|address)|own\s+(?:vault|wallet|iwallet))$/i;

/**
 * Strips redundant `wallet.send_asset` tasks targeting the user's own iWallet vault/handle
 * when paired with a `swap` task — because every Sui swap already deposits output directly
 * back into the user's own `IIdentityV2` vault!
 */
export async function pruneRedundantSelfSendAfterSwap(
  tasks: readonly PlannedTaskSpec[],
  opts: {
    selfVaultId?: string | null;
    selfAddress?: string | null;
    selfGmail?: string | null;
    resolveRecipientFn?: (
      raw: string,
      options?: { selfVaultId?: string | null }
    ) => Promise<{ status?: string; reason?: string; targetAddress?: string } | null>;
  }
): Promise<PlannedTaskSpec[]> {
  if (!Array.isArray(tasks) || tasks.length < 2) return [...tasks];
  const hasSwapTask = tasks.some(
    (t) =>
      t.capability === 'swap' ||
      t.capability === 'deepbook_swap' ||
      t.capability === 'execute_spot_swap'
  );
  const hasSendTask = tasks.some(
    (t) => t.specialist === 'wallet' && t.capability === 'send_asset'
  );
  if (!hasSwapTask || !hasSendTask) return [...tasks];

  let selfVaultLower = String(opts.selfVaultId || '').trim().toLowerCase();
  const selfAddrLower = String(opts.selfAddress || '').trim().toLowerCase();
  let selfAgentNameLower = '';
  const useLiveResolver = !isTestRunnerEnv();
  if ((!selfVaultLower || !selfAgentNameLower) && useLiveResolver && (opts.selfAddress || opts.selfGmail)) {
    const foundAgent = await findIWalletAgentStrict(
      opts.selfAddress || opts.selfGmail || undefined,
      undefined,
      { requireSpendCredentials: false }
    ).catch(() => null);
    if (!selfVaultLower && foundAgent?.identity_id) {
      selfVaultLower = foundAgent.identity_id.trim().toLowerCase();
    }
    if (foundAgent?.name) {
      selfAgentNameLower = foundAgent.name.trim().toLowerCase().replace(/^@/, '').replace(/\.iwallet\.sui$/, '');
    }
  }
  const resolver =
    opts.resolveRecipientFn ??
    (useLiveResolver
      ? (raw: string, o?: { selfVaultId?: string | null }) =>
          resolveTransferRecipient(raw, o).catch(() => null)
      : null);

  const kept: PlannedTaskSpec[] = [];
  for (const task of tasks) {
    if (task.specialist === 'wallet' && task.capability === 'send_asset') {
      const inputs = task.inputs || {};
      const candidate = String(
        inputs.recipientAddress || inputs.recipient || inputs.to || ''
      ).trim();
      const candLower = candidate.toLowerCase();
      const candHandle = candLower.replace(/^@/, '').replace(/\.iwallet\.sui$/, '');
      if (
        !candidate ||
        SELF_RECIPIENT_PHRASE_RE.test(candidate) ||
        (selfVaultLower && candLower === selfVaultLower) ||
        (selfAddrLower && candLower === selfAddrLower) ||
        (selfAgentNameLower && candHandle === selfAgentNameLower)
      ) {
        continue;
      }
      if (resolver && selfVaultLower) {
        const res = await resolver(candidate, { selfVaultId: selfVaultLower }).catch(() => null);
        const resolvedAddr =
          res && 'targetAddress' in res && typeof res.targetAddress === 'string'
            ? res.targetAddress.toLowerCase()
            : '';
        const resolvedReason =
          res && 'reason' in res && typeof res.reason === 'string' ? res.reason : '';
        if (
          (res?.status === 'invalid_address' && resolvedReason === 'self_vault') ||
          (resolvedAddr && resolvedAddr === selfVaultLower)
        ) {
          continue;
        }
      }
    }
    kept.push(task);
  }
  return kept.length > 0 ? kept : [...tasks];
}

export class OrchestratorScheduler {
  private readonly ptbBundleExecutor: PtbBundleExecutor;
  private readonly recipientPreResolver?: RecipientPreResolver;

  constructor(
    private readonly planner: OrchestratorPlanner,
    private readonly specialists: SpecialistRegistry,
    opts?: {
      ptbBundleExecutor?: PtbBundleExecutor;
      recipientPreResolver?: RecipientPreResolver;
    }
  ) {
    this.ptbBundleExecutor = opts?.ptbBundleExecutor ?? defaultPtbBundleExecutor;
    this.recipientPreResolver = opts?.recipientPreResolver;
  }

  private async preResolveRecipientsForFusion(
    tasks: readonly PlannedTaskSpec[],
    blackboard: OrchestratorBlackboard,
    selfVaultId?: string | null
  ): Promise<void> {
    const useLiveResolver = !isTestRunnerEnv();
    const resolver: RecipientPreResolver | null =
      this.recipientPreResolver ??
      (useLiveResolver
        ? async (raw: string) => {
            const res: any = await resolveTransferRecipient(raw, {
              selfVaultId: selfVaultId || undefined,
            }).catch(() => null);
            if (res?.status === 'platform_exact' && res.targetAddress) {
              return { address: res.targetAddress, domain: res.domain, isExternal: false };
            }
            if (res?.status === 'external_suins' && res.targetAddress) {
              return { address: res.targetAddress, domain: res.domain, isExternal: Boolean(res.isExternal) };
            }
            if ((res?.status === 'address' || res?.status === 'raw_address') && res.targetAddress) {
              return { address: res.targetAddress, isExternal: Boolean(res.isExternal) };
            }
            return null;
          }
        : null);
    if (!resolver) return;

    const hexRe = /^0x[0-9a-fA-F]{64}$/;
    const unresolved = new Set<string>();
    for (const task of tasks) {
      const inputs = task.inputs || {};
      const candidate = String(inputs.recipientAddress || inputs.recipient || inputs.to || '').trim();
      if (!candidate || hexRe.test(candidate)) continue;
      const existing = blackboard.hasVerifiedRecipient(candidate);
      if (existing && hexRe.test(existing.value)) continue;
      unresolved.add(candidate);
    }
    if (unresolved.size === 0) return;

    await Promise.all(
      Array.from(unresolved).map(async (raw) => {
        const hit = await resolver(raw).catch(() => null);
        if (hit && hexRe.test(hit.address)) {
          blackboard.recordEntity({
            key: `recipient:${raw.toLowerCase()}`,
            kind: 'recipient',
            label: raw,
            value: hit.address,
            ...(hit.domain ? { domain: hit.domain } : {}),
            verified: true,
            source: 'tool_result',
            isExternal: Boolean(hit.isExternal),
          });
        }
      })
    );
  }

  async run(input: SchedulerRunInput): Promise<SchedulerRunOutput> {
    const fastLane = detectReadOnlyFastLane(
      input.request,
      input.history,
      input.sourceTool,
      input.selectedNftArtwork
    );
    let speculativePromise: Promise<TaskResult> | null = null;
    let speculativeAbort: AbortController | null = null;
    let speculativeTask: PlannedTaskSpec | null = null;

    // 1. Fast-lane speculative launch: starts specialist in the SAME tick (t≈0) for single read-only queries!
    if (fastLane) {
      const specialist = this.specialists.get(fastLane.specialist);
      if (specialist) {
        speculativeAbort = new AbortController();
        const onParentAbort = () => speculativeAbort?.abort(input.signal.reason);
        input.signal.addEventListener('abort', onParentAbort, { once: true });

        speculativeTask = {
          id: 'fast_1',
          specialist: fastLane.specialist,
          capability: fastLane.capability,
          goal: input.request,
          inputs: { ...(input.toolArgs || {}) },
          dependsOn: [],
          kind: 'read',
        };
        const slice = input.blackboard.projectSlice(speculativeTask);
        input.onTaskStatus?.(speculativeTask, 'running');
        speculativePromise = specialist
          .run({
            user: input.user,
            sessionId: input.sessionId,
            task: speculativeTask,
            slice,
            history: input.history,
            pendingConfirmation: input.pendingConfirmation,
            activeHistoryContext: input.activeHistoryContext,
            selectedNftArtwork: input.selectedNftArtwork,
            artifactId: input.artifactId,
            riskGuardApproved: false,
            onProgress: input.onProgress,
            onMemoryAdvance: input.onMemoryAdvance,
            signal: speculativeAbort.signal,
          })
          .finally(() => {
            input.signal.removeEventListener('abort', onParentAbort);
          });
      }
    }

    // If single read-only fast-lane matched and planner isn't configured (or to guarantee zero extra LLM call on pure reads):
    if (fastLane && speculativePromise && speculativeTask) {
      try {
        const res = await speculativePromise;
        input.blackboard.recordTaskResult(res);
        input.onTaskStatus?.(speculativeTask, res.status, res);
        return {
          status:
            res.status === 'cancelled'
              ? 'cancelled'
              : res.status === 'failed'
                ? 'failed'
                : res.status === 'awaiting_device'
                  ? 'awaiting_device'
                  : res.status === 'awaiting_user'
                    ? 'awaiting_user'
                    : 'done',
          usedFastLane: true,
          plannerMs: 0,
          iterations: 1,
          results: [res],
          pendingChainTasks: [],
        };
      } catch (err) {
        if (input.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
          return {
            status: 'cancelled',
            usedFastLane: true,
            plannerMs: 0,
            iterations: 1,
            results: [],
            pendingChainTasks: [],
          };
        }
        return {
          status: 'failed',
          usedFastLane: true,
          plannerMs: 0,
          iterations: 1,
          results: [
            {
              taskId: speculativeTask.id,
              specialist: speculativeTask.specialist,
              capability: speculativeTask.capability,
              status: 'failed',
              reply: err instanceof Error ? err.message : String(err),
              errorMessage: err instanceof Error ? err.message : String(err),
            },
          ],
          pendingChainTasks: [],
        };
      }
    }

    // 1B. Zero-planner single-step commit fast-lane OR Orchestrator deterministic transaction flow
    // (explicit swap, explicit @user/.sui/0x send, OR cross-chain/multi-rail flow from TransactionFlowBlueprint).
    // Feeds straight into executeDag so Risk Guard, external pauses, cancel window, Blackboard flow
    // context, and SPLIT_BAG_BALANCE auto-recovery all run identically with 0 ms planner latency.
    const directCommitTask = detectDirectSingleCommitFastLane(
      input.request,
      input.history,
      input.pendingConfirmation
    );
    if (directCommitTask) {
      return this.executeDag([directCommitTask], input, {
        plannerMs: 0,
        initialIterations: 1,
        usedFastLane: true,
      });
    }

    if (
      !input.pendingConfirmation &&
      input.flowBlueprint &&
      (input.flowBlueprint.executionStrategy === 'orchestrated_flow' ||
        input.flowBlueprint.executionStrategy === 'fast_lane_commit') &&
      input.flowBlueprint.tasks.length > 0
    ) {
      return this.executeDag(input.flowBlueprint.tasks, input, {
        plannerMs: 0,
        initialIterations: 1,
        usedFastLane: input.flowBlueprint.executionStrategy === 'fast_lane_commit',
      });
    }

    // 2. Ask LLM Orchestrator Planner to decompose intent into a validated specialist DAG
    const planRes = await this.planner.plan({
      request: input.request,
      recentHistory: input.history,
      sourceHint: input.sourceTool,
      flowContext: input.flowBlueprint ?? input.blackboard.getTransactionFlow(),
      signal: input.signal,
    });

    if (input.signal.aborted) {
      return {
        status: 'cancelled',
        usedFastLane: false,
        plannerMs: planRes.elapsedMs,
        iterations: planRes.attempts,
        results: [],
        pendingChainTasks: [],
      };
    }

    if (planRes.fallbackToLegacy || !planRes.plan) {
      return {
        status: 'fallback_legacy',
        fallbackReason: planRes.fallbackReason || 'planner_fallback',
        usedFastLane: false,
        plannerMs: planRes.elapsedMs,
        iterations: planRes.attempts,
        results: [],
        pendingChainTasks: [],
      };
    }

    const plan: OrchestratorPlan = planRes.plan;
    if (plan.status === 'out_of_scope') {
      const reasonRaw = String(plan.outOfScopeReason || '');
      const domains = classifyTurnDomains(input.request, input.history);
      if (
        domains.has('stellar_rail') ||
        domains.has('near_intents') ||
        isPlatformBuyDiscoveryQuery(input.request) ||
        isConversationalConfirmationOrFollowup(input.request) ||
        input.sourceTool === 'user_decision' ||
        /\b(?:confirm(?:ation)?|approv(?:e|al)|orchestrator|widget)\b/i.test(reasonRaw)
      ) {
        return {
          status: 'fallback_legacy',
          fallbackReason: 'out_of_scope_followup_delegated_to_agent_run_turn',
          usedFastLane: false,
          plannerMs: planRes.elapsedMs,
          iterations: planRes.attempts,
          results: [],
          pendingChainTasks: [],
        };
      }
      return {
        status: 'out_of_scope',
        usedFastLane: false,
        plannerMs: planRes.elapsedMs,
        iterations: planRes.attempts,
        results: [],
        pendingChainTasks: [],
        outOfScopeReason:
          scrubPlannerInternalReason(plan.outOfScopeReason) ||
          "I can't handle that kind of request just yet.",
      };
    }

    if (plan.status === 'clarify') {
      // Parity with text `/api/chat`: never let the lightweight planner (which lacks user memory,
      // owned NFT collections, and A2UI surface builders) short-circuit an actionable domain turn
      // into a plain-text clarifying question — delegate to `AgentService.runTurn` instead.
      const domains = classifyTurnDomains(input.request, input.history);
      if (
        domains.size > 0 ||
        isPlatformBuyDiscoveryQuery(input.request) ||
        isConversationalConfirmationOrFollowup(input.request) ||
        input.sourceTool === 'user_decision' ||
        Boolean(parseOpenNftArtStudioFastPath(input.request, input.selectedNftArtwork)) ||
        /\bmint\b/i.test(input.request)
      ) {
        return {
          status: 'fallback_legacy',
          fallbackReason: 'clarify_delegated_to_agent_run_turn',
          usedFastLane: false,
          plannerMs: planRes.elapsedMs,
          iterations: planRes.attempts,
          results: [],
          pendingChainTasks: [],
        };
      }
      return {
        status: 'awaiting_user',
        usedFastLane: false,
        plannerMs: planRes.elapsedMs,
        iterations: planRes.attempts,
        results: [],
        pendingChainTasks: [],
        clarifyQuestion: scrubPlannerInternalReason(plan.clarifyQuestion || plan.summary),
      };
    }

    // Preserve the user's exact utterance for single-task NFT specialist runs so planner
    // paraphrasing never strips collection names/quantities or bypasses A2UI studio/chooser paths,
    // and protect single-task swap/transfer/policy runs when planner paraphrasing drops an explicit
    // token or amount present in `input.request` (without overriding when planner enriched a pronoun
    // with a resolved token from history).
    const normalizedPlanTasks = await pruneRedundantSelfSendAfterSwap(
      normalizeMisroutedSpotCurveTasks(plan.tasks, input.request),
      {
        selfVaultId: input.user?.agentId || null,
        selfAddress: input.user?.address || null,
        selfGmail: input.user?.gmail || null,
      }
    );
    let effectivePlanTasks: PlannedTaskSpec[] = normalizedPlanTasks;
    if (normalizedPlanTasks.length === 1 && normalizedPlanTasks[0]) {
      const single = normalizedPlanTasks[0]!;
      if (single.specialist === 'nft') {
        effectivePlanTasks = [{ ...single, goal: input.request }];
      } else if (
        single.specialist === 'wallet' ||
        single.specialist === 'policy' ||
        single.specialist === 'deepbook'
      ) {
        const tokenRe =
          /\b(?:SUI|USDC|DBUSDC|USDT|DEEP|WAL|CETUS|LOFI|BTC|WBTC|LBTC|SBTC|ETH|WETH|BLUE|NAVX|NS|BUCK|SCA|BLUB|HIPPO|SEND|AFSUI|HASUI|VSUI|SOL|XLM)\b|\$([A-Za-z][A-Za-z0-9]{1,10})\b/gi;
        const reqTokens = new Set(
          [...input.request.matchAll(tokenRe)].map((m) =>
            String(m[1] || m[0] || '').replace(/^\$/, '').toUpperCase()
          )
        );
        const goalAndInputsText = `${single.goal} ${JSON.stringify(single.inputs || {})}`;
        const planTokens = new Set(
          [...goalAndInputsText.matchAll(tokenRe)].map((m) =>
            String(m[1] || m[0] || '').replace(/^\$/, '').toUpperCase()
          )
        );
        const droppedAnyToken = [...reqTokens].some((tok) => !planTokens.has(tok));
        const addedAnyToken = [...planTokens].some((tok) => !reqTokens.has(tok));
        if (droppedAnyToken && !addedAnyToken) {
          effectivePlanTasks = [{ ...single, goal: input.request }];
        }
      }
    }

    // 3. Execute the task DAG with parallel waves, Risk Guard, and bounded replanning
    if (effectivePlanTasks.length >= 2) {
      input.onOrchestrationEvent?.({
        phase: 'plan_ready',
        priority: 'immediate',
        detail: plan.summary,
        taskCount: effectivePlanTasks.length,
      });
    }
    return this.executeDag(effectivePlanTasks, input, {
      plannerMs: planRes.elapsedMs,
      initialIterations: 1,
    });
  }

  /**
   * Executes a pre-validated list of DAG tasks (also used to resume sequential saga steps
   * after an `awaiting_device` task settles on-chain).
   */
  async executeDag(
    initialTasks: readonly PlannedTaskSpec[],
    input: SchedulerRunInput,
    meta?: { plannerMs?: number; initialIterations?: number; usedFastLane?: boolean }
  ): Promise<SchedulerRunOutput> {
    const usedFastLane = Boolean(meta?.usedFastLane);
    const completed = new Map<string, TaskResult>();
    const orderedResults: TaskResult[] = [];
    const recoveredTaskIds = new Set<string>();
    let pendingTasks: PlannedTaskSpec[] = [...initialTasks];
    let totalExecuted = 0;
    let iterations = meta?.initialIterations ?? 1;
    let totalPlannerMs = meta?.plannerMs ?? 0;
    const splitBagRetriedIds = new Set<string>();

    while (pendingTasks.length > 0 && totalExecuted < MAX_TASKS_PER_RUN) {
      if (input.signal.aborted) {
        return {
          status: 'cancelled',
          usedFastLane,
          plannerMs: totalPlannerMs,
          iterations,
          results: orderedResults,
          pendingChainTasks: [],
        };
      }

      // Find all ready tasks whose dependsOn are all in `completed` with status === 'done'
      const ready: PlannedTaskSpec[] = [];
      const waiting: PlannedTaskSpec[] = [];
      for (const t of pendingTasks) {
        const depsSatisfied = (t.dependsOn || []).every(
          (depId) => completed.get(depId)?.status === 'done'
        );
        if (depsSatisfied) {
          ready.push(t);
        } else {
          waiting.push(t);
        }
      }

      if (ready.length === 0) {
        // Unsatisfiable dependencies (upstream failed/paused)
        break;
      }

      // Phase 3 Atomic Cross-Agent PTB Fusion (up to 1,024 Move commands in ONE atomic Sui PTB):
      // If >= 2 pending on-chain tasks (transfers, swaps, limit orders, prediction bets, NFT ops)
      // have all their non-fusable prerequisites satisfied, pre-resolve any @username/.sui
      // recipients in parallel, verify fusibility + Risk Guard on every leg, and fuse into 1 PTB!
      const candidateCommitIds = new Set<string>();
      for (const t of pendingTasks) {
        if (isFusibleOnChainTask(t)) candidateCommitIds.add(t.id);
      }
      const fusibleCommitWave = pendingTasks.filter(
        (t) =>
          isFusibleOnChainTask(t) &&
          (t.dependsOn || []).every(
            (depId) => completed.get(depId)?.status === 'done' || candidateCommitIds.has(depId)
          )
      );

      if (fusibleCommitWave.length >= 2) {
        await this.preResolveRecipientsForFusion(
          fusibleCommitWave,
          input.blackboard,
          input.user?.agentId || null
        );
        const fusibility = checkTasksFusibility(fusibleCommitWave, input.blackboard);
        if (fusibility.fusible) {
          // Run deterministic Risk Guard on EVERY leg before fusing
          let blockedGuard: { task: PlannedTaskSpec; action: 'reject' | 'awaiting_user'; code?: string; reason?: string } | null =
            null;
          for (const legTask of fusibleCommitWave) {
            const guard = evaluateRiskGuard(legTask, {
              userUtterance: input.request,
              blackboard: input.blackboard,
              policyMaxAmount: input.policyMaxAmount,
              trustedRecipients: input.trustedRecipients,
            });
            if (guard.action !== 'allow') {
              blockedGuard = {
                task: legTask,
                action: guard.action,
                code: guard.code,
                reason: guard.reason,
              };
              break;
            }
          }

          if (!blockedGuard) {
            input.onOrchestrationEvent?.({
              phase: 'ptb_fusion',
              priority: 'immediate',
              taskCount: fusibleCommitWave.length,
            });
            for (const legTask of fusibleCommitWave) {
              input.onTaskStatus?.(legTask, 'running');
            }
            let bundleRes: TaskResult | null = null;
            try {
              bundleRes = await this.ptbBundleExecutor(fusibility.legs, fusibleCommitWave, input);
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              bundleRes = {
                taskId: fusibleCommitWave.map((t) => t.id).join('+'),
                specialist: 'wallet',
                capability: 'atomic_ptb_bundle',
                status: 'failed',
                reply: msg,
                errorMessage: msg,
              };
            }

            if (bundleRes) {
              const fusedIdSet = new Set(fusibleCommitWave.map((t) => t.id));
              const remainingAfterFusion = pendingTasks.filter((t) => !fusedIdSet.has(t.id));
              totalExecuted += fusibleCommitWave.length;
              orderedResults.push(bundleRes);
              input.blackboard.recordTaskResult(bundleRes);
              for (const legTask of fusibleCommitWave) {
                completed.set(legTask.id, bundleRes);
                input.onTaskStatus?.(legTask, bundleRes.status, bundleRes);
              }

              if (bundleRes.status === 'cancelled' || input.signal.aborted) {
                return {
                  status: 'cancelled',
                  usedFastLane: false,
                  plannerMs: totalPlannerMs,
                  iterations,
                  results: orderedResults,
                  pendingChainTasks: [],
                };
              }
              if (bundleRes.status === 'awaiting_device') {
                return {
                  status: 'awaiting_device',
                  usedFastLane: false,
                  plannerMs: totalPlannerMs,
                  iterations,
                  results: orderedResults,
                  pendingChainTasks: remainingAfterFusion,
                };
              }
              if (bundleRes.status === 'failed') {
                return {
                  status: 'failed',
                  usedFastLane: false,
                  plannerMs: totalPlannerMs,
                  iterations,
                  results: orderedResults,
                  pendingChainTasks: [],
                };
              }

              pendingTasks = remainingAfterFusion;
              continue;
            }
          }
        }
      }

      // Run ready tasks in parallel!
      const waveOutcomes = await Promise.all(
        ready.map((task) => this.executeSingleTask(task, input))
      );

      let pausedForUser = false;
      let pausedForDevice = false;
      let cancelled = false;
      let replanTrigger: { task: PlannedTaskSpec; res: TaskResult } | null = null;
      let autoRecoverSplitBag: PlannedTaskSpec | null = null;

      for (let i = 0; i < ready.length; i += 1) {
        const task = ready[i]!;
        const res = waveOutcomes[i]!;

        // Defense-in-depth: if a redundant follow-up `send_asset` to the user's own vault ran
        // alongside/after a swap (which already returns swapped proceeds to the user's vault),
        // skip the self-vault error cleanly instead of masking the swap result!
        const isRedundantSelfVaultSendFailure =
          task.specialist === 'wallet' &&
          task.capability === 'send_asset' &&
          /is\s+your\s+own\s+iWallet\s+vault/i.test(`${res.reply || ''} ${res.errorMessage || ''}`) &&
          (orderedResults.some((r) => r.capability === 'swap' || r.capability === 'deepbook_swap') ||
            ready.some((r) => r.capability === 'swap' || r.capability === 'deepbook_swap'));
        if (isRedundantSelfVaultSendFailure) {
          totalExecuted += 1;
          completed.set(task.id, { ...res, status: 'done', reply: '' });
          continue;
        }

        totalExecuted += 1;
        completed.set(task.id, res);
        orderedResults.push(res);
        input.blackboard.recordTaskResult(res);
        input.onTaskStatus?.(task, res.status, res);

        if (res.status === 'cancelled') {
          cancelled = true;
        } else if (res.status === 'awaiting_user') {
          pausedForUser = true;
        } else if (res.status === 'awaiting_device') {
          pausedForDevice = true;
        } else if (res.status === 'failed') {
          // Deterministic safe prep playbook: SPLIT_BAG_BALANCE -> stage_received_assets -> retry once!
          if (res.errorCode === 'SPLIT_BAG_BALANCE' && !splitBagRetriedIds.has(task.id)) {
            splitBagRetriedIds.add(task.id);
            autoRecoverSplitBag = task;
          } else if (!replanTrigger) {
            replanTrigger = { task, res };
          }
        }
      }

      if (cancelled || input.signal.aborted) {
        return {
          status: 'cancelled',
          usedFastLane,
          plannerMs: totalPlannerMs,
          iterations,
          results: orderedResults,
          pendingChainTasks: [],
        };
      }

      if (pausedForUser) {
        return {
          status: 'awaiting_user',
          usedFastLane,
          plannerMs: totalPlannerMs,
          iterations,
          results: orderedResults,
          pendingChainTasks: waiting,
        };
      }

      if (pausedForDevice) {
        // Sequential saga: return waiting dependent tasks so settlement-bus resumes them on confirmation!
        return {
          status: 'awaiting_device',
          usedFastLane,
          plannerMs: totalPlannerMs,
          iterations,
          results: orderedResults,
          pendingChainTasks: waiting,
        };
      }

      if (autoRecoverSplitBag && totalExecuted + 2 <= MAX_TASKS_PER_RUN) {
        recoveredTaskIds.add(autoRecoverSplitBag.id);
        input.onOrchestrationEvent?.({
          phase: 'auto_recovery',
          priority: 'immediate',
          specialist: autoRecoverSplitBag.specialist,
          capability: autoRecoverSplitBag.capability,
        });
        const stageTaskId = `auto_stage_${autoRecoverSplitBag.id}`;
        const retryTaskId = `retry_${autoRecoverSplitBag.id}`;
        const stageTask: PlannedTaskSpec = {
          id: stageTaskId,
          specialist: 'wallet',
          capability: 'stage_received_assets',
          goal: 'Stage pending received assets into the vault so balances are consolidated.',
          inputs: {},
          dependsOn: [],
          kind: 'prepare',
        };
        const retryTask: PlannedTaskSpec = {
          ...autoRecoverSplitBag,
          id: retryTaskId,
          dependsOn: [stageTaskId],
        };
        // Remap waiting tasks that depended on the original failed task ID
        const remappedWaiting = waiting.map((w) => ({
          ...w,
          dependsOn: (w.dependsOn || []).map((d) => (d === autoRecoverSplitBag!.id ? retryTaskId : d)),
        }));
        pendingTasks = [stageTask, retryTask, ...remappedWaiting];
        iterations += 1;
        continue;
      }

      if (replanTrigger && iterations < MAX_REPLAN_ITERATIONS && totalExecuted < MAX_TASKS_PER_RUN) {
        iterations += 1;
        const completedSummary = orderedResults
          .filter((r) => r.status === 'done')
          .map((r) => ({
            id: r.taskId,
            specialist: r.specialist,
            capability: r.capability,
            summary: r.reply.slice(0, 200),
          }));

        const replan = await this.planner.plan({
          request: input.request,
          recentHistory: input.history,
          flowContext: input.flowBlueprint ?? input.blackboard.getTransactionFlow(),
          replanContext: {
            failedTask: replanTrigger.task,
            error: replanTrigger.res.errorMessage || replanTrigger.res.reply,
            completedTasks: completedSummary,
          },
          signal: input.signal,
          maxValidationRetries: 0,
        });
        totalPlannerMs += replan.elapsedMs;

        if (!replan.fallbackToLegacy && replan.plan?.status === 'planned' && replan.plan.tasks.length > 0) {
          recoveredTaskIds.add(replanTrigger.task.id);
          // Ensure replanned task IDs don't collide with already completed IDs
          const nextWave = replan.plan.tasks.map((t, idx) => ({
            ...t,
            id: completed.has(t.id) ? `${t.id}_r${iterations}_${idx}` : t.id,
            dependsOn: (t.dependsOn || []).filter((d) => !completed.has(d)),
          }));
          pendingTasks = nextWave;
          continue;
        }
        // Replan declined or timed out -> stop with failure
        return {
          status: 'failed',
          usedFastLane,
          plannerMs: totalPlannerMs,
          iterations,
          results: orderedResults,
          pendingChainTasks: [],
        };
      }

      if (replanTrigger) {
        return {
          status: 'failed',
          usedFastLane,
          plannerMs: totalPlannerMs,
          iterations,
          results: orderedResults,
          pendingChainTasks: [],
        };
      }

      pendingTasks = waiting;
    }

    const effectiveResults = orderedResults.filter(
      (r) => !(r.status === 'failed' && recoveredTaskIds.has(r.taskId))
    );
    const anyFailed = effectiveResults.some((r) => r.status === 'failed');
    return {
      status: anyFailed ? 'failed' : 'done',
      usedFastLane,
      plannerMs: totalPlannerMs,
      iterations,
      results: effectiveResults,
      pendingChainTasks: [],
    };
  }

  private async executeSingleTask(
    task: PlannedTaskSpec,
    input: SchedulerRunInput
  ): Promise<TaskResult> {
    if (input.signal.aborted) {
      return {
        taskId: task.id,
        specialist: task.specialist,
        capability: task.capability,
        status: 'cancelled',
        reply: 'Task cancelled.',
      };
    }

    // Deterministic Risk Guard gate BEFORE every commit task
    let riskGuardApproved = false;
    if (task.kind === 'commit') {
      const guard = evaluateRiskGuard(task, {
        userUtterance: input.request,
        blackboard: input.blackboard,
        policyMaxAmount: input.policyMaxAmount,
        trustedRecipients: input.trustedRecipients,
      });

      if (guard.action === 'reject') {
        return {
          taskId: task.id,
          specialist: task.specialist,
          capability: task.capability,
          status: 'failed',
          reply: guard.reason || 'Blocked by Risk Guard.',
          errorCode: guard.code,
          errorMessage: guard.reason,
        };
      }

      if (guard.action === 'awaiting_user') {
        return {
          taskId: task.id,
          specialist: task.specialist,
          capability: task.capability,
          status: 'awaiting_user',
          reply: guard.reason || 'Confirmation required before executing this action.',
          errorCode: guard.code,
        };
      }

      riskGuardApproved = true;
    }

    const specialist = this.specialists.get(task.specialist);
    if (!specialist) {
      return {
        taskId: task.id,
        specialist: task.specialist,
        capability: task.capability,
        status: 'failed',
        reply: `No specialist registered for "${task.specialist}".`,
        errorCode: 'OUT_OF_SCOPE',
        errorMessage: `No specialist registered for "${task.specialist}".`,
      };
    }

    const slice = input.blackboard.projectSlice(task);
    input.onTaskStatus?.(task, 'running');

    try {
      return await specialist.run({
        user: input.user,
        sessionId: input.sessionId,
        task,
        slice,
        history: input.history,
        pendingConfirmation: input.pendingConfirmation,
        activeHistoryContext: input.activeHistoryContext,
        selectedNftArtwork: input.selectedNftArtwork,
        artifactId: input.artifactId,
        riskGuardApproved,
        onProgress: input.onProgress,
        onMemoryAdvance: input.onMemoryAdvance,
        signal: input.signal,
        cancelWindow: input.cancelWindow,
      });
    } catch (err) {
      if (
        input.signal.aborted ||
        (err instanceof Error && (err.name === 'AbortError' || err.name === 'TurnCancelledError'))
      ) {
        return {
          taskId: task.id,
          specialist: task.specialist,
          capability: task.capability,
          status: 'cancelled',
          reply: 'Task cancelled.',
        };
      }
      const msg = err instanceof Error ? err.message : String(err);
      return {
        taskId: task.id,
        specialist: task.specialist,
        capability: task.capability,
        status: 'failed',
        reply: msg,
        errorMessage: msg,
      };
    }
  }
}
