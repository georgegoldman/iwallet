import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * The authenticated caller of the current request / MCP tool call.
 * There is intentionally NO global "last connected user": everything that touches an
 * iWallet or policy reads the identity from this per-request context.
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
  method?: 'google' | 'apple' | 'agent-zk';
}

const storage = new AsyncLocalStorage<AuthUser>();

export const runAsUser = <T>(user: AuthUser, fn: () => T): T => storage.run(user, fn);

export const currentUser = (): AuthUser | undefined => storage.getStore();

export class NotAuthenticatedError extends Error {
  constructor(message = 'Authentication required: sign in with Google first.') {
    super(message);
    this.name = 'NotAuthenticatedError';
  }
}

export function requireUser(): AuthUser {
  const user = storage.getStore();
  if (!user) throw new NotAuthenticatedError();
  return user;
}

/** Canonical non-empty principal key used for per-user isolation across MCP sessions. */
export function getAuthPrincipalKey(
  user?: Pick<AuthUser, 'address' | 'agentId' | 'gmail'> | null
): string {
  if (!user) return '';
  const addr = typeof user.address === 'string' ? user.address.trim().toLowerCase() : '';
  if (addr.startsWith('0x')) return addr;
  const agentId = typeof user.agentId === 'string' ? user.agentId.trim().toLowerCase() : '';
  if (agentId.startsWith('0x')) return `agent:${agentId}`;
  const gmail = typeof user.gmail === 'string' ? user.gmail.trim().toLowerCase() : '';
  if (gmail.includes('@')) return `gmail:${gmail}`;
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

/** True when `address` matches the authenticated caller's Passkey owner address or verified iWallet ID. */
export const isCurrentUserAddress = (address?: string | null): boolean => {
  const user = storage.getStore();
  if (!user || !address) return false;
  const clean = address.trim().toLowerCase();
  return (
    (Boolean(user.address) && clean === user.address.toLowerCase()) ||
    (Boolean(user.agentId) && clean === user.agentId!.toLowerCase())
  );
};
