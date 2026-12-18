import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { DATABASE, type Database, type Tx } from '../../db/database';
import type { Principal, RequestContext } from '../../common/access';
import { AuditService } from '../../common/audit.service';
import { AppError, conflict, isUniqueViolation, notFound } from '../../common/errors';
import { decodeOffsetCursor, pageResult } from '../../common/pagination';
import { ScopeService } from '../../common/scope.service';
import { SessionService } from '../auth/session.service';
import { SettingsService } from '../settings/settings.service';
import { UsersService } from '../users/users.service';

type Target = { type: 'center' | 'group' | 'customer'; id: string };

/** Today's business date in India; assignment and collection dates are IST dates (§26.5). */
const istToday = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);

/** Field agents and their assignments (§21, §27.8). */
@Injectable()
export class AgentsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly scope: ScopeService,
    private readonly users: UsersService,
    private readonly sessions: SessionService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
  ) {}

  private agentQuery() {
    return this.db
      .selectFrom('agent_profiles as ap')
      .innerJoin('users as u', 'u.id', 'ap.user_id')
      .select((eb) => [
        'ap.user_id as id',
        'ap.agent_code',
        'u.full_name',
        'u.phone',
        'u.email',
        'ap.branch_id',
        'ap.joined_on',
        'u.status',
        'ap.deactivated_at',
        eb.selectFrom('agent_assignments as a').select(eb.fn.countAll<string>().as('n')).whereRef('a.agent_id', '=', 'ap.user_id').where('a.effective_to', 'is', null).as('open_assignments'),
      ]);
  }

  private async activeCustomers(agentId: string): Promise<number> {
    const r = await sql<{ n: string }>`SELECT count(*) AS n FROM (${this.scope.customersFull(agentId)}) s`.execute(this.db);
    return Number(r.rows[0]?.n ?? 0);
  }

  private async shape(row: Awaited<ReturnType<ReturnType<AgentsService['agentQuery']>['executeTakeFirstOrThrow']>>) {
    return {
      ...row,
      status: row.deactivated_at ? 'deactivated' : row.status,
      open_assignments: Number(row.open_assignments ?? 0),
      active_customers: await this.activeCustomers(row.id),
    };
  }

  async list(p: Principal, q: { limit: number; cursor?: string; branch_id?: string; status?: string }) {
    const page = decodeOffsetCursor(q.cursor, q.limit);
    const ids = this.scope.agentIds(p);
    let base = this.agentQuery();
    if (ids !== 'all') base = base.where('ap.user_id', 'in', ids);
    if (q.branch_id) base = base.where('ap.branch_id', '=', q.branch_id);
    if (q.status === 'deactivated') base = base.where('ap.deactivated_at', 'is not', null);
    else if (q.status) base = base.where('u.status', '=', q.status).where('ap.deactivated_at', 'is', null);
    const all = await base.orderBy('ap.agent_code').execute();
    const rows = await Promise.all(all.slice(page.offset, page.offset + page.limit).map((r) => this.shape(r)));
    return pageResult(rows, page, all.length);
  }

  async get(p: Principal, id: string) {
    ScopeService.require(this.scope.agentIds(p), id);
    const row = await this.agentQuery().where('ap.user_id', '=', id).executeTakeFirst();
    if (!row) throw notFound();
    return this.shape(row);
  }

  async create(ctx: RequestContext, input: { full_name: string; phone: string; email?: string; agent_code: string; branch_id: string; joined_on?: string }) {
    const branch = await this.db.selectFrom('branches').select(['id', 'status']).where('id', '=', input.branch_id).executeTakeFirst();
    if (!branch || branch.status !== 'active') throw new AppError(422, 'validation_failed', { errors: [{ field: 'branch_id', message: 'Choose an active branch' }] });
    const role = await this.db.selectFrom('roles').select('id').where('code', '=', 'FIELD_AGENT').executeTakeFirstOrThrow();
    const { userId, inviteToken } = await this.db.transaction().execute(async (trx) => {
      const r = await this.users.createLogin(ctx, trx, { fullName: input.full_name, phone: input.phone, email: input.email, roleIds: [role.id] }, 'FIELD_AGENT');
      try {
        await trx.insertInto('agent_profiles').values({ user_id: r.userId, agent_code: input.agent_code, branch_id: input.branch_id, joined_on: input.joined_on ?? null }).execute();
      } catch (err) {
        if (isUniqueViolation(err, 'agent_profiles_agent_code_key')) throw conflict('code_in_use');
        throw err;
      }
      await this.audit.write(ctx, { action: 'agent.create', entityType: 'agent', entityId: r.userId, after: input }, trx);
      return r;
    });
    const invite = await this.users.deliverInvite(ctx, userId, input.phone, inviteToken);
    return { id: userId, status: 'invited', invite };
  }

  async patch(ctx: RequestContext, id: string, input: { full_name?: string; branch_id?: string; email?: string | null }) {
    return this.db.transaction().execute(async (trx) => {
      const before = await trx.selectFrom('agent_profiles').select(['user_id', 'branch_id', 'deactivated_at']).where('user_id', '=', id).forUpdate().executeTakeFirst();
      if (!before) throw notFound();
      if (input.branch_id && input.branch_id !== before.branch_id) {
        const open = await trx.selectFrom('agent_assignments').select('id').where('agent_id', '=', id).where('effective_to', 'is', null).limit(1).executeTakeFirst();
        if (open) throw conflict('open_assignments');
        const branch = await trx.selectFrom('branches').select('status').where('id', '=', input.branch_id).executeTakeFirst();
        if (!branch || branch.status !== 'active') throw new AppError(422, 'validation_failed', { errors: [{ field: 'branch_id', message: 'Choose an active branch' }] });
        await trx.updateTable('agent_profiles').set({ branch_id: input.branch_id }).where('user_id', '=', id).execute();
      }
      const userSet: { full_name?: string; email?: string | null; updated_at: Date } = { updated_at: new Date() };
      if (input.full_name !== undefined) userSet.full_name = input.full_name;
      if (input.email !== undefined) userSet.email = input.email;
      try {
        await trx.updateTable('users').set(userSet).where('id', '=', id).execute();
      } catch (err) {
        if (isUniqueViolation(err, 'users_email_key')) throw conflict('email_in_use');
        throw err;
      }
      await this.audit.write(ctx, { action: 'agent.update', entityType: 'agent', entityId: id, before, after: input }, trx);
      return { id };
    });
  }

  /** The §21.3 checklist. Each item is true when satisfied. */
  async checklist(trx: Tx, id: string) {
    const count = async (q: Promise<{ n: string | number | bigint }>) => Number((await q).n);
    const assignments = await count(trx.selectFrom('agent_assignments').select((eb) => eb.fn.countAll().as('n')).where('agent_id', '=', id).where('effective_to', 'is', null).executeTakeFirstOrThrow());
    const collections = await count(trx.selectFrom('collection_assignments').select((eb) => eb.fn.countAll().as('n')).where('agent_id', '=', id).where('effective_to', 'is', null).executeTakeFirstOrThrow());
    const handovers = await count(trx.selectFrom('cash_handovers').select((eb) => eb.fn.countAll().as('n')).where('agent_id', '=', id).where('status', '!=', 'accepted').executeTakeFirstOrThrow());
    const drafts = await count(trx.selectFrom('loan_applications').select((eb) => eb.fn.countAll().as('n')).where('agent_id', '=', id).where('status', 'in', ['draft', 'correction_required']).executeTakeFirstOrThrow());
    // Unsynced payments exist only on the phone. With offline collection off (Q-44) there can be none;
    // when it is switched on, the sync queue (Slice 7) must report here before this can pass.
    const offline = await this.settings.get<boolean>('offline_collection_enabled').catch(() => true);
    return [
      { item: 'no_active_assignments', ok: assignments === 0 && collections === 0, detail: `${assignments} assignments, ${collections} collection loans open` },
      { item: 'no_unsynced_payments', ok: !offline, detail: offline ? 'Offline collection is on: confirm the phone has synced' : 'Offline collection is off' },
      { item: 'cash_handover_accepted', ok: handovers === 0, detail: `${handovers} handovers not accepted` },
      { item: 'drafts_transferred', ok: drafts === 0, detail: `${drafts} draft applications` },
    ];
  }

  async deactivate(ctx: RequestContext, id: string, reason: string, forceBlock: boolean) {
    return this.db.transaction().execute(async (trx) => {
      const agent = await trx.selectFrom('agent_profiles').select(['user_id', 'deactivated_at']).where('user_id', '=', id).forUpdate().executeTakeFirst();
      if (!agent) throw notFound();
      if (agent.deactivated_at) return { id, status: 'deactivated' };
      const items = await this.checklist(trx, id);
      const failing = items.filter((i) => !i.ok);
      if (failing.length && !forceBlock) {
        throw new AppError(409, 'checklist_incomplete', { errors: failing.map((f) => ({ field: f.item, message: f.detail })) });
      }
      const now = new Date();
      await trx.updateTable('agent_profiles').set({ deactivated_at: now, deactivation_reason: reason }).where('user_id', '=', id).execute();
      await trx.updateTable('users').set({ status: 'deactivated', updated_at: now }).where('id', '=', id).execute();
      const revoked = await this.sessions.revokeAll(id, trx);
      await this.audit.write(ctx, { action: forceBlock ? 'agent.emergency_block' : 'agent.deactivate', entityType: 'agent', entityId: id, after: { checklist: items, sessions_revoked: revoked }, reason }, trx);
      if (forceBlock) {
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
            .values(admins.map((a) => ({ user_id: a.id, channel: 'in_app', template_code: 'agent_emergency_block', payload: JSON.stringify({ agent_id: id, open_items: failing.map((f) => f.item) }) })))
            .execute();
        }
      }
      return { id, status: 'deactivated' };
    });
  }

  // ---------- Assignments ----------
  async listAssignments(q: { limit: number; cursor?: string; agent_id?: string; group_id?: string; customer_id?: string; center_id?: string; active?: boolean }) {
    const page = decodeOffsetCursor(q.cursor, q.limit);
    let base = this.db.selectFrom('agent_assignments');
    if (q.agent_id) base = base.where('agent_id', '=', q.agent_id);
    if (q.group_id) base = base.where('group_id', '=', q.group_id);
    if (q.customer_id) base = base.where('customer_id', '=', q.customer_id);
    if (q.center_id) base = base.where('center_id', '=', q.center_id);
    if (q.active === true) base = base.where('effective_to', 'is', null);
    if (q.active === false) base = base.where('effective_to', 'is not', null);
    const total = Number((await base.select((eb) => eb.fn.countAll().as('n')).executeTakeFirstOrThrow()).n);
    const rows = await base
      .select(['id', 'agent_id', 'center_id', 'group_id', 'customer_id', 'effective_from', 'effective_to', 'assigned_by', 'reason'])
      .orderBy('effective_from', 'desc')
      .orderBy('id')
      .limit(page.limit)
      .offset(page.offset)
      .execute();
    return pageResult(rows, page, total);
  }

  /** Assign or reassign up to 200 targets, all or nothing (§21.2, §27.8). */
  async assign(ctx: RequestContext, input: { agent_id: string; targets: Target[]; move_collections: boolean; from_agent_id?: string; reason: string }) {
    const keys = input.targets.map((t) => `${t.type}:${t.id}`);
    if (new Set(keys).size !== keys.length) throw new AppError(422, 'validation_failed', { errors: [{ field: 'targets', message: 'A target appears twice' }] });
    return this.db.transaction().execute(async (trx) => {
      const agent = await trx
        .selectFrom('agent_profiles as ap')
        .innerJoin('users as u', 'u.id', 'ap.user_id')
        .select(['ap.user_id', 'ap.deactivated_at', 'u.status'])
        .where('ap.user_id', '=', input.agent_id)
        .forUpdate()
        .executeTakeFirst();
      if (!agent) throw new AppError(422, 'validation_failed', { errors: [{ field: 'agent_id', message: 'Unknown agent' }] });
      if (agent.deactivated_at || !['active', 'invited'].includes(agent.status)) throw conflict('agent_inactive');

      const now = new Date();
      const today = istToday();
      let moved = 0;
      let collectionsMoved = 0;
      for (const [i, t] of input.targets.entries()) {
        const table = t.type === 'center' ? 'centers' : t.type === 'group' ? 'groups' : 'customers';
        const exists = await trx.selectFrom(table).select('id').where('id', '=', t.id).executeTakeFirst();
        if (!exists) throw new AppError(422, 'validation_failed', { errors: [{ field: `targets.${i}.id`, message: `Unknown ${t.type}` }] });
        const col = `${t.type}_id` as 'center_id' | 'group_id' | 'customer_id';
        const current = await trx.selectFrom('agent_assignments').select(['id', 'agent_id']).where(col, '=', t.id).where('effective_to', 'is', null).forUpdate().execute();
        // A move from another agent ends that agent's assignment, centers included (E8).
        const leaving = input.from_agent_id && input.from_agent_id !== input.agent_id ? current.filter((c) => c.agent_id === input.from_agent_id) : [];
        if (t.type === 'center' && leaving.length) await trx.updateTable('agent_assignments').set({ effective_to: now }).where('id', 'in', leaving.map((c) => c.id)).execute();
        if (current.some((c) => c.agent_id === input.agent_id)) continue;
        // Groups and customers have one agent at a time (unique index); centers may be shared, so they are added.
        if (t.type !== 'center' && current.length) {
          await trx.updateTable('agent_assignments').set({ effective_to: now }).where('id', 'in', current.map((c) => c.id)).execute();
        }
        await trx.insertInto('agent_assignments').values({ agent_id: input.agent_id, [col]: t.id, assigned_by: ctx.principal!.userId, reason: input.reason, effective_from: now }).execute();
        moved += 1;

        if (input.move_collections && t.type !== 'center') {
          const loans = await trx
            .selectFrom('loans')
            .select('id')
            .where('status', 'in', ['sanctioned', 'active'])
            .where(t.type === 'group' ? 'group_id' : 'customer_id', '=', t.id)
            .execute();
          for (const loan of loans) {
            const open = await trx.selectFrom('collection_assignments').select(['id', 'agent_id']).where('loan_id', '=', loan.id).where('effective_to', 'is', null).forUpdate().executeTakeFirst();
            if (open?.agent_id === input.agent_id) continue;
            if (open) await trx.updateTable('collection_assignments').set({ effective_to: today }).where('id', '=', open.id).execute();
            await trx.insertInto('collection_assignments').values({ loan_id: loan.id, agent_id: input.agent_id, effective_from: today, assigned_by: ctx.principal!.userId, reason: input.reason }).execute();
            collectionsMoved += 1;
          }
        }
      }
      await this.audit.write(ctx, { action: 'assignment.bulk', entityType: 'agent', entityId: input.agent_id, after: { targets: input.targets, move_collections: input.move_collections, from_agent_id: input.from_agent_id ?? null, moved, collections_moved: collectionsMoved }, reason: input.reason }, trx);
      return { moved, collections_moved: collectionsMoved };
    });
  }
}
