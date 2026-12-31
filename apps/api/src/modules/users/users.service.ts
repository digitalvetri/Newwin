import { likePattern } from '../../common/pagination';
import { Inject, Injectable } from '@nestjs/common';
import { DisabledMessaging, type MessagingProvider } from '@newwin/integrations';
import { randomBytes } from 'node:crypto';
import { sql } from 'kysely';
import { DATABASE, type Database, type Executor } from '../../db/database';
import { BRANCH_ROLES, isBaseRole, ROLE_NAMES, type BaseRole } from '@newwin/contracts';
import type { RequestContext } from '../../common/access';
import { AuditService } from '../../common/audit.service';
import { todayIst } from '../../common/dates';
import { AppError, conflict, invalid, isUniqueViolation, notFound } from '../../common/errors';
import { log } from '../../common/logger';
import { decodeOffsetCursor, pageResult } from '../../common/pagination';
import { MESSAGING } from '../auth/auth.service';
import { randomToken, sha256Hex } from '../auth/crypto';
import { SessionService } from '../auth/session.service';

const INVITE_HOURS = 72;

type Cover = { id: string; role: string; branch: string | null; from_date: string; to_date: string; reason: string };

export interface NewLogin {
  fullName: string;
  phone: string;
  email?: string | null;
  roleId: string;
  /** Only for a Branch Manager or Credit Manager. */
  branchId?: string | null;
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
    let base = this.db.selectFrom('users as u').leftJoin('agent_profiles as ap', 'ap.user_id', 'u.id').leftJoin('branches as b', (j) => j.on(sql<boolean>`b.id = coalesce(u.branch_id, ap.branch_id)`));
    if (q.status) base = base.where('u.status', '=', q.status);
    if (q.branch_id) base = base.where(sql<boolean>`coalesce(u.branch_id, ap.branch_id) = ${q.branch_id}`);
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
        'u.id', 'u.full_name', 'u.phone', 'u.email', 'u.status', 'u.last_login_at', 'b.name as branch_name',
        sql<string | null>`coalesce(u.branch_id, ap.branch_id)`.as('branch_id'),
        sql<string[]>`ARRAY(SELECT r.code FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = u.id ORDER BY r.code)`.as('roles'),
        sql<string[]>`ARRAY(SELECT r.name FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = u.id ORDER BY r.code)`.as('role_names'),
        sql<Cover[]>`(SELECT coalesce(json_agg(json_build_object('id', c.id, 'role', r.name, 'branch', cb.name, 'from_date', c.from_date, 'to_date', c.to_date, 'reason', c.reason) ORDER BY c.from_date), '[]')
          FROM role_covers c JOIN roles r ON r.id = c.role_id LEFT JOIN branches cb ON cb.id = c.branch_id
         WHERE c.user_id = u.id AND c.ended_at IS NULL AND c.to_date >= (now() AT TIME ZONE 'Asia/Kolkata')::date)`.as('covers'),
      ])
      .orderBy('u.full_name')
      .orderBy('u.id')
      .limit(page.limit)
      .offset(page.offset)
      .execute();
    return pageResult(rows, page, total);
  }

  /** One role per person (A7 rule 1). Unknown roles are refused. */
  private async role(db: Executor, id: string): Promise<{ id: string; code: string; name: string; base_role: BaseRole }> {
    const r = await db.selectFrom('roles').select(['id', 'code', 'name', 'base_role']).where('id', '=', id).executeTakeFirst();
    if (!r || !isBaseRole(r.base_role)) throw invalid('role_ids', 'Unknown role');
    return { ...r, base_role: r.base_role };
  }

  /** A Branch Manager and a Credit Manager have exactly one branch; everyone else has none here. */
  private async branchFor(db: Executor, base: BaseRole, branchId: string | null | undefined): Promise<string | null> {
    if (!BRANCH_ROLES.includes(base)) {
      if (branchId) throw invalid('branch_id', `${ROLE_NAMES[base]} is not tied to a branch here`);
      return null;
    }
    if (!branchId) throw invalid('branch_id', `Choose the branch of this ${ROLE_NAMES[base]}`);
    const b = await db.selectFrom('branches').select(['id', 'status']).where('id', '=', branchId).executeTakeFirst();
    if (!b || b.status !== 'active') throw invalid('branch_id', 'Choose an open branch');
    return b.id;
  }

  /**
   * Creates an invited login inside the caller's transaction. Shared by POST /users and POST /agents.
   * The invite goes through the messaging provider; when messaging is off, the one-time token is
   * returned to the admin to hand over in person, and that is audited.
   */
  async createLogin(ctx: RequestContext, trx: Executor, input: NewLogin, kind: 'office' | 'agent') {
    const role = await this.role(trx, input.roleId);
    if ((role.base_role === 'FIELD_AGENT') !== (kind === 'agent')) throw invalid('role_ids', kind === 'office' ? 'Add a field agent under Agents' : 'Agents need a field-agent role');
    const branchId = kind === 'office' ? await this.branchFor(trx, role.base_role, input.branchId) : null;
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
            branch_id: branchId,
          })
          .returning('id')
          .executeTakeFirstOrThrow()
      ).id;
    } catch (err) {
      if (isUniqueViolation(err, 'users_phone_key')) throw conflict('phone_in_use');
      if (isUniqueViolation(err, 'users_email_key')) throw conflict('email_in_use');
      throw err;
    }
    await trx.insertInto('user_roles').values({ user_id: userId, role_id: role.id, granted_by: ctx.principal!.userId }).execute();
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
      const r = await this.createLogin(ctx, trx, input, 'office');
      await this.audit.write(ctx, { action: 'user.create', entityType: 'user', entityId: r.userId, after: { full_name: input.fullName, phone: input.phone, email: input.email ?? null, role_ids: [input.roleId], branch_id: input.branchId ?? null } }, trx);
      return r;
    });
    const invite = await this.deliverInvite(ctx, userId, input.phone, inviteToken);
    return { id: userId, status: 'invited', invite };
  }

  /**
   * Admins who stay admins: their own role is Admin and no other temporary role replaces it now or
   * later. Every change that could take the last one away asks this first.
   */
  private async activeAdminCount(db: Executor, excludeUserId?: string): Promise<number> {
    let q = db
      .selectFrom('users as u')
      .where('u.status', 'in', ['active', 'invited'])
      .where((eb) => eb.exists(eb.selectFrom('user_roles as ur').innerJoin('roles as r', 'r.id', 'ur.role_id').select('ur.user_id').whereRef('ur.user_id', '=', 'u.id').where('r.code', '=', 'ADMIN')))
      .where(sql<boolean>`NOT EXISTS (SELECT 1 FROM role_covers c JOIN roles cr ON cr.id = c.role_id WHERE c.user_id = u.id AND cr.base_role <> 'ADMIN' AND c.ended_at IS NULL AND c.to_date >= (now() AT TIME ZONE 'Asia/Kolkata')::date)`);
    if (excludeUserId) q = q.where('u.id', '!=', excludeUserId);
    return Number((await q.select((eb) => eb.fn.countAll().as('n')).executeTakeFirstOrThrow()).n);
  }

  async patch(ctx: RequestContext, id: string, input: { full_name?: string; email?: string | null; role_ids?: string[]; branch_id?: string | null }) {
    return this.db.transaction().execute(async (trx) => {
      const before = await trx.selectFrom('users').select(['id', 'full_name', 'email', 'status', 'branch_id']).where('id', '=', id).forUpdate().executeTakeFirst();
      if (!before) throw notFound();
      const beforeRoles = (await trx.selectFrom('user_roles').select('role_id').where('user_id', '=', id).execute()).map((r) => r.role_id);
      const set: { full_name?: string; email?: string | null; branch_id?: string | null; updated_at: Date } = { updated_at: new Date() };
      if (input.role_ids || input.branch_id !== undefined) {
        if (id === ctx.principal!.userId) throw new AppError(403, 'self_role_change');
        const current = beforeRoles[0] ? await this.role(trx, beforeRoles[0]) : null;
        const next = await this.role(trx, input.role_ids?.[0] ?? beforeRoles[0]!);
        if (current && (current.base_role === 'FIELD_AGENT') !== (next.base_role === 'FIELD_AGENT')) {
          throw invalid('role_ids', 'A field agent and an office user are separate logins. Add a new user instead');
        }
        const losesAdmin = current?.base_role === 'ADMIN' && next.base_role !== 'ADMIN';
        if (losesAdmin && (await this.activeAdminCount(trx, id)) === 0) throw conflict('last_admin');
        // Moving within the branch roles keeps the branch unless another is given.
        set.branch_id = await this.branchFor(trx, next.base_role, input.branch_id !== undefined ? input.branch_id : BRANCH_ROLES.includes(next.base_role) ? before.branch_id : null);
        // Granted anew for a new branch too: reports made before that date close to them.
        if (input.role_ids || set.branch_id !== before.branch_id) {
          await trx.deleteFrom('user_roles').where('user_id', '=', id).execute();
          await trx.insertInto('user_roles').values({ user_id: id, role_id: next.id, granted_by: ctx.principal!.userId }).execute();
        }
      }
      if (input.full_name !== undefined) set.full_name = input.full_name;
      if (input.email !== undefined) set.email = input.email;
      try {
        await trx.updateTable('users').set(set).where('id', '=', id).execute();
      } catch (err) {
        if (isUniqueViolation(err, 'users_email_key')) throw conflict('email_in_use');
        throw err;
      }
      await this.audit.write(ctx, { action: input.role_ids || input.branch_id !== undefined ? 'user.roles_change' : 'user.update', entityType: 'user', entityId: id, before: { ...before, role_ids: beforeRoles }, after: input }, trx);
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

  /**
   * A7 rule 5: someone is on leave, and an Admin gives another office user their role from one day
   * to another. While it runs it replaces that person's own role; nobody gives one to themselves,
   * and a field agent never gets one (rule 4: they never approve or pay).
   */
  async startCover(ctx: RequestContext, id: string, b: { role_id: string; branch_id?: string | null; from_date: string; to_date: string; reason: string }) {
    if (id === ctx.principal!.userId) throw new AppError(403, 'self_role_change');
    if (b.from_date < todayIst()) throw invalid('from_date', 'Choose today or a later day');
    return this.db.transaction().execute(async (trx) => {
      const user = await trx.selectFrom('users').select(['id', 'status', 'branch_id']).where('id', '=', id).forUpdate().executeTakeFirst();
      if (!user) throw notFound();
      if (user.status !== 'active') throw invalid('role_id', 'Choose an active user');
      const own = await trx.selectFrom('user_roles').select('role_id').where('user_id', '=', id).executeTakeFirstOrThrow();
      const current = await this.role(trx, own.role_id);
      const next = await this.role(trx, b.role_id);
      if (current.base_role === 'FIELD_AGENT' || next.base_role === 'FIELD_AGENT') throw invalid('role_id', 'Temporary roles are for office users only');
      const branchId = await this.branchFor(trx, next.base_role, b.branch_id);
      if (current.id === next.id && user.branch_id === branchId) throw invalid('role_id', 'This is already their role');
      const clash = await trx.selectFrom('role_covers').select('id').where('user_id', '=', id).where('ended_at', 'is', null).where('from_date', '<=', b.to_date).where('to_date', '>=', b.from_date).executeTakeFirst();
      if (clash) throw conflict('cover_overlap');
      if (current.base_role === 'ADMIN' && next.base_role !== 'ADMIN' && (await this.activeAdminCount(trx, id)) === 0) throw conflict('last_admin');
      const row = await trx
        .insertInto('role_covers')
        .values({ user_id: id, role_id: next.id, branch_id: branchId, from_date: b.from_date, to_date: b.to_date, reason: b.reason, granted_by: ctx.principal!.userId })
        .returning('id')
        .executeTakeFirstOrThrow();
      await this.audit.write(ctx, { action: 'user.cover_start', entityType: 'user', entityId: id, before: { role: current.code, branch_id: user.branch_id }, after: { cover_id: row.id, role: next.code, branch_id: branchId, from_date: b.from_date, to_date: b.to_date }, reason: b.reason }, trx);
      return { id: row.id };
    });
  }

  /** Ends a temporary role before its last day; the row stays as the record of what was given. */
  async endCover(ctx: RequestContext, id: string, coverId: string, reason: string) {
    return this.db.transaction().execute(async (trx) => {
      const c = await trx.selectFrom('role_covers').select(['id', 'ended_at', 'from_date', 'to_date']).where('id', '=', coverId).where('user_id', '=', id).forUpdate().executeTakeFirst();
      if (!c) throw notFound();
      if (!c.ended_at) {
        await trx.updateTable('role_covers').set({ ended_at: new Date(), ended_by: ctx.principal!.userId }).where('id', '=', coverId).execute();
        await this.audit.write(ctx, { action: 'user.cover_end', entityType: 'user', entityId: id, before: { from_date: c.from_date, to_date: c.to_date }, after: { cover_id: coverId, ended: true }, reason }, trx);
      }
      return { id: coverId, ended: true };
    });
  }

  async roles() {
    return this.db.selectFrom('roles').select(['id', 'code', 'name', 'base_role', 'is_system']).orderBy('code').execute();
  }
}
