import { fork, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  getAuthPrincipalKey,
  sanitizeSessionSegment,
  type AuthUser,
} from '../../auth/user-context.js';
import { getBackendHmacSecretString } from '../../auth/hmac-secret.js';
import { acquireParentIdentityLock } from '../../iwallet/identity-tx-queue.js';
import type { McpToolResult } from '../tools/types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const isCompiledJs = import.meta.url.endsWith('.js');
const WORKER_SCRIPT_PATH = path.join(
  __dirname,
  isCompiledJs ? 'tool-worker.js' : 'tool-worker.ts'
);

interface PendingRequest {
  resolve: (value: { result: McpToolResult; pid: number | null; sessionId: string }) => void;
  reject: (reason?: any) => void;
}

export interface SessionSubprocess {
  sessionId: string;
  userAddress: string;
  user: Readonly<AuthUser>;
  child: ChildProcess;
  pid: number | null;
  spawnedAt: number;
  lastUsedAt: number;
  idleTimer?: ReturnType<typeof setTimeout>;
  activeRequests: Map<string, PendingRequest>;
  heldVaultLocks: Map<string, () => void>;
  closed: boolean;
  kill: (reason?: string) => Promise<void>;
}

const activeSessions = new Map<string, SessionSubprocess>();
const spawningSessions = new Map<string, Promise<SessionSubprocess>>();

const DEFAULT_WARM_WORKER_IDLE_TTL_MS = Math.max(
  30_000,
  Number(process.env.MCP_WARM_WORKER_IDLE_TTL_MS || 5 * 60 * 1000)
);
const MAX_WARM_USER_WORKERS = Math.max(
  4,
  Math.min(64, Number(process.env.MCP_MAX_WARM_WORKERS || 24))
);

/**
 * Enables strictly per-user warm isolated MCP subprocesses in production & local dev
 * (cuts mutating tool execution latency from ~3,000ms cold fork to ~1ms warm IPC while keeping
 * strict 1-process-per-principal isolation). Disabled in unit tests (`NODE_TEST_CONTEXT`) or
 * when `MCP_EPHEMERAL_WORKERS=true` so ephemeral teardown tests stay 100% deterministic.
 */
export function isWarmWorkerPoolEnabled(): boolean {
  if (String(process.env.MCP_EPHEMERAL_WORKERS || '').trim().toLowerCase() === 'true') {
    return false;
  }
  if (
    Boolean(process.env.NODE_TEST_CONTEXT) ||
    process.argv.some((a) => a === '--test' || a.endsWith('.spec.ts') || a.endsWith('.test.ts'))
  ) {
    return false;
  }
  return true;
}

export function getWarmUserSessionId(user: AuthUser): string {
  const principalKey = getAuthPrincipalKey(user);
  const hash = crypto.createHash('sha256').update(principalKey || 'anon').digest('hex').slice(0, 16);
  return `warm-${hash}`;
}

export function touchWarmSessionIdleTimer(
  sessionId: string,
  idleTtlMs = DEFAULT_WARM_WORKER_IDLE_TTL_MS
): void {
  const proc = activeSessions.get(sessionId);
  if (!proc || proc.closed) return;
  proc.lastUsedAt = Date.now();
  if (proc.idleTimer) {
    clearTimeout(proc.idleTimer);
  }
  proc.idleTimer = setTimeout(() => {
    if (!proc.closed && proc.activeRequests.size === 0) {
      void proc.kill('warm-idle-ttl-expired');
    }
  }, idleTtlMs);
  proc.idleTimer.unref?.();
}

function evictOldestIdleWarmWorkerIfAtCap(): void {
  if (activeSessions.size < MAX_WARM_USER_WORKERS) return;
  let oldest: SessionSubprocess | null = null;
  for (const s of activeSessions.values()) {
    if (s.closed || s.activeRequests.size > 0) continue;
    if (!oldest || s.lastUsedAt < oldest.lastUsedAt) {
      oldest = s;
    }
  }
  if (oldest) {
    void oldest.kill('warm-pool-lru-evict');
  }
}

/**
 * Non-blocking fire-and-forget pre-warm for an authenticated user's isolated MCP subprocess
 * (called on WebSocket connect or chat arrival so their very first mutating tool takes ~1ms).
 */
export function prewarmUserSessionSubprocess(user: AuthUser): void {
  if (!isWarmWorkerPoolEnabled()) return;
  const principalKey = getAuthPrincipalKey(user);
  if (!principalKey) return;
  const warmId = getWarmUserSessionId(user);
  const existing = activeSessions.get(warmId);
  if (existing && !existing.closed && isPidAlive(existing.pid)) {
    touchWarmSessionIdleTimer(warmId);
    return;
  }
  if (spawningSessions.has(warmId)) return;
  evictOldestIdleWarmWorkerIfAtCap();
  void acquireSessionSubprocess(warmId, user)
    .then(() => {
      touchWarmSessionIdleTimer(warmId);
    })
    .catch(() => {
      // Non-fatal background prewarm failure; real call will retry cleanly
    });
}

export const ALLOWED_WORKER_ENV_PREFIXES = [
  'PATH',
  'HOME',
  'TMPDIR',
  'TMP',
  'TEMP',
  'XDG_CACHE_HOME',
  'NODE_',
  'TSX_',
  'SESSION_SECRET',
  'SUI_',
  'MOVE_',
  'NFT_',
  'PREDICTION_',
  'DEFI_',
  'AUTOPILOT_',
  'PERPS_',
  'SUPABASE_',
  'DATABASE_',
  'PG',
  'OPENAI_',
  'OPENROUTER_',
  'GEMINI_',
  'GOOGLE_',
  'COINGECKO_',
  'COINSTATS_',
  'COINMARKETCAP_',
  'LINQ_',
  'STELLAR_',
  'SOROBAN_',
  'NEAR_INTENTS_',
  'CF_MEMORY_',
  'MEMORY_',
  'JUPITER_',
  'MARKET_RESEARCH_',
  'EMBEDDING_',
  'ORCHESTRATOR_',
  'SUINS_',
  'LAUNCHPAD_',
  'IWALLET_',
  'MASTER_PASSWORD',
  'CETUS_',
  'AFTERMATH_',
  'BLUEFIN_',
  'TRADEPORT_',
  'SEAL_',
  'GAS_STATION_',
  'GAS_SPONSOR_',
  'MEMWAL_',
  'CHAT_',
  'BACKEND_PUBLIC_URL',
  'PUBLIC_BACKEND_URL',
  'FRONTEND_URL',
  'PUBLIC_APP_URL',
  'RAILWAY_',
  'VERCEL_',
  'GITHUB_SHA',
  'APP_',
  'PORT',
  'TZ',
  'LANG',
];

export function buildScopedWorkerEnv(
  sessionId: string,
  user: AuthUser,
  resolvedHmacSecret?: string
): Record<string, string> {
  const scopedEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (typeof v !== 'string') continue;
    if (ALLOWED_WORKER_ENV_PREFIXES.some((prefix) => k === prefix || k.startsWith(prefix))) {
      scopedEnv[k] = v;
    }
  }
  if (
    (!scopedEnv.SESSION_SECRET || scopedEnv.SESSION_SECRET.trim().length < 32) &&
    resolvedHmacSecret &&
    resolvedHmacSecret.trim().length >= 32
  ) {
    scopedEnv.SESSION_SECRET = resolvedHmacSecret.trim();
  }
  scopedEnv.IWALLET_SESSION_ID = sanitizeSessionSegment(sessionId) || sessionId;
  scopedEnv.IWALLET_SESSION_USER = JSON.stringify(user);
  return scopedEnv;
}

function isPidAlive(pid: number | null | undefined): boolean {
  if (!pid || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function forceTerminatePid(pid: number | null | undefined): void {
  if (!pid || pid <= 0) return;
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    return;
  }
  const timer = setTimeout(() => {
    if (isPidAlive(pid)) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // already dead
      }
    }
  }, 120);
  timer.unref?.();
}

async function spawnSessionSubprocess(
  sessionId: string,
  user: AuthUser
): Promise<SessionSubprocess> {
  const userKey = getAuthPrincipalKey(user);
  if (!userKey) {
    throw new Error(
      'Cannot start MCP tool session without an authenticated user principal (0x address, agentId, or verified gmail).'
    );
  }
  const frozenUser = Object.freeze({ ...user });
  const execArgv = isCompiledJs ? [] : ['--import', 'tsx'];

  // Always propagate the parent's active HMAC signing key to isolated MCP workers so
  // ZK intent tokens, atomic PTB bundle tokens, and Passkey tx tickets signed inside the
  // worker subprocess ALWAYS verify against the exact same key in the main HTTP server.
  let resolvedHmacSecret: string | undefined;
  if (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.trim().length < 32) {
    try {
      resolvedHmacSecret = await getBackendHmacSecretString();
    } catch {
      // Worker will resolve via its own getBackendHmacSecretString() fallback
    }
  }

  const child = fork(WORKER_SCRIPT_PATH, [], {
    execArgv,
    env: buildScopedWorkerEnv(sessionId, frozenUser, resolvedHmacSecret),
    stdio: ['pipe', 'inherit', 'inherit', 'ipc'],
  });

  const pid = child.pid ?? null;
  const activeRequests = new Map<string, PendingRequest>();
  const heldVaultLocks = new Map<string, () => void>();

  const releaseAllChildLocks = () => {
    for (const [, release] of heldVaultLocks) {
      try {
        release();
      } catch {
        // ignore
      }
    }
    heldVaultLocks.clear();
  };

  const sessionProc: SessionSubprocess = {
    sessionId,
    userAddress: userKey,
    user: frozenUser,
    child,
    pid,
    spawnedAt: Date.now(),
    lastUsedAt: Date.now(),
    activeRequests,
    heldVaultLocks,
    closed: false,
    kill: async (reason = 'session-completed') => {
      if (sessionProc.closed) return;
      sessionProc.closed = true;
      if (sessionProc.idleTimer) {
        clearTimeout(sessionProc.idleTimer);
        sessionProc.idleTimer = undefined;
      }
      releaseAllChildLocks();
      if (activeSessions.get(sessionId) === sessionProc) {
        activeSessions.delete(sessionId);
      }
      for (const [, req] of activeRequests) {
        req.reject(new Error(`Session subprocess ${sessionId} closed (${reason})`));
      }
      activeRequests.clear();
      try {
        child.stdin?.end();
      } catch {
        // ignore closed stdin
      }
      try {
        if (child.connected) {
          child.send({ type: 'SHUTDOWN' });
          child.disconnect();
        }
      } catch {
        // ignore
      }
      forceTerminatePid(pid);
      console.log(
        `\x1b[90m[MCP Server -> Subprocess] Spun DOWN pid=${pid} for session=${sessionId} user=${userKey.slice(0, 10)}... (reason: ${reason})\x1b[0m`
      );
    },
  };

  await new Promise<void>((resolve, reject) => {
    const onMessage = (msg: any) => {
      if (msg && msg.type === 'READY') {
        child.off('error', onError);
        resolve();
      }
    };
    const onError = (err: Error) => {
      child.off('message', onMessage);
      reject(err);
    };
    child.on('message', onMessage);
    child.once('error', onError);
    child.once('exit', (code) => {
      if (!sessionProc.closed) {
        reject(new Error(`MCP session subprocess exited prematurely with code ${code}`));
      }
    });
  });

  child.on('message', (msg: any) => {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'TOOL_RESULT' && typeof msg.requestId === 'string') {
      const pending = activeRequests.get(msg.requestId);
      if (pending) {
        activeRequests.delete(msg.requestId);
        pending.resolve({
          result: msg.result as McpToolResult,
          pid: msg.pid ?? pid,
          sessionId,
        });
      }
      return;
    }

    // Cross-process Per-IIdentity Sequential Transaction Queue IPC bridge
    if (msg.type === 'ACQUIRE_VAULT_LOCK' && typeof msg.lockId === 'string' && typeof msg.identityId === 'string') {
      const lockId = msg.lockId;
      const identityId = msg.identityId;
      void acquireParentIdentityLock(identityId)
        .then((lease) => {
          if (sessionProc.closed || !child.connected) {
            lease.release();
            return;
          }
          heldVaultLocks.set(lockId, lease.release);
          child.send({ type: 'VAULT_LOCK_GRANTED', lockId, identityId });
        })
        .catch((err) => {
          if (child.connected) {
            child.send({
              type: 'VAULT_LOCK_DENIED',
              lockId,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        });
      return;
    }

    if (msg.type === 'RELEASE_VAULT_LOCK' && typeof msg.lockId === 'string') {
      const release = heldVaultLocks.get(msg.lockId);
      if (release) {
        heldVaultLocks.delete(msg.lockId);
        release();
      }
    }
  });

  child.on('exit', () => {
    sessionProc.closed = true;
    releaseAllChildLocks();
    if (activeSessions.get(sessionId) === sessionProc) {
      activeSessions.delete(sessionId);
    }
    for (const [, req] of activeRequests) {
      req.reject(new Error(`MCP session subprocess pid=${pid} exited unexpectedly`));
    }
    activeRequests.clear();
  });

  console.log(
    `\x1b[36m[MCP Server -> Subprocess] Spun UP isolated async subprocess pid=${pid} for session=${sessionId} user=${userKey.slice(0, 10)}...\x1b[0m`
  );

  return sessionProc;
}

export async function acquireSessionSubprocess(
  sessionId: string,
  user: AuthUser
): Promise<SessionSubprocess> {
  const principalKey = getAuthPrincipalKey(user);
  if (!principalKey) {
    throw new Error(
      'Cannot acquire MCP tool session without an authenticated user principal (0x address, agentId, or verified gmail).'
    );
  }
  const existing = activeSessions.get(sessionId);
  if (existing && !existing.closed && isPidAlive(existing.pid)) {
    if (existing.userAddress !== principalKey) {
      throw new Error(
        `Session ${sessionId} is bound to ${existing.userAddress}; cannot be used by ${principalKey}`
      );
    }
    return existing;
  }

  let inflight = spawningSessions.get(sessionId);
  if (!inflight) {
    evictOldestIdleWarmWorkerIfAtCap();
    inflight = spawnSessionSubprocess(sessionId, user)
      .then((proc) => {
        activeSessions.set(sessionId, proc);
        return proc;
      })
      .finally(() => {
        spawningSessions.delete(sessionId);
      });
    spawningSessions.set(sessionId, inflight);
  }
  return inflight;
}

export async function runToolInIsolatedSessionSubprocess(params: {
  sessionId: string;
  user: AuthUser;
  toolName: string;
  args: Record<string, any>;
  autoSpinDown?: boolean;
  serverAuthorizedExternal?: boolean;
  timeoutMs?: number;
}): Promise<{ result: McpToolResult; pid: number | null; sessionId: string }> {
  const {
    sessionId,
    user,
    toolName,
    args,
    autoSpinDown = false,
    serverAuthorizedExternal = false,
    timeoutMs = 60_000,
  } = params;
  const proc = await acquireSessionSubprocess(sessionId, user);
  proc.lastUsedAt = Date.now();
  const requestId = crypto.randomUUID();

  try {
    return await new Promise<{ result: McpToolResult; pid: number | null; sessionId: string }>(
      (resolve, reject) => {
        const timer = setTimeout(() => {
          proc.activeRequests.delete(requestId);
          reject(new Error(`MCP tool "${toolName}" timed out after ${timeoutMs}ms in subprocess pid=${proc.pid}`));
        }, Math.max(5_000, timeoutMs));
        timer.unref?.();

        proc.activeRequests.set(requestId, {
          resolve: (val) => {
            clearTimeout(timer);
            resolve(val);
          },
          reject: (err) => {
            clearTimeout(timer);
            reject(err);
          },
        });
        proc.child.send(
          {
            type: 'EXEC_TOOL',
            requestId,
            sessionId,
            toolName,
            args,
            user,
            serverAuthorizedExternal,
          },
          (err) => {
            if (err) {
              clearTimeout(timer);
              proc.activeRequests.delete(requestId);
              reject(err);
            }
          }
        );
      }
    );
  } finally {
    if (autoSpinDown && proc.activeRequests.size === 0) {
      await proc.kill('one-shot-tool-done');
    }
  }
}

export async function closeUserSessionSubprocess(
  sessionId: string,
  reason = 'user-process-done'
): Promise<boolean> {
  const proc = activeSessions.get(sessionId);
  if (!proc) return false;
  await proc.kill(reason);
  return true;
}

export function listActiveSessionSubprocesses() {
  return [...activeSessions.values()].map((s) => ({
    sessionId: s.sessionId,
    userAddress: s.userAddress,
    pid: s.pid,
    spawnedAt: s.spawnedAt,
    inFlightRequests: s.activeRequests.size,
  }));
}

export async function shutdownAllSessionSubprocesses(): Promise<void> {
  const all = [...activeSessions.values()];
  activeSessions.clear();
  await Promise.allSettled(all.map((s) => s.kill('mcp-server-shutdown')));
}
