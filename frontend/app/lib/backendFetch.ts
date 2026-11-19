/**
 * fetch() wrapper for the iWallet backend.
 *
 * Every authenticated call carries a 30-day backend SESSION JWT (`Authorization: Bearer <session>`)
 * persisted in `localStorage` (`iwallet_backend_session`), obtained by exchanging a cryptographically
 * signed Google OAuth `id_token` (`iwallet_google_id_token`) at `POST /auth/google`.
 * Never wipes `localStorage` automatically so authenticated users never see an unauthenticated page.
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
  expiresAt: string;
  origin: string;
  user?: StoredSessionUser;
}

function read(key: string): string | null {
  if (typeof window === 'undefined') return null;
  return localStorage.getItem(key) || sessionStorage.getItem(key);
}

function loadSession(origin: string): StoredSession | null {
  if (typeof window === 'undefined') return null;
  const candidates = [localStorage.getItem(SESSION_KEY), sessionStorage.getItem(SESSION_KEY)];
  for (const raw of candidates) {
    if (!raw) continue;
    try {
      const s = JSON.parse(raw) as StoredSession;
      if (s?.token && s.origin === origin && new Date(s.expiresAt).getTime() - 30_000 > Date.now()) {
        return s;
      }
    } catch {
      // ignore malformed entry
    }
  }
  return null;
}

export function getStoredBackendSessionUser(): StoredSessionUser | null {
  if (typeof window === 'undefined') return null;
  const raw = localStorage.getItem(SESSION_KEY) || sessionStorage.getItem(SESSION_KEY);
  if (!raw) return null;
  try {
    const s = JSON.parse(raw) as StoredSession;
    if (s?.token && s?.expiresAt && new Date(s.expiresAt).getTime() - 30_000 > Date.now()) {
      return s.user || null;
    }
  } catch {
    // ignore
  }
  return null;
}

export function storeSession(
  origin: string,
  session: { token: string; expiresAt: string; user?: StoredSessionUser }
) {
  if (typeof window === 'undefined') return;
  const serialized = JSON.stringify({
    token: session.token,
    expiresAt: session.expiresAt,
    origin,
    ...(session.user ? { user: session.user } : {}),
  });
  localStorage.setItem(SESSION_KEY, serialized);
  sessionStorage.setItem(SESSION_KEY, serialized);
}

export function clearBackendSession() {
  if (typeof window === 'undefined') return;
  localStorage.removeItem(SESSION_KEY);
  sessionStorage.removeItem(SESSION_KEY);
}

/**
 * Returns true if `localStorage` (or `sessionStorage`) holds an active 30-day backend session JWT,
 * a signed Google OAuth ID token (renewable within 30 days on backend), or a signed-in Google email.
 */
export function hasActiveGoogleAuthSession(): boolean {
  if (typeof window === 'undefined') return false;
  const candidates = [localStorage.getItem(SESSION_KEY), sessionStorage.getItem(SESSION_KEY)];
  for (const raw of candidates) {
    if (!raw) continue;
    try {
      const s = JSON.parse(raw) as StoredSession;
      if (s?.token && s?.expiresAt && new Date(s.expiresAt).getTime() - 30_000 > Date.now()) {
        return true;
      }
    } catch {
      // ignore
    }
  }
  const idToken = read(GOOGLE_JWT_KEY);
  if (idToken) {
    try {
      const parts = idToken.split('.');
      if (parts.length === 3) {
        const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
        const payload = JSON.parse(atob(b64));
        if (payload?.email && payload.email_verified !== false) {
          return true;
        }
      }
    } catch {
      // ignore
    }
  }
  const storedGmail = read(GMAIL_KEY);
  return Boolean(storedGmail && storedGmail.includes('@'));
}

let inflight: Promise<string | null> | null = null;

/** Returns a valid session token for `origin` (exchanging the signed Google ID token if needed). */
export async function ensureBackendSessionToken(origin: string): Promise<string | null> {
  return ensureSession(origin);
}

async function ensureSession(origin: string): Promise<string | null> {
  const existing = loadSession(origin);
  const idToken = read(GOOGLE_JWT_KEY);
  const storedGmail = (read(GMAIL_KEY) || '').trim().toLowerCase();
  if (existing) {
    const sessionGmail = (existing.user?.gmail || '').trim().toLowerCase();
    if (!idToken || !storedGmail || !sessionGmail || sessionGmail === storedGmail) {
      return existing.token;
    }
    clearBackendSession();
  }
  if (!idToken) return null;
  inflight ??= (async () => {
    try {
      const res = await fetch(`${origin}/auth/google`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.token) return null;
      storeSession(origin, json);
      return json.token as string;
    } catch {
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
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...((init.headers as Record<string, string>) || {}),
      },
    });

  let res = await send(await ensureSession(origin));
  if (res.status === 401) {
    // Attempt silent session renewal from stored Google OAuth ID token without clearing persistent auth
    const idToken = read(GOOGLE_JWT_KEY);
    if (idToken) {
      clearBackendSession();
      const retryToken = await ensureSession(origin);
      if (retryToken) {
        res = await send(retryToken);
      }
    }
  }
  return res;
}
