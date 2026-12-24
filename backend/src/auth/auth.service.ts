import crypto from 'node:crypto';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { SignJWT, jwtVerify } from 'jose';
import {
  getIWalletAgentsForUser,
  getProtocolObjectId,
  saveProtocolObjectId,
} from '../db.js';
import { getUserRecordByAddressOrEmail } from '../user_data.js';
import {
  autoMigrateReservedTestnetUserToMainnet,
  fetchOnChainIWalletForAddress,
  getAgentCustodyMode,
  isPasskeyManagedCustodyMode,
  isVerifiedPasskeyBinding,
  verifyAgentAuthProof,
} from '../iwallet_zk.js';
import { SUI_NETWORK } from '../utils/constants.js';
import { gasStationAddress } from '../gas-station/gas-station.service.js';
import { verifyGoogleIdToken } from './google-jwt.js';
import { getBackendHmacSecret } from './hmac-secret.js';
import { SessionRegistry } from './session-registry.js';
import type { AuthUser } from './user-context.js';

const ISSUER = 'iwallet-backend';
const AUDIENCE = 'iwallet-api';
export const SESSION_COOKIE_NAME = 'iwallet_session';
export const USER_SESSION_SECONDS = 7 * 24 * 60 * 60; // 7-day rolling revocable session
const AGENT_SESSION_SECONDS = 30 * 60;
const CHALLENGE_SECONDS = 5 * 60;
const GOOGLE_TOKEN_REPLAY_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours (> Google ID token 1h lifetime)
const REVOKED_JTI_DB_KEY = 'auth_revoked_session_jtis';

export type OAuthProvider = 'google' | 'apple';
export type AuthIntent = 'login' | 'signup';

/**
 * Extracts a backend session JWT from `Authorization: Bearer <token>` OR the `HttpOnly`
 * `iwallet_session` cookie (supporting both REST APIs and WebSocket upgrade handshakes).
 */
export function extractRequestSessionToken(headers: {
  authorization?: string;
  cookie?: string;
}): string | null {
  const authHeader = String(headers.authorization || '').trim();
  if (authHeader.toLowerCase().startsWith('bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return bearer;
  }

  const rawCookie = String(headers.cookie || '');
  if (!rawCookie) return null;
  for (const segment of rawCookie.split(';')) {
    const eqIdx = segment.indexOf('=');
    if (eqIdx <= 0) continue;
    const name = segment.slice(0, eqIdx).trim();
    if (name === SESSION_COOKIE_NAME) {
      const value = decodeURIComponent(segment.slice(eqIdx + 1).trim());
      if (value) return value;
    }
  }
  return null;
}

interface Challenge {
  kind: 'agent';
  subject: string; // agent id (lowercase)
  expiresAt: number;
}

export interface Session {
  token: string;
  jti?: string;
  expiresAt: string;
  isExistingAccount?: boolean;
  hasOnChainVault?: boolean;
  user: {
    address: string;
    gmail: string;
    name?: string;
    picture?: string;
    kind: 'user' | 'agent';
    method: string;
    agentId?: string;
    agentName?: string;
  };
}

/**
 * Identity & sessions. Two ways to prove who you are, exchanged for a signed backend session
 * token that every protected route checks:
 *   1. Google OAuth ID token            -> human user (off-chain Google auth; Passkey address owns IIdentityV2)
 *   2. Groth16 proof over a challenge   -> iWallet AGENT, verified against its on-chain IIdentityV2
 */
const UNBOUND_HYDRATE_TTL_MS = 15_000;

@Injectable()
export class AuthService {
  private secretPromise: Promise<Uint8Array> | null = null;
  private ephemeralTestMode = false;
  private revokedHydrated = false;
  public sessionRegistry = new SessionRegistry();
  private readonly challenges = new Map<string, Challenge>();
  private readonly consumedGoogleTokens = new Map<string, number>();
  private readonly revokedSessionJtis = new Map<string, number>();
  private readonly unboundResolutionCache = new Map<
    string,
    { resolved: { address: string; agentId?: string; agentName?: string }; expiresAt: number }
  >();

  static createForTest(): AuthService {
    const svc = new AuthService();
    svc.ephemeralTestMode = true;
    svc.revokedHydrated = true;
    svc.sessionRegistry = new SessionRegistry({ ephemeralTestMode: true });
    return svc;
  }

  private async ensureRevokedListLoaded(): Promise<void> {
    if (this.revokedHydrated || this.ephemeralTestMode) {
      this.revokedHydrated = true;
      return;
    }
    this.revokedHydrated = true;
    try {
      const raw = await getProtocolObjectId(REVOKED_JTI_DB_KEY, '');
      if (!raw) return;
      const parsed = JSON.parse(raw) as Array<[string, number]>;
      const now = Date.now();
      if (Array.isArray(parsed)) {
        for (const [jti, expMs] of parsed) {
          if (typeof jti === 'string' && typeof expMs === 'number' && expMs > now) {
            this.revokedSessionJtis.set(jti, expMs);
          }
        }
      }
    } catch {
      // ignore offline or cold DB
    }
  }

  private persistRevokedListNonBlocking(): void {
    if (this.ephemeralTestMode) return;
    const now = Date.now();
    for (const [k, exp] of this.revokedSessionJtis) {
      if (exp <= now) this.revokedSessionJtis.delete(k);
    }
    const entries = [...this.revokedSessionJtis.entries()].slice(-400);
    void saveProtocolObjectId(
      REVOKED_JTI_DB_KEY,
      JSON.stringify(entries),
      'Revoked session JTIs for server-side Sign Out enforcement'
    ).catch(() => {});
  }

  private async getSecret(): Promise<Uint8Array> {
    if (this.ephemeralTestMode) {
      if (!this.secretPromise) {
        this.secretPromise = Promise.resolve(
          new TextEncoder().encode(crypto.randomBytes(48).toString('hex'))
        );
      }
      return this.secretPromise;
    }
    return getBackendHmacSecret();
  }

  // ---------------------------------------------------------------- sessions

  async issueSessionForUser(
    user: AuthUser,
    seconds: number = USER_SESSION_SECONDS,
    opts?: { userAgent?: string | null }
  ): Promise<Session> {
    const secret = await this.getSecret();
    const kind = user.kind || 'user';
    const jti = crypto.randomUUID();
    const token = await new SignJWT({
      kind,
      address: user.address || '',
      gmail: user.gmail || '',
      method: user.method || 'google',
      ...(user.name ? { name: user.name } : {}),
      ...(user.picture ? { picture: user.picture } : {}),
      ...(user.agentId ? { agentId: user.agentId, agentName: user.agentName || '' } : {}),
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setSubject(user.sub)
      .setJti(jti)
      .setIssuedAt()
      .setExpirationTime(`${seconds}s`)
      .sign(secret);
    const expiresAt = new Date(Date.now() + seconds * 1000).toISOString();
    this.sessionRegistry.recordIssued({
      jti,
      user: { ...user, kind },
      expiresAtIso: expiresAt,
      userAgent: opts?.userAgent,
    });
    return {
      token,
      jti,
      expiresAt,
      user: {
        address: user.address || '',
        gmail: user.gmail || '',
        name: user.name,
        picture: user.picture,
        kind,
        method: user.method || 'google',
        agentId: user.agentId,
        agentName: user.agentName,
      },
    };
  }

  /** Non-blocking heartbeat / live WebSocket presence update for an authenticated session. */
  touchSessionActivity(
    user: AuthUser,
    opts?: { userAgent?: string | null; wsConnected?: boolean; force?: boolean }
  ): void {
    this.sessionRegistry.touchActivity({
      user,
      userAgent: opts?.userAgent,
      wsConnected: opts?.wsConnected,
      force: opts?.force,
    });
  }

  /** Verifies a backend session token, checks server-side JTI revocation, and returns the principal. */
  async verifySession(token: string): Promise<AuthUser> {
    await this.ensureRevokedListLoaded();
    const secret = await this.getSecret();
    const { payload } = await jwtVerify(token, secret, { issuer: ISSUER, audience: AUDIENCE });

    if (typeof payload.jti === 'string' && payload.jti) {
      const revokedExp = this.revokedSessionJtis.get(payload.jti);
      if (revokedExp && revokedExp > Date.now()) {
        throw new Error('Session has been signed out or revoked.');
      }
    }

    const kind = payload.kind === 'agent' ? 'agent' : 'user';
    const address = String(payload.address || '').trim().toLowerCase();
    const gmail = String(payload.gmail || '').trim().toLowerCase();
    const agentId = payload.agentId ? String(payload.agentId).trim().toLowerCase() : undefined;

    if (kind === 'agent') {
      if (!agentId || !agentId.startsWith('0x')) throw new Error('Malformed agent session');
    } else {
      if (!gmail || !gmail.includes('@')) throw new Error('Malformed user session');
    }

    return {
      sub: String(payload.sub || gmail || agentId || ''),
      address: address.startsWith('0x') ? address : '',
      gmail,
      name: typeof payload.name === 'string' && payload.name ? payload.name : undefined,
      picture: typeof payload.picture === 'string' && payload.picture ? payload.picture : undefined,
      kind,
      method:
        kind === 'agent'
          ? 'agent-zk'
          : payload.method === 'apple'
            ? 'apple'
            : 'google',
      agentId,
      agentName: payload.agentName ? String(payload.agentName) : undefined,
      ...(typeof payload.jti === 'string' && payload.jti ? { sessionJti: payload.jti } : {}),
      ...(typeof payload.exp === 'number' && Number.isFinite(payload.exp)
        ? { sessionExpMs: payload.exp * 1000 }
        : {}),
    };
  }

  /**
   * Immediately revokes a session JWT's `jti` on Sign Out so it can never be reused.
   */
  async revokeSessionToken(token?: string | null): Promise<boolean> {
    const clean = String(token || '').trim();
    if (!clean) return false;
    await this.ensureRevokedListLoaded();
    try {
      const secret = await this.getSecret();
      const { payload } = await jwtVerify(clean, secret, { issuer: ISSUER, audience: AUDIENCE });
      if (typeof payload.jti === 'string' && payload.jti) {
        const expMs =
          typeof payload.exp === 'number'
            ? payload.exp * 1000
            : Date.now() + USER_SESSION_SECONDS * 1000;
        this.revokedSessionJtis.set(payload.jti, expMs);
        this.persistRevokedListNonBlocking();
        this.sessionRegistry.markRevoked(payload.jti);
        return true;
      }
    } catch {
      // Ignore already expired or malformed token on logout
    }
    return false;
  }

  // ------------------------------------------------------- 1. Google OAuth

  async loginWithGoogle(
    idToken: string,
    loginOpts?: {
      expectedNonce?: string;
      intent?: AuthIntent;
      userAgent?: string | null;
      verifyFn?: typeof verifyGoogleIdToken;
      resolveFn?: (gmail: string) => Promise<{ address: string; agentId?: string; agentName?: string }>;
    }
  ): Promise<Session> {
    const cleanToken = (idToken || '').trim();
    if (!cleanToken) {
      throw new UnauthorizedException({
        ok: false,
        error: 'A cryptographically signed Google OAuth id_token is required.',
      });
    }

    const verifyFn = loginOpts?.verifyFn ?? verifyGoogleIdToken;
    const verified = await verifyFn(cleanToken, loginOpts?.expectedNonce);

    // Prune expired entries & enforce single-use replay protection when an OIDC nonce was bound
    const now = Date.now();
    for (const [fp, expAt] of this.consumedGoogleTokens) {
      if (expAt < now) this.consumedGoogleTokens.delete(fp);
    }
    if (this.consumedGoogleTokens.size > 5000) this.consumedGoogleTokens.clear();

    if (loginOpts?.expectedNonce && verified.tokenFingerprint) {
      if (this.consumedGoogleTokens.has(verified.tokenFingerprint)) {
        const replayMsg =
          'This Google sign-in token was already exchanged. Please initiate a fresh sign-in.';
        throw new UnauthorizedException({
          ok: false,
          code: 'OAUTH_TOKEN_REPLAYED',
          message: replayMsg,
          error: replayMsg,
        });
      }
      this.consumedGoogleTokens.set(
        verified.tokenFingerprint,
        now + GOOGLE_TOKEN_REPLAY_TTL_MS
      );
    }

    const resolveFn = loginOpts?.resolveFn ?? ((email: string) => this.resolveUserByGmail(email));
    const resolved = await resolveFn(verified.email);
    const hasOnChainVault = Boolean(resolved.address && resolved.agentId);

    const session = await this.issueSessionForUser(
      {
        gmail: verified.email,
        sub: verified.sub,
        name: verified.name,
        picture: verified.picture,
        address: resolved.address,
        agentId: resolved.agentId,
        agentName: resolved.agentName,
        kind: 'user',
        method: 'google',
      },
      USER_SESSION_SECONDS,
      { userAgent: loginOpts?.userAgent }
    );

    return {
      ...session,
      isExistingAccount: hasOnChainVault,
      hasOnChainVault,
    };
  }

  invalidateUserResolutionCache(gmail?: string | null): void {
    const clean = (gmail || '').trim().toLowerCase();
    if (clean) this.unboundResolutionCache.delete(clean);
  }

  /**
   * Hydrates an older pre-onboarding Google session JWT (`address: ""`) if the user has since
   * completed Passkey + `IIdentityV2` onboarding, using a short TTL cache to avoid repeated RPC calls.
   */
  async hydrateUnboundUser(user: AuthUser): Promise<AuthUser> {
    if (user.kind === 'agent' || (user.address && user.address.startsWith('0x')) || !user.gmail) {
      return user;
    }
    const cleanGmail = user.gmail.trim().toLowerCase();
    const now = Date.now();
    const cached = this.unboundResolutionCache.get(cleanGmail);
    let resolved: { address: string; agentId?: string; agentName?: string };
    if (cached && cached.expiresAt > now) {
      resolved = cached.resolved;
    } else {
      resolved = await this.resolveUserByGmail(cleanGmail).catch(() => ({ address: '' }));
      if (this.unboundResolutionCache.size > 5000) {
        this.unboundResolutionCache.clear();
      }
      this.unboundResolutionCache.set(cleanGmail, {
        resolved,
        expiresAt: now + UNBOUND_HYDRATE_TTL_MS,
      });
    }
    if (!resolved.address || !resolved.address.startsWith('0x')) {
      return user;
    }
    return {
      ...user,
      address: resolved.address,
      agentId: resolved.agentId || user.agentId,
      agentName: resolved.agentName || user.agentName,
    };
  }

  /**
   * Maps a verified Google OAuth email to its Passkey owner address (`0x...`) and
   * on-chain verified Agent (`IIdentityV2`) on Sui Testnet, if already onboarded.
   */
  async resolveUserByGmail(
    gmail: string
  ): Promise<{ address: string; agentId?: string; agentName?: string }> {
    const cleanGmail = gmail.trim().toLowerCase();
    const [agentRows, userRecord] = await Promise.all([
      getIWalletAgentsForUser(cleanGmail),
      getUserRecordByAddressOrEmail(cleanGmail),
    ]);

    const parsePrefs = (raw?: string | null): Record<string, any> => {
      if (!raw) return {};
      try {
        return JSON.parse(raw) || {};
      } catch {
        return {};
      }
    };

    const gmailPrefs = parsePrefs(userRecord?.preferences_json);

    const candidateIds = Array.from(
      new Set(
        [
          ...agentRows.map((r) => r.identity_id),
          userRecord?.iwallet_identity_id,
        ].filter((id): id is string => Boolean(id && id.trim().startsWith('0x')))
      )
    );

    for (const candidateId of candidateIds) {
      const onChain = await fetchOnChainIWalletForAddress(candidateId).catch(() => null);
      if (onChain && onChain.identityId) {
        const verifiedId = onChain.identityId.toLowerCase();
        const onChainOwner = (onChain.owner || '').trim().toLowerCase();
        const custodyMode = getAgentCustodyMode(onChain.storedAgent);

        let ownerPrefs = gmailPrefs;
        if (
          onChainOwner &&
          (!userRecord?.user_address ||
            userRecord.user_address.trim().toLowerCase() !== onChainOwner ||
            !ownerPrefs.passkeyPublicKey)
        ) {
          const ownerRec = await getUserRecordByAddressOrEmail(onChainOwner).catch(() => null);
          const parsedOwnerPrefs = parsePrefs(ownerRec?.preferences_json);
          if (parsedOwnerPrefs.passkeyPublicKey) {
            ownerPrefs = parsedOwnerPrefs;
          }
        }

        const passkeyOk =
          onChainOwner !== gasStationAddress.toLowerCase() &&
          isVerifiedPasskeyBinding({
            passkeyAddress: onChainOwner,
            passkeyPublicKey: ownerPrefs.passkeyPublicKey,
            passkeyCredentialId: ownerPrefs.passkeyCredentialId,
          });
        if (!passkeyOk || !isPasskeyManagedCustodyMode(custodyMode)) {
          continue;
        }
        return {
          address: onChainOwner,
          agentId: verifiedId,
          agentName: onChain.name,
        };
      }
    }

    // Zero-friction Testnet -> Mainnet auto-migration for reserved early users:
    // if no Mainnet vault exists in DB yet, automatically adopt or provision their reserved
    // Mainnet Vault + <subname>.iwallet.sui using their existing Passkey + public Poseidon commitment.
    if (SUI_NETWORK === 'mainnet' && cleanGmail) {
      const migrated = await autoMigrateReservedTestnetUserToMainnet({
        gmail: cleanGmail,
      }).catch((err) => {
        console.warn('[auth] Reserved Mainnet auto-migration skipped:', err);
        return null;
      });
      if (migrated?.identityId && migrated?.passkeyAddress) {
        return {
          address: migrated.passkeyAddress,
          agentId: migrated.identityId,
          agentName: migrated.agentName,
        };
      }
    }

    return {
      address: '',
    };
  }

  // ------------------------------------------------ 2. Agent Groth16 ZK Auth

  private newNonce(): string {
    return crypto.randomBytes(32).toString('hex');
  }

  private sweep() {
    const now = Date.now();
    for (const [k, c] of this.challenges) if (c.expiresAt < now) this.challenges.delete(k);
    if (this.challenges.size > 5000) this.challenges.clear();
  }

  createAgentChallenge(agentId: string) {
    const id = String(agentId || '').trim().toLowerCase();
    if (!/^0x[0-9a-f]{64}$/.test(id)) {
      throw new UnauthorizedException({
        ok: false,
        error: 'agentId must be a 0x... IIdentityV2 object id',
      });
    }
    this.sweep();
    const nonce = this.newNonce();
    const expires = new Date(Date.now() + CHALLENGE_SECONDS * 1000);
    this.challenges.set(nonce, { kind: 'agent', subject: id, expiresAt: expires.getTime() });
    return {
      nonce,
      expiresAt: expires.toISOString(),
      circuit: { publicSignals: ['identity_hash', 'intent_hash'], amount: '0', recipient: id },
    };
  }

  private redeem(nonce: string, kind: Challenge['kind'], subject: string): Challenge {
    const c = this.challenges.get(nonce);
    this.challenges.delete(nonce);
    if (!c || c.kind !== kind || c.subject !== subject.toLowerCase() || c.expiresAt < Date.now()) {
      throw new Error('Challenge is invalid, already used or expired. Request a new one.');
    }
    return c;
  }

  async loginWithAgentProof(
    agentId: string,
    nonce: string,
    proof: unknown,
    publicSignals: unknown
  ): Promise<Session> {
    const id = String(agentId || '').trim().toLowerCase();
    this.redeem(String(nonce || ''), 'agent', id);
    const agent = await verifyAgentAuthProof({
      agentId: id,
      nonceHex: String(nonce),
      proof,
      publicSignals,
    });
    return this.issueSessionForUser(
      {
        gmail: '',
        sub: agent.agentId,
        address: agent.ownerAddress,
        kind: 'agent',
        agentId: agent.agentId,
        agentName: agent.agentName,
        method: 'agent-zk',
      },
      AGENT_SESSION_SECONDS
    );
  }
}
