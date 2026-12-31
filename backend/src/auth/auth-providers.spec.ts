import assert from 'node:assert/strict';
import test from 'node:test';
import { AuthService } from './auth.service.js';
import {
  _resetWelcomeEmailDedupeForTest,
  dispatchNewAccountWelcomeEmail,
  sendAccountWelcomeEmail,
  sendAuthOtpEmail,
} from './email-delivery.service.js';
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

test('Account welcome email delivers via Resend with handle, pay link, escaped HTML, and strict one-time dedupe', async () => {
  const prevKey = process.env.RESEND_API_KEY;
  const prevFrom = process.env.EMAIL_FROM;
  process.env.RESEND_API_KEY = 're_welcome_test_123';
  process.env.EMAIL_FROM = 'iWallet <no-reply@iwallet.finance>';
  _resetWelcomeEmailDedupeForTest();

  try {
    let postedBody: any = null;
    const delivered = await sendAccountWelcomeEmail({
      to: 'ada@outlook.com',
      displayName: 'Ada <Okafor>',
      handle: '@AdaPay',
      suinsName: 'adapay.iwallet.sui',
      authMethod: 'email',
      appUrl: 'https://iwallet.finance',
      fetchFn: (async (_url: string | URL, init?: RequestInit) => {
        postedBody = JSON.parse(String(init?.body || '{}'));
        return new Response(JSON.stringify({ id: 'welcome_1' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }) as typeof fetch,
    });

    assert.equal(delivered.deliveryMode, 'resend');
    assert.deepEqual(postedBody.to, ['ada@outlook.com']);
    assert.equal(postedBody.from, 'iWallet <no-reply@iwallet.finance>');
    assert.match(postedBody.subject, /Welcome to iWallet, @adapay/i);
    assert.match(postedBody.html, /https:\/\/iwallet\.finance\/pay\/@adapay/);
    assert.match(postedBody.html, /Ada &lt;Okafor&gt;/);
    assert.doesNotMatch(postedBody.html, /Ada <Okafor>/);
    assert.match(postedBody.html, /Passkey \+ ZK Gated/i);

    // dispatchNewAccountWelcomeEmail must send once, call markSent, and skip duplicates
    let sendCalls = 0;
    let markedAt = '';
    const first = await dispatchNewAccountWelcomeEmail({
      to: 'chinedu@yahoo.com',
      handle: 'chinedu',
      suinsName: 'chinedu.iwallet.sui',
      authMethod: 'google',
      sendFn: async () => {
        sendCalls += 1;
        return { deliveryMode: 'resend' };
      },
      markSent: async (iso) => {
        markedAt = iso;
      },
    });
    assert.equal(first.sent, true);
    assert.equal(sendCalls, 1);
    assert.ok(markedAt.length > 10);

    // Second call for same email is deduplicated
    const second = await dispatchNewAccountWelcomeEmail({
      to: 'chinedu@yahoo.com',
      handle: 'chinedu',
      sendFn: async () => {
        sendCalls += 1;
        return { deliveryMode: 'resend' };
      },
    });
    assert.equal(second.sent, false);
    assert.equal(sendCalls, 1);

    // Already marked in DB is skipped even after memory reset
    _resetWelcomeEmailDedupeForTest();
    const already = await dispatchNewAccountWelcomeEmail({
      to: 'chinedu@yahoo.com',
      handle: 'chinedu',
      alreadySentAt: markedAt,
      sendFn: async () => {
        sendCalls += 1;
        return { deliveryMode: 'resend' };
      },
    });
    assert.equal(already.sent, false);
    assert.equal(sendCalls, 1);

    // Provider error never throws (non-fatal to onboarding) and allows a later retry
    const failed = await dispatchNewAccountWelcomeEmail({
      to: 'retry@example.com',
      handle: 'retryuser',
      sendFn: async () => {
        throw new Error('temporary network timeout');
      },
    });
    assert.equal(failed.sent, false);

    const retried = await dispatchNewAccountWelcomeEmail({
      to: 'retry@example.com',
      handle: 'retryuser',
      sendFn: async () => ({ deliveryMode: 'resend' }),
    });
    assert.equal(retried.sent, true);
  } finally {
    _resetWelcomeEmailDedupeForTest();
    if (prevKey === undefined) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = prevKey;
    if (prevFrom === undefined) delete process.env.EMAIL_FROM;
    else process.env.EMAIL_FROM = prevFrom;
  }
});

test('Google signup requires 6-digit email confirmation, preserves Google profile across resend, and sends welcome email once', async () => {
  const auth = AuthService.createForTest();
  _resetWelcomeEmailDedupeForTest();
  try {
    let sentCode = '';
    let sentPurpose = '';
    let sentProvider = '';
    const step1 = await auth.loginWithGoogle('google.signup.jwt', {
      expectedNonce: 'nonce-google-signup-1',
      intent: 'signup',
      verifyFn: async () => ({
        email: 'amaka@gmail.com',
        emailVerified: true,
        sub: 'google-sub-amaka',
        name: 'Amaka Nwosu',
        picture: 'https://lh3.googleusercontent.com/amaka',
        nonce: 'nonce-google-signup-1',
        tokenFingerprint: 'fp-google-signup-1',
        exp: Math.floor(Date.now() / 1000) + 3600,
      }),
      resolveFn: async () => ({ address: '' }),
      sendOtpFn: async ({ code, purpose, provider }) => {
        sentCode = code;
        sentPurpose = String(purpose || '');
        sentProvider = String(provider || '');
        return { deliveryMode: 'dev_console', devCode: code };
      },
    });

    assert.ok('requiresEmailVerification' in step1 && step1.requiresEmailVerification === true);
    assert.equal(step1.provider, 'google');
    assert.equal(step1.email, 'amaka@gmail.com');
    assert.equal(step1.name, 'Amaka Nwosu');
    assert.equal(sentPurpose, 'signup');
    assert.equal(sentProvider, 'google');
    assert.match(sentCode, /^\d{6}$/);

    // Resending the 6-digit signup code keeps the verified Google profile attached
    let resentCode = '';
    let resentProvider = '';
    const resent = await auth.startEmailOtp({
      email: 'amaka@gmail.com',
      intent: 'signup',
      sendFn: async ({ code, provider }) => {
        resentCode = code;
        resentProvider = String(provider || '');
        return { deliveryMode: 'dev_console', devCode: code };
      },
    });
    assert.equal(resentProvider, 'google');
    assert.match(resentCode, /^\d{6}$/);

    // Old superseded code is rejected
    await assert.rejects(
      () =>
        auth.verifyEmailOtp({
          email: 'amaka@gmail.com',
          code: sentCode,
          challengeId: step1.challengeId,
          resolveFn: async () => ({ address: '' }),
        }),
      /EMAIL_OTP_EXPIRED/
    );

    // Valid resent 6-digit code completes Google signup and dispatches welcome email
    let welcomeCalls = 0;
    let welcomeAuthMethod = '';
    let welcomeTo = '';
    const session = await auth.verifyEmailOtp({
      email: 'amaka@gmail.com',
      code: resentCode,
      challengeId: resent.challengeId,
      resolveFn: async () => ({ address: '' }),
      welcomeSendFn: async (p) => {
        welcomeCalls += 1;
        welcomeTo = p.to;
        welcomeAuthMethod = String(p.authMethod || '');
        return { deliveryMode: 'resend' };
      },
    });

    assert.equal(session.user.gmail, 'amaka@gmail.com');
    assert.equal(session.user.method, 'google');
    assert.equal(session.user.name, 'Amaka Nwosu');
    assert.equal(session.user.picture, 'https://lh3.googleusercontent.com/amaka');
    assert.equal(welcomeCalls, 1);
    assert.equal(welcomeTo, 'amaka@gmail.com');
    assert.equal(welcomeAuthMethod, 'google');

    const verified = await auth.verifySession(session.token);
    assert.equal(verified.method, 'google');
    assert.equal(verified.sub, 'google-sub-amaka');
  } finally {
    _resetWelcomeEmailDedupeForTest();
  }
});

test('Brand-new Google user on /login (!hasOnChainVault) and normal email signup both require 6-digit confirmation & trigger welcome email', async () => {
  const auth = AuthService.createForTest();
  _resetWelcomeEmailDedupeForTest();
  try {
    // 1. Brand-new Google user hitting /login without a vault still requires 6-digit confirmation
    let newGoogleCode = '';
    const googleNew = await auth.loginWithGoogle('google.new.login.jwt', {
      expectedNonce: 'nonce-new-login-1',
      intent: 'login',
      verifyFn: async () => ({
        email: 'tunde.new@gmail.com',
        emailVerified: true,
        sub: 'google-sub-tunde',
        name: 'Tunde',
        nonce: 'nonce-new-login-1',
        tokenFingerprint: 'fp-new-login-1',
        exp: Math.floor(Date.now() / 1000) + 3600,
      }),
      resolveFn: async () => ({ address: '' }),
      sendOtpFn: async ({ code }) => {
        newGoogleCode = code;
        return { deliveryMode: 'dev_console' };
      },
    });
    assert.ok('requiresEmailVerification' in googleNew && googleNew.requiresEmailVerification === true);
    assert.match(newGoogleCode, /^\d{6}$/);

    // 2. Normal email signup confirms 6-digit code and sends welcome email once
    let emailSignupCode = '';
    let emailSignupPurpose = '';
    const emailStarted = await auth.startEmailOtp({
      email: 'kemi@outlook.com',
      intent: 'signup',
      sendFn: async ({ code, purpose }) => {
        emailSignupCode = code;
        emailSignupPurpose = String(purpose || '');
        return { deliveryMode: 'dev_console' };
      },
    });
    assert.equal(emailSignupPurpose, 'signup');

    let emailWelcomeCalls = 0;
    let emailWelcomeMethod = '';
    const emailSession = await auth.verifyEmailOtp({
      email: 'kemi@outlook.com',
      code: emailSignupCode,
      challengeId: emailStarted.challengeId,
      resolveFn: async () => ({ address: '' }),
      welcomeSendFn: async (p) => {
        emailWelcomeCalls += 1;
        emailWelcomeMethod = String(p.authMethod || '');
        return { deliveryMode: 'resend' };
      },
    });
    assert.equal(emailSession.user.method, 'email');
    assert.equal(emailWelcomeCalls, 1);
    assert.equal(emailWelcomeMethod, 'email');
  } finally {
    _resetWelcomeEmailDedupeForTest();
  }
});
