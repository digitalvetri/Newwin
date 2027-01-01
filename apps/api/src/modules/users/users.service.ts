import { likePattern } from '../../common/pagination';
import { Inject, Injectable } from '@nestjs/common';
import { DisabledMessaging, type MessagingProvider } from '@newwin/integrations';
import { randomBytes } from 'node:crypto';
import { sql } from 'kysely';
import { DATABASE, type Database, type Executor } from '../../db/database';
import { codesOfTicks, isBaseRole, ticksOfCodes, withNeeded, type BaseRole } from '@newwin/contracts';
import type { Principal, RequestContext } from '../../common/access';
import { AuditService } from '../../common/audit.service';
import { todayIst } from '../../common/dates';
import { AppError, conflict, invalid, isUniqueViolation, notFound } from '../../common/errors';
import { log } from '../../common/logger';
import { decodeOffsetCursor, pageResult } from '../../common/pagination';
import { FileStorage } from '../files/file-storage';
import { MESSAGING } from '../auth/auth.service';
import { randomToken, sha256Hex } from '../auth/crypto';
import { SessionService } from '../auth/session.service';

const INVITE_HOURS = 72;

export type Cover = { id: string; role: string; from_date: string; to_date: string; reason: string };

export interface NewLogin {
  fullName: string;
  phone: string;
  email?: string | null;
  roleId: string;
}

/** Details of a person that they may change themselves (C-13); the joining date is the Admin's. */
export interface StaffDetails {
  full_name?: string;
  phone?: string;
  email?: string | null;
  address?: string | null;
  date_of_birth?: string | null;
  joining_date?: string | null;
  emergency_contact_name?: string | null;
  emergency_contact_phone?: string | null;
  photo_file_id?: string | null;
}

/** Temporary roles that are running or still to come. */
const coversOf = (user: string) => sql<Cover[]>`(SELECT coalesce(json_agg(json_build_object('id', c.id, 'role', cr.name, 'from_date', c.from_date, 'to_date', c.to_date, 'reason', c.reason) ORDER BY c.from_date), '[]')
    FROM role_covers c JOIN roles cr ON cr.id = c.role_id WHERE c.user_id = ${sql.ref(user)} AND c.ended_at IS NULL AND c.to_date >= business_today())`.as('covers');

const DETAILS = ['full_name', 'phone', 'email', 'address', 'date_of_birth', 'joining_date', 'emergency_contact_name', 'emergency_contact_phone', 'photo_file_id'] as const;

/** Work that is given to one person and must go to another when their login stops. */
export interface GivenWork { assignments: number; collections: number; drafts: number }

/**
 * One list of users, and the roles the Admin makes (C-12, C-13). Nobody is tied to a branch. Every
 * change is audited, because user.manage is sensitive.
 */
@Injectable()
export class UsersService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(MESSAGING) private readonly messaging: MessagingProvider,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
    private readonly storage: FileStorage,
  ) {}

  async photo(id: string) {
    const f = await this.db.selectFrom('users as u').innerJoin('files as f', 'f.id', 'u.photo_file_id').select(['f.storage_key', 'f.mime_type', 'f.scan_status']).where('u.id', '=', id).executeTakeFirst();
    if (!f || f.scan_status === 'infected') throw notFound();
    return { bytes: await this.storage.read(f.storage_key), mime: f.mime_type };
  }

  private people() {
    return this.db
      .selectFrom('users as u')
      .leftJoin('user_roles as ur', 'ur.user_id', 'u.id')
      .leftJoin('roles as r', 'r.id', 'ur.role_id');
  }

  async list(q: { role_id?: string; status?: string; q?: string; limit: number; cursor?: string }) {
    const page = decodeOffsetCursor(q.cursor, q.limit);
    let base = this.people();
    if (q.status) base = base.where('u.status', '=', q.status);
    if (q.role_id) base = base.where('r.id', '=', q.role_id);
    if (q.q) {
      const pattern = likePattern(q.q);
      base = base.where((eb) => eb.or([eb('u.full_name', 'ilike', pattern), eb('u.phone', 'like', pattern), eb('u.staff_code', 'ilike', pattern)]));
    }
    const total = Number((await base.select((eb) => eb.fn.countAll().as('n')).executeTakeFirstOrThrow()).n);
    const rows = await base
      .select(['u.id', 'u.staff_code', 'u.full_name', 'u.phone', 'u.email', 'u.status', 'u.photo_file_id', 'u.last_login_at', 'r.id as role_id', 'r.code as role', 'r.name as role_name', coversOf('u.id')])
      .orderBy('u.full_name')
      .orderBy('u.id')
      .limit(page.limit)
      .offset(page.offset)
      .execute();
    return pageResult(rows, page, total);
  }

  async get(id: string) {
    const row = await this.people()
      .select([
        'u.id', 'u.staff_code', 'u.full_name', 'u.phone', 'u.email', 'u.status', 'u.last_login_at', 'u.created_at', 'r.id as role_id', 'r.code as role', 'r.name as role_name', coversOf('u.id'),
        'u.address', 'u.date_of_birth', 'u.joining_date', 'u.emergency_contact_name', 'u.emergency_contact_phone', 'u.photo_file_id',
      ])
      .where('u.id', '=', id)
      .executeTakeFirst();
    if (!row) throw notFound();
    return { ...row, given: await this.givenWork(this.db, id) };
  }

  /** One role per person (A7 rule 1). Unknown and removed roles are refused. */
  private async role(db: Executor, id: string): Promise<{ id: string; code: string; name: string; base_role: BaseRole; sees_all: boolean }> {
    const r = await db.selectFrom('roles').select(['id', 'code', 'name', 'base_role', 'sees_all', 'removed_at']).where('id', '=', id).executeTakeFirst();
    if (!r || !isBaseRole(r.base_role)) throw invalid('role_ids', 'Unknown role');
    if (r.removed_at) throw invalid('role_ids', 'This role was removed. Choose another');
    return { id: r.id, code: r.code, name: r.name, base_role: r.base_role, sees_all: r.sees_all };
  }

  /** Runs a write of a person's own fields, naming the field that another person already uses. */
  private async unique<T>(write: () => Promise<T>): Promise<T> {
    try {
      return await write();
    } catch (err) {
      if (isUniqueViolation(err, 'users_phone_key')) throw conflict('phone_in_use');
      if (isUniqueViolation(err, 'users_email_key')) throw conflict('email_in_use');
      throw err;
    }
  }

  private async newCode(db: Executor, userId: string): Promise<string> {
    const token = randomToken(32);
    await db.updateTable('auth_tokens').set({ used_at: new Date() }).where('user_id', '=', userId).where('purpose', '=', 'invite').where('used_at', 'is', null).execute();
    await db
      .insertInto('auth_tokens')
      .values({ user_id: userId, purpose: 'invite', token_hash: sha256Hex(token), expires_at: new Date(Date.now() + INVITE_HOURS * 3_600_000) })
      .execute();
    return token;
  }

  /** Sends the invite after commit (nothing slow inside a transaction, §24.9). */
  async deliverInvite(ctx: RequestContext, userId: string, phone: string, token: string): Promise<{ delivered: boolean; token?: string }> {
    if (this.messaging instanceof DisabledMessaging) {
      await this.audit.write(ctx, { action: 'user.invite_handed_over', entityType: 'user', entityId: userId, reason: 'Messaging is off: invite code shown once to the admin' });
      return { delivered: false, token };
    }
    try {
      await this.messaging.send({ to: phone, channel: 'sms', templateCode: 'user_invite', body: `You are invited to NEWWIN Microfinance. Your one-time code: ${token}. It expires in ${INVITE_HOURS} hours.` });
      // MOCK messages reach nobody, so the Admin hands the code over. Production refuses MOCK.
      return this.messaging.isMock ? { delivered: false, token } : { delivered: true };
    } catch (err) {
      log.error('invite delivery failed', { user_id: userId, error: (err as Error).message, request_id: ctx.requestId });
      await this.audit.write(ctx, { action: 'user.invite_undeliverable', entityType: 'user', entityId: userId, reason: (err as Error).message });
      return { delivered: false, token };
    }
  }

  /**
   * Name, mobile and role are all it takes. The app gives the staff code. The person sets their own
   * password with a one-time code: sent by the messaging provider, or shown once to the Admin to
   * hand over when messaging is off, and that is audited.
   */
  async create(ctx: RequestContext, input: NewLogin) {
    const made = await this.db.transaction().execute(async (trx) => {
      const role = await this.role(trx, input.roleId);
      const org = await trx.selectFrom('organizations').select('id').orderBy('created_at').executeTakeFirstOrThrow();
      const user = await this.unique(() =>
        trx
          .insertInto('users')
          .values({ organization_id: org.id, full_name: input.fullName, phone: input.phone, email: input.email ?? null, password_hash: `!invited:${randomBytes(16).toString('hex')}`, status: 'invited' })
          .returning(['id', 'staff_code'])
          .executeTakeFirstOrThrow(),
      );
      await trx.insertInto('user_roles').values({ user_id: user.id, role_id: role.id, granted_by: ctx.principal!.userId }).execute();
      await this.audit.write(ctx, { action: 'user.create', entityType: 'user', entityId: user.id, after: { staff_code: user.staff_code, full_name: input.fullName, phone: input.phone, email: input.email ?? null, role: role.name } }, trx);
      return { ...user, token: await this.newCode(trx, user.id) };
    });
    const invite = await this.deliverInvite(ctx, made.id, input.phone, made.token);
    return { id: made.id, staff_code: made.staff_code, status: 'invited', invite };
  }

  /**
   * A new one-time code for someone who forgot their password or whose code ran out. For a person
   * whose login was stopped it opens the login again. Their old password stops working.
   */
  async loginCode(ctx: RequestContext, id: string) {
    if (id === ctx.principal!.userId) throw new AppError(403, 'forbidden', { detail: 'Change your own password under Profile' });
    const made = await this.db.transaction().execute(async (trx) => {
      const u = await trx.selectFrom('users').select(['id', 'phone', 'status']).where('id', '=', id).forUpdate().executeTakeFirst();
      if (!u) throw notFound();
      const own = await trx.selectFrom('user_roles').select('role_id').where('user_id', '=', id).executeTakeFirstOrThrow();
      await this.role(trx, own.role_id);
      await trx.updateTable('users').set({ status: 'invited', password_hash: `!invited:${randomBytes(16).toString('hex')}`, failed_login_count: 0, locked_until: null, updated_at: new Date() }).where('id', '=', id).execute();
      await this.sessions.revokeAll(id, trx);
      await this.audit.write(ctx, { action: 'user.login_code', entityType: 'user', entityId: id, before: { status: u.status }, after: { status: 'invited' } }, trx);
      return { phone: u.phone, token: await this.newCode(trx, id) };
    });
    return { id, status: 'invited', invite: await this.deliverInvite(ctx, id, made.phone, made.token) };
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
      .where(sql<boolean>`NOT EXISTS (SELECT 1 FROM role_covers c JOIN roles cr ON cr.id = c.role_id WHERE c.user_id = u.id AND cr.base_role <> 'ADMIN' AND c.ended_at IS NULL AND c.to_date >= business_today())`);
    if (excludeUserId) q = q.where('u.id', '!=', excludeUserId);
    return Number((await q.select((eb) => eb.fn.countAll().as('n')).executeTakeFirstOrThrow()).n);
  }

  /** Changes to details and role by the Admin. The person's own changes go through `ownDetails`. */
  async patch(ctx: RequestContext, id: string, input: StaffDetails & { role_ids?: string[] }) {
    return this.db.transaction().execute(async (trx) => {
      const status = await this.saveDetails(ctx, trx, id, input);
      const nextId = input.role_ids?.[0];
      if (nextId) {
        if (id === ctx.principal!.userId) throw new AppError(403, 'self_role_change');
        const has = await trx.selectFrom('user_roles').select('role_id').where('user_id', '=', id).executeTakeFirst();
        const current = has ? await trx.selectFrom('roles').select(['id', 'name', 'base_role']).where('id', '=', has.role_id).executeTakeFirst() : undefined;
        const next = await this.role(trx, nextId);
        if (current?.id !== next.id) {
          if (current?.base_role === 'ADMIN' && (await this.activeAdminCount(trx, id)) === 0) throw conflict('last_admin');
          if (next.base_role === 'ADMIN') await this.refuseGivenWork(trx, id);
          await trx.deleteFrom('user_roles').where('user_id', '=', id).execute();
          await trx.insertInto('user_roles').values({ user_id: id, role_id: next.id, granted_by: ctx.principal!.userId }).execute();
          await this.audit.write(ctx, { action: 'user.roles_change', entityType: 'user', entityId: id, before: { role: current?.name ?? null }, after: { role: next.name } }, trx);
        }
      }
      return { id, status };
    });
  }

  /** C-16: a person's own details. Mobile, role, staff code and joining date are the Admin's. */
  async ownDetails(ctx: RequestContext, p: Principal, input: Omit<StaffDetails, 'phone' | 'joining_date'>) {
    await this.db.transaction().execute((trx) => this.saveDetails(ctx, trx, p.userId, input));
    return this.get(p.userId);
  }

  private async saveDetails(ctx: RequestContext, trx: Executor, id: string, input: StaffDetails): Promise<string> {
    const before = await trx.selectFrom('users').select(['id', 'status', ...DETAILS]).where('id', '=', id).forUpdate().executeTakeFirst();
    if (!before) throw notFound();
    const today = todayIst();
    if (input.date_of_birth && input.date_of_birth >= today) throw invalid('date_of_birth', 'Must be a past date');
    const set: Partial<Record<(typeof DETAILS)[number], string | null>> = {};
    for (const k of DETAILS) if (input[k] !== undefined && input[k] !== before[k]) set[k] = input[k];
    if (!Object.keys(set).length) return before.status;
    if (set.photo_file_id) {
      const f = await trx.selectFrom('files').select(['uploaded_by', 'mime_type', 'classification']).where('id', '=', set.photo_file_id).executeTakeFirst();
      if (!f || f.uploaded_by !== ctx.principal!.userId || f.classification !== 'photo' || !f.mime_type.startsWith('image/')) throw invalid('photo_file_id', 'Choose a photo');
    }
    await this.unique(() => trx.updateTable('users').set({ ...(set as object), updated_at: new Date() }).where('id', '=', id).execute());
    const old = Object.fromEntries(Object.keys(set).map((k) => [k, before[k as (typeof DETAILS)[number]]]));
    await this.audit.write(ctx, { action: 'user.update', entityType: 'user', entityId: id, before: old, after: set }, trx);
    return before.status;
  }

  // ---------- Stop login ----------

  private async givenWork(db: Executor, id: string): Promise<GivenWork> {
    const r = await sql<GivenWork>`SELECT
      (SELECT count(*)::int FROM agent_assignments WHERE agent_id = ${id} AND effective_to IS NULL) AS assignments,
      (SELECT count(*)::int FROM collection_assignments WHERE agent_id = ${id} AND effective_to IS NULL) AS collections,
      (SELECT count(*)::int FROM sales_drafts d LEFT JOIN loan_applications a ON a.id = d.application_id WHERE d.status = 'open' AND (d.version > 1 OR d.application_id IS NOT NULL) AND (d.created_by = ${id} OR a.agent_id = ${id}))
        + (SELECT count(*)::int FROM groups g JOIN v_group_stage s ON s.group_id = g.id WHERE s.stage = 'grt' AND g.grt_by = ${id}) AS drafts`.execute(db);
    return r.rows[0]!;
  }

  private async refuseGivenWork(db: Executor, id: string) {
    const g = await this.givenWork(db, id);
    if (g.assignments + g.collections + g.drafts > 0) {
      throw new AppError(409, 'work_to_hand_over', { detail: `Choose who takes over: centers, groups and customers ${g.assignments}, loans to collect ${g.collections}, unfinished applications and GRT visits ${g.drafts}` });
    }
  }

  /** Gives everything that is open with one person to another. Past work keeps the first person's name. */
  private async handOver(ctx: RequestContext, trx: Executor, from: string, to: string, reason: string) {
    if (to === from) throw invalid('take_over_id', 'Choose another person');
    const taker = await trx.selectFrom('users as u').innerJoin('v_user_access as r', 'r.user_id', 'u.id').select('u.id').where('u.id', '=', to).where('u.status', '=', 'active').where('r.base_role', '!=', 'ADMIN').executeTakeFirst();
    if (!taker) throw invalid('take_over_id', 'Choose an active user who is not an Admin');
    const by = ctx.principal!.userId;
    const now = new Date();
    const today = todayIst();
    const open = await trx.selectFrom('agent_assignments').select(['id', 'center_id', 'group_id', 'customer_id']).where('agent_id', '=', from).where('effective_to', 'is', null).forUpdate().execute();
    for (const a of open) {
      await trx.updateTable('agent_assignments').set({ effective_to: now }).where('id', '=', a.id).execute();
      const there = a.center_id && (await trx.selectFrom('agent_assignments').select('id').where('agent_id', '=', to).where('center_id', '=', a.center_id).where('effective_to', 'is', null).executeTakeFirst());
      if (!there) await trx.insertInto('agent_assignments').values({ agent_id: to, center_id: a.center_id, group_id: a.group_id, customer_id: a.customer_id, assigned_by: by, reason, effective_from: now }).execute();
    }
    const loans = await trx.selectFrom('collection_assignments').select(['id', 'loan_id']).where('agent_id', '=', from).where('effective_to', 'is', null).forUpdate().execute();
    for (const c of loans) {
      await trx.updateTable('collection_assignments').set({ effective_to: today }).where('id', '=', c.id).execute();
      await trx.insertInto('collection_assignments').values({ loan_id: c.loan_id, agent_id: to, effective_from: today, assigned_by: by, reason }).execute();
    }
    await trx.updateTable('loan_applications').set({ agent_id: to }).where('agent_id', '=', from).where('status', 'in', ['draft', 'correction_required']).execute();
    // Unfinished loan forms, with the name in them, and the GRT visits still to come.
    await trx.updateTable('sales_drafts').set({ created_by: to }).where('created_by', '=', from).where('status', '=', 'open').execute();
    await sql`UPDATE sales_drafts SET data = jsonb_set(data, '{agent_id}', to_jsonb(${to}::text)) WHERE status = 'open' AND data ->> 'agent_id' = ${from}`.execute(trx);
    await sql`UPDATE groups g SET grt_by = ${to} FROM v_group_stage s WHERE s.group_id = g.id AND s.stage IN ('cgt_planned','grt') AND g.grt_by = ${from}`.execute(trx);
    return { assignments: open.length, collections: loans.length };
  }

  /**
   * "Stop login": signs the person out everywhere at once. Nobody is deleted. Work that is given to
   * them goes to the person named, and cash they still hold must be handed over first.
   */
  async deactivate(ctx: RequestContext, id: string, b: { reason: string; take_over_id?: string }) {
    if (id === ctx.principal!.userId) throw new AppError(403, 'forbidden', { detail: 'You cannot stop your own login' });
    return this.db.transaction().execute(async (trx) => {
      const user = await trx.selectFrom('users').select(['id', 'status']).where('id', '=', id).forUpdate().executeTakeFirst();
      if (!user) throw notFound();
      if (user.status === 'deactivated') return { id, status: 'deactivated' };
      if ((await this.activeAdminCount(trx, id)) === 0) throw conflict('last_admin');
      const cash = await trx.selectFrom('cash_handovers').select('id').where('agent_id', '=', id).where('status', '!=', 'accepted').limit(1).executeTakeFirst();
      if (cash) throw conflict('cash_not_handed_over');
      const moved = b.take_over_id ? await this.handOver(ctx, trx, id, b.take_over_id, b.reason) : null;
      if (!moved) await this.refuseGivenWork(trx, id);
      await trx.updateTable('users').set({ status: 'deactivated', updated_at: new Date() }).where('id', '=', id).execute();
      const revoked = await this.sessions.revokeAll(id, trx);
      await this.audit.write(ctx, { action: 'user.deactivate', entityType: 'user', entityId: id, before: { status: user.status }, after: { status: 'deactivated', sessions_revoked: revoked, take_over_id: b.take_over_id ?? null, moved }, reason: b.reason }, trx);
      return { id, status: 'deactivated' };
    });
  }

  /**
   * A7 rule 5: someone is on leave, and an Admin gives another office user their role from one day
   * to another. While it runs it replaces that person's own role; nobody gives one to themselves,
   * and someone who sees only their own customers neither gives nor gets one (rule 4: they never approve or pay).
   */
  async startCover(ctx: RequestContext, id: string, b: { role_id: string; from_date: string; to_date: string; reason: string }) {
    if (id === ctx.principal!.userId) throw new AppError(403, 'self_role_change');
    if (b.from_date < todayIst()) throw invalid('from_date', 'Choose today or a later day');
    return this.db.transaction().execute(async (trx) => {
      const user = await trx.selectFrom('users').select(['id', 'status']).where('id', '=', id).forUpdate().executeTakeFirst();
      if (!user) throw notFound();
      if (user.status !== 'active') throw invalid('role_id', 'Choose an active user');
      const own = await trx.selectFrom('user_roles').select('role_id').where('user_id', '=', id).executeTakeFirstOrThrow();
      const current = await this.role(trx, own.role_id);
      const next = await this.role(trx, b.role_id);
      if (!current.sees_all || !next.sees_all) throw invalid('role_id', 'Temporary roles are for people who see all customers');
      if (current.id === next.id) throw invalid('role_id', 'This is already their role');
      const clash = await trx.selectFrom('role_covers').select('id').where('user_id', '=', id).where('ended_at', 'is', null).where('from_date', '<=', b.to_date).where('to_date', '>=', b.from_date).executeTakeFirst();
      if (clash) throw conflict('cover_overlap');
      if (current.base_role === 'ADMIN' && next.base_role !== 'ADMIN' && (await this.activeAdminCount(trx, id)) === 0) throw conflict('last_admin');
      const row = await trx
        .insertInto('role_covers')
        .values({ user_id: id, role_id: next.id, from_date: b.from_date, to_date: b.to_date, reason: b.reason, granted_by: ctx.principal!.userId })
        .returning('id')
        .executeTakeFirstOrThrow();
      await this.audit.write(ctx, { action: 'user.cover_start', entityType: 'user', entityId: id, before: { role: current.code }, after: { cover_id: row.id, role: next.code, from_date: b.from_date, to_date: b.to_date }, reason: b.reason }, trx);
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

  // ---------- Roles ----------

  /** What the Admin ticked for a role, and how many people have it. */
  async roles() {
    const rows = await this.db
      .selectFrom('roles as r')
      .select([
        'r.id', 'r.code', 'r.name', 'r.base_role', 'r.sees_all', 'r.is_system',
        sql<string[]>`ARRAY(SELECT p.permission_code FROM role_permissions p WHERE p.role_id = r.id)`.as('codes'),
        sql<number>`(SELECT count(*)::int FROM user_roles ur JOIN users u ON u.id = ur.user_id WHERE ur.role_id = r.id AND u.status <> 'deactivated')`.as('people'),
      ])
      .where('r.removed_at', 'is', null)
      .orderBy(sql`array_position(ARRAY['ADMIN','BRANCH_MANAGER','CREDIT_MANAGER','FIELD_AGENT'], r.base_role::text)`)
      .orderBy('r.name')
      .execute();
    return rows.map(({ codes, base_role, ...r }) => ({ ...r, fixed: base_role === 'ADMIN', ticks: base_role === 'ADMIN' ? [] : ticksOfCodes(new Set(codes)) }));
  }

  private async setTicks(trx: Executor, roleId: string, ticks: string[], seesAll: boolean) {
    await trx.deleteFrom('role_permissions').where('role_id', '=', roleId).execute();
    await trx.insertInto('role_permissions').values(codesOfTicks(ticks, seesAll).map((permission_code) => ({ role_id: roleId, permission_code }))).execute();
  }

  private async named<T>(write: () => Promise<T>): Promise<T> {
    try {
      return await write();
    } catch (err) {
      if (isUniqueViolation(err, 'ux_roles_name')) throw new AppError(409, 'role_name_in_use', { errors: [{ field: 'name', message: 'Another role has this name' }] });
      throw err;
    }
  }

  /** The Expenses page shows the income and profit of the whole company. */
  private companyTicks(ticks: string[], seesAll: boolean) {
    if (!seesAll && ticks.includes('expenses.see')) throw new AppError(422, 'validation_failed', { errors: [{ field: 'sees_all', message: 'Expenses shows the whole company. Choose "Sees all customers", or take Expenses away' }] });
  }

  async createRole(ctx: RequestContext, b: { name: string; ticks: string[]; sees_all: boolean }) {
    const ticks = withNeeded(b.ticks);
    this.companyTicks(ticks, b.sees_all);
    return this.db.transaction().execute(async (trx) => {
      const row = await this.named(() =>
        trx.insertInto('roles').values({ code: `ROLE_${randomBytes(6).toString('hex').toUpperCase()}`, name: b.name, base_role: 'CUSTOM', sees_all: b.sees_all, is_system: false, edited_at: new Date() }).returning('id').executeTakeFirstOrThrow(),
      );
      await this.setTicks(trx, row.id, ticks, b.sees_all);
      await this.audit.write(ctx, { action: 'role.create', entityType: 'role', entityId: row.id, after: { name: b.name, ticks, sees_all: b.sees_all } }, trx);
      return { id: row.id };
    });
  }

  /** Works from the next request of everyone who has the role: nothing about rights is kept in a session. */
  async patchRole(ctx: RequestContext, id: string, b: { name: string; ticks: string[]; sees_all: boolean }) {
    const ticks = withNeeded(b.ticks);
    this.companyTicks(ticks, b.sees_all);
    return this.db.transaction().execute(async (trx) => {
      const r = await trx.selectFrom('roles').select(['id', 'name', 'base_role', 'sees_all', 'removed_at']).where('id', '=', id).forUpdate().executeTakeFirst();
      if (!r || r.removed_at) throw notFound();
      if (r.base_role === 'ADMIN') throw conflict('role_fixed');
      const codes = (await trx.selectFrom('role_permissions').select('permission_code').where('role_id', '=', id).execute()).map((x) => x.permission_code);
      await this.named(() => trx.updateTable('roles').set({ name: b.name, sees_all: b.sees_all, edited_at: new Date() }).where('id', '=', id).execute());
      await this.setTicks(trx, id, ticks, b.sees_all);
      await this.audit.write(ctx, { action: 'role.update', entityType: 'role', entityId: id, before: { name: r.name, ticks: ticksOfCodes(new Set(codes)), sees_all: r.sees_all }, after: { name: b.name, ticks, sees_all: b.sees_all } }, trx);
      return { id };
    });
  }

  /** The row stays, because past logins and temporary roles point at it; nobody can be given it again. */
  async removeRole(ctx: RequestContext, id: string) {
    return this.db.transaction().execute(async (trx) => {
      const r = await trx.selectFrom('roles').select(['id', 'name', 'base_role', 'removed_at']).where('id', '=', id).forUpdate().executeTakeFirst();
      if (!r || r.removed_at) throw notFound();
      if (r.base_role === 'ADMIN') throw conflict('role_fixed');
      const used = await sql`SELECT 1 FROM user_roles ur JOIN users u ON u.id = ur.user_id WHERE ur.role_id = ${id} AND u.status <> 'deactivated'
        UNION ALL SELECT 1 FROM role_covers c WHERE c.role_id = ${id} AND c.ended_at IS NULL AND c.to_date >= business_today() LIMIT 1`.execute(trx);
      if (used.rows.length) throw conflict('role_in_use');
      await trx.updateTable('roles').set({ removed_at: new Date(), edited_at: new Date() }).where('id', '=', id).execute();
      await this.audit.write(ctx, { action: 'role.remove', entityType: 'role', entityId: id, before: { name: r.name }, after: { removed: true } }, trx);
      return { id, removed: true };
    });
  }
}
