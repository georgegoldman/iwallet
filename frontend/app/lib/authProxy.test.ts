import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isRequestHttps,
  isSelfOriginLoop,
  normalizeSetCookieForClient,
  proxyAuthRequest,
  resolveAuthProxyUpstream,
} from './authProxy';

test('resolveAuthProxyUpstream prefers INTERNAL_BACKEND_URL then NEXT_PUBLIC_BACKEND_URL', () => {
  assert.equal(
    resolveAuthProxyUpstream({
      INTERNAL_BACKEND_URL: 'https://internal.railway.internal/',
      NEXT_PUBLIC_BACKEND_URL: 'https://public.up.railway.app/',
    }),
    'https://internal.railway.internal'
  );
  assert.equal(
    resolveAuthProxyUpstream({
      NEXT_PUBLIC_BACKEND_URL: 'https://public.up.railway.app/api',
    }),
    'https://public.up.railway.app'
  );
  assert.equal(resolveAuthProxyUpstream({}), 'http://127.0.0.1:3001');
});

test('isRequestHttps respects x-forwarded-proto before URL protocol', () => {
  const httpFwd = new Headers({ 'x-forwarded-proto': 'http, https' });
  assert.equal(isRequestHttps(httpFwd, 'https://example.com/auth/session'), false);

  const httpsFwd = new Headers({ 'x-forwarded-proto': 'https' });
  assert.equal(isRequestHttps(httpsFwd, 'http://localhost:3000/auth/session'), true);

  assert.equal(isRequestHttps(new Headers(), 'http://192.168.1.50:3000/auth/session'), false);
  assert.equal(isRequestHttps(new Headers(), 'https://iwallet.example/auth/session'), true);
});

test('normalizeSetCookieForClient toggles Secure flag cleanly for LAN HTTP vs HTTPS', () => {
  const raw = 'iwallet_session=tok123; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=604800';
  const httpCookie = normalizeSetCookieForClient(raw, false);
  assert.ok(!/;\s*Secure\b/i.test(httpCookie));
  assert.match(httpCookie, /HttpOnly/i);
  assert.match(httpCookie, /SameSite=Lax/i);

  const httpsCookie = normalizeSetCookieForClient(
    'iwallet_session=tok123; Path=/; HttpOnly; SameSite=Lax',
    true
  );
  assert.match(httpsCookie, /;\s*Secure$/i);
});

test('isSelfOriginLoop prevents recursive proxying when upstream equals frontend host', () => {
  const hdrs = new Headers({ host: 'iwallet.vercel.app' });
  assert.equal(
    isSelfOriginLoop('https://iwallet.vercel.app', hdrs, 'https://iwallet.vercel.app/auth/session'),
    true
  );
  assert.equal(
    isSelfOriginLoop('https://api.up.railway.app', hdrs, 'https://iwallet.vercel.app/auth/session'),
    false
  );
});

test('proxyAuthRequest forwards headers & normalizes Set-Cookie with Cache-Control: no-store', async () => {
  let capturedUrl = '';
  let capturedHeaders: Record<string, string> = {};

  const fakeFetch: typeof fetch = async (input, init) => {
    capturedUrl = String(input);
    const h = new Headers(init?.headers);
    capturedHeaders = Object.fromEntries(h.entries());
    const respHeaders = new Headers({
      'content-type': 'application/json',
    });
    respHeaders.append(
      'set-cookie',
      'iwallet_session=jwt_abc; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=3600'
    );
    return new Response(JSON.stringify({ ok: true, token: 'jwt_abc' }), {
      status: 200,
      headers: respHeaders,
    });
  };

  const incoming = new Request('http://192.168.1.25:3000/auth/session?sync=1', {
    method: 'GET',
    headers: {
      cookie: 'iwallet_session=old_tok',
      authorization: 'Bearer old_tok',
      'x-session-id': 'tab-1',
      'user-agent': 'Mozilla/5.0 Chrome/130',
    },
  });

  const proxied = await proxyAuthRequest(incoming, '/auth/session', {
    env: { INTERNAL_BACKEND_URL: 'https://backend.up.railway.app' },
    fetchFn: fakeFetch,
  });

  assert.equal(proxied.status, 200);
  assert.equal(capturedUrl, 'https://backend.up.railway.app/auth/session?sync=1');
  assert.equal(capturedHeaders['cookie'], 'iwallet_session=old_tok');
  assert.equal(capturedHeaders['authorization'], 'Bearer old_tok');
  assert.equal(capturedHeaders['x-session-id'], 'tab-1');
  assert.equal(capturedHeaders['user-agent'], 'Mozilla/5.0 Chrome/130');
  assert.equal(proxied.headers.get('cache-control'), 'no-store, no-cache, must-revalidate, max-age=0');

  const setCookie = proxied.headers.get('set-cookie') || '';
  assert.match(setCookie, /iwallet_session=jwt_abc/);
  // Client was plain HTTP LAN IP, so Secure must be stripped so mobile browser accepts the cookie!
  assert.ok(!/;\s*Secure\b/i.test(setCookie));
});

test('proxyAuthRequest returns 500 error if upstream points at itself', async () => {
  const incoming = new Request('https://app.iwallet.io/auth/session', {
    method: 'GET',
    headers: { host: 'app.iwallet.io' },
  });
  const proxied = await proxyAuthRequest(incoming, '/auth/session', {
    env: { NEXT_PUBLIC_BACKEND_URL: 'https://app.iwallet.io' },
  });
  assert.equal(proxied.status, 500);
});
