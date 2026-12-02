import crypto from 'node:crypto';
import {
  advanceSharedMemory,
  createInitialSharedMemory,
  type ImmutableSharedMemoryState,
} from '../agent/shared-memory.js';
import { sb } from '../supabase.js';
import type { AgentDelta, PendingVoiceAction } from './agent-delta.js';

export interface VersionedStateRow {
  readonly scopeKey: string;
  readonly identityId: string | null;
  readonly memVersion: number;
  readonly suiIdentityVersion: string | null;
  readonly stateHash: string;
  readonly previousHash: string | null;
  readonly authorAgent: string;
  readonly summary: string;
  readonly txDigest: string | null;
  readonly state: ImmutableSharedMemoryState;
  readonly pendingAction: PendingVoiceAction | null;
  readonly createdAt: string;
}

export class StateCasConflictError extends Error {
  readonly code = 'STATE_CAS_CONFLICT' as const;
  readonly scopeKey: string;
  readonly expectedVersion: number;
  readonly actualVersion: number;

  constructor(scopeKey: string, expectedVersion: number, actualVersion: number) {
    super(
      `CAS conflict on state store "${scopeKey}": expected mem_version=${expectedVersion}, actual=${actualVersion}`
    );
    this.name = 'StateCasConflictError';
    this.scopeKey = scopeKey;
    this.expectedVersion = expectedVersion;
    this.actualVersion = actualVersion;
  }
}

export interface StateStoreOptions {
  /** Disable Supabase persistence (e.g. deterministic unit tests). */
  inMemoryOnly?: boolean;
  /** Clock provider for deterministic TTL verification. */
  now?: () => number;
}

function isTestProcess(): boolean {
  return Boolean(process.env.NODE_TEST_CONTEXT) || process.env.IWALLET_DISABLE_TEST_DB_WRITES === '1';
}

function normalizeScopeKey(scopeKey: string): string {
  return String(scopeKey || 'default').trim().toLowerCase();
}

/**
 * Layer 2 Append-Only Versioned State Store (Single-Writer Optimistic Concurrency / CAS).
 *
 * Architectural invariants:
 * 1. Workers are purely functional and NEVER write to this store.
 * 2. Only the Orchestrator calls `commitDelta` / `commitPendingAction` / `resolvePendingAction`.
 * 3. Every transition verifies `expectedMemVersion === latest.memVersion` (both in-memory and
 *    via unique `(scope_key, mem_version)` constraint in Postgres `orchestrator_state_versions`),
 *    throwing `StateCasConflictError` on stale writes.
 * 4. Every on-chain settlement binds `suiIdentityVersion` (`v42 -> v43`) and `txDigest` to `State_v(N+1)`.
 */
export class OrchestratorStateStore {
  private readonly historyByScope = new Map<string, VersionedStateRow[]>();
  private readonly inMemoryOnly: boolean;
  private readonly now: () => number;

  constructor(opts: StateStoreOptions = {}) {
    this.inMemoryOnly = opts.inMemoryOnly ?? isTestProcess();
    this.now = opts.now ?? (() => Date.now());
  }

  private expirePendingIfNeeded(
    pending: PendingVoiceAction | null | undefined
  ): PendingVoiceAction | null {
    if (!pending) return null;
    if (pending.status === 'pending' && this.now() >= pending.expiresAtMs) {
      return Object.freeze({ ...pending, status: 'expired' as const });
    }
    return pending;
  }

  async loadOrInit(params: {
    scopeKey: string;
    userId: string;
    sessionId: string;
    identityId?: string | null;
    suiIdentityVersion?: string | null;
  }): Promise<VersionedStateRow> {
    const scope = normalizeScopeKey(params.scopeKey);
    const existing = this.historyByScope.get(scope);
    if (existing && existing.length > 0) {
      const latest = existing[existing.length - 1]!;
      const checkedPending = this.expirePendingIfNeeded(latest.pendingAction);
      if (checkedPending !== latest.pendingAction) {
        return Object.freeze({ ...latest, pendingAction: checkedPending });
      }
      return latest;
    }

    if (!this.inMemoryOnly) {
      try {
        const { data } = await sb
          .from('orchestrator_state_versions')
          .select('*')
          .eq('scope_key', scope)
          .order('mem_version', { ascending: false })
          .limit(1);
        const row = Array.isArray(data) ? data[0] : null;
        if (row && row.state_json) {
          const restored: VersionedStateRow = Object.freeze({
            scopeKey: scope,
            identityId: row.identity_id || params.identityId || null,
            memVersion: Number(row.mem_version),
            suiIdentityVersion: row.sui_identity_version || params.suiIdentityVersion || null,
            stateHash: String(row.state_hash),
            previousHash: row.previous_hash || null,
            authorAgent: String(row.author_agent || 'orchestrator'),
            summary: String(row.summary || 'Restored state'),
            txDigest: row.tx_digest || null,
            state: Object.freeze(row.state_json as ImmutableSharedMemoryState),
            pendingAction: this.expirePendingIfNeeded(row.pending_action_json || null),
            createdAt: String(row.created_at || new Date().toISOString()),
          });
          this.historyByScope.set(scope, [restored]);
          return restored;
        }
      } catch {
        // Fallback cleanly to fresh v1 if table not yet migrated
      }
    }

    const rootState = createInitialSharedMemory(
      { userId: params.userId, sessionId: params.sessionId },
      'orchestrator',
      { suiIdentityVersion: params.suiIdentityVersion ?? null }
    );
    const rootRow: VersionedStateRow = Object.freeze({
      scopeKey: scope,
      identityId: params.identityId || null,
      memVersion: rootState.version,
      suiIdentityVersion: params.suiIdentityVersion ?? null,
      stateHash: rootState.stateHash,
      previousHash: null,
      authorAgent: 'orchestrator',
      summary: 'Initialized State_v1',
      txDigest: null,
      state: rootState,
      pendingAction: null,
      createdAt: rootState.createdAt,
    });
    this.historyByScope.set(scope, [rootRow]);
    await this.persistRowCas(rootRow);
    return rootRow;
  }

  getLatest(scopeKey: string): VersionedStateRow | null {
    const scope = normalizeScopeKey(scopeKey);
    const rows = this.historyByScope.get(scope);
    if (!rows || rows.length === 0) return null;
    const latest = rows[rows.length - 1]!;
    const checked = this.expirePendingIfNeeded(latest.pendingAction);
    return checked !== latest.pendingAction ? Object.freeze({ ...latest, pendingAction: checked }) : latest;
  }

  getHistory(scopeKey: string): ReadonlyArray<VersionedStateRow> {
    return Object.freeze([...(this.historyByScope.get(normalizeScopeKey(scopeKey)) || [])]);
  }

  /**
   * Single-writer CAS transition: atomically appends `State_v(N+1)` ONLY if the current
   * latest version matches `expectedMemVersion`.
   */
  async commitDelta(params: {
    scopeKey: string;
    expectedMemVersion: number;
    delta: AgentDelta;
    identityId?: string | null;
    pendingAction?: PendingVoiceAction | null;
  }): Promise<VersionedStateRow> {
    const scope = normalizeScopeKey(params.scopeKey);
    const rows = this.historyByScope.get(scope);
    if (!rows || rows.length === 0) {
      throw new StateCasConflictError(scope, params.expectedMemVersion, 0);
    }
    const latest = rows[rows.length - 1]!;
    if (latest.memVersion !== params.expectedMemVersion) {
      throw new StateCasConflictError(scope, params.expectedMemVersion, latest.memVersion);
    }

    const nextSuiVersion =
      params.delta.settlement?.newSuiIdentityVersion ??
      params.delta.baseSuiIdentityVersion ??
      latest.suiIdentityVersion;
    const nextDigest = params.delta.settlement?.digest ?? latest.txDigest;
    const nextPending =
      params.pendingAction !== undefined
        ? params.pendingAction
        : params.delta.preparedPtb?.requiresVoiceConfirmation
          ? Object.freeze({
              actionId: `act_${crypto.randomUUID().slice(0, 10)}`,
              ptbHash: params.delta.preparedPtb.ptbHash,
              worker: params.delta.worker,
              specialist: params.delta.specialist,
              capability: params.delta.capability,
              speakableQuote: params.delta.speakableQuote || params.delta.summary,
              summary: params.delta.summary,
              legs: Object.freeze([...params.delta.preparedPtb.legs]),
              createdAtMs: this.now(),
              expiresAtMs: this.now() + Math.max(5_000, params.delta.preparedPtb.ttlMs),
              status: 'pending' as const,
            })
          : this.expirePendingIfNeeded(latest.pendingAction);

    const nextState = advanceSharedMemory(latest.state, {
      authorAgent: `orchestrator<-${params.delta.worker}:${params.delta.specialist}`,
      summary: params.delta.summary,
      ...(params.delta.walletSnapshotPatch !== undefined
        ? { walletSnapshot: params.delta.walletSnapshotPatch }
        : {}),
      observations: params.delta.observations,
      suiIdentityVersion: nextSuiVersion,
      pendingAction: nextPending,
      lastTxDigest: nextDigest,
    });

    const nextRow: VersionedStateRow = Object.freeze({
      scopeKey: scope,
      identityId: params.identityId ?? latest.identityId,
      memVersion: nextState.version,
      suiIdentityVersion: nextSuiVersion,
      stateHash: nextState.stateHash,
      previousHash: latest.stateHash,
      authorAgent: nextState.authorAgent,
      summary: params.delta.summary,
      txDigest: nextDigest,
      state: nextState,
      pendingAction: nextPending,
      createdAt: nextState.createdAt,
    });

    await this.persistRowCas(nextRow);
    rows.push(nextRow);
    return nextRow;
  }

  /**
   * Resolves a Voice Confirmation Gate (`pending_action`) via CAS transition.
   */
  async resolvePendingAction(params: {
    scopeKey: string;
    expectedMemVersion: number;
    decision: 'confirmed' | 'cancelled';
    expectedPtbHash?: string;
  }): Promise<{ row: VersionedStateRow; action: PendingVoiceAction }> {
    const scope = normalizeScopeKey(params.scopeKey);
    const latest = this.getLatest(scope);
    if (!latest) {
      throw new StateCasConflictError(scope, params.expectedMemVersion, 0);
    }
    if (latest.memVersion !== params.expectedMemVersion) {
      throw new StateCasConflictError(scope, params.expectedMemVersion, latest.memVersion);
    }
    const pending = this.expirePendingIfNeeded(latest.pendingAction);
    if (!pending || pending.status !== 'pending') {
      throw new Error(
        pending?.status === 'expired'
          ? 'VOICE_GATE_EXPIRED: The pending action quote expired before confirmation. Please re-quote.'
          : 'NO_PENDING_ACTION: No active pending action awaiting confirmation.'
      );
    }
    if (params.expectedPtbHash && pending.ptbHash !== params.expectedPtbHash) {
      throw new Error(
        `PTB_HASH_MISMATCH: Pending action hash ${pending.ptbHash} does not match ${params.expectedPtbHash}.`
      );
    }

    const resolvedAction: PendingVoiceAction = Object.freeze({
      ...pending,
      status: params.decision,
    });

    const nextState = advanceSharedMemory(latest.state, {
      authorAgent: 'orchestrator:voice-gate',
      summary: `Voice confirmation gate ${params.decision}: ${pending.summary}`,
      observations: [
        {
          kind: 'execution',
          summary: `Pending action ${pending.actionId} (${pending.ptbHash.slice(0, 8)}) ${params.decision}`,
        },
      ],
      suiIdentityVersion: latest.suiIdentityVersion,
      pendingAction: resolvedAction,
      lastTxDigest: latest.txDigest,
    });

    const nextRow: VersionedStateRow = Object.freeze({
      scopeKey: scope,
      identityId: latest.identityId,
      memVersion: nextState.version,
      suiIdentityVersion: latest.suiIdentityVersion,
      stateHash: nextState.stateHash,
      previousHash: latest.stateHash,
      authorAgent: nextState.authorAgent,
      summary: `Voice gate ${params.decision}`,
      txDigest: latest.txDigest,
      state: nextState,
      pendingAction: resolvedAction,
      createdAt: nextState.createdAt,
    });

    await this.persistRowCas(nextRow);
    this.historyByScope.get(scope)!.push(nextRow);
    return { row: nextRow, action: resolvedAction };
  }

  private async persistRowCas(row: VersionedStateRow): Promise<void> {
    if (this.inMemoryOnly) return;
    try {
      // Strip recursive previousState pointer before JSON serialization
      const wireState = {
        ...row.state,
        previousState: null,
      };
      const { error } = await sb.from('orchestrator_state_versions').insert({
        scope_key: row.scopeKey,
        identity_id: row.identityId,
        mem_version: row.memVersion,
        sui_identity_version: row.suiIdentityVersion,
        state_hash: row.stateHash,
        previous_hash: row.previousHash,
        author_agent: row.authorAgent,
        summary: row.summary,
        tx_digest: row.txDigest,
        state_json: wireState,
        pending_action_json: row.pendingAction,
      });
      if (error && String(error.code) === '23505') {
        throw new StateCasConflictError(row.scopeKey, row.memVersion - 1, row.memVersion);
      }
    } catch (err) {
      if (err instanceof StateCasConflictError) throw err;
      // Non-fatal if Supabase table is not yet migrated in local dev
    }
  }
}

export const orchestratorStateStoreSingleton = new OrchestratorStateStore();
