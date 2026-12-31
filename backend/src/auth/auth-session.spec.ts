import assert from 'node:assert/strict';
import test from 'node:test';
import { AuthController, isSecureRequest } from './auth.controller.js';
import { AuthService, USER_SESSION_SECONDS, type Session } from './auth.service.js';
import { createExecutionContext, runWithExecutionContext } from './user-context.js';

function createMockRes() {
  const headers = new Map<string, string>();
  return {
    headers,
    setHeader(name: string, value: string) {
      headers.set(name.toLowerCase(), value);
    },
  };
}

test('isSecureRequest honors explicit x-forwarded-proto even under NODE_ENV=production', () => {
  const prevEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    assert.equal(
      isSecureRequest({ secure: false, headers: { 'x-forwarded-proto': 'http' } }),
      false
    );
    assert.equal(
      isSecureRequest({ secure: false, headers: { 'x-forwarded-proto': 'https' } }),
      true
    );
    assert.equal(isSecureRequest({ secure: true, headers: {} }), true);
  } finally {
    process.env.NODE_ENV = prevEnv;
  }
});

test('AuthService.verifySession populates sessionExpMs and AuthController.session handles ?sync=1 and rolling refresh', async () => {
  const auth = AuthService.createForTest();
  const controller = new AuthController(auth);

  // 1. Fresh full-TTL 7-day user session
  const fresh = await auth.issueSessionForUser({
    gmail: 'syncuser@example.com',
    sub: 'sub-sync-1',
    address: '0x' + 'a'.repeat(64),
    agentId: '0x' + 'b'.repeat(64),
    agentName: 'syncagent',
    kind: 'user',
    method: 'google',
  });
  const verifiedFresh = await auth.verifySession(fresh.token);
  assert.ok(typeof verifiedFresh.sessionExpMs === 'number');
  assert.ok(verifiedFresh.sessionExpMs > Date.now() + (USER_SESSION_SECONDS - 60) * 1000);

  // Bearer-only with ?sync=1 should return original token, accurate expiresAt, and set first-party cookie
  const syncRes = createMockRes();
  const syncBody = await runWithExecutionContext(
    createExecutionContext({ user: verifiedFresh, sessionId: 'sync-tab-1' }),
    () =>
      controller.session(
        {
          secure: false,
          headers: {
            authorization: `Bearer ${fresh.token}`,
            'x-forwarded-proto': 'http',
          },
          query: { sync: '1' },
        } as any,
        syncRes as any
      )
  );
  assert.equal(syncBody.ok, true);
  assert.equal(syncBody.token, fresh.token);
  assert.equal(syncBody.expiresAt, new Date(verifiedFresh.sessionExpMs!).toISOString());
  const setCookie = syncRes.headers.get('set-cookie') || '';
  assert.match(setCookie, new RegExp(`iwallet_session=${fresh.token}`));
  assert.ok(!/;\s*Secure\b/i.test(setCookie));

  // Matching cookie without ?sync=1 should avoid unnecessary Set-Cookie rotation
  const noSyncRes = createMockRes();
  const noSyncBody = await runWithExecutionContext(
    createExecutionContext({ user: verifiedFresh, sessionId: 'sync-tab-2' }),
    () =>
      controller.session(
        {
          secure: true,
          headers: {
            authorization: `Bearer ${fresh.token}`,
            cookie: `iwallet_session=${fresh.token}`,
            'x-forwarded-proto': 'https',
          },
          query: {},
        } as any,
        noSyncRes as any
      )
  );
  assert.equal(noSyncBody.token, fresh.token);
  assert.equal(noSyncRes.headers.get('set-cookie'), undefined);

  // 2. Aging session (<50% of 7-day TTL remaining) triggers rolling refresh
  const aging = await auth.issueSessionForUser(
    {
      gmail: 'aging@example.com',
      sub: 'sub-aging-1',
      address: '0x' + 'c'.repeat(64),
      agentId: '0x' + 'd'.repeat(64),
      agentName: 'agingagent',
      kind: 'user',
      method: 'google',
    },
    60 * 60 // 1 hour left (< half of 7 days)
  );
  const verifiedAging = await auth.verifySession(aging.token);
  const refreshRes = createMockRes();
  const refreshBody = await runWithExecutionContext(
    createExecutionContext({ user: verifiedAging, sessionId: 'refresh-tab-1' }),
    () =>
      controller.session(
        {
          secure: true,
          headers: {
            cookie: `iwallet_session=${aging.token}`,
            'x-forwarded-proto': 'https',
          },
          query: {},
        } as any,
        refreshRes as any
      )
  );
  assert.equal(refreshBody.ok, true);
  assert.notEqual(refreshBody.token, aging.token);
  const rotatedCookie = refreshRes.headers.get('set-cookie') || '';
  assert.match(rotatedCookie, new RegExp(`iwallet_session=${refreshBody.token}`));
  assert.match(rotatedCookie, /;\s*Secure\b/i);
});

test('1,000 concurrent sign-ins stay isolated and logouts never affect other users', async () => {
  const auth = AuthService.createForTest();
  const totalUsers = 1000;
  const logoutCount = 200;

  const rawResults = await Promise.all(
    Array.from({ length: totalUsers }, (_, idx) =>
      auth.loginWithGoogle(`tok-${idx}`, {
        expectedNonce: `nonce-${idx}`,
        verifyFn: async () => ({
          email: `user${idx}@example.com`,
          emailVerified: true,
          sub: `sub-${idx}`,
          name: `User ${idx}`,
          nonce: `nonce-${idx}`,
          tokenFingerprint: `fp-${idx}`,
          exp: Math.floor(Date.now() / 1000) + 3600,
        }),
        resolveFn: async (gmail) => ({
          address: `0x${idx.toString(16).padStart(64, '0')}`,
          agentId: `0x${(idx + 10_000).toString(16).padStart(64, '0')}`,
          agentName: gmail.split('@')[0],
        }),
      })
    )
  );
  const sessions: Session[] = rawResults.map((r) => {
    assert.ok('token' in r, 'existing user login must return a Session');
    return r;
  });

  assert.equal(sessions.length, totalUsers);
  const uniqueJtis = new Set(sessions.map((s) => s.jti));
  assert.equal(uniqueJtis.size, totalUsers);

  // Simultaneously revoke the first 200 users
  const revokeResults = await Promise.all(
    sessions.slice(0, logoutCount).map((s) => auth.revokeSessionToken(s.token))
  );
  assert.ok(revokeResults.every(Boolean));

  // Verify revoked users are rejected and the other 800 remain valid with exact identity isolation
  const checks = await Promise.allSettled(
    sessions.map((s) => auth.verifySession(s.token))
  );

  for (let i = 0; i < totalUsers; i += 1) {
    const res = checks[i]!;
    if (i < logoutCount) {
      assert.equal(res.status, 'rejected', `expected user ${i} to be revoked`);
    } else {
      assert.equal(res.status, 'fulfilled', `expected user ${i} to stay signed in`);
      if (res.status === 'fulfilled') {
        assert.equal(res.value.gmail, `user${i}@example.com`);
        assert.equal(res.value.address, `0x${i.toString(16).padStart(64, '0')}`);
        assert.equal(res.value.agentId, `0x${(i + 10_000).toString(16).padStart(64, '0')}`);
      }
    }
  }

  assert.equal(
    auth.sessionRegistry.getActiveSessionsSnapshot().length,
    totalUsers - logoutCount
  );
});
