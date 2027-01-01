import { Inject, Injectable } from '@nestjs/common';
import { dateWords, STAGES, type cgtRequest, type groupListQuery, type groupPatchRequest, type Stage } from '@newwin/contracts';
import { sql } from 'kysely';
import type { z } from 'zod';
import type { Principal, RequestContext } from '../../common/access';
import { AuditService } from '../../common/audit.service';
import { addDays, todayIst } from '../../common/dates';
import { AppError, conflict, invalid, notFound } from '../../common/errors';
import { mobileFor } from '../../common/mobile';
import { decodeOffsetCursor, likePattern, pageResult } from '../../common/pagination';
import { ScopeService } from '../../common/scope.service';
import { DATABASE, type Database, type Executor } from '../../db/database';
import { FilesService } from '../files/files.service';
import { whoActs } from '../applications/applications.service';

export interface MeetingPlace { place: string | null; latitude: string | null; longitude: string | null; accuracy_m: string | null; no_pin_reason: string | null }
export const meetingPlace = (db: Executor, groupId: string): Promise<MeetingPlace> =>
  db.selectFrom('v_group_meeting').select(['place', 'latitude', 'longitude', 'accuracy_m', 'no_pin_reason']).where('group_id', '=', groupId).executeTakeFirstOrThrow();

/**
 * Groups and their leaders (§10.1, §27.12, C-19, C-20), and the CGT (C-22). A group is made by "Submit
 * application" (SalesService); from then on its members are fixed. Memberships and leaders are periods: a
 * change closes a row, it is never deleted. Outside the caller's scope the answer is 404 (§4.3).
 */
@Injectable()
export class GroupsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly scope: ScopeService,
    private readonly audit: AuditService,
    private readonly files: FilesService,
  ) {}

  async visibleOr404(principal: Principal, id: string, db: Executor) {
    if (!(await this.scope.groupVisible(principal, id, db))) throw notFound();
  }

  async list(principal: Principal, q: z.infer<typeof groupListQuery>) {
    const page = decodeOffsetCursor(q.cursor, q.limit);
    const scope = this.scope.of(principal);
    let base = this.db.selectFrom('groups as g').innerJoin('centers as ct', 'ct.id', 'g.center_id').innerJoin('v_group_stage as s', 's.group_id', 'g.id').leftJoin('users as u', 'u.id', 'g.grt_by').where('s.stage', '!=', 'unfinished');
    if (!scope.all) base = base.where('g.id', 'in', sql<string>`(SELECT id FROM (${this.scope.groupsOf(scope)}) s)`);
    if (q.agent_id) base = base.where('g.id', 'in', sql<string>`(SELECT id FROM (${this.scope.groupsOf(q.agent_id)}) s)`);
    if (q.branch_id) base = base.where('g.branch_id', '=', q.branch_id);
    if (q.center_id) base = base.where('g.center_id', '=', q.center_id);
    if (q.stage) base = base.where('s.stage', '=', q.stage);
    if (q.q) base = base.where((eb) => eb.or([eb('g.name', 'ilike', likePattern(q.q!)), eb('g.group_code', 'ilike', likePattern(q.q!))]));
    const total = Number((await base.select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirst())?.n ?? 0);
    const rows = await base
      .select([
        'g.id',
        'g.group_code',
        'g.name',
        'g.formed_on',
        'g.center_id',
        'ct.name as center_name',
        'g.photo_file_id',
        'g.cgt_on',
        'g.cgt_name',
        'g.grt_on',
        'u.full_name as goes_name',
        sql<Stage>`s.stage`.as('stage'),
        sql<string | null>`(SELECT c.full_name FROM group_leaders l JOIN group_members m ON m.id = l.group_member_id JOIN customers c ON c.id = m.customer_id WHERE l.group_id = g.id AND l.effective_to IS NULL)`.as('leader_name'),
        sql<number>`(SELECT count(*)::int FROM group_members m WHERE m.group_id = g.id AND m.left_on IS NULL)`.as('members'),
      ])
      .orderBy('g.created_at', 'desc')
      .orderBy('g.id')
      .limit(page.limit)
      .offset(page.offset)
      .execute();
    return pageResult(rows.map((r) => ({ ...r, stage_words: STAGES[r.stage] })), page, total);
  }

  async get(principal: Principal, id: string) {
    await this.visibleOr404(principal, id, this.db);
    const g = await this.db
      .selectFrom('groups as g')
      .innerJoin('branches as b', 'b.id', 'g.branch_id')
      .innerJoin('centers as ct', 'ct.id', 'g.center_id')
      .innerJoin('v_group_stage as s', 's.group_id', 'g.id')
      .leftJoin('users as gb', 'gb.id', 'g.grt_by')
      .leftJoin('users as cd', 'cd.id', 'g.cgt_done_by')
      .leftJoin('users as gd', 'gd.id', 'g.grt_done_by')
      .leftJoin('sales_drafts as d', 'd.group_id', 'g.id')
      .selectAll('g')
      .select(['b.name as branch_name', 'ct.name as center_name', 'ct.code as center_code', 'ct.meeting_weekday', 'ct.meeting_time', 'gb.full_name as goes_name', 'cd.full_name as cgt_done_by_name', 'gd.full_name as grt_done_by_name', 'd.id as sale_id', 's.application_id', sql<Stage>`s.stage`.as('stage')])
      .where('g.id', '=', id)
      .executeTakeFirstOrThrow();
    const members = await this.db
      .selectFrom('group_members as m')
      .innerJoin('customers as c', 'c.id', 'm.customer_id')
      .leftJoin('loans as l', (j) => j.onRef('l.customer_id', '=', 'm.customer_id').on('l.application_id', '=', g.application_id))
      .leftJoin('v_live_members as v', 'v.group_member_id', 'm.id')
      .select(['m.id', 'm.customer_id', 'm.joined_on', 'm.left_on', 'm.leave_reason', 'c.customer_code', 'c.full_name', 'c.photo_file_id', 'c.primary_mobile', 'l.id as loan_id', 'l.loan_no', 'l.status as loan_status', sql<boolean>`v.customer_id IS NOT NULL`.as('live')])
      .where('m.group_id', '=', id)
      .orderBy('m.joined_on')
      .orderBy('c.customer_code')
      .execute();
    const leader = await this.db.selectFrom('group_leaders').select(['group_member_id', 'effective_from']).where('group_id', '=', id).where('effective_to', 'is', null).executeTakeFirst();
    const cl = await this.centerLeader(this.db, g.center_id);
    const agent = await this.db
      .selectFrom('agent_assignments as a')
      .innerJoin('users as u', 'u.id', 'a.agent_id')
      .select(['a.agent_id', 'u.full_name'])
      .where('a.group_id', '=', id)
      .where('a.effective_to', 'is', null)
      .executeTakeFirst();
    const applications = await this.db
      .selectFrom('loan_applications as a')
      .innerJoin('v_application_stage as s', 's.application_id', 'a.id')
      .select(['a.id', 'a.application_no', 'a.status', 'a.requested_total', 'a.created_at', sql<Stage>`s.stage`.as('stage')])
      .where('a.group_id', '=', id)
      .where('a.status', '!=', 'draft')
      .orderBy('a.created_at', 'desc')
      .execute();
    const who = agent ? { id: agent.agent_id, full_name: agent.full_name } : null;
    const live = !['unfinished', 'rejected', 'closed'].includes(g.stage);
    const leads = members.find((m) => m.id === leader?.group_member_id);
    return {
      ...g,
      stage_words: STAGES[g.stage],
      who_acts: whoActs({ ...g, agent_name: who?.full_name }),
      agent: who,
      leader: leads ? { group_member_id: leads.id, customer_id: leads.customer_id, full_name: leads.full_name, primary_mobile: mobileFor(principal, leads.primary_mobile), since: leader!.effective_from } : null,
      center_leader: cl && { ...cl, primary_mobile: mobileFor(principal, cl.primary_mobile) },
      /** C-20: a leader who left, or whose loan is closed, leads nobody. */
      choose_leader: live && !leads?.live,
      choose_center_leader: live && !cl?.live,
      members: members.map((m) => ({ ...m, primary_mobile: mobileFor(principal, m.primary_mobile), is_leader: m.id === leader?.group_member_id, is_center_leader: m.customer_id === cl?.customer_id, active: m.left_on === null })),
      applications,
      meeting: await meetingPlace(this.db, id),
    };
  }

  async patch(ctx: RequestContext, id: string, b: z.infer<typeof groupPatchRequest>) {
    return this.db.transaction().execute(async (trx) => {
      await this.visibleOr404(ctx.principal!, id, trx);
      const before = await trx.selectFrom('groups').selectAll().where('id', '=', id).forUpdate().executeTakeFirstOrThrow();
      if (before.version !== b.version) throw conflict('version_conflict');
      if (before.status === 'dissolved') throw conflict('not_editable', 'This group is closed');
      const { stage } = await trx.selectFrom('v_group_stage').select('stage').where('group_id', '=', id).executeTakeFirstOrThrow();
      if (b.status === 'dissolved' && !['unfinished', 'rejected', 'closed'].includes(stage!)) throw conflict('active_loans');
      if (b.name && b.name.toLowerCase() !== before.name.toLowerCase()) await this.nameFree(trx, before.center_id, b.name, id);
      if (b.formed_on && b.formed_on > todayIst()) throw invalid('formed_on', 'Cannot be in the future');
      if (b.photo_file_id && b.photo_file_id !== before.photo_file_id) {
        // C-19: taken again as often as needed, until the approval has seen it.
        if (before.photo_file_id && ['payout', 'running', 'closed'].includes(stage!)) throw conflict('not_editable', 'The group photo cannot be changed after the approval');
        await this.photo(ctx.principal!, b.photo_file_id, 'photo_file_id', trx);
      }
      const { version: _v, ...changes } = b;
      const after = await trx
        .updateTable('groups')
        .set({ ...changes, version: before.version + 1, updated_at: new Date() })
        .where('id', '=', id)
        .returning(['id', 'version'])
        .executeTakeFirstOrThrow();
      await this.audit.write(ctx, { action: 'group.update', entityType: 'group', entityId: id, before, after: changes }, trx);
      return after;
    });
  }

  async photo(principal: Principal, fileId: string, field: string, db: Executor) {
    const f = await this.files.visible(principal, fileId, db);
    if (!f || !f.mime_type.startsWith('image/')) throw invalid(field, 'Upload the photo first');
    if (f.scan_status === 'infected') throw new AppError(409, 'file_unusable', { detail: 'The virus scan rejected this file' });
  }

  /** Two groups of one center never have the same name while both are alive. A closed one gives its name free. */
  async nameFree(db: Executor, centerId: string, name: string, except: string | null) {
    if (await this.nameUsed(db, centerId, name, except)) throw conflict('name_in_use');
  }
  async nameUsed(db: Executor, centerId: string, name: string, except: string | null): Promise<boolean> {
    const r = await sql`SELECT 1 FROM groups g JOIN v_group_stage s ON s.group_id = g.id
      WHERE g.center_id = ${centerId} AND lower(g.name) = lower(${name}) AND g.id IS DISTINCT FROM ${except}::uuid AND s.stage NOT IN ('closed','rejected') LIMIT 1`.execute(db);
    return r.rows.length > 0;
  }

  // ---------- Leaders (C-20) ----------

  async centerLeader(db: Executor, centerId: string) {
    return (
      (await db
        .selectFrom('center_leaders as l')
        .innerJoin('customers as c', 'c.id', 'l.customer_id')
        .select(['l.id', 'l.customer_id', 'c.full_name', 'c.primary_mobile', sql<boolean>`EXISTS (SELECT 1 FROM v_live_members v WHERE v.center_id = l.center_id AND v.customer_id = l.customer_id)`.as('live')])
        .where('l.center_id', '=', centerId)
        .where('l.effective_to', 'is', null)
        .executeTakeFirst()) ?? null
    );
  }

  async setLeader(ctx: RequestContext, groupId: string, customerId: string) {
    return this.db.transaction().execute(async (trx) => {
      const g = await this.forLeader(ctx, trx, groupId, customerId);
      await this.writeLeader(ctx, trx, g.id, customerId);
      return { customer_id: customerId };
    });
  }

  async setCenterLeader(ctx: RequestContext, groupId: string, customerId: string) {
    return this.db.transaction().execute(async (trx) => {
      const g = await this.forLeader(ctx, trx, groupId, customerId);
      await this.writeCenterLeader(ctx, trx, g.center_id, customerId);
      return { customer_id: customerId };
    });
  }

  private async forLeader(ctx: RequestContext, trx: Executor, groupId: string, customerId: string) {
    await this.visibleOr404(ctx.principal!, groupId, trx);
    const g = await trx.selectFrom('groups').select(['id', 'center_id']).where('id', '=', groupId).forUpdate().executeTakeFirstOrThrow();
    // The one chosen must still be led by: a member whose own loan is closed cannot lead the others.
    const live = await trx.selectFrom('v_live_members').select('customer_id').where('group_id', '=', groupId).where('customer_id', '=', customerId).executeTakeFirst();
    if (!live) throw new AppError(422, 'not_a_member');
    return g;
  }

  async writeLeader(ctx: RequestContext, trx: Executor, groupId: string, customerId: string) {
    const m = await trx.selectFrom('group_members').select('id').where('group_id', '=', groupId).where('customer_id', '=', customerId).where('left_on', 'is', null).executeTakeFirst();
    if (!m) throw new AppError(422, 'not_a_member');
    const today = todayIst();
    const current = await trx.selectFrom('group_leaders').select(['id', 'group_member_id', 'effective_from']).where('group_id', '=', groupId).where('effective_to', 'is', null).forUpdate().executeTakeFirst();
    if (current?.group_member_id === m.id) return;
    // A leader chosen and changed on the same day keeps a one-day period, so history stays valid.
    if (current) await trx.updateTable('group_leaders').set({ effective_to: later(current.effective_from, today) }).where('id', '=', current.id).execute();
    await trx.insertInto('group_leaders').values({ group_id: groupId, group_member_id: m.id, effective_from: today, appointed_by: ctx.principal!.userId }).execute();
    await trx.updateTable('groups').set({ version: sql<number>`version + 1`, updated_at: new Date() }).where('id', '=', groupId).execute();
    await this.audit.write(ctx, { action: 'group.leader_set', entityType: 'group', entityId: groupId, before: { leader_member_id: current?.group_member_id ?? null }, after: { leader_member_id: m.id } }, trx);
  }

  async writeCenterLeader(ctx: RequestContext, trx: Executor, centerId: string, customerId: string) {
    await trx.selectFrom('centers').select('id').where('id', '=', centerId).forUpdate().executeTakeFirstOrThrow();
    const today = todayIst();
    const current = await trx.selectFrom('center_leaders').select(['id', 'customer_id', 'effective_from']).where('center_id', '=', centerId).where('effective_to', 'is', null).executeTakeFirst();
    if (current?.customer_id === customerId) return;
    if (current) await trx.updateTable('center_leaders').set({ effective_to: later(current.effective_from, today) }).where('id', '=', current.id).execute();
    await trx.insertInto('center_leaders').values({ center_id: centerId, customer_id: customerId, effective_from: today, appointed_by: ctx.principal!.userId }).execute();
    await this.audit.write(ctx, { action: 'center.leader_set', entityType: 'center', entityId: centerId, before: { customer_id: current?.customer_id ?? null }, after: { customer_id: customerId } }, trx);
  }

  // ---------- CGT (C-18, C-22) ----------

  /** The group, locked, while its CGT is still to come. */
  private async beforeCgt(ctx: RequestContext, trx: Executor, id: string) {
    await this.visibleOr404(ctx.principal!, id, trx);
    const g = await trx.selectFrom('groups').select(['id', 'center_id', 'cgt_on', 'cgt_time', 'cgt_name', 'cgt_done_at', 'version']).where('id', '=', id).forUpdate().executeTakeFirstOrThrow();
    const { stage } = await trx.selectFrom('v_group_stage').select('stage').where('group_id', '=', id).executeTakeFirstOrThrow();
    if (stage !== 'cgt_planned') throw conflict('not_editable', g.cgt_done_at ? 'The CGT of this group is done already' : `This group is not waiting for its CGT (${STAGES[stage as Stage]})`);
    return g;
  }

  async changeCgt(ctx: RequestContext, id: string, b: z.infer<typeof cgtRequest>) {
    return this.db.transaction().execute(async (trx) => {
      const g = await this.beforeCgt(ctx, trx, id);
      await trx.updateTable('groups').set({ cgt_by: b.user_id, cgt_name: b.name, cgt_on: b.date, cgt_time: b.time, version: g.version + 1, updated_at: new Date() }).where('id', '=', id).execute();
      await this.audit.write(ctx, { action: 'group.cgt_change', entityType: 'group', entityId: id, before: { cgt_name: g.cgt_name, cgt_on: g.cgt_on, cgt_time: g.cgt_time }, after: b }, trx);
      return { id };
    });
  }

  /** "CGT done": the group moves to GRT, planned for the day after, at the time the center meets. */
  async cgtDone(ctx: RequestContext, id: string) {
    return this.db.transaction().execute(async (trx) => {
      const g = await this.beforeCgt(ctx, trx, id);
      const today = todayIst();
      const on = g.cgt_on ? String(g.cgt_on).slice(0, 10) : today;
      if (on > today) throw conflict('cgt_not_yet', `The CGT is planned for ${dateWords(on)}. If it was held earlier, change its date first`);
      const next = addDays(on, 1);
      const center = await trx.selectFrom('centers').select('meeting_time').where('id', '=', g.center_id).executeTakeFirstOrThrow();
      const goes = await trx.selectFrom('agent_assignments').select('agent_id').where('group_id', '=', id).where('effective_to', 'is', null).executeTakeFirst();
      const grt = { grt_on: next < today ? today : next, grt_time: center.meeting_time ?? g.cgt_time, grt_by: goes?.agent_id ?? ctx.principal!.userId };
      const now = new Date();
      await trx.updateTable('groups').set({ ...grt, cgt_done_at: now, cgt_done_by: ctx.principal!.userId, version: g.version + 1, updated_at: now }).where('id', '=', id).execute();
      await this.audit.write(ctx, { action: 'group.cgt_done', entityType: 'group', entityId: id, after: { cgt_on: on, ...grt } }, trx);
      return { id, stage: 'grt' as const, grt_on: grt.grt_on };
    });
  }
}

const later = (a: unknown, b: string) => (String(a).slice(0, 10) > b ? String(a).slice(0, 10) : b);
