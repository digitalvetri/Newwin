import { Inject, Injectable } from '@nestjs/common';
import { counted, type FieldError, type grtDateRequest, type grtListQuery, type GrtSave } from '@newwin/contracts';
import { sql } from 'kysely';
import type { z } from 'zod';
import type { Principal, RequestContext } from '../../common/access';
import { AuditService } from '../../common/audit.service';
import { todayIst } from '../../common/dates';
import { AppError, conflict, invalid, notFound } from '../../common/errors';
import { mobileFor } from '../../common/mobile';
import { decodeOffsetCursor, pageResult } from '../../common/pagination';
import { ScopeService } from '../../common/scope.service';
import { DATABASE, type Database, type Executor } from '../../db/database';
import { GroupsService, meetingPlace } from './groups.service';

/**
 * GRT (C-23): the training at the center after the CGT. Every member comes, every house and the meeting place
 * are pinned (or the reason why not is written), and only then the loan goes to Loan Approval.
 */
@Injectable()
export class GrtService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly scope: ScopeService,
    private readonly audit: AuditService,
    private readonly groups: GroupsService,
  ) {}

  async list(principal: Principal, q: z.infer<typeof grtListQuery>) {
    const page = decodeOffsetCursor(q.cursor, q.limit);
    const scope = this.scope.of(principal);
    const today = todayIst();
    let base = this.db.selectFrom('groups as g').innerJoin('centers as ct', 'ct.id', 'g.center_id').innerJoin('v_group_stage as s', 's.group_id', 'g.id').leftJoin('users as u', 'u.id', 'g.grt_by').where('g.cgt_done_at', 'is not', null);
    if (!scope.all) base = base.where('g.id', 'in', sql<string>`(SELECT id FROM (${this.scope.groupsOf(scope)}) s)`);
    if (q.when === 'done') base = base.where('g.grt_done_at', 'is not', null);
    // One that is late stays under "Today" until it is done or has a new date.
    else base = base.where('s.stage', '=', 'grt').where('g.grt_on', q.when === 'today' ? '<=' : '>', today);
    const total = Number((await base.select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirst())?.n ?? 0);
    const rows = await base
      .select(['g.id', 'g.group_code', 'g.name', 'ct.name as center_name', 'g.grt_on', 'g.grt_time', 'g.grt_done_at', 'u.full_name as goes_name', sql<number>`(SELECT count(*)::int FROM group_members m WHERE m.group_id = g.id AND m.left_on IS NULL)`.as('members')])
      .orderBy(q.when === 'done' ? sql`g.grt_done_at DESC` : sql`g.grt_on, g.grt_time`)
      .orderBy('g.id')
      .limit(page.limit)
      .offset(page.offset)
      .execute();
    return pageResult(rows, page, total);
  }

  async get(principal: Principal, id: string, db: Executor = this.db) {
    await this.groups.visibleOr404(principal, id, db);
    const g = await db
      .selectFrom('groups as g')
      .innerJoin('centers as ct', 'ct.id', 'g.center_id')
      .innerJoin('branches as b', 'b.id', 'g.branch_id')
      .innerJoin('v_group_stage as s', 's.group_id', 'g.id')
      .leftJoin('users as u', 'u.id', 'g.grt_by')
      .leftJoin('users as d', 'd.id', 'g.grt_done_by')
      .select([
        'g.id', 'g.group_code', 'g.name', 'g.version', 'g.photo_file_id', 'g.cgt_on', 'g.cgt_time', 'g.cgt_name', 'g.cgt_done_at', 'g.grt_on', 'g.grt_time', 'g.grt_by', 'g.grt_notes', 'g.grt_photo_file_id', 'g.grt_done_at', 'g.before_grt',
        'g.meets_at', 'g.meets_customer_id', 'g.meets_words', 'g.meets_no_pin_reason', 's.stage', 's.application_id', 'b.name as branch_name', 'u.full_name as goes_name', 'd.full_name as grt_done_by_name',
        'ct.name as center_name', 'ct.latitude as center_latitude', 'ct.longitude as center_longitude', 'ct.location_address as center_address',
      ])
      .where('g.id', '=', id)
      .executeTakeFirstOrThrow();
    if (!g.cgt_done_at) throw notFound();
    const members = await db
      .selectFrom('group_members as m')
      .innerJoin('customers as c', 'c.id', 'm.customer_id')
      .leftJoin('house_pins as h', (j) => j.onRef('h.customer_id', '=', 'c.id').on('h.is_current', '=', true))
      .leftJoin('grt_members as v', (j) => j.onRef('v.customer_id', '=', 'c.id').on('v.group_id', '=', id))
      .select([
        'c.id as customer_id', 'c.customer_code', 'c.full_name', 'c.primary_mobile', 'c.photo_file_id', 'h.latitude', 'h.longitude', 'h.accuracy_m', 'h.pinned_at', 'v.no_pin_reason', sql<boolean>`coalesce(v.came, false)`.as('came'),
        sql<boolean>`EXISTS (SELECT 1 FROM consent_records k WHERE k.customer_id = c.id AND k.purpose = 'location_capture' AND k.withdrawn_at IS NULL)`.as('location_agreed'),
        sql<boolean>`EXISTS (SELECT 1 FROM group_leaders l WHERE l.group_member_id = m.id AND l.effective_to IS NULL)`.as('is_leader'),
      ])
      .where('m.group_id', '=', id)
      .where('m.left_on', 'is', null)
      .orderBy('c.customer_code')
      .execute();
    const dates = await db.selectFrom('grt_dates as x').innerJoin('users as u', 'u.id', 'x.changed_by').select(['x.old_on', 'x.new_on', 'x.reason', 'x.changed_at', 'u.full_name as changed_by']).where('x.group_id', '=', id).orderBy('x.id').execute();
    const meeting = await meetingPlace(db, id);
    const needs: FieldError[] = [];
    if (!g.grt_done_at) {
      for (const m of members) {
        if (!m.came) needs.push({ field: 'came', message: `${m.full_name} is not ticked as present`, member_id: m.customer_id });
        if (m.latitude === null && !m.no_pin_reason) needs.push({ field: 'house', message: `Pin the house of ${m.full_name}, or write why not`, member_id: m.customer_id });
      }
      if (!meeting.place || (g.meets_at === 'other' && !g.meets_words)) needs.push({ field: 'meets', message: 'Choose where the group meets' });
      else if (meeting.latitude === null && !meeting.no_pin_reason) needs.push({ field: 'meets', message: 'Pin the meeting place, or write why not' });
      if (!g.photo_file_id) needs.push({ field: 'photo', message: 'The group photo is missing: take one of all members together' });
      if (String(g.grt_on).slice(0, 10) > todayIst()) needs.push({ field: 'date', message: 'The GRT is planned for a later day. If it is held earlier, press New date first' });
    }
    return { ...g, members: members.map((m) => ({ ...m, primary_mobile: mobileFor(principal, m.primary_mobile) })), dates, meeting, needs };
  }

  /** 404 unless this customer is in this group and its GRT is still open to the caller. */
  async memberOf(principal: Principal, id: string, customerId: string) {
    await this.groups.visibleOr404(principal, id, this.db);
    const m = await this.db.selectFrom('group_members').select('id').where('group_id', '=', id).where('customer_id', '=', customerId).where('left_on', 'is', null).executeTakeFirst();
    if (!m) throw notFound();
  }

  private async open(ctx: RequestContext, trx: Executor, id: string) {
    await this.groups.visibleOr404(ctx.principal!, id, trx);
    const g = await trx.selectFrom('groups').select(['id', 'grt_on', 'grt_time', 'cgt_on', 'grt_by', 'version']).where('id', '=', id).forUpdate().executeTakeFirstOrThrow();
    const { stage } = await trx.selectFrom('v_group_stage').select('stage').where('group_id', '=', id).executeTakeFirstOrThrow();
    if (stage !== 'grt') throw conflict('not_editable', stage === 'cgt_planned' ? 'The CGT of this group comes first' : 'The GRT of this group is done');
    return g;
  }

  /** Saved as it is ticked, so a lost network loses at most the last press. */
  async save(ctx: RequestContext, id: string, b: GrtSave) {
    const me = ctx.principal!.userId;
    await this.db.transaction().execute(async (trx) => {
      await this.open(ctx, trx, id);
      const now = new Date();
      if (b.goes) await this.canGo(trx, b.goes);
      if (b.photo_file_id) await this.groups.photo(ctx.principal!, b.photo_file_id, 'photo_file_id', trx);
      if (b.group_photo_file_id) await this.groups.photo(ctx.principal!, b.group_photo_file_id, 'group_photo_file_id', trx);
      const inGroup = new Set((await trx.selectFrom('group_members').select('customer_id').where('group_id', '=', id).where('left_on', 'is', null).execute()).map((m) => m.customer_id));
      for (const m of b.members ?? []) {
        if (!inGroup.has(m.customer_id)) throw new AppError(422, 'not_a_member');
        const set = { ...(m.came !== undefined ? { came: m.came } : {}), ...(m.no_pin_reason !== undefined ? { no_pin_reason: m.no_pin_reason || null } : {}) };
        await trx.insertInto('grt_members').values({ group_id: id, customer_id: m.customer_id, updated_by: me, ...set }).onConflict((oc) => oc.columns(['group_id', 'customer_id']).doUpdateSet({ ...set, updated_by: me, updated_at: now })).execute();
      }
      if (b.meets?.at === 'member' && !(b.meets.customer_id && inGroup.has(b.meets.customer_id))) throw invalid('meets.customer_id', 'Choose the member whose house it is');
      const p = b.meets?.pin;
      await trx
        .updateTable('groups')
        .set({
          ...(b.goes ? { grt_by: b.goes } : {}),
          ...(b.notes !== undefined ? { grt_notes: b.notes || null } : {}),
          ...(b.photo_file_id !== undefined ? { grt_photo_file_id: b.photo_file_id } : {}),
          ...(b.group_photo_file_id ? { photo_file_id: b.group_photo_file_id } : {}),
          ...(b.meets
            ? {
                meets_at: b.meets.at,
                meets_customer_id: b.meets.at === 'member' ? b.meets.customer_id! : null,
                ...(b.meets.words !== undefined ? { meets_words: b.meets.words || null } : {}),
                ...(b.meets.no_pin_reason !== undefined ? { meets_no_pin_reason: b.meets.no_pin_reason || null } : {}),
                ...(p ? { meets_latitude: p.latitude.toFixed(6), meets_longitude: p.longitude.toFixed(6), meets_accuracy_m: p.accuracy_m === null ? null : p.accuracy_m.toFixed(1), meets_pinned_at: now, meets_pinned_by: me } : {}),
              }
            : {}),
          updated_at: now,
        })
        .where('id', '=', id)
        .execute();
      // That a place was pinned, not where: whose house it is, is personal.
      await this.audit.write(ctx, { action: 'group.grt_save', entityType: 'group', entityId: id, after: { ...b, ...(b.meets ? { meets: { at: b.meets.at, pinned: Boolean(p) } } : {}) } }, trx);
    });
    return this.get(ctx.principal!, id);
  }

  private async canGo(trx: Executor, userId: string) {
    const u = await trx.selectFrom('users as u').innerJoin('v_user_access as a', 'a.user_id', 'u.id').innerJoin('role_permissions as p', 'p.role_id', 'a.role_id').select('u.id').where('u.id', '=', userId).where('u.status', '=', 'active').where('p.permission_code', '=', 'grt.write').executeTakeFirst();
    if (!u) throw invalid('goes', 'Choose an active user whose role may record a GRT');
  }

  async newDate(ctx: RequestContext, id: string, b: z.infer<typeof grtDateRequest>) {
    await this.db.transaction().execute(async (trx) => {
      const g = await this.open(ctx, trx, id);
      if (b.date < String(g.cgt_on).slice(0, 10)) throw invalid('date', 'The GRT cannot be before the CGT');
      await trx.insertInto('grt_dates').values({ group_id: id, old_on: g.grt_on!, old_time: g.grt_time, new_on: b.date, new_time: b.time, reason: b.reason, changed_by: ctx.principal!.userId }).execute();
      await trx.updateTable('groups').set({ grt_on: b.date, grt_time: b.time, version: g.version + 1, updated_at: new Date() }).where('id', '=', id).execute();
      await this.audit.write(ctx, { action: 'group.grt_date', entityType: 'group', entityId: id, before: { grt_on: g.grt_on }, after: { grt_on: b.date }, reason: b.reason }, trx);
    });
    return this.get(ctx.principal!, id);
  }

  async done(ctx: RequestContext, id: string) {
    return this.db.transaction().execute(async (trx) => {
      const g = await this.open(ctx, trx, id);
      const v = await this.get(ctx.principal!, id, trx);
      if (v.needs.length) throw new AppError(409, 'grt_incomplete', { detail: `${counted(v.needs.length, 'thing')} still needed before GRT is done`, errors: v.needs });
      const now = new Date();
      await trx.updateTable('groups').set({ grt_done_at: now, grt_done_by: ctx.principal!.userId, version: g.version + 1, updated_at: now }).where('id', '=', id).execute();
      await this.audit.write(ctx, { action: 'group.grt_done', entityType: 'group', entityId: id, after: { grt_on: g.grt_on, place: v.meeting.place, members: v.members.length } }, trx);
      return { id, application_id: v.application_id };
    });
  }
}
