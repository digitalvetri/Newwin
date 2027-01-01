import { Inject, Injectable } from '@nestjs/common';
import type { branchCreateRequest, branchPatchRequest, centerCreateRequest, centerPatchRequest } from '@newwin/contracts';
import { sql } from 'kysely';
import type { z } from 'zod';
import type { Principal, RequestContext } from '../../common/access';
import { AuditService } from '../../common/audit.service';
import { AppError, conflict, invalid, isUniqueViolation, notFound } from '../../common/errors';
import { decodeOffsetCursor, pageResult } from '../../common/pagination';
import { mobileFor } from '../../common/mobile';
import { ScopeService } from '../../common/scope.service';
import { DATABASE, type Database, type Executor } from '../../db/database';
import { AgentsService } from '../agents/agents.service';

type BranchPatch = z.infer<typeof branchPatchRequest>;
type CenterCreate = z.infer<typeof centerCreateRequest>;
type CenterPatch = z.infer<typeof centerPatchRequest>;

const BRANCH_COLS = ['id', 'code', 'name', 'city', 'district', 'address', 'phone', 'status', 'created_at', 'updated_at'] as const;
const CENTER_COLS = [
  'id', 'branch_id', 'code', 'name', 'meeting_place', 'first_meeting_on', 'meeting_weekday', 'meeting_time', 'latitude', 'longitude',
  'location_accuracy_m', 'location_address', 'location_at', 'location_by', 'status', 'created_at', 'updated_at',
] as const;

/** 1 = Monday to 7 = Sunday. */
const weekdayOf = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay() || 7;

/** Names the field that another branch or center already uses. */
async function unique<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (err) {
    if (isUniqueViolation(err, 'ux_branches_name')) throw conflict('branch_name_in_use');
    if (isUniqueViolation(err, 'ux_centers_name')) throw conflict('center_name_in_use');
    for (const k of ['branches_organization_id_code_key', 'ux_branches_code', 'centers_branch_id_code_key']) if (isUniqueViolation(err, k)) throw conflict('code_in_use');
    throw err;
  }
}

/** Branches (made in Settings) and centers (made in Sales): §7, §27.6, §27.7 and NEWWIN_FINAL C-09, C-18. */
@Injectable()
export class OrganizationService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly scope: ScopeService,
    private readonly audit: AuditService,
    private readonly people: AgentsService,
  ) {}

  // ---------- Branches ----------
  async listBranches(p: Principal, q: { limit: number; cursor?: string; status?: string }) {
    const page = decodeOffsetCursor(q.cursor, q.limit);
    let base = this.db.selectFrom('branches');
    if (q.status) base = base.where('status', '=', q.status);
    const total = Number((await base.select((eb) => eb.fn.countAll().as('n')).executeTakeFirstOrThrow()).n);
    let rows = base.select([...BRANCH_COLS]);
    if (p.permissions.has('branch.manage')) {
      rows = rows.select([
        sql<number>`(SELECT count(*)::int FROM centers c WHERE c.branch_id = branches.id)`.as('centers'),
        sql<number>`(SELECT count(*)::int FROM customers c WHERE c.branch_id = branches.id AND c.status <> 'merged')`.as('customers'),
      ]);
    }
    return pageResult(await rows.orderBy('name').orderBy('id').limit(page.limit).offset(page.offset).execute(), page, total);
  }

  async getBranch(id: string) {
    const row = await this.db.selectFrom('branches').select([...BRANCH_COLS]).where('id', '=', id).executeTakeFirst();
    if (!row) throw notFound();
    return row;
  }

  /** Settings, one branch: every center with its groups, members and leaders. Centers are made in Sales. */
  async branchCenters(id: string) {
    await this.getBranch(id);
    const r = await sql`
      SELECT ct.id, ct.code, ct.name, ct.meeting_weekday, ct.meeting_time, ct.status,
             (SELECT count(*)::int FROM customers c WHERE c.center_id = ct.id AND c.status <> 'merged') AS customers,
             (SELECT c.full_name FROM center_leaders l JOIN customers c ON c.id = l.customer_id WHERE l.center_id = ct.id AND l.effective_to IS NULL) AS center_leader,
             ${this.executiveOf()} AS executives,
             (SELECT coalesce(json_agg(json_build_object('id', g.id, 'group_code', g.group_code, 'name', g.name, 'stage', (SELECT s.stage FROM v_group_stage s WHERE s.group_id = g.id),
                'leader', (SELECT c.full_name FROM group_leaders gl JOIN group_members gm ON gm.id = gl.group_member_id JOIN customers c ON c.id = gm.customer_id WHERE gl.group_id = g.id AND gl.effective_to IS NULL),
                'members', (SELECT coalesce(json_agg(json_build_object('customer_id', c.id, 'customer_code', c.customer_code, 'full_name', c.full_name) ORDER BY c.full_name), '[]')
                              FROM group_members gm JOIN customers c ON c.id = gm.customer_id WHERE gm.group_id = g.id AND gm.left_on IS NULL)) ORDER BY g.name), '[]')
                FROM groups g WHERE g.center_id = ct.id) AS groups
        FROM centers ct WHERE ct.branch_id = ${id} ORDER BY ct.name`.execute(this.db);
    return r.rows;
  }

  async createBranch(ctx: RequestContext, input: z.infer<typeof branchCreateRequest>) {
    return this.db.transaction().execute(async (trx) => {
      const org = await trx.selectFrom('organizations').select('id').orderBy('created_at').executeTakeFirstOrThrow();
      const row = await unique(() => trx.insertInto('branches').values({ ...input, organization_id: org.id }).returning(['id', 'code']).executeTakeFirstOrThrow());
      await this.audit.write(ctx, { action: 'branch.create', entityType: 'branch', entityId: row.id, after: input }, trx);
      return row;
    });
  }

  /** A branch is closed, never deleted: it leaves the lists for new work and its records stay. */
  async patchBranch(ctx: RequestContext, id: string, input: BranchPatch) {
    return this.db.transaction().execute(async (trx) => {
      const before = await trx.selectFrom('branches').select([...BRANCH_COLS]).where('id', '=', id).forUpdate().executeTakeFirst();
      if (!before) throw notFound();
      if (input.status === 'inactive' && before.status === 'active') {
        const busy = await trx.selectFrom('loans as l').innerJoin('customers as c', 'c.id', 'l.customer_id').select('l.id').where('c.branch_id', '=', id).where('l.status', 'in', ['sanctioned', 'active']).limit(1).executeTakeFirst();
        if (busy) throw conflict('branch_in_use');
      }
      await unique(() => trx.updateTable('branches').set({ ...input, updated_at: new Date() }).where('id', '=', id).execute());
      await this.audit.write(ctx, { action: 'branch.update', entityType: 'branch', entityId: id, before: pick(before, input), after: input }, trx);
      return { id, status: input.status ?? before.status };
    });
  }

  // ---------- Centers ----------
  /** The people a center is given to now. One; old centers may still have more until someone chooses. */
  private executiveOf(center = 'ct.id') {
    return sql<{ id: string; full_name: string }[]>`(SELECT coalesce(json_agg(json_build_object('id', u.id, 'full_name', u.full_name) ORDER BY u.full_name), '[]')
      FROM agent_assignments a JOIN users u ON u.id = a.agent_id WHERE a.center_id = ${sql.ref(center)} AND a.effective_to IS NULL)`;
  }

  private centers(db: Executor) {
    return db
      .selectFrom('centers as ct')
      .innerJoin('branches as b', 'b.id', 'ct.branch_id')
      .select(CENTER_COLS.map((c) => `ct.${c}` as const))
      .select([
        'b.name as branch_name',
        this.executiveOf().as('executives'),
        sql<{ customer_id: string; full_name: string; mobile: string; gone: boolean } | null>`(SELECT json_build_object('customer_id', c.id, 'full_name', c.full_name, 'mobile', c.primary_mobile,
            'gone', NOT EXISTS (SELECT 1 FROM v_live_members v WHERE v.center_id = ct.id AND v.customer_id = c.id)) FROM center_leaders l JOIN customers c ON c.id = l.customer_id WHERE l.center_id = ct.id AND l.effective_to IS NULL)`.as('center_leader'),
        sql<number>`(SELECT count(*)::int FROM v_live_members v WHERE v.center_id = ct.id)`.as('members'),
        sql<string | null>`(SELECT full_name FROM users WHERE id = ct.location_by)`.as('location_by_name'),
        sql<number>`(SELECT count(DISTINCT v.group_id)::int FROM v_live_members v WHERE v.center_id = ct.id)`.as('groups'),
        sql<number>`(SELECT count(*)::int FROM customers c WHERE c.center_id = ct.id AND c.status <> 'merged')`.as('customers'),
      ]);
  }

  async listCenters(p: Principal, q: { limit: number; cursor?: string; branch_id?: string; status?: string }) {
    const page = decodeOffsetCursor(q.cursor, q.limit);
    const ids = await this.scope.centerIds(p);
    let base = this.centers(this.db);
    if (ids !== 'all') base = ids.length ? base.where('ct.id', 'in', ids) : base.where('ct.id', 'is', null);
    if (q.branch_id) base = base.where('ct.branch_id', '=', q.branch_id);
    if (q.status) base = base.where('ct.status', '=', q.status);
    const total = Number((await base.clearSelect().select((eb) => eb.fn.countAll().as('n')).executeTakeFirstOrThrow()).n);
    const rows = await base.orderBy('ct.name').orderBy('ct.id').limit(page.limit).offset(page.offset).execute();
    return pageResult(rows.map((r) => ({ ...r, center_leader: r.center_leader && { ...r.center_leader, mobile: mobileFor(p, r.center_leader.mobile) } })), page, total);
  }

  async getCenter(p: Principal, id: string) {
    ScopeService.require(await this.scope.centerIds(p), id);
    const row = await this.centers(this.db).where('ct.id', '=', id).executeTakeFirst();
    if (!row) throw notFound();
    return { ...row, center_leader: row.center_leader && { ...row.center_leader, mobile: mobileFor(p, row.center_leader.mobile) } };
  }

  /** The next free number after the ones the app or a person gave: CEN-0005. */
  private async nextCenterCode(trx: Executor, branchId: string): Promise<string> {
    for (;;) {
      const s = await trx.updateTable('number_sequences').set({ last_value: sql<string>`last_value + 1` }).where('scope', '=', 'center').returning(['prefix', 'last_value', 'pad_length']).executeTakeFirst();
      if (!s) throw new Error('number_sequences has no center row; run the migrations');
      const code = `${s.prefix}${String(s.last_value).padStart(s.pad_length, '0')}`;
      const used = await trx.selectFrom('centers').select('id').where('branch_id', '=', branchId).where('code', '=', code).executeTakeFirst();
      if (!used) return code;
    }
  }

  /** The columns of a center from what the screen sends. The first meeting date decides the meeting day. */
  private static columns(ctx: RequestContext, input: CenterPatch) {
    const { agent_id: _a, location, first_meeting_on, ...rest } = input;
    return {
      ...rest,
      ...(first_meeting_on !== undefined ? { first_meeting_on } : {}),
      ...(first_meeting_on ? { meeting_weekday: weekdayOf(first_meeting_on) } : {}),
      ...(location === undefined ? {} : location === null
        ? { latitude: null, longitude: null, location_accuracy_m: null, location_address: null, location_at: null, location_by: null }
        : { latitude: location.latitude.toFixed(6), longitude: location.longitude.toFixed(6), location_accuracy_m: location.accuracy_m === null ? null : location.accuracy_m.toFixed(1), location_address: location.address, location_at: new Date(), location_by: ctx.principal!.userId }),
    };
  }

  async createCenter(ctx: RequestContext, input: CenterCreate) {
    const { branch_id, code, name, ...more } = input;
    return this.db.transaction().execute(async (trx) => {
      const branch = await trx.selectFrom('branches').select('status').where('id', '=', branch_id).executeTakeFirst();
      if (branch?.status !== 'active') throw invalid('branch_id', 'Choose an active branch');
      const given = code ?? (await this.nextCenterCode(trx, branch_id));
      const row = await unique(() =>
        trx.insertInto('centers').values({ ...OrganizationService.columns(ctx, more), branch_id, code: given, name, created_by: ctx.principal!.userId }).returning(['id', 'code', 'name']).executeTakeFirstOrThrow(),
      );
      // Someone who sees only their own customers makes centers for themselves.
      const agent = ctx.principal!.seesAll ? more.agent_id : ctx.principal!.userId;
      if (agent) await this.people.giveCenter(ctx, trx, row.id, agent, 'New center');
      await this.audit.write(ctx, { action: 'center.create', entityType: 'center', entityId: row.id, after: { ...input, code: given } }, trx);
      return row;
    });
  }

  async patchCenter(ctx: RequestContext, id: string, input: CenterPatch) {
    const p = ctx.principal!;
    return this.db.transaction().execute(async (trx) => {
      ScopeService.require(await this.scope.centerIds(p, trx), id);
      const before = await trx.selectFrom('centers').select([...CENTER_COLS]).where('id', '=', id).forUpdate().executeTakeFirst();
      if (!before) throw notFound();
      if (input.status === 'inactive' && before.status === 'active') {
        const busy = await sql`
          SELECT 1 FROM loans l JOIN customers c ON c.id = l.customer_id LEFT JOIN groups g ON g.id = l.group_id
           WHERE (c.center_id = ${id} OR g.center_id = ${id}) AND l.status IN ('sanctioned','active')
          UNION ALL
          SELECT 1 FROM loan_applications a JOIN application_members m ON m.application_id = a.id JOIN customers c ON c.id = m.customer_id LEFT JOIN groups g ON g.id = a.group_id
           WHERE (c.center_id = ${id} OR g.center_id = ${id}) AND a.status NOT IN ('draft','rejected','approved') LIMIT 1`.execute(trx);
        if (busy.rows.length) throw conflict('center_in_use');
      }
      await unique(() => trx.updateTable('centers').set({ ...OrganizationService.columns(ctx, input), updated_at: new Date() }).where('id', '=', id).execute());
      if (input.agent_id !== undefined) {
        if (!p.seesAll) throw new AppError(403, 'forbidden', { detail: 'Someone who sees all customers changes the Field Executive of a center' });
        if (!input.agent_id) throw invalid('agent_id', 'Choose a Field Executive');
        await this.people.giveCenter(ctx, trx, id, input.agent_id, 'Field Executive of the center changed');
      }
      // The old pin stays in the audit log when it is moved.
      const { location, ...plain } = input;
      const old = { ...pick(before, plain), ...(location !== undefined ? { location: { latitude: before.latitude, longitude: before.longitude, accuracy_m: before.location_accuracy_m, address: before.location_address, at: before.location_at } } : {}) };
      await this.audit.write(ctx, { action: 'center.update', entityType: 'center', entityId: id, before: old, after: input }, trx);
      return { id };
    });
  }
}

/** The old values of just the fields that a change names. */
function pick(row: object, change: object): Record<string, unknown> {
  return Object.fromEntries(Object.keys(change).filter((k) => k in row).map((k) => [k, (row as Record<string, unknown>)[k]]));
}
