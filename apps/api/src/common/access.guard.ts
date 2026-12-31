import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ACCESS_KEY, type AccessRule, type AppRequest } from './access';
import { AppError } from './errors';
import { LIMITS, RateLimiter } from './rate-limit';
import { SESSION_COOKIE, SessionService } from '../modules/auth/session.service';
import { safeEqual } from '../modules/auth/crypto';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * The single global guard (§29.2 "Authorization: guard on every endpoint").
 * Order: declared rule → session → CSRF → per-user rate limit → permission. A refusal is
 * written to the audit log by ProblemFilter, so the limit comes first and bounds those rows.
 * Agent scope is applied in services through ScopeService, and returns 404 (§4.3).
 */
@Injectable()
export class AccessGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly sessions: SessionService,
    private readonly limiter: RateLimiter,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const rule = this.reflector.getAllAndOverride<AccessRule | undefined>(ACCESS_KEY, [context.getHandler(), context.getClass()]);
    if (!rule) {
      // Start-up refuses such a route; this is a second lock so one can never be served.
      throw new Error(`Route ${context.getClass().name}.${context.getHandler().name} declares no access rule`);
    }
    if (rule.kind === 'public') return true;

    const req = context.switchToHttp().getRequest<AppRequest>();
    const token: unknown = req.cookies?.[SESSION_COOKIE];
    const principal = typeof token === 'string' ? await this.sessions.authenticate(token) : null;
    if (!principal) throw new AppError(401, 'unauthenticated');
    req.ctx.principal = principal;


    if (!SAFE_METHODS.has(req.method)) {
      const sent = req.header('x-csrf-token');
      if (!sent || !safeEqual(sent, principal.csrfToken)) throw new AppError(403, 'csrf_failed');
    }

    this.limiter.hit(`user:${principal.userId}`, LIMITS.perUser.limit, LIMITS.perUser.windowMs);

    if (rule.kind === 'permission' && !principal.permissions.has(rule.permission)) throw new AppError(403, 'forbidden');
    return true;
  }
}
