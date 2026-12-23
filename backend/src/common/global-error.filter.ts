import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  NotFoundException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { currentUser } from '../auth/user-context.js';
import { recordSystemError } from './error-telemetry.js';

const SENSITIVE_INFRA_LEAK_RE =
  /(?:exceed_egress_quota|spend\s+caps?|upgrade\s+their\s+plan|service\s+for\s+this\s+project\s+is\s+restricted|supabase|postgrest|PGRST\d+|SQLITE_|D1_ERROR|cf-db|memory-worker|getIWalletAgentsForUser|getUserRecordByAddressOrEmail|saveUserRecordToDb|relation\s+"[^"]+"\s+does\s+not\s+exist|ECONNREFUSED|ETIMEDOUT)/i;

/**
 * Global NestJS exception filter:
 * - Preserves legacy `{ "error": "Not Found" }` 404 responses and safe `HttpException` responses.
 * - Scrubs infrastructure, database, provider, and quota details from 5xx/leaking HTTP responses
 *   so internal clues are never exposed to end users while still capturing full details in telemetry.
 */
@Catch()
export class GlobalErrorFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<Request>();
    const res = ctx.getResponse<Response>();

    if (exception instanceof NotFoundException) {
      res.status(404).json({ error: 'Not Found' });
      return;
    }

    const user = currentUser();
    const route = req?.originalUrl || req?.url || '';
    const method = req?.method || '';

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const payload = exception.getResponse();

      if (status >= 500) {
        const msg =
          typeof payload === 'string'
            ? payload
            : String(
                (payload as Record<string, any>)?.error ||
                  (payload as Record<string, any>)?.message ||
                  exception.message
              );
        recordSystemError({
          source: 'backend',
          severity: status >= 503 ? 'critical' : 'error',
          category: 'http_5xx',
          route,
          method,
          statusCode: status,
          errorCode:
            typeof payload === 'object' && payload && 'code' in payload
              ? String((payload as Record<string, any>).code || '')
              : `HTTP_${status}`,
          message: msg,
          stack: exception.stack || null,
          userGmail: user?.gmail || null,
          identityId: user?.agentId || null,
        });
      }

      if (typeof payload === 'string') {
        const safeText = SENSITIVE_INFRA_LEAK_RE.test(payload)
          ? 'Service temporarily unavailable. Please try again in a moment.'
          : payload;
        res.status(status).json({ ok: false, error: safeText });
      } else if (payload && typeof payload === 'object') {
        const obj = { ...(payload as Record<string, any>) };
        const rawErr = typeof obj.error === 'string' ? obj.error : '';
        const rawMsg = typeof obj.message === 'string' ? obj.message : '';
        if (SENSITIVE_INFRA_LEAK_RE.test(rawErr) || SENSITIVE_INFRA_LEAK_RE.test(rawMsg)) {
          const safeMsg = 'Service temporarily unavailable. Please try again in a moment.';
          if ('error' in obj) obj.error = safeMsg;
          if ('message' in obj) obj.message = safeMsg;
          if (!('error' in obj) && !('message' in obj)) obj.error = safeMsg;
        }
        res.status(status).json(obj);
      } else {
        res.status(status).json(payload);
      }
      return;
    }

    const err = exception instanceof Error ? exception : new Error(String(exception));
    console.error(`[GlobalErrorFilter] Unhandled error on ${method} ${route}:`, err);
    recordSystemError({
      source: 'backend',
      severity: 'critical',
      category: 'unhandled_http_error',
      route,
      method,
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      errorCode: 'UNHANDLED_EXCEPTION',
      message: err.message || 'Internal server error',
      stack: err.stack || null,
      userGmail: user?.gmail || null,
      identityId: user?.agentId || null,
    });

    if (!res.headersSent) {
      res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
        ok: false,
        error: 'Internal server error',
      });
    }
  }
}
