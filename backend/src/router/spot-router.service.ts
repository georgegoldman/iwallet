import { Injectable } from '@nestjs/common';
import {
  Transaction,
  type TransactionObjectArgument,
} from '@mysten/sui/transactions';
import {
  getDeepBookQuote,
  prepareOrExecuteDeepBookLimitOrder,
  prepareOrExecuteDeepBookSwap,
  toBaseUnitsBigInt,
} from '../deepbook/deepbook.service.js';
import {
  gasStationAddress,
  gasStationClient,
  sponsorAndSignTransaction,
} from '../gas-station/gas-station.service.js';
import { currentUser } from '../auth/user-context.js';
import { recordVaultTransaction } from '../db.js';
import {
  appendSuiPlatformFeeSplit,
  buildPlatformFeeReceipt,
  estimateAssetNotionalUsdSync,
  isUsdStableAssetSymbol,
  recordPlatformFeeEvent,
  resolveAssetNotionalUsd,
  type PlatformFeeReceipt,
} from '../fees/platform-fee.js';
import {
  IWALLET_PACKAGE_ID,
  appendReturnCoinToVaultAddress,
  assembleIWalletZkWithdrawalWithClientProof,
  attachIWalletTraceLink,
  buildIWalletZkWithdrawalInTx,
  getAgentCustodyMode,
  prepareZkIntentForAction,
  resolveIWalletAgent,
  resolveLiveVaultExactBalanceForAsset,
  tryAppendVaultGasReimbursementToTx,
  tryProveIntentViaLocalMachineSigner,
  withVaultMutationLock,
} from '../iwallet_zk.js';
import type { ClientProofSubmission } from '../zk/zk-executor.js';
import {
  TokenRegistryService,
  getActiveSuiNetwork,
  tokenRegistryServiceSingleton,
  type ResolvedTokenMetadata,
  type SuiNetworkName,
} from '../wallet/token-registry.service.js';
import {
  appendAggregatorVenueSwapToTx,
  quoteAftermathRouter,
  quoteBluefinSpot,
  quoteCetusAggregator,
  quoteFlowXSpot,
  quoteSevenKAggregator,
  toAggregatorCoinType,
  type AggregatorQuoteRequest,
  type AggregatorVenueId,
  type AggregatorVenueQuoteResult,
  type AppendVenueSwapParams,
  type AppendVenueSwapResult,
  type VenueBackingAdapter,
  type VenueSdkPayload,
} from './spot-venues.js';

export type SpotProtocolId =
  | 'cetus_aggregator'
  | 'aftermath_router'
  | 'sevenk_aggregator'
  | 'bluefin_spot'
  | 'deepbook_v3'
  | 'blended'
  | 'flowx';

export interface BlendedSplitLeg {
  protocol: AggregatorVenueId;
  backingAdapter?: VenueBackingAdapter;
  weightPct: number;
  inputAmount: number;
  inputAmountBase: string;
  estimatedOutput: number;
  estimatedOutputBase: string;
  priceImpactBps: number;
  feeBps: number;
  routePath: string[];
  subProtocols: string[];
  sdkPayload?: VenueSdkPayload;
}

export interface RouteGasOptimizationMeta {
  hopCount: number;
  estimatedGasMist: string;
  estimatedGasSui: number;
  gasEfficiencyPenaltyBps: number;
  quoteLatencyMs: number;
  quickLowFeeDirect: boolean;
}

export interface SpotRouteQuote {
  protocol: SpotProtocolId;
  backingAdapter?: VenueBackingAdapter | 'deepbook_v3_clob' | 'blended_atomic_ptb';
  executionStrategy: 'single_venue' | 'blended_split';
  quoteNetwork: SuiNetworkName;
  fromAsset: string;
  toAsset: string;
  fromCoinType: string;
  toCoinType: string;
  inputAmount: number;
  inputAmountBase: string;
  estimatedOutput: number;
  estimatedOutputBase: string;
  minOutput: number;
  effectivePrice: number;
  priceImpactBps: number;
  feeBps: number;
  routePath: string[];
  subProtocols: string[];
  executableOnActiveNetwork: boolean;
  blendedLegs?: BlendedSplitLeg[];
  blendedImprovementBps?: number;
  gasOptimization?: RouteGasOptimizationMeta;
  raw?: unknown;
  /** Internal SDK route payload used for atomic Sui PTB assembly (non-enumerable/stripped in summaries). */
  sdkPayload?: VenueSdkPayload;
}

export interface VenueQuoteDiagnostic {
  protocol: SpotProtocolId;
  ok: boolean;
  network: SuiNetworkName;
  estimatedOutput?: number;
  backingAdapter?: string;
  reason?: string;
  latencyMs: number;
}

export interface BestSpotQuoteResult {
  network: SuiNetworkName;
  quoteNetwork: SuiNetworkName;
  fromToken: ResolvedTokenMetadata;
  toToken: ResolvedTokenMetadata;
  inputAmount: number;
  slippageBps: number;
  bestRoute: SpotRouteQuote;
  bestExecutableRoute: SpotRouteQuote | null;
  allRoutes: SpotRouteQuote[];
  comparedVenues: number;
  blendedEvaluation?: {
    attempted: boolean;
    selected: boolean;
    improvementBps: number;
    candidateSummary?: string;
  };
  gasOptimizationSummary?: {
    selectedEstimatedGasSui: number;
    selectedHopCount: number;
    heaviestRouteGasSui: number;
    estimatedGasSavingsPct: number;
    quickLowFeeWinner: boolean;
  };
  venueDiagnostics: VenueQuoteDiagnostic[];
  comparedAt: number;
}

const GAS_TIE_BREAK_BAND_BPS = 5;

/**
 * Estimates Sui PTB computation + storage gas (in MIST) for a candidate DEX route based on
 * execution venue, hop count, and whether multi-venue split legs are composed atomically.
 * Fewer direct hops on lean CLOB / concentrated pools use substantially less gas and settle faster.
 */
export function estimateSpotRouteGasOptimization(
  route: Pick<
    SpotRouteQuote,
    'protocol' | 'executionStrategy' | 'routePath' | 'subProtocols' | 'feeBps' | 'blendedLegs'
  >,
  quoteLatencyMs = 0
): RouteGasOptimizationMeta {
  const hopCount = Math.max(
    1,
    route.executionStrategy === 'blended_split' && Array.isArray(route.blendedLegs)
      ? route.blendedLegs.reduce((sum, leg) => sum + Math.max(1, leg.routePath?.length || 1), 0)
      : Math.max(route.routePath?.length || 0, route.subProtocols?.length || 0, 1)
  );
  const baseGasMist =
    route.protocol === 'deepbook_v3'
      ? 2_100_000
      : route.protocol === 'bluefin_spot'
        ? 2_350_000
        : route.executionStrategy === 'blended_split'
          ? 3_600_000
          : 2_650_000;
  const perExtraHopMist = 1_350_000;
  const estimatedGasMistNum = baseGasMist + Math.max(0, hopCount - 1) * perExtraHopMist;
  const estimatedGasSui = Number((estimatedGasMistNum / 1e9).toFixed(6));

  // Weighted efficiency penalty (in bps) combining extra hops, DEX fee bps, and slow quote latency
  const hopPenaltyBps = Math.max(0, hopCount - 1) * 1.4;
  const feePenaltyBps = Math.max(0, Number(route.feeBps || 0)) * 0.04;
  const latencyPenaltyBps = Math.min(2.0, Math.max(0, quoteLatencyMs) / 1000);
  const gasEfficiencyPenaltyBps = Number(
    (hopPenaltyBps + feePenaltyBps + latencyPenaltyBps).toFixed(3)
  );

  const quickLowFeeDirect =
    hopCount <= 1 &&
    Number(route.feeBps || 0) <= 15 &&
    route.executionStrategy === 'single_venue';

  return {
    hopCount,
    estimatedGasMist: String(Math.round(estimatedGasMistNum)),
    estimatedGasSui,
    gasEfficiencyPenaltyBps,
    quoteLatencyMs: Math.max(0, Math.round(quoteLatencyMs)),
    quickLowFeeDirect,
  };
}

/**
 * Ranks candidate spot DEX routes by net execution quality:
 * 1. Strictly higher output (>5 bps spread) always wins.
 * 2. Within a tight <=5 bps output band, selects the quickest, lowest-gas, lowest-fee DEX route
 *    so extra hops and computation gas never erode marginal quote differences.
 */
export function compareGasOptimizedSpotRoutes(a: SpotRouteQuote, b: SpotRouteQuote): number {
  const aOut = BigInt(a.estimatedOutputBase || '0');
  const bOut = BigInt(b.estimatedOutputBase || '0');
  const maxOut = aOut > bOut ? aOut : bOut;
  if (maxOut > 0n) {
    const absDiff = aOut >= bOut ? aOut - bOut : bOut - aOut;
    const spreadBps = Number((absDiff * 10_000n) / maxOut);
    if (spreadBps > GAS_TIE_BREAK_BAND_BPS) {
      return bOut > aOut ? 1 : -1;
    }
  }

  // Within <=5 bps: optimize gas, hop count, fee bps, and quote speed
  const aGas = a.gasOptimization ?? estimateSpotRouteGasOptimization(a, 0);
  const bGas = b.gasOptimization ?? estimateSpotRouteGasOptimization(b, 0);
  const aPenalty = aGas.gasEfficiencyPenaltyBps;
  const bPenalty = bGas.gasEfficiencyPenaltyBps;
  if (Math.abs(aPenalty - bPenalty) > 0.05) {
    return aPenalty - bPenalty;
  }
  if (aGas.estimatedGasSui !== bGas.estimatedGasSui) {
    return aGas.estimatedGasSui - bGas.estimatedGasSui;
  }
  if (bOut !== aOut) {
    return bOut > aOut ? 1 : -1;
  }
  return Number(b.executableOnActiveNetwork) - Number(a.executableOnActiveNetwork);
}

export interface SpotSwapExecutionResult {
  status: 'CONFIRMED' | 'REQUIRES_CLIENT_ZK_PROOF';
  digest?: string;
  suiscanUrl?: string;
  network: SuiNetworkName;
  executedProtocol: SpotProtocolId;
  backingAdapter?: string;
  executionStrategy: 'single_venue' | 'blended_split';
  fromAsset: string;
  toAsset: string;
  fromCoinType: string;
  toCoinType: string;
  inputAmount: number;
  estimatedOutput: number;
  minOutput: number;
  effectivePrice: number;
  priceImpactBps: number;
  feeBps: number;
  slippageBps: number;
  routePath: string[];
  subProtocols: string[];
  blendedLegs?: Array<Omit<BlendedSplitLeg, 'sdkPayload'>>;
  blendedImprovementBps?: number;
  venuesCompared: number;
  quotedBestProtocol: SpotProtocolId;
  identityId?: string;
  agentName?: string;
  poolKey?: string;
  poolAddress?: string;
  balanceManagerId?: string | null;
  platformFee?: PlatformFeeReceipt;
  pendingZkIntent?: Record<string, any>;
  raw?: unknown;
}

export interface SpotRouterDeps {
  tokenRegistry?: TokenRegistryService;
  getNetwork?: () => SuiNetworkName;
  getDeepBookQuoteFn?: typeof getDeepBookQuote;
  /** Alias for `getDeepBookQuoteFn` (backwards-compatible test hook) */
  quoteDeepBook?: typeof getDeepBookQuote;
  executeDeepBookSwapFn?: typeof prepareOrExecuteDeepBookSwap;
  /** Legacy test hook (kept for backwards compatibility) */
  fetchCetusQuote?: (params: {
    fromCoinType: string;
    toCoinType: string;
    amountBase: string;
  }) => Promise<{ estimatedOutputBase: string; priceImpactBps?: number; routePath?: string[] } | null>;
  /** Legacy test hook (kept for backwards compatibility) */
  fetchAftermathQuote?: (params: {
    fromCoinType: string;
    toCoinType: string;
    amountBase: string;
  }) => Promise<{ estimatedOutputBase: string; priceImpactBps?: number; routePath?: string[] } | null>;
  /** Typed SDK venue quote hooks for unit testing */
  quoteCetusFn?: (req: AggregatorQuoteRequest) => Promise<AggregatorVenueQuoteResult | null>;
  quoteAftermathFn?: (req: AggregatorQuoteRequest) => Promise<AggregatorVenueQuoteResult | null>;
  quoteSevenKFn?: (req: AggregatorQuoteRequest) => Promise<AggregatorVenueQuoteResult | null>;
  quoteBluefinFn?: (req: AggregatorQuoteRequest) => Promise<AggregatorVenueQuoteResult | null>;
  quoteFlowXFn?: (req: AggregatorQuoteRequest) => Promise<AggregatorVenueQuoteResult | null>;
  appendVenueSwapFn?: (params: AppendVenueSwapParams) => Promise<AppendVenueSwapResult>;
  /** Optional custom atomic executor hook for tests (bypasses live RPC broadcast) */
  executeAtomicAggregatorSwapFn?: (params: {
    route: SpotRouteQuote;
    quoted: BestSpotQuoteResult;
    slippageBps: number;
    clientProof?: ClientProofSubmission;
  }) => Promise<SpotSwapExecutionResult>;
}

const MIN_BLENDED_IMPROVEMENT_BPS = 2; // Require >= 0.02% net gain to justify extra split PTB leg in auto mode
const COMPOSABLE_AGGREGATOR_SET = new Set<SpotProtocolId>([
  'cetus_aggregator',
  'aftermath_router',
  'sevenk_aggregator',
  'bluefin_spot',
  'flowx',
]);

function sanitizeVenueErrorReason(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? 'Unknown error');
  const trimmed = raw.trim();
  if (!trimmed) return 'No fillable liquidity or route returned';
  if (/<html|<!doctype\s+html|cloudflare/i.test(trimmed)) {
    return 'Hosted aggregator endpoint blocked/unavailable in current region (403)';
  }
  return trimmed.replace(/\s+/g, ' ').slice(0, 140);
}

function fromBaseUnitsNumber(base: bigint, decimals: number): number {
  if (base <= 0n) return 0;
  const factor = 10 ** Math.max(0, Math.min(18, decimals));
  return Number(base) / factor;
}

export function formatSpotProtocolLabel(protocol: SpotProtocolId): string {
  switch (protocol) {
    case 'cetus_aggregator':
      return 'Cetus Aggregator';
    case 'aftermath_router':
      return 'Aftermath Router';
    case 'sevenk_aggregator':
      return '7K Aggregator';
    case 'bluefin_spot':
      return 'Bluefin Spot';
    case 'deepbook_v3':
      return 'DeepBook V3';
    case 'blended':
      return 'Blended Multi-Venue Split';
    case 'flowx':
      return 'FlowX';
    default:
      return String(protocol);
  }
}

export function normalizeSpotProtocolId(raw?: string | null): SpotProtocolId | undefined {
  const clean = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  if (!clean || clean === 'auto' || clean === 'best') return undefined;
  if (clean === 'cetus' || clean === 'cetus_aggregator') return 'cetus_aggregator';
  if (clean === 'aftermath' || clean === 'aftermath_router' || clean === 'af') {
    return 'aftermath_router';
  }
  if (clean === '7k' || clean === 'sevenk' || clean === '7k_aggregator' || clean === 'sevenk_aggregator') {
    return 'sevenk_aggregator';
  }
  if (clean === 'bluefin' || clean === 'bluefin_spot' || clean === 'bluefin7k') {
    return 'bluefin_spot';
  }
  if (clean === 'deepbook' || clean === 'deepbook_v3' || clean === 'clob') {
    return 'deepbook_v3';
  }
  if (clean === 'blended' || clean === 'split' || clean === 'blended_split') {
    return 'blended';
  }
  if (clean === 'flowx') return 'flowx';
  return undefined;
}

/**
 * Strips heavy non-serializable SDK route payloads before sending quotes over MCP/JSON.
 */
export function sanitizeSpotRouteForJson(route: SpotRouteQuote): Omit<SpotRouteQuote, 'sdkPayload'> {
  const { sdkPayload: _ignored, blendedLegs, ...rest } = route;
  return {
    ...rest,
    ...(blendedLegs
      ? {
          blendedLegs: blendedLegs.map(({ sdkPayload: _legIgnored, ...legRest }) => legRest),
        }
      : {}),
  };
}

/**
 * Splits a `bigint` input amount cleanly across integer percentage weights so the sum of
 * leg base units ALWAYS equals `totalBase` with zero rounding dust.
 */
export function splitBaseAmountByWeights(totalBase: bigint, weightsPct: number[]): bigint[] {
  if (weightsPct.length === 0) return [];
  const totalWeight = weightsPct.reduce((sum, w) => sum + w, 0);
  if (totalWeight <= 0) return [];
  const out: bigint[] = [];
  let allocated = 0n;
  for (let i = 0; i < weightsPct.length; i++) {
    if (i === weightsPct.length - 1) {
      out.push(totalBase - allocated);
    } else {
      const part = (totalBase * BigInt(Math.round(weightsPct[i]!))) / BigInt(Math.round(totalWeight));
      out.push(part);
      allocated += part;
    }
  }
  return out;
}

@Injectable()
export class SpotProtocolRouterService {
  private readonly registry: TokenRegistryService;
  private readonly deps: SpotRouterDeps;

  constructor(deps: SpotRouterDeps = {}) {
    this.deps = deps;
    this.registry = deps.tokenRegistry || tokenRegistryServiceSingleton;
  }

  private getNetwork(): SuiNetworkName {
    return this.deps.getNetwork ? this.deps.getNetwork() : getActiveSuiNetwork();
  }

  private buildRouteFromVenueResult(params: {
    res: AggregatorVenueQuoteResult;
    fromToken: ResolvedTokenMetadata;
    toToken: ResolvedTokenMetadata;
    amountNum: number;
    amountBase: bigint;
    slippageBps: number;
    activeNetwork: SuiNetworkName;
  }): SpotRouteQuote {
    const estOut = fromBaseUnitsNumber(params.res.estimatedOutputBase, params.toToken.decimals);
    const minOut = estOut * (1 - params.slippageBps / 10_000);
    return {
      protocol: params.res.protocol,
      backingAdapter: params.res.backingAdapter,
      executionStrategy: 'single_venue',
      quoteNetwork: params.res.network,
      fromAsset: params.fromToken.symbol,
      toAsset: params.toToken.symbol,
      fromCoinType: params.fromToken.coinType,
      toCoinType: params.toToken.coinType,
      inputAmount: params.amountNum,
      inputAmountBase: params.amountBase.toString(),
      estimatedOutput: estOut,
      estimatedOutputBase: params.res.estimatedOutputBase.toString(),
      minOutput: minOut,
      effectivePrice: params.amountNum > 0 ? estOut / params.amountNum : 0,
      priceImpactBps: params.res.priceImpactBps,
      feeBps: params.res.feeBps,
      routePath: params.res.routePath,
      subProtocols: params.res.subProtocols,
      executableOnActiveNetwork: params.res.network === params.activeNetwork,
      sdkPayload: params.res.sdkPayload,
    };
  }

  private async runVenueQuote(
    protocol: AggregatorVenueId,
    req: AggregatorQuoteRequest
  ): Promise<AggregatorVenueQuoteResult | null> {
    if (protocol === 'cetus_aggregator') {
      if (this.deps.quoteCetusFn) return this.deps.quoteCetusFn(req);
      if (this.deps.fetchCetusQuote) {
        const legacy = await this.deps.fetchCetusQuote({
          fromCoinType: toAggregatorCoinType(req.fromCoinType),
          toCoinType: toAggregatorCoinType(req.toCoinType),
          amountBase: req.amountBase.toString(),
        });
        if (!legacy || BigInt(legacy.estimatedOutputBase || '0') <= 0n) return null;
        return {
          protocol: 'cetus_aggregator',
          backingAdapter: 'cetus_sdk_v3',
          network: req.network,
          estimatedOutputBase: BigInt(legacy.estimatedOutputBase),
          priceImpactBps: legacy.priceImpactBps ?? 10,
          feeBps: 25,
          routePath: legacy.routePath || ['cetus_aggregator'],
          subProtocols: ['CETUS'],
          sdkPayload: { kind: 'cetus', network: req.network, routerData: legacy as any },
        };
      }
      return quoteCetusAggregator(req);
    }

    if (protocol === 'aftermath_router') {
      if (this.deps.quoteAftermathFn) return this.deps.quoteAftermathFn(req);
      if (this.deps.fetchAftermathQuote) {
        const legacy = await this.deps.fetchAftermathQuote({
          fromCoinType: toAggregatorCoinType(req.fromCoinType),
          toCoinType: toAggregatorCoinType(req.toCoinType),
          amountBase: req.amountBase.toString(),
        });
        if (!legacy || BigInt(legacy.estimatedOutputBase || '0') <= 0n) return null;
        return {
          protocol: 'aftermath_router',
          backingAdapter: 'aftermath_sdk',
          network: req.network,
          estimatedOutputBase: BigInt(legacy.estimatedOutputBase),
          priceImpactBps: legacy.priceImpactBps ?? 12,
          feeBps: 25,
          routePath: legacy.routePath || ['aftermath_router'],
          subProtocols: ['Aftermath'],
          sdkPayload: { kind: 'aftermath', network: req.network, completeRoute: legacy as any },
        };
      }
      return quoteAftermathRouter(req);
    }

    if (protocol === 'sevenk_aggregator') {
      if (this.deps.quoteSevenKFn) return this.deps.quoteSevenKFn(req);
      return quoteSevenKAggregator(req);
    }

    if (protocol === 'bluefin_spot') {
      if (this.deps.quoteBluefinFn) return this.deps.quoteBluefinFn(req);
      return quoteBluefinSpot(req);
    }

    if (protocol === 'flowx') {
      if (this.deps.quoteFlowXFn) return this.deps.quoteFlowXFn(req);
      return quoteFlowXSpot(req);
    }

    return null;
  }

  private async quoteDeepBook(params: {
    fromToken: ResolvedTokenMetadata;
    toToken: ResolvedTokenMetadata;
    amountNum: number;
    amountBase: bigint;
    slippageBps: number;
    activeNetwork: SuiNetworkName;
  }): Promise<SpotRouteQuote | null> {
    const dbQuoteFn = this.deps.getDeepBookQuoteFn || this.deps.quoteDeepBook || getDeepBookQuote;
    const q = await dbQuoteFn({
      fromAsset: params.fromToken.symbol,
      toAsset: params.toToken.symbol,
      amount: params.amountNum,
      slippageBps: params.slippageBps,
    });
    if (!q || !(q.estimatedOutput > 0)) return null;
    const outBase = toBaseUnitsBigInt(q.estimatedOutput, params.toToken.decimals);
    return {
      protocol: 'deepbook_v3',
      backingAdapter: 'deepbook_v3_clob',
      executionStrategy: 'single_venue',
      quoteNetwork: params.activeNetwork,
      fromAsset: q.fromAsset,
      toAsset: q.toAsset,
      fromCoinType: params.fromToken.coinType,
      toCoinType: params.toToken.coinType,
      inputAmount: q.inputAmount,
      inputAmountBase: params.amountBase.toString(),
      estimatedOutput: q.estimatedOutput,
      estimatedOutputBase: outBase.toString(),
      minOutput: q.minOutput,
      effectivePrice: q.effectivePrice,
      priceImpactBps: 0,
      feeBps: Math.round((q.takerFeeRate || 0) * 10_000),
      routePath: [`deepbook_v3:${q.poolKey}`],
      subProtocols: ['DeepBookV3'],
      executableOnActiveNetwork: true,
      raw: q,
    };
  }

  /**
   * Evaluates cross-venue blended split execution (e.g. 50/50, 70/30 across top 2 venues,
   * or 50/30/20 across top 3 when explicitly requested) and returns a first-class atomic
   * `blended` route when splitting outperforms single-venue execution (or when explicitly requested).
   */
  private async evaluateBlendedSplit(params: {
    singleRoutes: SpotRouteQuote[];
    bestSingleRoute: SpotRouteQuote;
    fromToken: ResolvedTokenMetadata;
    toToken: ResolvedTokenMetadata;
    amountNum: number;
    amountBase: bigint;
    slippageBps: number;
    quoteNetwork: SuiNetworkName;
    activeNetwork: SuiNetworkName;
    forceBlended: boolean;
  }): Promise<{
    blendedRoute: SpotRouteQuote | null;
    improvementBps: number;
    candidateSummary?: string;
  }> {
    const eligible = params.singleRoutes
      .filter(
        (r) =>
          COMPOSABLE_AGGREGATOR_SET.has(r.protocol) &&
          r.quoteNetwork === params.quoteNetwork &&
          BigInt(r.estimatedOutputBase || '0') > 0n
      )
      .sort((a, b) => (BigInt(b.estimatedOutputBase) > BigInt(a.estimatedOutputBase) ? 1 : -1));

    if (eligible.length < 2) {
      return { blendedRoute: null, improvementBps: 0 };
    }

    const topA = eligible[0]!.protocol as AggregatorVenueId;
    const topB = eligible[1]!.protocol as AggregatorVenueId;
    const topC = eligible[2]?.protocol as AggregatorVenueId | undefined;

    const splitProfiles: Array<{ venues: AggregatorVenueId[]; weights: number[] }> = [
      { venues: [topA, topB], weights: [50, 50] },
      { venues: [topA, topB], weights: [70, 30] },
    ];
    if (params.forceBlended) {
      splitProfiles.push({ venues: [topA, topB], weights: [60, 40] });
      if (topC) {
        splitProfiles.push({ venues: [topA, topB, topC], weights: [50, 30, 20] });
      }
    }

    const evaluated = await Promise.all(
      splitProfiles.map(async (profile) => {
        const legBases = splitBaseAmountByWeights(params.amountBase, profile.weights);
        if (legBases.some((b) => b <= 0n)) return null;

        const legResults = await Promise.all(
          profile.venues.map(async (venue, idx) => {
            const legBase = legBases[idx]!;
            const res = await this.runVenueQuote(venue, {
              fromCoinType: params.fromToken.coinType,
              toCoinType: params.toToken.coinType,
              amountBase: legBase,
              slippageBps: params.slippageBps,
              network: params.quoteNetwork,
              timeoutMs: 3500,
            }).catch(() => null);
            if (!res || res.estimatedOutputBase <= 0n) return null;
            const legInNum = fromBaseUnitsNumber(legBase, params.fromToken.decimals);
            const legOutNum = fromBaseUnitsNumber(res.estimatedOutputBase, params.toToken.decimals);
            const leg: BlendedSplitLeg = {
              protocol: venue,
              backingAdapter: res.backingAdapter,
              weightPct: profile.weights[idx]!,
              inputAmount: legInNum,
              inputAmountBase: legBase.toString(),
              estimatedOutput: legOutNum,
              estimatedOutputBase: res.estimatedOutputBase.toString(),
              priceImpactBps: res.priceImpactBps,
              feeBps: res.feeBps,
              routePath: res.routePath,
              subProtocols: res.subProtocols,
              sdkPayload: res.sdkPayload,
            };
            return leg;
          })
        );

        if (legResults.some((l) => l === null)) return null;
        const legs = legResults as BlendedSplitLeg[];
        const totalOutBase = legs.reduce((acc, l) => acc + BigInt(l.estimatedOutputBase), 0n);
        if (totalOutBase <= 0n) return null;
        return { legs, totalOutBase };
      })
    );

    const validCandidates = evaluated.filter(
      (c): c is { legs: BlendedSplitLeg[]; totalOutBase: bigint } => c !== null
    );
    if (validCandidates.length === 0) {
      return { blendedRoute: null, improvementBps: 0 };
    }

    validCandidates.sort((a, b) => (b.totalOutBase > a.totalOutBase ? 1 : -1));
    const bestSplit = validCandidates[0]!;
    const bestSingleBase = BigInt(params.bestSingleRoute.estimatedOutputBase || '0');
    const improvementBps =
      bestSingleBase > 0n
        ? Number(((bestSplit.totalOutBase - bestSingleBase) * 10_000n) / bestSingleBase)
        : 0;

    const summary = bestSplit.legs
      .map((l) => `${l.weightPct}% ${formatSpotProtocolLabel(l.protocol)}`)
      .join(' + ');

    if (!params.forceBlended && improvementBps < MIN_BLENDED_IMPROVEMENT_BPS) {
      return {
        blendedRoute: null,
        improvementBps,
        candidateSummary: summary,
      };
    }

    const totalOutNum = fromBaseUnitsNumber(bestSplit.totalOutBase, params.toToken.decimals);
    const minOut = totalOutNum * (1 - params.slippageBps / 10_000);
    const weightedImpact = Math.round(
      bestSplit.legs.reduce((sum, l) => sum + (l.priceImpactBps * l.weightPct) / 100, 0)
    );
    const weightedFee = Math.round(
      bestSplit.legs.reduce((sum, l) => sum + (l.feeBps * l.weightPct) / 100, 0)
    );

    const blendedRoute: SpotRouteQuote = {
      protocol: 'blended',
      backingAdapter: 'blended_atomic_ptb',
      executionStrategy: 'blended_split',
      quoteNetwork: params.quoteNetwork,
      fromAsset: params.fromToken.symbol,
      toAsset: params.toToken.symbol,
      fromCoinType: params.fromToken.coinType,
      toCoinType: params.toToken.coinType,
      inputAmount: params.amountNum,
      inputAmountBase: params.amountBase.toString(),
      estimatedOutput: totalOutNum,
      estimatedOutputBase: bestSplit.totalOutBase.toString(),
      minOutput: minOut,
      effectivePrice: params.amountNum > 0 ? totalOutNum / params.amountNum : 0,
      priceImpactBps: weightedImpact,
      feeBps: weightedFee,
      routePath: bestSplit.legs.map(
        (l) => `${l.weightPct}% ${l.protocol}(${l.routePath.join(' -> ')})`
      ),
      subProtocols: Array.from(new Set(bestSplit.legs.flatMap((l) => l.subProtocols))),
      executableOnActiveNetwork: params.quoteNetwork === params.activeNetwork,
      blendedLegs: bestSplit.legs,
      blendedImprovementBps: improvementBps,
    };

    return {
      blendedRoute,
      improvementBps,
      candidateSummary: summary,
    };
  }

  /**
   * Races live spot swap quotes across Cetus Aggregator, Aftermath Router, 7K Aggregator,
   * Bluefin Spot, and DeepBook V3 — plus optional cross-venue blended split optimization —
   * and returns the highest-output route alongside full venue comparison diagnostics.
   */
  async getBestSwapQuote(params: {
    fromAsset: string;
    toAsset: string;
    amount: number | string;
    amountInBaseUnits?: string | bigint;
    slippageBps?: number;
    preferredProtocol?: SpotProtocolId | string;
    allowBlendedSplit?: boolean;
    quoteNetworkOverride?: SuiNetworkName;
  }): Promise<BestSpotQuoteResult> {
    const activeNetwork = this.getNetwork();
    const preferred = normalizeSpotProtocolId(params.preferredProtocol);
    let explicitAmountBase: bigint | null = null;
    if (
      params.amountInBaseUnits !== undefined &&
      params.amountInBaseUnits !== null &&
      String(params.amountInBaseUnits).trim() !== ''
    ) {
      const parsedBase = BigInt(String(params.amountInBaseUnits).trim());
      if (parsedBase <= 0n) {
        throw new Error(`Invalid swap amountInBaseUnits "${params.amountInBaseUnits}". Must be positive.`);
      }
      explicitAmountBase = parsedBase;
    }
    const rawAmountNum = Number(params.amount);
    if (explicitAmountBase === null && (!Number.isFinite(rawAmountNum) || rawAmountNum <= 0)) {
      throw new Error(`Invalid swap amount "${params.amount}". Must be a positive number.`);
    }
    const slippageBps = Math.max(5, Math.min(5000, Math.round(Number(params.slippageBps ?? 100))));

    // Resolve tokens on active network first; if on testnet and a mainnet/long-tail token
    // (e.g. BLUE, LOFI, NAVX, afSUI) or mainnet aggregator is requested, transparently resolve
    // mainnet token metadata so live market quotes across Cetus/Aftermath/7K/Bluefin still work!
    let quoteNetwork: SuiNetworkName = params.quoteNetworkOverride || activeNetwork;
    let fromToken: ResolvedTokenMetadata;
    let toToken: ResolvedTokenMetadata;

    try {
      [fromToken, toToken] = await Promise.all([
        this.registry.resolveTokenMetadata(params.fromAsset, {
          network: quoteNetwork,
          allowLongTailDiscovery: quoteNetwork === 'mainnet',
        }),
        this.registry.resolveTokenMetadata(params.toAsset, {
          network: quoteNetwork,
          allowLongTailDiscovery: quoteNetwork === 'mainnet',
        }),
      ]);
    } catch (activeErr) {
      if (quoteNetwork === 'testnet') {
        quoteNetwork = 'mainnet';
        [fromToken, toToken] = await Promise.all([
          this.registry.resolveTokenMetadata(params.fromAsset, {
            network: 'mainnet',
            allowLongTailDiscovery: true,
          }),
          this.registry.resolveTokenMetadata(params.toAsset, {
            network: 'mainnet',
            allowLongTailDiscovery: true,
          }),
        ]);
      } else {
        throw activeErr;
      }
    }

    if (fromToken.coinType === toToken.coinType) {
      throw new Error(`Cannot swap ${fromToken.symbol} to the same asset.`);
    }

    const amountBase =
      explicitAmountBase !== null ? explicitAmountBase : toBaseUnitsBigInt(rawAmountNum, fromToken.decimals);
    const amountNum =
      explicitAmountBase !== null
        ? fromBaseUnitsNumber(amountBase, fromToken.decimals)
        : rawAmountNum;
    const diagnostics: VenueQuoteDiagnostic[] = [];
    const routes: SpotRouteQuote[] = [];

    const quoteReq: AggregatorQuoteRequest = {
      fromCoinType: fromToken.coinType,
      toCoinType: toToken.coinType,
      amountBase,
      slippageBps,
      network: quoteNetwork,
    };

    const raceVenue = async (
      protocol: SpotProtocolId,
      fn: () => Promise<SpotRouteQuote | null>
    ): Promise<void> => {
      const start = Date.now();
      try {
        const route = await fn();
        const latencyMs = Date.now() - start;
        if (route && BigInt(route.estimatedOutputBase || '0') > 0n) {
          route.gasOptimization = estimateSpotRouteGasOptimization(route, latencyMs);
          routes.push(route);
          diagnostics.push({
            protocol,
            ok: true,
            network: route.quoteNetwork,
            estimatedOutput: route.estimatedOutput,
            backingAdapter: route.backingAdapter,
            latencyMs,
          });
        } else {
          diagnostics.push({
            protocol,
            ok: false,
            network: quoteNetwork,
            reason: 'No fillable liquidity or route returned',
            latencyMs,
          });
        }
      } catch (err) {
        diagnostics.push({
          protocol,
          ok: false,
          network: quoteNetwork,
          reason: sanitizeVenueErrorReason(err),
          latencyMs: Date.now() - start,
        });
      }
    };

    const runAggregatorRace = async (
      venues: AggregatorVenueId[],
      req: AggregatorQuoteRequest,
      tokens: { from: ResolvedTokenMetadata; to: ResolvedTokenMetadata; amtBase: bigint }
    ) => {
      await Promise.all(
        venues.map((venue) =>
          raceVenue(venue, async () => {
            const res = await this.runVenueQuote(venue, req);
            if (!res) return null;
            return this.buildRouteFromVenueResult({
              res,
              fromToken: tokens.from,
              toToken: tokens.to,
              amountNum,
              amountBase: tokens.amtBase,
              slippageBps,
              activeNetwork,
            });
          })
        )
      );
    };

    // Determine which venues to race
    const wantsOnlyOneSingleVenue =
      preferred && preferred !== 'blended' && preferred !== 'flowx';

    const raceTasks: Promise<void>[] = [];

    // 1. DeepBook V3 CLOB (active on testnet and mainnet when supported)
    if (!wantsOnlyOneSingleVenue || preferred === 'deepbook_v3') {
      if (quoteNetwork === activeNetwork) {
        raceTasks.push(
          raceVenue('deepbook_v3', () =>
            this.quoteDeepBook({
              fromToken,
              toToken,
              amountNum,
              amountBase,
              slippageBps,
              activeNetwork,
            })
          )
        );
      }
    }

    // 2. Aggregator venues: Cetus, Aftermath, 7K, Bluefin Spot (and optional FlowX)
    const aggregatorVenuesToRace: AggregatorVenueId[] =
      preferred === 'cetus_aggregator'
        ? ['cetus_aggregator']
        : preferred === 'aftermath_router'
          ? ['aftermath_router']
          : preferred === 'sevenk_aggregator'
            ? ['sevenk_aggregator']
            : preferred === 'bluefin_spot'
              ? ['bluefin_spot']
              : preferred === 'flowx'
                ? ['flowx']
                : preferred === 'deepbook_v3'
                  ? []
                  : ['cetus_aggregator', 'aftermath_router', 'sevenk_aggregator', 'bluefin_spot'];

    if (aggregatorVenuesToRace.length > 0) {
      raceTasks.push(
        runAggregatorRace(aggregatorVenuesToRace, quoteReq, {
          from: fromToken,
          to: toToken,
          amtBase: amountBase,
        })
      );
    }

    await Promise.all(raceTasks);

    // If active network is testnet and NO route succeeded on testnet (or user explicitly requested
    // a mainnet-only aggregator like Aftermath / 7K / Bluefin / Blended), also query live Sui Mainnet
    // quotes so the user receives real live market telemetry across Cetus, Aftermath, 7K, and Bluefin!
    const shouldFallbackToMainnetTelemetry =
      quoteNetwork === 'testnet' &&
      (routes.length === 0 ||
        preferred === 'aftermath_router' ||
        preferred === 'sevenk_aggregator' ||
        preferred === 'bluefin_spot' ||
        preferred === 'blended' ||
        preferred === 'cetus_aggregator');

    if (shouldFallbackToMainnetTelemetry && routes.length === 0) {
      try {
        const [mFrom, mTo] = await Promise.all([
          this.registry.resolveTokenMetadata(params.fromAsset, {
            network: 'mainnet',
            allowLongTailDiscovery: true,
          }),
          this.registry.resolveTokenMetadata(params.toAsset, {
            network: 'mainnet',
            allowLongTailDiscovery: true,
          }),
        ]);
        if (mFrom.coinType !== mTo.coinType) {
          quoteNetwork = 'mainnet';
          fromToken = mFrom;
          toToken = mTo;
          const mAmountBase = toBaseUnitsBigInt(amountNum, mFrom.decimals);
          const fallbackVenues: AggregatorVenueId[] =
            aggregatorVenuesToRace.length > 0
              ? aggregatorVenuesToRace
              : ['cetus_aggregator', 'aftermath_router', 'sevenk_aggregator', 'bluefin_spot'];
          await runAggregatorRace(
            fallbackVenues,
            {
              fromCoinType: mFrom.coinType,
              toCoinType: mTo.coinType,
              amountBase: mAmountBase,
              slippageBps,
              network: 'mainnet',
            },
            { from: mFrom, to: mTo, amtBase: mAmountBase }
          );
        }
      } catch {
        // Preserve original failure reporting below
      }
    }

    if (routes.length === 0) {
      const diagSummary = diagnostics
        .map((d) => `${d.protocol}: ${d.reason || 'no route'}`)
        .join('; ');
      throw new Error(
        `NO_SPOT_ROUTE: No fillable liquidity found for ${amountNum} ${fromToken.symbol} -> ${toToken.symbol} across Cetus, Aftermath, 7K, Bluefin, and DeepBook V3 (${diagSummary}).`
      );
    }

    // Rank single-venue routes with gas & low-fee DEX optimization:
    // strictly higher output (>5 bps) wins; within <=5 bps, quickest low-gas/low-fee DEX route wins.
    routes.sort(compareGasOptimizedSpotRoutes);

    let bestSingle = routes[0]!;
    let blendedEvaluation: BestSpotQuoteResult['blendedEvaluation'] = {
      attempted: false,
      selected: false,
      improvementBps: 0,
    };

    const shouldEvaluateBlended =
      params.allowBlendedSplit !== false &&
      (!preferred || preferred === 'blended') &&
      routes.filter(
        (r) => COMPOSABLE_AGGREGATOR_SET.has(r.protocol) && r.quoteNetwork === quoteNetwork
      ).length >= 2;

    if (shouldEvaluateBlended) {
      const blendEval = await this.evaluateBlendedSplit({
        singleRoutes: routes,
        bestSingleRoute: bestSingle,
        fromToken,
        toToken,
        amountNum,
        amountBase: toBaseUnitsBigInt(amountNum, fromToken.decimals),
        slippageBps,
        quoteNetwork,
        activeNetwork,
        forceBlended: preferred === 'blended',
      });
      blendedEvaluation = {
        attempted: true,
        selected: Boolean(blendEval.blendedRoute),
        improvementBps: blendEval.improvementBps,
        candidateSummary: blendEval.candidateSummary,
      };
      if (blendEval.blendedRoute) {
        blendEval.blendedRoute.gasOptimization = estimateSpotRouteGasOptimization(
          blendEval.blendedRoute,
          0
        );
        routes.unshift(blendEval.blendedRoute);
      }
    }

    // Final winner selection
    let bestRoute: SpotRouteQuote;
    if (preferred) {
      const matched = routes.find((r) => r.protocol === preferred);
      bestRoute = matched || routes[0]!;
    } else {
      bestRoute = routes[0]!;
    }

    const bestExecutableRoute =
      routes.find((r) => r.executableOnActiveNetwork) || null;
    const singleVenueCount = routes.filter((r) => r.protocol !== 'blended').length;

    const selectedGasMeta =
      bestRoute.gasOptimization ?? estimateSpotRouteGasOptimization(bestRoute, 0);
    const heaviestGasSui = routes.reduce((max, r) => {
      const g = (r.gasOptimization ?? estimateSpotRouteGasOptimization(r, 0)).estimatedGasSui;
      return g > max ? g : max;
    }, selectedGasMeta.estimatedGasSui);
    const estimatedGasSavingsPct =
      heaviestGasSui > 0 && heaviestGasSui > selectedGasMeta.estimatedGasSui
        ? Math.round(((heaviestGasSui - selectedGasMeta.estimatedGasSui) / heaviestGasSui) * 100)
        : 0;

    return {
      network: activeNetwork,
      quoteNetwork: bestRoute.quoteNetwork,
      fromToken,
      toToken,
      inputAmount: amountNum,
      slippageBps,
      bestRoute,
      bestExecutableRoute,
      allRoutes: routes,
      comparedVenues: singleVenueCount,
      blendedEvaluation,
      gasOptimizationSummary: {
        selectedEstimatedGasSui: selectedGasMeta.estimatedGasSui,
        selectedHopCount: selectedGasMeta.hopCount,
        heaviestRouteGasSui: heaviestGasSui,
        estimatedGasSavingsPct,
        quickLowFeeWinner: selectedGasMeta.quickLowFeeDirect,
      },
      venueDiagnostics: diagnostics,
      comparedAt: Date.now(),
    };
  }

  /**
   * Composes a quoted spot route (single aggregator OR multi-venue blended split) directly
   * onto an existing Sui `Transaction`, consuming `withdrawnCoin` and returning `{ tx, outputCoin }`.
   * Reused identically by `executeSpotSwap` AND multi-leg `ptb-assembler.ts` atomic bundles!
   */
  async appendSpotSwapToTx(params: {
    tx: Transaction;
    route: SpotRouteQuote;
    withdrawnCoin: TransactionObjectArgument;
    walletAddress: string;
    slippageBps: number;
    grossInputBase?: bigint;
    inputSymbol?: string;
    inputDecimals?: number;
    notionalUsd?: number | null;
  }): Promise<{ tx: Transaction; outputCoin: TransactionObjectArgument; platformFee?: PlatformFeeReceipt }> {
    const appendVenue = this.deps.appendVenueSwapFn || appendAggregatorVenueSwapToTx;

    let feeResult: ReturnType<typeof appendSuiPlatformFeeSplit> | null = null;
    if (params.grossInputBase && params.grossInputBase > 0n) {
      const resolvedInputSymbol = params.inputSymbol || params.route.fromAsset;
      const resolvedInputDecimals = params.inputDecimals ?? 9;
      const inputUiAmount = Number(params.grossInputBase) / 10 ** resolvedInputDecimals;
      const resolvedNotionalUsd =
        params.notionalUsd ??
        (isUsdStableAssetSymbol(resolvedInputSymbol)
          ? inputUiAmount
          : isUsdStableAssetSymbol(params.route.toAsset) && params.route.estimatedOutput > 0
            ? params.route.estimatedOutput
            : estimateAssetNotionalUsdSync(resolvedInputSymbol, inputUiAmount));

      feeResult = appendSuiPlatformFeeSplit(params.tx, {
        coin: params.withdrawnCoin,
        grossRaw: params.grossInputBase,
        notionalUsd: resolvedNotionalUsd,
        fallbackTreasuryAddress: gasStationAddress,
        assetSymbol: resolvedInputSymbol,
        decimals: resolvedInputDecimals,
        service: 'spot_swap',
        reference: `${params.route.fromAsset}_${params.route.toAsset}:${params.route.protocol}`,
      });
    }

    if (params.route.protocol === 'blended' && params.route.blendedLegs?.length) {
      const legs = [...params.route.blendedLegs];
      if (legs.length < 2) {
        const only = legs[0];
        if (!only?.sdkPayload) {
          throw new Error('Blended split leg is missing SDK execution payload.');
        }
        const singleRes = await appendVenue({
          tx: params.tx,
          inputCoin: params.withdrawnCoin,
          sdkPayload: only.sdkPayload,
          slippageBps: params.slippageBps,
          walletAddress: params.walletAddress,
        });
        return { ...singleRes, ...(feeResult ? { platformFee: feeResult.receipt } : {}) };
      }

      // Order Aftermath leg(s) FIRST so Aftermath's immutable `tx` return preserves earlier
      // `splitCoins` command indices cleanly before Cetus/7K/Bluefin mutate `currentTx` in place.
      legs.sort((a, b) => {
        const aAf = a.sdkPayload?.kind === 'aftermath' ? 0 : 1;
        const bAf = b.sdkPayload?.kind === 'aftermath' ? 0 : 1;
        return aAf - bAf;
      });

      const netGrossBase = feeResult ? feeResult.netRaw : params.grossInputBase;
      const origGrossBase = params.grossInputBase;
      const splitAmounts = legs.slice(0, -1).map((l) => {
        const rawLeg = BigInt(l.inputAmountBase);
        const scaledLeg =
          feeResult && feeResult.collectedOnChain && origGrossBase && origGrossBase > 0n && netGrossBase
            ? (rawLeg * netGrossBase) / origGrossBase
            : rawLeg;
        return params.tx.pure.u64(scaledLeg > 0n ? scaledLeg : 1n);
      });
      const splitHandles = params.tx.splitCoins(params.withdrawnCoin, splitAmounts);

      const legInputCoins: TransactionObjectArgument[] = [];
      for (let i = 0; i < legs.length - 1; i++) {
        legInputCoins.push(splitHandles[i] as TransactionObjectArgument);
      }
      // Last leg consumes the exact remainder of withdrawnCoin (zero leftover dust)
      legInputCoins.push(params.withdrawnCoin);

      let currentTx = params.tx;
      const outputCoins: TransactionObjectArgument[] = [];
      for (let i = 0; i < legs.length; i++) {
        const leg = legs[i]!;
        if (!leg.sdkPayload) {
          throw new Error(`Blended leg "${leg.protocol}" is missing SDK swap payload.`);
        }
        const built = await appendVenue({
          tx: currentTx,
          inputCoin: legInputCoins[i]!,
          sdkPayload: leg.sdkPayload,
          slippageBps: params.slippageBps,
          walletAddress: params.walletAddress,
        });
        currentTx = built.tx;
        outputCoins.push(built.outputCoin);
      }

      if (outputCoins.length > 1) {
        currentTx.mergeCoins(outputCoins[0]!, outputCoins.slice(1));
      }
      return {
        tx: currentTx,
        outputCoin: outputCoins[0]!,
        ...(feeResult ? { platformFee: feeResult.receipt } : {}),
      };
    }

    if (!params.route.sdkPayload) {
      throw new Error(
        `Route for "${params.route.protocol}" does not contain a composable SDK swap payload.`
      );
    }

    const built = await appendVenue({
      tx: params.tx,
      inputCoin: params.withdrawnCoin,
      sdkPayload: params.route.sdkPayload,
      slippageBps: params.slippageBps,
      walletAddress: params.walletAddress,
    });
    return { ...built, ...(feeResult ? { platformFee: feeResult.receipt } : {}) };
  }

  /**
   * Executes an atomic best-route or blended spot swap from `IIdentityV2` Bag using BN254 Groth16
   * ZK withdrawal -> Cetus / Aftermath / 7K / Bluefin / Blended split / DeepBook V3 -> atomic
   * settlement of output coins back into `IIdentityV2` Bag.
   */
  async executeSpotSwap(params: {
    fromAsset: string;
    toAsset: string;
    amount?: number | string;
    amountInBaseUnits?: string | bigint;
    swapAll?: boolean;
    slippageBps?: number;
    preferredProtocol?: SpotProtocolId | string;
    allowBlendedSplit?: boolean;
    clientProof?: ClientProofSubmission;
  }): Promise<SpotSwapExecutionResult> {
    const preferred = normalizeSpotProtocolId(params.preferredProtocol);
    const wantsSwapAll =
      Boolean(params.swapAll) ||
      /^(?:all|max|entire|everything|100%)$/i.test(String(params.amount ?? '').trim());

    let effectiveAmount: number | string = params.amount ?? 0;
    let effectiveAmountBase: string | bigint | undefined = params.amountInBaseUnits;

    if (
      wantsSwapAll &&
      (effectiveAmountBase === undefined || effectiveAmountBase === null || String(effectiveAmountBase).trim() === '') &&
      !this.deps.executeAtomicAggregatorSwapFn &&
      !this.deps.executeDeepBookSwapFn
    ) {
      const liveBal = await resolveLiveVaultExactBalanceForAsset(params.fromAsset);
      if (liveBal.availableRaw <= 0n) {
        throw new Error(
          `INSUFFICIENT_IWALLET_BALANCE: Your iWallet currently holds 0 ${liveBal.symbol}, so there is no ${liveBal.symbol} balance to swap.`
        );
      }
      effectiveAmountBase = liveBal.availableRaw.toString();
      effectiveAmount = liveBal.amountHuman;
    }

    let quoted = await this.getBestSwapQuote({
      fromAsset: params.fromAsset,
      toAsset: params.toAsset,
      amount: effectiveAmount,
      ...(effectiveAmountBase !== undefined ? { amountInBaseUnits: effectiveAmountBase } : {}),
      slippageBps: params.slippageBps,
      preferredProtocol: preferred,
      allowBlendedSplit: params.allowBlendedSplit,
    });

    // Display-rounding dust clamp & actionable shortfall guard (before ZK intent / proof signing):
    // When a user or LLM passes a displayed rounded-up balance (e.g. `.toFixed(4)` / `.toFixed(6)`
    // like `41580.571963` vs actual `41580.5719627` LOFI — within <= 0.5% of live vault balance),
    // automatically clamp to exact `availableRaw` and re-quote so full-balance swaps never fail on dust.
    if (
      !params.clientProof &&
      !this.deps.executeAtomicAggregatorSwapFn &&
      !this.deps.executeDeepBookSwapFn
    ) {
      try {
        const liveBal = await resolveLiveVaultExactBalanceForAsset(quoted.fromToken.coinType);
        const requestedRaw = BigInt(quoted.bestRoute.inputAmountBase || '0');
        if (requestedRaw > liveBal.availableRaw) {
          if (liveBal.availableRaw <= 0n) {
            throw new Error(
              `INSUFFICIENT_IWALLET_BALANCE: Your iWallet currently holds 0 ${quoted.fromToken.symbol}, so there is no ${quoted.fromToken.symbol} balance to swap.`
            );
          }
          const overshoot = requestedRaw - liveBal.availableRaw;
          const pctTolerance = liveBal.availableRaw / 200n; // 0.5%
          const dustFloor = BigInt(Math.pow(10, Math.max(0, quoted.fromToken.decimals - 3)));
          const maxRoundingTolerance = pctTolerance > dustFloor ? pctTolerance : dustFloor;
          if (wantsSwapAll || overshoot <= maxRoundingTolerance) {
            quoted = await this.getBestSwapQuote({
              fromAsset: params.fromAsset,
              toAsset: params.toAsset,
              amount: liveBal.amountHuman,
              amountInBaseUnits: liveBal.availableRaw.toString(),
              slippageBps: params.slippageBps,
              preferredProtocol: preferred,
              allowBlendedSplit: params.allowBlendedSplit,
            });
          } else {
            const availFmt = liveBal.amountHuman.toLocaleString('en-US', {
              minimumFractionDigits: 2,
              maximumFractionDigits: 6,
            });
            const reqFmt = quoted.inputAmount.toLocaleString('en-US', {
              minimumFractionDigits: 2,
              maximumFractionDigits: 6,
            });
            throw new Error(
              `INSUFFICIENT_IWALLET_BALANCE: Your iWallet currently holds ${availFmt} ${quoted.fromToken.symbol}, which is below the ${reqFmt} ${quoted.fromToken.symbol} requested. Say "swap all my ${quoted.fromToken.symbol} to ${quoted.toToken.symbol}" to convert your full ${quoted.fromToken.symbol} balance.`
            );
          }
        }
      } catch (balErr) {
        if (
          balErr instanceof Error &&
          /INSUFFICIENT_IWALLET_BALANCE/i.test(balErr.message)
        ) {
          throw balErr;
        }
        // Non-balance lookup error (e.g. unit test without active vault): fall through to normal path
      }
    }

    // Pick winning route to execute on the active Sui network:
    // If user didn't force a mainnet-only protocol and an executable route exists on active network,
    // route cleanly onto the highest-output executable venue.
    let targetRoute = quoted.bestRoute;
    if (!targetRoute.executableOnActiveNetwork) {
      if (!preferred && quoted.bestExecutableRoute) {
        targetRoute = quoted.bestExecutableRoute;
      } else {
        const previewSummary = quoted.allRoutes
          .slice(0, 4)
          .map(
            (r) =>
              `${formatSpotProtocolLabel(r.protocol)}: ~${r.estimatedOutput.toFixed(4)} ${r.toAsset}`
          )
          .join(' | ');
        throw new Error(
          `TESTNET_VENUE_UNAVAILABLE: ${formatSpotProtocolLabel(targetRoute.protocol)} executes on Sui Mainnet (active SUI_NETWORK=${quoted.network}). Live Mainnet quotes for ${quoted.inputAmount} ${quoted.fromToken.symbol} -> ${quoted.toToken.symbol}: ${previewSummary}. Switch SUI_NETWORK=mainnet to execute atomically from your IIdentityV2 vault, or swap supported Testnet pairs via DeepBook V3.`
        );
      }
    }

    // 1. DeepBook V3 CLOB execution path (live on both Testnet & Mainnet)
    if (targetRoute.protocol === 'deepbook_v3') {
      const execFn = this.deps.executeDeepBookSwapFn || prepareOrExecuteDeepBookSwap;
      const dbResult: any = await execFn({
        fromAsset: quoted.fromToken.symbol,
        toAsset: quoted.toToken.symbol,
        amount: quoted.inputAmount,
        slippageBps: quoted.slippageBps,
        ...(params.clientProof ? { clientProof: params.clientProof } : {}),
      });

      if (dbResult?.status === 'REQUIRES_CLIENT_ZK_PROOF') {
        return {
          status: 'REQUIRES_CLIENT_ZK_PROOF',
          network: quoted.network,
          executedProtocol: 'deepbook_v3',
          backingAdapter: 'deepbook_v3_clob',
          executionStrategy: 'single_venue',
          fromAsset: quoted.fromToken.symbol,
          toAsset: quoted.toToken.symbol,
          fromCoinType: quoted.fromToken.coinType,
          toCoinType: quoted.toToken.coinType,
          inputAmount: quoted.inputAmount,
          estimatedOutput: targetRoute.estimatedOutput,
          minOutput: targetRoute.minOutput,
          effectivePrice: targetRoute.effectivePrice,
          priceImpactBps: targetRoute.priceImpactBps,
          feeBps: targetRoute.feeBps,
          slippageBps: quoted.slippageBps,
          routePath: targetRoute.routePath,
          subProtocols: targetRoute.subProtocols,
          venuesCompared: quoted.allRoutes.length,
          quotedBestProtocol: quoted.bestRoute.protocol,
          pendingZkIntent: dbResult.pendingZkIntent,
          raw: dbResult,
        };
      }

      const deepBookGross = Number(dbResult?.inputAmount ?? quoted.inputAmount);
      const deepBookOut = Number(dbResult?.estimatedOutput ?? targetRoute.estimatedOutput);
      const deepBookNotionalUsd = isUsdStableAssetSymbol(quoted.fromToken.symbol)
        ? deepBookGross
        : isUsdStableAssetSymbol(quoted.toToken.symbol) && deepBookOut > 0
          ? deepBookOut
          : await resolveAssetNotionalUsd({
              symbol: quoted.fromToken.symbol,
              amount: deepBookGross,
            });

      const deepBookFee = recordPlatformFeeEvent(
        buildPlatformFeeReceipt({
          chain: 'sui',
          environment: quoted.network,
          service: 'spot_swap',
          asset: quoted.fromToken.symbol,
          decimals: quoted.fromToken.decimals,
          grossAmount: deepBookGross,
          notionalUsd: deepBookNotionalUsd,
          treasuryAddress: gasStationAddress,
          collectedOnChain: Boolean(dbResult?.platformFee?.collectedOnChain ?? true),
          txDigest: dbResult?.digest ? String(dbResult.digest) : null,
          reference: `deepbook_v3:${quoted.fromToken.symbol}_${quoted.toToken.symbol}`,
        })
      );

      return {
        status: 'CONFIRMED',
        digest: dbResult?.digest ? String(dbResult.digest) : undefined,
        suiscanUrl:
          dbResult?.suiscanUrl ||
          (dbResult?.digest
            ? `https://suiscan.xyz/${quoted.network}/tx/${dbResult.digest}`
            : undefined),
        network: quoted.network,
        executedProtocol: 'deepbook_v3',
        backingAdapter: 'deepbook_v3_clob',
        executionStrategy: 'single_venue',
        fromAsset: dbResult?.fromAsset || quoted.fromToken.symbol,
        toAsset: dbResult?.toAsset || quoted.toToken.symbol,
        fromCoinType: quoted.fromToken.coinType,
        toCoinType: quoted.toToken.coinType,
        inputAmount: dbResult?.inputAmount ?? quoted.inputAmount,
        platformFee: deepBookFee,
        estimatedOutput: dbResult?.estimatedOutput ?? targetRoute.estimatedOutput,
        minOutput: dbResult?.minOutput ?? targetRoute.minOutput,
        effectivePrice: dbResult?.effectivePrice ?? targetRoute.effectivePrice,
        priceImpactBps: targetRoute.priceImpactBps,
        feeBps: targetRoute.feeBps,
        slippageBps: quoted.slippageBps,
        routePath: targetRoute.routePath,
        subProtocols: targetRoute.subProtocols,
        venuesCompared: quoted.allRoutes.length,
        quotedBestProtocol: quoted.bestRoute.protocol,
        identityId: dbResult?.identityId,
        agentName: dbResult?.agentName,
        poolKey: dbResult?.poolKey,
        poolAddress: dbResult?.poolAddress,
        balanceManagerId: dbResult?.balanceManagerId ?? null,
        raw: dbResult,
      };
    }

    // 2. Aggregator / Blended Split Atomic ZK-Vault PTB execution path
    //    (Cetus Aggregator, Aftermath Router, 7K Aggregator, Bluefin Spot, Blended Multi-Venue)
    if (this.deps.executeAtomicAggregatorSwapFn) {
      return this.deps.executeAtomicAggregatorSwapFn({
        route: targetRoute,
        quoted,
        slippageBps: quoted.slippageBps,
        clientProof: params.clientProof,
      });
    }

    const amountBaseUnits = BigInt(targetRoute.inputAmountBase);
    const agent = await resolveIWalletAgent();
    const isSuiInput = /^0x0*2::sui::SUI$/i.test(quoted.fromToken.coinType);
    const withdrawCoinType = toAggregatorCoinType(quoted.fromToken.coinType);
    const returnCoinType = toAggregatorCoinType(quoted.toToken.coinType);

    let effectiveClientProof = params.clientProof;
    const preSwapNotionalUsd = isUsdStableAssetSymbol(quoted.fromToken.symbol)
      ? quoted.inputAmount
      : isUsdStableAssetSymbol(quoted.toToken.symbol) && targetRoute.estimatedOutput > 0
        ? targetRoute.estimatedOutput
        : await resolveAssetNotionalUsd({
            symbol: quoted.fromToken.symbol,
            coinType: quoted.fromToken.coinType,
            amount: quoted.inputAmount,
          });

    if (!effectiveClientProof && getAgentCustodyMode(agent) === 'user-machine') {
      const localMachineProof = await tryProveIntentViaLocalMachineSigner({
        agentName: agent.name,
        asset: withdrawCoinType,
        amountInBaseUnits: amountBaseUnits,
        notionalUsdHint: preSwapNotionalUsd,
      });
      if (localMachineProof) {
        effectiveClientProof = localMachineProof;
      } else {
        const pendingRes: any = await prepareZkIntentForAction({
          action: 'spot_aggregator_swap',
          agentName: agent.name,
          asset: withdrawCoinType,
          amountInBaseUnits: amountBaseUnits,
          notionalUsdHint: preSwapNotionalUsd,
          actionPayload: {
            fromAsset: params.fromAsset,
            toAsset: params.toAsset,
            fromCoinType: quoted.fromToken.coinType,
            toCoinType: quoted.toToken.coinType,
            amount: quoted.inputAmount,
            amountInBaseUnits: amountBaseUnits.toString(),
            slippageBps: quoted.slippageBps,
            preferredProtocol: preferred || targetRoute.protocol,
            allowBlendedSplit: params.allowBlendedSplit !== false,
            quotedProtocol: targetRoute.protocol,
            estimatedOutput: targetRoute.estimatedOutput,
          },
        });
        return {
          status: 'REQUIRES_CLIENT_ZK_PROOF',
          network: quoted.network,
          executedProtocol: targetRoute.protocol,
          backingAdapter: targetRoute.backingAdapter,
          executionStrategy: targetRoute.executionStrategy,
          fromAsset: quoted.fromToken.symbol,
          toAsset: quoted.toToken.symbol,
          fromCoinType: quoted.fromToken.coinType,
          toCoinType: quoted.toToken.coinType,
          inputAmount: quoted.inputAmount,
          estimatedOutput: targetRoute.estimatedOutput,
          minOutput: targetRoute.minOutput,
          effectivePrice: targetRoute.effectivePrice,
          priceImpactBps: targetRoute.priceImpactBps,
          feeBps: targetRoute.feeBps,
          slippageBps: quoted.slippageBps,
          routePath: targetRoute.routePath,
          subProtocols: targetRoute.subProtocols,
          ...(targetRoute.blendedLegs
            ? {
                blendedLegs: targetRoute.blendedLegs.map(
                  ({ sdkPayload: _ignored, ...rest }) => rest
                ),
              }
            : {}),
          blendedImprovementBps: targetRoute.blendedImprovementBps,
          venuesCompared: quoted.allRoutes.length,
          quotedBestProtocol: quoted.bestRoute.protocol,
          pendingZkIntent: pendingRes.pendingZkIntent,
          raw: pendingRes,
        };
      }
    }

    // Build candidate fallback list if user did not lock a single venue
    const executableCandidates = preferred
      ? [targetRoute]
      : [
          targetRoute,
          ...quoted.allRoutes.filter(
            (r) =>
              r !== targetRoute &&
              r.executableOnActiveNetwork &&
              r.protocol !== 'deepbook_v3' &&
              (Boolean(r.sdkPayload) || Boolean(r.blendedLegs?.length))
          ),
        ];

    const lockTarget = agent.identity_id || '';
    return withVaultMutationLock(lockTarget, async () => {
      let lastBuildError: Error | null = null;
      let chosenRoute: SpotRouteQuote | null = null;
      let builtTx: Transaction | null = null;
      let swapPlatformFee: PlatformFeeReceipt | undefined;
      let zkIdentityId = '';
      let zkAgentName = agent.name;
      let zkOwnerAddress = agent.owner_address || null;
      let zkAuthorizedGmail = agent.authorized_gmail || null;
      let recommendedBudgetMist: bigint | undefined;

      const swapNotionalUsd =
        preSwapNotionalUsd ??
        (isUsdStableAssetSymbol(quoted.fromToken.symbol)
          ? quoted.inputAmount
          : isUsdStableAssetSymbol(quoted.toToken.symbol) && quoted.bestRoute.estimatedOutput > 0
            ? quoted.bestRoute.estimatedOutput
            : await resolveAssetNotionalUsd({
                symbol: quoted.fromToken.symbol,
                coinType: quoted.fromToken.coinType,
                amount: quoted.inputAmount,
              }));

      for (const candidate of executableCandidates) {
        try {
          const tx = new Transaction();
          const zkRes = effectiveClientProof
            ? await assembleIWalletZkWithdrawalWithClientProof(tx, {
                asset: withdrawCoinType,
                amountInBaseUnits: amountBaseUnits,
                notionalUsdHint: swapNotionalUsd,
                deferUnstage: isSuiInput,
                ...effectiveClientProof,
              })
            : await buildIWalletZkWithdrawalInTx(tx, {
                asset: withdrawCoinType,
                amountInBaseUnits: amountBaseUnits,
                notionalUsdHint: swapNotionalUsd,
                deferUnstage: isSuiInput,
              });

          const swapped = await this.appendSpotSwapToTx({
            tx,
            route: candidate,
            withdrawnCoin: zkRes.withdrawnCoin,
            walletAddress: gasStationAddress,
            slippageBps: quoted.slippageBps,
            grossInputBase: amountBaseUnits,
            inputSymbol: quoted.fromToken.symbol,
            inputDecimals: quoted.fromToken.decimals,
            notionalUsd: swapNotionalUsd,
          });
          swapPlatformFee = swapped.platformFee;

          const finalTx = swapped.tx;
          appendReturnCoinToVaultAddress(
            finalTx,
            zkRes.identityId,
            returnCoinType,
            swapped.outputCoin as any,
            IWALLET_PACKAGE_ID
          );

          const traceDetail =
            candidate.protocol === 'blended' && candidate.blendedLegs
              ? candidate.blendedLegs.map((l) => `${l.weightPct}%${l.protocol}`).join('+')
              : `${quoted.fromToken.symbol}_${quoted.toToken.symbol}`;
          attachIWalletTraceLink(finalTx, zkRes.identityId, candidate.protocol, 'swap', traceDetail);

          const gasReimb = await tryAppendVaultGasReimbursementToTx(finalTx, {
            agentName: zkRes.agent.name,
            identityId: zkRes.identityId,
            reservedSuiMist: isSuiInput ? amountBaseUnits : 0n,
            alreadyStagedSuiInTx: isSuiInput,
            stagedSuiBagKey: zkRes.resolvedBagKey,
            actionLabel: 'spot_aggregator_swap',
          });

          chosenRoute = candidate;
          builtTx = finalTx;
          zkIdentityId = zkRes.identityId;
          zkAgentName = zkRes.agent.name;
          zkOwnerAddress = zkRes.agent.owner_address || null;
          zkAuthorizedGmail = zkRes.agent.authorized_gmail || null;
          recommendedBudgetMist = gasReimb.recommendedBudgetMist;
          break;
        } catch (err) {
          lastBuildError = err instanceof Error ? err : new Error(String(err));
          // If a client proof was already tied to a specific nonce we can still retry PTB assembly
          // with the next venue because nothing has been broadcast on-chain yet!
        }
      }

      if (!builtTx || !chosenRoute) {
        throw lastBuildError || new Error('Failed to assemble atomic spot aggregator PTB.');
      }

      const result = await sponsorAndSignTransaction(builtTx, {
        include: { effects: true, events: true, objectTypes: true },
        ...(recommendedBudgetMist ? { gasBudgetMist: recommendedBudgetMist } : {}),
      });
      if (result.$kind === 'FailedTransaction') {
        throw new Error(
          `${formatSpotProtocolLabel(chosenRoute.protocol)} swap failed on-chain: ${
            result.FailedTransaction.status.error?.message || 'Unknown error'
          }`
        );
      }
      await gasStationClient.waitForTransaction({ result });

      const digest = result.Transaction.digest;
      const suiscanUrl = `https://suiscan.xyz/${quoted.network}/tx/${digest}`;
      const sanitizedBlendedLegs = chosenRoute.blendedLegs?.map(
        ({ sdkPayload: _ignored, ...rest }) => rest
      );
      const venueLabel =
        chosenRoute.protocol === 'blended' && sanitizedBlendedLegs
          ? sanitizedBlendedLegs
              .map((l) => `${l.weightPct}% ${formatSpotProtocolLabel(l.protocol)}`)
              .join(' + ')
          : formatSpotProtocolLabel(chosenRoute.protocol);

      const swapCaller = currentUser();
      await recordVaultTransaction({
        txDigest: digest,
        identityId: zkIdentityId,
        userAddress: zkOwnerAddress || swapCaller?.address || null,
        userGmail: zkAuthorizedGmail || swapCaller?.gmail || null,
        protocol: chosenRoute.protocol,
        action: 'swap',
        category: 'trade',
        direction: 'SWAP',
        assetSymbol: quoted.fromToken.symbol,
        coinType: quoted.fromToken.coinType,
        amountRaw: amountBaseUnits,
        amountFormatted: `${quoted.inputAmount} ${quoted.fromToken.symbol}`,
        secondaryAssetSymbol: quoted.toToken.symbol,
        secondaryCoinType: quoted.toToken.coinType,
        secondaryAmountFormatted: `${chosenRoute.estimatedOutput} ${quoted.toToken.symbol}`,
        counterpartyAddress: null,
        summary: `Swapped ${quoted.inputAmount} ${quoted.fromToken.symbol} -> ~${chosenRoute.estimatedOutput} ${quoted.toToken.symbol} via ${venueLabel}`,
        metadata: {
          executedProtocol: chosenRoute.protocol,
          backingAdapter: chosenRoute.backingAdapter || null,
          executionStrategy: chosenRoute.executionStrategy,
          effectivePrice: chosenRoute.effectivePrice,
          priceImpactBps: chosenRoute.priceImpactBps,
          feeBps: chosenRoute.feeBps,
          slippageBps: quoted.slippageBps,
          routePath: chosenRoute.routePath,
          subProtocols: chosenRoute.subProtocols,
          blendedLegs: sanitizedBlendedLegs || null,
          blendedImprovementBps: chosenRoute.blendedImprovementBps ?? null,
          venuesCompared: quoted.allRoutes.length,
        },
      });

      const finalizedSwapFee = swapPlatformFee
        ? recordPlatformFeeEvent(swapPlatformFee, { txDigest: digest })
        : recordPlatformFeeEvent(
            buildPlatformFeeReceipt({
              chain: 'sui',
              environment: quoted.network,
              service: 'spot_swap',
              asset: quoted.fromToken.symbol,
              decimals: quoted.fromToken.decimals,
              grossAmount: quoted.inputAmount,
              notionalUsd: swapNotionalUsd,
              treasuryAddress: gasStationAddress,
              collectedOnChain: false,
              txDigest: digest,
              reference: `${chosenRoute.protocol}:${quoted.fromToken.symbol}_${quoted.toToken.symbol}`,
            })
          );

      return {
        status: 'CONFIRMED',
        digest,
        suiscanUrl,
        network: quoted.network,
        executedProtocol: chosenRoute.protocol,
        backingAdapter: chosenRoute.backingAdapter,
        executionStrategy: chosenRoute.executionStrategy,
        fromAsset: quoted.fromToken.symbol,
        toAsset: quoted.toToken.symbol,
        fromCoinType: quoted.fromToken.coinType,
        toCoinType: quoted.toToken.coinType,
        inputAmount: quoted.inputAmount,
        estimatedOutput: chosenRoute.estimatedOutput,
        minOutput: chosenRoute.minOutput,
        effectivePrice: chosenRoute.effectivePrice,
        priceImpactBps: chosenRoute.priceImpactBps,
        feeBps: chosenRoute.feeBps,
        slippageBps: quoted.slippageBps,
        routePath: chosenRoute.routePath,
        subProtocols: chosenRoute.subProtocols,
        ...(sanitizedBlendedLegs ? { blendedLegs: sanitizedBlendedLegs } : {}),
        blendedImprovementBps: chosenRoute.blendedImprovementBps,
        venuesCompared: quoted.allRoutes.length,
        quotedBestProtocol: quoted.bestRoute.protocol,
        identityId: zkIdentityId,
        agentName: zkAgentName,
        platformFee: finalizedSwapFee,
      };
    });
  }

  /**
   * Places an on-chain CLOB limit order directly on DeepBook V3 funded from `IIdentityV2`.
   */
  async placeLimitOrder(params: {
    poolKey?: string;
    baseAsset?: string;
    quoteAsset?: string;
    side: 'BUY' | 'SELL';
    price: number | string;
    quantity: number | string;
    orderType?: string;
    expirationMs?: number;
    payWithDeep?: boolean;
  }) {
    return prepareOrExecuteDeepBookLimitOrder(params);
  }
}

export const spotProtocolRouterSingleton = new SpotProtocolRouterService();
