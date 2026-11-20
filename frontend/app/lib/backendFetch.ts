/**
 * Hardened fetch() wrapper for the iWallet backend.
 *
 * Every authenticated call carries a revocable JTI-bound backend SESSION JWT
 * (`Authorization: Bearer <session>`) AND `credentials: 'include'` (`HttpOnly; SameSite=Lax`
 * `iwallet_session` cookie), obtained by exchanging a fresh, nonce-verified Google OAuth
 * `id_token` once at `POST /auth/google` (after which the raw OAuth `id_token` is wiped).
 */
const GOOGLE_JWT_KEY = 'iwallet_google_id_token';
const SESSION_KEY = 'iwallet_backend_session';
const GMAIL_KEY = 'iwallet_google_gmail';

export interface StoredSessionUser {
  address: string;
  gmail: string;
  name?: string;
  picture?: string;
  kind: 'user' | 'agent';
  method: string;
  agentId?: string;
  agentName?: string;
}

interface StoredSession {
  token: string;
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

function read(key: string): string | null {
  if (typeof window === 'undefined') return null;
  return localStorage.getItem(key) || sessionStorage.getItem(key);
}

function wipeRawGoogleJwt(): void {
  if (typeof window === 'undefined') return;
  localStorage.removeItem(GOOGLE_JWT_KEY);
  sessionStorage.removeItem(GOOGLE_JWT_KEY);
}

function loadSession(origin?: string): StoredSession | null {
  if (typeof window === 'undefined') return null;
  const candidates = [localStorage.getItem(SESSION_KEY), sessionStorage.getItem(SESSION_KEY)];
  for (const raw of candidates) {
    if (!raw) continue;
    try {
      const s = JSON.parse(raw) as StoredSession;
      if (
        s?.token &&
        (!origin || !s.origin || s.origin === origin) &&
        new Date(s.expiresAt).getTime() - 30_000 > Date.now()
      ) {
        return s;
      }
    } catch {
      // ignore malformed entry
    }
  }
  return null;
}

export function getStoredBackendSessionUser(): StoredSessionUser | null {
  const s = loadSession();
  return s?.user || null;
}

export function storeSession(
  origin: string,
  session: { token: string; jti?: string; expiresAt: string; user?: StoredSessionUser }
) {
  if (typeof window === 'undefined') return;
  const serialized = JSON.stringify({
    token: session.token,
    ...(session.jti ? { jti: session.jti } : {}),
    expiresAt: session.expiresAt,
    origin,
    ...(session.user ? { user: session.user } : {}),
  });
  localStorage.setItem(SESSION_KEY, serialized);
  sessionStorage.setItem(SESSION_KEY, serialized);
  wipeRawGoogleJwt();
}

export function clearBackendSession() {
  if (typeof window === 'undefined') return;
  localStorage.removeItem(SESSION_KEY);
  sessionStorage.removeItem(SESSION_KEY);
  wipeRawGoogleJwt();
}

/**
 * Revokes the current session's `jti` on the backend (`POST /auth/logout`) and clears the
 * `HttpOnly` `iwallet_session` cookie before wiping local storage.
 */
export async function revokeBackendSessionOnServer(origin: string): Promise<void> {
  const existing = loadSession(origin) || loadSession();
  clearBackendSession();
  try {
    await fetch(`${origin}/auth/logout`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        ...(existing?.token ? { Authorization: `Bearer ${existing.token}` } : {}),
      },
      body: JSON.stringify({ token: existing?.token || undefined }),
    });
  } catch {
    // Ignore offline error during local logout
  }
}

/**
 * Exchanges a fresh, nonce-bound Google OIDC `id_token` once at `POST /auth/google`
 * for a revocable backend session + `HttpOnly` cookie, then immediately wipes the raw `id_token`.
 */
export async function exchangeGoogleIdTokenForSession(
  origin: string,
  params: {
    idToken: string;
    nonce?: string;
    intent?: 'login' | 'signup';
  }
): Promise<GoogleSessionExchangeResult> {
  const res = await fetch(`${origin}/auth/google`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      idToken: params.idToken,
      ...(params.nonce ? { nonce: params.nonce } : {}),
      ...(params.intent ? { intent: params.intent } : {}),
    }),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || !json?.token) {
    throw new Error(json?.error || 'Google authentication verification failed on server.');
  }
  storeSession(origin, json);
  return json as GoogleSessionExchangeResult;
}

/**
 * Strictly requires a cryptographically unexpired backend session JWT (or an un-expired
 * fresh Google ID token awaiting immediate exchange). Never trusts a bare email string alone.
 */
export function hasActiveGoogleAuthSession(): boolean {
  if (typeof window === 'undefined') return false;
  if (loadSession()) {
    return true;
  }
  const idToken = read(GOOGLE_JWT_KEY);
  if (idToken) {
    try {
      const parts = idToken.split('.');
      if (parts.length === 3) {
        const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
        const payload = JSON.parse(atob(b64));
        const expMs = typeof payload?.exp === 'number' ? payload.exp * 1000 : 0;
        if (payload?.email && payload.email_verified !== false && expMs > Date.now()) {
          return true;
        }
      }
    } catch {
      // ignore
    }
  }
  return false;
}

let inflight: Promise<string | null> | null = null;

/** Returns a valid session token for `origin` (exchanging a fresh Google ID token if pending). */
export async function ensureBackendSessionToken(origin: string): Promise<string | null> {
  return ensureSession(origin);
}

async function ensureSession(origin: string): Promise<string | null> {
  const existing = loadSession(origin);
  const storedGmail = (read(GMAIL_KEY) || '').trim().toLowerCase();
  if (existing) {
    const sessionGmail = (existing.user?.gmail || '').trim().toLowerCase();
    if (!storedGmail || !sessionGmail || sessionGmail === storedGmail) {
      return existing.token;
    }
    clearBackendSession();
  }
  const idToken = read(GOOGLE_JWT_KEY);
  if (!idToken) return null;
  inflight ??= (async () => {
    try {
      const exchanged = await exchangeGoogleIdTokenForSession(origin, { idToken });
      return exchanged.token;
    } catch {
      wipeRawGoogleJwt();
      return null;
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

export async function backendFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const origin = new URL(input).origin;
  const send = async (token: string | null) =>
    fetch(input, {
      ...init,
      credentials: init.credentials ?? 'include',
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...((init.headers as Record<string, string>) || {}),
      },
    });

  return send(await ensureSession(origin));
}
