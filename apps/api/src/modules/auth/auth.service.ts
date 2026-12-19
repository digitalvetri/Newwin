import { Inject, Injectable } from '@nestjs/common';
import { DisabledMessaging, MessagingDisabledError, type MessagingProvider } from '@newwin/integrations';
import { DATABASE, type Database } from '../../db/database';
import type { Principal, RequestContext } from '../../common/access';
import { AuditService } from '../../common/audit.service';
import { AppError } from '../../common/errors';
import { log } from '../../common/logger';
import { LIMITS, RateLimiter } from '../../common/rate-limit';
import { randomToken, sha256Hex } from './crypto';
import { PasswordService } from './password.service';
import { SessionService } from './session.service';

export const MESSAGING = Symbol('MESSAGING');

const LOCK_AFTER_FAILURES = 5;
const LOCK_MINUTES = 15;
const RESET_MINUTES = 30;

export interface SignedInResult {
  token: string;
  expiresAt: Date;
  body: { user: { id: string; full_name: string; roles: string[] }; csrf_token: string };
}

/**
 * Sign-in and password flows (§4.4, §27.4). There is no second factor: decision 0010 removed MFA.
 * Unknown user, wrong password, invited and
 * deactivated accounts all give the same answer, so accounts cannot be discovered.
 */
@Injectable()
export class AuthService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(MESSAGING) private readonly messaging: MessagingProvider,
    private readonly passwords: PasswordService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
    private readonly limiter: RateLimiter,
  ) {}

  private findByIdentifier(identifier: string) {
    const id = identifier.trim();
    return this.db
      .selectFrom('users')
      .select(['id', 'full_name', 'phone', 'email', 'password_hash', 'status', 'failed_login_count', 'locked_until'])
      .where((eb) => (id.includes('@') ? eb('email', '=', id) : eb('phone', '=', id)))
      .executeTakeFirst();
  }

  async login(ctx: RequestContext, identifier: string, password: string, deviceLabel: string | null) {
    this.limiter.hit(`login:ip:${ctx.ip}`, LIMITS.loginPerIp.limit, LIMITS.loginPerIp.windowMs);
    this.limiter.hit(`login:acct:${identifier.trim().toLowerCase()}`, LIMITS.loginPerAccount.limit, LIMITS.loginPerAccount.windowMs);

    const user = await this.findByIdentifier(identifier);
    if (user?.locked_until && user.locked_until > new Date()) {
      const seconds = Math.ceil((user.locked_until.getTime() - Date.now()) / 1000);
      throw new AppError(423, 'account_locked', { headers: { 'Retry-After': String(seconds) }, detail: `Try again in ${Math.ceil(seconds / 60)} minutes` });
    }
    const ok = await this.passwords.verify(user?.status === 'active' ? user.password_hash : null, password);
    if (!user || user.status !== 'active' || !ok) {
      if (user && user.status === 'active') await this.recordFailure(ctx, user.id, user.failed_login_count + 1);
      throw new AppError(401, 'invalid_credentials');
    }

    await this.db.updateTable('users').set({ failed_login_count: 0, locked_until: null }).where('id', '=', user.id).execute();

    const access = await this.sessions.access(user.id);
    const signedIn = await this.db.transaction().execute(async (trx) => {
      const s = await this.sessions.create(trx, { userId: user.id, baseRole: access.baseRole, ip: ctx.ip, deviceLabel });
      await trx.updateTable('users').set({ last_login_at: new Date() }).where('id', '=', user.id).execute();
      await this.audit.write({ ...ctx, principal: { userId: user.id } as Principal }, { action: 'auth.login', entityType: 'user', entityId: user.id }, trx);
      return s;
    });
    return {
      session: signedIn,
      body: {
        user: { id: user.id, full_name: user.full_name, roles: access.roles },
        csrf_token: signedIn.csrfToken,
      },
    };
  }

  /** Progressive delay, then a temporary lock and an alert to every active admin (§4.4). */
  private async recordFailure(ctx: RequestContext, userId: string, failures: number): Promise<void> {
    const delayMs = Math.min(250 * 2 ** (failures - 1), 4000);
    if (failures >= LOCK_AFTER_FAILURES) {
      const until = new Date(Date.now() + LOCK_MINUTES * 60_000);
      await this.db.transaction().execute(async (trx) => {
        await trx.updateTable('users').set({ failed_login_count: 0, locked_until: until }).where('id', '=', userId).execute();
        await this.audit.write(ctx, { action: 'auth.account_locked', entityType: 'user', entityId: userId, after: { locked_until: until } }, trx);
        const admins = await trx
          .selectFrom('users as u')
          .innerJoin('user_roles as ur', 'ur.user_id', 'u.id')
          .innerJoin('roles as r', 'r.id', 'ur.role_id')
          .select('u.id')
          .where('r.base_role', '=', 'ADMIN')
          .where('u.status', '=', 'active')
          .execute();
        if (admins.length) {
          await trx
            .insertInto('notifications')
            .values(admins.map((a) => ({ user_id: a.id, channel: 'in_app', template_code: 'account_locked', payload: JSON.stringify({ user_id: userId, locked_until: until }) })))
            .execute();
        }
      });
      log.warn('account locked after failed sign-ins', { user_id: userId, request_id: ctx.requestId });
    } else {
      await this.db.updateTable('users').set({ failed_login_count: failures }).where('id', '=', userId).execute();
    }
    await new Promise((r) => setTimeout(r, delayMs));
  }

  /**
   * Confirms the password again inside a session (§27.15, §27.20). Success stamps the session;
   * sensitive actions accept it for five minutes. Attempts share the sign-in limit, and every
   * failure is audited.
   */
  async reauth(ctx: RequestContext, p: Principal, b: { password: string }) {
    this.limiter.hit(`reauth:${p.userId}`, LIMITS.loginPerAccount.limit, LIMITS.loginPerAccount.windowMs);
    const user = await this.db.selectFrom('users').select(['password_hash']).where('id', '=', p.userId).executeTakeFirstOrThrow();
    const ok = await this.passwords.verify(user.password_hash, b.password);
    if (!ok) {
      await this.audit.write(ctx, { action: 'auth.reauth_failed', entityType: 'user', entityId: p.userId, after: { method: 'password' } });
      throw new AppError(401, 'invalid_credentials');
    }
    const at = new Date();
    await this.db.transaction().execute(async (trx) => {
      await trx.updateTable('user_sessions').set({ reauth_at: at }).where('id', '=', p.sessionId).execute();
      await this.audit.write(ctx, { action: 'auth.reauth', entityType: 'user', entityId: p.userId, after: { method: 'password' } }, trx);
    });
    return { reauth_at: at.toISOString(), valid_seconds: 300 };
  }

  async changePassword(ctx: RequestContext, p: Principal, current: string, next: string): Promise<void> {
    const user = await this.db.selectFrom('users').select(['password_hash', 'phone', 'email', 'full_name']).where('id', '=', p.userId).executeTakeFirstOrThrow();
    if (!(await this.passwords.verify(user.password_hash, current))) throw new AppError(401, 'invalid_credentials');
    if (current === next) throw new AppError(422, 'weak_password', { errors: [{ field: 'new_password', message: 'Choose a password different from the current one' }] });
    this.passwords.assertStrong(next, { phone: user.phone, email: user.email, fullName: user.full_name });
    const hash = await this.passwords.hash(next);
    await this.db.transaction().execute(async (trx) => {
      await trx.updateTable('users').set({ password_hash: hash, updated_at: new Date() }).where('id', '=', p.userId).execute();
      const revoked = await this.sessions.revokeAll(p.userId, trx, p.sessionId);
      await this.audit.write(ctx, { action: 'auth.password_changed', entityType: 'user', entityId: p.userId, after: { other_sessions_revoked: revoked } }, trx);
    });
  }

  /** Always answers the same way. Sends the link only through a configured messaging provider. */
  async requestReset(ctx: RequestContext, identifier: string): Promise<void> {
    this.limiter.hit(`reset:ip:${ctx.ip}`, LIMITS.resetPerIp.limit, LIMITS.resetPerIp.windowMs);
    const user = await this.findByIdentifier(identifier);
    if (!user || user.status !== 'active') return;
    if (this.messaging instanceof DisabledMessaging) {
      await this.audit.write(ctx, { action: 'auth.password_reset_undeliverable', entityType: 'user', entityId: user.id, reason: 'Messaging is off (Q-70); an admin must help this user' });
      log.warn('password reset requested but messaging is off', { user_id: user.id, request_id: ctx.requestId });
      return;
    }
    const token = randomToken(32);
    await this.db
      .insertInto('auth_tokens')
      .values({ user_id: user.id, purpose: 'password_reset', token_hash: sha256Hex(token), expires_at: new Date(Date.now() + RESET_MINUTES * 60_000) })
      .execute();
    try {
      await this.messaging.send({ to: user.phone, channel: 'sms', templateCode: 'password_reset', body: `New Win CRM password reset code: ${token}. It expires in ${RESET_MINUTES} minutes.` });
      await this.audit.write(ctx, { action: 'auth.password_reset_requested', entityType: 'user', entityId: user.id });
    } catch (err) {
      if (!(err instanceof MessagingDisabledError)) log.error('password reset message failed', { user_id: user.id, error: (err as Error).message });
      await this.audit.write(ctx, { action: 'auth.password_reset_undeliverable', entityType: 'user', entityId: user.id, reason: (err as Error).message });
    }
  }

  /** Accepts an invite or reset token. Activates an invited account and signs out every session. */
  async resetPassword(ctx: RequestContext, token: string, next: string): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const t = await trx
        .selectFrom('auth_tokens as t')
        .innerJoin('users as u', 'u.id', 't.user_id')
        .select(['t.id', 't.user_id', 't.expires_at', 't.used_at', 't.purpose', 'u.status', 'u.phone', 'u.email', 'u.full_name'])
        .where('t.token_hash', '=', sha256Hex(token))
        .where('t.purpose', 'in', ['invite', 'password_reset'])
        .forUpdate()
        .executeTakeFirst();
      if (!t || t.used_at || t.expires_at <= new Date() || t.status === 'deactivated') throw new AppError(410, 'token_expired');
      this.passwords.assertStrong(next, { phone: t.phone, email: t.email, fullName: t.full_name });
      const hash = await this.passwords.hash(next);
      await trx.updateTable('auth_tokens').set({ used_at: new Date() }).where('id', '=', t.id).execute();
      await trx
        .updateTable('users')
        .set({ password_hash: hash, status: t.status === 'invited' ? 'active' : t.status, failed_login_count: 0, locked_until: null, updated_at: new Date() })
        .where('id', '=', t.user_id)
        .execute();
      await this.sessions.revokeAll(t.user_id, trx);
      await this.audit.write({ ...ctx, principal: { userId: t.user_id } as Principal }, { action: t.purpose === 'invite' ? 'auth.invite_accepted' : 'auth.password_reset', entityType: 'user', entityId: t.user_id }, trx);
    });
  }
}
