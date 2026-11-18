import { fork, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { getAuthPrincipalKey, type AuthUser } from '../../auth/user-context.js';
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
  user: AuthUser;
  child: ChildProcess;
  pid: number | null;
  spawnedAt: number;
  activeRequests: Map<string, PendingRequest>;
  closed: boolean;
  kill: (reason?: string) => Promise<void>;
}

const activeSessions = new Map<string, SessionSubprocess>();
const spawningSessions = new Map<string, Promise<SessionSubprocess>>();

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
  const execArgv = isCompiledJs ? [] : ['--import', 'tsx'];

  const child = fork(WORKER_SCRIPT_PATH, [], {
    execArgv,
    env: {
      ...(process.env as Record<string, string>),
      IWALLET_SESSION_ID: sessionId,
      IWALLET_SESSION_USER: JSON.stringify(user),
    },
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
  });

  const pid = child.pid ?? null;
  const activeRequests = new Map<string, PendingRequest>();

  const sessionProc: SessionSubprocess = {
    sessionId,
    userAddress: userKey,
    user,
    child,
    pid,
    spawnedAt: Date.now(),
    activeRequests,
    closed: false,
    kill: async (reason = 'session-completed') => {
      if (sessionProc.closed) return;
      sessionProc.closed = true;
      if (activeSessions.get(sessionId) === sessionProc) {
        activeSessions.delete(sessionId);
      }
      for (const [, req] of activeRequests) {
        req.reject(new Error(`Session subprocess ${sessionId} closed (${reason})`));
      }
      activeRequests.clear();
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
    }
  });

  child.on('exit', () => {
    sessionProc.closed = true;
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

/**
 * Called by the MCP Server (`mcp.server.ts`) to execute a tool asynchronously inside
 * an isolated OS child subprocess dedicated to `sessionId` and `user`.
 * If `autoSpinDown` is true (e.g., standalone one-shot call with no enclosing turn session),
 * the subprocess spins down immediately after the tool call finishes.
 */
export async function runToolInIsolatedSessionSubprocess(params: {
  sessionId: string;
  user: AuthUser;
  toolName: string;
  args: Record<string, any>;
  autoSpinDown?: boolean;
}): Promise<{ result: McpToolResult; pid: number | null; sessionId: string }> {
  const { sessionId, user, toolName, args, autoSpinDown = false } = params;
  const proc = await acquireSessionSubprocess(sessionId, user);
  const requestId = crypto.randomUUID();

  try {
    return await new Promise<{ result: McpToolResult; pid: number | null; sessionId: string }>(
      (resolve, reject) => {
        proc.activeRequests.set(requestId, { resolve, reject });
        proc.child.send(
          {
            type: 'EXEC_TOOL',
            requestId,
            toolName,
            args,
            user,
          },
          (err) => {
            if (err) {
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

/**
 * Immediately spins down and terminates the isolated subprocess for `sessionId`.
 */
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
