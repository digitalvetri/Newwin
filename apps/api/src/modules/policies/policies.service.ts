import { Inject, Injectable } from '@nestjs/common';
import type { policyApproveRequest, policyCreateRequest, policyListQuery, policyPreviewRequest } from '@newwin/contracts';
import { sql } from 'kysely';
import type { z } from 'zod';
import type { Principal, RequestContext } from '../../common/access';
import { AuditService } from '../../common/audit.service';
import { todayIst } from '../../common/dates';
import { AppError, conflict, notFound } from '../../common/errors';
import { decodeOffsetCursor, pageResult } from '../../common/pagination';
import { requireRecentReauth } from '../../common/reauth';
import { CONFIG, type AppConfig } from '../../config/config';
import { DATABASE, type Database } from '../../db/database';
import { FilesService } from '../files/files.service';
import { SettingsService } from '../settings/settings.service';
import { build, loadPolicy, POLICY_COLUMNS, workingCalendar } from '../loans/terms';

/**
 * Interest policies (§18.2, §27.15). A policy is a draft until an admin approves it with the signed
 * company decision and a fresh password check. An approved version never changes (the
 * database refuses it too); a change is a new version, and approving it retires the older one.
 * Existing loans keep the terms frozen at sanction.
 */
@Injectable()
export class PoliciesService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly audit: AuditService,
    private readonly files: FilesService,
    private readonly settings: SettingsService,
  ) {}

  async list(q: z.infer<typeof policyListQuery>) {
    const page = decodeOffsetCursor(q.cursor, q.limit);
    let base = this.db.selectFrom('interest_policies as p');
    if (q.status) base = base.where('p.status', '=', q.status);
    if (q.code) base = base.where('p.code', '=', q.code);
    const total = Number((await base.select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirst())?.n ?? 0);
    const rows = await base
      .leftJoin('users as a', 'a.id', 'p.approved_by')
      .leftJoin('users as c', 'c.id', 'p.created_by')
      .select([...POLICY_COLUMNS.map((c) => `p.${c}` as const), 'p.approval_document_file_id', 'p.created_at', 'a.full_name as approved_by_name', 'c.full_name as created_by_name'])
      .select(sql<boolean>`p.code LIKE 'DUMMY%'`.as('is_dummy'))
      .orderBy('p.code')
      .orderBy('p.version', 'desc')
      .limit(page.limit)
      .offset(page.offset)
      .execute();
    return pageResult(rows, page, total);
  }

  async get(id: string) {
    const p = await this.db
      .selectFrom('interest_policies as p')
      .leftJoin('users as a', 'a.id', 'p.approved_by')
      .select([...POLICY_COLUMNS.map((c) => `p.${c}` as const), 'p.approval_document_file_id', 'p.created_at', 'a.full_name as approved_by_name'])
      .where('p.id', '=', id)
      .executeTakeFirst();
    if (!p) throw notFound();
    return { ...p, is_dummy: p.code.startsWith('DUMMY') };
  }

  async create(ctx: RequestContext, b: z.infer<typeof policyCreateRequest>) {
    return this.db.transaction().execute(async (trx) => {
      await sql`SELECT pg_advisory_xact_lock(hashtext(${`policy:${b.code}`}))`.execute(trx);
      const last = await trx.selectFrom('interest_policies').select(sql<number>`max(version)`.as('v')).where('code', '=', b.code).executeTakeFirst();
      const version = Number(last?.v ?? 0) + 1;
      const row = await trx
        .insertInto('interest_policies')
        .values({
          code: b.code,
          version,
          method: b.method,
          annual_rate_pct: b.annual_rate_pct,
          periods_per_year: b.periods_per_year,
          processing_fee_type: b.processing_fee_type,
          processing_fee_value: b.processing_fee_value ?? '0',
          processing_fee_collection: b.processing_fee_collection,
          allocation_order: b.allocation_order,
          rounding_unit: b.rounding_unit,
          rounding_mode: b.rounding_mode,
          holiday_rule: b.holiday_rule,
          created_by: ctx.principal!.userId,
        })
        .returning(['id', 'code', 'version', 'status'])
        .executeTakeFirstOrThrow();
      await this.audit.write(ctx, { action: 'policy.create', entityType: 'interest_policy', entityId: row.id, after: { ...b, version } }, trx);
      return row;
    });
  }

  async approve(ctx: RequestContext, id: string, b: z.infer<typeof policyApproveRequest>) {
    const p = await loadPolicy(this.db, id);
    if (!p) throw notFound();
    if (p.status !== 'draft') throw conflict('not_draft');
    if (this.config.env === 'production' && p.code.startsWith('DUMMY')) throw new AppError(422, 'dummy_policy');
    await requireRecentReauth(this.db, ctx.principal!);
    // Decision 0016: a signed document is optional. When one is attached it must be visible and scanned.
    if (b.approval_document_file_id) {
      const f = await this.files.visible(ctx.principal!, b.approval_document_file_id);
      if (!f) throw new AppError(422, 'document_required', { errors: [{ field: 'approval_document_file_id', message: 'The attached document was not found' }] });
      if (f.scan_status !== 'clean') throw conflict('file_not_ready');
    }
    return this.db.transaction().execute(async (trx) => {
      const older = await trx.selectFrom('interest_policies').select(['id', 'version']).where('code', '=', p.code).where('status', '=', 'approved').forUpdate().execute();
      for (const o of older) await trx.updateTable('interest_policies').set({ status: 'retired' }).where('id', '=', o.id).execute();
      const done = await trx
        .updateTable('interest_policies')
        .set({ status: 'approved', approved_by: ctx.principal!.userId, approval_document_file_id: b.approval_document_file_id ?? null, effective_from: b.effective_from })
        .where('id', '=', id)
        .where('status', '=', 'draft')
        .returning(['id', 'code', 'version', 'status', 'effective_from'])
        .executeTakeFirst();
      if (!done) throw conflict('not_draft');
      // F-06: products on a version this approval retires follow to the new version, so none is left on without a rate.
      const moved = older.length
        ? await trx.updateTable('loan_products').set({ default_interest_policy_id: id, updated_at: new Date().toISOString() }).where('default_interest_policy_id', 'in', older.map((o) => o.id)).returning(['id', 'code']).execute()
        : [];
      await this.audit.write(
        ctx,
        { action: 'policy.approve', entityType: 'interest_policy', entityId: id, before: { status: 'draft', retired: older.map((o) => o.version) }, after: { status: 'approved', effective_from: b.effective_from, document: b.approval_document_file_id ?? null, products_moved: moved.map((m) => m.code) } },
        trx,
      );
      return done;
    });
  }

  /** §27.15 "Preview a schedule: saves nothing". A draft can be previewed, so it can be checked before approval. */
  async preview(principal: Principal, b: z.infer<typeof policyPreviewRequest>) {
    const p = await loadPolicy(this.db, b.policy_id);
    // Agents may preview only approved policies; drafts are for admins checking them before approval.
    if (!p || (principal.baseRole !== 'ADMIN' && p.status !== 'approved')) throw notFound();
    const calendar = await workingCalendar(this.db, this.settings, null, p.holiday_rule);
    const t = build(p, b.principal, b.tenure_weeks, b.first_due_date, calendar);
    return {
      policy: { id: p.id, code: p.code, version: p.version, status: p.status, is_dummy: p.code.startsWith('DUMMY') },
      interest_total: t.schedule.totalInterest,
      total_payable: t.schedule.totalPayable,
      regular_instalment: t.schedule.regularInstalment,
      processing_fee: t.processingFee,
      amount_received: t.amountReceived,
      effective_annual_rate_pct: t.effectiveAnnualRatePct,
      effective_rate_method_confirmed: false,
      instalments: t.schedule.instalments.map((i) => ({ no: i.number, due_date: i.dueDate, principal: i.principal, interest: i.interest, total: i.total, balance: i.principalLeft })),
    };
  }

  /** Approved and in force today: the only policies a loan may be sanctioned on. */
  static usable(p: { status: string; effective_from: string | null }, today = todayIst()): boolean {
    return p.status === 'approved' && p.effective_from !== null && p.effective_from <= today;
  }
}

