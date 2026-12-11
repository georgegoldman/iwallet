import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  AuthService,
  SESSION_COOKIE_NAME,
  extractRequestSessionToken,
} from './auth.service.js';
import {
  buildClearSessionCookieHeader,
  buildSessionCookieHeader,
} from './auth.controller.js';
import { verifyNonceMatch } from './google-jwt.js';

describe('Production Auth Hardening — OIDC Nonce, Replay Guard, JTI Revocation & HttpOnly Cookies', () => {
  it('compares OIDC nonces in constant time and rejects mismatches or empty values', () => {
    assert.equal(verifyNonceMatch('a1b2c3d4e5f6', 'a1b2c3d4e5f6'), true);
    assert.equal(verifyNonceMatch('a1b2c3d4e5f6', 'a1b2c3d4e5f7'), false);
    assert.equal(verifyNonceMatch(undefined, 'a1b2c3d4e5f6'), false);
    assert.equal(verifyNonceMatch('', ''), false);
  });

  it('extracts session tokens from Bearer headers or HttpOnly cookies and formats Set-Cookie attributes', () => {
    const bearer = extractRequestSessionToken({
      authorization: 'Bearer tok_bearer_123',
      cookie: `${SESSION_COOKIE_NAME}=tok_cookie_456`,
    });
    assert.equal(bearer, 'tok_bearer_123');

    const cookieOnly = extractRequestSessionToken({
      cookie: `other=1; ${SESSION_COOKIE_NAME}=tok_cookie_456; theme=dark`,
    });
    assert.equal(cookieOnly, 'tok_cookie_456');

    const setHeader = buildSessionCookieHeader('tok_xyz', 604800, true);
    assert.match(setHeader, /iwallet_session=tok_xyz/);
    assert.match(setHeader, /HttpOnly/);
    assert.match(setHeader, /SameSite=Lax/);
    assert.match(setHeader, /Secure/);

    const clearHeader = buildClearSessionCookieHeader(false);
    assert.match(clearHeader, /Max-Age=0/);
    assert.doesNotMatch(clearHeader, /Secure/);
  });

  it('issues JTI-bound sessions, enforces single-use OAuth id_token replay protection, and revokes on logout', async () => {
    const auth = AuthService.createForTest();

    const mockVerify = async (_token: string, expectedNonce?: string) => {
      if (expectedNonce !== 'nonce-good-256') {
        throw new Error('OAUTH_NONCE_MISMATCH');
      }
      return {
        email: 'georgegoldmanjohn.o@gmail.com',
        emailVerified: true,
        sub: 'google-sub-999',
        name: 'Goldman',
        nonce: 'nonce-good-256',
        tokenFingerprint: 'fp-sha256-unique-1',
        exp: Math.floor(Date.now() / 1000) + 3600,
      };
    };

    const mockResolve = async () => ({
      address: '0xc85c90080ea3eccc713304952ba152bd802f70ba5e4cd95201205a91bf4a2668',
      agentId: '0x65922a0e04c696cf7e180ab6845420ea1ce45c137f20d32ce1c0da29a138c12e',
      agentName: 'georgegoldman',
    });

    // 1. Mismatched nonce is rejected
    await assert.rejects(
      () =>
        auth.loginWithGoogle('mock.jwt.token', {
          expectedNonce: 'wrong-nonce',
          verifyFn: mockVerify,
          resolveFn: mockResolve,
        }),
      /OAUTH_NONCE_MISMATCH/
    );

    // 2. Valid exchange succeeds with JTI + existing vault flags
    const session = await auth.loginWithGoogle('mock.jwt.token', {
      expectedNonce: 'nonce-good-256',
      intent: 'login',
      verifyFn: mockVerify,
      resolveFn: mockResolve,
    });
    assert.ok(session.jti);
    assert.equal(session.isExistingAccount, true);
    assert.equal(session.hasOnChainVault, true);

    const verifiedPrincipal = await auth.verifySession(session.token);
    assert.equal(verifiedPrincipal.gmail, 'georgegoldmanjohn.o@gmail.com');

    // 3. Replaying the exact same Google ID token with a bound nonce is blocked immediately
    await assert.rejects(
      () =>
        auth.loginWithGoogle('mock.jwt.token', {
          expectedNonce: 'nonce-good-256',
          verifyFn: mockVerify,
          resolveFn: mockResolve,
        }),
      /already exchanged/i
    );

    // 4. Active session registry tracks login, WS presence, and removes on logout
    assert.equal(auth.sessionRegistry.getActiveSessionsSnapshot().length, 1);
    auth.touchSessionActivity(verifiedPrincipal, { wsConnected: true, userAgent: 'Chrome/130' });
    const liveSnap = auth.sessionRegistry.getActiveSessionsSnapshot();
    assert.equal(liveSnap[0]?.ws_connected, true);
    assert.equal(liveSnap[0]?.user_agent, 'Chrome/130');

    // 5. Revoking on logout immediately invalidates the session JWT and clears active presence
    const revoked = await auth.revokeSessionToken(session.token);
    assert.equal(revoked, true);
    assert.equal(auth.sessionRegistry.getActiveSessionsSnapshot().length, 0);
    await assert.rejects(() => auth.verifySession(session.token), /revoked/i);
  });
});
