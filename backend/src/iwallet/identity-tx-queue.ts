import crypto from 'node:crypto';
import { gasStationClient } from '../gas-station/gas-station.service.js';

export interface IdentityQueueTelemetry {
  identityId: string;
  label: string;
  waitMs: number;
  execMs: number;
  attempts: number;
  viaIpc: boolean;
}

export interface IdentityQueueStats {
  activeLocks: number;
  totalExecuted: number;
  totalVersionRetries: number;
  identities: string[];
}

export interface IdentityTxQueueOptions {
  /** Maximum retries on Sui shared-object version lock conflicts (default 2). */
  maxVersionRetries?: number;
  /** Initial backoff in ms between version-conflict retries (default 220ms). */
  retryBackoffMs?: number;
  /** Optional custom sleep for deterministic unit tests. */
  sleep?: (ms: number) => Promise<void>;
  /** Optional telemetry hook. */
  onTelemetry?: (t: IdentityQueueTelemetry) => void;
}

const DEFAULT_SLEEP = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const SUI_VERSION_CONFLICT_RE =
  /ObjectVersionUnavailableForConsumption|is not available for consumption|equivocation|locked by a different transaction|SharedObject.*version|stale object version|Object .* is already locked/i;

export function isSuiSharedObjectVersionConflict(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return SUI_VERSION_CONFLICT_RE.test(msg);
}

// ── Parent-process per-identity FIFO mutex registry ──
const parentQueues = new Map<string, Promise<void>>();
const parentLockHolders = new Map<string, { release: () => void; acquiredAt: number }>();
let totalExecutedCount = 0;
let totalVersionRetryCount = 0;

function normalizeQueueKey(identityId: string): string {
  return String(identityId || '').trim().toLowerCase();
}

/**
 * Acquires a manual lease in the parent process's per-identity FIFO queue.
 * Used both internally by `withLocalIdentityLock` and by `session-runner.ts`
 * when serving IPC lock requests from forked `tool-worker.ts` subprocesses.
 */
export async function acquireParentIdentityLock(
  identityId: string
): Promise<{ lockId: string; waitMs: number; release: () => void }> {
  const key = normalizeQueueKey(identityId);
  const startedAt = Date.now();
  const lockId = crypto.randomUUID();
  if (!key) {
    return { lockId, waitMs: 0, release: () => {} };
  }

  const previous = parentQueues.get(key) ?? Promise.resolve();
  let releaseGate!: () => void;
  const currentGate = new Promise<void>((resolve) => {
    releaseGate = resolve;
  });
  const tail = previous.catch(() => {}).then(() => currentGate);
  parentQueues.set(key, tail);

  await previous.catch(() => {});
  const waitMs = Date.now() - startedAt;

  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    parentLockHolders.delete(lockId);
    releaseGate();
    if (parentQueues.get(key) === tail) {
      parentQueues.delete(key);
    }
  };

  parentLockHolders.set(lockId, { release, acquiredAt: Date.now() });
  return { lockId, waitMs, release };
}

export function releaseParentIdentityLockById(lockId: string): boolean {
  const holder = parentLockHolders.get(lockId);
  if (!holder) return false;
  holder.release();
  return true;
}

// ── Child-process IPC lock bridge (used inside forked tool-worker.ts subprocesses) ──
const pendingIpcLockWaiters = new Map<
  string,
  { resolve: () => void; reject: (err: Error) => void; timer: NodeJS.Timeout }
>();

let ipcListenerAttached = false;

function isForkedWorkerProcess(): boolean {
  return Boolean(
    process.env.IWALLET_SESSION_ID &&
      typeof process.send === 'function' &&
      process.connected
  );
}

function ensureWorkerIpcLockListener(): void {
  if (ipcListenerAttached || typeof process.on !== 'function') return;
  ipcListenerAttached = true;
  process.on('message', (msg: any) => {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'VAULT_LOCK_GRANTED' && typeof msg.lockId === 'string') {
      const waiter = pendingIpcLockWaiters.get(msg.lockId);
      if (waiter) {
        clearTimeout(waiter.timer);
        pendingIpcLockWaiters.delete(msg.lockId);
        waiter.resolve();
      }
    } else if (msg.type === 'VAULT_LOCK_DENIED' && typeof msg.lockId === 'string') {
      const waiter = pendingIpcLockWaiters.get(msg.lockId);
      if (waiter) {
        clearTimeout(waiter.timer);
        pendingIpcLockWaiters.delete(msg.lockId);
        waiter.reject(new Error(String(msg.error || 'Parent denied vault lock')));
      }
    }
  });
}

async function acquireLockViaParentIpc(
  identityId: string,
  timeoutMs = 30_000
): Promise<{ lockId: string; waitMs: number; release: () => void }> {
  ensureWorkerIpcLockListener();
  const lockId = crypto.randomUUID();
  const startedAt = Date.now();

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingIpcLockWaiters.delete(lockId);
      reject(new Error(`Timed out waiting for parent IIdentityV2 queue lock (${identityId})`));
    }, timeoutMs);
    timer.unref?.();
    pendingIpcLockWaiters.set(lockId, { resolve, reject, timer });

    process.send?.({
      type: 'ACQUIRE_VAULT_LOCK',
      lockId,
      identityId: normalizeQueueKey(identityId),
    });
  });

  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    try {
      if (process.connected) {
        process.send?.({
          type: 'RELEASE_VAULT_LOCK',
          lockId,
          identityId: normalizeQueueKey(identityId),
        });
      }
    } catch {
      // Parent channel already closed; session-runner cleans up on child exit
    }
  };

  return { lockId, waitMs: Date.now() - startedAt, release };
}

/**
 * Cross-process Per-`IIdentity` Sequential Transaction Queue.
 *
 * Guarantees that ALL Sui PTBs mutating a user's `IIdentityV2` shared object (Bag) —
 * whether originating from the Execution/DeFi worker, Yield worker, Prediction worker,
 * Launchpad/Kiosk worker, background `vault-worker` staging, or forked MCP tool workers —
 * execute strictly sequentially in FIFO order per `identityId`.
 */
export async function withIdentityTxQueue<T>(
  identityId: string,
  fn: () => Promise<T>,
  label = 'vault_tx',
  opts: IdentityTxQueueOptions = {}
): Promise<T> {
  const key = normalizeQueueKey(identityId);
  if (!key) return fn();

  const useIpc = isForkedWorkerProcess();
  const lease = useIpc
    ? await acquireLockViaParentIpc(key)
    : await acquireParentIdentityLock(key);

  const execStart = Date.now();
  const maxRetries = Math.max(0, opts.maxVersionRetries ?? 2);
  const baseBackoffMs = Math.max(10, opts.retryBackoffMs ?? 220);
  const sleep = opts.sleep ?? DEFAULT_SLEEP;

  let attempts = 0;
  try {
    while (true) {
      attempts += 1;
      try {
        const result = await fn();
        totalExecutedCount += 1;
        opts.onTelemetry?.({
          identityId: key,
          label,
          waitMs: lease.waitMs,
          execMs: Date.now() - execStart,
          attempts,
          viaIpc: useIpc,
        });
        return result;
      } catch (err) {
        if (attempts <= maxRetries && isSuiSharedObjectVersionConflict(err)) {
          totalVersionRetryCount += 1;
          const jitter = Math.floor(Math.random() * 60);
          await sleep(baseBackoffMs * attempts + jitter);
          continue;
        }
        throw err;
      }
    }
  } finally {
    lease.release();
  }
}

export function getIdentityTxQueueStats(): IdentityQueueStats {
  return {
    activeLocks: parentLockHolders.size,
    totalExecuted: totalExecutedCount,
    totalVersionRetries: totalVersionRetryCount,
    identities: Array.from(parentQueues.keys()),
  };
}

/**
 * Reads the current on-chain Sui shared-object version of an `IIdentityV2` object
 * (e.g. `"42"` -> `"43"` after settlement) so the Orchestrator can lock `State_v(N+1)`
 * to the exact on-chain object version.
 */
export async function fetchIdentityObjectVersion(identityId: string): Promise<string | null> {
  const clean = normalizeQueueKey(identityId);
  if (!clean || !clean.startsWith('0x')) return null;
  try {
    const res = await gasStationClient.getObject({
      objectId: clean,
      include: { json: false },
    });
    const ver = (res as any)?.object?.version;
    return ver !== undefined && ver !== null ? String(ver) : null;
  } catch {
    return null;
  }
}
