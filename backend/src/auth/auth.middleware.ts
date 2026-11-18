import type { NextFunction, Request, Response } from 'express';
import type { AuthService } from './auth.service.js';
import { runAsUser } from './user-context.js';

/**
 * Verifies `Authorization: Bearer <backend session token>` (if present; issued by /auth/*) and runs the rest of the request
 * inside the user's AsyncLocalStorage context. Invalid tokens do not fail here: the request simply
 * continues unauthenticated and AuthGuard rejects it on protected routes.
 */
export function createAuthMiddleware(auth: AuthService) {
  return async (req: Request & { authError?: string; user?: unknown }, _res: Response, next: NextFunction) => {
    const header = req.headers.authorization || '';
    if (!header.toLowerCase().startsWith('bearer ')) return next();
    const token = header.slice(7).trim();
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
