import type { AgentId } from '../../mcp/tools/types.js';
import type {
  SwapRequest,
  VenueDescriptor,
  VenueHealthSnapshot,
  VenueQuote,
  VenueSwapResult,
} from '../venues/types.js';

export const ALLOWED_BRIDGE_ASSETS: ReadonlySet<string> = new Set(['SUI', 'USDC', 'DBUSDC']);

export interface RouteCandidateScore {
  venueId: AgentId;
  quote: VenueQuote;
  netOutput: number;
  gasCost: number;
  riskPenalty: number;
  riskPenaltyBps: number;
  score: number;
  extraSteps: number;
}

export interface RouteFailureRecord {
  venueId: AgentId;
  reason: string;
  retryable: boolean;
}

export interface BlendedRouteProposal {
  /** Participating venue AgentIds combined into 1 atomic PTB (e.g. ['cetus', 'bluefin']). */
  participatingVenues: AgentId[];
  /** Combined net output quote across the blended split legs. */
  quote: VenueQuote;
  /** Expected basis points gained over the best single venue. */
  improvementBps: number;
  /** Executes the single atomic multi-venue blended PTB. */
  execute: (signal?: AbortSignal) => Promise<VenueSwapResult>;
}

export interface RouteDecision {
  status: 'executed' | 'blocked' | 'no_route' | 'failed';
  fromAsset: string;
  toAsset: string;
  amount: number;
  /** True when only one candidate existed and we skipped parallel comparison quoting. */
  singleCandidateFastPath: boolean;
  /** True when execution used an atomic cross-venue blended split across multiple venue agents. */
  blendedExecution?: boolean;
  /** Participating venue AgentIds when `blendedExecution` is true. */
  blendedVenues?: AgentId[];
  candidates: RouteCandidateScore[];
  skippedVenues: Array<{ venueId: AgentId; reason: string }>;
  attempts: RouteFailureRecord[];
  winnerVenueId?: AgentId;
  winningQuote?: VenueQuote;
  execution?: VenueSwapResult;
  /** One-line post-execution explanation ("Swapped 5 SUI to 4.82 DBUSDC on DeepBook, best of 2 venues"). */
  summary: string;
  blockedReason?: string;
  decidedAt: number;
}

export interface RouteRiskGuardInput {
  fromAsset: string;
  toAsset: string;
  amount: number;
  venueId: AgentId;
  minOut?: number;
}

export interface RouteRiskGuardDecision {
  allowed: boolean;
  reason?: string;
  code?: 'EXCEEDS_POLICY_BUDGET' | 'POLICY_BLOCKED' | 'DISALLOWED_BRIDGE_ASSET' | 'INVALID_VENUE';
}

export interface RoutePlannerOptions {
  /** Per-venue quote timeout in ms (default 1500 ms). */
  quoteTimeoutMs?: number;
  /** Maximum automatic fallbacks after the first venue fails (default 2). */
  maxFallbacks?: number;
  /** Consecutive failures required to open a venue's circuit breaker (default 3). */
  circuitFailureThreshold?: number;
  /** Cooldown window in ms before a tripped circuit breaker half-opens (default 60_000 ms). */
  circuitCooldownMs?: number;
  /** Rolling sample window size per venue (default 20). */
  healthWindowSize?: number;
  /** Clock function for deterministic testing. */
  now?: () => number;
  /** Deterministic Risk Guard hook called on input amount before executing any swap. */
  riskGuard?: (input: RouteRiskGuardInput) => Promise<RouteRiskGuardDecision> | RouteRiskGuardDecision;
  /** Allowlist of bridge assets for future atomic multi-hop routing. */
  allowedBridgeAssets?: ReadonlySet<string>;
  /**
   * Optional cross-venue blended split evaluator called ONLY when the user did NOT lock an
   * exclusive `preferredVenue` and >=2 venues returned executable quotes.
   */
  evaluateBlendedRoute?: (
    req: SwapRequest,
    ranked: readonly RouteCandidateScore[],
    signal?: AbortSignal
  ) => Promise<BlendedRouteProposal | null>;
}

interface VenueHealthState {
  slippageRatios: number[];
  consecutiveFailures: number;
  circuitOpenUntil: number | null;
}

/**
 * Learns from swap outcomes (realised vs quoted output + consecutive failures) per venue.
 * Venues that repeatedly slip or fail lose score and trip a circuit breaker until cooldown expires.
 */
export class VenueHealthTracker {
  private readonly states = new Map<AgentId, VenueHealthState>();
  private readonly failureThreshold: number;
  private readonly cooldownMs: number;
  private readonly windowSize: number;
  private readonly now: () => number;

  constructor(opts?: {
    failureThreshold?: number;
    cooldownMs?: number;
    windowSize?: number;
    now?: () => number;
  }) {
    this.failureThreshold = opts?.failureThreshold ?? 3;
    this.cooldownMs = opts?.cooldownMs ?? 60_000;
    this.windowSize = opts?.windowSize ?? 20;
    this.now = opts?.now ?? (() => Date.now());
  }

  private getOrCreate(venueId: AgentId): VenueHealthState {
    let state = this.states.get(venueId);
    if (!state) {
      state = { slippageRatios: [], consecutiveFailures: 0, circuitOpenUntil: null };
      this.states.set(venueId, state);
    }
    return state;
  }

  isCircuitOpen(venueId: AgentId): boolean {
    const state = this.states.get(venueId);
    if (!state || state.circuitOpenUntil === null) return false;
    if (this.now() >= state.circuitOpenUntil) {
      // Half-open recovery: allow probing again
      state.circuitOpenUntil = null;
      state.consecutiveFailures = 0;
      return false;
    }
    return true;
  }

  recordSuccess(venueId: AgentId, quotedOut?: number, realisedOut?: number): void {
    const state = this.getOrCreate(venueId);
    state.consecutiveFailures = 0;
    state.circuitOpenUntil = null;
    if (
      typeof quotedOut === 'number' &&
      quotedOut > 0 &&
      typeof realisedOut === 'number' &&
      realisedOut >= 0
    ) {
      const negativeSlippage = Math.max(0, (quotedOut - realisedOut) / quotedOut);
      state.slippageRatios.push(negativeSlippage);
      if (state.slippageRatios.length > this.windowSize) {
        state.slippageRatios.shift();
      }
    }
  }

  recordFailure(venueId: AgentId): void {
    const state = this.getOrCreate(venueId);
    state.consecutiveFailures += 1;
    if (state.consecutiveFailures >= this.failureThreshold) {
      state.circuitOpenUntil = this.now() + this.cooldownMs;
    }
  }

  snapshot(venueId: AgentId): VenueHealthSnapshot {
    const state = this.states.get(venueId);
    const circuitOpen = this.isCircuitOpen(venueId);
    if (!state) {
      return {
        venueId,
        sampleCount: 0,
        consecutiveFailures: 0,
        circuitOpen: false,
        circuitOpenUntil: null,
        avgNegativeSlippageRatio: 0,
        riskPenaltyBps: 0,
      };
    }
    const avgNeg =
      state.slippageRatios.length > 0
        ? state.slippageRatios.reduce((a, b) => a + b, 0) / state.slippageRatios.length
        : 0;
    // Risk penalty in bps: realized negative slippage (100% weight) + 50 bps per recent failure
    const slippageBps = Math.round(avgNeg * 10_000);
    const failureBps = state.consecutiveFailures * 50;
    return {
      venueId,
      sampleCount: state.slippageRatios.length,
      consecutiveFailures: state.consecutiveFailures,
      circuitOpen,
      circuitOpenUntil: circuitOpen ? state.circuitOpenUntil : null,
      avgNegativeSlippageRatio: avgNeg,
      riskPenaltyBps: slippageBps + failureBps,
    };
  }
}

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<T> {
  if (signal?.aborted) {
    throw new Error('Aborted');
  }
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Quote timed out after ${timeoutMs}ms`)), timeoutMs);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (val) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

export interface RoutePlannerProgressEvent {
  stageId: string;
  status: 'running' | 'done' | 'error';
  label: string;
  cancellable?: boolean;
}

export interface RoutePlanAndExecuteOptions {
  onProgress?: (event: RoutePlannerProgressEvent) => void;
  cancelWindow?: { ms: number; releaseSignal?: AbortSignal };
}

async function waitForRouteCancelWindow(
  ms: number,
  signal?: AbortSignal,
  releaseSignal?: AbortSignal
): Promise<void> {
  if (ms <= 0 || releaseSignal?.aborted) return;
  if (signal?.aborted) {
    const err = new Error('Swap cancelled by user');
    err.name = 'AbortError';
    throw err;
  }
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (cb: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      releaseSignal?.removeEventListener('abort', onRelease);
      cb();
    };
    const onAbort = () => {
      const err = new Error('Swap cancelled by user');
      err.name = 'AbortError';
      finish(() => reject(err));
    };
    const onRelease = () => finish(() => resolve());
    const timer = setTimeout(() => finish(() => resolve()), ms);
    signal?.addEventListener('abort', onAbort, { once: true });
    releaseSignal?.addEventListener('abort', onRelease, { once: true });
  });
}

function normalizeBridgeAsset(asset: string): string {
  return String(asset || '').trim().replace(/^\$/, '').toUpperCase();
}

/**
 * Wallet Agent's autonomous Route Planner.
 * Decides the best registered DEX venue automatically (without asking the user),
 * executes immediately subject to the deterministic Risk Guard safety envelope,
 * falls back automatically on venue error (up to 2 retries), and learns venue health.
 */
export class WalletRoutePlanner {
  private readonly venues: readonly VenueDescriptor[];
  readonly health: VenueHealthTracker;
  private readonly quoteTimeoutMs: number;
  private readonly maxFallbacks: number;
  private readonly now: () => number;
  private readonly riskGuard?: RoutePlannerOptions['riskGuard'];
  private readonly allowedBridgeAssets: ReadonlySet<string>;
  private readonly evaluateBlendedRoute?: RoutePlannerOptions['evaluateBlendedRoute'];

  constructor(venues: readonly VenueDescriptor[], opts: RoutePlannerOptions = {}) {
    this.venues = venues;
    this.quoteTimeoutMs = opts.quoteTimeoutMs ?? 1500;
    this.maxFallbacks = opts.maxFallbacks ?? 2;
    this.now = opts.now ?? (() => Date.now());
    this.riskGuard = opts.riskGuard;
    this.allowedBridgeAssets = opts.allowedBridgeAssets ?? ALLOWED_BRIDGE_ASSETS;
    this.evaluateBlendedRoute = opts.evaluateBlendedRoute;
    this.health = new VenueHealthTracker({
      failureThreshold: opts.circuitFailureThreshold,
      cooldownMs: opts.circuitCooldownMs,
      windowSize: opts.healthWindowSize,
      now: this.now,
    });
  }

  /**
   * Safety envelope: bridge assets for multi-hop must belong to the explicit allowlist.
   */
  validateBridgeAssets(bridgeAssets?: string[]): string | null {
    if (!bridgeAssets || bridgeAssets.length === 0) return null;
    for (const raw of bridgeAssets) {
      const sym = normalizeBridgeAsset(raw);
      if (!this.allowedBridgeAssets.has(sym)) {
        return `Bridge asset "${raw}" is outside the allowed bridge asset list (${Array.from(this.allowedBridgeAssets).join(', ')}).`;
      }
    }
    return null;
  }

  scoreQuote(quote: VenueQuote): RouteCandidateScore {
    const snap = this.health.snapshot(quote.venueId);
    const gasCost = Math.max(0, Number(quote.estimatedGasCostInOutAsset || 0));
    const netOutput = Math.max(0, Number(quote.outAmount || 0));
    const riskPenalty = netOutput * (snap.riskPenaltyBps / 10_000);
    const score = netOutput - gasCost - riskPenalty;
    return {
      venueId: quote.venueId,
      quote,
      netOutput,
      gasCost,
      riskPenalty,
      riskPenaltyBps: snap.riskPenaltyBps,
      score,
      extraSteps: quote.extraSteps ?? 0,
    };
  }

  private sortCandidates(candidates: RouteCandidateScore[]): RouteCandidateScore[] {
    return [...candidates].sort((a, b) => {
      if (Math.abs(b.score - a.score) > 1e-12) {
        return b.score - a.score;
      }
      // Tie-breaker: prefer fewer extra steps (e.g. no BalanceManager deposit/withdraw)
      return a.extraSteps - b.extraSteps;
    });
  }

  /**
   * Estimates the required `fromAsset` input amount to receive approximately `targetOutput` of
   * `toAsset` (e.g. "buy 1 SUI" using USDC). Probes reverse quote (`toAsset -> fromAsset`) first
   * and falls back to 1-unit forward quote inversion, applying a 1% slippage cushion.
   */
  async estimateInputForTargetOutput(
    params: {
      fromAsset: string;
      toAsset: string;
      targetOutput: number;
      preferredVenue?: AgentId;
      slippageBps?: number;
    },
    signal?: AbortSignal
  ): Promise<number | null> {
    if (!Number.isFinite(params.targetOutput) || params.targetOutput <= 0) return null;
    const round6 = (v: number) => Math.max(0.000001, Math.round(v * 1_000_000) / 1_000_000);
    const eligible = this.venues.filter(
      (v) =>
        (!params.preferredVenue || v.id === params.preferredVenue) &&
        typeof v.quote === 'function' &&
        !this.health.isCircuitOpen(v.id)
    );

    // 1. Reverse quote: how much `fromAsset` equals `targetOutput` of `toAsset`
    const reverseMatches = eligible.filter((v) =>
      v.supports({ from: params.toAsset, to: params.fromAsset })
    );
    if (reverseMatches.length > 0) {
      const revQuotes = await Promise.all(
        reverseMatches.map((v) =>
          withTimeout(
            v.quote!({
              fromAsset: params.toAsset,
              toAsset: params.fromAsset,
              amount: params.targetOutput,
              slippageBps: params.slippageBps,
              preferredVenue: params.preferredVenue,
            }),
            this.quoteTimeoutMs,
            signal
          ).catch(() => null)
        )
      );
      const validRev = revQuotes
        .filter((q): q is VenueQuote => Boolean(q && Number.isFinite(q.outAmount) && q.outAmount > 0))
        .sort((a, b) => b.outAmount - a.outAmount);
      if (validRev[0]) {
        return round6(validRev[0].outAmount * 1.01);
      }
    }

    // 2. Forward 1-unit inversion: 1 `fromAsset` -> X `toAsset` => need `targetOutput / X`
    const forwardMatches = eligible.filter((v) =>
      v.supports({ from: params.fromAsset, to: params.toAsset })
    );
    if (forwardMatches.length > 0) {
      const fwdQuotes = await Promise.all(
        forwardMatches.map((v) =>
          withTimeout(
            v.quote!({
              fromAsset: params.fromAsset,
              toAsset: params.toAsset,
              amount: 1,
              slippageBps: params.slippageBps,
              preferredVenue: params.preferredVenue,
            }),
            this.quoteTimeoutMs,
            signal
          ).catch(() => null)
        )
      );
      const validFwd = fwdQuotes
        .filter((q): q is VenueQuote => Boolean(q && Number.isFinite(q.outAmount) && q.outAmount > 0))
        .sort((a, b) => b.outAmount - a.outAmount);
      if (validFwd[0]) {
        return round6((params.targetOutput / validFwd[0].outAmount) * 1.01);
      }
    }

    return null;
  }

  async planAndExecute(
    req: SwapRequest,
    signal?: AbortSignal,
    opts?: RoutePlanAndExecuteOptions
  ): Promise<RouteDecision> {
    const decidedAt = this.now();
    const skippedVenues: Array<{ venueId: AgentId; reason: string }> = [];
    const attempts: RouteFailureRecord[] = [];
    const emitProgress = opts?.onProgress;

    const runCancelWindowIfNeeded = async () => {
      const cw = opts?.cancelWindow;
      if (!cw || cw.ms <= 0) return;
      const secs = Math.max(1, Math.round(cw.ms / 1000));
      emitProgress?.({
        stageId: 'cancel_window:wallet_swap',
        status: 'running',
        label: `I'm swapping ${req.amount} ${req.fromAsset} to ${req.toAsset} in ${secs} seconds — say stop to cancel.`,
        cancellable: true,
      });
      await waitForRouteCancelWindow(cw.ms, signal, cw.releaseSignal);
      emitProgress?.({
        stageId: 'cancel_window:wallet_swap',
        status: 'done',
        label: 'Proceeding with swap',
      });
    };

    // 1. Bridge-asset allowlist check (safety envelope)
    const bridgeErr = this.validateBridgeAssets(req.bridgeAssets);
    if (bridgeErr) {
      return {
        status: 'blocked',
        fromAsset: req.fromAsset,
        toAsset: req.toAsset,
        amount: req.amount,
        singleCandidateFastPath: false,
        candidates: [],
        skippedVenues,
        attempts,
        blockedReason: bridgeErr,
        summary: `Swap blocked: ${bridgeErr}`,
        decidedAt,
      };
    }

    // 2. Enumerate supporting registered venues
    const pair = {
      from: req.fromAsset,
      to: req.toAsset,
      knownCurveSymbols: req.knownCurveSymbols,
    };

    let supporting: VenueDescriptor[];
    if (req.preferredVenue) {
      const explicit = this.venues.find((v) => v.id === req.preferredVenue);
      if (!explicit) {
        const msg = `Requested venue "${req.preferredVenue}" is not registered.`;
        return {
          status: 'blocked',
          fromAsset: req.fromAsset,
          toAsset: req.toAsset,
          amount: req.amount,
          singleCandidateFastPath: false,
          candidates: [],
          skippedVenues,
          attempts,
          blockedReason: msg,
          summary: msg,
          decidedAt,
        };
      }
      if (!explicit.supports(pair)) {
        const msg = `${explicit.label} does not support ${req.fromAsset} -> ${req.toAsset}.`;
        return {
          status: 'no_route',
          fromAsset: req.fromAsset,
          toAsset: req.toAsset,
          amount: req.amount,
          singleCandidateFastPath: false,
          candidates: [],
          skippedVenues,
          attempts,
          summary: msg,
          decidedAt,
        };
      }
      supporting = [explicit];
    } else {
      supporting = this.venues.filter((v) => v.supports(pair));
    }

    if (supporting.length === 0) {
      return {
        status: 'no_route',
        fromAsset: req.fromAsset,
        toAsset: req.toAsset,
        amount: req.amount,
        singleCandidateFastPath: false,
        candidates: [],
        skippedVenues,
        attempts,
        summary: `No registered swap venue supports ${req.fromAsset} to ${req.toAsset}.`,
        decidedAt,
      };
    }

    // Filter out circuit-broken venues (unless explicitly preferred by user)
    const eligible: VenueDescriptor[] = [];
    for (const v of supporting) {
      if (!req.preferredVenue && this.health.isCircuitOpen(v.id)) {
        skippedVenues.push({ venueId: v.id, reason: 'circuit_open' });
        continue;
      }
      eligible.push(v);
    }

    if (eligible.length === 0) {
      return {
        status: 'failed',
        fromAsset: req.fromAsset,
        toAsset: req.toAsset,
        amount: req.amount,
        singleCandidateFastPath: false,
        candidates: [],
        skippedVenues,
        attempts,
        summary: `All supporting venues for ${req.fromAsset} to ${req.toAsset} are temporarily paused after repeated failures.`,
        decidedAt,
      };
    }

    // 3. Single-candidate fast path: zero extra quote calls when only one venue supports the pair
    // (unless user specified a minReceived constraint that requires quoting first).
    const canFastPath = eligible.length === 1 && typeof req.minReceived !== 'number';
    if (canFastPath) {
      const venue = eligible[0]!;
      if (this.riskGuard) {
        const guard = await this.riskGuard({
          fromAsset: req.fromAsset,
          toAsset: req.toAsset,
          amount: req.amount,
          venueId: venue.id,
        });
        if (!guard.allowed) {
          return {
            status: 'blocked',
            fromAsset: req.fromAsset,
            toAsset: req.toAsset,
            amount: req.amount,
            singleCandidateFastPath: true,
            candidates: [],
            skippedVenues,
            attempts,
            blockedReason: guard.reason || guard.code || 'Blocked by Risk Guard',
            summary: guard.reason || 'Swap paused by spending policy guardrail.',
            decidedAt,
          };
        }
      }
      if (!venue.swap) {
        return {
          status: 'failed',
          fromAsset: req.fromAsset,
          toAsset: req.toAsset,
          amount: req.amount,
          singleCandidateFastPath: true,
          candidates: [],
          skippedVenues,
          attempts,
          summary: `Venue ${venue.label} has no swap executor wired.`,
          decidedAt,
        };
      }
      await runCancelWindowIfNeeded();
      emitProgress?.({
        stageId: 'route_execute',
        status: 'running',
        label: `I'm preparing your ${req.amount} ${req.fromAsset} to ${req.toAsset} swap on ${venue.label}.`,
      });
      const exec = await venue.swap(req, undefined, signal);
      if (exec.ok) {
        emitProgress?.({
          stageId: 'route_execute',
          status: 'done',
          label: `Swap prepared on ${venue.label}`,
        });
        this.health.recordSuccess(venue.id);
        return {
          status: 'executed',
          fromAsset: req.fromAsset,
          toAsset: req.toAsset,
          amount: req.amount,
          singleCandidateFastPath: true,
          candidates: [],
          skippedVenues,
          attempts,
          winnerVenueId: venue.id,
          execution: exec,
          summary:
            exec.summary ||
            `Swapped ${req.amount} ${req.fromAsset} to ${req.toAsset} on ${venue.label}.`,
          decidedAt,
        };
      }
      emitProgress?.({
        stageId: 'route_execute',
        status: 'error',
        label: `Swap issue on ${venue.label}`,
      });
      this.health.recordFailure(venue.id);
      attempts.push({
        venueId: venue.id,
        reason: exec.errorMessage || exec.summary || 'Swap failed',
        retryable: Boolean(exec.retryable),
      });
      return {
        status: 'failed',
        fromAsset: req.fromAsset,
        toAsset: req.toAsset,
        amount: req.amount,
        singleCandidateFastPath: true,
        candidates: [],
        skippedVenues,
        attempts,
        execution: exec,
        summary: exec.errorMessage || exec.summary || `Swap failed on ${venue.label}.`,
        decidedAt,
      };
    }

    // 4. Parallel quoting across all eligible venues (1.5s per-venue timeout)
    emitProgress?.({
      stageId: 'route_quote',
      status: 'running',
      label: `I'm comparing live swap quotes for ${req.amount} ${req.fromAsset} to ${req.toAsset} on Sui.`,
    });
    const quoteResults = await Promise.all(
      eligible.map(async (venue) => {
        if (!venue.quote) {
          return { venue, error: 'quote_unwired' as const, quote: null as VenueQuote | null };
        }
        try {
          const quote = await withTimeout(
            venue.quote(req, signal),
            this.quoteTimeoutMs,
            signal
          );
          if (!quote || !(quote.outAmount > 0)) {
            return { venue, error: 'zero_liquidity' as const, quote: null as VenueQuote | null };
          }
          if (typeof req.minReceived === 'number' && quote.outAmount < req.minReceived) {
            return {
              venue,
              error: `below_min_received (${quote.outAmount} < ${req.minReceived})`,
              quote: null as VenueQuote | null,
            };
          }
          return { venue, error: null, quote };
        } catch (err) {
          return {
            venue,
            error: err instanceof Error ? err.message : String(err),
            quote: null as VenueQuote | null,
          };
        }
      })
    );
    emitProgress?.({
      stageId: 'route_quote',
      status: 'done',
      label: 'Compared Sui swap quotes',
    });

    const scored: RouteCandidateScore[] = [];
    for (const r of quoteResults) {
      if (r.error || !r.quote) {
        skippedVenues.push({ venueId: r.venue.id, reason: r.error || 'no_quote' });
      } else {
        scored.push(this.scoreQuote(r.quote));
      }
    }

    const ranked = this.sortCandidates(scored);
    if (ranked.length === 0) {
      const hasMainnetOnlySkip = skippedVenues.some((s) => /mainnet-only|not executable on active testnet/i.test(s.reason));
      const deepBookDry = skippedVenues.some(
        (s) => s.venueId === 'deepbook' && /zero_liquidity|no fillable|no resting/i.test(s.reason)
      );
      const summary =
        hasMainnetOnlySkip && deepBookDry
          ? `DeepBook V3 Testnet currently has no fillable liquidity for ${req.amount} ${req.fromAsset} to ${req.toAsset}, and Cetus, Aftermath, 7K, and Bluefin execute on Sui Mainnet (you're on Testnet). You can ask for a live Mainnet quote, try a liquid Testnet pair like SUI to DEEP, or switch to Mainnet.`
          : hasMainnetOnlySkip
            ? `Cetus, Aftermath, 7K, and Bluefin Spot execute on Sui Mainnet, and no Testnet pool has fillable liquidity for ${req.amount} ${req.fromAsset} to ${req.toAsset}. You can still request a live Mainnet quote or swap liquid Testnet pairs like SUI to DEEP.`
            : `No venue returned an executable quote for ${req.amount} ${req.fromAsset} to ${req.toAsset}.`;
      return {
        status: 'no_route',
        fromAsset: req.fromAsset,
        toAsset: req.toAsset,
        amount: req.amount,
        singleCandidateFastPath: false,
        candidates: [],
        skippedVenues,
        attempts,
        summary,
        decidedAt,
      };
    }

    // 5. Risk Guard check on the input amount (safety envelope — never bypassed regardless of route)
    const topCandidate = ranked[0]!;
    if (this.riskGuard) {
      const guard = await this.riskGuard({
        fromAsset: req.fromAsset,
        toAsset: req.toAsset,
        amount: req.amount,
        venueId: topCandidate.venueId,
        minOut: topCandidate.quote.minOut,
      });
      if (!guard.allowed) {
        return {
          status: 'blocked',
          fromAsset: req.fromAsset,
          toAsset: req.toAsset,
          amount: req.amount,
          singleCandidateFastPath: false,
          candidates: ranked,
          skippedVenues,
          attempts,
          blockedReason: guard.reason || guard.code || 'Blocked by Risk Guard',
          summary: guard.reason || 'Swap paused by spending policy guardrail.',
          decidedAt,
        };
      }
    }

    await runCancelWindowIfNeeded();

    // 5b. Cross-venue blended split execution (ONLY when user did NOT lock an exclusive preferredVenue
    // and >= 2 venues returned executable quotes). If splitting across multiple venue agents beats
    // the top single venue, execute it atomically in 1 PTB (falling back to top single venue on retryable error).
    if (!req.preferredVenue && this.evaluateBlendedRoute && ranked.length >= 2) {
      let proposal: BlendedRouteProposal | null = null;
      try {
        proposal = await withTimeout(
          this.evaluateBlendedRoute(req, ranked, signal),
          Math.max(this.quoteTimeoutMs, 3500),
          signal
        );
      } catch {
        proposal = null;
      }

      const meetsMin =
        proposal &&
        (typeof req.minReceived !== 'number' || proposal.quote.outAmount >= req.minReceived);
      if (
        proposal &&
        meetsMin &&
        proposal.quote.outAmount > topCandidate.quote.outAmount &&
        proposal.participatingVenues.length >= 2
      ) {
        emitProgress?.({
          stageId: 'route_execute_blended',
          status: 'running',
          label: `I'm executing a blended split swap for ${req.amount} ${req.fromAsset} to ${req.toAsset} across ${proposal.participatingVenues.join(' + ')}.`,
        });
        const blendedExec = await proposal.execute(signal);
        if (blendedExec.ok) {
          emitProgress?.({
            stageId: 'route_execute_blended',
            status: 'done',
            label: `Blended swap prepared across ${proposal.participatingVenues.join(' + ')}`,
          });
          for (const vid of proposal.participatingVenues) {
            this.health.recordSuccess(vid);
          }
          const realised =
            typeof blendedExec.realisedOutAmount === 'number'
              ? blendedExec.realisedOutAmount
              : proposal.quote.outAmount;
          return {
            status: 'executed',
            fromAsset: req.fromAsset,
            toAsset: req.toAsset,
            amount: req.amount,
            singleCandidateFastPath: false,
            blendedExecution: true,
            blendedVenues: proposal.participatingVenues,
            candidates: ranked,
            skippedVenues,
            attempts,
            winnerVenueId: proposal.participatingVenues[0],
            winningQuote: proposal.quote,
            execution: blendedExec,
            summary:
              blendedExec.summary ||
              `Swapped ${req.amount} ${req.fromAsset} to ${realised} ${req.toAsset} via blended split (${proposal.participatingVenues.join(' + ')}, +${proposal.improvementBps} bps vs best single venue).`,
            decidedAt,
          };
        }
        attempts.push({
          venueId: proposal.participatingVenues[0]!,
          reason: blendedExec.errorMessage || blendedExec.summary || 'Blended split failed',
          retryable: blendedExec.retryable !== false,
        });
        if (blendedExec.retryable === false) {
          return {
            status: 'failed',
            fromAsset: req.fromAsset,
            toAsset: req.toAsset,
            amount: req.amount,
            singleCandidateFastPath: false,
            blendedExecution: true,
            blendedVenues: proposal.participatingVenues,
            candidates: ranked,
            skippedVenues,
            attempts,
            execution: blendedExec,
            summary:
              blendedExec.errorMessage ||
              blendedExec.summary ||
              'Blended spot swap failed.',
            decidedAt,
          };
        }
      }
    }

    // 6. Execute best route with automatic fallback (up to maxFallbacks retries)
    const maxAttempts = 1 + this.maxFallbacks;
    const toTry = ranked.slice(0, maxAttempts);
    let lastExec: VenueSwapResult | undefined;

    for (let attemptIdx = 0; attemptIdx < toTry.length; attemptIdx += 1) {
      const cand = toTry[attemptIdx]!;
      const venue = eligible.find((v) => v.id === cand.venueId);
      if (!venue?.swap) {
        attempts.push({
          venueId: cand.venueId,
          reason: 'swap_unwired',
          retryable: true,
        });
        continue;
      }

      if (attemptIdx === 0) {
        emitProgress?.({
          stageId: 'route_execute',
          status: 'running',
          label: `I'm preparing your ${req.amount} ${req.fromAsset} to ${req.toAsset} swap on ${venue.label}.`,
        });
      } else {
        emitProgress?.({
          stageId: `route_fallback:${attemptIdx}`,
          status: 'running',
          label: "That route didn't go through — I'm trying the next best Sui route now.",
        });
      }

      const exec = await venue.swap(req, cand.quote, signal);
      lastExec = exec;
      if (exec.ok) {
        emitProgress?.({
          stageId: attemptIdx === 0 ? 'route_execute' : `route_fallback:${attemptIdx}`,
          status: 'done',
          label: `Swap prepared on ${venue.label}`,
        });
        this.health.recordSuccess(cand.venueId, cand.quote.outAmount, exec.realisedOutAmount);
        const realised =
          typeof exec.realisedOutAmount === 'number'
            ? exec.realisedOutAmount
            : cand.quote.outAmount;
        const suffix =
          ranked.length > 1 ? `, best of ${ranked.length} venues` : '';
        return {
          status: 'executed',
          fromAsset: req.fromAsset,
          toAsset: req.toAsset,
          amount: req.amount,
          singleCandidateFastPath: false,
          candidates: ranked,
          skippedVenues,
          attempts,
          winnerVenueId: cand.venueId,
          winningQuote: cand.quote,
          execution: exec,
          summary:
            exec.summary ||
            `Swapped ${req.amount} ${req.fromAsset} to ${realised} ${req.toAsset} on ${venue.label}${suffix}.`,
          decidedAt,
        };
      }

      this.health.recordFailure(cand.venueId);
      const retryable = exec.retryable !== false;
      attempts.push({
        venueId: cand.venueId,
        reason: exec.errorMessage || exec.summary || 'Swap execution failed',
        retryable,
      });

      if (!retryable) {
        break;
      }
    }

    return {
      status: 'failed',
      fromAsset: req.fromAsset,
      toAsset: req.toAsset,
      amount: req.amount,
      singleCandidateFastPath: false,
      candidates: ranked,
      skippedVenues,
      attempts,
      execution: lastExec,
      summary:
        lastExec?.errorMessage ||
        `Swap of ${req.amount} ${req.fromAsset} to ${req.toAsset} failed across ${attempts.length} venue attempt(s).`,
      decidedAt,
    };
  }
}
