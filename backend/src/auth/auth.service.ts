import crypto from 'node:crypto';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { SignJWT, jwtVerify } from 'jose';
import {
  getIWalletAgentsForUser,
  getProtocolObjectId,
  saveProtocolObjectId,
} from '../db.js';
import { getUserRecordByAddressOrEmail, saveUserRecordToDb } from '../user_data.js';
import {
  autoMigrateReservedTestnetUserToMainnet,
  fetchOnChainIWalletForAddress,
  getAgentCustodyMode,
  isPasskeyManagedCustodyMode,
  isVerifiedPasskeyBinding,
  verifyAgentAuthProof,
} from '../iwallet_zk.js';
import { SUI_NETWORK, getAppleClientId } from '../utils/constants.js';
import { gasStationAddress } from '../gas-station/gas-station.service.js';
import { verifyAppleIdToken } from './apple-jwt.js';
import {
  dispatchNewAccountWelcomeEmail,
  sendAccountWelcomeEmail,
  sendAuthOtpEmail,
} from './email-delivery.service.js';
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

export type OAuthProvider = 'google' | 'apple' | 'email';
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

interface AppleOAuthPendingState {
  nonce: string;
  intent: AuthIntent;
  redirectUri: string;
  expiresAt: number;
}

interface PendingGoogleProfile {
  sub: string;
  email: string;
  name?: string;
  picture?: string;
}

interface EmailOtpChallenge {
  challengeId: string;
  email: string;
  codeHash: string;
  intent: AuthIntent;
  pendingGoogleProfile?: PendingGoogleProfile;
  attempts: number;
  maxAttempts: number;
  createdAt: number;
  expiresAt: number;
}

const APPLE_STATE_TTL_MS = 10 * 60 * 1000;
const EMAIL_OTP_TTL_MS = 10 * 60 * 1000;
const EMAIL_OTP_MAX_ATTEMPTS = 5;
const SIMPLE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export interface GoogleSignupVerificationRequired {
  requiresEmailVerification: true;
  provider: 'google';
  challengeId: string;
  email: string;
  name?: string;
  picture?: string;
  expiresInSeconds: number;
  deliveryMode: 'resend' | 'brevo' | 'dev_console';
  devCode?: string;
  isExistingAccount: boolean;
  hasOnChainVault: boolean;
}

export type GoogleLoginResult = Session | GoogleSignupVerificationRequired;

export function isGoogleVerificationRequired(
  result: GoogleLoginResult
): result is GoogleSignupVerificationRequired {
  return (
    'requiresEmailVerification' in result &&
    result.requiresEmailVerification === true
  );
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
const MAX_UNBOUND_CACHE_ENTRIES = 4_000;
const MAX_AUTH_MAP_ENTRIES = 10_000;
const MAX_PERSISTED_REVOKED_JTIS = 2_500;
const REVOKED_PERSIST_DEBOUNCE_MS = 250;

function pruneExpiredEntries<V>(map: Map<string, V>, getExpMs: (v: V) => number, maxEntries: number): void {
  if (map.size <= maxEntries) return;
  const now = Date.now();
  for (const [k, v] of map) {
    if (getExpMs(v) <= now) map.delete(k);
  }
  if (map.size > maxEntries) {
    const excess = map.size - maxEntries;
    let removed = 0;
    for (const k of map.keys()) {
      map.delete(k);
      removed += 1;
      if (removed >= excess) break;
    }
  }
}

@Injectable()
export class AuthService {
  private secretPromise: Promise<Uint8Array> | null = null;
  private ephemeralTestMode = false;
  private revokedHydrated = false;
  private revokedLoadPromise: Promise<void> | null = null;
  private revokedPersistTimer: ReturnType<typeof setTimeout> | null = null;
  public sessionRegistry = new SessionRegistry();
  private readonly challenges = new Map<string, Challenge>();
  private readonly appleOAuthStates = new Map<string, AppleOAuthPendingState>();
  private readonly emailOtpById = new Map<string, EmailOtpChallenge>();
  private readonly latestOtpIdByEmail = new Map<string, string>();
  private readonly consumedGoogleTokens = new Map<string, number>();
  private readonly revokedSessionJtis = new Map<string, number>();
  private readonly unboundResolutionCache = new Map<
    string,
    { resolved: { address: string; agentId?: string; agentName?: string }; expiresAt: number }
  >();
  private readonly resolveUserInFlight = new Map<
    string,
    Promise<{ address: string; agentId?: string; agentName?: string }>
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
    if (!this.revokedLoadPromise) {
      this.revokedLoadPromise = (async () => {
        try {
          const raw = await getProtocolObjectId(REVOKED_JTI_DB_KEY, '');
          if (raw) {
            const parsed = JSON.parse(raw) as Array<[string, number]>;
            const now = Date.now();
            if (Array.isArray(parsed)) {
              for (const [jti, expMs] of parsed) {
                if (typeof jti === 'string' && typeof expMs === 'number' && expMs > now) {
                  this.revokedSessionJtis.set(jti, expMs);
                }
              }
            }
          }
        } catch {
          // ignore offline or cold DB
        } finally {
          this.revokedHydrated = true;
          this.revokedLoadPromise = null;
        }
      })();
    }
    return this.revokedLoadPromise;
  }

  private persistRevokedListNonBlocking(): void {
    if (this.ephemeralTestMode || this.revokedPersistTimer) return;
    this.revokedPersistTimer = setTimeout(() => {
      this.revokedPersistTimer = null;
      const now = Date.now();
      for (const [k, exp] of this.revokedSessionJtis) {
        if (exp <= now) this.revokedSessionJtis.delete(k);
      }
      if (this.revokedSessionJtis.size > MAX_PERSISTED_REVOKED_JTIS) {
        const excess = this.revokedSessionJtis.size - MAX_PERSISTED_REVOKED_JTIS;
        let removed = 0;
        for (const k of this.revokedSessionJtis.keys()) {
          this.revokedSessionJtis.delete(k);
          removed += 1;
          if (removed >= excess) break;
        }
      }
      const entries = [...this.revokedSessionJtis.entries()];
      void saveProtocolObjectId(
        REVOKED_JTI_DB_KEY,
        JSON.stringify(entries),
        'Revoked session JTIs for server-side Sign Out enforcement'
      ).catch(() => {});
    }, REVOKED_PERSIST_DEBOUNCE_MS);
    this.revokedPersistTimer.unref?.();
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
            : payload.method === 'email'
              ? 'email'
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
      sendOtpFn?: typeof sendAuthOtpEmail;
    }
  ): Promise<GoogleLoginResult> {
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
    pruneExpiredEntries(this.consumedGoogleTokens, (expAt) => expAt, MAX_AUTH_MAP_ENTRIES);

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

    // Confirm email ownership with a 6-digit verification code during signup
    // (whether the user clicked Sign up with Google or is creating a brand-new account).
    if (loginOpts?.intent === 'signup' || !hasOnChainVault) {
      const otp = await this.createAndSendEmailOtpChallenge({
        email: verified.email,
        intent: 'signup',
        pendingGoogleProfile: {
          sub: verified.sub,
          email: verified.email,
          ...(verified.name ? { name: verified.name } : {}),
          ...(verified.picture ? { picture: verified.picture } : {}),
        },
        sendFn: loginOpts?.sendOtpFn,
        skipCooldown: true,
      });

      return {
        requiresEmailVerification: true,
        provider: 'google',
        challengeId: otp.challengeId,
        email: otp.email,
        ...(verified.name ? { name: verified.name } : {}),
        ...(verified.picture ? { picture: verified.picture } : {}),
        expiresInSeconds: otp.expiresInSeconds,
        deliveryMode: otp.deliveryMode,
        ...(otp.devCode ? { devCode: otp.devCode } : {}),
        isExistingAccount: hasOnChainVault,
        hasOnChainVault,
      };
    }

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

  // ------------------------------------------------------- 1b. Apple OAuth

  startAppleOAuth(params: {
    redirectUri: string;
    intent?: AuthIntent;
    clientIdOverride?: string;
  }): { authorizeUrl: string; state: string; expiresAt: string } {
    const clientId = (params.clientIdOverride ?? getAppleClientId()).trim();
    if (!clientId) {
      throw new Error(
        'APPLE_NOT_CONFIGURED: Set APPLE_CLIENT_ID in backend/.env to enable Sign in with Apple.'
      );
    }
    const redirectUri = String(params.redirectUri || '').trim();
    if (!/^https?:\/\/[^/\s]+/i.test(redirectUri)) {
      throw new Error('Invalid Apple redirectUri');
    }

    pruneExpiredEntries(this.appleOAuthStates, (s) => s.expiresAt, MAX_AUTH_MAP_ENTRIES);
    const state = crypto.randomBytes(32).toString('hex');
    const nonce = crypto.randomBytes(32).toString('hex');
    const expiresAtMs = Date.now() + APPLE_STATE_TTL_MS;
    this.appleOAuthStates.set(state, {
      nonce,
      intent: params.intent === 'signup' ? 'signup' : 'login',
      redirectUri,
      expiresAt: expiresAtMs,
    });

    const hashedNonce = crypto.createHash('sha256').update(nonce, 'utf8').digest('hex');
    const query = new URLSearchParams({
      response_type: 'code id_token',
      response_mode: 'form_post',
      client_id: clientId,
      redirect_uri: redirectUri,
      state,
      scope: 'name email',
      nonce: hashedNonce,
    });

    return {
      authorizeUrl: `https://appleid.apple.com/auth/authorize?${query.toString()}`,
      state,
      expiresAt: new Date(expiresAtMs).toISOString(),
    };
  }

  async loginWithApple(params: {
    idToken: string;
    state?: string;
    expectedNonce?: string;
    userJson?: string | Record<string, any> | null;
    userAgent?: string | null;
    verifyFn?: typeof verifyAppleIdToken;
    resolveFn?: (email: string) => Promise<{ address: string; agentId?: string; agentName?: string }>;
  }): Promise<Session> {
    const cleanToken = String(params.idToken || '').trim();
    if (!cleanToken) {
      throw new UnauthorizedException({
        ok: false,
        error: 'A signed Apple OIDC id_token is required.',
      });
    }

    let expectedNonce = params.expectedNonce?.trim() || undefined;
    const rawState = String(params.state || '').trim();
    if (rawState) {
      const pending = this.appleOAuthStates.get(rawState);
      this.appleOAuthStates.delete(rawState);
      if (!pending || pending.expiresAt < Date.now()) {
        throw new Error('OAUTH_NONCE_MISMATCH: Apple sign-in state expired or was already used.');
      }
      expectedNonce = pending.nonce;
    }

    let optionalDisplayName: string | undefined;
    if (params.userJson) {
      try {
        const parsed =
          typeof params.userJson === 'string' ? JSON.parse(params.userJson) : params.userJson;
        const first = String(parsed?.name?.firstName || '').trim();
        const last = String(parsed?.name?.lastName || '').trim();
        const combined = [first, last].filter(Boolean).join(' ').trim();
        if (combined) optionalDisplayName = combined.slice(0, 80);
      } catch {
        // Ignore malformed optional Apple user payload
      }
    }

    const verifyFn = params.verifyFn ?? verifyAppleIdToken;
    const verified = await verifyFn(cleanToken, expectedNonce, optionalDisplayName);

    const now = Date.now();
    pruneExpiredEntries(this.consumedGoogleTokens, (expAt) => expAt, MAX_AUTH_MAP_ENTRIES);
    if (verified.tokenFingerprint) {
      if (this.consumedGoogleTokens.has(verified.tokenFingerprint)) {
        throw new Error('OAUTH_TOKEN_REPLAYED: This Apple sign-in token was already exchanged.');
      }
      this.consumedGoogleTokens.set(verified.tokenFingerprint, now + GOOGLE_TOKEN_REPLAY_TTL_MS);
    }

    const resolveFn = params.resolveFn ?? ((email: string) => this.resolveUserByGmail(email));
    const resolved = await resolveFn(verified.email);
    const hasOnChainVault = Boolean(resolved.address && resolved.agentId);

    const session = await this.issueSessionForUser(
      {
        gmail: verified.email,
        sub: verified.sub,
        name: verified.name,
        address: resolved.address,
        agentId: resolved.agentId,
        agentName: resolved.agentName,
        kind: 'user',
        method: 'apple',
      },
      USER_SESSION_SECONDS,
      { userAgent: params.userAgent }
    );

    return {
      ...session,
      isExistingAccount: hasOnChainVault,
      hasOnChainVault,
    };
  }

  // ------------------------------------------------ 1c. Personal Email OTP

  private async hashEmailOtp(email: string, code: string): Promise<string> {
    const secret = await this.getSecret();
    return crypto
      .createHmac('sha256', secret)
      .update(`email-otp:${email}:${code}`, 'utf8')
      .digest('hex');
  }

  private async createAndSendEmailOtpChallenge(params: {
    email: string;
    intent: AuthIntent;
    pendingGoogleProfile?: PendingGoogleProfile;
    sendFn?: typeof sendAuthOtpEmail;
    skipCooldown?: boolean;
  }): Promise<{
    challengeId: string;
    email: string;
    expiresInSeconds: number;
    deliveryMode: 'resend' | 'brevo' | 'dev_console';
    devCode?: string;
  }> {
    const cleanEmail = String(params.email || '').trim().toLowerCase();
    if (!SIMPLE_EMAIL_RE.test(cleanEmail) || cleanEmail.length > 160) {
      throw new Error('EMAIL_INVALID: Please enter a valid personal email address.');
    }

    pruneExpiredEntries(this.emailOtpById, (c) => c.expiresAt, MAX_AUTH_MAP_ENTRIES);

    const prevId = this.latestOtpIdByEmail.get(cleanEmail);
    let carriedGoogleProfile = params.pendingGoogleProfile;
    if (prevId) {
      const prev = this.emailOtpById.get(prevId);
      const cooldownMs =
        params.skipCooldown || this.ephemeralTestMode
          ? 0
          : process.env.NODE_ENV === 'production'
            ? 30_000
            : 5_000;
      if (prev && Date.now() - prev.createdAt < cooldownMs) {
        throw new Error('EMAIL_OTP_COOLDOWN: Please wait a moment before requesting another code.');
      }
      if (
        !carriedGoogleProfile &&
        params.intent === 'signup' &&
        prev?.pendingGoogleProfile &&
        prev.expiresAt > Date.now()
      ) {
        carriedGoogleProfile = prev.pendingGoogleProfile;
      }
      this.emailOtpById.delete(prevId);
    }

    const code = String(crypto.randomInt(100_000, 1_000_000));
    const challengeId = crypto.randomUUID();
    const now = Date.now();
    const codeHash = await this.hashEmailOtp(cleanEmail, code);

    this.emailOtpById.set(challengeId, {
      challengeId,
      email: cleanEmail,
      codeHash,
      intent: params.intent,
      ...(carriedGoogleProfile ? { pendingGoogleProfile: carriedGoogleProfile } : {}),
      attempts: 0,
      maxAttempts: EMAIL_OTP_MAX_ATTEMPTS,
      createdAt: now,
      expiresAt: now + EMAIL_OTP_TTL_MS,
    });
    this.latestOtpIdByEmail.set(cleanEmail, challengeId);

    const sendFn = params.sendFn ?? sendAuthOtpEmail;
    let delivery;
    try {
      delivery = await sendFn({
        to: cleanEmail,
        code,
        expiresMinutes: Math.round(EMAIL_OTP_TTL_MS / 60_000),
        purpose: params.intent,
        provider: carriedGoogleProfile ? 'google' : 'email',
      });
    } catch (err) {
      this.emailOtpById.delete(challengeId);
      if (this.latestOtpIdByEmail.get(cleanEmail) === challengeId) {
        this.latestOtpIdByEmail.delete(cleanEmail);
      }
      throw err;
    }

    return {
      challengeId,
      email: cleanEmail,
      expiresInSeconds: Math.round(EMAIL_OTP_TTL_MS / 1000),
      deliveryMode: delivery.deliveryMode,
      ...(delivery.devCode ? { devCode: delivery.devCode } : {}),
    };
  }

  private async dispatchSignupWelcomeEmail(params: {
    email: string;
    displayName?: string | null;
    authMethod: 'google' | 'email';
    resolvedAddress?: string;
    resolvedAgentName?: string;
    welcomeSendFn?: typeof sendAccountWelcomeEmail;
  }): Promise<void> {
    const cleanEmail = params.email.trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes('@')) return;

    // Keep offline unit tests fast & isolated unless a custom welcomeSendFn is supplied
    if (this.ephemeralTestMode && !params.welcomeSendFn) {
      return;
    }

    if (params.welcomeSendFn) {
      await dispatchNewAccountWelcomeEmail({
        to: cleanEmail,
        displayName: params.displayName || null,
        handle: params.resolvedAgentName || null,
        authMethod: params.authMethod,
        sendFn: params.welcomeSendFn,
      });
      return;
    }

    const existingRec = await getUserRecordByAddressOrEmail(cleanEmail).catch(() => null);
    let alreadySentAt: string | null = null;
    if (existingRec?.preferences_json) {
      try {
        const parsed = JSON.parse(existingRec.preferences_json);
        if (typeof parsed?.welcomeEmailSentAt === 'string' && parsed.welcomeEmailSentAt) {
          alreadySentAt = parsed.welcomeEmailSentAt;
        }
      } catch {
        // ignore malformed prefs
      }
    }
    if (alreadySentAt) return;

    const existingHandle =
      existingRec?.iwallet_suins_name ||
      existingRec?.iwallet_agent_name ||
      params.resolvedAgentName ||
      null;

    await dispatchNewAccountWelcomeEmail({
      to: cleanEmail,
      displayName: params.displayName || null,
      handle: existingHandle,
      suinsName: existingRec?.iwallet_suins_name || null,
      authMethod: params.authMethod,
      alreadySentAt,
      markSent: async (sentAtIso) => {
        await saveUserRecordToDb({
          userAddress: params.resolvedAddress || `gmail:${cleanEmail}`,
          gmailEmail: cleanEmail,
          authMode: params.authMethod === 'google' ? 'google_oauth' : 'email_otp',
          preferencesJson: JSON.stringify({ welcomeEmailSentAt: sentAtIso }),
        });
      },
    });
  }

  async startEmailOtp(params: {
    email: string;
    intent?: AuthIntent;
    sendFn?: typeof sendAuthOtpEmail;
  }): Promise<{
    challengeId: string;
    email: string;
    expiresInSeconds: number;
    deliveryMode: 'resend' | 'brevo' | 'dev_console';
    devCode?: string;
  }> {
    return this.createAndSendEmailOtpChallenge({
      email: params.email,
      intent: params.intent === 'signup' ? 'signup' : 'login',
      sendFn: params.sendFn,
    });
  }

  async verifyEmailOtp(params: {
    email: string;
    code: string;
    challengeId?: string;
    userAgent?: string | null;
    resolveFn?: (email: string) => Promise<{ address: string; agentId?: string; agentName?: string }>;
    welcomeSendFn?: typeof sendAccountWelcomeEmail;
  }): Promise<Session> {
    const cleanEmail = String(params.email || '').trim().toLowerCase();
    const cleanCode = String(params.code || '').replace(/\s+/g, '').trim();
    if (!SIMPLE_EMAIL_RE.test(cleanEmail)) {
      throw new Error('EMAIL_INVALID: Please enter a valid email address.');
    }
    if (!/^\d{6}$/.test(cleanCode)) {
      throw new Error('EMAIL_OTP_INVALID: Enter the 6-digit verification code sent to your email.');
    }

    const targetId =
      (params.challengeId && params.challengeId.trim()) ||
      this.latestOtpIdByEmail.get(cleanEmail) ||
      '';
    const challenge = targetId ? this.emailOtpById.get(targetId) : undefined;
    if (!challenge || challenge.email !== cleanEmail || challenge.expiresAt < Date.now()) {
      if (targetId) this.emailOtpById.delete(targetId);
      throw new Error('EMAIL_OTP_EXPIRED: Your verification code expired. Request a new code.');
    }

    challenge.attempts += 1;
    const submittedHash = await this.hashEmailOtp(cleanEmail, cleanCode);
    const bufA = Buffer.from(submittedHash, 'utf8');
    const bufB = Buffer.from(challenge.codeHash, 'utf8');
    const matched = bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);

    if (!matched) {
      if (challenge.attempts >= challenge.maxAttempts) {
        this.emailOtpById.delete(challenge.challengeId);
        if (this.latestOtpIdByEmail.get(cleanEmail) === challenge.challengeId) {
          this.latestOtpIdByEmail.delete(cleanEmail);
        }
        throw new Error(
          'EMAIL_OTP_LOCKED: Too many incorrect attempts. Please request a fresh code.'
        );
      }
      throw new Error('EMAIL_OTP_INVALID: That verification code is incorrect. Please try again.');
    }

    // Consume single-use OTP immediately upon match
    this.emailOtpById.delete(challenge.challengeId);
    if (this.latestOtpIdByEmail.get(cleanEmail) === challenge.challengeId) {
      this.latestOtpIdByEmail.delete(cleanEmail);
    }

    const resolveFn = params.resolveFn ?? ((email: string) => this.resolveUserByGmail(email));
    const resolved = await resolveFn(cleanEmail);
    const hasOnChainVault = Boolean(resolved.address && resolved.agentId);

    const googleProfile = challenge.pendingGoogleProfile;
    const authMethod: 'google' | 'email' = googleProfile ? 'google' : 'email';
    const displayName = googleProfile?.name || cleanEmail.split('@')[0];
    const sub =
      googleProfile?.sub ||
      `email:${crypto
        .createHash('sha256')
        .update(cleanEmail, 'utf8')
        .digest('hex')
        .slice(0, 32)}`;

    const session = await this.issueSessionForUser(
      {
        gmail: cleanEmail,
        sub,
        name: displayName,
        ...(googleProfile?.picture ? { picture: googleProfile.picture } : {}),
        address: resolved.address,
        agentId: resolved.agentId,
        agentName: resolved.agentName,
        kind: 'user',
        method: authMethod,
      },
      USER_SESSION_SECONDS,
      { userAgent: params.userAgent }
    );

    // Send a one-time welcome email as soon as signup email verification succeeds
    // (for both Google signup and personal email signup).
    if (challenge.intent === 'signup' || !hasOnChainVault) {
      const welcomeWork = this.dispatchSignupWelcomeEmail({
        email: cleanEmail,
        displayName,
        authMethod,
        resolvedAddress: resolved.address,
        resolvedAgentName: resolved.agentName,
        welcomeSendFn: params.welcomeSendFn,
      });
      if (params.welcomeSendFn) {
        await welcomeWork;
      } else {
        void welcomeWork.catch(() => {});
      }
    }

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
      pruneExpiredEntries(
        this.unboundResolutionCache,
        (entry) => entry.expiresAt,
        MAX_UNBOUND_CACHE_ENTRIES
      );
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
    const inflight = this.resolveUserInFlight.get(cleanGmail);
    if (inflight) return inflight;
    const work = this.resolveUserByGmailUncoalesced(cleanGmail);
    this.resolveUserInFlight.set(cleanGmail, work);
    try {
      return await work;
    } finally {
      if (this.resolveUserInFlight.get(cleanGmail) === work) {
        this.resolveUserInFlight.delete(cleanGmail);
      }
    }
  }

  private async resolveUserByGmailUncoalesced(
    cleanGmail: string
  ): Promise<{ address: string; agentId?: string; agentName?: string }> {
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
    pruneExpiredEntries(this.challenges, (c) => c.expiresAt, MAX_AUTH_MAP_ENTRIES);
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
