import { Body, Controller, Get, HttpCode, HttpException, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AllowAgent, Public } from './auth.guard.js';
import {
  AuthService,
  SESSION_COOKIE_NAME,
  USER_SESSION_SECONDS,
  extractRequestSessionToken,
  type AuthIntent,
} from './auth.service.js';
import { requireUser } from './user-context.js';

const bucket = new Map<string, { n: number; reset: number }>();
/** Per-IP rate limiter for unauthenticated auth endpoints (default 15 attempts / minute). */
function limit(req: Request, maxPerMinute = 15) {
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
  if (bucket.size > 5000) bucket.clear();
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
  context: 'google' | 'agent' = 'google'
): { status: number; body: { ok: false; error: string; code?: string } } {
  const raw = err instanceof Error ? err.message : String(err || '');

  // Safe, user-actionable auth states (allowlist-only — never echo arbitrary raw messages)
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

const fail = (err: unknown, context: 'google' | 'agent' = 'google'): never => {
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
    limit(req, 15);
    try {
      const idToken = String(body?.idToken || '');
      const expectedNonce = typeof body?.nonce === 'string' ? body.nonce.trim() : undefined;
      const intent: AuthIntent | undefined =
        body?.intent === 'signup' ? 'signup' : body?.intent === 'login' ? 'login' : undefined;

      const session = await this.auth.loginWithGoogle(idToken, {
        expectedNonce,
        intent,
        userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
      });

      res.setHeader(
        'Set-Cookie',
        buildSessionCookieHeader(session.token, USER_SESSION_SECONDS, isSecureRequest(req))
      );

      return {
        ok: true,
        ...session,
      };
    } catch (err) {
      return fail(err, 'google');
    }
  }

  /** Extensible Apple Sign-In OIDC slot (coming soon). */
  @Public()
  @Post('apple')
  @HttpCode(501)
  apple(@Req() req: Request) {
    limit(req, 10);
    throw new HttpException(
      {
        ok: false,
        code: 'PROVIDER_COMING_SOON',
        error: 'Sign in with Apple is coming soon. Please continue with Google for now.',
      },
      501
    );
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
    return {
      ok: true,
      providers: [
        { id: 'google', label: 'Google', enabled: true },
        { id: 'apple', label: 'Apple', enabled: false, badge: 'Soon' },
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
