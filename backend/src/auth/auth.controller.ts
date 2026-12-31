import { Body, Controller, Get, HttpCode, HttpException, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AllowAgent, Public } from './auth.guard.js';
import { isTransactionalEmailConfigured } from './email-delivery.service.js';
import {
  AuthService,
  SESSION_COOKIE_NAME,
  USER_SESSION_SECONDS,
  extractRequestSessionToken,
  isGoogleVerificationRequired,
  type AuthIntent,
} from './auth.service.js';
import { requireUser } from './user-context.js';

const bucket = new Map<string, { n: number; reset: number }>();
const MAX_RATE_LIMIT_BUCKETS = 10_000;
/** Per-IP rate limiter for unauthenticated auth endpoints. */
function limit(req: Request, maxPerMinute = 30) {
  const ip =
    (typeof req.headers['x-forwarded-for'] === 'string'
      ? req.headers['x-forwarded-for'].split(',')[0]?.trim()
      : '') ||
    req.ip ||
    'unknown';
  const key = `${ip}|${req.path}`;
  const now = Date.now();
  const b = bucket.get(key);
  if (!b || b.reset < now) bucket.set(key, { n: 1, reset: now + 60_000 });
  else if (++b.n > maxPerMinute)
    throw new HttpException({ ok: false, error: 'Too many sign-in attempts, slow down.' }, 429);
  if (bucket.size > MAX_RATE_LIMIT_BUCKETS) {
    for (const [k, entry] of bucket) {
      if (entry.reset < now) bucket.delete(k);
    }
    if (bucket.size > MAX_RATE_LIMIT_BUCKETS) {
      const excess = bucket.size - MAX_RATE_LIMIT_BUCKETS;
      let removed = 0;
      for (const k of bucket.keys()) {
        bucket.delete(k);
        removed += 1;
        if (removed >= excess) break;
      }
    }
  }
}

export function isSecureRequest(req: Pick<Request, 'secure' | 'headers'>): boolean {
  if (req.secure) return true;
  const rawProto = String(req.headers['x-forwarded-proto'] || '')
    .split(',')[0]
    ?.trim()
    .toLowerCase();
  if (rawProto === 'https') return true;
  if (rawProto === 'http') return false;
  return process.env.NODE_ENV === 'production';
}

export function buildSessionCookieHeader(
  token: string,
  maxAgeSeconds: number,
  secure: boolean
): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

export function buildClearSessionCookieHeader(secure: boolean): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

const GENERIC_SIGNIN_UNAVAILABLE =
  "We're temporarily unable to complete sign-in. Please try again in a moment.";
const GENERIC_SIGNIN_FAILED =
  "We couldn't verify your sign-in. Please try again.";

/**
 * Maps internal authentication/database exceptions to safe, user-facing messages so
 * function names, database providers, billing/quota states, and stack details are
 * never disclosed to external clients.
 */
export function sanitizePublicAuthError(
  err: unknown,
  context: 'google' | 'apple' | 'email' | 'agent' = 'google'
): { status: number; body: { ok: false; error: string; code?: string } } {
  const raw = err instanceof Error ? err.message : String(err || '');

  // Safe, user-actionable auth states (allowlist-only — never echo arbitrary raw messages)
  if (/APPLE_NOT_CONFIGURED/i.test(raw)) {
    return {
      status: 503,
      body: {
        ok: false,
        code: 'APPLE_NOT_CONFIGURED',
        error:
          'Sign in with Apple is not configured yet (set APPLE_CLIENT_ID in backend/.env). You can sign in with Google or personal email right now.',
      },
    };
  }
  if (/EMAIL_PROVIDER_NOT_CONFIGURED/i.test(raw)) {
    return {
      status: 503,
      body: {
        ok: false,
        code: 'EMAIL_PROVIDER_NOT_CONFIGURED',
        error: 'Email delivery is not configured yet. Please sign in with Google or try again shortly.',
      },
    };
  }
  if (/EMAIL_SENDER_UNVERIFIED/i.test(raw)) {
    return {
      status: 503,
      body: {
        ok: false,
        code: 'EMAIL_SENDER_UNVERIFIED',
        error:
          'Email sender domain is not verified in Resend yet. Verify your domain in Resend (or use onboarding@resend.dev to test to your Resend email).',
      },
    };
  }
  if (/EMAIL_INVALID/i.test(raw)) {
    return {
      status: 400,
      body: {
        ok: false,
        code: 'EMAIL_INVALID',
        error: 'Please enter a valid email address.',
      },
    };
  }
  if (/EMAIL_OTP_COOLDOWN/i.test(raw)) {
    return {
      status: 429,
      body: {
        ok: false,
        code: 'EMAIL_OTP_COOLDOWN',
        error: 'Please wait a few seconds before requesting another code.',
      },
    };
  }
  if (/EMAIL_OTP_EXPIRED/i.test(raw)) {
    return {
      status: 401,
      body: {
        ok: false,
        code: 'EMAIL_OTP_EXPIRED',
        error: 'Your verification code expired. Please request a new code.',
      },
    };
  }
  if (/EMAIL_OTP_LOCKED/i.test(raw)) {
    return {
      status: 401,
      body: {
        ok: false,
        code: 'EMAIL_OTP_LOCKED',
        error: 'Too many incorrect attempts. Please request a fresh verification code.',
      },
    };
  }
  if (/EMAIL_OTP_INVALID/i.test(raw)) {
    return {
      status: 401,
      body: {
        ok: false,
        code: 'EMAIL_OTP_INVALID',
        error: 'Invalid verification code. Double-check the 6 digits and try again.',
      },
    };
  }
  if (/OAUTH_NONCE_MISMATCH/i.test(raw)) {
    return {
      status: 401,
      body: {
        ok: false,
        code: 'AUTH_SESSION_EXPIRED',
        error: 'Your sign-in session expired or did not match. Please try signing in again.',
      },
    };
  }
  if (/already exchanged|OAUTH_TOKEN_REPLAYED/i.test(raw)) {
    return {
      status: 401,
      body: {
        ok: false,
        code: 'OAUTH_TOKEN_REPLAYED',
        error: 'This sign-in link has already been used. Please sign in again.',
      },
    };
  }
  if (/JWTExpired|JWSSignatureVerificationFailed|JWSInvalid|JWTClaimValidationFailed|exp.*claim/i.test(raw)) {
    return {
      status: 401,
      body: {
        ok: false,
        code: 'AUTH_TOKEN_INVALID',
        error: 'Your sign-in session expired. Please try signing in again.',
      },
    };
  }
  if (/email is missing or not verified|token has no subject/i.test(raw)) {
    return {
      status: 401,
      body: {
        ok: false,
        code: 'AUTH_EMAIL_UNVERIFIED',
        error: 'We could not verify your Google account email. Please try again.',
      },
    };
  }
  if (context === 'agent' && /challenge is invalid|already used or expired/i.test(raw)) {
    return {
      status: 401,
      body: {
        ok: false,
        code: 'AGENT_CHALLENGE_EXPIRED',
        error: 'Authentication challenge is invalid or expired. Please request a new one.',
      },
    };
  }
  if (context === 'agent' && /invalid.*proof|groth16|identity.*mismatch|verification failed/i.test(raw)) {
    return {
      status: 401,
      body: {
        ok: false,
        code: 'AGENT_AUTH_FAILED',
        error: GENERIC_SIGNIN_FAILED,
      },
    };
  }

  // Everything else (DB/quota/network/provider/config errors) -> opaque 503 with zero internal clues
  console.error(`[auth:${context}] Internal sign-in failure:`, raw);
  return {
    status: 503,
    body: {
      ok: false,
      code: 'AUTH_TEMPORARILY_UNAVAILABLE',
      error: GENERIC_SIGNIN_UNAVAILABLE,
    },
  };
}

const fail = (err: unknown, context: 'google' | 'apple' | 'email' | 'agent' = 'google'): never => {
  if (err instanceof HttpException) throw err;
  const safe = sanitizePublicAuthError(err, context);
  throw new HttpException(safe.body, safe.status);
};

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  /** Exchange a cryptographically verified Google OAuth ID token (+ nonce) for a revocable session & HttpOnly cookie. */
  @Public()
  @Post('google')
  @HttpCode(200)
  async google(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() body: Record<string, any>
  ) {
    limit(req, 60);
    try {
      const idToken = String(body?.idToken || '');
      const expectedNonce = typeof body?.nonce === 'string' ? body.nonce.trim() : undefined;
      const intent: AuthIntent | undefined =
        body?.intent === 'signup' ? 'signup' : body?.intent === 'login' ? 'login' : undefined;

      const result = await this.auth.loginWithGoogle(idToken, {
        expectedNonce,
        intent,
        userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
      });

      if (isGoogleVerificationRequired(result)) {
        return {
          ok: true,
          ...result,
        };
      }

      res.setHeader(
        'Set-Cookie',
        buildSessionCookieHeader(result.token, USER_SESSION_SECONDS, isSecureRequest(req))
      );

      return {
        ok: true,
        ...result,
      };
    } catch (err) {
      return fail(err, 'google');
    }
  }

  /** Step 1 of Sign in with Apple: generates a server-bound state+nonce & Apple OIDC authorize URL. */
  @Public()
  @Post('apple/start')
  @HttpCode(200)
  appleStart(@Req() req: Request, @Body() body: Record<string, any>) {
    limit(req, 40);
    try {
      const intent: AuthIntent = body?.intent === 'signup' ? 'signup' : 'login';
      const redirectUri = String(body?.redirectUri || '').trim();
      const started = this.auth.startAppleOAuth({ redirectUri, intent });
      return { ok: true, ...started };
    } catch (err) {
      return fail(err, 'apple');
    }
  }

  /** Step 2 of Sign in with Apple: verifies Apple OIDC id_token + state & sets HttpOnly session cookie. */
  @Public()
  @Post('apple')
  @HttpCode(200)
  async apple(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() body: Record<string, any>
  ) {
    limit(req, 60);
    try {
      const idToken = String(body?.idToken || body?.id_token || '').trim();
      const state = typeof body?.state === 'string' ? body.state.trim() : undefined;
      const expectedNonce = typeof body?.nonce === 'string' ? body.nonce.trim() : undefined;
      const userJson = body?.user ?? null;

      const session = await this.auth.loginWithApple({
        idToken,
        state,
        expectedNonce,
        userJson,
        userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
      });

      res.setHeader(
        'Set-Cookie',
        buildSessionCookieHeader(session.token, USER_SESSION_SECONDS, isSecureRequest(req))
      );

      return { ok: true, ...session };
    } catch (err) {
      return fail(err, 'apple');
    }
  }

  /** Step 1 of personal email sign-in: sends a 6-digit one-time verification code to any email. */
  @Public()
  @Post('email/start')
  @HttpCode(200)
  async emailStart(@Req() req: Request, @Body() body: Record<string, any>) {
    limit(req, 15);
    try {
      const email = String(body?.email || '').trim();
      const intent: AuthIntent = body?.intent === 'signup' ? 'signup' : 'login';
      const started = await this.auth.startEmailOtp({ email, intent });
      return { ok: true, ...started };
    } catch (err) {
      return fail(err, 'email');
    }
  }

  /** Step 2 of personal email sign-in: verifies the 6-digit code and sets HttpOnly session cookie. */
  @Public()
  @Post('email/verify')
  @HttpCode(200)
  async emailVerify(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() body: Record<string, any>
  ) {
    limit(req, 30);
    try {
      const session = await this.auth.verifyEmailOtp({
        email: String(body?.email || ''),
        code: String(body?.code || ''),
        challengeId: typeof body?.challengeId === 'string' ? body.challengeId : undefined,
        userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
      });

      res.setHeader(
        'Set-Cookie',
        buildSessionCookieHeader(session.token, USER_SESSION_SECONDS, isSecureRequest(req))
      );

      return { ok: true, ...session };
    } catch (err) {
      return fail(err, 'email');
    }
  }

  /** Revokes the active session JTI server-side and clears the HttpOnly session cookie. */
  @Public()
  @Post('logout')
  @HttpCode(200)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const token =
      extractRequestSessionToken({
        authorization: req.headers.authorization,
        cookie: req.headers.cookie,
      }) ||
      (typeof req.body?.token === 'string' ? req.body.token : null);
    const revoked = await this.auth.revokeSessionToken(token);
    res.setHeader('Set-Cookie', buildClearSessionCookieHeader(isSecureRequest(req)));
    return { ok: true, revoked };
  }

  /** Providers & capabilities discovery for Login / Sign Up UI. */
  @Public()
  @Get('providers')
  providers() {
    const emailConfigured =
      isTransactionalEmailConfigured() || process.env.NODE_ENV !== 'production';
    return {
      ok: true,
      providers: [
        { id: 'google', label: 'Google', enabled: true, configured: true },
        { id: 'email', label: 'Email', enabled: true, configured: emailConfigured },
      ],
    };
  }

  /** Step 1 of agent sign-in: get a one-time nonce to bind the Groth16 proof to. */
  @Public()
  @Post('agent/challenge')
  @HttpCode(200)
  agentChallenge(@Req() req: Request, @Body() body: Record<string, any>) {
    limit(req, 30);
    return { ok: true, ...this.auth.createAgentChallenge(String(body?.agentId || '')) };
  }

  /** Step 2 of agent sign-in: submit the Groth16 proof (snarkjs proof JSON + publicSignals). */
  @Public()
  @Post('agent')
  @HttpCode(200)
  async agent(@Req() req: Request, @Body() body: Record<string, any>) {
    limit(req, 30);
    try {
      return {
        ok: true,
        ...(await this.auth.loginWithAgentProof(
          String(body?.agentId || ''),
          String(body?.nonce || ''),
          body?.proof,
          body?.publicSignals
        )),
      };
    } catch (err) {
      return fail(err, 'agent');
    }
  }

  /**
   * Rehydrates the caller's active session into per-tab JS memory from their `HttpOnly`
   * `iwallet_session` cookie (or Bearer token) without ever writing raw JWTs to `localStorage`.
   * Supports `?sync=1` to sync an updated Bearer token back into the first-party cookie, plus
   * rolling 7-day refresh when remaining TTL drops below half.
   */
  @AllowAgent()
  @Get('session')
  async session(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const u = requireUser();
    const existingToken = extractRequestSessionToken({
      authorization: req.headers.authorization,
      cookie: req.headers.cookie,
    });
    const cookieToken = extractRequestSessionToken({
      cookie: req.headers.cookie,
    });
    const syncRequested = String(req.query?.sync || '') === '1';
    const nowMs = Date.now();
    const expMs =
      typeof u.sessionExpMs === 'number' && Number.isFinite(u.sessionExpMs)
        ? u.sessionExpMs
        : nowMs + USER_SESSION_SECONDS * 1000;
    const remainingSeconds = Math.max(0, Math.floor((expMs - nowMs) / 1000));

    if (existingToken && u.kind === 'agent') {
      return {
        ok: true,
        token: existingToken,
        jti: u.sessionJti,
        expiresAt: new Date(expMs).toISOString(),
        user: {
          address: u.address || '',
          gmail: u.gmail || '',
          sub: u.sub,
          name: u.name,
          picture: u.picture,
          kind: 'agent' as const,
          method: u.method || 'agent-zk',
          agentId: u.agentId,
          agentName: u.agentName,
        },
      };
    }

    const hydrated =
      u.kind === 'user' && (!u.address || !u.agentId) && u.gmail
        ? await this.auth.hydrateUnboundUser(u)
        : u;
    const hydrationChanged =
      hydrated.address !== u.address || (hydrated.agentId || '') !== (u.agentId || '');
    const needsRollingRefresh = remainingSeconds < Math.floor(USER_SESSION_SECONDS / 2);

    if (existingToken && !hydrationChanged && !needsRollingRefresh) {
      if (syncRequested || !cookieToken || cookieToken !== existingToken) {
        res.setHeader(
          'Set-Cookie',
          buildSessionCookieHeader(
            existingToken,
            Math.max(60, remainingSeconds),
            isSecureRequest(req)
          )
        );
      }
      return {
        ok: true,
        token: existingToken,
        jti: u.sessionJti,
        expiresAt: new Date(expMs).toISOString(),
        user: {
          address: u.address || '',
          gmail: u.gmail || '',
          sub: u.sub,
          name: u.name,
          picture: u.picture,
          kind: u.kind || 'user',
          method: u.method || 'google',
          agentId: u.agentId,
          agentName: u.agentName,
        },
      };
    }

    const issued = await this.auth.issueSessionForUser(hydrated, USER_SESSION_SECONDS, {
      userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
    });
    if (u.sessionJti && issued.jti && u.sessionJti !== issued.jti) {
      this.auth.sessionRegistry.markRevoked(u.sessionJti);
    }
    res.setHeader(
      'Set-Cookie',
      buildSessionCookieHeader(issued.token, USER_SESSION_SECONDS, isSecureRequest(req))
    );
    return { ok: true, ...issued };
  }

  /** Who am I (works for users and agents). */
  @AllowAgent()
  @Get('me')
  me() {
    const u = requireUser();
    return {
      ok: true,
      kind: u.kind || 'user',
      method: u.method,
      address: u.address,
      gmail: u.gmail,
      name: u.name,
      picture: u.picture,
      agentId: u.agentId,
      agentName: u.agentName,
    };
  }
}
