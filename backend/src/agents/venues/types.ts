import type { AgentId } from '../../mcp/tools/types.js';

export interface SwapPair {
  from: string;
  to: string;
  /** Optional set of launched bonding-curve symbols (upper-cased, without $) known to the caller. */
  knownCurveSymbols?: ReadonlySet<string>;
}

export interface SwapRequest {
  fromAsset: string;
  toAsset: string;
  amount: number;
  /** Optional exact integer base units (avoids JS float64/display rounding drift on swap-all). */
  amountInBaseUnits?: string;
  /** True when the user asked to swap 100% / all / max of their held vault balance of `fromAsset`. */
  swapAll?: boolean;
  slippageBps?: number;
  /** Optional explicit venue override requested by the user (e.g. "on DeepBook"). */
  preferredVenue?: AgentId;
  /** Optional explicit minimum received amount requested by the user. */
  minReceived?: number;
  /** Optional pool key hint (e.g. SUI_DBUSDC). */
  poolKey?: string;
  /** Optional known launched bonding-curve symbols for sync pair detection. */
  knownCurveSymbols?: ReadonlySet<string>;
  /** Optional bridge assets for future atomic multi-hop planning (validated against allowlist). */
  bridgeAssets?: string[];
}

export interface VenueQuote {
  venueId: AgentId;
  fromAsset: string;
  toAsset: string;
  inputAmount: number;
  /** Estimated output in `toAsset` units after venue fee and price impact. */
  outAmount: number;
  /** Minimum output enforced on-chain given slippageBps. */
  minOut: number;
  /** Venue fee in basis points. */
  feeBps: number;
  /** Estimated price impact in basis points. */
  priceImpactBps: number;
  /** Estimated gas / extra-step overhead expressed in `toAsset` units (for comparable scoring). */
  estimatedGasCostInOutAsset: number;
  /** Extra transaction steps beyond direct swap (e.g. BalanceManager deposit/withdraw). */
  extraSteps?: number;
  /** Unix ms timestamp after which the quote should be treated as stale. */
  expiresAt: number;
  /** Venue-specific route metadata (poolKey, executionMode, tunnelObjectId, etc.). */
  route: Record<string, unknown>;
}

export interface VenueSwapResult {
  ok: boolean;
  venueId: AgentId;
  digest?: string;
  /** Realised output amount in `toAsset` units (used to update venue health / slippage learning). */
  realisedOutAmount?: number;
  status?: string;
  summary: string;
  raw?: unknown;
  errorCode?: string;
  errorMessage?: string;
  /** Whether the failure is eligible for automatic fallback to the next-best venue. */
  retryable?: boolean;
}

/**
 * Placeholder contract for Phase 3 cross-agent atomic PTB assembly.
 * Phase 3 refactors commit builders to emit composable fragments onto a shared Transaction.
 */
export interface PtbFragment {
  kind: 'swap' | 'transfer' | 'limit_order' | 'curve' | 'stage';
  agentId: AgentId;
  description: string;
  inputAsset: string;
  inputAmountBaseUnits: string;
  outputAsset?: string;
  minOutputBaseUnits?: string;
  meta?: Record<string, unknown>;
}

export interface VenueDescriptor {
  id: AgentId;
  kind: 'venue';
  label: string;
  supports(pair: SwapPair): boolean;
  /** Optional live quote provider (wired in orchestrator Phase 2; undefined in static Phase 0 descriptors). */
  quote?: (req: SwapRequest, signal?: AbortSignal) => Promise<VenueQuote>;
  /** Optional swap executor (F-class, Risk-Guard-gated, wired in orchestrator Phase 2). */
  swap?: (req: SwapRequest, quote?: VenueQuote, signal?: AbortSignal) => Promise<VenueSwapResult>;
  /** Phase 3 PTB hook. */
  buildSwapFragment?: (req: SwapRequest, quote?: VenueQuote) => PtbFragment;
}

export interface VenueHealthSnapshot {
  venueId: AgentId;
  sampleCount: number;
  consecutiveFailures: number;
  circuitOpen: boolean;
  circuitOpenUntil: number | null;
  /** Rolling average negative slippage ratio (0 = matches quote, 0.05 = 5% worse than quoted). */
  avgNegativeSlippageRatio: number;
  /** Composite risk penalty in basis points applied during route scoring. */
  riskPenaltyBps: number;
}
