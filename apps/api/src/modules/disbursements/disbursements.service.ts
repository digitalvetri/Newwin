import { formName, rupees } from '@newwin/contracts';
import { Inject, Injectable } from '@nestjs/common';
import type { disbursementListQuery, loanRequestCreate, loanRequestDecision, loanRequestListQuery, payoutFailedRequest, payoutListQuery, payoutRequest } from '@newwin/contracts';
import Decimal from 'decimal.js';
import { sql } from 'kysely';
import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import type { Principal, RequestContext } from '../../common/access';
import { notifyAdmins } from '../../common/admins';
import { AuditService } from '../../common/audit.service';
import { todayIst } from '../../common/dates';
import { AppError, invalid, isUniqueViolation, notFound } from '../../common/errors';
import { IdempotencyService } from '../../common/idempotency.service';
import { nextYearlyNumber } from '../../common/numbers';
import { decodeOffsetCursor, pageResult, mobileLike } from '../../common/pagination';
import { ScopeService } from '../../common/scope.service';
import { CONFIG, type AppConfig } from '../../config/config';
import { DATABASE, type Database, type Executor } from '../../db/database';
import { FieldCipher } from '../auth/crypto';
import { DocumentsService } from '../documents/documents.service';
import { FilesService } from '../files/files.service';
import { postInterestDemands } from '../loans/interest-demand';
import { loanPeople, whyNotPay } from '../loans/people';
import { build, ENGINE_VERSION, loadPolicy, termsMissing, workingCalendar } from '../loans/terms';
import { looksLikeAadhaar } from '../customers/identifiers';
import { SettingsService } from '../settings/settings.service';

const money = (v: unknown) => new Decimal(String(v ?? 0)).toFixed(2);
type Way = z.infer<typeof payoutRequest> | z.infer<typeof payoutFailedRequest>;

/**
 * C-27, giving the money. The Admin's approval makes a loan appear under "To pay"; the Branch Credit
 * Manager gives the money and presses once. One transaction makes the ledger entries, the schedule, the
 * dates and the receipt, or none of them. A transfer that failed enters nothing and is tried again on the
 * same record. A wrong entry is cancelled by the Admin with opposite entries, only before the first
 * collection, and the loan is then paid again under a new number.
 */
@Injectable()
export class DisbursementsService {
  private readonly cipher: FieldCipher;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) config: AppConfig,
    private readonly scope: ScopeService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly files: FilesService,
    private readonly documents: DocumentsService,
    private readonly idempotency: IdempotencyService,
  ) {
    this.cipher = new FieldCipher(config.keys.field);
  }

  // ---------- Reading ----------

  /** The three tabs. One row for each application: a group with its members, or one borrower. */
  async desk(principal: Principal, q: z.infer<typeof payoutListQuery>) {
    const page = decodeOffsetCursor(q.cursor, q.limit);
    const scope = this.scope.of(principal);
    const like = q.q ? `%${q.q.replace(/[\\%_]/g, '\\$&')}%` : null;
    const rows = await sql<Record<string, unknown>>`
      WITH x AS (
        SELECT l.id, l.application_id, l.group_id, l.customer_id, l.loan_type, l.status, l.sanctioned_amount, l.sanctioned_at, l.branch_id, d.status AS payout, d.at AS paid_at,
               CASE WHEN d.status = 'successful' THEN 'paid' WHEN l.status = 'sanctioned' AND d.status = 'failed' THEN 'problem' WHEN l.status = 'sanctioned' THEN 'to_pay' END AS tab
          FROM loans l
          LEFT JOIN LATERAL (SELECT d.status, (SELECT t.occurred_at FROM disbursement_transactions t WHERE t.disbursement_id = d.id AND t.result = 'successful') AS at
                               FROM disbursements d WHERE d.loan_id = l.id AND d.status <> 'reversed' ORDER BY d.created_at DESC LIMIT 1) d ON true
         WHERE l.status IN ('sanctioned','active','closed','written_off')
           ${scope.all ? sql`` : sql`AND l.id IN (SELECT id FROM (${this.scope.loansOf(scope)}) s)`}),
      n AS (SELECT application_id, count(*) AS loans, count(*) FILTER (WHERE tab = 'paid') AS paid FROM x GROUP BY application_id)
      SELECT x.application_id, a.application_no, x.loan_type, g.id AS group_id, g.group_code, g.name AS group_name, ce.name AS center, b.name AS branch,
             CASE WHEN x.group_id IS NULL THEN min(c.full_name) END AS customer, CASE WHEN x.group_id IS NULL THEN min(c.customer_code) END AS customer_code,
             CASE WHEN x.group_id IS NULL THEN min(c.id::text) END AS customer_id,
             count(*)::int AS members, sum(x.sanctioned_amount)::numeric(14,2)::text AS amount, n.loans::int AS loans, n.paid::int AS paid, min(x.sanctioned_at) AS approved_at, max(x.paid_at) AS paid_at,
             bool_or(EXISTS (SELECT 1 FROM loan_requests r WHERE r.loan_id = x.id AND r.status = 'requested')) AS waiting,
             count(*) OVER ()::int AS total
        FROM x JOIN n ON n.application_id = x.application_id JOIN loan_applications a ON a.id = x.application_id JOIN customers c ON c.id = x.customer_id JOIN branches b ON b.id = x.branch_id
        LEFT JOIN groups g ON g.id = x.group_id LEFT JOIN centers ce ON ce.id = coalesce(g.center_id, c.center_id)
       WHERE x.tab = ${q.tab}
         ${q.branch_id ? sql`AND x.branch_id = ${q.branch_id}` : sql``}
         ${q.center_id ? sql`AND ce.id = ${q.center_id}` : sql``}
         ${q.from ? sql`AND (coalesce(x.paid_at, x.sanctioned_at) AT TIME ZONE 'Asia/Kolkata')::date >= ${q.from}` : sql``}
         ${q.to ? sql`AND (coalesce(x.paid_at, x.sanctioned_at) AT TIME ZONE 'Asia/Kolkata')::date <= ${q.to}` : sql``}
         ${like ? sql`AND (c.full_name ILIKE ${like} OR c.customer_code ILIKE ${like} OR c.primary_mobile LIKE ${mobileLike(principal, q.q!)} OR g.group_code ILIKE ${like} OR g.name ILIKE ${like} OR a.application_no ILIKE ${like})` : sql``}
       GROUP BY x.application_id, a.application_no, x.loan_type, x.group_id, g.id, ce.name, b.name, n.loans, n.paid
       ORDER BY ${q.tab === 'paid' ? sql`max(x.paid_at) DESC` : sql`min(x.sanctioned_at)`}, x.application_id
       LIMIT ${page.limit} OFFSET ${page.offset}`.execute(this.db);
    const counts = await this.counts(principal, q.branch_id);
    return { ...pageResult(rows.rows.map(({ total: _t, ...r }) => r), page, Number(rows.rows[0]?.total ?? 0)), counts };
  }

  /** How many loans wait in "To pay" and "Problem"; the menu, the tabs and the dashboard use the same count. */
  async counts(principal: Principal, branch?: string): Promise<{ to_pay: number; problem: number }> {
    const scope = this.scope.of(principal);
    const r = await sql<{ to_pay: number; problem: number }>`
      SELECT count(*) FILTER (WHERE d.status IS DISTINCT FROM 'failed')::int AS to_pay, count(*) FILTER (WHERE d.status = 'failed')::int AS problem
        FROM loans l LEFT JOIN LATERAL (SELECT d.status FROM disbursements d WHERE d.loan_id = l.id AND d.status <> 'reversed' ORDER BY d.created_at DESC LIMIT 1) d ON true
       WHERE l.status = 'sanctioned' ${branch ? sql`AND l.branch_id = ${branch}` : sql``} ${scope.all ? sql`` : sql`AND l.id IN (SELECT id FROM (${this.scope.loansOf(scope)}) s)`}`.execute(this.db);
    return r.rows[0]!;
  }

  /** One group (or one borrower) with a row for every approved member: what is ready, what is missing, who was paid. */
  async application(principal: Principal, applicationId: string) {
    const scope = this.scope.of(principal);
    const loans = await this.db
      .selectFrom('loans as l')
      .innerJoin('customers as c', 'c.id', 'l.customer_id')
      .innerJoin('loan_applications as a', 'a.id', 'l.application_id')
      .leftJoin('loan_terms as t', 't.loan_id', 'l.id')
      .leftJoin('application_members as m', 'm.id', 'l.application_member_id')
      .select(['l.id', 'l.loan_no', 'l.status', 'l.sanctioned_amount', 'l.group_id', 'l.loan_type', 'c.id as customer_id', 'c.full_name', 'c.customer_code', 'c.photo_file_id', 'a.application_no', 't.processing_fee', 't.document_charge', 't.tenure_weeks', 't.periods_per_year'])
      .where('l.application_id', '=', applicationId)
      .$if(!scope.all, (x) => x.where('l.id', 'in', sql<string>`(SELECT id FROM (${this.scope.loansOf(scope as Parameters<ScopeService['loansOf']>[0])}) s)`))
      .orderBy('m.member_application_no')
      .execute();
    if (!loans.length) throw notFound();
    const first = loans[0]!;
    const group = first.group_id
      ? await this.db.selectFrom('groups as g').innerJoin('centers as ce', 'ce.id', 'g.center_id').select(['g.id', 'g.group_code', 'g.name', 'ce.name as center', 'g.grt_done_at', 'g.before_grt']).where('g.id', '=', first.group_id).executeTakeFirstOrThrow()
      : null;
    const required = await this.settings.get<string[]>('disbursement_required_signed_documents');
    const people = await loanPeople(this.db, applicationId);
    const members = [];
    for (const l of loans) {
      const payouts = await this.payouts(this.db, l.id);
      const live = payouts.find((p) => p.status !== 'reversed') ?? null;
      const request = await this.openRequest(this.db, l.id);
      members.push({
        loan_id: l.id,
        loan_no: l.loan_no,
        loan_status: l.status,
        customer_id: l.customer_id,
        full_name: l.full_name,
        customer_code: l.customer_code,
        photo_file_id: l.photo_file_id,
        amount: money(l.sanctioned_amount),
        charges: new Decimal(l.processing_fee ?? 0).plus(l.document_charge ?? 0).toFixed(2),
        terms_missing: l.tenure_weeks === null,
        unsigned: l.status === 'sanctioned' ? await this.documents.unsigned(this.db, l.id, required) : [],
        payout: live,
        cancelled: payouts.filter((p) => p.status === 'reversed'),
        request,
        /** "Wrong entry" is possible only before the first collection. */
        can_report_wrong: live?.status === 'successful' && !request && !(await this.collected(this.db, l.id)),
      });
    }
    return {
      application_id: applicationId,
      application_no: first.application_no,
      loan_type: first.loan_type,
      group: group ? { id: group.id, code: group.group_code, name: group.name, center: group.center, grt_done: group.grt_done_at !== null || group.before_grt } : null,
      approved_by: people.approver,
      pay_blocked: whyNotPay(people, principal),
      needs_admin_reason: principal.baseRole === 'ADMIN',
      required_papers: required,
      members,
    };
  }

  private async payouts(db: Executor, loanId: string) {
    const rows = await sql<Record<string, unknown> & { status: string }>`
      SELECT d.id, d.disbursement_no, d.status, d.payment_method, d.net_amount::numeric(14,2)::text AS amount, d.charges, d.charges_mode, d.reference, d.upi_id, d.admin_reason, ba.bank_name, ba.account_last4, ba.ifsc,
             x.occurred_at AS given_at, x.evidence_file_id AS photo_file_id, u.full_name AS given_by, f.failure_reason, f.occurred_at AS failed_at
        FROM disbursements d
        LEFT JOIN customer_bank_accounts ba ON ba.id = d.bank_account_id
        LEFT JOIN disbursement_transactions x ON x.disbursement_id = d.id AND x.result = 'successful'
        LEFT JOIN users u ON u.id = x.recorded_by
        LEFT JOIN LATERAL (SELECT t.failure_reason, t.occurred_at FROM disbursement_transactions t WHERE t.disbursement_id = d.id AND t.result = 'failed' ORDER BY t.attempt_no DESC LIMIT 1) f ON d.status = 'failed'
       WHERE d.loan_id = ${loanId} ORDER BY d.created_at DESC`.execute(db);
    return rows.rows;
  }

  private openRequest(db: Executor, loanId: string) {
    return db.selectFrom('loan_requests as r').innerJoin('users as u', 'u.id', 'r.requested_by').select(['r.id', 'r.kind', 'r.reason', 'r.requested_at', 'u.full_name as requested_by']).where('r.loan_id', '=', loanId).where('r.status', '=', 'requested').executeTakeFirst().then((r) => r ?? null);
  }

  private async collected(db: Executor, loanId: string) {
    return Boolean(await db.selectFrom('payments').select('id').where('loan_id', '=', loanId).where('status', 'in', ['pending_confirmation', 'posted']).executeTakeFirst());
  }

  /** Every payout, for the loan page and lists. */
  async list(principal: Principal, q: z.infer<typeof disbursementListQuery>) {
    const page = decodeOffsetCursor(q.cursor, q.limit);
    const scope = this.scope.of(principal);
    let base = this.db.selectFrom('disbursements as d').innerJoin('loans as l', 'l.id', 'd.loan_id').innerJoin('customers as c', 'c.id', 'l.customer_id').leftJoin('groups as g', 'g.id', 'l.group_id');
    if (!scope.all) base = base.where('l.id', 'in', sql<string>`(SELECT id FROM (${this.scope.loansOf(scope)}) s)`);
    if (q.status) base = base.where('d.status', '=', q.status);
    if (q.branch_id) base = base.where('l.branch_id', '=', q.branch_id);
    if (q.group_id) base = base.where('l.group_id', '=', q.group_id);
    if (q.loan_id) base = base.where('d.loan_id', '=', q.loan_id);
    if (q.from) base = base.where(sql<string>`(d.created_at AT TIME ZONE 'Asia/Kolkata')::date`, '>=', q.from);
    if (q.to) base = base.where(sql<string>`(d.created_at AT TIME ZONE 'Asia/Kolkata')::date`, '<=', q.to);
    const total = Number((await base.select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirst())?.n ?? 0);
    const rows = await base
      .leftJoin('disbursement_transactions as x', (j) => j.onRef('x.disbursement_id', '=', 'd.id').on('x.result', '=', 'successful'))
      .leftJoin('users as u', 'u.id', 'x.recorded_by')
      .select(['d.id', 'd.disbursement_no', 'd.status', 'd.loan_id', 'd.approved_amount', 'd.net_amount', 'd.payment_method', 'd.reference', 'd.disbursed_on', 'd.created_at', 'l.loan_no', 'l.application_id', 'c.full_name', 'c.customer_code', 'g.name as group_name', 'x.occurred_at as given_at', 'u.full_name as given_by'])
      .orderBy('d.created_at', 'desc')
      .orderBy('d.id')
      .limit(page.limit)
      .offset(page.offset)
      .execute();
    return pageResult(rows.map((r) => ({ ...r, approved_amount: money(r.approved_amount), net_amount: money(r.net_amount) })), page, total);
  }

  /** What the "Give money" box shows. Reads only. */
  async readiness(principal: Principal, loanId: string) {
    if (!(await this.scope.loanVisible(principal, loanId))) throw notFound();
    const l = await this.db.selectFrom('loans').select(['id', 'loan_no', 'status', 'application_id', 'group_id', 'customer_id', 'branch_id', 'sanctioned_amount']).where('id', '=', loanId).executeTakeFirstOrThrow();
    const required = await this.settings.get<string[]>('disbursement_required_signed_documents');
    const people = await loanPeople(this.db, l.application_id);
    const c = await this.charges(this.db, loanId);
    const built = await this.schedule(this.db, loanId, l.branch_id, money(l.sanctioned_amount), todayIst());
    const borrower = await this.db.selectFrom('customers').select(['id', 'full_name', 'customer_code', 'photo_file_id']).where('id', '=', l.customer_id).executeTakeFirstOrThrow();
    return {
      loan_id: loanId,
      loan_no: l.loan_no,
      amount: money(l.sanctioned_amount),
      charges: c.lines,
      charges_total: c.total.toFixed(2),
      first_due_date: built.instalments[0]!.dueDate,
      instalment: new Decimal(built.instalments[0]!.principal).plus(built.instalments[0]!.interest).toFixed(2),
      payments: built.instalments.length,
      borrower,
      unsigned: await this.documents.unsigned(this.db, loanId, required),
      grt_done: await this.grtDone(this.db, l.group_id),
      approved_by: people.approver,
      pay_blocked: whyNotPay(people, principal),
      needs_admin_reason: principal.baseRole === 'ADMIN',
      bank_accounts: await this.db.selectFrom('customer_bank_accounts').select(['id', 'account_holder_name', 'bank_name', 'account_last4', 'ifsc', 'is_primary']).where('customer_id', '=', l.customer_id).where('retired_at', 'is', null).orderBy('is_primary', 'desc').orderBy('created_at', 'desc').execute(),
    };
  }

  /** Processing and document charge as frozen with the loan. Always received apart from the loan (C-14). */
  private async charges(db: Executor, loanId: string) {
    const t = await db.selectFrom('loan_terms').select(['processing_fee', 'document_charge']).where('loan_id', '=', loanId).executeTakeFirst();
    if (!t) throw termsMissing();
    const lines = [{ type: 'processing', name: 'Processing charge', amount: money(t.processing_fee) }, { type: 'document', name: 'Document charge', amount: money(t.document_charge) }].filter((x) => new Decimal(x.amount).gt(0));
    return { lines, total: lines.reduce((s, x) => s.plus(x.amount), new Decimal(0)) };
  }

  private async schedule(db: Executor, loanId: string, branchId: string, amount: string, givenOn: string) {
    const t = await db.selectFrom('loan_terms').select(['interest_policy_id', 'tenure_weeks']).where('loan_id', '=', loanId).executeTakeFirst();
    if (!t) throw termsMissing();
    const policy = (await loadPolicy(db, t.interest_policy_id))!;
    return build(policy, amount, t.tenure_weeks, givenOn, await workingCalendar(db, this.settings, branchId, policy.holiday_rule)).schedule;
  }

  /** A group from before the GRT step (before_grt) is not asked for one. */
  private async grtDone(db: Executor, groupId: string | null) {
    if (!groupId) return true;
    const g = await db.selectFrom('groups').select(['grt_done_at', 'before_grt']).where('id', '=', groupId).executeTakeFirstOrThrow();
    return g.grt_done_at !== null || g.before_grt;
  }

  // ---------- Giving the money ----------

  /** The loan, locked, with every rule of C-27 checked again whatever the page showed. */
  private async ready(trx: Executor, ctx: RequestContext, b: Way) {
    const p = ctx.principal!;
    const l = await trx.selectFrom('loans').select(['id', 'loan_no', 'status', 'sanctioned_amount', 'customer_id', 'application_id', 'group_id', 'branch_id']).where('id', '=', b.loan_id).forUpdate().executeTakeFirst();
    if (!l || !(await this.scope.loanVisible(p, l.id, trx))) throw notFound();
    if (l.status === 'active' || l.status === 'closed') throw new AppError(409, 'live_disbursement_exists', { detail: `The money of ${l.loan_no} is already given. Nothing was paid again` });
    if (l.status !== 'sanctioned') throw new AppError(409, 'invalid_transition', { detail: `${l.loan_no} is ${l.status}, so it cannot be paid` });
    await this.charges(trx, l.id); // says so when the loan has no approved terms
    const people = await loanPeople(trx, l.application_id);
    if (!people.approver) throw new AppError(409, 'invalid_transition', { detail: 'This loan has no recorded approval, so it cannot be paid' });
    const why = whyNotPay(people, p);
    if (why) throw new AppError(403, 'same_person', { detail: why });
    if (p.baseRole === 'ADMIN' && !b.admin_reason) throw invalid('admin_reason', 'Say why the Branch Credit Manager is not giving the money');
    if (await this.openRequest(trx, l.id)) throw new AppError(409, 'request_open', { detail: 'This loan was sent back to the Admin. Wait for the answer' });
    if (!(await this.grtDone(trx, l.group_id))) throw new AppError(409, 'invalid_transition', { detail: 'The GRT of this group is not done yet' });
    const missing = await this.documents.unsigned(trx, l.id, await this.settings.get<string[]>('disbursement_required_signed_documents', trx));
    if (missing.length) throw new AppError(409, 'documents_unsigned', { detail: 'Upload the signed papers of this member first', errors: missing.map((m) => ({ field: 'documents', message: formName(m) })) });
    return { loan: l, approver: people.approver.id };
  }

  /** Opens or reuses the one payout record of a loan: a failed one, or one prepared before 0025, is taken up again. */
  private async record(trx: Executor, ctx: RequestContext, b: Way, l: { id: string; sanctioned_amount: string; customer_id: string }, approver: string) {
    const customer = await trx.selectFrom('customers').select('full_name').where('id', '=', l.customer_id).executeTakeFirstOrThrow();
    let accountId: string | null = null;
    let beneficiary = customer.full_name;
    if (b.payment_method === 'bank_transfer') {
      if (b.bank_account_id) {
        const acct = await trx.selectFrom('customer_bank_accounts').select(['id', 'account_holder_name']).where('id', '=', b.bank_account_id).where('customer_id', '=', l.customer_id).where('retired_at', 'is', null).executeTakeFirst();
        if (!acct) throw invalid('bank_account_id', 'Not an account of this customer');
        accountId = acct.id;
        beneficiary = acct.account_holder_name;
      } else {
        const a = b.bank!;
        if (looksLikeAadhaar(a.number)) throw new AppError(422, 'full_aadhaar_refused', { errors: [{ field: 'bank.number', message: 'This looks like an Aadhaar number. Enter the account number' }] });
        accountId = randomUUID();
        beneficiary = a.holder;
        await trx.updateTable('customer_bank_accounts').set({ is_primary: false }).where('customer_id', '=', l.customer_id).where('is_primary', '=', true).execute();
        await trx
          .insertInto('customer_bank_accounts')
          .values({ id: accountId, customer_id: l.customer_id, account_holder_name: a.holder, account_number_enc: this.cipher.encrypt(a.number, `bank:${accountId}`), account_last4: a.number.slice(-4), bank_name: a.bank_name, ifsc: a.ifsc, is_primary: true })
          .execute();
      }
    }
    const amount = money(l.sanctioned_amount);
    const values = { approved_amount: amount, net_amount: amount, deductions: '[]', payment_method: b.payment_method, beneficiary_name: beneficiary, bank_account_id: accountId, upi_id: b.payment_method === 'upi' ? b.upi_id! : null, admin_reason: b.admin_reason ?? null, authorised_by: approver, status: 'processing' as const };
    const old = await trx.selectFrom('disbursements').select(['id', 'disbursement_no', 'status']).where('loan_id', '=', l.id).where('status', 'in', ['pending', 'processing', 'failed']).orderBy('created_at', 'desc').forUpdate().executeTakeFirst();
    const d = old
      ? await trx.updateTable('disbursements').set({ ...values, updated_at: new Date() }).where('id', '=', old.id).returning(['id', 'disbursement_no']).executeTakeFirstOrThrow()
      : await trx.insertInto('disbursements').values({ ...values, disbursement_no: await nextYearlyNumber(trx, 'disbursement', 'NWDB'), loan_id: l.id, prepared_by: ctx.principal!.userId }).returning(['id', 'disbursement_no']).executeTakeFirstOrThrow();
    const last = await trx.selectFrom('disbursement_transactions').select(sql<number>`coalesce(max(attempt_no), 0)`.as('n')).where('disbursement_id', '=', d.id).executeTakeFirstOrThrow();
    return { id: d.id, no: d.disbursement_no, amount, attempt: Number(last.n) + 1 };
  }

  private when(at: string | undefined) {
    const d = at ? new Date(at) : new Date();
    if (d.getTime() > Date.now() + 60_000) throw invalid('given_at', 'Cannot be in the future');
    return d;
  }

  async pay(ctx: RequestContext, key: string, b: z.infer<typeof payoutRequest>) {
    const me = ctx.principal!.userId;
    if (!(await this.scope.loanVisible(ctx.principal!, b.loan_id))) throw notFound();
    const at = this.when(b.given_at);
    if (b.photo_file_id) {
      const f = await this.files.visible(ctx.principal!, b.photo_file_id);
      if (!f) throw invalid('photo_file_id', 'Take or upload the photo again');
      if (f.scan_status !== 'clean') throw new AppError(409, 'file_not_ready');
    }
    let result;
    try {
      result = await this.idempotency.run(ctx, `disbursement.pay:${b.loan_id}`, key, b, async (trx) => {
        const { loan, approver } = await this.ready(trx, ctx, b);
        const charges = await this.charges(trx, loan.id);
        if (charges.total.gt(0) && !b.charges_mode) throw invalid('charges_mode', `Choose how the ${rupees(charges.total.toFixed(2))} of charges was received`);
        const d = await this.record(trx, ctx, b, loan, approver);
        const givenOn = todayIst(at);
        const reference = b.payment_method === 'cash' ? null : b.reference!;
        if (reference) {
          const dup = await trx.selectFrom('disbursements').select('disbursement_no').where('reference', '=', reference).where('status', '=', 'successful').executeTakeFirst();
          if (dup) throw new AppError(409, 'reference_in_use', { detail: `This reference is already on ${dup.disbursement_no}`, errors: [{ field: 'reference', message: 'Already used for another payout' }] });
        }
        await trx
          .insertInto('disbursement_transactions')
          .values({ disbursement_id: d.id, attempt_no: d.attempt, amount: d.amount, result: 'successful', transaction_reference: reference ?? d.no, evidence_file_id: b.photo_file_id ?? null, without_proof: !b.photo_file_id, occurred_at: at, recorded_by: me })
          .execute();
        await trx.updateTable('disbursements').set({ status: 'successful', disbursed_on: givenOn, reference, charges: JSON.stringify(charges.lines), charges_mode: charges.total.gt(0) ? b.charges_mode! : null, updated_at: new Date() }).where('id', '=', d.id).execute();

        const posting = randomUUID();
        const entry = { loan_id: loan.id, posting_id: posting, value_date: givenOn, disbursement_id: d.id, posted_by: me };
        await trx.insertInto('loan_ledger').values({ ...entry, entry_type: 'disbursement', component: 'principal', debit: d.amount, narration: `Money given, ${d.no}${reference ? ` (reference ${reference})` : ''}` }).execute();
        // Income of the day it is received, never part of the loan (C-14, C-29).
        for (const c of charges.lines) {
          await trx.insertInto('loan_ledger').values({ ...entry, entry_type: 'fee_demand', component: 'fee', debit: c.amount, narration: c.name }).execute();
          await trx.insertInto('loan_ledger').values({ ...entry, entry_type: 'fee_received', component: 'fee', credit: c.amount, narration: `${c.name} received by ${b.charges_mode === 'upi' ? 'UPI' : 'cash'}` }).execute();
        }
        await trx.updateTable('loans').set({ status: 'active', disbursed_amount: d.amount, activated_at: at, version: sql<number>`version + 1` }).where('id', '=', loan.id).execute();

        // From the day the money was given (F-09, C-14).
        const s = await this.schedule(trx, loan.id, loan.branch_id, d.amount, givenOn);
        const v = await trx.selectFrom('repayment_schedules').select(sql<number>`coalesce(max(version_no), 0) + 1`.as('n')).where('loan_id', '=', loan.id).executeTakeFirstOrThrow();
        const row = await trx
          .insertInto('repayment_schedules')
          .values({ loan_id: loan.id, version_no: Number(v.n), principal_total: d.amount, interest_total: s.totalInterest, instalment_count: s.instalments.length, is_current: true, reason: 'disbursement', engine_version: ENGINE_VERSION, created_by: me })
          .returning('id')
          .executeTakeFirstOrThrow();
        await trx.insertInto('repayment_instalments').values(s.instalments.map((i) => ({ schedule_id: row.id, loan_id: loan.id, instalment_no: i.number, due_date: i.dueDate, principal_due: i.principal, interest_due: i.interest }))).execute();
        // Money written down later: interest already due is posted now, so every page agrees.
        await postInterestDemands(trx, loan.id, todayIst(), `posted with payout ${d.no}`, me);
        await this.audit.write(
          ctx,
          { action: 'disbursement.successful', entityType: 'disbursement', entityId: d.id, after: { loan: loan.loan_no, amount: d.amount, method: b.payment_method, reference, charges: charges.total.toFixed(2), photo: Boolean(b.photo_file_id), first_due_date: s.instalments[0]!.dueDate, instalments: s.instalments.length, ...(b.admin_reason ? { paid_by_admin: true } : {}) }, ...(b.admin_reason ? { reason: b.admin_reason } : {}) },
          trx,
        );
        const ack = await this.documents.queue(trx, ctx, 'PAYOUT_RECEIPT', loan.id);
        return { id: d.id, disbursement_no: d.no, status: 'successful', loan_id: loan.id, loan_status: 'active', amount: d.amount, first_due_date: s.instalments[0]!.dueDate, documents: [{ id: ack.id, status: ack.status }] };
      });
    } catch (e) {
      if (isUniqueViolation(e, 'ux_disbursement_reference')) throw new AppError(409, 'reference_in_use');
      if (isUniqueViolation(e, 'ux_disbursement_live')) throw new AppError(409, 'live_disbursement_exists');
      throw e;
    }
    if (!result.replayed) this.documents.renderQueued(result.data.documents.filter((x) => x.status === 'queued').map((x) => x.id!));
    return { ...result.data, replayed: result.replayed };
  }

  async failed(ctx: RequestContext, key: string, b: z.infer<typeof payoutFailedRequest>) {
    const at = this.when(b.given_at);
    const r = await this.idempotency.run(ctx, `disbursement.failed:${b.loan_id}`, key, b, async (trx) => {
      const { loan, approver } = await this.ready(trx, ctx, b);
      const d = await this.record(trx, ctx, b, loan, approver);
      await trx.insertInto('disbursement_transactions').values({ disbursement_id: d.id, attempt_no: d.attempt, amount: d.amount, result: 'failed', failure_reason: b.reason, occurred_at: at, recorded_by: ctx.principal!.userId }).execute();
      await trx.updateTable('disbursements').set({ status: 'failed', updated_at: new Date() }).where('id', '=', d.id).execute();
      await this.audit.write(ctx, { action: 'disbursement.failed', entityType: 'disbursement', entityId: d.id, after: { loan: loan.loan_no, attempt_no: d.attempt, method: b.payment_method }, reason: b.reason }, trx);
      return { id: d.id, disbursement_no: d.no, status: 'failed', loan_id: loan.id, loan_status: 'sanctioned', attempt_no: d.attempt };
    });
    return { ...r.data, replayed: r.replayed };
  }

  // ---------- Wrong entry, and back to the Admin ----------

  async request(ctx: RequestContext, b: z.infer<typeof loanRequestCreate>) {
    const me = ctx.principal!.userId;
    if (!(await this.scope.loanVisible(ctx.principal!, b.loan_id))) throw notFound();
    try {
      return await this.db.transaction().execute(async (trx) => {
        const l = await trx.selectFrom('loans').select(['id', 'loan_no', 'status']).where('id', '=', b.loan_id).forUpdate().executeTakeFirstOrThrow();
        let payout: string | null = null;
        if (b.kind === 'wrong_payout') {
          const d = await trx.selectFrom('disbursements').select('id').where('loan_id', '=', l.id).where('status', '=', 'successful').executeTakeFirst();
          if (l.status !== 'active' || !d) throw new AppError(409, 'invalid_transition', { detail: 'There is no payout to correct on this loan' });
          if (await this.collected(trx, l.id)) throw new AppError(409, 'repayments_exist', { detail: 'Money is already collected on this loan, so the payout can no longer be cancelled' });
          payout = d.id;
        } else if (l.status !== 'sanctioned') throw new AppError(409, 'invalid_transition', { detail: 'Only an approved loan that is not paid yet can be sent back' });
        const row = await trx.insertInto('loan_requests').values({ kind: b.kind, loan_id: l.id, disbursement_id: payout, reason: b.reason, requested_by: me }).returning('id').executeTakeFirstOrThrow();
        await this.audit.write(ctx, { action: `loan.${b.kind}_request`, entityType: 'loan', entityId: l.id, reason: b.reason }, trx);
        await notifyAdmins(trx, b.kind === 'wrong_payout' ? 'wrong_payout_requested' : 'loan_sent_back', { request_id: row.id, loan_id: l.id, loan_no: l.loan_no }, me);
        return { id: row.id, status: 'requested' };
      });
    } catch (e) {
      if (isUniqueViolation(e, 'ux_loan_request_open')) throw new AppError(409, 'request_open');
      throw e;
    }
  }

  async requests(principal: Principal, q: z.infer<typeof loanRequestListQuery>) {
    const page = decodeOffsetCursor(q.cursor, q.limit);
    const scope = this.scope.of(principal);
    const base = sql`FROM loan_requests r JOIN loans l ON l.id = r.loan_id JOIN customers c ON c.id = l.customer_id JOIN users u ON u.id = r.requested_by LEFT JOIN users w ON w.id = r.decided_by
      LEFT JOIN groups g ON g.id = l.group_id LEFT JOIN disbursements d ON d.id = r.disbursement_id
      WHERE r.status = ${q.status} ${q.loan_id ? sql`AND l.id = ${q.loan_id}` : sql``} ${scope.all ? sql`` : sql`AND l.id IN (SELECT id FROM (${this.scope.loansOf(scope)}) s)`}`;
    const total = await sql<{ n: number }>`SELECT count(*)::int AS n ${base}`.execute(this.db);
    const rows = await sql<Record<string, unknown>>`
      SELECT r.id, r.kind, r.status, r.reason, r.requested_at, u.full_name AS requested_by, w.full_name AS decided_by, r.decided_at, r.decision_note, l.id AS loan_id, l.loan_no, l.application_id, l.sanctioned_amount::numeric(14,2)::text AS amount,
             c.full_name AS customer, c.customer_code, g.group_code, d.disbursement_no, d.payment_method, d.reference, (r.requested_by = ${principal.userId}) AS mine
      ${base} ORDER BY r.requested_at LIMIT ${page.limit} OFFSET ${page.offset}`.execute(this.db);
    return pageResult(rows.rows, page, total.rows[0]!.n);
  }

  /** The Admin: "Cancel this payout" or "Keep it"; "Cancel the loan" or "Keep the loan". */
  async decide(ctx: RequestContext, id: string, b: z.infer<typeof loanRequestDecision>) {
    const me = ctx.principal!.userId;
    const r0 = await this.db.selectFrom('loan_requests').select(['loan_id', 'requested_by']).where('id', '=', id).executeTakeFirst();
    if (!r0 || !(await this.scope.loanVisible(ctx.principal!, r0.loan_id))) throw notFound();
    if (r0.requested_by === me) throw new AppError(403, 'same_person', { detail: 'You asked for this, so another person must answer' });
    return this.db.transaction().execute(async (trx) => {
      const l = await trx.selectFrom('loans').select(['id', 'loan_no', 'status']).where('id', '=', r0.loan_id).forUpdate().executeTakeFirstOrThrow();
      const r = await trx.selectFrom('loan_requests').select(['kind', 'status', 'reason', 'disbursement_id']).where('id', '=', id).forUpdate().executeTakeFirstOrThrow();
      if (r.status !== 'requested') throw new AppError(409, 'invalid_transition', { detail: `Already ${r.status === 'approved' ? 'cancelled' : 'kept'}` });
      let loanStatus = l.status;
      if (b.decision === 'approved') {
        loanStatus = r.kind === 'wrong_payout' ? await this.cancelPayout(trx, l, r.disbursement_id!, r.reason, me) : 'cancelled';
        if (r.kind === 'send_back') {
          if (l.status !== 'sanctioned') throw new AppError(409, 'invalid_transition', { detail: `${l.loan_no} is ${l.status}` });
          await trx.updateTable('loans').set({ status: 'cancelled', version: sql<number>`version + 1` }).where('id', '=', l.id).execute();
        }
      }
      await trx.updateTable('loan_requests').set({ status: b.decision, decided_by: me, decided_at: new Date(), decision_note: b.note ?? null }).where('id', '=', id).execute();
      await this.audit.write(ctx, { action: `loan.${r.kind}_${b.decision}`, entityType: 'loan', entityId: l.id, before: { status: l.status }, after: { status: loanStatus, request: r.reason }, ...(b.note ? { reason: b.note } : {}) }, trx);
      return { id, status: b.decision, loan_status: loanStatus };
    });
  }

  /** Opposite entries for everything the payout posted; the old ones stay. The loan goes back to "To pay". */
  private async cancelPayout(trx: Executor, l: { id: string; loan_no: string; status: string }, payoutId: string, reason: string, me: string): Promise<string> {
    const d = await trx.selectFrom('disbursements').select(['id', 'disbursement_no', 'status', 'net_amount']).where('id', '=', payoutId).forUpdate().executeTakeFirstOrThrow();
    if (l.status !== 'active' || d.status !== 'successful') throw new AppError(409, 'invalid_transition', { detail: 'This payout no longer stands' });
    if (await this.collected(trx, l.id)) throw new AppError(409, 'repayments_exist', { detail: 'Money was collected on this loan in the meantime, so the payout can no longer be cancelled' });
    const today = todayIst();
    const last = await trx.selectFrom('disbursement_transactions').select(sql<number>`coalesce(max(attempt_no), 0)`.as('n')).where('disbursement_id', '=', d.id).executeTakeFirstOrThrow();
    await trx.insertInto('disbursement_transactions').values({ disbursement_id: d.id, attempt_no: Number(last.n) + 1, amount: d.net_amount, result: 'reversed', occurred_at: new Date(), recorded_by: me }).execute();
    const opposite = { disbursement: 'disbursement_reversal', fee_demand: 'fee_demand_reversal', fee_received: 'fee_received_reversal', fee_netted: 'fee_received_reversal', interest_demand: 'waiver' } as const;
    const posting = randomUUID();
    const entries = await sql<{ id: string; entry_type: keyof typeof opposite; component: string; debit: string; credit: string; instalment_id: string | null; narration: string }>`
      SELECT e.id::text, e.entry_type, e.component, e.debit::text, e.credit::text, e.instalment_id, e.narration FROM loan_ledger e
       WHERE e.loan_id = ${l.id} AND (e.disbursement_id = ${d.id} OR e.entry_type = 'interest_demand') AND e.entry_type IN ('disbursement','fee_demand','fee_received','fee_netted','interest_demand')
         AND NOT EXISTS (SELECT 1 FROM loan_ledger r WHERE r.reverses_entry_id = e.id) ORDER BY e.id`.execute(trx);
    for (const e of entries.rows) {
      const side = new Decimal(e.debit).gt(0) ? { credit: money(e.debit) } : { debit: money(e.credit) };
      await trx
        .insertInto('loan_ledger')
        .values({ loan_id: l.id, posting_id: posting, entry_type: opposite[e.entry_type], component: e.component, ...side, value_date: today, disbursement_id: d.id, instalment_id: e.instalment_id, reverses_entry_id: e.id, narration: `Wrong entry, ${e.narration}: ${reason}`.slice(0, 500), posted_by: me })
        .execute();
    }
    await trx.updateTable('repayment_schedules').set({ is_current: false }).where('loan_id', '=', l.id).where('is_current', '=', true).execute();
    await trx.updateTable('disbursements').set({ status: 'reversed', updated_at: new Date() }).where('id', '=', d.id).execute();
    await trx.updateTable('loans').set({ status: 'sanctioned', disbursed_amount: null, activated_at: null, version: sql<number>`version + 1` }).where('id', '=', l.id).execute();
    await sql`UPDATE generated_documents g SET voided_at = now(), voided_by = ${me}, void_reason = ${`Wrong entry: ${reason}`.slice(0, 500)} FROM document_templates t
      WHERE t.id = g.template_id AND t.code IN ('PAYOUT_RECEIPT','DISBURSEMENT_ACK') AND g.loan_id = ${l.id} AND g.voided_at IS NULL`.execute(trx);
    return 'sanctioned';
  }
}
