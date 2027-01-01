import { Inject, Injectable } from '@nestjs/common';
import { type FieldError, type approvalQueueQuery, type approvePreviewRequest, type approveRequest, counted, payWay, type rejectRequest, rupees } from '@newwin/contracts';
import Decimal from 'decimal.js';
import { sql } from 'kysely';
import type { z } from 'zod';
import type { Principal, RequestContext } from '../../common/access';
import { AuditService } from '../../common/audit.service';
import { todayIst } from '../../common/dates';
import { crmLoans, monthlyTotal, type CrmLoan } from '../loans/obligations';
import { loanPeople, whyNotDecide } from '../loans/people';
import { AppError, conflict, notFound } from '../../common/errors';
import { nextYearlyNumber } from '../../common/numbers';
import { decodeOffsetCursor, pageResult } from '../../common/pagination';
import { ScopeService } from '../../common/scope.service';
import { CONFIG, type AppConfig } from '../../config/config';
import { DATABASE, type Database, type Executor } from '../../db/database';
import { DocumentsService } from '../documents/documents.service';
import { build, loadPolicy, periodsOf, workingCalendar, type PolicyRow } from '../loans/terms';
import { CreditBureauService } from '../credit/credit-bureau.service';
import type { Repayment } from '../people/repayment';
import { RepaymentService } from '../people/repayment.service';
import { termsIssue } from '../products/products.service';
import { SettingsService } from '../settings/settings.service';
import { isMockResult, refusesMock, shownAs } from '../verifications/shown';
import { minimumAge } from '../../common/age';
import { reopened } from './checks';
import { afterGrt } from './applications.service';
import { meetingPlace } from '../groups/groups.service';

const AADHAAR_RE = /\b\d{4}[ -]?\d{4}[ -]?\d{4}\b/;
const REVIEWABLE = ['verification_completed', 'under_review'] as const;

/** A customer's loans in this CRM, leaving out the one this application itself became. */
const others = (loans: CrmLoan[], customerId: string, memberId: string) => loans.filter((l) => l.customer_id === customerId && l.application_member_id !== memberId);

export interface Warning {
  code: string;
  message: string;
  member_id?: string;
}

/**
 * The approval workspace and decisions (§16, §27.18). Sanctioning creates loan accounts with
 * frozen terms but moves no money: principal outstanding stays ₹0.00 until a disbursement
 * succeeds (§16.5). Warnings inform; none of them blocks (§16.3), because which should block is a
 * company decision (Q-28, Q-55).
 */
@Injectable()
export class ApprovalsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly scope: ScopeService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly documents: DocumentsService,
    private readonly repayment: RepaymentService,
    private readonly credit: CreditBureauService,
  ) {}

  /** Can this borrower repay, this loan included (C-05). Advice: the app never refuses anyone by itself. */
  private async advice(db: Executor, branchId: string, policy: PolicyRow | null, weeks: number, m: { id: string; customer_id: string; amount: string }): Promise<Repayment> {
    const who = { kind: 'customer' as const, id: m.customer_id };
    if (!policy) return this.repayment.of(who, null, db);
    const t = build(policy, m.amount, weeks, todayIst(), await workingCalendar(db, this.settings, branchId, policy.holiday_rule));
    const monthly = new Decimal(t.schedule.regularInstalment).mul(policy.periods_per_year).div(12).toFixed(2);
    return this.repayment.of(who, { monthly, memberId: m.id }, db);
  }

  /** The application's own copy of the terms; one sent before that was kept, or a draft, has the product's. */
  private async termsOf(db: Executor, a: { interest_policy_id: string | null; default_interest_policy_id: string | null }): Promise<PolicyRow | null> {
    const id = a.interest_policy_id ?? a.default_interest_policy_id;
    return id ? loadPolicy(db, id) : null;
  }

  /** What each borrower would pay on these terms, with the money given today. */
  private async costs(policy: PolicyRow | null, branchId: string, wanted: { application_member_id: string; tenure_weeks: number; amount: string }[]) {
    if (!policy || termsIssue(policy, this.config.env)) return [];
    const calendar = await workingCalendar(this.db, this.settings, branchId, policy.holiday_rule);
    return wanted.map((m) => {
      const amount = new Decimal(m.amount).toFixed(2);
      const t = build(policy, amount, m.tenure_weeks, todayIst(), calendar);
      return {
        application_member_id: m.application_member_id, tenure_weeks: m.tenure_weeks, amount, each: t.schedule.regularInstalment, last: t.schedule.instalments.at(-1)!.total, interest: t.schedule.totalInterest, total: t.schedule.totalPayable,
        processing_charge: t.processingFee, document_charge: new Decimal(policy.document_charge).toFixed(2), effective_annual_rate_pct: t.effectiveAnnualRatePct,
      };
    });
  }

  /** The same, for the amounts and numbers of payments the approver is about to allow. Saves nothing. */
  async preview(ctx: RequestContext, id: string, b: z.infer<typeof approvePreviewRequest>) {
    if (!(await this.scope.applicationVisible(ctx.principal!, id))) throw notFound();
    const a = await this.db.selectFrom('loan_applications as a').innerJoin('loan_products as p', 'p.id', 'a.product_id').select(['a.branch_id', 'a.interest_policy_id', 'p.default_interest_policy_id']).where('a.id', '=', id).executeTakeFirst();
    if (!a) throw notFound();
    return this.costs(await this.termsOf(this.db, a), a.branch_id, b.members);
  }

  // ---------- Queue ----------

  async queue(principal: Principal, q: z.infer<typeof approvalQueueQuery>) {
    const page = decodeOffsetCursor(q.cursor, q.limit);
    let base = this.db
      .selectFrom('loan_applications as a')
      .innerJoin('loan_products as p', 'p.id', 'a.product_id')
      .leftJoin('groups as g', 'g.id', 'a.group_id')
      .leftJoin('users as u', 'u.id', 'a.agent_id')
      // C-22, C-23: a group comes here by itself when its CGT and GRT are done.
      .innerJoin('v_application_stage as st', 'st.application_id', 'a.id')
      .where('st.stage', '=', 'approval')
      .where('a.status', 'in', q.status ? [q.status] : [...REVIEWABLE]);
    const scope = this.scope.of(principal);
    if (!scope.all) base = base.where('a.id', 'in', sql<string>`(SELECT id FROM (${this.scope.applicationsOf(scope)}) s)`);
    if (q.branch_id) base = base.where('a.branch_id', '=', q.branch_id);
    if (q.loan_type) base = base.where('a.loan_type', '=', q.loan_type);
    const total = Number((await base.select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirst())?.n ?? 0);
    const rows = await base
      .select([
        'a.id as application_id',
        'a.application_no',
        'a.loan_type',
        'a.status',
        'a.requested_total',
        'a.tenure_weeks',
        periodsOf.as('periods_per_year'),
        'a.submitted_at',
        'p.name as product_name',
        'g.name as group_name',
        'g.group_code',
        'u.full_name as agent_name',
        sql<number>`GREATEST(0, business_today() - (a.submitted_at AT TIME ZONE 'Asia/Kolkata')::date)`.as('waiting_days'),
        sql<number>`(SELECT count(*)::int FROM application_members m WHERE m.application_id = a.id AND m.member_status <> 'removed')`.as('members'),
        sql<string | null>`(SELECT c.full_name FROM application_members m JOIN customers c ON c.id = m.customer_id WHERE m.application_id = a.id AND m.member_status <> 'removed' ORDER BY m.member_application_no LIMIT 1)`.as('first_borrower'),
      ])
      .orderBy('a.submitted_at')
      .orderBy('a.id')
      .limit(page.limit)
      .offset(page.offset)
      .execute();
    const data = [];
    for (const r of rows) data.push({ ...r, warnings: [...new Set((await this.warnings(this.db, r.application_id, principal, null)).map((w) => w.code))] });
    return pageResult(data, page, total);
  }

  // ---------- Workspace ----------

  /**
   * §16.1 panels in one read: header, borrowers with their records, income and obligation ratio,
   * every check with its method and mock label, history and warnings. Proposed terms come from
   * POST /policies/preview as the admin picks a policy and duration.
   */
  async workspace(ctx: RequestContext, id: string) {
    const principal = ctx.principal!;
    if (!(await this.scope.applicationVisible(principal, id))) throw notFound();
    const a = await this.db
      .selectFrom('loan_applications as a')
      .innerJoin('loan_products as p', 'p.id', 'a.product_id')
      .leftJoin('users as u', 'u.id', 'a.agent_id')
      .innerJoin('branches as b', 'b.id', 'a.branch_id')
      .leftJoin('groups as g', 'g.id', 'a.group_id')
      .leftJoin('approvals as ap', 'ap.application_id', 'a.id')
      .leftJoin('users as d', 'd.id', 'ap.decided_by')
      .select([
        'a.id',
        'a.application_no',
        'a.loan_type',
        'a.status',
        'a.requested_total',
        'a.tenure_weeks',
        'a.purpose',
        'a.submitted_at',
        'a.decided_at',
        'a.version',
        'a.branch_id',
        'a.product_id',
        'a.group_id',
        'p.name as product_name',
        'p.code as product_code',
        'p.default_interest_policy_id',
        'a.interest_policy_id',
        'u.full_name as agent_name',
        'b.name as branch_name',
        'g.name as group_name',
        'g.group_code',
        'ap.decision',
        'ap.sanctioned_total',
        'ap.sanctioned_tenure_weeks',
        'ap.remarks',
        'd.full_name as decided_by_name',
        sql<number>`GREATEST(0, business_today() - (a.submitted_at AT TIME ZONE 'Asia/Kolkata')::date)`.as('waiting_days'),
      ])
      .where('a.id', '=', id)
      .executeTakeFirst();
    if (!a) throw notFound();
    const members = await this.db
      .selectFrom('application_members as m')
      .innerJoin('customers as c', 'c.id', 'm.customer_id')
      .leftJoin('income_assessments as ia', 'ia.id', 'm.income_assessment_id')
      .leftJoin('loans as l', 'l.application_member_id', 'm.id')
      .select([
        'm.id as application_member_id',
        'm.member_application_no',
        'm.requested_amount',
        'm.tenure_weeks',
        'm.purpose',
        'm.sanctioned_amount',
        'm.sanctioned_tenure_weeks',
        'm.member_status',
        'm.cycle_type',
        'm.repayment_check',
        'c.id as customer_id',
        'c.customer_code',
        'c.full_name',
        'c.date_of_birth',
        'c.photo_file_id',
        'ia.household_monthly_income',
        'ia.household_annual_income',
        'ia.existing_monthly_obligations',
        'ia.family_size',
        'ia.earning_members',
        'l.id as loan_id',
        'l.loan_no',
        'l.status as loan_status',
        sql<number>`(SELECT count(*)::int FROM loans x WHERE x.customer_id = c.id AND x.application_member_id <> m.id)`.as('other_loans'),
        sql<number>`(SELECT count(*)::int FROM loans x WHERE x.customer_id = c.id AND x.status = 'closed')`.as('closed_loans'),
      ])
      .where('m.application_id', '=', id)
      .where('m.member_status', '!=', 'removed')
      .orderBy('m.member_application_no')
      .execute();
    // Each borrower's checks, newest first (latest() keeps the first of each type). §8.7: mock results are flagged.
    const customerIds = members.map((m) => m.customer_id);
    const checks = customerIds.length
      ? await this.db
          .selectFrom('verifications as v')
          .select([
            'v.id',
            'v.customer_id',
            'v.verification_type',
            'v.status',
            'v.method',
            'v.reviewed_by',
            'v.valid_until',
            'v.updated_at',
            isMockResult('v.id').as('is_mock'),
          ])
          .where('v.customer_id', 'in', customerIds)
          .orderBy('v.created_at', 'desc')
          .execute()
      : [];
    const history = await this.db
      .selectFrom('approval_history as h')
      .innerJoin('users as u', 'u.id', 'h.actor_id')
      .select(['h.action', 'h.from_status', 'h.to_status', 'h.reason', 'h.acted_at', 'h.application_member_id', 'u.full_name as actor'])
      .where('h.application_id', '=', id)
      .orderBy('h.id')
      .execute();
    const tenures = await this.db
      .selectFrom('loan_product_options')
      .select('value')
      .where('product_id', '=', a.product_id)
      .where('option_set', '=', 'product')
      .where('option_type', '=', 'tenure_weeks')
      .where('is_active', '=', true)
      .execute();
    const latest = (customerId: string) => {
      const seen = new Map<string, (typeof checks)[number]>();
      for (const c of checks.filter((x) => x.customer_id === customerId)) if (!seen.has(c.verification_type)) seen.set(c.verification_type, c);
      return [...seen.values()];
    };
    const ratioLimit = await this.settings.getOrNull<number>('obligation_ratio_limit_pct');
    const own = await crmLoans(this.db, customerIds);
    const obligations = (m: { customer_id: string; application_member_id: string; existing_monthly_obligations: string | null }) => {
      const crm = monthlyTotal(others(own, m.customer_id, m.application_member_id));
      return { crm_monthly_obligations: crm.toFixed(2), total_monthly_obligations: crm.plus(m.existing_monthly_obligations ?? 0).toFixed(2) };
    };
    // The advice shown is for the terms asked for; a decided loan keeps the advice its approver saw.
    const policy = await this.termsOf(this.db, a);
    const loans = await this.costs(policy, a.branch_id, members.map((m) => ({ application_member_id: m.application_member_id, tenure_weeks: m.sanctioned_tenure_weeks ?? m.tenure_weeks, amount: m.sanctioned_amount ?? m.requested_amount })));
    const checked = new Map<string, { repayment: unknown; credit: unknown }>();
    if (principal.permissions.has('verification.read')) {
      for (const m of members) {
        checked.set(m.application_member_id, {
          repayment: m.repayment_check ?? (await this.advice(this.db, a.branch_id, policy, m.tenure_weeks, { id: m.application_member_id, customer_id: m.customer_id, amount: m.requested_amount })),
          credit: await this.credit.overview(ctx, { kind: 'customer', id: m.customer_id }),
        });
      }
    }
    const { stage } = await this.db.selectFrom('v_application_stage').select('stage').where('application_id', '=', id).executeTakeFirstOrThrow();
    const early = stage === 'cgt_planned' ? 'The CGT and then the GRT of this group come first' : stage === 'grt' ? 'The GRT of this group comes first' : null;
    return {
      ...a,
      stage,
      group: a.group_id ? await this.groupOf(a.group_id) : null,
      members: members.map(({ repayment_check: _saved, ...m }) => ({
        ...m,
        repayment: checked.get(m.application_member_id)?.repayment ?? null,
        credit: checked.get(m.application_member_id)?.credit ?? null,
        ...obligations(m),
        monthly_household_income: m.household_monthly_income ?? (m.household_annual_income ? new Decimal(m.household_annual_income).div(12).toFixed(2) : null),
        checks: latest(m.customer_id).map(({ reviewed_by, ...c }) => ({ ...c, shown: shownAs({ status: c.status, reviewed_by, is_mock: c.is_mock }) })),
      })),
      history,
      warnings: await this.warnings(this.db, id, principal, null),
      /** C-14: the product's own terms, as they were when the application was sent. The approver cannot change them. */
      terms: policy && { annual_rate_pct: new Decimal(policy.annual_rate_pct).toString(), way: payWay(policy.periods_per_year), is_dummy: policy.code.startsWith('DUMMY'), issue: termsIssue(policy, this.config.env) },
      loans,
      tenure_options: tenures.map((t) => Number(t.value)).sort((x, y) => x - y),
      obligation_ratio_limit_pct: ratioLimit,
      cannot_decide: (REVIEWABLE as readonly string[]).includes(a.status) ? early ?? whyNotDecide(await loanPeople(this.db, id), principal.userId) : null,
    };
  }

  /** What the approver sees of a group (C-19, C-23): photo, leaders, CGT and GRT, who was there, and the pins that are missing. */
  private async groupOf(groupId: string) {
    const g = await this.db
      .selectFrom('groups as g')
      .innerJoin('centers as ct', 'ct.id', 'g.center_id')
      .leftJoin('users as gb', 'gb.id', 'g.grt_by')
      .leftJoin('users as cd', 'cd.id', 'g.cgt_done_by')
      .leftJoin('users as gd', 'gd.id', 'g.grt_done_by')
      .select([
        'g.id', 'g.group_code', 'g.name', 'g.formed_on', 'g.photo_file_id', 'g.before_grt', 'g.cgt_on', 'g.cgt_name', 'g.cgt_done_at', 'cd.full_name as cgt_done_by', 'g.grt_on', 'g.grt_done_at', 'gb.full_name as grt_by', 'gd.full_name as grt_done_by', 'g.grt_notes', 'g.grt_photo_file_id', 'ct.name as center_name',
        sql<string | null>`(SELECT c.full_name FROM group_leaders l JOIN group_members gm ON gm.id = l.group_member_id JOIN customers c ON c.id = gm.customer_id WHERE l.group_id = g.id AND l.effective_to IS NULL)`.as('leader'),
        sql<string | null>`(SELECT c.full_name FROM center_leaders l JOIN customers c ON c.id = l.customer_id WHERE l.center_id = g.center_id AND l.effective_to IS NULL)`.as('center_leader'),
      ])
      .where('g.id', '=', groupId)
      .executeTakeFirstOrThrow();
    const houses = await this.db
      .selectFrom('group_members as m')
      .leftJoin('house_pins as h', (j) => j.onRef('h.customer_id', '=', 'm.customer_id').on('h.is_current', '=', true))
      .leftJoin('grt_members as v', (j) => j.onRef('v.customer_id', '=', 'm.customer_id').on('v.group_id', '=', groupId))
      .select(['m.customer_id', 'h.latitude', 'h.longitude', 'v.no_pin_reason', sql<boolean>`coalesce(v.came, false)`.as('came')])
      .where('m.group_id', '=', groupId)
      .where('m.left_on', 'is', null)
      .execute();
    return { ...g, houses, meeting: await meetingPlace(this.db, groupId) };
  }

  /**
   * §16.3. With a policy and duration, the obligation ratio uses the proposed instalment for each
   * borrower: (existing monthly obligations + active loans in this CRM + instalment × periods ÷ 12)
   * ÷ monthly household income.
   */
  async warnings(db: Executor, appId: string, principal: Principal, proposal: { policy: PolicyRow; loans: Map<string, { amount: string; weeks: number }> } | null): Promise<Warning[]> {
    const out: Warning[] = [];
    const app = await db.selectFrom('loan_applications as a').innerJoin('loan_products as p', 'p.id', 'a.product_id').select(['a.id', 'a.branch_id', 'a.status']).where('a.id', '=', appId).executeTakeFirstOrThrow();
    const members = await db
      .selectFrom('application_members as m')
      .innerJoin('customers as c', 'c.id', 'm.customer_id')
      .leftJoin('income_assessments as ia', 'ia.id', 'm.income_assessment_id')
      .select(['m.id', 'm.customer_id', 'm.requested_amount', 'c.full_name', 'ia.household_annual_income', 'ia.existing_monthly_obligations'])
      .where('m.application_id', '=', appId)
      .where('m.member_status', '!=', 'removed')
      .execute();
    if (['verification_completed', 'under_review'].includes(app.status)) {
      for (const e of await this.reopened(db, appId)) out.push({ code: 'check_reopened', message: `Cannot be approved yet. ${e.message}`, member_id: e.member_id });
    }
    const own = await crmLoans(db, members.map((m) => m.customer_id));
    // A6 R-03: lateness first, because it matters most to the decision.
    for (const m of members) {
      for (const l of others(own, m.customer_id, m.id)) {
        if (l.days_overdue > 0) out.push({ code: 'overdue', message: `${m.full_name} is ${counted(l.days_overdue, 'day')} late on loan ${l.loan_no}: ${rupees(l.overdue_amount)} unpaid`, member_id: m.id });
      }
    }
    for (const m of members) {
      for (const l of others(own, m.customer_id, m.id)) out.push({ code: 'existing_loan', message: `${m.full_name} already has loan ${l.loan_no} (${l.status === 'active' ? `${rupees(l.monthly)} a month` : 'approved, money not given yet'})`, member_id: m.id });
    }
    // Ratio: only when a proposal is known; the limit only when the company has set one (Q-28).
    const limit = await this.settings.getOrNull<number>('obligation_ratio_limit_pct');
    if (proposal && limit !== null) {
      for (const m of members) {
        const asked = proposal.loans.get(m.id);
        if (!asked || !m.household_annual_income || new Decimal(m.household_annual_income).isZero()) continue;
        const cal = await workingCalendar(db, this.settings, app.branch_id, proposal.policy.holiday_rule);
        const t = build(proposal.policy, asked.amount, asked.weeks, todayIst(), cal);
        const monthly = new Decimal(t.schedule.regularInstalment).mul(proposal.policy.periods_per_year).div(12);
        const ratio = new Decimal(m.existing_monthly_obligations ?? 0).plus(monthlyTotal(others(own, m.customer_id, m.id))).plus(monthly).div(new Decimal(m.household_annual_income).div(12)).mul(100);
        if (ratio.gt(limit)) out.push({ code: 'obligation_ratio_high', message: `${m.full_name}: obligation ratio ${ratio.toFixed(1)}% is above ${limit}%`, member_id: m.id });
      }
    }
    // Two borrowers at one address (§16.3): same door, street and PIN on their current present address.
    const addresses = await db
      .selectFrom('customer_addresses')
      .select(['customer_id', sql<string>`lower(coalesce(door_number,'') || '|' || coalesce(street,'') || '|' || pin_code)`.as('k')])
      .where('customer_id', 'in', members.length ? members.map((m) => m.customer_id) : ['00000000-0000-0000-0000-000000000000'])
      .where('address_type', '=', 'present')
      .where('is_current', '=', true)
      .execute();
    const byKey = new Map<string, string[]>();
    for (const r of addresses) byKey.set(r.k, [...(byKey.get(r.k) ?? []), r.customer_id]);
    for (const ids of byKey.values()) {
      if (ids.length > 1) out.push({ code: 'shared_address', message: `${ids.length} borrowers give the same address: ${members.filter((m) => ids.includes(m.customer_id)).map((m) => m.full_name).join(', ')}` });
    }
    const mine = whyNotDecide(await loanPeople(db, appId), principal.userId);
    if (mine) out.push({ code: 'own_application', message: mine });
    return out;
  }

  private async reopened(db: Executor, id: string) {
    return reopened(db, id, { minimumAge: await minimumAge(this.settings, db), refuseMock: refusesMock(this.config) });
  }

  // ---------- Decisions ----------

  private async locked(ctx: RequestContext, trx: Executor, id: string) {
    if (!(await this.scope.applicationVisible(ctx.principal!, id, trx))) throw notFound();
    const a = await trx
      .selectFrom('loan_applications')
      .select(['id', 'application_no', 'status', 'version', 'loan_type', 'group_id', 'business_id', 'branch_id', 'product_id', 'agent_id', 'interest_policy_id', 'tenure_weeks'])
      .where('id', '=', id)
      .forUpdate()
      .executeTakeFirst();
    if (!a) throw notFound();
    return a;
  }

  /** A6 R-02, checked with the application locked, so nobody can submit it again in between. */
  private async mustBeAnother(trx: Executor, id: string, userId: string) {
    const own = whyNotDecide(await loanPeople(trx, id), userId);
    if (own) throw new AppError(403, 'same_person', { detail: own });
  }

  async approve(ctx: RequestContext, id: string, b: z.infer<typeof approveRequest>) {
    const principal = ctx.principal!;
    if (b.remarks && AADHAAR_RE.test(b.remarks)) throw new AppError(422, 'full_aadhaar_refused');
    for (const m of b.members) if (m.decision === 'rejected' && AADHAAR_RE.test(m.reason)) throw new AppError(422, 'full_aadhaar_refused');
    const limit = await this.settings.getOrNull<string>('approval_amount_limit');

    const result = await this.db.transaction().execute(async (trx) => {
      const a = await this.locked(ctx, trx, id);
      await this.mustBeAnother(trx, id, principal.userId);
      if (a.version !== b.version) throw conflict('version_conflict');
      if (a.status !== 'under_review') throw new AppError(409, 'invalid_transition', { detail: `A ${a.status.replace(/_/g, ' ')} application cannot be approved; start the review first` });
      await afterGrt(trx, id);
      const live = await trx
        .selectFrom('application_members')
        .select(['id', 'customer_id', 'requested_amount', 'tenure_weeks', 'member_application_no'])
        .where('application_id', '=', id)
        .where('member_status', '!=', 'removed')
        .orderBy('member_application_no')
        .execute();
      // The borrower's record may have changed since the application came in. Locked, so it cannot change during the approval.
      const approving = new Set(b.members.filter((m) => m.decision === 'approved').map((m) => m.application_member_id));
      const customers = live.filter((l) => approving.has(l.id)).map((l) => l.customer_id);
      if (customers.length) await trx.selectFrom('customers').select('id').where('id', 'in', customers).orderBy('id').forUpdate().execute();
      const open = (await this.reopened(trx, id)).filter((e) => e.member_id && approving.has(e.member_id));
      if (open.length) throw new AppError(422, 'submission_incomplete', { errors: open });
      // C-14: the application's own terms, never chosen here.
      const policy = await this.termsOf(trx, { ...a, default_interest_policy_id: (await trx.selectFrom('loan_products').select('default_interest_policy_id').where('id', '=', a.product_id).executeTakeFirstOrThrow()).default_interest_policy_id });
      const issue = termsIssue(policy, this.config.env);
      if (!policy || issue) throw new AppError(409, 'policy_not_approved', { detail: `${issue} under Settings, Loan products` });
      const errors: FieldError[] = [];
      const decided = new Map(b.members.map((m) => [m.application_member_id, m]));
      if (decided.size !== b.members.length) errors.push({ field: 'members', message: 'A borrower is listed twice' });
      for (const m of b.members) if (!live.some((l) => l.id === m.application_member_id)) errors.push({ field: 'members', message: 'Not a borrower on this application', member_id: m.application_member_id });
      const undecided = live.filter((l) => !decided.has(l.id));
      if (undecided.length) throw new AppError(422, 'members_undecided', { errors: undecided.map((u) => ({ field: 'members', message: `Decide ${u.member_application_no}`, member_id: u.id })) });
      if (errors.length) throw new AppError(422, 'validation_failed', { errors });

      const tenures = await trx.selectFrom('loan_product_options').select('value').where('product_id', '=', a.product_id).where('option_set', '=', 'product').where('option_type', '=', 'tenure_weeks').where('is_active', '=', true).execute();
      // Each member has their own number of payments (C-21); the one asked for stays possible, whatever the product became.
      const unlisted = live.filter((l) => {
        const d = decided.get(l.id)!;
        return d.decision === 'approved' && d.tenure_weeks !== l.tenure_weeks && !tenures.some((t) => Number(t.value) === d.tenure_weeks);
      });
      if (unlisted.length) throw new AppError(422, 'option_not_allowed', { errors: unlisted.map((l) => ({ field: 'tenure_weeks', message: 'Choose one of the listed numbers', member_id: l.id })) });

      const tooHigh: FieldError[] = [];
      let total = new Decimal(0);
      let longest = 0;
      for (const l of live) {
        const d = decided.get(l.id)!;
        if (d.decision !== 'approved') continue;
        const amt = new Decimal(d.sanctioned_amount);
        if (amt.lte(0)) tooHigh.push({ field: 'sanctioned_amount', message: 'Must be above zero', member_id: l.id });
        if (amt.gt(l.requested_amount)) tooHigh.push({ field: 'sanctioned_amount', message: `Above the ${rupees(new Decimal(l.requested_amount).toFixed(2))} requested; the Field Executive must submit a corrected application`, member_id: l.id });
        total = total.plus(amt);
        longest = Math.max(longest, d.tenure_weeks);
      }
      if (tooHigh.length) throw new AppError(422, 'amount_too_high', { errors: tooHigh });
      if (total.isZero()) throw new AppError(422, 'validation_failed', { errors: [{ field: 'members', message: 'Approve at least one borrower, or reject the application' }] });
      if (limit !== null && total.gt(limit)) throw new AppError(409, 'approval_limit', { detail: `${rupees(total.toFixed(2))} is above the approval limit of ${rupees(new Decimal(limit).toFixed(2))}` });

      const now = new Date();
      const today = todayIst(now);
      const calendar = await workingCalendar(trx, this.settings, a.branch_id, policy.holiday_rule);
      // C-05: what the approver was told is kept with the loan, and "High risk" needs a written reason.
      const advice = new Map<string, Repayment>();
      for (const l of live) {
        const d = decided.get(l.id)!;
        if (d.decision === 'approved') advice.set(l.id, await this.advice(trx, a.branch_id, policy, d.tenure_weeks, { id: l.id, customer_id: l.customer_id, amount: new Decimal(d.sanctioned_amount).toFixed(2) }));
      }
      if (!b.remarks?.trim() && [...advice.values()].some((x) => x.result === 'high')) throw new AppError(422, 'reason_required', { errors: [{ field: 'remarks', message: 'The check says High risk. Write why the loan is approved all the same' }] });
      const { usual_savings: savings } = await trx.selectFrom('loan_products as p').innerJoin('loan_applications as x', 'x.product_id', 'p.id').select('p.usual_savings').where('x.id', '=', id).executeTakeFirstOrThrow();
      const loans: { id: string; loan_no: string; status: string; application_member_id: string; sanctioned_amount: string }[] = [];
      for (const l of live) {
        const d = decided.get(l.id)!;
        if (d.decision === 'rejected') {
          await trx.updateTable('application_members').set({ member_status: 'rejected', sanctioned_amount: null }).where('id', '=', l.id).execute();
          await trx.insertInto('approval_history').values({ application_id: id, application_member_id: l.id, action: 'member_rejected', reason: d.reason, actor_id: principal.userId }).execute();
          continue;
        }
        const amount = new Decimal(d.sanctioned_amount).toFixed(2);
        await trx.updateTable('application_members').set({ member_status: 'approved', sanctioned_amount: amount, sanctioned_tenure_weeks: d.tenure_weeks, repayment_check: JSON.stringify(advice.get(l.id)) }).where('id', '=', l.id).execute();
        await trx.insertInto('approval_history').values({ application_id: id, application_member_id: l.id, action: 'member_approved', reason: `Sanctioned ${rupees(amount)} in ${counted(d.tenure_weeks, 'payment')}`, actor_id: principal.userId }).execute();
        // Terms are frozen now; the schedule itself is built when the money goes (§17.1), from that day.
        // Today stands in for it here, for the yearly cost only.
        const t = build(policy, amount, d.tenure_weeks, today, calendar);
        const loanNo = await nextYearlyNumber(trx, 'loan', 'NWL');
        const loan = await trx
          .insertInto('loans')
          .values({
            loan_no: loanNo,
            application_id: id,
            application_member_id: l.id,
            customer_id: l.customer_id,
            group_id: a.group_id,
            business_id: a.business_id,
            branch_id: a.branch_id,
            loan_type: a.loan_type,
            sanctioned_amount: amount,
            usual_savings: savings,
            status: 'sanctioned',
            sanctioned_at: now,
          })
          .returning(['id', 'loan_no', 'status'])
          .executeTakeFirstOrThrow();
        await trx.insertInto('loan_members').values({ loan_id: loan.id, customer_id: l.customer_id, party_role: 'borrower' }).execute();
        await trx
          .insertInto('loan_terms')
          .values({
            loan_id: loan.id,
            interest_policy_id: policy.id,
            method: policy.method,
            annual_rate_pct: policy.annual_rate_pct,
            periods_per_year: policy.periods_per_year,
            tenure_weeks: d.tenure_weeks,
            processing_fee: t.processingFee,
            document_charge: policy.document_charge,
            effective_annual_rate_pct: t.effectiveAnnualRatePct,
            allocation_order: policy.allocation_order,
            rounding_unit: policy.rounding_unit,
            rounding_mode: policy.rounding_mode,
            penal_rule: policy.penal_rule === null ? null : JSON.stringify(policy.penal_rule),
            prepayment_rule: policy.prepayment_rule === null ? null : JSON.stringify(policy.prepayment_rule),
            holiday_rule: policy.holiday_rule,
            policy_snapshot: JSON.stringify(policy),
            frozen_at: now,
          })
          .execute();
        const cycles = await trx.selectFrom('loan_cycles').select(sql<number>`coalesce(max(cycle_no),0)`.as('n')).where('customer_id', '=', l.customer_id).executeTakeFirst();
        await trx.insertInto('loan_cycles').values({ customer_id: l.customer_id, group_id: a.group_id, cycle_no: Number(cycles?.n ?? 0) + 1, loan_id: loan.id, started_on: today }).execute();
        loans.push({ ...loan, application_member_id: l.id, sanctioned_amount: amount });
      }
      const approval = await trx.selectFrom('approvals').select('id').where('application_id', '=', id).executeTakeFirst();
      const decision = { decision: 'approved', sanctioned_total: total.toFixed(2), sanctioned_tenure_weeks: longest, interest_policy_id: policy.id, decided_by: principal.userId, decided_at: now, remarks: b.remarks ?? null };
      if (approval) await trx.updateTable('approvals').set(decision).where('id', '=', approval.id).execute();
      else await trx.insertInto('approvals').values({ application_id: id, assigned_to: principal.userId, ...decision }).execute();
      const after = await trx
        .updateTable('loan_applications')
        .set({ status: 'approved', decided_at: now, interest_policy_id: policy.id, version: a.version + 1, updated_at: now })
        .where('id', '=', id)
        .returning(['id', 'status', 'version'])
        .executeTakeFirstOrThrow();
      await trx.insertInto('approval_history').values({ application_id: id, action: 'approved', from_status: a.status, to_status: 'approved', reason: b.remarks ?? null, actor_id: principal.userId }).execute();
      await this.audit.write(
        ctx,
        { action: 'application.approve', entityType: 'application', entityId: id, before: { status: a.status }, after: { status: 'approved', policy: `${policy.code} v${policy.version}`, longest, sanctioned_total: total.toFixed(2), loans: loans.map((x) => x.loan_no) } },
        trx,
      );
      // §16.2: the sanction letter is queued in the same transaction and rendered after it commits.
      const queued = [];
      for (const loan of loans) queued.push(await this.documents.queue(trx, ctx, 'SANCTION_LETTER', loan.id));
      return { ...after, sanctioned_total: total.toFixed(2), loans: loans.map(({ id: lid, loan_no, status, application_member_id, sanctioned_amount }) => ({ id: lid, loan_no, status, application_member_id, sanctioned_amount })), documents: queued };
    });
    this.documents.renderQueued(result.documents.filter((d) => d.status === 'queued').map((d) => d.id!));
    return result;
  }

  async reject(ctx: RequestContext, id: string, b: z.infer<typeof rejectRequest>) {
    if (!b.reason.trim()) throw new AppError(422, 'reason_required', { errors: [{ field: 'reason', message: 'Give the reason for rejecting' }] });
    if (AADHAAR_RE.test(b.reason)) throw new AppError(422, 'full_aadhaar_refused');
    return this.db.transaction().execute(async (trx) => {
      const a = await this.locked(ctx, trx, id);
      await this.mustBeAnother(trx, id, ctx.principal!.userId);
      if (a.version !== b.version) throw conflict('version_conflict');
      if (a.status !== 'under_review') throw new AppError(409, 'invalid_transition', { detail: `A ${a.status.replace(/_/g, ' ')} application cannot be rejected; start the review first` });
      await afterGrt(trx, id);
      const now = new Date();
      await trx.updateTable('application_members').set({ member_status: 'rejected' }).where('application_id', '=', id).where('member_status', '!=', 'removed').execute();
      const approval = await trx.selectFrom('approvals').select('id').where('application_id', '=', id).executeTakeFirst();
      const decision = { decision: 'rejected', decided_by: ctx.principal!.userId, decided_at: now, remarks: b.reason };
      if (approval) await trx.updateTable('approvals').set(decision).where('id', '=', approval.id).execute();
      else await trx.insertInto('approvals').values({ application_id: id, assigned_to: ctx.principal!.userId, ...decision }).execute();
      const after = await trx.updateTable('loan_applications').set({ status: 'rejected', decided_at: now, version: a.version + 1, updated_at: now }).where('id', '=', id).returning(['id', 'status', 'version']).executeTakeFirstOrThrow();
      await trx.insertInto('approval_history').values({ application_id: id, action: 'rejected', from_status: a.status, to_status: 'rejected', reason: b.reason, actor_id: ctx.principal!.userId }).execute();
      await this.audit.write(ctx, { action: 'application.reject', entityType: 'application', entityId: id, before: { status: a.status }, after: { status: 'rejected' }, reason: b.reason }, trx);
      return after;
    });
  }

  /** §27.18 "changes no status". Allowed once the application has left the draft stage. */
  async remark(ctx: RequestContext, id: string, text: string) {
    if (AADHAAR_RE.test(text)) throw new AppError(422, 'full_aadhaar_refused');
    return this.db.transaction().execute(async (trx) => {
      const a = await this.locked(ctx, trx, id);
      if (a.status === 'draft') throw new AppError(409, 'invalid_transition', { detail: 'A draft has no review yet' });
      await trx.insertInto('approval_history').values({ application_id: id, action: 'remark_added', from_status: a.status, to_status: a.status, reason: text, actor_id: ctx.principal!.userId }).execute();
      await this.audit.write(ctx, { action: 'application.remark', entityType: 'application', entityId: id, after: { remark: text } }, trx);
      return { saved: true };
    });
  }
}
