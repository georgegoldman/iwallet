import crypto from 'node:crypto';
import type { AgentId } from '../mcp/tools/types.js';
import type { SharedMemoryObservationKind } from '../agent/shared-memory.js';
import type { UserVaultPortfolioSummary } from '../market-research/market-data.js';
import type { ResolvedEntity } from './types.js';

/**
 * Layer 3 Stateless Worker Domain grouping aligned with iWallet's 5-layer architecture.
 */
export type WorkerDomainId =
  | 'defi_trading'
  | 'yield_lp'
  | 'prediction'
  | 'launchpad_kiosk_wallet';

export function specialistToWorkerDomain(specialist: AgentId): WorkerDomainId {
  if (specialist === 'deepbook' || specialist === 'perps') return 'defi_trading';
  if (specialist === 'yield') return 'yield_lp';
  if (specialist === 'prediction') return 'prediction';
  return 'launchpad_kiosk_wallet';
}

export interface SuiObjectChangeSummary {
  readonly objectId: string;
  readonly objectType: string;
  readonly changeKind: 'created' | 'mutated' | 'deleted' | 'wrapped' | 'published' | 'other';
  readonly version?: string | null;
}

/**
 * Pending voice-gated action held in `State_vN` with a cryptographic PTB hash and TTL
 * until the user explicitly confirms, cancels, or modifies via Layer 1 Gemini Live.
 */
export interface PendingVoiceAction {
  readonly actionId: string;
  readonly ptbHash: string;
  readonly worker: WorkerDomainId;
  readonly specialist: AgentId;
  readonly capability: string;
  readonly speakableQuote: string;
  readonly summary: string;
  readonly legs: ReadonlyArray<Record<string, unknown>>;
  readonly createdAtMs: number;
  readonly expiresAtMs: number;
  readonly status: 'pending' | 'confirmed' | 'cancelled' | 'expired';
}

export interface AgentDeltaRiskCheck {
  readonly allowed: boolean;
  readonly code?: string;
  readonly reason?: string;
  readonly leverage?: number;
  readonly estimatedNotionalUsd?: number;
}

export interface AgentDeltaPreparedPtb {
  readonly ptbHash: string;
  readonly legs: ReadonlyArray<Record<string, unknown>>;
  readonly requiresVoiceConfirmation: boolean;
  readonly ttlMs: number;
}

export interface AgentDeltaSettlement {
  readonly digest: string;
  readonly suiscanUrl?: string;
  readonly newSuiIdentityVersion: string | null;
  readonly objectChanges: ReadonlyArray<SuiObjectChangeSummary>;
}

/**
 * Pure, immutable delta returned by every Layer 3 stateless worker agent:
 *   `(FrozenState_vN, Task) => AgentDelta`
 *
 * Workers NEVER write directly to the append-only state store. Only the Layer 2
 * Orchestrator validates and commits `AgentDelta` into `State_v(N+1)` using CAS.
 */
export interface AgentDelta {
  readonly deltaId: string;
  readonly worker: WorkerDomainId;
  readonly specialist: AgentId;
  readonly capability: string;
  readonly baseMemVersion: number;
  readonly baseSuiIdentityVersion: string | null;
  readonly kind: 'read_result' | 'prepared_ptb' | 'executed_tx' | 'needs_clarification' | 'rejected';
  readonly summary: string;
  readonly speakableQuote?: string;
  readonly riskCheck: AgentDeltaRiskCheck;
  readonly preparedPtb?: AgentDeltaPreparedPtb;
  readonly settlement?: AgentDeltaSettlement;
  readonly observations: ReadonlyArray<{
    readonly kind: SharedMemoryObservationKind;
    readonly summary: string;
    readonly data?: Record<string, unknown>;
  }>;
  readonly discoveredEntities?: ReadonlyArray<ResolvedEntity>;
  readonly walletSnapshotPatch?: UserVaultPortfolioSummary | null;
}

export function computePtbHash(payload: unknown): string {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(payload ?? {}))
    .digest('hex')
    .slice(0, 32);
}

export function createAgentDelta(
  input: Omit<AgentDelta, 'deltaId' | 'worker'> & { deltaId?: string; worker?: WorkerDomainId }
): Readonly<AgentDelta> {
  return Object.freeze({
    ...input,
    deltaId: input.deltaId || `delta_${crypto.randomUUID().slice(0, 12)}`,
    worker: input.worker || specialistToWorkerDomain(input.specialist),
    observations: Object.freeze([...(input.observations || [])]),
  });
}
