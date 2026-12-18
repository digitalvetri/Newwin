import { likePattern } from '../../common/pagination';
import { Inject, Injectable } from '@nestjs/common';
import { DisabledMessaging, type MessagingProvider } from '@newwin/integrations';
import { randomBytes } from 'node:crypto';
import { sql } from 'kysely';
import { DATABASE, type Database, type Executor } from '../../db/database';
import type { RequestContext } from '../../common/access';
import { AuditService } from '../../common/audit.service';
import { AppError, conflict, isUniqueViolation, notFound } from '../../common/errors';
import { log } from '../../common/logger';
import { decodeOffsetCursor, pageResult } from '../../common/pagination';
import { MESSAGING } from '../auth/auth.service';
import { randomToken, sha256Hex } from '../auth/crypto';
import { SessionService } from '../auth/session.service';

const INVITE_HOURS = 72;

export interface NewLogin {
  fullName: string;
  phone: string;
  email?: string | null;
  roleIds: string[];
}

/** Users and role grants (§27.5). Every change is audited, because user.manage is sensitive. */
@Injectable()
export class UsersService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(MESSAGING) private readonly messaging: MessagingProvider,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
  ) {}

  async list(q: { role?: string; status?: string; branch_id?: string; q?: string; limit: number; cursor?: string }) {
    const page = decodeOffsetCursor(q.cursor, q.limit);
    let base = this.db.selectFrom('users as u').leftJoin('agent_profiles as ap', 'ap.user_id', 'u.id');
    if (q.status) base = base.where('u.status', '=', q.status);
    if (q.branch_id) base = base.where('ap.branch_id', '=', q.branch_id);
    if (q.q) {
      const pattern = likePattern(q.q);
      base = base.where((eb) => eb.or([eb('u.full_name', 'ilike', pattern), eb('u.phone', 'like', pattern)]));
    }
    if (q.role) {
      base = base.where((eb) =>
        eb.exists(eb.selectFrom('user_roles as ur').innerJoin('roles as r', 'r.id', 'ur.role_id').select('ur.user_id').whereRef('ur.user_id', '=', 'u.id').where('r.code', '=', q.role!)),
      );
    }
    const total = Number((await base.select((eb) => eb.fn.countAll().as('n')).executeTakeFirstOrThrow()).n);
    const rows = await base
      .select([
        'u.id', 'u.full_name', 'u.phone', 'u.email', 'u.status', 'u.mfa_enabled', 'u.last_login_at', 'ap.branch_id',
        sql<string[]>`ARRAY(SELECT r.code FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = u.id ORDER BY r.code)`.as('roles'),
      ])
      .orderBy('u.full_name')
      .orderBy('u.id')
      .limit(page.limit)
      .offset(page.offset)
      .execute();
    return pageResult(rows, page, total);
  }

  /** Roles must exist and share one base role. Returns that base role. */
  private async checkRoles(db: Executor, roleIds: string[]): Promise<'ADMIN' | 'FIELD_AGENT'> {
    const roles = await db.selectFrom('roles').select(['id', 'base_role']).where('id', 'in', roleIds).execute();
    if (roles.length !== new Set(roleIds).size) throw new AppError(422, 'validation_failed', { errors: [{ field: 'role_ids', message: 'Unknown role' }] });
    const bases = new Set(roles.map((r) => r.base_role));
    if (bases.size !== 1) throw new AppError(422, 'validation_failed', { errors: [{ field: 'role_ids', message: 'Admin and field-agent roles cannot be combined' }] });
    return [...bases][0] as 'ADMIN' | 'FIELD_AGENT';
  }

  /**
   * Creates an invited login inside the caller's transaction. Shared by POST /users and POST /agents.
   * The invite goes through the messaging provider; when messaging is off, the one-time token is
   * returned to the admin to hand over in person, and that is audited.
   */
  async createLogin(ctx: RequestContext, trx: Executor, input: NewLogin, expectBase: 'ADMIN' | 'FIELD_AGENT') {
    const base = await this.checkRoles(trx, input.roleIds);
    if (base !== expectBase) {
      throw new AppError(422, 'validation_failed', {
        errors: [{ field: 'role_ids', message: expectBase === 'ADMIN' ? 'Field agents are created through /agents' : 'Agents need a field-agent role' }],
      });
    }
    const org = await trx.selectFrom('organizations').select('id').orderBy('created_at').executeTakeFirstOrThrow();
    let userId: string;
    try {
      userId = (
        await trx
          .insertInto('users')
          .values({
            organization_id: org.id,
            full_name: input.fullName,
            phone: input.phone,
            email: input.email ?? null,
            password_hash: `!invited:${randomBytes(16).toString('hex')}`,
            status: 'invited',
          })
          .returning('id')
          .executeTakeFirstOrThrow()
      ).id;
    } catch (err) {
      if (isUniqueViolation(err, 'users_phone_key')) throw conflict('phone_in_use');
      if (isUniqueViolation(err, 'users_email_key')) throw conflict('email_in_use');
      throw err;
    }
    await trx.insertInto('user_roles').values(input.roleIds.map((role_id) => ({ user_id: userId, role_id, granted_by: ctx.principal!.userId }))).execute();
    const token = randomToken(32);
    await trx
      .insertInto('auth_tokens')
      .values({ user_id: userId, purpose: 'invite', token_hash: sha256Hex(token), expires_at: new Date(Date.now() + INVITE_HOURS * 3_600_000) })
      .execute();
    return { userId, inviteToken: token };
  }

  /** Sends the invite after commit (nothing slow inside a transaction, §24.9). */
  async deliverInvite(ctx: RequestContext, userId: string, phone: string, token: string): Promise<{ delivered: boolean; token?: string }> {
    if (this.messaging instanceof DisabledMessaging) {
      await this.audit.write(ctx, { action: 'user.invite_handed_over', entityType: 'user', entityId: userId, reason: 'Messaging is off (Q-70): invite code shown once to the admin' });
      return { delivered: false, token };
    }
    try {
      await this.messaging.send({ to: phone, channel: 'sms', templateCode: 'user_invite', body: `You are invited to New Win CRM. Your one-time code: ${token}. It expires in ${INVITE_HOURS} hours.` });
      return { delivered: true };
    } catch (err) {
      log.error('invite delivery failed', { user_id: userId, error: (err as Error).message, request_id: ctx.requestId });
      await this.audit.write(ctx, { action: 'user.invite_undeliverable', entityType: 'user', entityId: userId, reason: (err as Error).message });
      return { delivered: false, token };
    }
  }

  async create(ctx: RequestContext, input: NewLogin) {
    const { userId, inviteToken } = await this.db.transaction().execute(async (trx) => {
      const r = await this.createLogin(ctx, trx, input, 'ADMIN');
      await this.audit.write(ctx, { action: 'user.create', entityType: 'user', entityId: r.userId, after: { full_name: input.fullName, phone: input.phone, email: input.email ?? null, role_ids: input.roleIds } }, trx);
      return r;
    });
    const invite = await this.deliverInvite(ctx, userId, input.phone, inviteToken);
    return { id: userId, status: 'invited', invite };
  }

  private async activeAdminCount(db: Executor, excludeUserId?: string): Promise<number> {
    let q = db
      .selectFrom('users as u')
      .where('u.status', 'in', ['active', 'invited'])
      .where((eb) => eb.exists(eb.selectFrom('user_roles as ur').innerJoin('roles as r', 'r.id', 'ur.role_id').select('ur.user_id').whereRef('ur.user_id', '=', 'u.id').where('r.code', '=', 'ADMIN')));
    if (excludeUserId) q = q.where('u.id', '!=', excludeUserId);
    return Number((await q.select((eb) => eb.fn.countAll().as('n')).executeTakeFirstOrThrow()).n);
  }

  async patch(ctx: RequestContext, id: string, input: { full_name?: string; email?: string | null; role_ids?: string[] }) {
    return this.db.transaction().execute(async (trx) => {
      const before = await trx.selectFrom('users').select(['id', 'full_name', 'email', 'status']).where('id', '=', id).forUpdate().executeTakeFirst();
      if (!before) throw notFound();
      const beforeRoles = (await trx.selectFrom('user_roles').select('role_id').where('user_id', '=', id).execute()).map((r) => r.role_id);
      if (input.role_ids) {
        if (id === ctx.principal!.userId) throw new AppError(403, 'self_role_change');
        const currentBase = beforeRoles.length ? await this.checkRoles(trx, beforeRoles) : null;
        const nextBase = await this.checkRoles(trx, input.role_ids);
        if (currentBase && currentBase !== nextBase) {
          throw new AppError(422, 'validation_failed', { errors: [{ field: 'role_ids', message: 'A user cannot move between admin and field-agent roles' }] });
        }
        const adminRole = await trx.selectFrom('roles').select('id').where('code', '=', 'ADMIN').executeTakeFirstOrThrow();
        const losesAdmin = beforeRoles.includes(adminRole.id) && !input.role_ids.includes(adminRole.id);
        if (losesAdmin && (await this.activeAdminCount(trx, id)) === 0) throw conflict('last_admin');
        await trx.deleteFrom('user_roles').where('user_id', '=', id).execute();
        await trx.insertInto('user_roles').values(input.role_ids.map((role_id) => ({ user_id: id, role_id, granted_by: ctx.principal!.userId }))).execute();
      }
      const set: { full_name?: string; email?: string | null; updated_at: Date } = { updated_at: new Date() };
      if (input.full_name !== undefined) set.full_name = input.full_name;
      if (input.email !== undefined) set.email = input.email;
      try {
        await trx.updateTable('users').set(set).where('id', '=', id).execute();
      } catch (err) {
        if (isUniqueViolation(err, 'users_email_key')) throw conflict('email_in_use');
        throw err;
      }
      await this.audit.write(ctx, { action: input.role_ids ? 'user.roles_change' : 'user.update', entityType: 'user', entityId: id, before: { ...before, role_ids: beforeRoles }, after: input }, trx);
      return { id, status: before.status };
    });
  }

  async deactivate(ctx: RequestContext, id: string, reason: string) {
    return this.db.transaction().execute(async (trx) => {
      const user = await trx.selectFrom('users').select(['id', 'status']).where('id', '=', id).forUpdate().executeTakeFirst();
      if (!user) throw notFound();
      const isAgent = await trx.selectFrom('agent_profiles').select('user_id').where('user_id', '=', id).executeTakeFirst();
      if (isAgent) throw conflict('checklist_incomplete', 'Field agents are deactivated through /agents/{id}/deactivate, which runs the checklist');
      if (user.status === 'deactivated') return { id, status: 'deactivated' };
      if ((await this.activeAdminCount(trx, id)) === 0) throw conflict('last_admin');
      await trx.updateTable('users').set({ status: 'deactivated', updated_at: new Date() }).where('id', '=', id).execute();
      const revoked = await this.sessions.revokeAll(id, trx);
      await this.audit.write(ctx, { action: 'user.deactivate', entityType: 'user', entityId: id, before: { status: user.status }, after: { status: 'deactivated', sessions_revoked: revoked }, reason }, trx);
      return { id, status: 'deactivated' };
    });
  }

  async roles() {
    return this.db.selectFrom('roles').select(['id', 'code', 'name', 'base_role', 'is_system']).orderBy('code').execute();
  }
}
