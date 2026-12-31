/**
 * Hardened, zero-localStorage-token fetch() wrapper for the iWallet backend.
 *
 * Security & Multi-Tab Isolation Invariants:
 * 1. NEVER stores raw bearer session JWTs or OAuth `id_token` secrets in `localStorage`.
 * 2. Keeps short-lived bearer tokens strictly in per-tab JS memory (`inMemorySessionByOrigin`)
 *    backed by the first-party `HttpOnly; SameSite=Lax` `iwallet_session` cookie (`credentials: 'include'`)
 *    served via `/auth/*` on the frontend origin (immune to cross-site / mobile ITP cookie blocking).
 * 3. Stores only non-sensitive principal metadata (`jti`, `expiresAt`, `user` — NO `token`) in
 *    tab-scoped `sessionStorage`, and attaches `X-Session-Id` on every request so backend
 *    `AsyncLocalStorage<AgentExecutionContext>` isolates concurrent tabs & users cleanly.
 */
import { getOrCreateTabSessionId } from './sessionStore';

const LEGACY_GOOGLE_JWT_KEY = 'iwallet_google_id_token';
const LEGACY_LOCAL_SESSION_KEY = 'iwallet_backend_session';
const TAB_SESSION_META_KEY = 'iwallet:session_meta';
const TAB_SIGNED_OUT_KEY = 'iwallet:signed_out';
export const AUTH_EXPIRED_EVENT = 'iwallet-auth-expired';

export interface StoredSessionUser {
  address: string;
  gmail: string;
  sub?: string;
  name?: string;
  picture?: string;
  kind: 'user' | 'agent';
  method: string;
  agentId?: string;
  agentName?: string;
}

interface InMemorySessionEntry {
  token: string;
  jti?: string;
  expiresAt: string;
  origin: string;
  user?: StoredSessionUser;
}

interface TabSessionMetadata {
  jti?: string;
  expiresAt: string;
  origin: string;
  user?: StoredSessionUser;
}

export interface GoogleSessionExchangeResult {
  token: string;
  jti?: string;
  expiresAt: string;
  isExistingAccount?: boolean;
  hasOnChainVault?: boolean;
  user?: StoredSessionUser;
}

export interface GoogleSignupVerificationRequiredResult {
  requiresEmailVerification: true;
  provider: 'google';
  challengeId: string;
  email: string;
  name?: string;
  picture?: string;
  expiresInSeconds: number;
  deliveryMode: 'resend' | 'brevo' | 'dev_console';
  devCode?: string;
  isExistingAccount?: boolean;
  hasOnChainVault?: boolean;
}

export type GoogleAuthExchangeResponse =
  | GoogleSessionExchangeResult
  | GoogleSignupVerificationRequiredResult;

const inMemorySessionByOrigin = new Map<string, InMemorySessionEntry>();
const inflightRehydrateByOrigin = new Map<string, Promise<string | null>>();
let sessionRequests = new AbortController();
let lastSyncedCookieJti: string | null = null;
let lastAuthExpiredAt = 0;

// A response can finish parsing even after abort(). Check its signal before
// updating this tab or retrying an API call on behalf of the previous user.
function resetSessionRequests() {
  sessionRequests.abort();
  sessionRequests = new AbortController();
  inflightRehydrateByOrigin.clear();
}

function tabSignedOut(): boolean {
  try {
    return typeof window !== 'undefined' && window.sessionStorage.getItem(TAB_SIGNED_OUT_KEY) === '1';
  } catch {
    return false;
  }
}

function normalizeOriginKey(origin?: string): string {
  if (origin) return origin.replace(/\/$/, '');
  if (typeof window !== 'undefined') return window.location.origin;
  return 'default';
}

export function getSameOriginAuthBaseUrl(fallbackOrigin?: string): string {
  if (typeof window !== 'undefined' && window.location?.origin) {
    return window.location.origin.replace(/\/$/, '');
  }
  return normalizeOriginKey(fallbackOrigin);
}

function emitAuthExpiredEvent(origin: string): void {
  if (typeof window === 'undefined') return;
  const now = Date.now();
  if (now - lastAuthExpiredAt < 1500) return;
  lastAuthExpiredAt = now;
  window.dispatchEvent(new CustomEvent(AUTH_EXPIRED_EVENT, { detail: { origin } }));
}

function purgeLegacySharedTokenStorage(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(LEGACY_LOCAL_SESSION_KEY);
    window.localStorage.removeItem(LEGACY_GOOGLE_JWT_KEY);
    window.sessionStorage.removeItem(LEGACY_LOCAL_SESSION_KEY);
  } catch {
    // ignore storage access errors
  }
}

function clearTabSessionMetadata(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(TAB_SESSION_META_KEY);
  } catch {
    // ignore
  }
}

function migrateLegacySessionOnce(): void {
  if (typeof window === 'undefined') return;
  try {
    const legacyRaw =
      window.sessionStorage.getItem(LEGACY_LOCAL_SESSION_KEY) ||
      window.localStorage.getItem(LEGACY_LOCAL_SESSION_KEY);
    if (legacyRaw) {
      const parsed = JSON.parse(legacyRaw) as Partial<InMemorySessionEntry>;
      if (
        parsed?.token &&
        parsed.expiresAt &&
        new Date(parsed.expiresAt).getTime() - 30_000 > Date.now()
      ) {
        const orig = normalizeOriginKey(parsed.origin);
        inMemorySessionByOrigin.set(orig, {
          token: parsed.token,
          jti: parsed.jti,
          expiresAt: parsed.expiresAt,
          origin: orig,
          user: parsed.user,
        });
        const meta: TabSessionMetadata = {
          ...(parsed.jti ? { jti: parsed.jti } : {}),
          expiresAt: parsed.expiresAt,
          origin: orig,
          ...(parsed.user ? { user: parsed.user } : {}),
        };
        window.sessionStorage.setItem(TAB_SESSION_META_KEY, JSON.stringify(meta));
      }
    }
  } catch {
    // ignore malformed legacy JSON
  } finally {
    purgeLegacySharedTokenStorage();
  }
}

function readTabMetadata(origin?: string): TabSessionMetadata | null {
  if (typeof window === 'undefined') return null;
  migrateLegacySessionOnce();
  try {
    const raw = window.sessionStorage.getItem(TAB_SESSION_META_KEY);
    if (!raw) return null;
    const meta = JSON.parse(raw) as TabSessionMetadata;
    if (
      meta?.expiresAt &&
      (!origin || !meta.origin || meta.origin === normalizeOriginKey(origin)) &&
      new Date(meta.expiresAt).getTime() - 30_000 > Date.now()
    ) {
      return meta;
    }
  } catch {
    // ignore
  }
  return null;
}

function loadInMemorySession(origin?: string): InMemorySessionEntry | null {
  migrateLegacySessionOnce();
  const targetOrigin = origin ? normalizeOriginKey(origin) : null;
  const candidates = targetOrigin
    ? [inMemorySessionByOrigin.get(targetOrigin)]
    : [...inMemorySessionByOrigin.values()];
  for (const s of candidates) {
    if (s?.token && new Date(s.expiresAt).getTime() - 30_000 > Date.now()) {
      return s;
    }
  }
  return null;
}

export function getStoredBackendSessionUser(): StoredSessionUser | null {
  const mem = loadInMemorySession();
  if (mem?.user) return mem.user;
  return readTabMetadata()?.user || null;
}

export function getStoredBackendSessionJti(): string | null {
  const mem = loadInMemorySession();
  if (mem?.jti) return mem.jti;
  return readTabMetadata()?.jti || null;
}

export function getActiveCompositeSessionHeader(): string {
  const tabId = getOrCreateTabSessionId();
  const jti = getStoredBackendSessionJti();
  return jti ? `${jti.slice(0, 16)}:${tabId}` : tabId;
}

function syncFirstPartyCookieInBackground(
  normOrigin: string,
  token: string,
  jti?: string
): void {
  if (typeof window === 'undefined' || !token) return;
  if (jti && jti === lastSyncedCookieJti) return;
  if (jti) lastSyncedCookieJti = jti;

  const authBase = getSameOriginAuthBaseUrl(normOrigin);
  void fetch(`${authBase}/auth/session?sync=1`, {
    method: 'GET',
    signal: sessionRequests.signal,
    credentials: 'include',
    headers: {
      Authorization: `Bearer ${token}`,
      'X-Session-Id': getOrCreateTabSessionId(),
    },
    cache: 'no-store',
  }).catch(() => {});
}

export function storeSession(
  origin: string,
  session: GoogleSessionExchangeResult,
  opts?: { skipCookieSync?: boolean }
) {
  resetSessionRequests();
  inMemorySessionByOrigin.clear();
  saveSession(origin, session, opts);
}

function saveSession(
  origin: string,
  session: GoogleSessionExchangeResult,
  opts?: { skipCookieSync?: boolean }
) {
  const normOrigin = normalizeOriginKey(origin);
  inMemorySessionByOrigin.set(normOrigin, {
    token: session.token,
    ...(session.jti ? { jti: session.jti } : {}),
    expiresAt: session.expiresAt,
    origin: normOrigin,
    ...(session.user ? { user: session.user } : {}),
  });

  if (typeof window !== 'undefined') {
    purgeLegacySharedTokenStorage();
    try {
      const safeMeta: TabSessionMetadata = {
        ...(session.jti ? { jti: session.jti } : {}),
        expiresAt: session.expiresAt,
        origin: normOrigin,
        ...(session.user ? { user: session.user } : {}),
      };
      window.sessionStorage.setItem(TAB_SESSION_META_KEY, JSON.stringify(safeMeta));
      window.sessionStorage.removeItem(TAB_SIGNED_OUT_KEY);
    } catch {
      // ignore
    }
  }

  if (opts?.skipCookieSync) {
    if (session.jti) lastSyncedCookieJti = session.jti;
  } else {
    syncFirstPartyCookieInBackground(normOrigin, session.token, session.jti);
  }
}

export function clearBackendSession() {
  resetSessionRequests();
  inMemorySessionByOrigin.clear();
  lastSyncedCookieJti = null;
  if (typeof window === 'undefined') return;
  purgeLegacySharedTokenStorage();
  clearTabSessionMetadata();
}

export async function revokeBackendSessionOnServer(origin: string): Promise<void> {
  const normOrigin = normalizeOriginKey(origin);
  const authBase = getSameOriginAuthBaseUrl(normOrigin);
  const existing = loadInMemorySession(normOrigin) || loadInMemorySession();
  clearBackendSession();
  try {
    window.sessionStorage.setItem(TAB_SIGNED_OUT_KEY, '1');
  } catch {
    // Storage may be unavailable.
  }
  try {
    await fetch(`${authBase}/auth/logout`, {
      method: 'POST',
      keepalive: true,
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'X-Session-Id': getOrCreateTabSessionId(),
        ...(existing?.token ? { Authorization: `Bearer ${existing.token}` } : {}),
      },
      body: JSON.stringify({ token: existing?.token || undefined }),
    });
  } catch {
    // Ignore offline error during local logout
  }
}

export async function exchangeGoogleIdTokenForSession(
  origin: string,
  params: {
    idToken: string;
    nonce?: string;
    intent?: 'login' | 'signup';
  }
): Promise<GoogleAuthExchangeResponse> {
  const normOrigin = normalizeOriginKey(origin);
  const authBase = getSameOriginAuthBaseUrl(normOrigin);
  const { signal } = sessionRequests;
  const res = await fetch(`${authBase}/auth/google`, {
    method: 'POST',
    signal,
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      'X-Session-Id': getOrCreateTabSessionId(),
    },
    body: JSON.stringify({
      idToken: params.idToken,
      ...(params.nonce ? { nonce: params.nonce } : {}),
      ...(params.intent ? { intent: params.intent } : {}),
    }),
  });
  const json = await res.json().catch(() => null);
  signal.throwIfAborted();
  if (
    res.ok &&
    json?.requiresEmailVerification === true &&
    typeof json?.challengeId === 'string' &&
    typeof json?.email === 'string'
  ) {
    return json as GoogleSignupVerificationRequiredResult;
  }
  if (!res.ok || !json?.token) {
    const raw = typeof json?.error === 'string' ? json.error.trim() : '';
    const leaksInternals =
      /(?:exceed_egress_quota|spend\s+caps?|upgrade\s+their\s+plan|project\s+is\s+restricted|supabase|postgrest|cloudflare|cf-db|memory-worker|D1_ERROR|SQLITE_|PGRST|getIWalletAgents|getUserRecord|relation\s+"|ECONNREFUSED|ETIMEDOUT)/i.test(
        raw
      );
    throw new Error(
      !raw || leaksInternals
        ? "We couldn't complete sign-in right now. Please try again in a moment."
        : raw
    );
  }
  storeSession(normOrigin, json, { skipCookieSync: true });
  return json as GoogleSessionExchangeResult;
}

export async function requestAppleAuthorizeUrl(
  origin: string,
  params: { redirectUri: string; intent?: 'login' | 'signup' }
): Promise<{ authorizeUrl: string; state: string }> {
  const normOrigin = normalizeOriginKey(origin);
  const authBase = getSameOriginAuthBaseUrl(normOrigin);
  const res = await fetch(`${authBase}/auth/apple/start`, {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      'X-Session-Id': getOrCreateTabSessionId(),
    },
    body: JSON.stringify({
      redirectUri: params.redirectUri,
      intent: params.intent || 'login',
    }),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || !json?.authorizeUrl) {
    throw new Error(
      (typeof json?.error === 'string' && json.error.trim()) ||
        'Sign in with Apple is currently unavailable.'
    );
  }
  return { authorizeUrl: String(json.authorizeUrl), state: String(json.state || '') };
}

export interface EmailOtpStartResult {
  challengeId: string;
  email: string;
  expiresInSeconds: number;
  deliveryMode: 'resend' | 'brevo' | 'dev_console';
  devCode?: string;
}

export async function startEmailOtpSignIn(
  origin: string,
  params: { email: string; intent?: 'login' | 'signup' }
): Promise<EmailOtpStartResult> {
  const normOrigin = normalizeOriginKey(origin);
  const authBase = getSameOriginAuthBaseUrl(normOrigin);
  const res = await fetch(`${authBase}/auth/email/start`, {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      'X-Session-Id': getOrCreateTabSessionId(),
    },
    body: JSON.stringify({
      email: params.email.trim(),
      intent: params.intent || 'login',
    }),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || !json?.challengeId) {
    throw new Error(
      (typeof json?.error === 'string' && json.error.trim()) ||
        'Could not send verification code. Check your email address and try again.'
    );
  }
  return json as EmailOtpStartResult;
}

export async function verifyEmailOtpSignIn(
  origin: string,
  params: { email: string; code: string; challengeId?: string }
): Promise<GoogleSessionExchangeResult> {
  const normOrigin = normalizeOriginKey(origin);
  const authBase = getSameOriginAuthBaseUrl(normOrigin);
  const { signal } = sessionRequests;
  const res = await fetch(`${authBase}/auth/email/verify`, {
    method: 'POST',
    signal,
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      'X-Session-Id': getOrCreateTabSessionId(),
    },
    body: JSON.stringify({
      email: params.email.trim(),
      code: params.code.trim(),
      ...(params.challengeId ? { challengeId: params.challengeId } : {}),
    }),
  });
  const json = await res.json().catch(() => null);
  signal.throwIfAborted();
  if (!res.ok || !json?.token) {
    throw new Error(
      (typeof json?.error === 'string' && json.error.trim()) ||
        'Invalid or expired verification code. Please try again.'
    );
  }
  storeSession(normOrigin, json, { skipCookieSync: true });
  return json as GoogleSessionExchangeResult;
}

export function hasActiveGoogleAuthSession(): boolean {
  if (typeof window === 'undefined' || tabSignedOut()) return false;
  if (loadInMemorySession() || readTabMetadata()) {
    return true;
  }
  // Check if any user-scoped profile exists while HttpOnly cookie re-hydrates on fresh tab open
  try {
    const lastUser = window.sessionStorage.getItem('iwallet:active_user_id');
    if (lastUser && window.localStorage.getItem(`iwallet:profile:${lastUser}`)) {
      return true;
    }
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith('iwallet:profile:')) {
        return true;
      }
    }
  } catch {
    // ignore
  }
  return false;
}

/**
 * Returns an active bearer token in memory, transparently re-hydrating from the first-party
 * `HttpOnly` `iwallet_session` cookie via `GET /auth/session` when a fresh tab opens or reloads.
 */
export async function ensureBackendSessionToken(
  origin: string,
  opts?: { forceRefresh?: boolean }
): Promise<string | null> {
  if (tabSignedOut()) return null;
  const normOrigin = normalizeOriginKey(origin);
  const authBase = getSameOriginAuthBaseUrl(normOrigin);
  const { signal } = sessionRequests;

  if (opts?.forceRefresh) {
    inMemorySessionByOrigin.delete(normOrigin);
  } else {
    const mem = loadInMemorySession(normOrigin) || loadInMemorySession();
    if (mem?.token) {
      return mem.token;
    }
  }

  let inflight = inflightRehydrateByOrigin.get(normOrigin);
  if (!inflight) {
    const expectedUser = getStoredBackendSessionUser();
    inflight = (async () => {
      try {
        const res = await fetch(`${authBase}/auth/session`, {
          method: 'GET',
          signal,
          credentials: 'include',
          headers: {
            'X-Session-Id': getOrCreateTabSessionId(),
          },
          cache: 'no-store',
        });
        if (signal.aborted) return null;
        if (res.status === 401 || res.status === 403) {
          inMemorySessionByOrigin.delete(normOrigin);
          clearTabSessionMetadata();
          emitAuthExpiredEvent(normOrigin);
          return null;
        }
        if (!res.ok) return null;
        const data = await res.json().catch(() => null);
        if (signal.aborted) return null;
        const session = data?.token ? data : data?.session;
        if (!session?.token || !session.expiresAt) return null;
        // Other tabs in this profile can change the shared cookie.
        if (expectedUser && (expectedUser.kind !== session.user?.kind ||
            (expectedUser.kind === 'agent'
              ? expectedUser.agentId !== session.user?.agentId
              : (expectedUser.gmail || '').toLowerCase() !== (session.user?.gmail || '').toLowerCase()))) {
          emitAuthExpiredEvent(normOrigin);
          return null;
        }
        saveSession(normOrigin, session, { skipCookieSync: true });
        return String(session.token);
      } catch {
        return null;
      } finally {
        if (!signal.aborted) inflightRehydrateByOrigin.delete(normOrigin);
      }
    })();
    inflightRehydrateByOrigin.set(normOrigin, inflight);
  }

  return inflight;
}

export async function backendFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const { signal } = sessionRequests;
  const baseForRelative =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'http://localhost';
  const normOrigin = normalizeOriginKey(new URL(input, baseForRelative).origin);
  const mem = loadInMemorySession(normOrigin) || loadInMemorySession();
  let token = mem?.token || null;

  if (!token) {
    token = await ensureBackendSessionToken(normOrigin);
    signal.throwIfAborted();
  }

  const send = async (bearer: string | null) =>
    fetch(input, {
      ...init,
      credentials: bearer ? init.credentials ?? 'include' : 'omit',
      headers: {
        ...Object.fromEntries(new Headers(init.headers).entries()),
        'X-Session-Id': getActiveCompositeSessionHeader(),
        ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
      },
    });

  let res = await send(token);
  if (res.status === 401) {
    signal.throwIfAborted();
    if (token) {
      const refreshed = await ensureBackendSessionToken(normOrigin, { forceRefresh: true });
      signal.throwIfAborted();
      if (refreshed && refreshed !== token) {
        res = await send(refreshed);
      }
    }
    if (res.status === 401 && !signal.aborted && !tabSignedOut()) {
      inMemorySessionByOrigin.delete(normOrigin);
      clearTabSessionMetadata();
      emitAuthExpiredEvent(normOrigin);
    }
  }
  return res;
}
