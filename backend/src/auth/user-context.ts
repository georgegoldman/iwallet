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
  method?: 'google' | 'agent-zk';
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
