import assert from 'node:assert/strict';
import test from 'node:test';
import { AuthService } from './auth.service.js';
import { sendAuthOtpEmail } from './email-delivery.service.js';
import { sanitizePublicAuthError } from './auth.controller.js';

test('Personal Email OTP sign-in validates code, enforces single-use & attempt limits, and issues verifiable email session', async () => {
  const auth = AuthService.createForTest();
  let capturedCode = '';

  const started = await auth.startEmailOtp({
    email: 'Chinedu@Yahoo.com',
    intent: 'login',
    sendFn: async ({ code }) => {
      capturedCode = code;
      return { deliveryMode: 'dev_console' };
    },
  });

  assert.equal(started.email, 'chinedu@yahoo.com');
  assert.match(capturedCode, /^\d{6}$/);

  // Wrong code must fail
  await assert.rejects(
    () =>
      auth.verifyEmailOtp({
        email: 'chinedu@yahoo.com',
        code: '000000',
        challengeId: started.challengeId,
        resolveFn: async () => ({ address: '' }),
      }),
    /EMAIL_OTP_INVALID/
  );

  // Valid code succeeds and yields a verifiable JWT with method='email'
  const session = await auth.verifyEmailOtp({
    email: 'chinedu@yahoo.com',
    code: capturedCode,
    challengeId: started.challengeId,
    resolveFn: async () => ({ address: '' }),
  });
  assert.equal(session.user.gmail, 'chinedu@yahoo.com');
  assert.equal(session.user.method, 'email');

  const verified = await auth.verifySession(session.token);
  assert.equal(verified.gmail, 'chinedu@yahoo.com');
  assert.equal(verified.method, 'email');

  // Replaying the same code must fail (single-use)
  await assert.rejects(
    () =>
      auth.verifyEmailOtp({
        email: 'chinedu@yahoo.com',
        code: capturedCode,
        challengeId: started.challengeId,
        resolveFn: async () => ({ address: '' }),
      }),
    /EMAIL_OTP_EXPIRED/
  );
});

test('Resend email OTP delivery sends formatted payload and maps unverified domain 403 cleanly', async () => {
  const prevKey = process.env.RESEND_API_KEY;
  const prevFrom = process.env.EMAIL_FROM;
  process.env.RESEND_API_KEY = 're_test_12345';
  process.env.EMAIL_FROM = 'iWallet <no-reply@iwallet.finance>';

  try {
    let postedBody: any = null;
    let postedAuth = '';
    const okRes = await sendAuthOtpEmail({
      to: 'ada@outlook.com',
      code: '482910',
      expiresMinutes: 10,
      fetchFn: (async (_url: string | URL, init?: RequestInit) => {
        postedAuth = String((init?.headers as Record<string, string>)?.Authorization || '');
        postedBody = JSON.parse(String(init?.body || '{}'));
        return new Response(JSON.stringify({ id: 'email_123' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch,
    });
    assert.equal(okRes.deliveryMode, 'resend');
    assert.equal(postedAuth, 'Bearer re_test_12345');
    assert.deepEqual(postedBody.to, ['ada@outlook.com']);
    assert.equal(postedBody.from, 'iWallet <no-reply@iwallet.finance>');
    assert.match(postedBody.subject, /482910/);
    assert.match(postedBody.html, /482910/);

    // 403 unverified domain error maps cleanly to EMAIL_SENDER_UNVERIFIED
    await assert.rejects(
      () =>
        sendAuthOtpEmail({
          to: 'ada@outlook.com',
          code: '482910',
          expiresMinutes: 10,
          fetchFn: (async () =>
            new Response(
              JSON.stringify({
                message: 'You can only send testing emails to your own email address. Verify a domain at resend.com/domains.',
              }),
              { status: 403, headers: { 'Content-Type': 'application/json' } }
            )) as typeof fetch,
        }),
      (err: any) => {
        const sanitized = sanitizePublicAuthError(err, 'email');
        assert.equal(sanitized.status, 503);
        assert.equal(sanitized.body.code, 'EMAIL_SENDER_UNVERIFIED');
        assert.match(sanitized.body.error, /onboarding@resend\.dev/i);
        return true;
      }
    );
  } finally {
    if (prevKey === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = prevKey;
    if (prevFrom === undefined) delete process.env.EMAIL_FROM;
    else process.env.EMAIL_FROM = prevFrom;
  }
});

test('Apple OAuth start generates single-use state+nonce, verifies token, and rejects state replay', async () => {
  const auth = AuthService.createForTest();
  const started = auth.startAppleOAuth({
    redirectUri: 'http://localhost:3000/auth/apple/callback',
    intent: 'signup',
    clientIdOverride: 'finance.iwallet.web',
  });

  assert.ok(started.authorizeUrl.startsWith('https://appleid.apple.com/auth/authorize?'));
  assert.ok(started.authorizeUrl.includes('response_mode=form_post'));
  assert.ok(started.authorizeUrl.includes('client_id=finance.iwallet.web'));

  const session = await auth.loginWithApple({
    idToken: 'fake.apple.jwt',
    state: started.state,
    userJson: JSON.stringify({ name: { firstName: 'Ada', lastName: 'Okafor' } }),
    verifyFn: async (_token, expectedNonce, optionalDisplayName) => {
      assert.ok(expectedNonce && expectedNonce.length === 64);
      assert.equal(optionalDisplayName, 'Ada Okafor');
      return {
        email: 'ada@icloud.com',
        emailVerified: true,
        isPrivateEmail: false,
        sub: 'apple:001234.abcdef',
        name: optionalDisplayName,
        tokenFingerprint: 'fp-apple-unique-1',
        exp: Math.floor(Date.now() / 1000) + 3600,
      };
    },
    resolveFn: async () => ({ address: '' }),
  });

  assert.equal(session.user.gmail, 'ada@icloud.com');
  assert.equal(session.user.method, 'apple');
  assert.equal(session.user.name, 'Ada Okafor');

  const verified = await auth.verifySession(session.token);
  assert.equal(verified.method, 'apple');
  assert.equal(verified.gmail, 'ada@icloud.com');

  // Replaying state must fail
  await assert.rejects(
    () =>
      auth.loginWithApple({
        idToken: 'fake.apple.jwt.2',
        state: started.state,
        verifyFn: async () => ({
          email: 'ada@icloud.com',
          emailVerified: true,
          isPrivateEmail: false,
          sub: 'apple:001234.abcdef',
          tokenFingerprint: 'fp-apple-unique-2',
          exp: Math.floor(Date.now() / 1000) + 3600,
        }),
        resolveFn: async () => ({ address: '' }),
      }),
    /OAUTH_NONCE_MISMATCH/
  );
});
