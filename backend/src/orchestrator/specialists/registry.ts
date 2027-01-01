import {
  AgentService,
  type AgentTurnOptions,
  type AgentTurnResult,
} from '../../agent/agent.service.js';
import {
  groundCrossChainIntent,
  isPureLiveBalanceFastPathEligible,
  parsePureDeepBookReadFastPath,
  parsePureHistoryFastPath,
  parsePureSuiPriceFastPath,
} from '../../agent/context-engine.js';
import { createExecutionContext, runWithExecutionContext } from '../../auth/user-context.js';
import {
  createAgentProgressReporter,
  MarketResearchAgentService,
  type MarketResearchReport,
} from '../../market-research/market-research.service.js';
import { buildReceiptFromStep } from '../../agent/receipts.js';
import {
  buildPendingPolicyBudgetOffer,
  parseExceededPolicyBudgetDetails,
  runWithServerConfirmedTransfer,
} from '../../mcp/tools/transfer-coin.tool.js';
import {
  executeNairaOnrampCreate,
  parseDirectNairaOnrampRequest,
} from '../../mcp/tools/naira.tool.js';
import {
  executeVtuBuyAirtime,
  executeVtuBuyData,
  executeVtuListCatalog,
  executeVtuPayUtilityBill,
  executeVtuTransactionStatus,
  executeVtuVerifyCustomer,
  executeVtuWalletBalance,
} from '../../mcp/tools/vtu.tool.js';
import { parseDirectBillPaymentIntent } from '../../vtu/billpay-fastpath.js';
import { resolveLiveVaultExactBalanceForAsset } from '../../iwallet_zk.js';
import { REGISTERED_AGENT_IDS, type AgentId } from '../../mcp/tools/types.js';
import { WalletRoutePlanner } from '../../agents/wallet/route-planner.js';
import type { SwapRequest, VenueDescriptor } from '../../agents/venues/types.js';
import {
  createBlendedSpotRouteEvaluator,
  createLiveVenueAdapters,
} from './venue-adapters.js';
import type {
  BlackboardSlice,
  ResolvedEntity,
  SpecialistAgent,
  SpecialistRunContext,
  TaskResult,
} from '../types.js';

export type AgentServiceLike = Pick<AgentService, 'runAgentTurn'> &
  Partial<
    Pick<
      AgentService,
      | 'runTurn'
      | 'runSpecialistTurn'
      | 'ingestLiveVoiceTurn'
      | 'readLiveBalanceFast'
      | 'readSuiPriceFast'
      | 'readOnChainHistoryFast'
      | 'readDeepBookFast'
      | 'executeDirectSendFast'
      | 'executeNearIntentsFast'
    >
  >;

export type MarketResearchServiceLike = Pick<MarketResearchAgentService, 'predictMarketOutlook'>;

function formatBlackboardSliceForPrompt(slice: BlackboardSlice): string {
  const parts: string[] = [];
  if (slice.entities.length > 0) {
    parts.push(
      `Resolved entities: ${JSON.stringify(
        slice.entities.map((e) => ({
          kind: e.kind,
          label: e.label,
          value: e.value,
          verified: e.verified,
          isExternal: e.isExternal,
        }))
      )}`
    );
  }
  const deps = Object.entries(slice.dependencyOutputs);
  if (deps.length > 0) {
    parts.push(
      `Prior step outputs: ${JSON.stringify(
        deps.map(([id, out]) => ({
          id,
          specialist: out.specialist,
          capability: out.capability,
          status: out.status,
          summary: out.summary,
        }))
      )}`
    );
  }
  if (slice.transactionFlow && slice.transactionFlow.complexityScore >= 3) {
    parts.push(
      `Transaction flow: ${JSON.stringify({
        complexity: slice.transactionFlow.complexity,
        score: slice.transactionFlow.complexityScore,
        boundRails: slice.transactionFlow.boundRails,
        stages: slice.transactionFlow.stages.map((s) => ({
          step: s.step,
          specialist: s.specialist,
          capability: s.capability,
          rail: s.rail,
          purpose: s.purpose,
        })),
      })}`
    );
  }
  if (slice.serverAuthorizedExternal) {
    parts.push('External recipient confirmation: SERVER_AUTHORIZED (user explicitly confirmed).');
  }
  return parts.join('\n');
}

function extractEntitiesFromSteps(steps: AgentTurnResult['steps']): ResolvedEntity[] {
  const found: ResolvedEntity[] = [];
  for (const step of steps || []) {
    if (
      step.tool !== 'resolve_transfer_recipient' &&
      step.tool !== 'resolve_suins_name' &&
      step.tool !== 'find_platform_names'
    ) {
      continue;
    }
    try {
      const parsed = JSON.parse(step.result || '{}');
      let addr = String(parsed?.targetAddress || parsed?.address || '').trim();
      let domain = parsed?.domain || parsed?.name || parsed?.suinsName || null;
      let handle = parsed?.handle || null;
      if (
        !addr &&
        step.tool === 'find_platform_names' &&
        Array.isArray(parsed?.matches) &&
        parsed.matches.length > 0
      ) {
        const top = parsed.matches[0];
        if (parsed.exactMatch || top?.reason === 'exact') {
          addr = String(top?.address || '').trim();
          domain = top?.name || null;
          handle = top?.handle || (top?.label ? `@${top.label}` : null);
        }
      }
      if (addr && /^0x[0-9a-fA-F]{16,64}$/.test(addr)) {
        found.push({
          key: `recipient:${addr.toLowerCase()}`,
          kind: 'recipient',
          label: String(domain || handle || addr),
          value: addr.toLowerCase(),
          verified: true,
          source: 'tool_result',
          isExternal: Boolean(parsed?.isExternal),
          domain: domain ? String(domain).toLowerCase() : null,
        });
      }
    } catch {
      // Non-JSON tool output
    }
  }
  return found;
}

function detectPlaybookErrorCode(turnRes: AgentTurnResult): string | undefined {
  const haystack = [
    turnRes.reply || '',
    ...(turnRes.steps || []).map((s) => s.result || ''),
  ].join('\n');

  for (const code of [
    'SPLIT_BAG_BALANCE',
    'EXCEEDS_POLICY_BUDGET',
    'POLICY_EXPIRED',
    'NEEDS_CONFIRMATION',
    'INSUFFICIENT_IWALLET_BALANCE',
    'REQUIRES_PASSKEY_DIRECT_SEND',
    'REQUIRES_PASSKEY_POLICY_BUDGET',
    'REQUIRES_CLIENT_ZK_PROOF',
    'OUT_OF_SCOPE',
  ]) {
    if (haystack.includes(code)) return code;
  }
  return undefined;
}

function normalizePreferredVenueAgentId(raw: unknown): AgentId | undefined {
  const clean = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  if (!clean || clean === 'auto' || clean === 'best' || clean === 'blended') return undefined;
  if (clean === 'cetus' || clean === 'cetus_aggregator') return 'cetus';
  if (clean === 'aftermath' || clean === 'aftermath_router' || clean === 'af') return 'aftermath';
  if (clean === '7k' || clean === 'sevenk' || clean === '7k_aggregator' || clean === 'sevenk_aggregator') {
    return 'sevenk';
  }
  if (clean === 'bluefin' || clean === 'bluefin_spot' || clean === 'bluefin7k') return 'bluefin';
  if (clean === 'deepbook' || clean === 'deepbook_v3' || clean === 'clob') return 'deepbook';
  if (clean === 'launchpad' || clean === 'bonding_curve' || clean === 'curve') return 'launchpad';
  return clean as AgentId;
}

interface ParsedSwapIntent extends Omit<SwapRequest, 'amount'> {
  amount?: number;
  targetAmount?: number;
  swapAll?: boolean;
}

const HISTORY_SWAP_TOKEN_RE =
  /\b(?:SUI|USDC|DBUSDC|USDT|DEEP|WAL|CETUS|LOFI|BTC|WBTC|LBTC|SBTC|ETH|WETH|BLUE|NAVX|NS|BUCK|SCA|BLUB|HIPPO|SEND|TURBOS|FLOWX|AFSUI|HASUI|VSUI)\b|\$([A-Za-z][A-Za-z0-9]{1,10})\b/gi;

const NON_SWAP_ASSET_WORDS = new Set([
  'TOKEN', 'TOKENS', 'COIN', 'COINS', 'ASSET', 'ASSETS', 'IT', 'THAT', 'THIS', 'THE', 'MY', 'YOUR',
  'SOME', 'ALL', 'MORE', 'USD', 'NGN', 'NAIRA', 'MIST', 'UNITS', 'CAP', 'LIMIT', 'BUDGET', 'BALANCE',
  'AND', 'OR', 'TO', 'INTO', 'FOR', 'FROM', 'WITH', 'OUT', 'BACK', 'NOW', 'THEN', 'HERE', 'THERE',
  'MUCH', 'MANY', 'HOW', 'WHICH', 'WHAT', 'WOULD', 'YOU', 'LIKE', 'WANT', 'PLEASE', 'AGAIN', 'INSTEAD',
  'TOGETHER', 'EVERYTHING', 'ENTIRE', 'WHOLE', 'FULL', 'MAX', 'MAXIMUM', 'REMAINING', 'VAULT', 'WALLET',
  'ACCOUNT', 'ME', 'MYSELF', 'HOLDINGS',
]);

export function isValidSwapAssetSymbol(raw: string): boolean {
  const sym = String(raw || '').replace(/^\$/, '').trim().toUpperCase();
  return sym.length >= 2 && sym.length <= 12 && !NON_SWAP_ASSET_WORDS.has(sym) && /^[A-Z][A-Z0-9]{1,11}$/.test(sym);
}

/**
 * Resolves an omitted source or destination token for elliptical multi-turn swap follow-ups
 * (e.g. Turn 1: "swap LOFI" or "200 LOFI exceeds cap" -> Turn 2: "swap 200 of that token to USDC")
 * strictly when recent conversation history names an unambiguous focal token.
 */
export function inferMissingSwapAssetFromHistory(
  history: ReadonlyArray<{ role: 'user' | 'assistant'; content: string }> | undefined,
  opts: { excludeSymbol: string; wantSide: 'from' | 'to' }
): string | null {
  if (!Array.isArray(history) || history.length === 0) return null;
  const exclude = opts.excludeSymbol.trim().toUpperCase();
  const recent = history.slice(-10);

  for (let i = recent.length - 1; i >= 0; i -= 1) {
    const turn = recent[i];
    const content = String(turn?.content || '').trim();
    if (!content) continue;

    // 1. Explicit directional swap/convert mention in recent turn (e.g. "swap LOFI to USDC", "convert my LOFI to 5 USDC", "swap all LOFI into USDC")
    const dirMatch = content.match(
      /\b(?:swap|swapping|convert|converting|exchange)\s+(?:(?:all(?:\s+of)?\s+)?(?:my|some|the|\d+(?:\.\d+)?)\s+)?\$?([a-z0-9]{2,12})(?:\s+tokens?)?\s+(?:to|into|for)\s+(?:[0-9]+(?:\.[0-9]+)?\s+)?\$?([a-z0-9]{2,12})\b/i
    );
    if (dirMatch) {
      const fromCand = dirMatch[1]!.toUpperCase();
      const toCand = dirMatch[2]!.toUpperCase();
      if (opts.wantSide === 'from' && isValidSwapAssetSymbol(fromCand) && fromCand !== exclude) {
        return fromCand;
      }
      if (opts.wantSide === 'to' && isValidSwapAssetSymbol(toCand) && toCand !== exclude) {
        return toCand;
      }
    }

    // 2. Explicit single-token budget / swap / sell / price focus turn (e.g. "200 LOFI exceeds...",
    //    "How much LOFI would you like to swap?", "I want to swap LOFI", "update my LOFI budget")
    if (opts.wantSide === 'from') {
      const focalMatch = content.match(
        /\b(?:how\s+much|swap(?:ping)?|convert(?:ing)?|sell(?:ing)?|requested\s+[0-9,.]+|dedicated|update\s+(?:my|your|the))\s+(?:(?:my|your|the|some|all\s+(?:of\s+)?(?:my|the)|[0-9][0-9,.]*)\s+)?\$?(SUI|USDC|DBUSDC|USDT|DEEP|WAL|CETUS|LOFI|BTC|WBTC|LBTC|SBTC|ETH|WETH|BLUE|NAVX|NS|BUCK|SCA|BLUB|HIPPO|SEND|TURBOS|FLOWX|AFSUI|HASUI|VSUI|\$[A-Za-z][A-Za-z0-9]{1,10})\b/i
      );
      if (focalMatch) {
        const cand = focalMatch[1]!.replace(/^\$/, '').toUpperCase();
        if (isValidSwapAssetSymbol(cand) && cand !== exclude) {
          return cand;
        }
      }
    } else {
      const toMatch = content.match(
        /\b(?:to|into|for)\s+(?:[0-9]+(?:\.[0-9]+)?\s+)?\$?(SUI|USDC|DBUSDC|USDT|DEEP|WAL|CETUS|LOFI|BTC|WBTC|ETH|WETH|BLUE|NAVX|NS|BUCK|BLUB|HIPPO)\b/i
      );
      if (toMatch) {
        const cand = toMatch[1]!.toUpperCase();
        if (isValidSwapAssetSymbol(cand) && cand !== exclude) {
          return cand;
        }
      }
    }

    // 3. Unambiguous single known token in a turn (skip multi-token balance lists so we never guess!)
    const distinctInTurn = new Set<string>();
    for (const m of content.matchAll(HISTORY_SWAP_TOKEN_RE)) {
      const sym = String(m[1] || m[0] || '')
        .replace(/^\$/, '')
        .trim()
        .toUpperCase();
      if (isValidSwapAssetSymbol(sym) && sym !== exclude) {
        distinctInTurn.add(sym);
      }
    }
    if (distinctInTurn.size === 1) {
      return [...distinctInTurn][0]!;
    }
  }

  return null;
}

export function parseSwapInputs(ctx: Pick<SpecialistRunContext, 'task' | 'history'>): ParsedSwapIntent | null {
  const inputs = ctx.task.inputs || {};
  let fromAsset = String(inputs.fromAsset || inputs.from || '').trim().toUpperCase();
  let toAsset = String(inputs.toAsset || inputs.to || '').trim().toUpperCase();
  if (fromAsset && !isValidSwapAssetSymbol(fromAsset)) fromAsset = '';
  if (toAsset && !isValidSwapAssetSymbol(toAsset)) toAsset = '';
  const rawAmountStr = String(inputs.amount ?? '').trim();
  const rawAmount = Number(inputs.amount);
  const rawTarget = Number(inputs.targetAmount ?? inputs.buyAmount ?? inputs.desiredOutput);
  let amount = Number.isFinite(rawAmount) && rawAmount > 0 ? rawAmount : undefined;
  let targetAmount = Number.isFinite(rawTarget) && rawTarget > 0 ? rawTarget : undefined;
  let swapAll =
    inputs.swapAll === true ||
    inputs.all === true ||
    /^(?:all|max|entire|everything|100%)$/i.test(rawAmountStr);

  if (!fromAsset || !toAsset || (amount === undefined && targetAmount === undefined && !swapAll)) {
    const goal = String(ctx.task.goal || '').trim();
    // 0. Swap-all patterns ("swap all my LOFI to USDC", "please swap all the LOFI together", "convert 100% of my LOFI into USDC", "swap all of it to USDC")
    const swapAllPairM = goal.match(
      /\b(?:swap|swapping|convert|converting|exchange|sell|selling)\s+(?:(?:(?:100%|all)(?:\s+of)?|entire|full|whole|max(?:imum)?)\s+(?:my\s+|the\s+|remaining\s+)?|(?:my\s+|the\s+)(?:entire|full|whole|remaining)\s+)\$?([a-z0-9]{2,12})(?:\s+(?:tokens?|balance|holdings?))?(?:\s+together)?\s+(?:to|into|for)\s+\$?([a-z0-9]{2,12})\b/i
    );
    if (swapAllPairM && isValidSwapAssetSymbol(swapAllPairM[1]!) && isValidSwapAssetSymbol(swapAllPairM[2]!)) {
      swapAll = true;
      amount = undefined;
      fromAsset = fromAsset || swapAllPairM[1]!.toUpperCase();
      toAsset = toAsset || swapAllPairM[2]!.toUpperCase();
    } else {
      const swapAllFromOnlyM = goal.match(
        /\b(?:swap|swapping|convert|converting|exchange|sell|selling)\s+(?:(?:(?:100%|all)(?:\s+of)?|entire|full|whole|max(?:imum)?)\s+(?:my\s+|the\s+|remaining\s+)?|(?:my\s+|the\s+)(?:entire|full|whole|remaining)\s+)\$?([a-z0-9]{2,12})(?:\s+(?:tokens?|balance|holdings?))?(?:\s+together)?(?:\s+(?:(?:in)?to\s+my\s+(?:iwallet\s+|sui\s+)?(?:vault|wallet|account)|for\s+me))?\s*[.!]?$/i
      );
      if (swapAllFromOnlyM && isValidSwapAssetSymbol(swapAllFromOnlyM[1]!)) {
        swapAll = true;
        amount = undefined;
        fromAsset = fromAsset || swapAllFromOnlyM[1]!.toUpperCase();
      } else {
        const swapAllToOnlyM = goal.match(
          /\b(?:swap|swapping|convert|converting|exchange|sell|selling)\s+(?:(?:100%|all)(?:\s+of)?(?:\s+(?:it|that|them|my\s+(?:tokens?|balance)|that\s+token))?|everything|max(?:imum)?)\s+(?:to|into|for)\s+\$?([a-z0-9]{2,12})\b/i
        );
        if (swapAllToOnlyM && isValidSwapAssetSymbol(swapAllToOnlyM[1]!)) {
          swapAll = true;
          amount = undefined;
          toAsset = toAsset || swapAllToOnlyM[1]!.toUpperCase();
        }
      }
    }

    if (!swapAll) {
      const swapM = goal.match(
        /\b(?:swap|convert|exchange)\s+([0-9]+(?:\.[0-9]+)?)\s+\$?([a-z0-9]{2,12})\s+(?:to|into|for)\s+\$?([a-z0-9]{2,12})\b/i
      );
      if (swapM && isValidSwapAssetSymbol(swapM[2]!) && isValidSwapAssetSymbol(swapM[3]!)) {
        amount = amount ?? Number(swapM[1]);
        fromAsset = fromAsset || swapM[2]!.toUpperCase();
        toAsset = toAsset || swapM[3]!.toUpperCase();
      } else {
        // Elliptical multi-turn swap: "swap 200 of that token to USDC" / "convert 200 to USDC" / "200 to USDC"
        const ellipticalToM = goal.match(
          /(?:\b(?:swap|swapping|convert|converting|exchange)\s+)?([0-9]+(?:\.[0-9]+)?)\s*(?:(?:of\s+)?(?:that|this|the|my)\s+(?:token|coin|asset)\s+|of\s+it\s+)?(?:to|into|for)\s+\$?([a-z0-9]{2,12})\b/i
        );
        if (ellipticalToM && isValidSwapAssetSymbol(ellipticalToM[2]!)) {
          amount = amount ?? Number(ellipticalToM[1]);
          toAsset = toAsset || ellipticalToM[2]!.toUpperCase();
        } else {
          const buyM = goal.match(
            /\b(?:buy|purchase)\s+([0-9]+(?:\.[0-9]+)?)\s+\$?([a-z0-9]{2,12})(?:\s+(?:with|using)\s+\$?([a-z0-9]{2,12}))?\b/i
          );
          if (buyM && isValidSwapAssetSymbol(buyM[2]!)) {
            const buySym = buyM[2]!.toUpperCase();
            targetAmount = targetAmount ?? Number(buyM[1]);
            toAsset = toAsset || buySym;
            fromAsset = fromAsset || (buyM[3]?.toUpperCase() || (buySym === 'SUI' ? 'USDC' : 'SUI'));
          } else {
            const sellM = goal.match(
              /\bsell\s+([0-9]+(?:\.[0-9]+)?)\s+\$?([a-z0-9]{2,12})(?:\s+(?:for|to|into)\s+\$?([a-z0-9]{2,12}))?\b/i
            );
            if (sellM && isValidSwapAssetSymbol(sellM[2]!)) {
              const sellSym = sellM[2]!.toUpperCase();
              amount = amount ?? Number(sellM[1]);
              fromAsset = fromAsset || sellSym;
              toAsset = toAsset || (sellM[3]?.toUpperCase() || (sellSym === 'SUI' ? 'USDC' : 'SUI'));
            } else {
              // Partial swap specifying only amount + source token ("swap 200 LOFI")
              const partialFromM = goal.match(
                /\b(?:swap|swapping|convert|converting|exchange)\s+([0-9]+(?:\.[0-9]+)?)\s+\$?([a-z0-9]{2,12})\b/i
              );
              if (partialFromM && isValidSwapAssetSymbol(partialFromM[2]!)) {
                amount = amount ?? Number(partialFromM[1]);
                fromAsset = fromAsset || partialFromM[2]!.toUpperCase();
              }
            }
          }
        }
      }
    }
  }

  // Resolve omitted side from recent conversation history when unambiguous
  if (!fromAsset && toAsset && (amount !== undefined || targetAmount !== undefined || swapAll)) {
    const inferred = inferMissingSwapAssetFromHistory(ctx.history, {
      excludeSymbol: toAsset,
      wantSide: 'from',
    });
    if (inferred) fromAsset = inferred;
  } else if (fromAsset && !toAsset && (amount !== undefined || targetAmount !== undefined || swapAll)) {
    const inferred = inferMissingSwapAssetFromHistory(ctx.history, {
      excludeSymbol: fromAsset,
      wantSide: 'to',
    });
    if (inferred) toAsset = inferred;
  }

  if (
    !fromAsset ||
    !toAsset ||
    fromAsset === toAsset ||
    (amount === undefined && targetAmount === undefined && !swapAll)
  ) {
    return null;
  }
  return {
    fromAsset,
    toAsset,
    ...(amount !== undefined ? { amount } : {}),
    ...(targetAmount !== undefined ? { targetAmount } : {}),
    ...(swapAll ? { swapAll: true } : {}),
    slippageBps:
      typeof inputs.slippageBps === 'number' && Number.isFinite(inputs.slippageBps)
        ? inputs.slippageBps
        : undefined,
    preferredVenue: normalizePreferredVenueAgentId(
      inputs.preferredVenue ?? inputs.preferredProtocol ?? inputs.venue
    ),
    minReceived:
      typeof inputs.minReceived === 'number' && Number.isFinite(inputs.minReceived)
        ? inputs.minReceived
        : undefined,
    poolKey: typeof inputs.poolKey === 'string' ? inputs.poolKey.trim() : undefined,
    bridgeAssets: Array.isArray(inputs.bridgeAssets)
      ? inputs.bridgeAssets.map(String)
      : undefined,
  };
}

function mapTurnResultToTaskResult(
  ctx: SpecialistRunContext,
  turnRes: AgentTurnResult,
  nextMemory?: SpecialistRunContext['slice']['sharedMemory']
): TaskResult {
  const errorCode = detectPlaybookErrorCode(turnRes);
  const hasPendingZkOnly =
    ((Array.isArray(turnRes.pendingZkIntents) && turnRes.pendingZkIntents.length > 0) ||
      Boolean(turnRes.pendingStellarZkIntent) ||
      Boolean(turnRes.pendingNearIntentsSwap)) &&
    (!Array.isArray(turnRes.receipts) || turnRes.receipts.length === 0);
  const hasPendingPasskeyOnly =
    (turnRes.pendingOwnerSend?.mode === 'prepared' ||
      Boolean(turnRes.pendingTrustedRecipient) ||
      turnRes.pendingPolicyBudget?.mode === 'prepared') &&
    (!Array.isArray(turnRes.receipts) || turnRes.receipts.length === 0);

  let status: TaskResult['status'] = 'done';
  if (hasPendingZkOnly || hasPendingPasskeyOnly) {
    status = 'awaiting_device';
  } else if (
    turnRes.pendingConfirmation ||
    errorCode === 'NEEDS_CONFIRMATION' ||
    errorCode === 'EXCEEDS_POLICY_BUDGET' ||
    errorCode === 'REQUIRES_PASSKEY_DIRECT_SEND'
  ) {
    status = 'awaiting_user';
  } else if (errorCode === 'SPLIT_BAG_BALANCE' || errorCode === 'INSUFFICIENT_IWALLET_BALANCE') {
    status = 'failed';
  }

  return {
    taskId: ctx.task.id,
    specialist: ctx.task.specialist,
    capability: ctx.task.capability,
    status,
    reply: turnRes.reply,
    steps: turnRes.steps || [],
    receipts: turnRes.receipts || [],
    charts: turnRes.charts || [],
    nftArtStudio: turnRes.nftArtStudio ?? null,
    ...(turnRes.a2uiSurfaces?.length ? { a2uiSurfaces: turnRes.a2uiSurfaces } : {}),
    pendingConfirmation: turnRes.pendingConfirmation ?? null,
    pendingZkIntents: turnRes.pendingZkIntents || [],
    pendingOwnerSend: turnRes.pendingOwnerSend ?? null,
    pendingTrustedRecipient: turnRes.pendingTrustedRecipient ?? null,
    pendingPolicyBudget: turnRes.pendingPolicyBudget ?? null,
    pendingStellarZkIntent: turnRes.pendingStellarZkIntent ?? null,
    pendingNearIntentsSwap: turnRes.pendingNearIntentsSwap ?? null,
    pendingDeposit: turnRes.pendingDeposit ?? null,
    policyId: turnRes.policyId || '',
    updatedVoicePersona: turnRes.updatedVoicePersona ?? null,
    historyPanel: turnRes.historyPanel ?? null,
    selectedHistoryRow: turnRes.selectedHistoryRow,
    discoveredEntities: extractEntitiesFromSteps(turnRes.steps || []),
    errorCode,
    errorMessage: status === 'failed' ? turnRes.reply : undefined,
    nextSharedMemory: nextMemory,
  };
}

/**
 * Registry of all 8 specialist agents wrapping existing platform services with strict
 * 3-layer specialization enforcement (card assignment, scoped tools, call-time allowlist).
 */
export class SpecialistRegistry {
  private readonly agents = new Map<AgentId, SpecialistAgent>();
  private readonly routePlanner: WalletRoutePlanner;

  constructor(
    private readonly agentService: AgentServiceLike,
    private readonly marketResearch?: MarketResearchServiceLike,
    opts?: {
      venues?: readonly VenueDescriptor[];
      routePlanner?: WalletRoutePlanner;
    }
  ) {
    this.routePlanner =
      opts?.routePlanner ??
      new WalletRoutePlanner(opts?.venues ?? createLiveVenueAdapters(), {
        quoteTimeoutMs: 4500,
        evaluateBlendedRoute: createBlendedSpotRouteEvaluator(),
      });

    for (const agentId of REGISTERED_AGENT_IDS) {
      this.agents.set(agentId, this.buildSpecialist(agentId));
    }
  }

  get(agentId: AgentId): SpecialistAgent | undefined {
    return this.agents.get(agentId);
  }

  getRoutePlanner(): WalletRoutePlanner {
    return this.routePlanner;
  }

  private buildSpecialist(agentId: AgentId): SpecialistAgent {
    const runViaAgentService = async (ctx: SpecialistRunContext): Promise<TaskResult> => {
      if (ctx.signal.aborted) {
        return {
          taskId: ctx.task.id,
          specialist: agentId,
          capability: ctx.task.capability,
          status: 'cancelled',
          reply: 'Task cancelled.',
        };
      }

      const execCtx = createExecutionContext({
        user: ctx.user,
        sessionId: ctx.sessionId,
      });

      let advancedMemory = ctx.slice.sharedMemory;
      const slicePrompt = formatBlackboardSliceForPrompt(ctx.slice);
      const turnOpts: AgentTurnOptions = {
        history: ctx.history,
        pendingConfirmation: ctx.pendingConfirmation ?? undefined,
        activeHistoryContext: ctx.activeHistoryContext ?? undefined,
        selectedNftArtwork: ctx.selectedNftArtwork ?? undefined,
        sharedMemory: ctx.slice.sharedMemory,
        onMemoryAdvance: (next) => {
          advancedMemory = next;
          ctx.onMemoryAdvance?.(next);
        },
        onProgress: ctx.onProgress,
        persistence: 'client-owned',
        turnId: ctx.artifactId,
        signal: ctx.signal,
        cancelWindow: ctx.cancelWindow,
        specialist: {
          agentId,
          taskKind: ctx.task.kind,
          riskGuardApproved: ctx.riskGuardApproved,
          blackboardSliceContext: slicePrompt || undefined,
        },
      };

      const invokeTurn = () => {
        if (typeof this.agentService.runSpecialistTurn === 'function') {
          return this.agentService.runSpecialistTurn(execCtx, agentId, ctx.task.goal, {
            ...turnOpts,
            taskKind: ctx.task.kind,
            riskGuardApproved: ctx.riskGuardApproved,
            blackboardSliceContext: slicePrompt || undefined,
          });
        }
        if (typeof this.agentService.runTurn === 'function') {
          return this.agentService.runTurn(execCtx, ctx.task.goal, turnOpts);
        }
        return runWithExecutionContext(execCtx, () =>
          this.agentService.runAgentTurn(ctx.task.goal, false, turnOpts)
        );
      };

      const turnRes: AgentTurnResult = ctx.slice.serverAuthorizedExternal
        ? await runWithServerConfirmedTransfer(invokeTurn)
        : await invokeTurn();

      return mapTurnResultToTaskResult(ctx, turnRes, advancedMemory);
    };

    if (agentId === 'market') {
      return {
        id: 'market',
        run: async (ctx: SpecialistRunContext): Promise<TaskResult> => {
          if (ctx.signal.aborted) {
            return {
              taskId: ctx.task.id,
              specialist: 'market',
              capability: ctx.task.capability,
              status: 'cancelled',
              reply: 'Task cancelled.',
            };
          }

          // In-process zero-hop delegation to MarketResearchAgentService for forecasts/outlooks
          if (ctx.task.capability === 'predict_market_outlook' && this.marketResearch) {
            const execCtx = createExecutionContext({
              user: ctx.user,
              sessionId: ctx.sessionId,
            });
            let advancedMemory = ctx.slice.sharedMemory;
            const report: MarketResearchReport = await runWithExecutionContext(execCtx, () =>
              this.marketResearch!.predictMarketOutlook({
                asset: ctx.task.inputs?.asset ? String(ctx.task.inputs.asset).trim() : 'AUTO',
                horizon: ctx.task.inputs?.horizon ? String(ctx.task.inputs.horizon).trim() : undefined,
                question: ctx.task.goal,
                user: ctx.user,
                history: ctx.history,
                includeChart: true,
                includePortfolioContext: Boolean(ctx.task.inputs?.includePortfolioContext),
                sharedMemory: ctx.slice.sharedMemory,
                onMemoryAdvance: (next) => {
                  advancedMemory = next;
                  ctx.onMemoryAdvance?.(next);
                },
                onProgress: ctx.onProgress,
              })
            );

            return {
              taskId: ctx.task.id,
              specialist: 'market',
              capability: ctx.task.capability,
              status: 'done',
              reply: report.executiveSummary,
              spokenBrief: report.executiveSummary,
              steps: [
                {
                  tool: 'predict_market_outlook',
                  args: {
                    asset: report.asset,
                    horizon: report.horizon,
                    question: ctx.task.goal,
                  },
                  result: JSON.stringify({
                    agentId: report.agentId,
                    asset: report.asset,
                    horizon: report.horizon,
                    directionalBias: report.directionalBias,
                    confidenceScore: report.confidenceScore,
                  }),
                },
              ],
              charts: report.forecastChart ? [report.forecastChart] : [],
              researchReport: report,
              nextSharedMemory: advancedMemory,
              data: {
                asset: report.asset,
                horizon: report.horizon,
                directionalBias: report.directionalBias,
              },
            };
          }

          // Zero-LLM direct SUI spot price / fiat conversion / wallet valuation fast path
          if (
            ctx.task.capability === 'get_sui_price' &&
            typeof this.agentService.readSuiPriceFast === 'function'
          ) {
            const purePrice = parsePureSuiPriceFastPath(ctx.task.goal);
            if (purePrice) {
              const execCtx = createExecutionContext({
                user: ctx.user,
                sessionId: ctx.sessionId,
              });
              let advancedMemory = ctx.slice.sharedMemory;
              const turnRes = await runWithExecutionContext(execCtx, () =>
                this.agentService.readSuiPriceFast!(execCtx, ctx.task.goal, {
                  sharedMemory: ctx.slice.sharedMemory,
                  onMemoryAdvance: (next) => {
                    advancedMemory = next;
                    ctx.onMemoryAdvance?.(next);
                  },
                  onProgress: ctx.onProgress,
                  persistence: 'client-owned',
                  turnId: ctx.artifactId,
                  signal: ctx.signal,
                  params: purePrice,
                })
              );
              return mapTurnResultToTaskResult(ctx, turnRes, advancedMemory);
            }
          }

          return runViaAgentService(ctx);
        },
      };
    }

    if (agentId === 'deepbook') {
      return {
        id: 'deepbook',
        run: async (ctx: SpecialistRunContext): Promise<TaskResult> => {
          if (ctx.signal.aborted) {
            return {
              taskId: ctx.task.id,
              specialist: 'deepbook',
              capability: ctx.task.capability,
              status: 'cancelled',
              reply: 'Task cancelled.',
            };
          }

          // Zero-LLM direct DeepBook read fast path for pools, quotes, orderbook, and open orders
          if (
            (ctx.task.capability === 'deepbook_pools' ||
              ctx.task.capability === 'deepbook_quote' ||
              ctx.task.capability === 'deepbook_orderbook' ||
              ctx.task.capability === 'deepbook_orders') &&
            typeof this.agentService.readDeepBookFast === 'function'
          ) {
            const pureDb = parsePureDeepBookReadFastPath(ctx.task.goal);
            if (pureDb) {
              const execCtx = createExecutionContext({
                user: ctx.user,
                sessionId: ctx.sessionId,
              });
              let advancedMemory = ctx.slice.sharedMemory;
              const turnRes = await runWithExecutionContext(execCtx, () =>
                this.agentService.readDeepBookFast!(execCtx, ctx.task.goal, {
                  sharedMemory: ctx.slice.sharedMemory,
                  onMemoryAdvance: (next) => {
                    advancedMemory = next;
                    ctx.onMemoryAdvance?.(next);
                  },
                  onProgress: ctx.onProgress,
                  persistence: 'client-owned',
                  turnId: ctx.artifactId,
                  signal: ctx.signal,
                  parsed: pureDb,
                })
              );
              return mapTurnResultToTaskResult(ctx, turnRes, advancedMemory);
            }
          }

          return runViaAgentService(ctx);
        },
      };
    }

    if (agentId === 'wallet') {
      return {
        id: 'wallet',
        run: async (ctx: SpecialistRunContext): Promise<TaskResult> => {
          if (ctx.signal.aborted) {
            return {
              taskId: ctx.task.id,
              specialist: 'wallet',
              capability: ctx.task.capability,
              status: 'cancelled',
              reply: 'Task cancelled.',
            };
          }

          // Zero-LLM direct on-chain live balance fast path (skips OpenAI + memory recall + unused DB reads)
          if (
            ctx.task.capability === 'check_balance' &&
            isPureLiveBalanceFastPathEligible(ctx.task.goal) &&
            typeof this.agentService.readLiveBalanceFast === 'function'
          ) {
            const execCtx = createExecutionContext({
              user: ctx.user,
              sessionId: ctx.sessionId,
            });
            let advancedMemory = ctx.slice.sharedMemory;
            const turnRes = await runWithExecutionContext(execCtx, () =>
              this.agentService.readLiveBalanceFast!(execCtx, ctx.task.goal, {
                sharedMemory: ctx.slice.sharedMemory,
                onMemoryAdvance: (next) => {
                  advancedMemory = next;
                  ctx.onMemoryAdvance?.(next);
                },
                onProgress: ctx.onProgress,
                persistence: 'client-owned',
                turnId: ctx.artifactId,
                signal: ctx.signal,
              })
            );
            return mapTurnResultToTaskResult(ctx, turnRes, advancedMemory);
          }

          // Zero-LLM direct on-chain history fast path
          if (
            ctx.task.capability === 'view_history' &&
            typeof this.agentService.readOnChainHistoryFast === 'function'
          ) {
            const pureHist = parsePureHistoryFastPath(ctx.task.goal);
            if (pureHist) {
              const execCtx = createExecutionContext({
                user: ctx.user,
                sessionId: ctx.sessionId,
              });
              let advancedMemory = ctx.slice.sharedMemory;
              const turnRes = await runWithExecutionContext(execCtx, () =>
                this.agentService.readOnChainHistoryFast!(execCtx, ctx.task.goal, {
                  sharedMemory: ctx.slice.sharedMemory,
                  onMemoryAdvance: (next) => {
                    advancedMemory = next;
                    ctx.onMemoryAdvance?.(next);
                  },
                  onProgress: ctx.onProgress,
                  persistence: 'client-owned',
                  turnId: ctx.artifactId,
                  signal: ctx.signal,
                  targetUser: pureHist.targetUser,
                })
              );
              return mapTurnResultToTaskResult(ctx, turnRes, advancedMemory);
            }
          }

          // Zero-LLM direct NEAR Intents fast path for exact grounded cross-chain sends/swaps/quotes
          if (
            (ctx.task.capability === 'near_intents_prepare_swap' ||
              ctx.task.capability === 'near_intents_quote_swap') &&
            !ctx.pendingConfirmation &&
            typeof this.agentService.executeNearIntentsFast === 'function'
          ) {
            const inputs = ctx.task.inputs || {};
            const groundedFromInputs =
              inputs._groundedCrossChain &&
              typeof inputs._groundedCrossChain === 'object'
                ? (inputs._groundedCrossChain as ReturnType<typeof groundCrossChainIntent>)
                : null;
            const grounded = groundedFromInputs || groundCrossChainIntent(ctx.task.goal);
            if (
              grounded &&
              grounded.confidence === 'exact' &&
              grounded.originAsset &&
              grounded.destinationAsset &&
              typeof grounded.amount === 'number' &&
              grounded.amount > 0
            ) {
              const execCtx = createExecutionContext({
                user: ctx.user,
                sessionId: ctx.sessionId,
              });
              let advancedMemory = ctx.slice.sharedMemory;
              const turnRes = await runWithExecutionContext(execCtx, () =>
                this.agentService.executeNearIntentsFast!(
                  execCtx,
                  ctx.task.goal,
                  {
                    ...grounded,
                    action:
                      ctx.task.capability === 'near_intents_quote_swap'
                        ? 'quote_swap'
                        : 'prepare_swap',
                  },
                  {
                    sharedMemory: ctx.slice.sharedMemory,
                    onMemoryAdvance: (next) => {
                      advancedMemory = next;
                      ctx.onMemoryAdvance?.(next);
                    },
                    onProgress: ctx.onProgress,
                    persistence: 'client-owned',
                    turnId: ctx.artifactId,
                    signal: ctx.signal,
                    cancelWindow: ctx.cancelWindow,
                  }
                )
              );
              return mapTurnResultToTaskResult(ctx, turnRes, advancedMemory);
            }
          }

          // Zero-LLM direct explicit send fast path (preserves Risk Guard, 3s cancel window, & isolated MCP subprocess)
          if (
            ctx.task.capability === 'send_asset' &&
            !ctx.pendingConfirmation &&
            typeof this.agentService.executeDirectSendFast === 'function'
          ) {
            const inputs = ctx.task.inputs || {};
            const recipientRaw = String(inputs.recipientAddress || inputs.recipient || '').trim();
            const assetRaw = String(inputs.asset || '').trim();
            const amountNum = Number(inputs.amount);
            const isExplicitRecipient =
              /^@[a-z0-9_-]{2,}$/i.test(recipientRaw) ||
              /^[a-z0-9-]{2,}\.(?:iwallet\.)?sui$/i.test(recipientRaw) ||
              /^0x[a-f0-9]{16,64}$/i.test(recipientRaw);
            if (isExplicitRecipient && assetRaw && Number.isFinite(amountNum) && amountNum > 0) {
              const execCtx = createExecutionContext({
                user: ctx.user,
                sessionId: ctx.sessionId,
              });
              let advancedMemory = ctx.slice.sharedMemory;
              const invokeDirectSend = () =>
                runWithExecutionContext(execCtx, () =>
                  this.agentService.executeDirectSendFast!(
                    execCtx,
                    ctx.task.goal,
                    {
                      recipientAddress: recipientRaw,
                      asset: assetRaw,
                      amount: amountNum,
                      confirmed: Boolean(ctx.slice.serverAuthorizedExternal),
                    },
                    {
                      sharedMemory: ctx.slice.sharedMemory,
                      onMemoryAdvance: (next) => {
                        advancedMemory = next;
                        ctx.onMemoryAdvance?.(next);
                      },
                      onProgress: ctx.onProgress,
                      persistence: 'client-owned',
                      turnId: ctx.artifactId,
                      signal: ctx.signal,
                      cancelWindow: ctx.cancelWindow,
                    }
                  )
                );
              const turnRes = ctx.slice.serverAuthorizedExternal
                ? await runWithServerConfirmedTransfer(invokeDirectSend)
                : await invokeDirectSend();
              return mapTurnResultToTaskResult(ctx, turnRes, advancedMemory);
            }
          }

          // Compound `wallet.swap` capability -> Wallet Agent's autonomous Route Planner (no extra LLM call)
          if (ctx.task.capability === 'swap') {
            const parsedSwap = parseSwapInputs(ctx);
            if (parsedSwap) {
              const execCtx = createExecutionContext({
                user: ctx.user,
                sessionId: ctx.sessionId,
              });
              const emit = createAgentProgressReporter(
                ctx.onProgress,
                'wallet-execution-agent',
                'iWallet',
                ctx.slice.sharedMemory?.versionTag
              );
              let resolvedAmount = parsedSwap.amount;
              let resolvedAmountBaseUnits: string | undefined;
              if (parsedSwap.swapAll) {
                emit(
                  'balance_check',
                  'running',
                  `Checking your live ${parsedSwap.fromAsset} balance`
                );
                const liveBal = await runWithExecutionContext(execCtx, () =>
                  resolveLiveVaultExactBalanceForAsset(parsedSwap.fromAsset)
                );
                if (liveBal.availableRaw <= 0n) {
                  const emptyMsg = `Your iWallet currently holds 0 ${liveBal.symbol}, so there is no ${liveBal.symbol} balance to swap.`;
                  return {
                    taskId: ctx.task.id,
                    specialist: 'wallet',
                    capability: 'swap',
                    status: 'failed',
                    reply: emptyMsg,
                    errorCode: 'INSUFFICIENT_IWALLET_BALANCE',
                    errorMessage: emptyMsg,
                  };
                }
                resolvedAmount = liveBal.amountHuman;
                resolvedAmountBaseUnits = liveBal.availableRaw.toString();
                emit(
                  'balance_check',
                  'done',
                  `Found ${liveBal.amountHuman.toLocaleString('en-US', {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 6,
                  })} ${liveBal.symbol} in your vault`
                );
              } else if (resolvedAmount === undefined && parsedSwap.targetAmount !== undefined) {
                const estInput = await runWithExecutionContext(execCtx, () =>
                  this.routePlanner.estimateInputForTargetOutput(
                    {
                      fromAsset: parsedSwap.fromAsset,
                      toAsset: parsedSwap.toAsset,
                      targetOutput: parsedSwap.targetAmount!,
                      preferredVenue: parsedSwap.preferredVenue,
                      slippageBps: parsedSwap.slippageBps,
                    },
                    ctx.signal
                  )
                );
                resolvedAmount = estInput ?? parsedSwap.targetAmount;
              }
              const swapReq: SwapRequest = {
                fromAsset: parsedSwap.fromAsset,
                toAsset: parsedSwap.toAsset,
                amount: resolvedAmount!,
                ...(resolvedAmountBaseUnits ? { amountInBaseUnits: resolvedAmountBaseUnits } : {}),
                ...(parsedSwap.swapAll ? { swapAll: true } : {}),
                slippageBps: parsedSwap.slippageBps,
                preferredVenue: parsedSwap.preferredVenue,
                minReceived: parsedSwap.minReceived,
                poolKey: parsedSwap.poolKey,
                bridgeAssets: parsedSwap.bridgeAssets,
              };
              let decision;
              try {
                decision = await runWithExecutionContext(execCtx, () =>
                  this.routePlanner.planAndExecute(swapReq, ctx.signal, {
                    onProgress: (ev) =>
                      emit(ev.stageId, ev.status, ev.label, undefined, undefined, ev.cancellable),
                    cancelWindow: ctx.cancelWindow,
                  })
                );
              } catch (err) {
                if (ctx.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
                  return {
                    taskId: ctx.task.id,
                    specialist: 'wallet',
                    capability: 'swap',
                    status: 'cancelled',
                    reply: 'Swap cancelled.',
                  };
                }
                throw err;
              }

              if (
                decision.status === 'blocked' ||
                (decision.status === 'failed' &&
                  /EXCEEDS_POLICY_BUDGET|POLICY_EXPIRED|exceeds.*budget\s+cap|spending\s+policy\s+has\s+expired/i.test(
                    decision.summary || ''
                  ))
              ) {
                const details = parseExceededPolicyBudgetDetails(decision.summary, {
                  fromAsset: swapReq.fromAsset,
                  amount: swapReq.amount,
                });
                const pendingPolicyBudget = await runWithExecutionContext(execCtx, () =>
                  buildPendingPolicyBudgetOffer({
                    symbol: details.symbol || swapReq.fromAsset,
                    requestedAmount: details.requestedAmount ?? swapReq.amount,
                    usdValue: details.usdValue,
                    existingUsdcCap: details.existingUsdcCap,
                    needsOnChainSync: details.needsOnChainSync,
                    resumeRequest: ctx.task.goal,
                  })
                );
                const preparedCardNote =
                  details.needsOnChainSync && pendingPolicyBudget.mode === 'prepared'
                    ? ` I prepared a 1-tap Passkey sync keeping your existing ${pendingPolicyBudget.budgetCapHuman} ${pendingPolicyBudget.symbol} spending cap — tap "Authorize with Passkey" once to activate all-token coverage on-chain.`
                    : pendingPolicyBudget.mode === 'prepared'
                      ? ` I prepared a ${pendingPolicyBudget.budgetCapHuman} ${pendingPolicyBudget.symbol} spending cap update right on screen — you can adjust the limit there and tap "Authorize with Passkey", or tell me the new cap you want.`
                      : ` I opened your ${pendingPolicyBudget.symbol} spending budget card right on screen — adjust the limit and tap "Authorize with Passkey", or tell me the new cap you want.`;
                return {
                  taskId: ctx.task.id,
                  specialist: 'wallet',
                  capability: 'swap',
                  status:
                    pendingPolicyBudget.mode === 'prepared' ? 'awaiting_device' : 'awaiting_user',
                  reply: `${decision.summary}${preparedCardNote}`,
                  pendingPolicyBudget,
                  routeDecision: decision,
                  errorCode: details.isExpired ? 'POLICY_EXPIRED' : 'EXCEEDS_POLICY_BUDGET',
                };
              }

              if (decision.status === 'no_route' || decision.status === 'failed') {
                return {
                  taskId: ctx.task.id,
                  specialist: 'wallet',
                  capability: 'swap',
                  status: 'failed',
                  reply: decision.summary,
                  routeDecision: decision,
                  errorMessage: decision.summary,
                };
              }

              const rawExec = decision.execution?.raw as Record<string, any> | undefined;
              const isPendingZk = decision.execution?.status === 'REQUIRES_CLIENT_ZK_PROOF';
              const toolName = decision.blendedExecution
                ? 'execute_spot_swap'
                : decision.winnerVenueId === 'cetus'
                  ? 'swap_on_cetus'
                  : decision.winnerVenueId === 'aftermath'
                    ? 'swap_on_aftermath'
                    : decision.winnerVenueId === 'sevenk'
                      ? 'swap_on_7k'
                      : decision.winnerVenueId === 'bluefin'
                        ? 'swap_on_bluefin'
                        : decision.winnerVenueId === 'deepbook'
                          ? 'swap_on_deepbook'
                          : 'buy_from_curve';
              const step = {
                tool: toolName,
                args: swapReq as unknown as Record<string, unknown>,
                result: JSON.stringify(rawExec || { ok: true, summary: decision.summary }),
              };
              const receipt = !isPendingZk ? buildReceiptFromStep(step) : null;

              return {
                taskId: ctx.task.id,
                specialist: 'wallet',
                capability: 'swap',
                status: isPendingZk ? 'awaiting_device' : 'done',
                reply: decision.summary,
                steps: [step],
                receipts: receipt ? [receipt] : [],
                pendingZkIntents: isPendingZk && rawExec ? [rawExec] : [],
                routeDecision: decision,
                data: {
                  winnerVenueId: decision.winnerVenueId,
                  digest: decision.execution?.digest,
                  realisedOutAmount: decision.execution?.realisedOutAmount,
                },
              };
            }
          }

          return runViaAgentService(ctx);
        },
      };
    }

    if (agentId === 'onramp') {
      return {
        id: 'onramp',
        run: async (ctx: SpecialistRunContext): Promise<TaskResult> => {
          if (ctx.signal.aborted) {
            return {
              taskId: ctx.task.id,
              specialist: 'onramp',
              capability: ctx.task.capability,
              status: 'cancelled',
              reply: 'Task cancelled.',
            };
          }
          // Zero-LLM deterministic fast path for unambiguous Naira onramp requests in ANY unit
          // (USDC, XLM, USD, or NGN): calculates exact ₦ cost via Linq and returns the live
          // one-time NUBAN virtual bank account details immediately without ever asking "how much Naira?".
          if (ctx.task.capability === 'naira_onramp_create') {
            const parsedOnramp = parseDirectNairaOnrampRequest(ctx.task.goal);
            if (parsedOnramp) {
              const execCtx = createExecutionContext({
                user: ctx.user,
                sessionId: ctx.sessionId,
              });
              const emit = createAgentProgressReporter(
                ctx.onProgress,
                'wallet-execution-agent',
                'iWallet',
                ctx.slice.sharedMemory?.versionTag
              );
              emit(
                'naira_onramp_create',
                'running',
                'Calculating live ₦ Naira cost & generating your one-time NUBAN bank account'
              );
              const toolRes = await runWithExecutionContext(execCtx, () =>
                executeNairaOnrampCreate(parsedOnramp, ctx.user)
              );
              const rawText = toolRes?.content?.[0]?.text || '{}';
              let parsedOut: Record<string, any> = {};
              try {
                parsedOut = JSON.parse(rawText) as Record<string, any>;
              } catch {
                parsedOut = { ok: false, error: rawText };
              }
              const step = {
                tool: 'naira_onramp_create',
                args: parsedOnramp as Record<string, unknown>,
                result: rawText,
              };
              const receipt = buildReceiptFromStep(step);
              emit(
                'naira_onramp_create',
                parsedOut.ok ? 'done' : 'error',
                parsedOut.ok
                  ? `Generated ${parsedOut.bankName || 'Linq'} virtual account (${parsedOut.accountNumber || ''})`
                  : 'Naira onramp requires additional info'
              );
              const reply = String(
                parsedOut.guidedReply ||
                  parsedOut.instructions ||
                  parsedOut.message ||
                  parsedOut.error ||
                  'Could not generate a Naira virtual bank account right now.'
              ).trim();
              return {
                taskId: ctx.task.id,
                specialist: 'onramp',
                capability: 'naira_onramp_create',
                status: parsedOut.needsOnrampDetails || parsedOut.kycRequired ? 'awaiting_user' : 'done',
                reply,
                steps: [step],
                receipts: receipt ? [receipt] : [],
              };
            }
          }
          return runViaAgentService(ctx);
        },
      };
    }

    if (agentId === 'billpay') {
      return {
        id: 'billpay',
        run: async (ctx: SpecialistRunContext): Promise<TaskResult> => {
          if (ctx.signal.aborted) {
            return {
              taskId: ctx.task.id,
              specialist: 'billpay',
              capability: ctx.task.capability,
              status: 'cancelled',
              reply: 'Task cancelled.',
            };
          }
          // Zero-LLM deterministic fast path (<0.5ms parsing, 0 LLM tokens!) for unambiguous
          // VTU.ng airtime, data, electricity, cable TV, betting, ePIN, catalog, verify & status calls.
          const direct = parseDirectBillPaymentIntent(ctx.task.goal);
          if (direct) {
            const execCtx = createExecutionContext({
              user: ctx.user,
              sessionId: ctx.sessionId,
            });
            const emit = createAgentProgressReporter(
              ctx.onProgress,
              'wallet-execution-agent',
              'BillPay',
              ctx.slice.sharedMemory?.versionTag
            );
            emit(direct.tool, 'running', `Processing ${direct.tool.replace(/^vtu_/, '').replace(/_/g, ' ')}…`);
            const toolRes = await runWithExecutionContext(execCtx, async () => {
              switch (direct.kind) {
                case 'wallet_balance':
                  return executeVtuWalletBalance();
                case 'list_catalog':
                  return executeVtuListCatalog(direct.args);
                case 'verify_customer':
                  return executeVtuVerifyCustomer(direct.args);
                case 'transaction_status':
                  return executeVtuTransactionStatus(direct.args, ctx.user);
                case 'buy_airtime':
                  return executeVtuBuyAirtime(direct.args, ctx.user);
                case 'buy_data':
                  return executeVtuBuyData(direct.args, ctx.user);
                case 'pay_utility':
                  return executeVtuPayUtilityBill(direct.args, ctx.user);
              }
            });
            const rawText = toolRes?.content?.[0]?.text || '{}';
            let parsedOut: Record<string, any> = {};
            try {
              parsedOut = JSON.parse(rawText) as Record<string, any>;
            } catch {
              parsedOut = { ok: false, error: rawText };
            }
            const step = {
              tool: direct.tool,
              args: direct.args as Record<string, unknown>,
              result: rawText,
            };
            const receipt = buildReceiptFromStep(step);
            const failed = Boolean(toolRes?.isError || parsedOut.ok === false);
            emit(
              direct.tool,
              failed ? 'error' : 'done',
              failed ? 'Bill payment needs attention' : 'Bill payment completed'
            );
            const reply = String(
              parsedOut.guidedReply ||
                parsedOut.message ||
                parsedOut.error ||
                (failed ? rawText : 'Bill payment completed.')
            ).trim();
            return {
              taskId: ctx.task.id,
              specialist: 'billpay',
              capability: direct.tool,
              status: failed ? 'failed' : 'done',
              reply,
              steps: [step],
              receipts: receipt ? [receipt] : [],
              ...(failed ? { errorMessage: reply } : {}),
            };
          }
          return runViaAgentService(ctx);
        },
      };
    }

    return {
      id: agentId,
      run: runViaAgentService,
    };
  }
}
