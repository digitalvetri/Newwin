import { rupees } from '@newwin/contracts';
import { Inject, Injectable } from '@nestjs/common';
import type { savingsReturnDecision, savingsReturnListQuery, savingsReturnPayment } from '@newwin/contracts';
import Decimal from 'decimal.js';
import { sql } from 'kysely';
import type { z } from 'zod';
import type { Principal, RequestContext } from '../../common/access';
import { notifyAdmins } from '../../common/admins';
import { AuditService } from '../../common/audit.service';
import { todayIst } from '../../common/dates';
import { AppError, isUniqueViolation, notFound } from '../../common/errors';
import { IdempotencyService } from '../../common/idempotency.service';
import { decodeOffsetCursor, pageResult } from '../../common/pagination';
import { ScopeService } from '../../common/scope.service';
import { DATABASE, type Database, type Executor } from '../../db/database';

/**
 * C-02: savings are the borrower's own money, in their own ledger. They are given back in full when the
 * loan is closed: the Branch Credit Manager asks, the Admin approves, the Branch Credit Manager pays.
 */
@Injectable()
export class SavingsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly scope: ScopeService,
    private readonly audit: AuditService,
    private readonly idempotency: IdempotencyService,
  ) {}

  /** Balance and every entry of one loan. */
  async ofLoan(principal: Principal, loanId: string) {
    if (!(await this.scope.loanVisible(principal, loanId))) throw notFound();
    return this.entries(sql`v.loan_id = ${loanId}`);
  }

  /** The customer page: all loans together, newest first. */
  async ofCustomer(principal: Principal, customerId: string) {
    if ((await this.scope.customerAccess(principal, customerId)) === null) throw notFound();
    const s = this.scope.of(principal);
    return this.entries(sql`v.customer_id = ${customerId} ${s.all ? sql`` : sql`AND v.loan_id IN (SELECT id FROM (${this.scope.loansOf(s)}) sc)`}`);
  }

  private async entries(which: ReturnType<typeof sql>) {
    const loans = await sql<{ loan_id: string; loan_no: string; loan_status: string; collected: string; returned: string; balance: string; usual_savings: string; return: Record<string, unknown> | null }>`
      SELECT v.loan_id, l.loan_no, l.status AS loan_status, v.collected::text, v.returned::text, v.balance::text, l.usual_savings::text,
             (SELECT row_to_json(r) FROM (SELECT x.id, x.status, x.amount::text, x.decision_note FROM savings_returns x WHERE x.loan_id = v.loan_id ORDER BY x.requested_at DESC LIMIT 1) r) AS "return"
        FROM v_savings v JOIN loans l ON l.id = v.loan_id WHERE ${which} AND (v.collected > 0 OR l.status IN ('active','closed')) ORDER BY l.sanctioned_at DESC`.execute(this.db);
    const rows = await sql<Record<string, unknown>>`
      SELECT e.id::text, e.loan_id, l.loan_no, e.entry_type, e.debit::text, e.credit::text, e.value_date::text, e.posted_at, e.narration, u.full_name AS by_name, p.payment_no, r.receipt_no, sum(e.credit - e.debit) OVER (PARTITION BY e.loan_id ORDER BY e.id)::text AS balance
        FROM savings_ledger e JOIN v_savings v ON v.loan_id = e.loan_id JOIN loans l ON l.id = e.loan_id JOIN users u ON u.id = e.posted_by LEFT JOIN payments p ON p.id = e.payment_id LEFT JOIN collection_receipts r ON r.payment_id = e.payment_id
       WHERE ${which} ORDER BY e.id DESC`.execute(this.db);
    const sum = (k: 'collected' | 'returned' | 'balance') => loans.rows.reduce((t, l) => t.plus(l[k]), new Decimal(0)).toFixed(2);
    return { collected: sum('collected'), returned: sum('returned'), balance: sum('balance'), loans: loans.rows, entries: rows.rows };
  }

  /** Closed loans that still hold savings, and the returns on their way. */
  async returns(principal: Principal, q: z.infer<typeof savingsReturnListQuery>) {
    const page = decodeOffsetCursor(q.cursor, q.limit);
    const s = this.scope.of(principal);
    const mine = s.all ? sql`` : sql`AND l.id IN (SELECT id FROM (${this.scope.loansOf(s)}) sc)`;
    const base = q.status
      ? sql`FROM savings_returns x JOIN loans l ON l.id = x.loan_id JOIN customers c ON c.id = l.customer_id JOIN v_savings v ON v.loan_id = l.id JOIN users u ON u.id = x.requested_by LEFT JOIN groups g ON g.id = l.group_id WHERE x.status = ${q.status} ${mine}`
      : sql`FROM loans l JOIN v_savings v ON v.loan_id = l.id AND v.balance > 0 JOIN customers c ON c.id = l.customer_id LEFT JOIN groups g ON g.id = l.group_id LEFT JOIN savings_returns x ON x.loan_id = l.id AND x.status IN ('requested','approved') LEFT JOIN users u ON u.id = x.requested_by WHERE l.status = 'closed' ${mine}`;
    const total = await sql<{ n: number }>`SELECT count(*)::int AS n ${base}`.execute(this.db);
    const rows = await sql<Record<string, unknown>>`
      SELECT x.id, x.status, l.id AS loan_id, l.loan_no, l.closed_at, c.id AS customer_id, c.full_name AS customer, c.customer_code, g.group_code, coalesce(x.amount, v.balance)::text AS amount, x.requested_at, u.full_name AS requested_by, x.requested_by = ${principal.userId} AS mine,
             (SELECT CASE WHEN y.status = 'rejected' THEN y.decision_note END FROM savings_returns y WHERE y.loan_id = l.id ORDER BY y.requested_at DESC LIMIT 1) AS refused_why, x.paid_at, x.payment_mode, x.reference
      ${base} ORDER BY coalesce(x.requested_at, l.closed_at) LIMIT ${page.limit} OFFSET ${page.offset}`.execute(this.db);
    return pageResult(rows.rows, page, total.rows[0]!.n);
  }

  /** The loan is locked first: payments and wrong entries of this loan wait, so the balance cannot move meanwhile. */
  private async lock(trx: Executor, principal: Principal, loanId: string) {
    if (!(await this.scope.loanVisible(principal, loanId, trx))) throw notFound();
    const l = await trx.selectFrom('loans').select(['id', 'loan_no', 'status']).where('id', '=', loanId).forUpdate().executeTakeFirstOrThrow();
    const v = await trx.selectFrom('v_savings').select('balance').where('loan_id', '=', loanId).executeTakeFirstOrThrow();
    return { ...l, balance: new Decimal(String(v.balance)) };
  }

  /** Asking and paying is the Branch Credit Manager's work; the Admin only answers. */
  private byOffice(p: Principal) {
    if (p.baseRole === 'ADMIN') throw new AppError(403, 'forbidden', { detail: 'The Branch Credit Manager asks for savings to be given back and pays them. The Admin approves' });
  }

  async request(ctx: RequestContext, loanId: string) {
    this.byOffice(ctx.principal!);
    try {
      return await this.db.transaction().execute(async (trx) => {
        const l = await this.lock(trx, ctx.principal!, loanId);
        if (l.status !== 'closed') throw new AppError(409, 'invalid_transition', { detail: 'Savings are given back when the loan is closed' });
        const open = await trx.selectFrom('payments').select('id').where('loan_id', '=', loanId).where('status', '=', 'pending_confirmation').executeTakeFirst();
        if (open) throw new AppError(409, 'invalid_transition', { detail: 'A payment of this loan still waits to be checked' });
        if (l.balance.lte(0)) throw new AppError(409, 'no_savings');
        const row = await trx.insertInto('savings_returns').values({ loan_id: loanId, amount: l.balance.toFixed(2), requested_by: ctx.principal!.userId }).returning('id').executeTakeFirstOrThrow();
        await this.audit.write(ctx, { action: 'savings.return_request', entityType: 'loan', entityId: loanId, after: { amount: l.balance.toFixed(2) } }, trx);
        await notifyAdmins(trx, 'savings_return_requested', { return_id: row.id, loan_id: loanId, loan_no: l.loan_no, amount: l.balance.toFixed(2) }, ctx.principal!.userId);
        return { id: row.id, status: 'requested', amount: l.balance.toFixed(2) };
      });
    } catch (e) {
      if (isUniqueViolation(e, 'ux_savings_return_open')) throw new AppError(409, 'savings_return_open');
      throw e;
    }
  }

  private async one(trx: Executor, ctx: RequestContext, id: string) {
    const r0 = await trx.selectFrom('savings_returns').select('loan_id').where('id', '=', id).executeTakeFirst();
    if (!r0) throw notFound();
    const l = await this.lock(trx, ctx.principal!, r0.loan_id);
    const r = await trx.selectFrom('savings_returns').select(['id', 'status', 'amount', 'requested_by', 'decided_by']).where('id', '=', id).forUpdate().executeTakeFirstOrThrow();
    return { l, r };
  }

  /** A wrong payment may have been cancelled after the savings were asked for: then the loan runs again (C-02). */
  private stillClosed(status: string) {
    if (status !== 'closed') throw new AppError(409, 'invalid_transition', { detail: 'The loan is open again, so its savings stay until it is closed' });
  }

  async decide(ctx: RequestContext, id: string, b: z.infer<typeof savingsReturnDecision>) {
    return this.db.transaction().execute(async (trx) => {
      const { l, r } = await this.one(trx, ctx, id);
      if (r.requested_by === ctx.principal!.userId) throw new AppError(403, 'same_person', { detail: 'You asked for this, so another person must answer' });
      if (b.decision === 'approved') this.stillClosed(l.status);
      if (r.status !== 'requested') throw new AppError(409, 'invalid_transition', { detail: `Already ${r.status}` });
      await trx.updateTable('savings_returns').set({ status: b.decision, decided_by: ctx.principal!.userId, decided_at: new Date(), decision_note: b.note ?? null }).where('id', '=', id).execute();
      await this.audit.write(ctx, { action: `savings.return_${b.decision}`, entityType: 'loan', entityId: l.id, after: { amount: new Decimal(r.amount).toFixed(2) }, ...(b.note ? { reason: b.note } : {}) }, trx);
      return { id, status: b.decision };
    });
  }

  async pay(ctx: RequestContext, id: string, key: string | undefined, b: z.infer<typeof savingsReturnPayment>) {
    this.byOffice(ctx.principal!);
    const out = await this.idempotency.run(ctx, `savings.pay:${id}`, IdempotencyService.key(key), b, async (trx) => {
      const { l, r } = await this.one(trx, ctx, id);
      if (r.status !== 'approved') throw new AppError(409, 'invalid_transition', { detail: r.status === 'paid' ? 'These savings are already given back. Nothing was paid again' : 'The Admin has not approved this yet' });
      this.stillClosed(l.status);
      if (r.decided_by === ctx.principal!.userId) throw new AppError(403, 'same_person', { detail: 'You approved this, so another person must give the money' });
      const amount = new Decimal(r.amount);
      if (amount.gt(l.balance)) throw new AppError(409, 'no_savings', { detail: `Only ${rupees(l.balance.toFixed(2))} is left in savings` });
      const now = new Date();
      await trx.updateTable('savings_returns').set({ status: 'paid', paid_by: ctx.principal!.userId, paid_at: now, payment_mode: b.payment_mode, reference: b.reference ?? null }).where('id', '=', id).execute();
      await trx.insertInto('savings_ledger').values({ loan_id: l.id, entry_type: 'returned', debit: amount.toFixed(2), value_date: todayIst(now), return_id: id, narration: `Savings given back, ${b.payment_mode === 'cash' ? 'cash' : `${b.payment_mode === 'upi' ? 'UPI' : 'bank'} ${b.reference}`}`, posted_by: ctx.principal!.userId }).execute();
      await this.audit.write(ctx, { action: 'savings.returned', entityType: 'loan', entityId: l.id, after: { amount: amount.toFixed(2), mode: b.payment_mode, reference: b.reference ?? null } }, trx);
      return { id, status: 'paid', amount: amount.toFixed(2), savings_total: l.balance.minus(amount).toFixed(2) };
    });
    return { ...out.data, replayed: out.replayed };
  }
}
