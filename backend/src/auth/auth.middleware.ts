import type { NextFunction, Request, Response } from 'express';
import { extractRequestSessionToken, type AuthService } from './auth.service.js';
import { runAsUser } from './user-context.js';

/**
 * Verifies `Authorization: Bearer <backend session token>` or the `HttpOnly` `iwallet_session`
 * cookie (issued by /auth/*) and runs the rest of the request inside the user's AsyncLocalStorage
 * context. Invalid/revoked tokens do not throw here: AuthGuard rejects protected routes cleanly.
 */
export function createAuthMiddleware(auth: AuthService) {
  return async (req: Request & { authError?: string; user?: unknown }, _res: Response, next: NextFunction) => {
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
      req.user = user;
      return runAsUser(user, () => next());
    } catch (err) {
      req.authError = `Invalid or expired session (${err instanceof Error ? err.message : String(err)}). Please sign in again.`;
      return next();
    }
  };
}
