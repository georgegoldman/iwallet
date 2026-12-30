import assert from 'node:assert/strict';
import test, { after, beforeEach } from 'node:test';
import {
  AUTH_EXPIRED_EVENT,
  backendFetch,
  clearBackendSession,
  ensureBackendSessionToken,
  exchangeGoogleIdTokenForSession,
  getStoredBackendSessionUser,
  hasActiveGoogleAuthSession,
  revokeBackendSessionOnServer,
  storeSession,
} from './backendFetch';

class MemoryStorage implements Storage {
  private store = new Map<string, string>();
  get length() {
    return this.store.size;
  }
  clear() {
    this.store.clear();
  }
  getItem(key: string) {
    return this.store.get(key) ?? null;
  }
  key(index: number) {
    return [...this.store.keys()][index] ?? null;
  }
  removeItem(key: string) {
    this.store.delete(key);
  }
  setItem(key: string, value: string) {
    this.store.set(key, String(value));
  }
}

const origWindow = (globalThis as any).window;
const origFetch = globalThis.fetch;
const origCustomEvent = (globalThis as any).CustomEvent;

const localStorageMock = new MemoryStorage();
const sessionStorageMock = new MemoryStorage();
const dispatchedEvents: Array<{ type: string; detail: any }> = [];

(globalThis as any).window = {
  location: { origin: 'https://app.iwallet.io' },
  localStorage: localStorageMock,
  sessionStorage: sessionStorageMock,
  dispatchEvent(ev: any) {
    dispatchedEvents.push({ type: ev?.type, detail: ev?.detail });
    return true;
  },
};
if (typeof (globalThis as any).CustomEvent === 'undefined') {
  (globalThis as any).CustomEvent = class MockCustomEvent {
    type: string;
    detail: any;
    constructor(type: string, init?: { detail?: any }) {
      this.type = type;
      this.detail = init?.detail;
    }
  };
}

after(() => {
  (globalThis as any).window = origWindow;
  globalThis.fetch = origFetch;
  (globalThis as any).CustomEvent = origCustomEvent;
});

beforeEach(() => {
  clearBackendSession();
  localStorageMock.clear();
  sessionStorageMock.clear();
  dispatchedEvents.length = 0;
});

test('exchangeGoogleIdTokenForSession calls same-origin /auth/google and never writes tokens to localStorage', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.endsWith('/auth/google')) {
      return new Response(
        JSON.stringify({
          ok: true,
          token: 'sess_tok_1',
          jti: 'jti_1',
          expiresAt: new Date(Date.now() + 3600_000).toISOString(),
          user: { address: '0x1', gmail: 'u@example.com', kind: 'user', method: 'google' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;

  const result = await exchangeGoogleIdTokenForSession(
    'https://api.up.railway.app',
    'google_id_tok'
  );

  assert.equal(result.token, 'sess_tok_1');
  assert.equal(calls[0]?.url, 'https://app.iwallet.io/auth/google');
  assert.equal(calls[0]?.init?.credentials, 'include');
  assert.equal(localStorageMock.getItem('iwallet_backend_session'), null);
  const tabMeta = sessionStorageMock.getItem('iwallet:session_meta');
  assert.ok(tabMeta);
  assert.ok(!tabMeta.includes('sess_tok_1'));
});

test('backendFetch proactively rehydrates via same-origin /auth/session and coalesces concurrent callers', async () => {
  const fetchedUrls: string[] = [];
  let sessionCallCount = 0;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    fetchedUrls.push(url);
    if (url === 'https://app.iwallet.io/auth/session') {
      sessionCallCount += 1;
      await new Promise((r) => setTimeout(r, 10));
      return new Response(
        JSON.stringify({
          ok: true,
          token: 'rehydrated_tok',
          jti: 'jti_rehyd',
          expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    const auth = new Headers(init?.headers).get('authorization');
    assert.equal(auth, 'Bearer rehydrated_tok');
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;

  const [t1, t2] = await Promise.all([
    ensureBackendSessionToken('https://api.up.railway.app'),
    ensureBackendSessionToken('https://api.up.railway.app'),
  ]);
  assert.equal(t1, 'rehydrated_tok');
  assert.equal(t2, 'rehydrated_tok');
  assert.equal(sessionCallCount, 1);

  clearBackendSession();
  const res = await backendFetch('https://api.up.railway.app/api/user-records');
  assert.equal(res.status, 200);
  assert.equal(fetchedUrls[fetchedUrls.length - 2], 'https://app.iwallet.io/auth/session');
  assert.equal(fetchedUrls[fetchedUrls.length - 1], 'https://api.up.railway.app/api/user-records');
});

test('backendFetch recovers transparently from stale-token 401 via forceRefresh before retrying', async () => {
  storeSession(
    'https://api.up.railway.app',
    {
      token: 'stale_tok',
      jti: 'jti_old',
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    },
    { skipCookieSync: true }
  );

  const authHeadersSeen: Array<string | null> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === 'https://app.iwallet.io/auth/session') {
      return new Response(
        JSON.stringify({
          ok: true,
          token: 'fresh_rotated_tok',
          jti: 'jti_new',
          expiresAt: new Date(Date.now() + 7200_000).toISOString(),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    const auth = new Headers(init?.headers).get('authorization');
    authHeadersSeen.push(auth);
    if (auth === 'Bearer stale_tok') {
      return new Response(JSON.stringify({ error: 'Authentication required' }), { status: 401 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as typeof fetch;

  const res = await backendFetch('https://api.up.railway.app/api/chat', { method: 'POST' });
  assert.equal(res.status, 200);
  assert.deepEqual(authHeadersSeen, ['Bearer stale_tok', 'Bearer fresh_rotated_tok']);
  assert.equal(dispatchedEvents.length, 0);
});

test('backendFetch emits AUTH_EXPIRED_EVENT once when session cannot be rehydrated after 401', async () => {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ error: 'Authentication required' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch;

  const res = await backendFetch('https://api.up.railway.app/api/chat', { method: 'POST' });
  assert.equal(res.status, 401);
  assert.ok(dispatchedEvents.some((e) => e.type === AUTH_EXPIRED_EVENT));
});

test('in-flight /auth/session finishing after logout cannot restore the session in the signed-out tab', async () => {
  let resolveSession!: (res: Response) => void;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith('/auth/session')) {
      return new Promise<Response>((resolve) => {
        resolveSession = resolve;
      });
    }
    return new Response(JSON.stringify({ ok: true, revoked: true }), { status: 200 });
  }) as typeof fetch;

  const pending = ensureBackendSessionToken('https://api.up.railway.app');
  await revokeBackendSessionOnServer('https://api.up.railway.app');

  resolveSession(
    new Response(
      JSON.stringify({
        ok: true,
        token: 'stale_after_logout',
        jti: 'jti_stale',
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        user: { address: '0x1', gmail: 'alice@example.com', kind: 'user', method: 'google' },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    )
  );

  const token = await pending;
  assert.equal(token, null);
  assert.equal(getStoredBackendSessionUser(), null);
  assert.equal(hasActiveGoogleAuthSession(), false);
  assert.equal(sessionStorageMock.getItem('iwallet:signed_out'), '1');

  // A subsequent explicit login clears the signed-out marker.
  storeSession('https://api.up.railway.app', {
    token: 'fresh_login_tok',
    jti: 'jti_fresh',
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    user: { address: '0x2', gmail: 'bob@example.com', kind: 'user', method: 'google' },
  }, { skipCookieSync: true });
  assert.equal(sessionStorageMock.getItem('iwallet:signed_out'), null);
  assert.equal(hasActiveGoogleAuthSession(), true);
  assert.equal(getStoredBackendSessionUser()?.gmail, 'bob@example.com');
});
