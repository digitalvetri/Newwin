import { Inject, Injectable } from '@nestjs/common';
import { DATABASE, type Database } from '../../db/database';
import type { Principal, RequestContext } from '../../common/access';
import { AuditService } from '../../common/audit.service';
import { AppError, conflict, isUniqueViolation, notFound } from '../../common/errors';
import { decodeOffsetCursor, pageResult } from '../../common/pagination';
import { ScopeService } from '../../common/scope.service';

type BranchInput = { organization_id: string; code: string; name: string; city: string; district?: string; address?: string; phone?: string };
type BranchPatch = { name?: string; city?: string; district?: string | null; address?: string | null; phone?: string | null; status?: 'active' | 'inactive' };
type CenterInput = { branch_id: string; code: string; name: string; meeting_place?: string; meeting_weekday?: number; meeting_time?: string };
type CenterPatch = { name?: string; meeting_place?: string | null; meeting_weekday?: number | null; meeting_time?: string | null; status?: 'active' | 'inactive' };

const BRANCH_COLS = ['id', 'organization_id', 'code', 'name', 'city', 'district', 'address', 'phone', 'status', 'created_at', 'updated_at'] as const;
const CENTER_COLS = ['id', 'branch_id', 'code', 'name', 'meeting_place', 'meeting_weekday', 'meeting_time', 'status', 'created_at', 'updated_at'] as const;

/** Organizations, branches, centers and holidays (§7, §27.6, §27.7, §27.28). */
@Injectable()
export class OrganizationService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly scope: ScopeService,
    private readonly audit: AuditService,
  ) {}

  // ---------- Organizations ----------
  async listOrganizations() {
    return this.db.selectFrom('organizations').selectAll().orderBy('created_at').execute();
  }

  async patchOrganization(ctx: RequestContext, id: string, input: Record<string, unknown> & { entity_type?: string; is_lender?: boolean; reason?: string }) {
    return this.db.transaction().execute(async (trx) => {
      const before = await trx.selectFrom('organizations').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
      if (!before) throw notFound();
      const entityType = input.entity_type ?? before.entity_type;
      const isLender = input.is_lender ?? before.is_lender;
      if (isLender && entityType === 'unconfirmed') throw new AppError(422, 'entity_unconfirmed', { errors: [{ field: 'is_lender', message: 'Confirm the entity type before marking it as the lender (Q-03, Q-11 to Q-15)' }] });
      const { reason, ...fields } = input;
      await trx.updateTable('organizations').set({ ...fields, updated_at: new Date() }).where('id', '=', id).execute();
      await this.audit.write(ctx, { action: 'organization.update', entityType: 'organization', entityId: id, before, after: fields, reason: reason ?? null }, trx);
      return { id };
    });
  }

  // ---------- Branches ----------
  async listBranches(p: Principal, q: { limit: number; cursor?: string; status?: string }) {
    const page = decodeOffsetCursor(q.cursor, q.limit);
    const ids = await this.scope.branchIds(p);
    let base = this.db.selectFrom('branches');
    if (ids !== 'all') base = ids.length ? base.where('id', 'in', ids) : base.where('id', 'is', null);
    if (q.status) base = base.where('status', '=', q.status);
    const total = Number((await base.select((eb) => eb.fn.countAll().as('n')).executeTakeFirstOrThrow()).n);
    const rows = await base.select([...BRANCH_COLS]).orderBy('code').orderBy('id').limit(page.limit).offset(page.offset).execute();
    return pageResult(rows, page, total);
  }

  async getBranch(p: Principal, id: string) {
    ScopeService.require(await this.scope.branchIds(p), id);
    const row = await this.db.selectFrom('branches').select([...BRANCH_COLS]).where('id', '=', id).executeTakeFirst();
    if (!row) throw notFound();
    return row;
  }

  async createBranch(ctx: RequestContext, input: BranchInput) {
    const org = await this.db.selectFrom('organizations').select('id').where('id', '=', input.organization_id).executeTakeFirst();
    if (!org) throw new AppError(422, 'validation_failed', { errors: [{ field: 'organization_id', message: 'Unknown organization' }] });
    return this.db.transaction().execute(async (trx) => {
      try {
        const row = await trx.insertInto('branches').values(input).returning(['id', 'code']).executeTakeFirstOrThrow();
        await this.audit.write(ctx, { action: 'branch.create', entityType: 'branch', entityId: row.id, after: input }, trx);
        return row;
      } catch (err) {
        if (isUniqueViolation(err, 'branches_organization_id_code_key')) throw conflict('code_in_use');
        throw err;
      }
    });
  }

  async patchBranch(ctx: RequestContext, id: string, input: BranchPatch) {
    return this.db.transaction().execute(async (trx) => {
      const before = await trx.selectFrom('branches').select([...BRANCH_COLS]).where('id', '=', id).forUpdate().executeTakeFirst();
      if (!before) throw notFound();
      if (input.status === 'inactive' && before.status === 'active') {
        const loans = await trx.selectFrom('loans').select('id').where('branch_id', '=', id).where('status', 'in', ['sanctioned', 'active']).limit(1).executeTakeFirst();
        const agents = await trx
          .selectFrom('agent_profiles as ap')
          .innerJoin('users as u', 'u.id', 'ap.user_id')
          .select('ap.user_id')
          .where('ap.branch_id', '=', id)
          .where('ap.deactivated_at', 'is', null)
          .where('u.status', '!=', 'deactivated')
          .limit(1)
          .executeTakeFirst();
        if (loans || agents) throw conflict('branch_in_use');
      }
      await trx.updateTable('branches').set({ ...input, updated_at: new Date() }).where('id', '=', id).execute();
      await this.audit.write(ctx, { action: 'branch.update', entityType: 'branch', entityId: id, before, after: input }, trx);
      return { id, status: input.status ?? before.status };
    });
  }

  // ---------- Centers ----------
  async listCenters(p: Principal, q: { limit: number; cursor?: string; branch_id?: string }) {
    const page = decodeOffsetCursor(q.cursor, q.limit);
    const ids = await this.scope.centerIds(p);
    let base = this.db.selectFrom('centers');
    if (ids !== 'all') base = ids.length ? base.where('id', 'in', ids) : base.where('id', 'is', null);
    if (q.branch_id) base = base.where('branch_id', '=', q.branch_id);
    const total = Number((await base.select((eb) => eb.fn.countAll().as('n')).executeTakeFirstOrThrow()).n);
    const rows = await base.select([...CENTER_COLS]).orderBy('code').orderBy('id').limit(page.limit).offset(page.offset).execute();
    return pageResult(rows, page, total);
  }

  async getCenter(p: Principal, id: string) {
    ScopeService.require(await this.scope.centerIds(p), id);
    const row = await this.db.selectFrom('centers').select([...CENTER_COLS]).where('id', '=', id).executeTakeFirst();
    if (!row) throw notFound();
    return row;
  }

  async createCenter(ctx: RequestContext, input: CenterInput) {
    const branch = await this.db.selectFrom('branches').select(['id', 'status']).where('id', '=', input.branch_id).executeTakeFirst();
    if (!branch || branch.status !== 'active') throw new AppError(422, 'validation_failed', { errors: [{ field: 'branch_id', message: 'Choose an active branch' }] });
    return this.db.transaction().execute(async (trx) => {
      try {
        const row = await trx.insertInto('centers').values(input).returning('id').executeTakeFirstOrThrow();
        await this.audit.write(ctx, { action: 'center.create', entityType: 'center', entityId: row.id, after: input }, trx);
        return row;
      } catch (err) {
        if (isUniqueViolation(err, 'centers_branch_id_code_key')) throw conflict('code_in_use');
        throw err;
      }
    });
  }

  async patchCenter(ctx: RequestContext, id: string, input: CenterPatch) {
    return this.db.transaction().execute(async (trx) => {
      const before = await trx.selectFrom('centers').select([...CENTER_COLS]).where('id', '=', id).forUpdate().executeTakeFirst();
      if (!before) throw notFound();
      if (input.status === 'inactive' && before.status === 'active') {
        const groups = await trx.selectFrom('groups').select('id').where('center_id', '=', id).where('status', 'in', ['forming', 'active']).limit(1).executeTakeFirst();
        if (groups) throw conflict('center_in_use');
      }
      await trx.updateTable('centers').set({ ...input, updated_at: new Date() }).where('id', '=', id).execute();
      await this.audit.write(ctx, { action: 'center.update', entityType: 'center', entityId: id, before, after: input }, trx);
      return { id };
    });
  }

  // ---------- Holidays ----------
  async listHolidays(year: number, branchId: string | null) {
    let q = this.db.selectFrom('holidays').select(['id', 'branch_id', 'holiday_date', 'name']).where('holiday_date', '>=', `${year}-01-01`).where('holiday_date', '<=', `${year}-12-31`);
    q = branchId ? q.where('branch_id', '=', branchId) : q.where('branch_id', 'is', null);
    return q.orderBy('holiday_date').execute();
  }

  /** Replaces one year's calendar for one branch (or all branches). Applies to new schedules only. */
  async putHolidays(ctx: RequestContext, year: number, branchId: string | null, dates: { date: string; name: string }[]) {
    const outside = dates.find((d) => !d.date.startsWith(`${year}-`));
    if (outside) throw new AppError(422, 'validation_failed', { errors: [{ field: 'dates', message: `${outside.date} is not in ${year}` }] });
    if (new Set(dates.map((d) => d.date)).size !== dates.length) throw new AppError(422, 'validation_failed', { errors: [{ field: 'dates', message: 'A date appears twice' }] });
    if (branchId && !(await this.db.selectFrom('branches').select('id').where('id', '=', branchId).executeTakeFirst())) {
      throw new AppError(422, 'validation_failed', { errors: [{ field: 'branch_id', message: 'Unknown branch' }] });
    }
    return this.db.transaction().execute(async (trx) => {
      const before = await this.listHolidays(year, branchId);
      let del = trx.deleteFrom('holidays').where('holiday_date', '>=', `${year}-01-01`).where('holiday_date', '<=', `${year}-12-31`);
      del = branchId ? del.where('branch_id', '=', branchId) : del.where('branch_id', 'is', null);
      await del.execute();
      if (dates.length) await trx.insertInto('holidays').values(dates.map((d) => ({ branch_id: branchId, holiday_date: d.date, name: d.name }))).execute();
      await this.audit.write(ctx, { action: 'holidays.replace', entityType: 'holiday_calendar', entityId: `${year}:${branchId ?? 'all'}`, before, after: dates }, trx);
      return { count: dates.length };
    });
  }
}
