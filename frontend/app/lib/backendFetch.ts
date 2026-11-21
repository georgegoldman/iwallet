/**
 * Hardened, zero-localStorage-token fetch() wrapper for the iWallet backend.
 *
 * Security & Multi-Tab Isolation Invariants:
 * 1. NEVER stores raw bearer session JWTs or OAuth `id_token` secrets in `localStorage`.
 * 2. Keeps short-lived bearer tokens strictly in per-tab JS memory (`inMemorySessionByOrigin`)
 *    backed by the `HttpOnly; SameSite=Lax` `iwallet_session` cookie (`credentials: 'include'`).
 * 3. Stores only non-sensitive principal metadata (`jti`, `expiresAt`, `user` — NO `token`) in
 *    tab-scoped `sessionStorage`, and attaches `X-Session-Id` on every request so backend
 *    `AsyncLocalStorage<AgentExecutionContext>` isolates concurrent tabs & users cleanly.
 */
import { getOrCreateTabSessionId } from './sessionStore';

const LEGACY_GOOGLE_JWT_KEY = 'iwallet_google_id_token';
const LEGACY_LOCAL_SESSION_KEY = 'iwallet_backend_session';
const TAB_SESSION_META_KEY = 'iwallet:session_meta';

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

const inMemorySessionByOrigin = new Map<string, InMemorySessionEntry>();

function normalizeOriginKey(origin?: string): string {
  if (origin) return origin.replace(/\/$/, '');
  if (typeof window !== 'undefined') return window.location.origin;
  return 'default';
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

export function storeSession(
  origin: string,
  session: { token: string; jti?: string; expiresAt: string; user?: StoredSessionUser }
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
    } catch {
      // ignore
    }
  }
}

export function clearBackendSession() {
  inMemorySessionByOrigin.clear();
  if (typeof window === 'undefined') return;
  purgeLegacySharedTokenStorage();
  try {
    window.sessionStorage.removeItem(TAB_SESSION_META_KEY);
  } catch {
    // ignore
  }
}

export async function revokeBackendSessionOnServer(origin: string): Promise<void> {
  const normOrigin = normalizeOriginKey(origin);
  const existing = loadInMemorySession(normOrigin) || loadInMemorySession();
  clearBackendSession();
  try {
    await fetch(`${normOrigin}/auth/logout`, {
      method: 'POST',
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
): Promise<GoogleSessionExchangeResult> {
  const normOrigin = normalizeOriginKey(origin);
  const res = await fetch(`${normOrigin}/auth/google`, {
    method: 'POST',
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
  if (!res.ok || !json?.token) {
    throw new Error(json?.error || 'Google authentication verification failed on server.');
  }
  storeSession(normOrigin, json);
  return json as GoogleSessionExchangeResult;
}

export function hasActiveGoogleAuthSession(): boolean {
  if (typeof window === 'undefined') return false;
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

let inflightRehydrate: Promise<string | null> | null = null;

/**
 * Returns an active bearer token in memory, transparently re-hydrating from the `HttpOnly`
 * `iwallet_session` cookie via `GET /auth/session` when a fresh tab opens or reloads.
 */
export async function ensureBackendSessionToken(origin: string): Promise<string | null> {
  const normOrigin = normalizeOriginKey(origin);
  const mem = loadInMemorySession(normOrigin) || loadInMemorySession();
  if (mem?.token) {
    return mem.token;
  }

  inflightRehydrate ??= (async () => {
    try {
      const res = await fetch(`${normOrigin}/auth/session`, {
        method: 'GET',
        credentials: 'include',
        headers: {
          'X-Session-Id': getOrCreateTabSessionId(),
        },
        cache: 'no-store',
      });
      if (!res.ok) return null;
      const data = await res.json().catch(() => null);
      if (data?.token && data?.expiresAt) {
        storeSession(normOrigin, data);
        return String(data.token);
      }
      if (data?.session?.token && data?.session?.expiresAt) {
        storeSession(normOrigin, data.session);
        return String(data.session.token);
      }
      return null;
    } catch {
      return null;
    } finally {
      inflightRehydrate = null;
    }
  })();

  return inflightRehydrate;
}

export async function backendFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const normOrigin = normalizeOriginKey(new URL(input).origin);
  const sessionHeader = getActiveCompositeSessionHeader();
  const mem = loadInMemorySession(normOrigin);
  const token = mem?.token || null;

  const send = async (bearer: string | null) =>
    fetch(input, {
      ...init,
      credentials: init.credentials ?? 'include',
      headers: {
        ...Object.fromEntries(new Headers(init.headers).entries()),
        'X-Session-Id': sessionHeader,
        ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
      },
    });

  const res = await send(token);
  if (res.status === 401 && !token) {
    const hydrated = await ensureBackendSessionToken(normOrigin);
    if (hydrated) {
      return send(hydrated);
    }
  }
  return res;
}
