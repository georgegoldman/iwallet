import crypto from 'node:crypto';
import type { AgentExecutionContext } from '../auth/user-context.js';
import type { MarketScanSummary, UserVaultPortfolioSummary } from '../market-research/market-data.js';
import type { PendingVoiceAction } from '../orchestrator/agent-delta.js';

export type SharedMemoryObservationKind =
  | 'wallet'
  | 'market_scan'
  | 'forecast'
  | 'execution'
  | 'continuity';

export interface SharedMemoryObservation {
  readonly id: string;
  readonly agent: string;
  readonly kind: SharedMemoryObservationKind;
  readonly summary: string;
  readonly recordedAt: string;
  readonly data?: Readonly<Record<string, unknown>>;
}

export interface SharedMemoryForecastSummary {
  readonly asset: string;
  readonly horizon: string;
  readonly spotPriceUsd: number;
  readonly directionalBias: string;
  readonly confidenceScore: number;
  readonly observedMarketSignals: ReadonlyArray<string>;
  readonly executiveSummary: string;
}

export interface SharedMemorySolanaContext {
  readonly vaultOwner?: string | null;
  readonly vaultPda?: string | null;
  readonly lastToken?: string | null;
  readonly lastVerdict?: string | null;
  readonly lastSummary?: string | null;
}

export interface SharedMemoryExecutionStepMeta {
  readonly version: number;
  readonly versionTag: string;
  readonly authorAgent: string;
  readonly summary: string;
  readonly timestamp: string;
  readonly stateHash: string;
}

export interface SharedMemoryLineageSummary {
  readonly version: number;
  readonly versionTag: string;
  readonly previousVersion: number | null;
  readonly authorAgent: string;
  readonly stateHash: string;
  readonly lineage: ReadonlyArray<string>;
}

/**
 * Immutable versioned state snapshot passed down the Orchestrator -> Worker execution stack.
 * Every agent consumes a frozen `v_k` snapshot, never mutates it, and returns a new frozen `v_{k+1}`
 * snapshot linking back to `previousState: v_k`.
 */
export interface ImmutableSharedMemoryState {
  readonly schema: 'iwallet.shared_memory.v1';
  readonly sessionId: string;
  readonly userId: string;
  readonly version: number;
  readonly versionTag: string;
  readonly previousVersion: number | null;
  readonly previousState: ImmutableSharedMemoryState | null;
  readonly createdAt: string;
  readonly authorAgent: string;
  readonly stateHash: string;
  readonly walletSnapshot: Readonly<UserVaultPortfolioSummary> | null;
  readonly marketScan: Readonly<MarketScanSummary> | null;
  readonly latestForecast: Readonly<SharedMemoryForecastSummary> | null;
  readonly solanaContext?: Readonly<SharedMemorySolanaContext> | null;
  readonly observations: ReadonlyArray<Readonly<SharedMemoryObservation>>;
  readonly executionStack: ReadonlyArray<Readonly<SharedMemoryExecutionStepMeta>>;
  readonly suiIdentityVersion?: string | null;
  readonly pendingAction?: Readonly<PendingVoiceAction> | null;
  readonly lastTxDigest?: string | null;
}

export interface AdvanceSharedMemoryInput {
  authorAgent: string;
  summary: string;
  walletSnapshot?: UserVaultPortfolioSummary | null;
  marketScan?: MarketScanSummary | null;
  latestForecast?: SharedMemoryForecastSummary | null;
  solanaContext?: SharedMemorySolanaContext | null;
  suiIdentityVersion?: string | null;
  pendingAction?: PendingVoiceAction | null;
  lastTxDigest?: string | null;
  observations?: ReadonlyArray<{
    kind: SharedMemoryObservationKind;
    summary: string;
    data?: Record<string, unknown>;
  }>;
}

const MAX_OBSERVATIONS = 12;
const MAX_EXECUTION_STACK = 24;

function cloneAndFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    const cloned = value.map((item) => cloneAndFreeze(item));
    return Object.freeze(cloned) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (entry !== undefined) {
      out[key] = cloneAndFreeze(entry);
    }
  }
  return Object.freeze(out) as T;
}

function computeSharedMemoryHash(payload: {
  sessionId: string;
  version: number;
  previousVersion: number | null;
  previousHash: string | null;
  authorAgent: string;
  walletSnapshot: unknown;
  marketScan: unknown;
  latestForecast: unknown;
  solanaContext?: unknown;
  observations: unknown;
}): string {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(payload))
    .digest('hex')
    .slice(0, 16);
}

/**
 * Initializes the root `v1` immutable memory snapshot held by the Gemini Live Orchestrator.
 */
export function createInitialSharedMemory(
  ctx: Pick<AgentExecutionContext, 'userId' | 'sessionId'>,
  authorAgent = 'gemini-orchestrator',
  opts?: { suiIdentityVersion?: string | null }
): ImmutableSharedMemoryState {
  const createdAt = new Date().toISOString();
  const cleanAuthor = String(authorAgent || 'gemini-orchestrator').trim().slice(0, 64);
  const stateHash = computeSharedMemoryHash({
    sessionId: ctx.sessionId,
    version: 1,
    previousVersion: null,
    previousHash: null,
    authorAgent: cleanAuthor,
    walletSnapshot: null,
    marketScan: null,
    latestForecast: null,
    observations: [],
  });

  const executionStack: ReadonlyArray<Readonly<SharedMemoryExecutionStepMeta>> = Object.freeze([
    Object.freeze({
      version: 1,
      versionTag: 'v1',
      authorAgent: cleanAuthor,
      summary: 'Initialized orchestrator shared memory',
      timestamp: createdAt,
      stateHash,
    }),
  ]);

  return Object.freeze({
    schema: 'iwallet.shared_memory.v1',
    sessionId: String(ctx.sessionId || 'session'),
    userId: String(ctx.userId || 'anonymous'),
    version: 1,
    versionTag: 'v1',
    previousVersion: null,
    previousState: null,
    createdAt,
    authorAgent: cleanAuthor,
    stateHash,
    walletSnapshot: null,
    marketScan: null,
    latestForecast: null,
    solanaContext: null,
    observations: Object.freeze([]),
    executionStack,
    suiIdentityVersion: opts?.suiIdentityVersion ?? null,
    pendingAction: null,
    lastTxDigest: null,
  });
}

/**
 * Produces a new deeply frozen `v_{n+1}` memory state referencing `prev` via `previousState`
 * without mutating `prev` or any prior snapshot on the stack.
 */
export function advanceSharedMemory(
  prev: ImmutableSharedMemoryState,
  update: AdvanceSharedMemoryInput
): ImmutableSharedMemoryState {
  const version = prev.version + 1;
  const versionTag = `v${version}`;
  const createdAt = new Date().toISOString();
  const cleanAuthor = String(update.authorAgent || 'worker-agent').trim().slice(0, 64);
  const cleanSummary = String(update.summary || 'Updated shared state')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);

  const walletSnapshot =
    update.walletSnapshot !== undefined
      ? update.walletSnapshot
        ? cloneAndFreeze(update.walletSnapshot)
        : null
      : prev.walletSnapshot;

  const marketScan =
    update.marketScan !== undefined
      ? update.marketScan
        ? cloneAndFreeze(update.marketScan)
        : null
      : prev.marketScan;

  const latestForecast =
    update.latestForecast !== undefined
      ? update.latestForecast
        ? cloneAndFreeze(update.latestForecast)
        : null
      : prev.latestForecast;

  const solanaContext =
    update.solanaContext !== undefined
      ? update.solanaContext
        ? cloneAndFreeze({
            vaultOwner: update.solanaContext.vaultOwner ?? prev.solanaContext?.vaultOwner ?? null,
            vaultPda: update.solanaContext.vaultPda ?? prev.solanaContext?.vaultPda ?? null,
            lastToken: update.solanaContext.lastToken ?? prev.solanaContext?.lastToken ?? null,
            lastVerdict: update.solanaContext.lastVerdict ?? prev.solanaContext?.lastVerdict ?? null,
            lastSummary: update.solanaContext.lastSummary
              ? update.solanaContext.lastSummary.replace(/\s+/g, ' ').trim().slice(0, 140)
              : (prev.solanaContext?.lastSummary ?? null),
          })
        : null
      : (prev.solanaContext ?? null);

  const newObs: Array<Readonly<SharedMemoryObservation>> = (update.observations || [])
    .filter((o) => o && typeof o.summary === 'string' && o.summary.trim().length > 0)
    .map((o, idx) =>
      cloneAndFreeze({
        id: `${versionTag}-${idx + 1}`,
        agent: cleanAuthor,
        kind: o.kind,
        summary: o.summary.replace(/\s+/g, ' ').trim().slice(0, 180),
        recordedAt: createdAt,
        ...(o.data ? { data: o.data } : {}),
      })
    );

  const observations = Object.freeze(
    [...prev.observations, ...newObs].slice(-MAX_OBSERVATIONS)
  );

  const stateHash = computeSharedMemoryHash({
    sessionId: prev.sessionId,
    version,
    previousVersion: prev.version,
    previousHash: prev.stateHash,
    authorAgent: cleanAuthor,
    walletSnapshot,
    marketScan,
    latestForecast,
    solanaContext,
    observations,
  });

  const stepMeta: Readonly<SharedMemoryExecutionStepMeta> = Object.freeze({
    version,
    versionTag,
    authorAgent: cleanAuthor,
    summary: cleanSummary,
    timestamp: createdAt,
    stateHash,
  });

  const executionStack = Object.freeze(
    [...prev.executionStack, stepMeta].slice(-MAX_EXECUTION_STACK)
  );

  const suiIdentityVersion =
    update.suiIdentityVersion !== undefined
      ? update.suiIdentityVersion
      : (prev.suiIdentityVersion ?? null);
  const pendingAction =
    update.pendingAction !== undefined
      ? update.pendingAction
        ? cloneAndFreeze(update.pendingAction)
        : null
      : (prev.pendingAction ?? null);
  const lastTxDigest =
    update.lastTxDigest !== undefined ? update.lastTxDigest : (prev.lastTxDigest ?? null);

  return Object.freeze({
    schema: 'iwallet.shared_memory.v1',
    sessionId: prev.sessionId,
    userId: prev.userId,
    version,
    versionTag,
    previousVersion: prev.version,
    previousState: prev,
    createdAt,
    authorAgent: cleanAuthor,
    stateHash,
    walletSnapshot,
    marketScan,
    latestForecast,
    solanaContext,
    observations,
    executionStack,
    suiIdentityVersion,
    pendingAction,
    lastTxDigest,
  });
}

/**
 * Walks backwards through the immutable `previousState` pointer chain to inspect or restore `targetVersion`.
 */
export function rollbackSharedMemory(
  state: ImmutableSharedMemoryState | null | undefined,
  targetVersion: number
): ImmutableSharedMemoryState | null {
  let cursor: ImmutableSharedMemoryState | null = state ?? null;
  while (cursor) {
    if (cursor.version === targetVersion) {
      return cursor;
    }
    cursor = cursor.previousState;
  }
  return null;
}

/**
 * Compact wire-safe summary of the version chain (`v1:orchestrator -> v2:wallet -> v3:research`)
 * suitable for WebSocket frames, MCP tool receipts, and UI telemetry without serializing `previousState`.
 */
export function summarizeSharedMemoryLineage(
  state: ImmutableSharedMemoryState
): SharedMemoryLineageSummary {
  return Object.freeze({
    version: state.version,
    versionTag: state.versionTag,
    previousVersion: state.previousVersion,
    authorAgent: state.authorAgent,
    stateHash: state.stateHash,
    lineage: Object.freeze(state.executionStack.map((step) => `${step.versionTag}:${step.authorAgent}`)),
  });
}

/**
 * Context-Engineered projection of shared memory state suitable for mounting inside `<context>`.
 * Pass `{ includeWalletSnapshot: false }` for LLM prompts so cached balances are never injected.
 */
export function projectSharedMemoryContextSlice(
  state?: ImmutableSharedMemoryState | null,
  opts?: { includeWalletSnapshot?: boolean }
): Record<string, unknown> | null {
  if (!state) return null;
  const includeWallet = opts?.includeWalletSnapshot !== false;
  const recentObservations = (
    includeWallet ? state.observations : state.observations.filter((o) => o.kind !== 'wallet')
  ).slice(-4);
  return {
    versionTag: state.versionTag,
    previousVersion: state.previousVersion,
    stateHash: state.stateHash,
    lineage: state.executionStack.slice(-5).map((s) => `${s.versionTag}:${s.authorAgent}`),
    ...(includeWallet && state.walletSnapshot ? { walletSnapshot: state.walletSnapshot } : {}),
    ...(state.marketScan
      ? {
          marketScan: {
            leadAsset: state.marketScan.leadAsset,
            macroRegime: state.marketScan.macroRegime,
            suiChainTvlUsd: state.marketScan.suiChainTvlUsd,
            topSymbols: state.marketScan.candidates.slice(0, 3).map((c) => c.symbol),
          },
        }
      : {}),
    ...(state.latestForecast
      ? {
          latestForecast: {
            asset: state.latestForecast.asset,
            horizon: state.latestForecast.horizon,
            spotPriceUsd: state.latestForecast.spotPriceUsd,
            directionalBias: state.latestForecast.directionalBias,
            confidenceScore: state.latestForecast.confidenceScore,
          },
        }
      : {}),
    ...(state.solanaContext
      ? {
          solanaContext: {
            ...(state.solanaContext.vaultOwner ? { vaultOwner: state.solanaContext.vaultOwner } : {}),
            ...(state.solanaContext.vaultPda ? { vaultPda: state.solanaContext.vaultPda } : {}),
            ...(state.solanaContext.lastToken ? { lastToken: state.solanaContext.lastToken } : {}),
            ...(state.solanaContext.lastVerdict ? { lastVerdict: state.solanaContext.lastVerdict } : {}),
            ...(state.solanaContext.lastSummary ? { lastSummary: state.solanaContext.lastSummary } : {}),
          },
        }
      : {}),
    ...(recentObservations.length > 0
      ? {
          recentObservations: recentObservations.map((o) => ({
            agent: o.agent,
            kind: o.kind,
            summary: o.summary,
          })),
        }
      : {}),
  };
}
