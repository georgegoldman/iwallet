import { Body, Controller, Get, Header, HttpCode, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { Public } from '../auth/auth.guard.js';
import { currentUser } from '../auth/user-context.js';
import { recordSystemError } from '../common/error-telemetry.js';
import { getVoiceWebUiHtml } from './voice-ui.js';
import { getBackendBuildInfo } from './build-info.js';

const clientErrorBucket = new Map<string, { n: number; reset: number }>();

function allowClientTelemetry(req: Request, maxPerMinute = 20): boolean {
  const ip =
    (typeof req.headers['x-forwarded-for'] === 'string'
      ? req.headers['x-forwarded-for'].split(',')[0]?.trim()
      : '') ||
    req.ip ||
    'unknown';
  const now = Date.now();
  const entry = clientErrorBucket.get(ip);
  if (!entry || entry.reset < now) {
    clientErrorBucket.set(ip, { n: 1, reset: now + 60_000 });
    return true;
  }
  entry.n += 1;
  if (clientErrorBucket.size > 2000) clientErrorBucket.clear();
  return entry.n <= maxPerMinute;
}

@Controller()
export class UiController {
  @Public()
  @Get('health')
  health() {
    return {
      ok: true,
      service: 'iwallet-backend',
      timestamp: new Date().toISOString(),
      ...getBackendBuildInfo(),
    };
  }

  /** Receives lightweight uncaught frontend JS error telemetry (rate-limited, scrubbed). */
  @Public()
  @Post('api/telemetry/client-error')
  @HttpCode(202)
  reportClientError(@Req() req: Request, @Body() body: Record<string, any>) {
    if (!allowClientTelemetry(req, 20)) {
      return { ok: true, accepted: false };
    }
    const message = String(body?.message || '').trim();
    if (!message) {
      return { ok: true, accepted: false };
    }
    const user = currentUser();
    recordSystemError({
      source: 'frontend',
      severity: body?.severity === 'warning' ? 'warning' : 'error',
      category: String(body?.kind || 'browser_error').slice(0, 40),
      route: typeof body?.route === 'string' ? body.route : null,
      errorCode: typeof body?.code === 'string' ? body.code : 'CLIENT_RUNTIME_ERROR',
      message,
      stack: typeof body?.stack === 'string' ? body.stack : null,
      userGmail: user?.gmail || null,
      identityId: user?.agentId || null,
      metadata: {
        userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : '',
      },
    });
    return { ok: true, accepted: true };
  }

  /** Serve the Voice Agent Web UI (static page; the API calls it makes need a signed-in user) */
  @Public()
  @Get()
  @Header('Content-Type', 'text/html; charset=utf-8')
  index(): string {
    return getVoiceWebUiHtml();
  }
}
