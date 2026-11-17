import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { currentUser } from './user-context.js';

export const IS_PUBLIC = 'isPublic';
/** Marks a route as readable without sign-in (no user-specific data). */
export const Public = () => SetMetadata(IS_PUBLIC, true);

export const ALLOW_AGENT = 'allowAgent';
/** Also accessible to authenticated iWallet AGENT principals (default: human users only). */
export const AllowAgent = () => SetMetadata(ALLOW_AGENT, true);

/** Global guard: every route requires a verified Google user unless marked @Public(). */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;
    const user = currentUser();
    if (user) {
      const allowAgent = this.reflector.getAllAndOverride<boolean>(ALLOW_AGENT, [
        context.getHandler(),
        context.getClass(),
      ]);
      if (user.kind === 'agent' && !allowAgent) {
        throw new ForbiddenException({
          ok: false,
          error: 'This action requires a signed-in user; agent sessions may only use agent endpoints.',
        });
      }
      return true;
    }
    const req = context.switchToHttp().getRequest<{ authError?: string }>();
    throw new UnauthorizedException({
      ok: false,
      error:
        req.authError ||
        'Authentication required: sign in via /auth/google or /auth/agent and send "Authorization: Bearer <session token>".',
    });
  }
}
