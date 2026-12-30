import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';

/**
 * The authenticated caller of the current request / MCP tool call.
 * Everything that touches an iWallet, memory scope, or policy reads identity strictly
 * from the frozen per-request `AgentExecutionContext`.
 */
export interface AuthUser {
  /** Verified Google email (lowercase); empty for agent-zk sessions */
  gmail: string;
  /** Google account subject id or agent id (stable principal id) */
  sub: string;
  /** Optional verified Google profile display name and avatar URL */
  name?: string;
  picture?: string;
  /**
   * The user's non-custodial Passkey Sui address (`0x...`) stored in `IIdentityV2.owner`
   * (or empty string prior to Passkey profile creation).
   */
  address: string;
  /** 'user' = human (Google OAuth), 'agent' = iWallet agent proven via Groth16 */
  kind?: 'user' | 'agent';
  /** On-chain verified IIdentityV2 object id and name */
  agentId?: string;
  agentName?: string;
  /** How the principal proved its identity */
  method?: 'google' | 'apple' | 'email' | 'agent-zk';
  /** Revocable backend session JTI when authenticated via JWT */
  sessionJti?: string;
  /** JWT expiration timestamp in epoch milliseconds */
  sessionExpMs?: number;
}

/**
 * Immutable per-request / per-turn execution context.
 * Passed explicitly into `AgentService.runTurn(ctx, input)` AND propagated via
 * `AsyncLocalStorage` as a defense-in-depth guardrail against cross-tenant state leaks.
 */
export interface AgentExecutionContext<TMcp = unknown> {
  readonly userId: string;
  readonly sessionId: string;
  readonly requestId: string;
  readonly suiAddress: string;
  readonly vaultId: string | null;
  readonly user: Readonly<AuthUser>;
  readonly mcpClient?: TMcp;
}

const storage = new AsyncLocalStorage<Readonly<AgentExecutionContext<any>>>();

export class NotAuthenticatedError extends Error {
  constructor(message = 'Authentication required: please sign in first.') {
    super(message);
    this.name = 'NotAuthenticatedError';
  }
}

export class ExecutionContextIsolationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ExecutionContextIsolationError';
  }
}

export function sanitizeSessionSegment(raw?: string | null): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9:_-]/g, '')
    .slice(0, 72);
  return cleaned;
}

/** Canonical non-empty principal key used for per-user isolation across MCP sessions & DB partitions. */
export function getAuthPrincipalKey(
  user?: {
    address?: string | null;
    agentId?: string | null;
    gmail?: string | null;
    sub?: string | null;
  } | null
): string {
  if (!user) return '';
  const addr = typeof user.address === 'string' ? user.address.trim().toLowerCase() : '';
  if (addr.startsWith('0x')) return addr;
  const agentId = typeof user.agentId === 'string' ? user.agentId.trim().toLowerCase() : '';
  if (agentId.startsWith('0x')) return `agent:${agentId}`;
  const gmail = typeof user.gmail === 'string' ? user.gmail.trim().toLowerCase() : '';
  if (gmail.includes('@')) return `gmail:${gmail}`;
  const sub = typeof user.sub === 'string' ? user.sub.trim().toLowerCase() : '';
  if (sub) return `sub:${sub}`;
  return '';
}

/** Short safe prefix for session IDs regardless of whether Passkey onboarding is complete. */
export function getAuthSessionPrefix(
  user?: Pick<AuthUser, 'address' | 'agentId' | 'gmail'> | null
): string {
  const addr = typeof user?.address === 'string' ? user.address.trim().toLowerCase() : '';
  if (addr.startsWith('0x') && addr.length >= 10) return addr.slice(2, 10);
  const agentId = typeof user?.agentId === 'string' ? user.agentId.trim().toLowerCase() : '';
  if (agentId.startsWith('0x') && agentId.length >= 10) return agentId.slice(2, 10);
  const gmail = typeof user?.gmail === 'string' ? user.gmail.trim().toLowerCase() : '';
  const clean = gmail.replace(/[^a-z0-9]/g, '').slice(0, 8);
  return clean || 'user';
}

/**
 * Constructs a deeply frozen, immutable `AgentExecutionContext`.
 * Rejects unauthenticated callers with no principal key.
 */
export function createExecutionContext<TMcp = unknown>(params: {
  user: AuthUser;
  sessionId?: string | null;
  requestId?: string | null;
  mcpClient?: TMcp;
}): Readonly<AgentExecutionContext<TMcp>> {
  const userId = getAuthPrincipalKey(params.user);
  if (!userId) {
    throw new NotAuthenticatedError(
      'Cannot create AgentExecutionContext without an authenticated user principal.'
    );
  }
  const cleanAddr =
    typeof params.user.address === 'string' && params.user.address.trim().startsWith('0x')
      ? params.user.address.trim().toLowerCase()
      : '';
  const cleanVault =
    typeof params.user.agentId === 'string' && params.user.agentId.trim().startsWith('0x')
      ? params.user.agentId.trim().toLowerCase()
      : null;

  const frozenUser: Readonly<AuthUser> = Object.freeze({
    ...params.user,
    gmail: String(params.user.gmail || '').trim().toLowerCase(),
    sub: String(params.user.sub || params.user.gmail || params.user.agentId || '').trim(),
    address: cleanAddr,
    ...(cleanVault ? { agentId: cleanVault } : {}),
  });

  const explicitSession = sanitizeSessionSegment(params.sessionId);
  const jtiSegment = sanitizeSessionSegment(params.user.sessionJti);
  const resolvedSessionId =
    explicitSession ||
    jtiSegment ||
    `${getAuthSessionPrefix(frozenUser)}-${crypto.randomUUID().slice(0, 12)}`;

  const resolvedRequestId =
    sanitizeSessionSegment(params.requestId) || crypto.randomUUID();

  return Object.freeze({
    userId,
    sessionId: resolvedSessionId,
    requestId: resolvedRequestId,
    suiAddress: cleanAddr,
    vaultId: cleanVault,
    user: frozenUser,
    ...(params.mcpClient !== undefined ? { mcpClient: params.mcpClient } : {}),
  });
}

export function runWithExecutionContext<T, TMcp = unknown>(
  ctx: AgentExecutionContext<TMcp>,
  fn: () => T
): T {
  const frozen = Object.isFrozen(ctx)
    ? (ctx as Readonly<AgentExecutionContext<TMcp>>)
    : createExecutionContext({
        user: ctx.user,
        sessionId: ctx.sessionId,
        requestId: ctx.requestId,
        mcpClient: ctx.mcpClient,
      });
  return storage.run(frozen, fn);
}

export function currentExecutionContext<TMcp = unknown>():
  | Readonly<AgentExecutionContext<TMcp>>
  | undefined {
  return storage.getStore() as Readonly<AgentExecutionContext<TMcp>> | undefined;
}

export function requireExecutionContext<TMcp = unknown>(): Readonly<AgentExecutionContext<TMcp>> {
  const ctx = storage.getStore();
  if (!ctx) throw new NotAuthenticatedError();
  return ctx as Readonly<AgentExecutionContext<TMcp>>;
}

/**
 * Defense-in-depth parity guard: verifies `explicitCtx` is valid and, if an
 * `AsyncLocalStorage` context is already active on this async chain, asserts
 * that both belong to the exact same `userId` (blocking cross-tenant context mixups).
 */
export function assertExecutionContextParity(explicitCtx: AgentExecutionContext<any>): void {
  if (!explicitCtx || !explicitCtx.userId) {
    throw new NotAuthenticatedError('Missing AgentExecutionContext userId.');
  }
  const derivedUserId = getAuthPrincipalKey(explicitCtx.user);
  if (!derivedUserId || derivedUserId !== explicitCtx.userId) {
    throw new ExecutionContextIsolationError(
      `ExecutionContext userId mismatch: ctx.userId="${explicitCtx.userId}" vs user="${derivedUserId || 'empty'}"`
    );
  }
  const activeAsyncCtx = storage.getStore();
  if (activeAsyncCtx && activeAsyncCtx.userId !== explicitCtx.userId) {
    throw new ExecutionContextIsolationError(
      `Cross-tenant ExecutionContext violation blocked: active AsyncLocalStorage user="${activeAsyncCtx.userId}" != explicit ctx user="${explicitCtx.userId}"`
    );
  }
}

export const runAsUser = <T>(
  user: AuthUser,
  fn: () => T,
  opts?: { sessionId?: string | null; requestId?: string | null }
): T => {
  const existing = storage.getStore();
  const inheritedSessionId =
    opts?.sessionId ||
    user.sessionJti ||
    (existing && existing.userId === getAuthPrincipalKey(user) ? existing.sessionId : undefined);
  const ctx = createExecutionContext({
    user,
    sessionId: inheritedSessionId,
    requestId: opts?.requestId,
  });
  return storage.run(ctx, fn);
};

export const currentUser = (): AuthUser | undefined => storage.getStore()?.user;

export function requireUser(): AuthUser {
  return requireExecutionContext().user;
}

/** True when `address` matches the authenticated caller's Passkey owner address or verified iWallet ID. */
export const isCurrentUserAddress = (address?: string | null): boolean => {
  const ctx = storage.getStore();
  if (!ctx || !address) return false;
  const clean = address.trim().toLowerCase();
  return (
    (Boolean(ctx.suiAddress) && clean === ctx.suiAddress) ||
    (Boolean(ctx.vaultId) && clean === ctx.vaultId)
  );
};
