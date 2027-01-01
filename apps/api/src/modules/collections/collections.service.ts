import { rupees, dateWords } from '@newwin/contracts';
import { Inject, Injectable } from '@nestjs/common';
import type { collectionDueQuery, confirmPaymentRequest, groupCollectionRequest, notPaidRequest, paymentListQuery, paymentQuoteQuery, paymentRequest, printLinkRequest, reversalDecisionRequest, reversalListQuery, reversalRequest } from '@newwin/contracts';
import Decimal from 'decimal.js';
import { sql, type RawBuilder } from 'kysely';
import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import type { Principal, RequestContext } from '../../common/access';
import { notifyAdmins } from '../../common/admins';
import { AuditService } from '../../common/audit.service';
import { todayIst } from '../../common/dates';
import { AppError, invalid, isUniqueViolation, notFound } from '../../common/errors';
import { IdempotencyService } from '../../common/idempotency.service';
import { nextYearlyNumber } from '../../common/numbers';
import { decodeOffsetCursor, pageResult } from '../../common/pagination';
import { mobileFor } from '../../common/mobile';
import { ScopeService } from '../../common/scope.service';
import { DATABASE, type Database, type Executor } from '../../db/database';
import { DocumentsService, type QueuedDocument, type QueuedReceipt } from '../documents/documents.service';
import { FilesService } from '../files/files.service';
import { postInterestDemands, postInterestEarly, takeBackEarlyInterest } from '../loans/interest-demand';
import { SettingsService } from '../settings/settings.service';
import { splitOf } from './split';
import { confirmerOf, recorderRole, whyNotConfirm, type Confirmer } from './confirmer';

const money = (v: unknown) => new Decimal(String(v ?? 0)).toFixed(2);
/** A collection may be entered a few minutes ahead of the server clock (phone clocks drift), never later. */
const CLOCK_SKEW_MS = 5 * 60_000;

type PaymentInput = z.infer<typeof paymentRequest> & { paid_through_leader?: boolean; batch_id?: string };

export interface PaymentResult {
  payment_id: string;
  payment_no: string;
  loan_id: string;
  status: 'posted' | 'pending_confirmation';
  value_date: string;
  receipt_no: string | null;
  allocations: { instalment_no: number | null; component: string; amount: string }[];
  principal_outstanding: string;
  outstanding_after: string | null;
  /** What outstanding_after is made of, right after this payment. Interest of payments not yet due is not in it. */
  balance_after: { principal: string; interest_due: string; fees_and_penalties: string; total: string } | null;
  receipt_document: { id: string | null; status: string; reason?: string } | null;
  /** §18.7: 'closed' when this payment cleared everything; then the no-dues certificate. */
  loan_status: string;
  /** C-02: what of the money went to the loan and to savings, and the savings of this loan after it. */
  split: { loan: string; savings: string; savings_total: string };
  closure_document: { id: string | null; status: string; reason?: string } | null;
}

interface FollowupInput { loan_id: string; channel: string; contacted_at: string; outcome: string; promised_amount?: string; promised_date?: string; next_followup_at?: string; notes?: string; outside_hours_reason?: string }

interface Posted {
  receipt: QueuedReceipt;
  closure: QueuedDocument | null;
}

/** Documents a fresh payment queued, to render after commit. */
function queuedIds(r: PaymentResult): string[] {
  return [r.receipt_document, r.closure_document].filter((d) => d?.id && d.status === 'queued').map((d) => d!.id!);
}

interface Instalment {
  id: string;
  instalment_no: number;
  due_date: string;
  principal_due: string;
  interest_due: string;
  principal_paid: string;
  interest_paid: string;
}

/** C-02 and C-28: where one amount goes. The one place that splits a payment, for the box on the screen and for the ledger. */
export interface Split {
  parts: { instalment: Instalment; component: 'interest' | 'principal'; amount: Decimal }[];
  /** Overdue and current payments, less what is paid. */
  due: Decimal;
  /** The coming payments chosen with "Next week too". */
  ahead: { count: number; amount: Decimal };
  loan: Decimal;
  savings: Decimal;
}

/**
 * Splits money between the loan and savings. What goes to the loan is decided by what was due on the day it was paid.
 * `later` is what payments of later days have already paid on those instalments: a UPI payment confirmed late,
 * or cash typed in late, then pays the next ones that are due by now, and is not turned into savings.
 */
function splitPayment(all: Instalment[], order: readonly ('interest' | 'principal')[], amount: Decimal, valueDate: string, next: number, later: Decimal): Split {
  const now = todayIst();
  const sum = (list: Instalment[]) => list.reduce((t, i) => t.plus(owed(i)), new Decimal(0));
  const open = all.filter((i) => owed(i).gt(0));
  const payable = open.filter((i) => i.due_date <= valueDate || i.due_date <= now);
  const due = Decimal.min(sum(payable.filter((i) => i.due_date <= valueDate)).plus(later), sum(payable));
  const plan: Split['parts'] = [];
  const taken = new Map<string, Decimal>();
  const fill = (i: Instalment, most: Decimal) => {
    let left = most;
    for (const c of order) {
      const key = `${i.id}:${c}`;
      const open = new Decimal(c === 'interest' ? i.interest_due : i.principal_due).minus(c === 'interest' ? i.interest_paid : i.principal_paid).minus(taken.get(key) ?? 0);
      const take = Decimal.min(left, open);
      if (take.lte(0)) continue;
      plan.push({ instalment: i, component: c, amount: take });
      taken.set(key, (taken.get(key) ?? new Decimal(0)).plus(take));
      left = left.minus(take);
    }
    return most.minus(left);
  };
  let rest = due;
  for (const i of payable) rest = rest.minus(fill(i, rest));
  // "Next week too": the next ones that are not paid by now.
  const planned = (i: Instalment) => order.reduce((t, c) => t.plus(taken.get(`${i.id}:${c}`) ?? 0), new Decimal(0));
  const coming = open.filter((i) => owed(i).gt(planned(i))).filter((i) => i.due_date > valueDate).slice(0, next);
  const ahead = coming.reduce((t, i) => t.plus(fill(i, owed(i).minus(planned(i)))), new Decimal(0));
  let left = amount;
  const parts: Split['parts'] = [];
  for (const x of plan) {
    const take = Decimal.min(left, x.amount);
    if (take.lte(0)) break;
    parts.push({ ...x, amount: take });
    left = left.minus(take);
  }
  return { parts: together(parts), due, ahead: { count: coming.length, amount: ahead }, loan: amount.minus(left), savings: left };
}

/** One row for each instalment and kind, also when it was filled in two steps. */
function together(parts: Split['parts']): Split['parts'] {
  const out: Split['parts'] = [];
  for (const x of parts) {
    const same = out.find((y) => y.instalment.id === x.instalment.id && y.component === x.component);
    if (same) same.amount = same.amount.plus(x.amount);
    else out.push({ ...x });
  }
  return out;
}

const owed = (i: Instalment) => new Decimal(i.principal_due).minus(i.principal_paid).plus(i.interest_due).minus(i.interest_paid);

export type Leader = { customer_id: string; full_name: string; mobile: string };
/** C-20: who leads a group and a center today, with the number to call. */
const leaderOf = (from: RawBuilder<unknown>) => sql<Leader | null>`(SELECT json_build_object('customer_id', lc.id, 'full_name', lc.full_name, 'mobile', lc.primary_mobile) ${from} LIMIT 1)`;
const groupLeaderOf = (group: RawBuilder<unknown>) => leaderOf(sql`FROM group_leaders gl JOIN group_members gm ON gm.id = gl.group_member_id JOIN customers lc ON lc.id = gm.customer_id WHERE gl.group_id = ${group} AND gl.effective_to IS NULL`);
const centerLeaderOf = (center: RawBuilder<unknown>) => leaderOf(sql`FROM center_leaders cl JOIN customers lc ON lc.id = cl.customer_id WHERE cl.center_id = ${center} AND cl.effective_to IS NULL`);
const called = (p: Principal, l: Leader | null): Leader | null => l && { ...l, mobile: mobileFor(p, l.mobile) };

/**
 * §19 collection. One payment per member (never a lump sum); cash posts at once, UPI and bank
 * transfers wait for an admin who has seen the money (§19.5). Posting follows §19.2 in one
 * transaction: idempotency key, loan locked, missing interest demands posted, allocated oldest
 * instalment first in the loan's frozen component order, ledger credits, instalment cache rebuilt
 * from allocations, receipt number. The database checks payment = allocations = ledger at commit.
 * The receipt PDF is rendered after commit; if the pdf service is down it stays queued and is
 * retried, and the payment stands.
 */
@Injectable()
export class CollectionsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly scope: ScopeService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly idempotency: IdempotencyService,
    private readonly documents: DocumentsService,
    private readonly files: FilesService,
  ) {}

  private loanScope(principal: Principal, column = 'l.id') {
    const s = this.scope.of(principal);
    return !s.all ? sql`AND ${sql.ref(column)} IN (SELECT id FROM (${this.scope.loansOf(s)}) sc)` : sql``;
  }

  // ---------- Who is due, group sheet ----------

  async due(principal: Principal, q: z.infer<typeof collectionDueQuery>) {
    const date = q.date ?? todayIst();
    const page = decodeOffsetCursor(q.cursor, q.limit);
    const filters = sql`
      ${q.loan_id ? sql`AND l.id = ${q.loan_id}` : sql``}
      ${q.group_id ? sql`AND l.group_id = ${q.group_id}` : sql``}
      ${q.loan_type ? sql`AND l.loan_type = ${q.loan_type}` : sql``}
      ${q.agent_id ? sql`AND ${ScopeService.agentOfLoan()} = ${q.agent_id}` : sql``}
      ${this.loanScope(principal)}`;
    const base = sql`
      FROM loans l
      JOIN repayment_schedules s ON s.loan_id = l.id AND s.is_current
      JOIN repayment_instalments i ON i.schedule_id = s.id
      JOIN customers c ON c.id = l.customer_id
      LEFT JOIN groups g ON g.id = l.group_id
      WHERE l.status = 'active' AND i.due_date <= ${date} AND i.principal_paid + i.interest_paid < i.total_due ${filters}`;
    const total = await sql<{ n: string }>`SELECT count(DISTINCT l.id) AS n ${base}`.execute(this.db);
    const rows = await sql<Record<string, unknown>>`
      SELECT l.id AS loan_id, l.loan_no, l.loan_type, c.id AS customer_id, c.customer_code, c.full_name AS customer, c.primary_mobile, g.id AS group_id, g.name AS "group", ${groupLeaderOf(sql`g.id`)} AS group_leader,
             sum(CASE WHEN i.due_date = ${date} THEN i.total_due - i.principal_paid - i.interest_paid ELSE 0 END)::text AS due_today,
             sum(CASE WHEN i.due_date < ${date} THEN i.total_due - i.principal_paid - i.interest_paid ELSE 0 END)::text AS arrears,
             max(i.instalment_no) AS instalment_no, min(i.due_date)::text AS oldest_due_date,
             (SELECT coalesce(sum(p.amount), 0)::text FROM payments p WHERE p.loan_id = l.id AND p.status = 'pending_confirmation') AS pending_confirmation
      ${base}
      GROUP BY l.id, c.id, g.id
      ORDER BY g.name NULLS LAST, c.full_name, l.loan_no
      LIMIT ${page.limit} OFFSET ${page.offset}`.execute(this.db);
    return pageResult(
      rows.rows.map((r) => ({ ...r, group_leader: called(principal, r.group_leader as Leader | null), primary_mobile: mobileFor(principal, String(r.primary_mobile)), due_today: money(r.due_today), arrears: money(r.arrears), pending_confirmation: money(r.pending_confirmation), total_due: money(new Decimal(String(r.due_today)).plus(String(r.arrears))) })),
      page,
      Number(total.rows[0]?.n ?? 0),
    );
  }

  /** §19.3 sheet for one meeting date: what each member owed that day and what was collected. */
  async sheet(principal: Principal, groupId: string, date = todayIst()) {
    if (!(await this.scope.groupVisible(principal, groupId))) throw notFound();
    const g = await this.db
      .selectFrom('groups as g')
      .innerJoin('branches as b', 'b.id', 'g.branch_id')
      .innerJoin('centers as ce', 'ce.id', 'g.center_id')
      .innerJoin('v_group_meeting as mt', 'mt.group_id', 'g.id')
      .select(['g.id', 'g.name', 'g.group_code', 'g.photo_file_id', 'b.name as branch', 'ce.name as center', 'mt.place', 'mt.latitude', 'mt.longitude', groupLeaderOf(sql`g.id`).as('leader'), centerLeaderOf(sql`g.center_id`).as('center_leader')])
      .where('g.id', '=', groupId)
      .executeTakeFirstOrThrow();
    const agent = await sql<{ full_name: string }>`
      SELECT u.full_name FROM agent_assignments a JOIN users u ON u.id = a.agent_id
       WHERE a.effective_to IS NULL AND (a.group_id = ${groupId} OR a.center_id = (SELECT center_id FROM groups WHERE id = ${groupId}))
       ORDER BY (a.group_id IS NOT NULL) DESC LIMIT 1`.execute(this.db);
    const members = await sql<Record<string, string | number | null>>`
      SELECT l.id AS loan_id, l.loan_no, c.id AS customer_id, c.customer_code, c.full_name AS name, c.primary_mobile, l.sanctioned_amount::text AS sanctioned, coalesce(l.disbursed_amount, 0)::text AS disbursed,
             (SELECT count(*) FROM repayment_instalments x WHERE x.schedule_id = s.id)::int AS instalments,
             coalesce(sum(i.total_due - i.principal_paid - i.interest_paid) FILTER (WHERE i.due_date <= ${date}), 0)::text AS outstanding_to_date,
             coalesce(sum(i.principal_due - i.principal_paid) FILTER (WHERE i.due_date <= ${date}), 0)::text AS principal_to_date,
             coalesce(sum(i.interest_due - i.interest_paid) FILTER (WHERE i.due_date <= ${date}), 0)::text AS interest_to_date,
             coalesce(sum(i.total_due - i.principal_paid - i.interest_paid) FILTER (WHERE i.due_date < ${date}), 0)::text AS arrears,
             coalesce(sum(i.total_due - i.principal_paid - i.interest_paid), 0)::text AS outstanding,
             max(i.instalment_no) FILTER (WHERE i.due_date <= ${date}) AS payment_no,
             (SELECT coalesce(sum(p.amount), 0)::text FROM payments p WHERE p.loan_id = l.id AND p.status = 'posted' AND (p.collected_at AT TIME ZONE 'Asia/Kolkata')::date = ${date}) AS posted_today,
             (SELECT coalesce(sum(p.amount), 0)::text FROM payments p WHERE p.loan_id = l.id AND p.status = 'pending_confirmation' AND (p.collected_at AT TIME ZONE 'Asia/Kolkata')::date = ${date}) AS pending_today
        FROM loans l
        JOIN customers c ON c.id = l.customer_id
        JOIN repayment_schedules s ON s.loan_id = l.id AND s.is_current
        JOIN repayment_instalments i ON i.schedule_id = s.id
       WHERE l.group_id = ${groupId} AND (l.status = 'active' OR (l.status = 'closed' AND EXISTS (
               SELECT 1 FROM payments p WHERE p.loan_id = l.id AND p.status = 'posted' AND (p.collected_at AT TIME ZONE 'Asia/Kolkata')::date = ${date}))) ${this.loanScope(principal)}
       GROUP BY l.id, c.id, s.id
       ORDER BY c.full_name, l.loan_no`.execute(this.db);
    const rows = members.rows.map((m) => {
      // What the member owed at the start of the day = still owed + what was posted today.
      const due = new Decimal(String(m.outstanding_to_date)).plus(String(m.posted_today));
      const paid = new Decimal(String(m.posted_today)).plus(String(m.pending_today));
      const status = due.isZero() ? 'nothing_due' : paid.gte(due) ? 'paid' : paid.gt(0) ? 'partially_paid' : new Decimal(String(m.arrears)).gt(0) ? 'overdue' : 'due_today';
      return {
        loan_id: m.loan_id,
        loan_no: m.loan_no,
        customer_id: m.customer_id,
        customer_code: m.customer_code,
        name: m.name,
        primary_mobile: mobileFor(principal, String(m.primary_mobile)),
        payment_no: m.payment_no,
        due: due.toFixed(2),
        principal_due: money(m.principal_to_date),
        interest_due: money(m.interest_to_date),
        arrears: money(m.arrears),
        paid: paid.toFixed(2),
        pending_confirmation: money(m.pending_today),
        remaining: money(m.outstanding_to_date),
        outstanding: money(m.outstanding),
        status,
        _sanctioned: m.sanctioned,
        _disbursed: m.disbursed,
        _instalments: m.instalments,
      };
    });
    const sum = (f: (r: (typeof rows)[number]) => unknown) => money(rows.reduce((t, r) => t.plus(String(f(r))), new Decimal(0)));
    return {
      group_id: g.id,
      group_code: g.group_code,
      name: g.name,
      branch: g.branch,
      center: g.center,
      leader: called(principal, g.leader),
      center_leader: called(principal, g.center_leader),
      meeting: { place: g.place, latitude: g.latitude, longitude: g.longitude },
      agent: agent.rows[0]?.full_name ?? null,
      has_photo: Boolean(g.photo_file_id),
      date,
      payment_no: rows.reduce<number | null>((n, r) => (r.payment_no !== null && Number(r.payment_no) > (n ?? 0) ? Number(r.payment_no) : n), null),
      payments: rows.length ? Math.max(...rows.map((r) => Number(r._instalments))) : null,
      total_members: rows.length,
      total_sanctioned: sum((r) => r._sanctioned),
      total_disbursed: sum((r) => r._disbursed),
      principal_due: sum((r) => r.principal_due),
      interest_due: sum((r) => r.interest_due),
      total_due: sum((r) => r.due),
      collected: sum((r) => r.paid),
      short: money(Decimal.max(0, new Decimal(sum((r) => r.due)).minus(sum((r) => r.paid)))),
      outstanding: sum((r) => r.outstanding),
      paid_through_leader_allowed: await this.settings.get<boolean>('paid_through_leader_allowed'),
      members: rows.map(({ _sanctioned, _disbursed, _instalments, ...r }) => r),
    };
  }

  // ---------- Recording ----------

  /** POST /collections: one payment, retry-safe by Idempotency-Key and by client_uuid. */
  async record(ctx: RequestContext, key: string, b: PaymentInput) {
    if (!(await this.scope.loanVisible(ctx.principal!, b.loan_id))) throw notFound();
    const r = await this.recordSafely(ctx, 'collection.record', key, b);
    if (!r.replayed) this.documents.renderQueued(queuedIds(r.data));
    return { ...r.data, replayed: r.replayed };
  }

  private async recordSafely(ctx: RequestContext, endpoint: string, key: string, b: PaymentInput): Promise<{ replayed: boolean; data: PaymentResult }> {
    this.checkInput(b);
    // The phone sent the same entry again under another key: answer with the first result.
    const sameEntry = async () => {
      const prior = await this.db.selectFrom('payments').select(['id', 'loan_id', 'amount', 'collected_by']).where('client_uuid', '=', b.client_uuid).executeTakeFirst();
      if (!prior) return null;
      if (prior.loan_id !== b.loan_id || money(prior.amount) !== money(b.amount) || prior.collected_by !== ctx.principal!.userId) throw new AppError(422, 'idempotency_mismatch', { detail: 'This entry ID was already used for a different payment' });
      return { replayed: true, data: await this.result(this.db, prior.id) };
    };
    const seen = await sameEntry();
    if (seen) return seen;
    try {
      return await this.idempotency.run(ctx, endpoint, key, b, (trx) => this.create(trx, ctx, b));
    } catch (err) {
      if (isUniqueViolation(err, 'payments_client_uuid_key')) {
        const raced = await sameEntry();
        if (raced) return raced;
      }
      if (isUniqueViolation(err, 'ux_payment_txn_ref')) throw new AppError(409, 'reference_in_use', { detail: 'This UPI or bank reference is already recorded on this loan' });
      throw err;
    }
  }

  private checkInput(b: PaymentInput) {
    if (b.payment_mode !== 'cash' && !b.transaction_reference) throw new AppError(422, 'reference_required', { errors: [{ field: 'transaction_reference', message: 'Enter the UTR or reference of the transfer' }] });
    if (new Date(b.collected_at).getTime() > Date.now() + CLOCK_SKEW_MS) throw invalid('collected_at', 'Cannot be in the future');
  }

  private async create(trx: Executor, ctx: RequestContext, b: PaymentInput): Promise<PaymentResult> {
    const me = ctx.principal!.userId;
    const loan = await this.lockLoan(trx, b.loan_id);
    if (b.paid_through_leader) {
      if (loan.loan_type !== 'group') throw invalid('paid_through_leader', 'Only for group loans');
      if (!(await this.settings.get<boolean>('paid_through_leader_allowed', trx))) throw invalid('paid_through_leader', 'Payment through the group leader is not allowed');
    }
    if (b.payments_before !== undefined) await this.nothingNew(trx, loan.id, b.payments_before);
    const valueDate = todayIst(new Date(b.collected_at));
    await this.checkAmount(trx, loan.id, new Decimal(b.amount), valueDate, b.next_payments ?? 0);
    const paymentNo = await nextYearlyNumber(trx, 'payment', 'NWP');
    const cash = b.payment_mode === 'cash';
    const p = await trx
      .insertInto('payments')
      .values({
        payment_no: paymentNo,
        client_uuid: b.client_uuid,
        loan_id: loan.id,
        collection_batch_id: b.batch_id ?? null,
        amount: money(b.amount),
        payment_mode: b.payment_mode,
        transaction_reference: b.transaction_reference ?? null,
        paid_by_name: b.paid_by_name ?? null,
        paid_through_leader: b.paid_through_leader ?? false,
        collected_by: me,
        recorded_role: recorderRole(ctx.principal!),
        collected_at: new Date(b.collected_at),
        status: cash ? 'posted' : 'pending_confirmation',
        remarks: b.remarks ?? null,
        next_payments: b.next_payments ?? 0,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.audit.write(ctx, { action: 'payment.record', entityType: 'payment', entityId: p.id, after: { payment_no: paymentNo, loan: loan.loan_no, amount: money(b.amount), mode: b.payment_mode, reference: b.transaction_reference ?? null, value_date: valueDate, batch_id: b.batch_id ?? null } }, trx);
    let posted: Posted | null = null;
    if (cash) posted = await this.post(trx, ctx, p.id, loan, valueDate);
    const doc = posted?.receipt ?? null;
    const closure = posted?.closure ?? null;
    return {
      ...(await this.result(trx, p.id)),
      receipt_document: doc && { id: doc.id, status: doc.status, ...(doc.reason ? { reason: doc.reason } : {}) },
      ...(closure ? { closure_document: { id: closure.id, status: closure.status, ...(closure.reason ? { reason: closure.reason } : {}) } } : {}),
    };
  }

  /** Two people with the same loan open: the second is told of the first payment before anything more is taken. */
  private async nothingNew(trx: Executor, loanId: string, before: number) {
    if ((await this.countPayments(trx, loanId)) === before) return;
    const p = await this.latestPayment(trx, loanId);
    throw new AppError(409, 'loan_changed', { detail: `${p ? `${rupees(p.amount)} was entered by ${p.by} at ${p.at} on ${dateWords(p.on)}` : 'The payments of this loan have changed'}. Look at what is due now. Save again only if more money was paid` });
  }

  private async countPayments(db: Executor, loanId: string) {
    return Number((await db.selectFrom('payments').select((eb) => eb.fn.countAll<string>().as('n')).where('loan_id', '=', loanId).executeTakeFirstOrThrow()).n);
  }

  /** The payment entered last, by the time it was entered. `counting`: not one that was rejected or taken back. */
  private async latestPayment(db: Executor, loanId: string, counting = false) {
    const p = await db.selectFrom('payments as p').innerJoin('users as u', 'u.id', 'p.collected_by').select(['p.amount', 'p.received_at', 'p.status', 'u.full_name']).where('p.loan_id', '=', loanId).$if(counting, (q) => q.where('p.status', 'in', ['posted', 'pending_confirmation'])).orderBy('p.received_at', 'desc').limit(1).executeTakeFirst();
    if (!p) return null;
    const at = p.received_at as Date;
    return { amount: money(p.amount), by: p.full_name, on: todayIst(at), at: new Date(at.getTime() + 330 * 60_000).toISOString().slice(11, 16) };
  }

  private async lockLoan(trx: Executor, loanId: string) {
    const loan = await trx.selectFrom('loans').select(['id', 'loan_no', 'loan_type', 'status', 'branch_id']).where('id', '=', loanId).forUpdate().executeTakeFirst();
    if (!loan) throw notFound();
    if (loan.status !== 'active') throw new AppError(409, 'loan_not_active', { detail: `Payments are taken only on an active loan; this one is ${loan.status}` });
    return loan;
  }

  private async instalments(trx: Executor, loanId: string): Promise<Instalment[]> {
    const rows = await trx
      .selectFrom('repayment_instalments as i')
      .innerJoin('repayment_schedules as s', (j) => j.onRef('s.id', '=', 'i.schedule_id').on('s.is_current', '=', true))
      .select(['i.id', 'i.instalment_no', 'i.due_date', 'i.principal_due', 'i.interest_due', 'i.principal_paid', 'i.interest_paid'])
      .where('i.loan_id', '=', loanId)
      .orderBy('i.instalment_no')
      .execute();
    return rows.map((r) => ({ ...r, due_date: String(r.due_date).slice(0, 10) }));
  }

  /** The order interest and principal are paid in, from the loan's own terms. No fee or penalty is ever set against a payment. */
  private async order(db: Executor, loanId: string) {
    const terms = await db.selectFrom('loan_terms').select('allocation_order').where('loan_id', '=', loanId).executeTakeFirst();
    return (terms?.allocation_order ?? ['interest', 'principal']).filter((c): c is 'interest' | 'principal' => c === 'interest' || c === 'principal');
  }

  /**
   * C-02: anything above the loan amount due goes to savings, without a limit. "Next week too" needs the
   * exact amount of the coming payments, so nobody thinks a week is paid when it is not. Less than the amount due follows the
   * partial_payment_allowed setting (Q-39).
   */
  private async checkAmount(trx: Executor, loanId: string, amount: Decimal, valueDate: string, next: number) {
    const s = splitPayment(await this.instalments(trx, loanId), ['interest', 'principal'], amount, valueDate, next, await this.paidLater(trx, loanId, valueDate));
    if (next > 0) {
      const waits = await this.waiting(trx, loanId);
      if (waits.gt(0)) throw invalid('next_payments', `${rupees(waits.toFixed(2))} still waits to be checked. Check it first, then pay ahead`);
    }
    if (next > 0) {
      if (s.ahead.count < next) throw invalid('next_payments', s.ahead.count ? `Only ${s.ahead.count} more to pay` : 'Nothing more to pay ahead');
      const needed = s.due.plus(s.ahead.amount);
      if (amount.lt(needed)) throw invalid('amount', `${rupees(needed.toFixed(2))} pays everything due and the next ${next === 1 ? 'one' : next}`);
    }
    if (s.savings.gt(0) && !(await this.settings.get<boolean>('savings_enabled', trx))) {
      throw new AppError(422, 'amount_exceeds_due', { detail: `Due on ${dateWords(valueDate)}: ${rupees(s.due.toFixed(2))}. Savings are switched off, so no more than that can be taken`, errors: [{ field: 'amount', message: `At most ${rupees(s.due.plus(s.ahead.amount).toFixed(2))}` }] });
    }
    if (amount.lt(s.due) && !(await this.settings.get<boolean>('partial_payment_allowed', trx))) {
      throw new AppError(422, 'partial_not_allowed', { errors: [{ field: 'amount', message: `Collect the full ${rupees(s.due.toFixed(2))}` }] });
    }
  }

  /** What payments of later days have paid on the instalments that were due by this day. */
  private async paidLater(db: Executor, loanId: string, valueDate: string) {
    if (valueDate >= todayIst()) return new Decimal(0);
    const r = await sql<{ n: string }>`
      SELECT coalesce(sum(a.amount), 0)::text AS n FROM payment_allocations a JOIN payments p ON p.id = a.payment_id JOIN repayment_instalments i ON i.id = a.instalment_id
       WHERE p.loan_id = ${loanId} AND p.status = 'posted' AND i.due_date <= ${valueDate}::date AND (p.collected_at AT TIME ZONE 'Asia/Kolkata')::date > ${valueDate}::date`.execute(db);
    return new Decimal(r.rows[0]!.n);
  }

  /** UPI and bank payments of this loan that nobody has checked yet. */
  private async waiting(db: Executor, loanId: string) {
    return new Decimal((await db.selectFrom('payments').select(sql<string>`coalesce(sum(amount), 0)::text`.as('n')).where('loan_id', '=', loanId).where('status', '=', 'pending_confirmation').executeTakeFirstOrThrow()).n);
  }

  /** What the Collect box shows while the amount is typed. Saves nothing. */
  async quote(principal: Principal, loanId: string, q: z.infer<typeof paymentQuoteQuery>) {
    if (!(await this.scope.loanVisible(principal, loanId))) throw notFound();
    const date = q.date ?? todayIst();
    const all = await this.instalments(this.db, loanId);
    const order = await this.order(this.db, loanId);
    const next = q.next_payments;
    const later = await this.paidLater(this.db, loanId, date);
    const plain = splitPayment(all, order, new Decimal(0), date, next, later);
    const pending = await this.waiting(this.db, loanId);
    // Money that still waits to be checked is not asked for a second time.
    const full = Decimal.max(0, plain.due.plus(plain.ahead.amount).minus(pending));
    const s = splitPayment(all, order, new Decimal(q.amount ?? full), date, next, later);
    const loan = await this.db.selectFrom('loans as l').innerJoin('v_savings as v', 'v.loan_id', 'l.id').select(['l.usual_savings', 'v.balance']).where('l.id', '=', loanId).executeTakeFirstOrThrow();
    const left = s.due.plus(s.ahead.amount).minus(s.loan);
    const last = await this.latestPayment(this.db, loanId, true);
    return {
      /** Sent back with the payment, so a payment entered meanwhile on another screen is noticed. */
      payments: await this.countPayments(this.db, loanId),
      taken_today: last && last.on === todayIst() ? { amount: last.amount, at: last.at, by: last.by } : null,
      date,
      due: s.due.toFixed(2),
      ahead: { count: s.ahead.count, amount: s.ahead.amount.toFixed(2) },
      /** Everything due and chosen ahead: what the amount box starts with. */
      full: full.toFixed(2),
      loan: s.loan.toFixed(2),
      savings: s.savings.toFixed(2),
      still_due: Decimal.max(0, left).toFixed(2),
      savings_total: money(loan.balance),
      savings_after: new Decimal(String(loan.balance)).plus(s.savings).toFixed(2),
      usual_savings: money(loan.usual_savings),
      coming: all.filter((i) => i.due_date > date && owed(i).gt(0)).map((i) => ({ instalment_no: i.instalment_no, due_date: i.due_date, amount: owed(i).toFixed(2) })),
      pending_confirmation: pending.toFixed(2),
    };
  }

  /**
   * Posts a payment that is already saved: interest demands up to its date, allocations, ledger
   * credits, instalment cache, receipt. Call with the loan row locked.
   */
  private async post(trx: Executor, ctx: RequestContext, paymentId: string, loan: { id: string; branch_id: string }, valueDate: string): Promise<Posted> {
    const me = ctx.principal!.userId;
    const pay = await trx.selectFrom('payments').select(['amount', 'payment_no', 'next_payments']).where('id', '=', paymentId).executeTakeFirstOrThrow();
    await postInterestDemands(trx, loan.id, valueDate, `posted with payment ${pay.payment_no}`, me);
    const { parts, savings } = splitPayment(await this.instalments(trx, loan.id), await this.order(trx, loan.id), new Decimal(pay.amount), valueDate, pay.next_payments, await this.paidLater(trx, loan.id, valueDate));
    // An instalment paid before its day: its interest is charged now, so the loan never shows less than it owes.
    const early = [...new Set(parts.filter((p) => p.instalment.due_date > valueDate).map((p) => p.instalment.id))];
    if (early.length) await postInterestEarly(trx, loan.id, early, valueDate, paymentId, pay.payment_no, me);
    const postingId = randomUUID();
    for (const part of parts) {
      await trx.insertInto('payment_allocations').values({ payment_id: paymentId, instalment_id: part.instalment.id, component: part.component, amount: part.amount.toFixed(2) }).execute();
      await trx
        .insertInto('loan_ledger')
        .values({
          loan_id: loan.id,
          posting_id: postingId,
          entry_type: 'payment',
          component: part.component,
          credit: part.amount.toFixed(2),
          value_date: valueDate,
          instalment_id: part.instalment.id,
          payment_id: paymentId,
          narration: `Payment ${pay.payment_no}, instalment ${part.instalment.instalment_no} ${part.component}`,
          posted_by: me,
        })
        .execute();
    }
    if (savings.gt(0)) {
      await trx.insertInto('savings_ledger').values({ loan_id: loan.id, entry_type: 'collected', credit: savings.toFixed(2), value_date: valueDate, payment_id: paymentId, narration: `Savings with payment ${pay.payment_no}`, posted_by: me }).execute();
    }
    await this.rebuildPaid(trx, loan.id);

    const branch = await trx.selectFrom('branches').select('code').where('id', '=', loan.branch_id).executeTakeFirstOrThrow();
    const receiptNo = await nextYearlyNumber(trx, `receipt:${branch.code}`, `NWR-${branch.code}`);
    const bal = await this.balances(trx, loan.id);
    const receipt = await trx
      .insertInto('collection_receipts')
      .values({ receipt_no: receiptNo, payment_id: paymentId, language: 'en', outstanding_after: bal.owed })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.audit.write(ctx, { action: 'payment.post', entityType: 'payment', entityId: paymentId, after: { receipt_no: receiptNo, value_date: valueDate, savings: savings.toFixed(2), allocations: parts.map((p) => ({ instalment: p.instalment.instalment_no, component: p.component, amount: p.amount.toFixed(2) })), outstanding_after: bal.owed } }, trx);
    const doc = await this.documents.queueReceipt(trx, ctx, paymentId);
    if (doc.id) await trx.updateTable('collection_receipts').set({ generated_document_id: doc.id }).where('id', '=', receipt.id).execute();
    const closure = await this.closeIfPaid(trx, ctx, loan.id, paymentId);
    return { receipt: doc, closure };
  }

  /**
   * §18.7 scheduled closure: when principal, due interest, fees and penalties are all zero and no
   * instalment is left owing, the loan closes in the same transaction as the payment that cleared
   * it, and the no-dues certificate is queued. Early closure and settlement stay blocked (Q-35, Q-47).
   */
  private async closeIfPaid(trx: Executor, ctx: RequestContext, loanId: string, paymentId: string): Promise<QueuedDocument | null> {
    const loan = await trx.selectFrom('loans').select('status').where('id', '=', loanId).executeTakeFirstOrThrow();
    if (loan.status !== 'active') return null;
    const bal = await this.balances(trx, loanId);
    if (!new Decimal(bal.owed).isZero()) return null;
    const open = (await this.instalments(trx, loanId)).filter((i) => owed(i).gt(0));
    if (open.length) return null;
    const now = new Date();
    await trx.updateTable('loans').set({ status: 'closed', closed_at: now, closure_type: 'scheduled', version: sql<number>`version + 1` }).where('id', '=', loanId).where('status', '=', 'active').execute();
    await this.audit.write(ctx, { action: 'loan.close', entityType: 'loan', entityId: loanId, before: { status: 'active' }, after: { status: 'closed', closure_type: 'scheduled', closed_at: now.toISOString(), by_payment: paymentId, balances: bal } }, trx);
    const cert = await this.documents.queue(trx, ctx, 'CLOSURE_CERTIFICATE', loanId);
    if (cert.status === 'not_generated') {
      // Rule 8: the loan is closed; the missing certificate is said, recorded and alerted, not hidden.
      await this.audit.write(ctx, { action: 'document.not_generated', entityType: 'loan', entityId: loanId, after: { template: 'CLOSURE_CERTIFICATE', reason: cert.reason } }, trx);
      await notifyAdmins(trx, 'closure_certificate_not_generated', { loan_id: loanId, reason: cert.reason }, null);
    }
    return cert;
  }

  /**
   * A reversal un-paid a closed loan: it reopens to active (closed_at and closure_type cleared) and
   * every closure certificate is voided. Both steps are audited.
   */
  private async reopenIfUnpaid(trx: Executor, ctx: RequestContext, loanId: string, reason: string): Promise<boolean> {
    const loan = await trx.selectFrom('loans').select(['status', 'closed_at', 'closure_type']).where('id', '=', loanId).executeTakeFirstOrThrow();
    if (loan.status !== 'closed') return false;
    const bal = await this.balances(trx, loanId);
    if (new Decimal(bal.owed).isZero() && !(await this.instalments(trx, loanId)).some((i) => owed(i).gt(0))) return false;
    await trx.updateTable('loans').set({ status: 'active', closed_at: null, closure_type: null, version: sql<number>`version + 1` }).where('id', '=', loanId).execute();
    await this.audit.write(ctx, { action: 'loan.reopen', entityType: 'loan', entityId: loanId, before: { status: 'closed', closed_at: (loan.closed_at as Date).toISOString(), closure_type: loan.closure_type }, after: { status: 'active', balances: bal }, reason }, trx);
    await this.documents.voidClosureCertificates(trx, ctx, loanId, `Loan reopened: ${reason}`);
    return true;
  }

  /** repayment_instalments paid columns are a cache of the allocations (T-14). */
  private async rebuildPaid(trx: Executor, loanId: string) {
    await sql`
      UPDATE repayment_instalments i SET
        principal_paid = coalesce((SELECT sum(a.amount) FROM payment_allocations a WHERE a.instalment_id = i.id AND a.component = 'principal'), 0),
        interest_paid  = coalesce((SELECT sum(a.amount) FROM payment_allocations a WHERE a.instalment_id = i.id AND a.component = 'interest'), 0)
      WHERE i.loan_id = ${loanId}`.execute(trx);
  }

  private async balances(db: Executor, loanId: string) {
    const b = await db
      .selectFrom('v_loan_balances')
      .select(['principal_outstanding', 'interest_due_unpaid', 'fees_due_unpaid', 'penalty_due_unpaid'])
      .where('loan_id', '=', loanId)
      .executeTakeFirstOrThrow();
    const owed = new Decimal(String(b.principal_outstanding)).plus(String(b.interest_due_unpaid)).plus(String(b.fees_due_unpaid)).plus(String(b.penalty_due_unpaid));
    return { principal: money(b.principal_outstanding), interest: money(b.interest_due_unpaid), owed: owed.toFixed(2) };
  }

  /**
   * The loan's balance right after one payment, from the append-only ledger, so a receipt opened
   * months later still explains its own total. Entries are numbered in the order they were posted.
   */
  private async balanceAfter(db: Executor, loanId: string, paymentId: string) {
    const r = await sql<{ principal: string; interest_due: string; fees_and_penalties: string; total: string }>`
      SELECT coalesce(sum(debit - credit) FILTER (WHERE component = 'principal'), 0)::numeric(14,2)::text AS principal,
             coalesce(sum(debit - credit) FILTER (WHERE component = 'interest'), 0)::numeric(14,2)::text AS interest_due,
             coalesce(sum(debit - credit) FILTER (WHERE component IN ('fee', 'penalty')), 0)::numeric(14,2)::text AS fees_and_penalties,
             coalesce(sum(debit - credit) FILTER (WHERE component <> 'advance'), 0)::numeric(14,2)::text AS total
        FROM loan_ledger
       WHERE loan_id = ${loanId} AND id <= coalesce(
               (SELECT max(id) FROM loan_ledger WHERE payment_id = ${paymentId} AND entry_type = 'payment'),
               -- Everything went to savings: the loan stood as it did when the receipt was written.
               (SELECT max(x.id) FROM loan_ledger x WHERE x.loan_id = ${loanId} AND x.posted_at <= (SELECT r.issued_at FROM collection_receipts r WHERE r.payment_id = ${paymentId})))`.execute(db);
    return r.rows[0]!;
  }

  private async result(db: Executor, paymentId: string): Promise<PaymentResult> {
    const p = await db
      .selectFrom('payments as p')
      .leftJoin('collection_receipts as r', 'r.payment_id', 'p.id')
      .select(['p.id', 'p.payment_no', 'p.loan_id', 'p.status', 'p.collected_at', 'r.receipt_no', 'r.outstanding_after', 'r.generated_document_id'])
      .where('p.id', '=', paymentId)
      .executeTakeFirstOrThrow();
    const alloc = await db
      .selectFrom('payment_allocations as a')
      .leftJoin('repayment_instalments as i', 'i.id', 'a.instalment_id')
      .select(['i.instalment_no', 'a.component', 'a.amount'])
      .where('a.payment_id', '=', paymentId)
      .where('a.amount', '>', '0')
      .orderBy('i.instalment_no')
      .execute();
    const doc = p.generated_document_id ? await db.selectFrom('generated_documents').select(['id', 'status']).where('id', '=', p.generated_document_id).executeTakeFirst() : null;
    const loan = await db.selectFrom('loans').select('status').where('id', '=', p.loan_id).executeTakeFirstOrThrow();
    const cert =
      loan.status === 'closed'
        ? await db
            .selectFrom('generated_documents as g')
            .innerJoin('document_templates as t', 't.id', 'g.template_id')
            .select(['g.id', 'g.status'])
            .where('g.loan_id', '=', p.loan_id)
            .where('t.code', '=', 'CLOSURE_CERTIFICATE')
            .where('g.voided_at', 'is', null)
            .orderBy('g.generated_at', 'desc')
            .executeTakeFirst()
        : null;
    return {
      payment_id: p.id,
      payment_no: p.payment_no,
      loan_id: p.loan_id,
      status: p.status as PaymentResult['status'],
      value_date: todayIst(p.collected_at as Date),
      receipt_no: p.receipt_no,
      allocations: alloc.map((a) => ({ instalment_no: a.instalment_no, component: a.component, amount: money(a.amount) })),
      principal_outstanding: (await this.balances(db, p.loan_id)).principal,
      outstanding_after: p.outstanding_after === null ? null : money(p.outstanding_after),
      balance_after: p.outstanding_after === null ? null : await this.balanceAfter(db, p.loan_id, paymentId),
      receipt_document: doc ? { id: doc.id, status: doc.status } : null,
      split: await splitOf(db, p.loan_id, paymentId),
      loan_status: loan.status,
      closure_document: cert ? { id: cert.id, status: cert.status } : null,
    };
  }

  /**
   * POST /collections/group (§19.3): one payment per paying member, joined by the batch id. The
   * counted total must match; each line then posts on its own, so one failure does not stop the
   * rest. Members who paid nothing get no payment, only a follow-up with the reason.
   */
  async recordGroup(ctx: RequestContext, b: z.infer<typeof groupCollectionRequest>) {
    if (!(await this.scope.groupVisible(ctx.principal!, b.group_id))) throw notFound();
    const lines = b.lines.reduce((t, l) => t.plus(l.amount), new Decimal(0));
    if (!lines.eq(b.confirmed_total)) throw new AppError(422, 'total_mismatch', { detail: `The lines add up to ${rupees(lines.toFixed(2))}, but the counted total is ${rupees(new Decimal(b.confirmed_total).toFixed(2))}`, errors: [{ field: 'confirmed_total', message: `Lines total ${rupees(lines.toFixed(2))}` }] });
    const ids = [...b.lines.map((l) => l.loan_id), ...b.unpaid.map((u) => u.loan_id)];
    if (new Set(ids).size !== ids.length) throw invalid('lines', 'Each member appears once');
    const members = ids.length ? await this.db.selectFrom('loans').select('id').where('group_id', '=', b.group_id).where('id', 'in', ids).execute() : [];
    const outside = ids.filter((id) => !members.some((m) => m.id === id));
    if (outside.length) throw invalid('lines', `Not loans of this group: ${outside.join(', ')}`);

    const results: Record<string, unknown>[] = [];
    const docs: string[] = [];
    for (const l of b.lines) {
      try {
        if (!(await this.scope.loanVisible(ctx.principal!, l.loan_id))) throw notFound();
        const r = await this.recordSafely(ctx, 'collection.group-line', l.client_uuid, { ...l, collected_at: b.collected_at, batch_id: b.batch_id });
        if (!r.replayed) docs.push(...queuedIds(r.data));
        results.push({ loan_id: l.loan_id, client_uuid: l.client_uuid, status: r.data.status, payment_id: r.data.payment_id, payment_no: r.data.payment_no, receipt_no: r.data.receipt_no, replayed: r.replayed });
      } catch (err) {
        if (!(err instanceof AppError)) throw err;
        results.push({ loan_id: l.loan_id, client_uuid: l.client_uuid, status: 'failed', code: err.code, detail: err.message });
      }
    }
    const unpaid: Record<string, unknown>[] = [];
    for (const u of b.unpaid) {
      try {
        // Sending the sheet again must not log the same contact twice.
        const prior = await this.db.selectFrom('followups').select('id').where('loan_id', '=', u.loan_id).where('contacted_at', '=', new Date(b.collected_at)).where('outcome', '=', u.reason).where('agent_id', '=', ctx.principal!.userId).executeTakeFirst();
        if (prior) {
          unpaid.push({ loan_id: u.loan_id, status: 'recorded', followup_id: prior.id, replayed: true });
          continue;
        }
        const f = await this.recordFollowup(ctx, undefined, { loan_id: u.loan_id, channel: 'meeting', contacted_at: b.collected_at, outcome: u.reason, notes: u.notes ?? 'Paid nothing at the group meeting', promised_date: u.promised_date }, { fromSheet: true });
        unpaid.push({ loan_id: u.loan_id, status: 'recorded', followup_id: f.id });
      } catch (err) {
        if (!(err instanceof AppError)) throw err;
        unpaid.push({ loan_id: u.loan_id, status: 'failed', code: err.code, detail: err.message });
      }
    }
    this.documents.renderQueued(docs);
    const failed = results.filter((r) => r.status === 'failed').length + unpaid.filter((u) => u.status === 'failed').length;
    return { status: failed ? 207 : 201, data: { batch_id: b.batch_id, posted: results.filter((r) => r.status === 'posted').length, pending_confirmation: results.filter((r) => r.status === 'pending_confirmation').length, failed, results, unpaid } };
  }

  /** "Did not pay" (C-28): the reason and the promised day are kept as a follow-up of today's meeting. */
  async notPaid(ctx: RequestContext, key: string | undefined, b: z.infer<typeof notPaidRequest>) {
    const l = await this.db.selectFrom('loans').select('status').where('id', '=', b.loan_id).executeTakeFirst();
    if (l && l.status !== 'active' && (await this.scope.loanVisible(ctx.principal!, b.loan_id))) throw new AppError(409, 'loan_not_active', { detail: `The loan is ${l.status}` });
    return this.idempotency.once(ctx, 'collection.not_paid', key, b, (trx) => this.saveFollowup(trx, ctx, { loan_id: b.loan_id, channel: 'meeting', contacted_at: new Date().toISOString(), outcome: b.reason, notes: b.notes ?? 'Did not pay', promised_date: b.promised_date, promised_amount: b.promised_amount, outside_hours_reason: b.outside_hours_reason }));
  }

  // ---------- Lists and confirmation ----------

  async list(principal: Principal, q: z.infer<typeof paymentListQuery>) {
    const page = decodeOffsetCursor(q.cursor, q.limit);
    const filters = sql`
      ${q.status ? sql`AND p.status = ${q.status}` : sql``}
      ${q.mode ? sql`AND p.payment_mode = ${q.mode}` : sql``}
      ${q.loan_id ? sql`AND p.loan_id = ${q.loan_id}` : sql``}
      ${q.agent_id ? sql`AND p.collected_by = ${q.agent_id}` : sql``}
      ${q.batch_id ? sql`AND p.collection_batch_id = ${q.batch_id}` : sql``}
      ${q.from ? sql`AND (p.collected_at AT TIME ZONE 'Asia/Kolkata')::date >= ${q.from}` : sql``}
      ${q.to ? sql`AND (p.collected_at AT TIME ZONE 'Asia/Kolkata')::date <= ${q.to}` : sql``}
      ${this.loanScope(principal, 'p.loan_id')}`;
    const base = sql`FROM payments p JOIN loans l ON l.id = p.loan_id JOIN customers c ON c.id = l.customer_id JOIN users u ON u.id = p.collected_by LEFT JOIN groups g ON g.id = l.group_id LEFT JOIN collection_receipts r ON r.payment_id = p.id WHERE true ${filters}`;
    const total = await sql<{ n: string }>`SELECT count(*) AS n ${base}`.execute(this.db);
    const rows = await sql<Record<string, unknown>>`
      SELECT p.id, p.payment_no, p.amount::text, p.payment_mode, p.transaction_reference, p.status, p.collected_at, p.received_at, p.paid_through_leader, p.collection_batch_id,
             (p.collected_at AT TIME ZONE 'Asia/Kolkata')::date::text AS value_date,
             l.id AS loan_id, l.loan_no, c.full_name AS customer, c.customer_code, g.name AS "group", u.full_name AS collected_by_name, p.collected_by, ${confirmerOf} AS confirmer,
             r.receipt_no, r.voided_at, p.next_payments,
             (SELECT coalesce(sum(a.amount), 0) FROM payment_allocations a WHERE a.payment_id = p.id AND a.amount > 0)::numeric(14,2)::text AS to_loan,
             (SELECT coalesce(sum(v.credit), 0) FROM savings_ledger v WHERE v.payment_id = p.id)::numeric(14,2)::text AS to_savings,
             (SELECT x.id FROM payment_reversals x WHERE x.payment_id = p.id AND x.status = 'requested') AS open_reversal_id,
             CASE WHEN p.transaction_reference IS NOT NULL THEN (SELECT json_build_object('count', count(*), 'total', sum(o.amount)::text) FROM payments o WHERE o.payment_mode = p.payment_mode AND o.transaction_reference = p.transaction_reference AND o.status <> 'rejected') END AS same_reference
      ${base}
      ORDER BY p.collected_at DESC, p.payment_no DESC
      LIMIT ${page.limit} OFFSET ${page.offset}`.execute(this.db);
    // The screens draw the Confirm button from this, so they never offer it to someone the server refuses.
    const refusal = (r: Record<string, unknown>) => (r.status === 'pending_confirmation' ? whyNotConfirm(r as { collected_by: string; confirmer: Confirmer }, principal)?.detail ?? null : null);
    return pageResult(rows.rows.map((r) => ({ ...r, amount: money(r.amount), cannot_confirm: refusal(r) })), page, Number(total.rows[0]?.n ?? 0));
  }

  async get(principal: Principal, id: string) {
    const p = await this.db.selectFrom('payments').select(['id', 'loan_id', 'paid_by_name', 'remarks']).where('id', '=', id).executeTakeFirst();
    if (!p || !(await this.scope.loanVisible(principal, p.loan_id))) throw notFound();
    const row = ((await this.list(principal, { loan_id: p.loan_id, limit: 100 })).data as Record<string, unknown>[]).find((r) => r.id === id) ?? {};
    const reversals = await this.db
      .selectFrom('payment_reversals as x')
      .innerJoin('users as u', 'u.id', 'x.requested_by')
      .leftJoin('users as d', 'd.id', 'x.decided_by')
      .select(['x.id', 'x.status', 'x.reason', 'x.requested_at', 'u.full_name as requested_by', 'x.decided_at', 'd.full_name as decided_by', 'x.decision_remarks'])
      .where('x.payment_id', '=', id)
      .orderBy('x.requested_at')
      .execute();
    const confirmation = await this.db.selectFrom('payment_confirmations as k').innerJoin('users as u', 'u.id', 'k.decided_by').select(['k.decision', 'k.remarks', 'k.decided_at', 'u.full_name as decided_by']).where('k.payment_id', '=', id).executeTakeFirst();
    return { ...row, ...(await this.result(this.db, id)), paid_by_name: p.paid_by_name, remarks: p.remarks, reversals, confirmation: confirmation ?? null };
  }

  /** §19.5: someone who has seen the money on the statement posts it; otherwise rejects it (no effect). Who that is: confirmer.ts. */
  async confirm(ctx: RequestContext, id: string, b: z.infer<typeof confirmPaymentRequest>) {
    const p0 = await this.db.selectFrom('payments').select(['id', 'loan_id']).where('id', '=', id).executeTakeFirst();
    if (!p0 || !(await this.scope.loanVisible(ctx.principal!, p0.loan_id))) throw notFound();
    const out = await this.db.transaction().execute(async (trx) => {
      const loan = await trx.selectFrom('loans').select(['id', 'loan_no', 'status', 'branch_id']).where('id', '=', p0.loan_id).forUpdate().executeTakeFirstOrThrow();
      const p = await trx.selectFrom('payments as p').select(['p.id', 'p.status', 'p.amount', 'p.collected_at', 'p.payment_no', 'p.collected_by', confirmerOf.as('confirmer')]).where('p.id', '=', id).forUpdate().executeTakeFirstOrThrow();
      const no = whyNotConfirm(p, ctx.principal!);
      if (no) throw new AppError(403, no.code, { detail: no.detail });
      if (p.status !== 'pending_confirmation') throw new AppError(409, 'not_pending', { detail: `This payment is ${p.status}` });
      await trx.insertInto('payment_confirmations').values({ payment_id: id, decision: b.decision, remarks: b.remarks ?? null, decided_by: ctx.principal!.userId }).execute();
      let doc: Posted | null = null;
      if (b.decision === 'posted') {
        // The loan may have closed while this waited: the money is the borrower's, so it goes to savings and is returned with them.
        if (loan.status !== 'active' && loan.status !== 'closed') throw new AppError(409, 'loan_not_active', { detail: `The loan is ${loan.status}; reject this payment instead` });
        const valueDate = todayIst(p.collected_at as Date);
        await trx.updateTable('payments').set({ status: 'posted' }).where('id', '=', id).execute();
        doc = await this.post(trx, ctx, id, loan, valueDate);
      } else {
        await trx.updateTable('payments').set({ status: 'rejected' }).where('id', '=', id).execute();
      }
      await this.audit.write(ctx, { action: b.decision === 'posted' ? 'payment.confirm' : 'payment.reject', entityType: 'payment', entityId: id, before: { status: 'pending_confirmation' }, after: { status: b.decision, remarks: b.remarks ?? null } }, trx);
      return { doc, result: await this.result(trx, id) };
    });
    this.documents.renderQueued([out.doc?.receipt.id, out.doc?.closure?.id].filter((x): x is string => !!x));
    return { id, status: b.decision, receipt_no: out.result.receipt_no, allocations: out.result.allocations, principal_outstanding: out.result.principal_outstanding, loan_status: out.result.loan_status };
  }

  // ---------- Reversal (§19.6) ----------

  async requestReversal(ctx: RequestContext, paymentId: string, b: z.infer<typeof reversalRequest>) {
    const p = await this.db.selectFrom('payments').select(['id', 'loan_id', 'status', 'payment_no']).where('id', '=', paymentId).executeTakeFirst();
    if (!p || !(await this.scope.loanVisible(ctx.principal!, p.loan_id))) throw notFound();
    if (p.status !== 'posted') throw new AppError(409, 'not_reversible', { detail: `Only a posted payment can be reversed; this one is ${p.status}` });
    if (b.evidence_file_id && !(await this.files.visible(ctx.principal!, b.evidence_file_id))) throw invalid('evidence_file_id', 'Upload the file first');
    try {
      return await this.db.transaction().execute(async (trx) => {
        const row = await trx.insertInto('payment_reversals').values({ payment_id: paymentId, reason: b.reason, evidence_file_id: b.evidence_file_id ?? null, requested_by: ctx.principal!.userId }).returning(['id', 'status']).executeTakeFirstOrThrow();
        await this.audit.write(ctx, { action: 'payment.reversal_request', entityType: 'payment', entityId: paymentId, reason: b.reason, after: { reversal_id: row.id } }, trx);
        await notifyAdmins(trx, 'reversal_requested', { reversal_id: row.id, payment_no: p.payment_no }, ctx.principal!.userId);
        return row;
      });
    } catch (err) {
      if (isUniqueViolation(err, 'ux_reversal_open')) throw new AppError(409, 'reversal_open');
      throw err;
    }
  }

  async listReversals(principal: Principal, q: z.infer<typeof reversalListQuery>) {
    const page = decodeOffsetCursor(q.cursor, q.limit);
    const base = sql`FROM payment_reversals x JOIN payments p ON p.id = x.payment_id JOIN loans l ON l.id = p.loan_id JOIN customers c ON c.id = l.customer_id JOIN users u ON u.id = x.requested_by LEFT JOIN users d ON d.id = x.decided_by
      WHERE true ${q.status ? sql`AND x.status = ${q.status}` : sql``} ${this.loanScope(principal, 'p.loan_id')}`;
    const total = await sql<{ n: string }>`SELECT count(*) AS n ${base}`.execute(this.db);
    const rows = await sql<Record<string, unknown>>`
      SELECT x.id, x.status, x.reason, x.requested_at, x.requested_by AS requested_by_id, u.full_name AS requested_by, x.decided_at, d.full_name AS decided_by, x.decision_remarks,
             p.id AS payment_id, p.payment_no, p.amount::text AS amount, p.payment_mode, p.status AS payment_status, l.id AS loan_id, l.loan_no, c.full_name AS customer
      ${base} ORDER BY x.requested_at DESC LIMIT ${page.limit} OFFSET ${page.offset}`.execute(this.db);
    return pageResult(rows.rows, page, Number(total.rows[0]?.n ?? 0));
  }

  /**
   * A different person with the right decides, in one press (C-28). Approval writes equal and opposite
   * allocations and ledger debits, marks the payment reversed, rebuilds the instalment cache and
   * voids the receipt with its number kept. The correct payment is entered as a new one.
   */
  async decideReversal(ctx: RequestContext, reversalId: string, b: z.infer<typeof reversalDecisionRequest>) {
    const me = ctx.principal!.userId;
    const x0 = await this.db.selectFrom('payment_reversals as x').innerJoin('payments as p', 'p.id', 'x.payment_id').select(['x.id', 'x.requested_by', 'p.loan_id']).where('x.id', '=', reversalId).executeTakeFirst();
    if (!x0 || !(await this.scope.loanVisible(ctx.principal!, x0.loan_id))) throw notFound();
    if (x0.requested_by === me) throw new AppError(403, 'same_person', { detail: 'You reported this wrong entry, so another person must decide it' });
    return this.db.transaction().execute(async (trx) => {
      await trx.selectFrom('loans').select('id').where('id', '=', x0.loan_id).forUpdate().executeTakeFirstOrThrow();
      const x = await trx.selectFrom('payment_reversals').select(['id', 'status', 'payment_id', 'reason']).where('id', '=', reversalId).forUpdate().executeTakeFirstOrThrow();
      if (x.status !== 'requested') throw new AppError(409, 'invalid_transition', { detail: `This request is already ${x.status}` });
      const p = await trx.selectFrom('payments').select(['id', 'status', 'payment_no', 'loan_id']).where('id', '=', x.payment_id).forUpdate().executeTakeFirstOrThrow();
      const now = new Date();
      await trx.updateTable('payment_reversals').set({ status: b.decision, decided_by: me, decided_at: now, decision_remarks: b.remarks ?? null }).where('id', '=', reversalId).execute();
      if (b.decision === 'rejected') {
        await this.audit.write(ctx, { action: 'payment.reversal_reject', entityType: 'payment', entityId: p.id, after: { reversal_id: reversalId, remarks: b.remarks ?? null } }, trx);
        return { id: reversalId, status: 'rejected', payment_status: p.status };
      }
      if (p.status !== 'posted') throw new AppError(409, 'not_reversible', { detail: `The payment is ${p.status}` });
      const before = await this.balances(trx, p.loan_id);
      const saved = await trx.selectFrom('savings_ledger').select(['id', 'credit']).where('payment_id', '=', p.id).where('entry_type', '=', 'collected').execute();
      const kept = new Decimal(saved.reduce((t, v) => t.plus(v.credit), new Decimal(0)));
      const { balance } = await trx.selectFrom('v_savings').select('balance').where('loan_id', '=', p.loan_id).executeTakeFirstOrThrow();
      if (kept.gt(String(balance))) throw new AppError(409, 'savings_returned', { detail: `${rupees(kept.toFixed(2))} of this payment went to savings, and the savings are already given back. It can no longer be cancelled` });
      const waiting = kept.gt(0) ? await trx.selectFrom('savings_returns').select('id').where('loan_id', '=', p.loan_id).where('status', 'in', ['requested', 'approved']).executeTakeFirst() : undefined;
      if (waiting) throw new AppError(409, 'savings_return_open', { detail: 'The savings of this loan are being given back. Finish or refuse that first' });
      const allocs = await trx.selectFrom('payment_allocations').select(['id', 'instalment_id', 'component', 'amount']).where('payment_id', '=', p.id).where('amount', '>', '0').execute();
      for (const a of allocs) {
        await trx.insertInto('payment_allocations').values({ payment_id: p.id, instalment_id: a.instalment_id, component: a.component, amount: new Decimal(a.amount).neg().toFixed(2), reverses_allocation_id: a.id }).execute();
      }
      const credits = await trx.selectFrom('loan_ledger').select(['id', 'component', 'credit', 'instalment_id']).where('payment_id', '=', p.id).where('entry_type', '=', 'payment').execute();
      const postingId = randomUUID();
      for (const c of credits) {
        await trx
          .insertInto('loan_ledger')
          .values({ loan_id: p.loan_id, posting_id: postingId, entry_type: 'payment_reversal', component: c.component, debit: money(c.credit), value_date: todayIst(now), instalment_id: c.instalment_id, payment_id: p.id, reverses_entry_id: c.id, narration: `Reversal of payment ${p.payment_no}: ${x.reason}`.slice(0, 500), posted_by: me })
          .execute();
      }
      for (const v of saved) {
        await trx.insertInto('savings_ledger').values({ loan_id: p.loan_id, entry_type: 'collected_reversal', debit: money(v.credit), value_date: todayIst(now), payment_id: p.id, reverses_entry_id: v.id, narration: `Wrong entry: payment ${p.payment_no}`, posted_by: me }).execute();
      }
      await trx.updateTable('payments').set({ status: 'reversed' }).where('id', '=', p.id).execute();
      await this.rebuildPaid(trx, p.loan_id);
      await takeBackEarlyInterest(trx, p.loan_id, p.id, todayIst(now), me);
      await trx.updateTable('collection_receipts').set({ voided_at: now, void_reason: `Payment reversed: ${x.reason}`.slice(0, 500) }).where('payment_id', '=', p.id).where('voided_at', 'is', null).execute();
      const after = await this.balances(trx, p.loan_id);
      const reopened = await this.reopenIfUnpaid(trx, ctx, p.loan_id, `payment ${p.payment_no} reversed: ${x.reason}`.slice(0, 500));
      await this.audit.write(ctx, { action: 'payment.reverse', entityType: 'payment', entityId: p.id, before: { status: 'posted', balances: before }, after: { status: 'reversed', reversal_id: reversalId, balances: after } }, trx);
      return { id: reversalId, status: 'approved', payment_status: 'reversed', principal_outstanding: after.principal, outstanding: after.owed, loan_reopened: reopened };
    });
  }

  // ---------- Receipts (§23.6, §27.23) ----------

  private async receiptRow(principal: Principal, receiptNo: string) {
    const r = await this.db
      .selectFrom('collection_receipts as r')
      .innerJoin('payments as p', 'p.id', 'r.payment_id')
      .innerJoin('loans as l', 'l.id', 'p.loan_id')
      .innerJoin('customers as c', 'c.id', 'l.customer_id')
      .innerJoin('users as u', 'u.id', 'p.collected_by')
      .leftJoin('groups as g', 'g.id', 'l.group_id')
      .leftJoin('generated_documents as d', 'd.id', 'r.generated_document_id')
      .select([
        'r.id',
        'r.receipt_no',
        'r.issued_at',
        'r.outstanding_after',
        'r.voided_at',
        'r.void_reason',
        'r.generated_document_id',
        'p.id as payment_id',
        'p.payment_no',
        'p.amount',
        'p.payment_mode',
        'p.transaction_reference',
        'p.collected_at',
        'p.status as payment_status',
        'l.id as loan_id',
        'l.loan_no',
        'c.customer_code',
        'c.full_name as customer',
        'g.name as group',
        'u.full_name as collected_by',
        'd.status as document_status',
        'd.error_message as document_error',
        'd.file_id',
      ])
      .where('r.receipt_no', '=', receiptNo)
      .executeTakeFirst();
    if (!r || !(await this.scope.loanVisible(principal, r.loan_id))) throw notFound();
    return r;
  }

  async receipt(principal: Principal, receiptNo: string) {
    const r = await this.receiptRow(principal, receiptNo);
    const res = await this.result(this.db, r.payment_id);
    const { file_id: _f, generated_document_id: _g, ...rest } = r;
    return { ...rest, amount: money(r.amount), outstanding_after: money(r.outstanding_after), balance_after: res.balance_after, split: res.split, allocations: res.allocations, value_date: res.value_date };
  }

  /**
   * A link to the receipt PDF. The first print is the original; a reprint asks for `duplicate`
   * and gets a copy marked DUPLICATE; a reversed payment's receipt is always marked VOID. A copy
   * that is not rendered yet answers 409 document_not_ready (the client asks again shortly).
   */
  async printLink(ctx: RequestContext, receiptNo: string, b: z.infer<typeof printLinkRequest>) {
    const r = await this.receiptRow(ctx.principal!, receiptNo);
    const variant = { duplicate: b.duplicate, void: r.voided_at !== null };
    let doc: { id: string; status: string; file_id: string | null; error_message: string | null } | undefined;
    if (!variant.duplicate && !variant.void && r.generated_document_id) {
      doc = { id: r.generated_document_id, status: r.document_status!, file_id: r.file_id, error_message: r.document_error };
    } else {
      doc = await this.db
        .selectFrom('generated_documents')
        .select(['id', 'status', 'file_id', 'error_message'])
        .where('payment_id', '=', r.payment_id)
        .where(sql<boolean>`(data_snapshot->'receipt'->>'duplicate')::boolean = ${variant.duplicate} AND (data_snapshot->'receipt'->>'void')::boolean = ${variant.void}`)
        .where('status', '!=', 'failed')
        .orderBy('generated_at', 'desc')
        .executeTakeFirst();
    }
    if (!doc) {
      const q = await this.db.transaction().execute(async (trx) => {
        const queued = await this.documents.queueReceipt(trx, ctx, r.payment_id, variant);
        if (queued.id && !r.generated_document_id && !variant.duplicate && !variant.void) await trx.updateTable('collection_receipts').set({ generated_document_id: queued.id }).where('id', '=', r.id).execute();
        return queued;
      });
      if (!q.id) throw new AppError(409, 'template_not_active', { detail: q.reason });
      this.documents.renderQueued([q.id]);
      throw new AppError(409, 'document_not_ready', { detail: `Preparing the ${variant.void ? 'VOID' : variant.duplicate ? 'DUPLICATE' : 'receipt'} copy; try again in a few seconds` });
    }
    if (doc.status === 'failed') throw new AppError(409, 'document_not_ready', { detail: `The receipt could not be rendered: ${doc.error_message ?? 'unknown error'}` });
    if (doc.status !== 'ready' || !doc.file_id) throw new AppError(409, 'document_not_ready', { detail: doc.error_message ?? 'The receipt is being prepared; try again in a few seconds' });
    const link = await this.files.issueViewLink(ctx, doc.file_id, `receipt ${receiptNo}${variant.void ? ' VOID' : variant.duplicate ? ' DUPLICATE' : ''}`);
    return { ...link, receipt_no: receiptNo, copy: variant.void ? 'void' : variant.duplicate ? 'duplicate' : 'original' };
  }

  // ---------- Follow-ups (§20.3, §20.4) ----------

  recordFollowup(ctx: RequestContext, key: string | undefined, b: FollowupInput, opts: { fromSheet?: boolean } = {}) {
    return this.idempotency.once(ctx, 'followup.record', key, b, (trx) => this.saveFollowup(trx, ctx, b, opts));
  }

  private async saveFollowup(trx: Executor, ctx: RequestContext, b: FollowupInput, opts: { fromSheet?: boolean } = {}) {
    if (!(await this.scope.loanVisible(ctx.principal!, b.loan_id, trx))) throw notFound();
    const at = new Date(b.contacted_at);
    if (at.getTime() > Date.now() + CLOCK_SKEW_MS) throw invalid('contacted_at', 'Cannot be in the future');
    if (b.promised_date && b.promised_date < todayIst(at)) throw invalid('promised_date', 'Cannot be before the contact');
    const hours = await this.settings.get<{ from: string; to: string }>('contact_hours', trx);
    const ist = new Date(at.getTime() + 330 * 60_000).toISOString().slice(11, 16);
    const outside = ist < hours.from || ist >= hours.to;
    if (outside && !b.outside_hours_reason) {
      throw new AppError(422, 'outside_contact_hours', { detail: `Contacts are allowed from ${hours.from} to ${hours.to} IST; this one is at ${ist}. Give a reason to record it; admins are told`, errors: [{ field: 'outside_hours_reason', message: 'Say why the contact was outside the permitted hours' }] });
    }
    const warnings: string[] = [];
    const limit = await this.settings.getOrNull<number>('contacts_per_week_limit', trx);
    const week = await trx
      .selectFrom('followups')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('loan_id', '=', b.loan_id)
      .where('contacted_at', '>', new Date(at.getTime() - 7 * 86_400_000))
      .where('contacted_at', '<=', at)
      .executeTakeFirstOrThrow();
    const count = Number(week.n) + 1;
    if (limit === null) {
      if (count > 2) warnings.push(`${count} contacts with this borrower in 7 days. The weekly limit is not set yet`);
    } else if (count > limit) warnings.push(`${count} contacts with this borrower in 7 days; the limit is ${limit}`);
    const row = await trx
      .insertInto('followups')
      .values({
        loan_id: b.loan_id,
        agent_id: ctx.principal!.userId,
        channel: b.channel,
        contacted_at: at,
        outcome: b.outcome,
        promised_amount: b.promised_amount ? money(b.promised_amount) : null,
        promised_date: b.promised_date ?? null,
        next_followup_at: b.next_followup_at ? new Date(b.next_followup_at) : null,
        notes: b.notes ?? null,
        outside_hours_reason: b.outside_hours_reason ?? null,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await this.audit.write(ctx, { action: 'followup.record', entityType: 'loan', entityId: b.loan_id, after: { followup_id: row.id, channel: b.channel, outcome: b.outcome, outside_hours: outside, from_sheet: opts.fromSheet ?? false } }, trx);
    if (outside) await notifyAdmins(trx, 'contact_outside_hours', { followup_id: row.id, loan_id: b.loan_id, at: b.contacted_at, reason: b.outside_hours_reason }, null);
    if (b.outcome === 'hardship') await notifyAdmins(trx, 'borrower_hardship', { followup_id: row.id, loan_id: b.loan_id }, null);
    return { id: row.id, outside_hours: outside, warnings };
  }

  async followups(principal: Principal, loanId: string, q: { limit: number; cursor?: string }) {
    if (!(await this.scope.loanVisible(principal, loanId))) throw notFound();
    const page = decodeOffsetCursor(q.cursor, q.limit);
    const base = this.db.selectFrom('followups as f').innerJoin('users as u', 'u.id', 'f.agent_id').where('f.loan_id', '=', loanId);
    const total = Number((await base.select((eb) => eb.fn.countAll<string>().as('n')).executeTakeFirstOrThrow()).n);
    const rows = await base
      .select(['f.id', 'f.channel', 'f.outcome', 'f.contacted_at', 'f.promised_amount', 'f.promised_date', 'f.next_followup_at', 'f.notes', 'f.outside_hours_reason', 'u.full_name as recorded_by', 'f.created_at'])
      .orderBy('f.contacted_at', 'desc')
      .limit(page.limit)
      .offset(page.offset)
      .execute();
    return pageResult(rows.map((r) => ({ ...r, promised_amount: r.promised_amount === null ? null : money(r.promised_amount), promised_date: r.promised_date === null ? null : String(r.promised_date).slice(0, 10) })), page, total);
  }
}
