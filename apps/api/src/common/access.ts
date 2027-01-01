import { SetMetadata, createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { BaseRole, PermissionCode } from '@newwin/contracts';
import type { Request } from 'express';

/**
 * Every route declares exactly one access rule (§29.2 "endpoints without a declared permission
 * fail the build"). The start-up check and a CI test both refuse a route without one.
 */
export type AccessRule =
  | { kind: 'public' }
  | { kind: 'signed_in' }
  | { kind: 'permission'; permission: PermissionCode };

export const ACCESS_KEY = 'newwin:access';

export const Public = () => SetMetadata(ACCESS_KEY, { kind: 'public' } satisfies AccessRule);
export const SignedIn = () => SetMetadata(ACCESS_KEY, { kind: 'signed_in' } satisfies AccessRule);
export const RequirePermission = (permission: PermissionCode) =>
  SetMetadata(ACCESS_KEY, { kind: 'permission', permission } satisfies AccessRule);

export interface Principal {
  userId: string;
  sessionId: string;
  fullName: string;
  /** The person's round photo, when they have one. */
  photoFileId?: string | null;
  baseRole: BaseRole;
  roles: string[];
  permissions: ReadonlySet<string>;
  roleName: string;
  /** The role sees every customer; without it, only the customers given to this person (C-12). */
  seesAll: boolean;
  /** Set when the role does not see everything: whose customers they see (the same as userId). */
  agentId: string | null;
  /** The last day of a temporary role, when that is what `baseRole` comes from. */
  coverUntil: string | null;
  expiresAt: Date;
  csrfToken: string;
}

export interface RequestContext {
  requestId: string;
  ip: string | null;
  principal?: Principal;
}

export type AppRequest = Request & { ctx: RequestContext };

export const Ctx = createParamDecorator((_: unknown, c: ExecutionContext) => c.switchToHttp().getRequest<AppRequest>().ctx);

export const CurrentPrincipal = createParamDecorator((_: unknown, c: ExecutionContext): Principal => {
  const p = c.switchToHttp().getRequest<AppRequest>().ctx.principal;
  if (!p) throw new Error('CurrentPrincipal used on a route without a signed-in user');
  return p;
});
