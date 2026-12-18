import { Inject, Injectable } from '@nestjs/common';
import type { groupCreateRequest, groupListQuery, groupMemberAddRequest, groupMemberLeaveRequest, groupPatchRequest } from '@newwin/contracts';
import { sql } from 'kysely';
import type { z } from 'zod';
import type { Principal, RequestContext } from '../../common/access';
import { AuditService } from '../../common/audit.service';
import { todayIst } from '../../common/dates';
import { AppError, conflict, invalid, isUniqueViolation, notFound } from '../../common/errors';
import { decodeOffsetCursor, likePattern, pageResult } from '../../common/pagination';
import { ScopeService } from '../../common/scope.service';
import { DATABASE, type Database, type Executor } from '../../db/database';
import { FilesService } from '../files/files.service';

type Warning = { code: string; message: string };

/**
 * Groups, members and leader (§10.1, §10.3, §10.6, §27.12, §27.13). Every method checks the
 * caller's scope first and answers 404 outside it (§4.3). Memberships and leaders are periods:
 * leaving closes a row, it is never deleted.
 */
@Injectable()
export class GroupsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly scope: ScopeService,
    private readonly audit: AuditService,
    private readonly files: FilesService,
  ) {}

  private async visibleOr404(principal: Principal, id: string, db: Executor) {
    if (!(await this.scope.groupVisible(principal, id, db))) throw notFound();
  }

  async list(principal: Principal, q: z.infer<typeof groupListQuery>) {
    const page = decodeOffsetCursor(q.cursor, q.limit);
    const scope = this.scope.of(principal);
    let base = this.db.selectFrom('groups as g').innerJoin('centers as ct', 'ct.id', 'g.center_id');
    if (scope.kind === 'agent') base = base.where('g.id', 'in', sql<string>`(SELECT id FROM (${this.scope.groupsOf(scope.agentId)}) s)`);
    if (q.agent_id) base = base.where('g.id', 'in', sql<string>`(SELECT id FROM (${this.scope.groupsOf(q.agent_id)}) s)`);
    if (q.branch_id) base = base.where('g.branch_id', '=', q.branch_id);
    if (q.center_id) base = base.where('g.center_id', '=', q.center_id);
    if (q.status) base = base.where('g.status', '=', q.status);
    if (q.q) base = base.where((eb) => eb.or([eb('g.name', 'ilike', likePattern(q.q!)), eb('g.group_code', 'ilike', likePattern(q.q!))]));
    const total = Number((await base.select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirst())?.n ?? 0);
    const rows = await base
      .select([
        'g.id',
        'g.group_code',
        'g.name',
        'g.status',
        'g.center_id',
        'ct.name as center_name',
        'g.photo_file_id',
        sql<number>`(SELECT count(*)::int FROM group_members m WHERE m.group_id = g.id AND m.left_on IS NULL)`.as('members'),
      ])
      .orderBy('g.created_at', 'desc')
      .orderBy('g.id')
      .limit(page.limit)
      .offset(page.offset)
      .execute();
    return pageResult(rows, page, total);
  }

  async create(ctx: RequestContext, b: z.infer<typeof groupCreateRequest>) {
    const principal = ctx.principal!;
    const scope = this.scope.of(principal);
    return this.db.transaction().execute(async (trx) => {
      const center = await trx.selectFrom('centers').select(['id', 'branch_id', 'status']).where('id', '=', b.center_id).forUpdate().executeTakeFirst();
      if (!center || center.branch_id !== b.branch_id) throw invalid('center_id', 'Choose a center of this branch');
      if (center.status !== 'active') throw invalid('center_id', 'This center is closed');
      let agentId: string | null;
      if (scope.kind === 'agent') {
        if (b.agent_id && b.agent_id !== scope.agentId) throw invalid('agent_id', 'Only an admin can assign another agent');
        const centers = await this.scope.centerIds(principal, trx);
        const branches = await this.scope.branchIds(principal, trx);
        if (centers !== 'all' && !centers.includes(b.center_id) && branches !== 'all' && !branches.includes(b.branch_id)) throw notFound();
        agentId = scope.agentId;
      } else {
        agentId = b.agent_id ?? null;
        if (agentId) {
          const a = await trx.selectFrom('agent_profiles as ap').innerJoin('users as u', 'u.id', 'ap.user_id').select(['ap.branch_id', 'u.status']).where('ap.user_id', '=', agentId).executeTakeFirst();
          if (!a || a.status !== 'active') throw invalid('agent_id', 'Choose an active field agent');
        }
      }
      const clash = await trx.selectFrom('groups').select('id').where('center_id', '=', b.center_id).where(sql<boolean>`lower(name) = lower(${b.name})`).where('status', '!=', 'dissolved').executeTakeFirst();
      if (clash) throw conflict('name_in_use');

      const seq = await trx
        .updateTable('number_sequences')
        .set({ last_value: sql<string>`last_value + 1` })
        .where('scope', '=', 'group')
        .returning(['prefix', 'last_value', 'pad_length'])
        .executeTakeFirst();
      if (!seq) throw new Error('number_sequences has no group row; run the migrations');
      const code = `${seq.prefix}${String(seq.last_value).padStart(seq.pad_length, '0')}`;
      const row = await trx
        .insertInto('groups')
        .values({
          group_code: code,
          name: b.name,
          branch_id: b.branch_id,
          center_id: b.center_id,
          main_location: b.main_location,
          formed_on: b.formed_on,
          rc_no: b.rc_no ?? null,
          vc_no: b.vc_no ?? null,
          created_by: principal.userId,
        })
        .returning(['id', 'group_code'])
        .executeTakeFirstOrThrow();
      if (agentId) {
        await trx.insertInto('agent_assignments').values({ agent_id: agentId, group_id: row.id, assigned_by: principal.userId, reason: 'Group created' }).execute();
      }
      await this.audit.write(ctx, { action: 'group.create', entityType: 'group', entityId: row.id, after: { ...b, group_code: code, agent_id: agentId } }, trx);
      return { id: row.id, group_code: row.group_code };
    });
  }

  async get(principal: Principal, id: string) {
    await this.visibleOr404(principal, id, this.db);
    const g = await this.db
      .selectFrom('groups as g')
      .innerJoin('branches as b', 'b.id', 'g.branch_id')
      .innerJoin('centers as ct', 'ct.id', 'g.center_id')
      .selectAll('g')
      .select(['b.name as branch_name', 'ct.name as center_name'])
      .where('g.id', '=', id)
      .executeTakeFirstOrThrow();
    const members = await this.db
      .selectFrom('group_members as m')
      .innerJoin('customers as c', 'c.id', 'm.customer_id')
      .select(['m.id', 'm.customer_id', 'm.joined_on', 'm.left_on', 'm.leave_reason', 'c.customer_code', 'c.full_name', 'c.photo_file_id', 'c.primary_mobile'])
      .where('m.group_id', '=', id)
      .orderBy('m.joined_on')
      .orderBy('c.full_name')
      .execute();
    const leader = await this.db.selectFrom('group_leaders').select(['group_member_id', 'effective_from']).where('group_id', '=', id).where('effective_to', 'is', null).executeTakeFirst();
    const agent = await this.db
      .selectFrom('agent_assignments as a')
      .innerJoin('users as u', 'u.id', 'a.agent_id')
      .select(['a.agent_id', 'u.full_name'])
      .where('a.group_id', '=', id)
      .where('a.effective_to', 'is', null)
      .executeTakeFirst();
    const applications = await this.db
      .selectFrom('loan_applications')
      .select(['id', 'application_no', 'status', 'requested_total', 'created_at'])
      .where('group_id', '=', id)
      .orderBy('created_at', 'desc')
      .execute();
    return {
      ...g,
      agent: agent ? { id: agent.agent_id, full_name: agent.full_name } : null,
      leader: leader ? { group_member_id: leader.group_member_id, since: leader.effective_from } : null,
      members: members.map((m) => ({ ...m, is_leader: m.id === leader?.group_member_id, active: m.left_on === null })),
      applications,
      // Balances come from the ledger, which lands in Slice 6; nothing is shown until then.
      outstanding: null,
    };
  }

  async patch(ctx: RequestContext, id: string, b: z.infer<typeof groupPatchRequest>) {
    return this.db.transaction().execute(async (trx) => {
      await this.visibleOr404(ctx.principal!, id, trx);
      const before = await trx.selectFrom('groups').selectAll().where('id', '=', id).forUpdate().executeTakeFirstOrThrow();
      if (before.version !== b.version) throw conflict('version_conflict');
      if (before.status === 'dissolved') throw conflict('not_editable', 'This group is dissolved');
      if (b.status === 'dissolved') {
        const active = await trx.selectFrom('loans').select('id').where('group_id', '=', id).where('status', 'in', ['sanctioned', 'active']).executeTakeFirst();
        if (active) throw conflict('active_loans');
      }
      if (b.name && b.name.toLowerCase() !== before.name.toLowerCase()) {
        const clash = await trx.selectFrom('groups').select('id').where('center_id', '=', before.center_id).where('id', '!=', id).where(sql<boolean>`lower(name) = lower(${b.name})`).where('status', '!=', 'dissolved').executeTakeFirst();
        if (clash) throw conflict('name_in_use');
      }
      if (b.photo_file_id) {
        const f = await this.files.visible(ctx.principal!, b.photo_file_id, trx);
        if (!f || !f.mime_type.startsWith('image/')) throw invalid('photo_file_id', 'Upload the group photograph first');
        if (f.scan_status === 'infected') throw new AppError(409, 'file_unusable', { detail: 'The virus scan rejected this file' });
      }
      const { version: _v, ...changes } = b;
      const after = await trx
        .updateTable('groups')
        .set({ ...changes, version: before.version + 1, updated_at: new Date() })
        .where('id', '=', id)
        .where('version', '=', b.version)
        .returning(['id', 'version'])
        .executeTakeFirst();
      if (!after) throw conflict('version_conflict');
      await this.audit.write(ctx, { action: 'group.update', entityType: 'group', entityId: id, before, after: changes }, trx);
      return after;
    });
  }

  async addMember(ctx: RequestContext, groupId: string, b: z.infer<typeof groupMemberAddRequest>) {
    return this.db.transaction().execute(async (trx) => {
      await this.visibleOr404(ctx.principal!, groupId, trx);
      const g = await trx.selectFrom('groups').select(['id', 'status', 'formed_on']).where('id', '=', groupId).forUpdate().executeTakeFirstOrThrow();
      if (g.status === 'dissolved') throw conflict('not_editable', 'This group is dissolved');
      if ((await this.scope.customerAccess(ctx.principal!, b.customer_id, trx)) !== 'full') throw notFound();
      const c = await trx.selectFrom('customers').select(['id', 'status']).where('id', '=', b.customer_id).executeTakeFirstOrThrow();
      if (c.status !== 'active') throw invalid('customer_id', 'Only an active customer can join a group');
      const warnings: Warning[] = [];
      const elsewhere = await trx.selectFrom('group_members').select('group_id').where('customer_id', '=', b.customer_id).where('left_on', 'is', null).where('group_id', '!=', groupId).executeTakeFirst();
      if (elsewhere) warnings.push({ code: 'active_in_other_group', message: 'This customer is an active member of another group. Whether that is allowed is not confirmed (Q-33).' });
      const sameHome = await sql<{ n: number }>`
        SELECT count(*)::int AS n FROM customer_addresses a
          JOIN customer_addresses o ON o.is_current AND o.address_type = 'present'
           AND o.pin_code = a.pin_code AND lower(coalesce(o.door_number,'')) = lower(coalesce(a.door_number,''))
           AND lower(coalesce(o.street,'')) = lower(coalesce(a.street,''))
          JOIN group_members m ON m.customer_id = o.customer_id AND m.group_id = ${groupId} AND m.left_on IS NULL
         WHERE a.customer_id = ${b.customer_id} AND a.is_current AND a.address_type = 'present' AND o.customer_id <> a.customer_id`.execute(trx);
      if ((sameHome.rows[0]?.n ?? 0) > 0) warnings.push({ code: 'same_household', message: 'Another member has the same address. The policy on members from one household is not confirmed (Q-33).' });
      try {
        const row = await trx.insertInto('group_members').values({ group_id: groupId, customer_id: b.customer_id, joined_on: b.joined_on }).returning('id').executeTakeFirstOrThrow();
        await trx.updateTable('groups').set({ version: sql<number>`version + 1`, updated_at: new Date() }).where('id', '=', groupId).execute();
        await this.audit.write(ctx, { action: 'group.member_add', entityType: 'group', entityId: groupId, after: { member_id: row.id, customer_id: b.customer_id, joined_on: b.joined_on, warnings: warnings.map((w) => w.code) } }, trx);
        return { data: { id: row.id }, warnings };
      } catch (err) {
        if (isUniqueViolation(err, 'ux_group_member_active')) throw conflict('already_member');
        throw err;
      }
    });
  }

  async leave(ctx: RequestContext, groupId: string, memberId: string, b: z.infer<typeof groupMemberLeaveRequest>) {
    return this.db.transaction().execute(async (trx) => {
      await this.visibleOr404(ctx.principal!, groupId, trx);
      await trx.selectFrom('groups').select('id').where('id', '=', groupId).forUpdate().executeTakeFirstOrThrow();
      const m = await trx.selectFrom('group_members').selectAll().where('id', '=', memberId).where('group_id', '=', groupId).executeTakeFirst();
      if (!m) throw notFound();
      if (m.left_on) throw conflict('not_editable', 'This membership has already ended');
      if (b.left_on < m.joined_on) throw invalid('left_on', 'Cannot be before the member joined');
      const leader = await trx.selectFrom('group_leaders').select(['id', 'group_member_id']).where('group_id', '=', groupId).where('effective_to', 'is', null).forUpdate().executeTakeFirst();
      if (leader?.group_member_id === memberId) {
        if (!b.new_leader_member_id) throw conflict('new_leader_required');
        await this.requireActiveMember(trx, groupId, b.new_leader_member_id, memberId);
        await trx.updateTable('group_leaders').set({ effective_to: b.left_on }).where('id', '=', leader.id).execute();
        await trx.insertInto('group_leaders').values({ group_id: groupId, group_member_id: b.new_leader_member_id, effective_from: b.left_on, appointed_by: ctx.principal!.userId }).execute();
      }
      await trx.updateTable('group_members').set({ left_on: b.left_on, leave_reason: b.reason }).where('id', '=', memberId).execute();
      await trx.updateTable('groups').set({ version: sql<number>`version + 1`, updated_at: new Date() }).where('id', '=', groupId).execute();
      await this.audit.write(ctx, { action: 'group.member_leave', entityType: 'group', entityId: groupId, after: { member_id: memberId, left_on: b.left_on, new_leader_member_id: b.new_leader_member_id ?? null }, reason: b.reason }, trx);
      return { id: memberId, left_on: b.left_on };
    });
  }

  async setLeader(ctx: RequestContext, groupId: string, memberId: string) {
    return this.db.transaction().execute(async (trx) => {
      await this.visibleOr404(ctx.principal!, groupId, trx);
      await trx.selectFrom('groups').select('id').where('id', '=', groupId).forUpdate().executeTakeFirstOrThrow();
      await this.requireActiveMember(trx, groupId, memberId);
      const today = todayIst();
      const current = await trx.selectFrom('group_leaders').select(['id', 'group_member_id', 'effective_from']).where('group_id', '=', groupId).where('effective_to', 'is', null).forUpdate().executeTakeFirst();
      if (current?.group_member_id === memberId) return { leader_member_id: memberId };
      if (current) {
        // A leader chosen and changed on the same day keeps a one-day period, so history stays valid.
        const end = String(current.effective_from) > today ? String(current.effective_from) : today;
        await trx.updateTable('group_leaders').set({ effective_to: end }).where('id', '=', current.id).execute();
      }
      await trx.insertInto('group_leaders').values({ group_id: groupId, group_member_id: memberId, effective_from: today, appointed_by: ctx.principal!.userId }).execute();
      await trx.updateTable('groups').set({ version: sql<number>`version + 1`, updated_at: new Date() }).where('id', '=', groupId).execute();
      await this.audit.write(ctx, { action: 'group.leader_set', entityType: 'group', entityId: groupId, before: { leader_member_id: current?.group_member_id ?? null }, after: { leader_member_id: memberId } }, trx);
      return { leader_member_id: memberId };
    });
  }

  private async requireActiveMember(trx: Executor, groupId: string, memberId: string, except?: string) {
    const m = await trx.selectFrom('group_members').select('id').where('id', '=', memberId).where('group_id', '=', groupId).where('left_on', 'is', null).executeTakeFirst();
    if (!m || m.id === except) throw new AppError(422, 'not_a_member');
  }
}
