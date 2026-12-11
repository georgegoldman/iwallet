import type { NextFunction, Request, Response } from 'express';
import { extractRequestSessionToken, type AuthService } from './auth.service.js';
import {
  createExecutionContext,
  runWithExecutionContext,
  sanitizeSessionSegment,
  type AgentExecutionContext,
} from './user-context.js';

/**
 * Verifies `Authorization: Bearer <backend session token>` or the `HttpOnly` `iwallet_session`
 * cookie (issued by /auth/*), constructs a frozen `AgentExecutionContext`, and runs the rest
 * of the request inside `AsyncLocalStorage<AgentExecutionContext>`.
 */
export function createAuthMiddleware(auth: AuthService) {
  return async (
    req: Request & {
      authError?: string;
      user?: unknown;
      executionContext?: Readonly<AgentExecutionContext>;
    },
    _res: Response,
    next: NextFunction
  ) => {
    const token = extractRequestSessionToken({
      authorization: req.headers.authorization,
      cookie: req.headers.cookie,
    });
    if (!token) return next();
    try {
      const verified = await auth.verifySession(token);
      const user =
        verified.kind === 'user' && !verified.address && verified.gmail
          ? await auth.hydrateUnboundUser(verified)
          : verified;
      const headerSession = sanitizeSessionSegment(
        typeof req.headers['x-session-id'] === 'string'
          ? req.headers['x-session-id']
          : Array.isArray(req.headers['x-session-id'])
            ? req.headers['x-session-id'][0]
            : undefined
      );
      const jtiPart = sanitizeSessionSegment(user.sessionJti);
      const compositeSessionId =
        jtiPart && headerSession
          ? `${jtiPart.slice(0, 18)}:${headerSession.slice(0, 36)}`
          : headerSession || jtiPart || undefined;

      const ctx = createExecutionContext({
        user,
        sessionId: compositeSessionId,
      });
      req.user = ctx.user;
      req.executionContext = ctx;
      auth.touchSessionActivity(ctx.user, {
        userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
      });
      return runWithExecutionContext(ctx, () => next());
    } catch (err) {
      req.authError = `Invalid or expired session (${err instanceof Error ? err.message : String(err)}). Please sign in again.`;
      return next();
    }
  };
}
