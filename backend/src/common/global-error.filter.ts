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

/**
 * Global NestJS exception filter:
 * - Preserves legacy `{ "error": "Not Found" }` 404 responses and every `HttpException` body/status.
 * - Automatically captures unhandled exceptions and HTTP 5xx server failures into structured
 *   error telemetry (`system_error_events`) without blocking the HTTP response.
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
        res.status(status).json({ ok: false, error: payload });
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
