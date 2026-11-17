import { Body, Controller, Get, HttpCode, HttpException, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { AllowAgent, Public } from './auth.guard.js';
import { AuthService } from './auth.service.js';
import { requireUser } from './user-context.js';

const bucket = new Map<string, { n: number; reset: number }>();
/** Tiny in-memory limiter for the unauthenticated sign-in endpoints (per IP, 30 / minute). */
function limit(req: Request) {
  const key = `${req.ip}|${req.path}`;
  const now = Date.now();
  const b = bucket.get(key);
  if (!b || b.reset < now) bucket.set(key, { n: 1, reset: now + 60_000 });
  else if (++b.n > 30)
    throw new HttpException({ ok: false, error: 'Too many sign-in attempts, slow down.' }, 429);
  if (bucket.size > 5000) bucket.clear();
}

const fail = (err: unknown, status = 401): never => {
  if (err instanceof HttpException) throw err;
  throw new HttpException(
    { ok: false, error: err instanceof Error ? err.message : String(err) },
    status
  );
};

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  /** Exchange a cryptographically verified Google OAuth ID token for a 30-day backend session. */
  @Public()
  @Post('google')
  @HttpCode(200)
  async google(@Req() req: Request, @Body() body: Record<string, any>) {
    limit(req);
    try {
      return {
        ok: true,
        ...(await this.auth.loginWithGoogle(String(body?.idToken || ''))),
      };
    } catch (err) {
      return fail(err);
    }
  }

  /** Step 1 of agent sign-in: get a one-time nonce to bind the Groth16 proof to. */
  @Public()
  @Post('agent/challenge')
  @HttpCode(200)
  agentChallenge(@Req() req: Request, @Body() body: Record<string, any>) {
    limit(req);
    return { ok: true, ...this.auth.createAgentChallenge(String(body?.agentId || '')) };
  }

  /** Step 2 of agent sign-in: submit the Groth16 proof (snarkjs proof JSON + publicSignals). */
  @Public()
  @Post('agent')
  @HttpCode(200)
  async agent(@Req() req: Request, @Body() body: Record<string, any>) {
    limit(req);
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
      return fail(err);
    }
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
