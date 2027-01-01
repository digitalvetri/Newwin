import { Inject, Injectable } from '@nestjs/common';
import { APPLICATION_FIELDS, STAGES, dateWords, type ApplicationStatus, type FieldError, type Stage, type applicationListQuery, type requestCorrectionRequest } from '@newwin/contracts';
import { sql } from 'kysely';
import type { z } from 'zod';
import { minimumAge } from '../../common/age';
import type { Principal, RequestContext } from '../../common/access';
import { AuditService } from '../../common/audit.service';
import { AppError, conflict, notFound } from '../../common/errors';
import { decodeOffsetCursor, likePattern, pageResult, mobileLike } from '../../common/pagination';
import { ScopeService } from '../../common/scope.service';
import { CONFIG, type AppConfig } from '../../config/config';
import { DATABASE, type Database, type Executor } from '../../db/database';
import { periodsOf } from '../loans/terms';
import { SettingsService } from '../settings/settings.service';
import { refusesMock } from '../verifications/shown';
import { evaluate } from './checks';

/** §15.2: every allowed status change, and nothing else. */
export const TRANSITIONS: Record<ApplicationStatus, ApplicationStatus[]> = {
  draft: ['submitted'],
  submitted: ['verification_pending', 'verification_completed'],
  verification_pending: ['verification_completed'],
  verification_completed: ['under_review'],
  under_review: ['correction_required', 'approved', 'rejected'],
  correction_required: ['submitted'],
  approved: [],
  rejected: [],
};

type AppRow = { id: string; status: string; version: number; loan_type: string; group_id: string | null; product_id: string; agent_id: string | null; created_by: string | null };

/** Where an application is and who must act now (C-25), in words. */
export function whoActs(a: { stage: Stage; cgt_on?: unknown; cgt_name?: string | null; grt_on?: unknown; goes_name?: string | null; agent_name?: string | null }): string {
  const day = (v: unknown) => (v ? dateWords(String(v).slice(0, 10)) : 'a day not chosen');
  switch (a.stage) {
    case 'unfinished': return 'Finish the form and press Submit application';
    case 'sent_back': return `${a.agent_name ?? 'The Field Executive'} corrects it and sends it again`;
    case 'cgt_planned': return `${a.cgt_name ?? 'The Field Executive'} holds the CGT on ${day(a.cgt_on)}`;
    case 'grt': return `${a.goes_name ?? 'The Field Executive'} holds the GRT on ${day(a.grt_on)}`;
    case 'checks': return 'A check in Verification must be finished';
    case 'approval': return 'The Admin approves it in Loan Approval';
    case 'payout': return 'The Branch Credit Manager gives the money in Disbursement';
    case 'running': return 'The Branch Credit Manager collects';
    case 'rejected': return 'Nothing more to do';
    case 'closed': return 'Nothing more to do';
  }
}

/**
 * Loan applications (§15, §27.16): reading them, and the review steps of §27.18. They are made and sent by
 * SalesService, from the one form of C-22. Every method checks scope first (404 outside it).
 */
/** C-22, C-23: the server keeps the order. Nothing about a group loan is decided before its CGT and GRT are done. */
export async function afterGrt(db: Executor, applicationId: string): Promise<void> {
  const s = await db.selectFrom('v_application_stage').select('stage').where('application_id', '=', applicationId).executeTakeFirst();
  if (s?.stage === 'cgt_planned' || s?.stage === 'grt') throw conflict('grt_not_done', s.stage === 'grt' ? undefined : 'The CGT and then the GRT of this group come first. Its loans cannot be approved before that');
}

@Injectable()
export class ApplicationsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly scope: ScopeService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  private assertTransition(from: string, to: ApplicationStatus) {
    if (!TRANSITIONS[from as ApplicationStatus]?.includes(to)) throw new AppError(409, 'invalid_transition', { detail: `An application cannot go from ${from} to ${to}` });
  }

  private async locked(principal: Principal, id: string, trx: Executor): Promise<AppRow> {
    if (!(await this.scope.applicationVisible(principal, id, trx))) throw notFound();
    return trx
      .selectFrom('loan_applications')
      .select(['id', 'status', 'version', 'loan_type', 'group_id', 'product_id', 'agent_id', 'created_by'])
      .where('id', '=', id)
      .forUpdate()
      .executeTakeFirstOrThrow();
  }

  // ---------- List and detail ----------

  async list(principal: Principal, q: z.infer<typeof applicationListQuery>) {
    const page = decodeOffsetCursor(q.cursor, q.limit);
    const scope = this.scope.of(principal);
    let base = this.db
      .selectFrom('loan_applications as a')
      .innerJoin('loan_products as p', 'p.id', 'a.product_id')
      .innerJoin('v_application_stage as st', 'st.application_id', 'a.id')
      .leftJoin('groups as g', 'g.id', 'a.group_id')
      .leftJoin('users as gu', 'gu.id', 'g.grt_by')
      .leftJoin('users as u', 'u.id', 'a.agent_id');
    // What is still being typed is under "unfinished" in Sales, not in this list.
    base = base.where('a.status', '!=', 'draft');
    if (!scope.all) base = base.where('a.id', 'in', sql<string>`(SELECT id FROM (${this.scope.applicationsOf(scope)}) s)`);
    if (q.stage) base = base.where('st.stage', '=', q.stage);
    if (q.q) {
      const like = likePattern(q.q);
      base = base.where(sql<boolean>`(a.application_no ILIKE ${like} OR g.name ILIKE ${like} OR g.group_code ILIKE ${like} OR EXISTS (SELECT 1 FROM application_members m JOIN customers c ON c.id = m.customer_id WHERE m.application_id = a.id AND m.member_status <> 'removed' AND (c.full_name ILIKE ${like} OR c.customer_code ILIKE ${like} OR c.primary_mobile LIKE ${mobileLike(principal, q.q)})))`);
    }
    if (q.agent_id) base = base.where('a.agent_id', '=', q.agent_id);
    if (q.status) base = base.where('a.status', '=', q.status);
    if (q.loan_type) base = base.where('a.loan_type', '=', q.loan_type);
    if (q.branch_id) base = base.where('a.branch_id', '=', q.branch_id);
    if (q.center_id) base = base.where('a.center_id', '=', q.center_id);
    if (q.from) base = base.where(sql<boolean>`(a.created_at AT TIME ZONE 'Asia/Kolkata')::date >= ${q.from}::date`);
    if (q.to) base = base.where(sql<boolean>`(a.created_at AT TIME ZONE 'Asia/Kolkata')::date <= ${q.to}::date`);
    const total = Number((await base.select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirst())?.n ?? 0);
    const rows = await base
      .select([
        'a.id',
        'a.application_no',
        'a.loan_type',
        'a.requested_total',
        'a.tenure_weeks',
        periodsOf.as('periods_per_year'),
        'a.status',
        'a.created_at',
        'a.updated_at',
        'a.submitted_at',
        'p.name as product_name',
        'g.name as group_name',
        'g.group_code',
        'g.cgt_on',
        'g.cgt_name',
        'g.grt_on',
        'gu.full_name as goes_name',
        'u.full_name as agent_name',
        sql<Stage>`st.stage`.as('stage'),
        sql<string | null>`(SELECT c.full_name FROM application_members m JOIN customers c ON c.id = m.customer_id WHERE m.application_id = a.id AND m.member_status <> 'removed' ORDER BY m.member_application_no LIMIT 1)`.as('first_borrower'),
        sql<number>`(SELECT count(*)::int FROM application_members m WHERE m.application_id = a.id AND m.member_status <> 'removed')`.as('members'),
      ])
      .orderBy('a.updated_at', 'desc')
      .orderBy('a.id')
      .limit(page.limit)
      .offset(page.offset)
      .execute();
    return pageResult(rows.map((r) => ({ ...r, stage_words: STAGES[r.stage], who_acts: whoActs(r) })), page, total);
  }

  async get(principal: Principal, id: string) {
    if (!(await this.scope.applicationVisible(principal, id))) throw notFound();
    const a = await this.db
      .selectFrom('loan_applications as a')
      .innerJoin('loan_products as p', 'p.id', 'a.product_id')
      .innerJoin('branches as b', 'b.id', 'a.branch_id')
      .leftJoin('centers as ct', 'ct.id', 'a.center_id')
      .leftJoin('groups as g', 'g.id', 'a.group_id')
      .leftJoin('users as u', 'u.id', 'a.agent_id')
      .leftJoin('users as cr', 'cr.id', 'a.created_by')
      .leftJoin('users as gu', 'gu.id', 'g.grt_by')
      .leftJoin('businesses as bz', 'bz.id', 'a.business_id')
      .leftJoin('sales_drafts as sd', 'sd.application_id', 'a.id')
      .innerJoin('v_application_stage as st', 'st.application_id', 'a.id')
      .selectAll('a')
      .select(['g.cgt_on', 'g.cgt_time', 'g.cgt_name', 'g.cgt_done_at', 'g.grt_on', 'g.grt_time', 'g.grt_done_at', 'g.before_grt', 'g.photo_file_id as group_photo_file_id', 'gu.full_name as goes_name', 'bz.name as business_name', 'sd.id as sale_id', 'sd.status as sale_status', sql<Stage>`st.stage`.as('stage')])
      .select(['p.name as product_name', 'p.code as product_code', 'b.name as branch_name', 'ct.name as center_name', 'g.name as group_name', 'g.group_code', 'u.full_name as agent_name', 'cr.full_name as created_by_name', periodsOf.as('periods_per_year')])
      .where('a.id', '=', id)
      .executeTakeFirstOrThrow();
    const ev = await evaluate(this.db, id, { minimumMembers: await this.settings.get<number>('group_minimum_members'), minimumAge: await minimumAge(this.settings), refuseMock: refusesMock(this.config) });
    const items = await this.db
      .selectFrom('application_correction_items')
      .select(['id', 'field', 'application_member_id', 'requested_at', 'resolved_at'])
      .where('application_id', '=', id)
      .orderBy('requested_at', 'desc')
      .execute();
    const lastReturn = await this.db.selectFrom('approval_history').select(['reason', 'acted_at']).where('application_id', '=', id).where('action', '=', 'correction_requested').orderBy('id', 'desc').executeTakeFirst();
    return {
      ...a,
      members: ev.members,
      missing: ev.errors,
      warnings: ev.warnings,
      correction: { reason: lastReturn?.reason ?? null, requested_at: lastReturn?.acted_at ?? null, items },
      stage_words: STAGES[a.stage],
      who_acts: whoActs(a),
    };
  }

  async history(principal: Principal, id: string) {
    if (!(await this.scope.applicationVisible(principal, id))) throw notFound();
    const rows = await this.db
      .selectFrom('approval_history as h')
      .innerJoin('users as u', 'u.id', 'h.actor_id')
      .select(['h.action', 'h.from_status', 'h.to_status', 'h.reason', 'h.acted_at', 'u.full_name as actor'])
      .where('h.application_id', '=', id)
      .orderBy('h.id')
      .execute();
    return { data: rows, meta: { next_cursor: null, total: rows.length } };
  }

  /**
   * §15.2 "Verification Pending → Verification Completed, automatic": called after a check on any
   * of these customers ends.
   */
  async refreshVerificationState(trx: Executor, customerIds: string[]) {
    if (!customerIds.length) return;
    const apps = await trx
      .selectFrom('loan_applications as a')
      .select(['a.id', 'a.status'])
      .where('a.status', '=', 'verification_pending')
      .where('a.id', 'in', (eb) => eb.selectFrom('application_members').select('application_id').where('customer_id', 'in', customerIds).where('member_status', '!=', 'removed'))
      .forUpdate()
      .execute();
    for (const app of apps) {
      const ev = await evaluate(trx, app.id, { minimumMembers: null, minimumAge: null, refuseMock: refusesMock(this.config) });
      if (!ev.verificationsDone) continue;
      this.assertTransition(app.status, 'verification_completed');
      await trx.updateTable('loan_applications').set({ status: 'verification_completed', version: sql<number>`version + 1`, updated_at: new Date() }).where('id', '=', app.id).execute();
      await this.audit.write(null, { action: 'application.verification_completed', entityType: 'application', entityId: app.id, before: { status: app.status }, after: { status: 'verification_completed' } }, trx);
    }
  }

  // ---------- Review steps brought forward from §27.18 (decision 0003) ----------

  async startReview(ctx: RequestContext, id: string, version: number) {
    return this.db.transaction().execute(async (trx) => {
      const a = await this.locked(ctx.principal!, id, trx);
      if (a.version !== version) throw conflict('version_conflict');
      this.assertTransition(a.status, 'under_review');
      await afterGrt(trx, id);
      const existing = await trx.selectFrom('approvals').select('id').where('application_id', '=', id).executeTakeFirst();
      if (existing) await trx.updateTable('approvals').set({ assigned_to: ctx.principal!.userId }).where('id', '=', existing.id).execute();
      else await trx.insertInto('approvals').values({ application_id: id, assigned_to: ctx.principal!.userId }).execute();
      const after = await trx.updateTable('loan_applications').set({ status: 'under_review', version: a.version + 1, updated_at: new Date() }).where('id', '=', id).returning(['id', 'status', 'version']).executeTakeFirstOrThrow();
      await trx.insertInto('approval_history').values({ application_id: id, action: 'review_started', from_status: a.status, to_status: 'under_review', actor_id: ctx.principal!.userId }).execute();
      await this.audit.write(ctx, { action: 'application.review_start', entityType: 'application', entityId: id, before: { status: a.status }, after: { status: 'under_review' } }, trx);
      return after;
    });
  }

  async requestCorrection(ctx: RequestContext, id: string, b: z.infer<typeof requestCorrectionRequest>) {
    if (!b.reason.trim() || !b.items.length) throw new AppError(422, 'reason_required');
    if (/\b\d{4}[ -]?\d{4}[ -]?\d{4}\b/.test(b.reason)) throw new AppError(422, 'full_aadhaar_refused');
    return this.db.transaction().execute(async (trx) => {
      const a = await this.locked(ctx.principal!, id, trx);
      if (a.version !== b.version) throw conflict('version_conflict');
      this.assertTransition(a.status, 'correction_required');
      const members = await trx.selectFrom('application_members').select('id').where('application_id', '=', id).where('member_status', '!=', 'removed').execute();
      const errors: FieldError[] = [];
      for (const [i, item] of b.items.entries()) {
        const isApp = (APPLICATION_FIELDS as readonly string[]).includes(item.field);
        if (isApp && item.member_id) errors.push({ field: `items[${i}].member_id`, message: 'This item belongs to the application, not one member' });
        if (!isApp && !item.member_id) errors.push({ field: `items[${i}].member_id`, message: 'Choose the member this item is about' });
        if (item.member_id && !members.some((m) => m.id === item.member_id)) errors.push({ field: `items[${i}].member_id`, message: 'Not a borrower on this application' });
      }
      if (errors.length) throw new AppError(422, 'validation_failed', { errors });
      await trx
        .insertInto('application_correction_items')
        .values(b.items.map((item) => ({ application_id: id, application_member_id: item.member_id ?? null, field: item.field, requested_by: ctx.principal!.userId })))
        .execute();
      // The same one page opens again with what was sent, and only what is named here can be changed.
      const typed = { data: sql<string>`sale_data(${id}::uuid, NULL)`, status: 'open', updated_at: new Date() };
      const draft = await trx.updateTable('sales_drafts').set({ ...typed, version: sql<number>`version + 1` }).where('application_id', '=', id).executeTakeFirst();
      if (!Number(draft.numUpdatedRows)) {
        const code = a.group_id ? (await trx.selectFrom('groups').select('group_code').where('id', '=', a.group_id).executeTakeFirstOrThrow()).group_code : null;
        await trx.insertInto('sales_drafts').values({ ...typed, kind: a.loan_type, group_code: code, group_id: a.group_id, application_id: id, created_by: a.agent_id ?? a.created_by ?? ctx.principal!.userId }).execute();
      }
      const after = await trx.updateTable('loan_applications').set({ status: 'correction_required', version: a.version + 1, updated_at: new Date() }).where('id', '=', id).returning(['id', 'status', 'version']).executeTakeFirstOrThrow();
      await trx.insertInto('approval_history').values({ application_id: id, action: 'correction_requested', from_status: a.status, to_status: 'correction_required', reason: b.reason, actor_id: ctx.principal!.userId }).execute();
      await this.audit.write(ctx, { action: 'application.correction_request', entityType: 'application', entityId: id, after: { items: b.items }, reason: b.reason }, trx);
      return after;
    });
  }
}
