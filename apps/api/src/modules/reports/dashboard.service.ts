import { Inject, Injectable } from '@nestjs/common';
import type { DashboardFilters, PermissionCode } from '@newwin/contracts';
import Decimal from 'decimal.js';
import { sql, type RawBuilder } from 'kysely';
import type { Principal } from '../../common/access';
import { ScopeService, type Limited } from '../../common/scope.service';
import { DATABASE, type Database } from '../../db/database';
import { todayIst } from '../../common/dates';
import { ApprovalsService } from '../applications/approvals.service';
import { DeskService } from '../collections/desk.service';
import { FiguresService, weekOf } from '../collections/figures.service';
import { DisbursementsService } from '../disbursements/disbursements.service';
import { WalkInsService } from '../walk-ins/walk-ins.service';
import { confirmerOf, confirms } from '../collections/confirmer';
import { expensesWaiting } from '../expenses/expenses.queries';
import { applicationWhere, customerWhere, istDate, loanWhere, rangeOf } from './filters';

const m = (v: unknown) => new Decimal(String(v ?? 0)).toFixed(2);
/** The most urgent ones; the rest is behind "View all" (C-03). */
const ROWS = 5;

/** Waits for every answer at the same time. */
async function all<T extends Record<string, Promise<unknown>>>(o: T) {
  const values = await Promise.all(Object.values(o));
  return Object.fromEntries(Object.keys(o).map((k, i) => [k, values[i]])) as { [K in keyof T]: Awaited<T[K]> };
}

/**
 * Dashboards (§6). Each KPI has exactly one definition (§6.1). Money KPIs read the ledger or the
 * schedule; the reports read payments, allocations and disbursements, so the two can be compared.
 */
@Injectable()
export class DashboardService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly scope: ScopeService,
    private readonly figures: FiguresService,
    private readonly desk: DeskService,
    private readonly approvals: ApprovalsService,
    private readonly walkIns: WalkInsService,
    private readonly payouts: DisbursementsService,
  ) {}

  private async value(q: RawBuilder<{ v: string | number }>) {
    return (await q.execute(this.db)).rows[0]?.v ?? 0;
  }

  /** §6.1, the 15 admin KPIs, for the filters given. "Today" measures use today's IST date. */
  async summary(principal: Principal, f: DashboardFilters) {
    const r = rangeOf(f);
    const lw = loanWhere(this.scope, principal, f);
    const lwAny = loanWhere(this.scope, principal, f, { status: false });
    const lwThen = loanWhere(this.scope, principal, f, { at: sql`g.posted_at` });
    const n = (q: RawBuilder<{ v: string | number }>) => this.value(q).then(Number);
    const [week, left] = await Promise.all([this.figures.week(principal, f, r.today), this.figures.left(principal, f, r.today)]);
    const money = (q: RawBuilder<{ v: string | number }>) => this.value(q).then(m);
    const s = this.scope.of(principal);
    const appScope = applicationWhere(this.scope, principal, f);
    const counted = await all({
      total_customers: n(sql`SELECT count(*)::int AS v FROM customers c WHERE c.status IN ('active','inactive') ${customerWhere(this.scope, principal, f)}`),
      total_active_customers: n(sql`SELECT count(DISTINCT l.customer_id)::int AS v FROM loans l WHERE l.status = 'active' ${lwAny}`),
      total_active_groups: n(sql`
        SELECT count(*)::int AS v FROM groups g WHERE EXISTS (SELECT 1 FROM loans l WHERE l.group_id = g.id AND l.status = 'active')
          ${f.branch_id ? sql`AND g.branch_id = ${f.branch_id}` : sql``}
          ${f.center_id ? sql`AND g.center_id = ${f.center_id}` : sql``}
          ${f.agent_id ? sql`AND g.id IN (SELECT id FROM (${this.scope.groupsOf(f.agent_id)}) x)` : sql``}
          ${!s.all ? sql`AND g.id IN (SELECT id FROM (${this.scope.groupsOf(s)}) y)` : sql``}`),
      total_active_loans: n(sql`SELECT count(*)::int AS v FROM loans l WHERE l.status = 'active' ${lwAny}`),
      total_applications: n(sql`SELECT count(*)::int AS v FROM loan_applications a WHERE a.status <> 'draft' AND ${istDate(sql`a.created_at`)} BETWEEN ${r.from} AND ${r.to} ${appScope}`),
      pending_approvals: n(sql`SELECT count(*)::int AS v FROM loan_applications a WHERE a.status IN ('verification_completed','under_review') ${appScope}`),
      approved_loans: n(sql`SELECT count(*)::int AS v FROM loans l WHERE ${istDate(sql`l.sanctioned_at`)} BETWEEN ${r.from} AND ${r.to} ${lw}`),
      total_disbursed: money(sql`
        SELECT coalesce(sum(g.debit) FILTER (WHERE g.entry_type = 'disbursement'), 0) - coalesce(sum(g.credit) FILTER (WHERE g.entry_type = 'disbursement_reversal'), 0) AS v
          FROM loan_ledger g JOIN loans l ON l.id = g.loan_id
         WHERE g.component = 'principal' AND g.entry_type IN ('disbursement','disbursement_reversal') AND g.value_date BETWEEN ${r.from} AND ${r.to} ${lwThen}`),
      principal_outstanding: money(sql`
        SELECT coalesce(sum(g.debit - g.credit), 0) AS v FROM loan_ledger g JOIN loans l ON l.id = g.loan_id WHERE g.component = 'principal' AND g.value_date <= ${r.to} ${lw}`),
      interest_outstanding: money(sql`
        SELECT coalesce(sum(i.interest_due - i.interest_paid), 0) AS v FROM repayment_instalments i JOIN repayment_schedules sc ON sc.id = i.schedule_id AND sc.is_current
          JOIN loans l ON l.id = i.loan_id WHERE l.status = 'active' ${lwAny}`),
      interest_outstanding_due: money(sql`
        SELECT coalesce(sum(i.interest_due - i.interest_paid), 0) AS v FROM repayment_instalments i JOIN repayment_schedules sc ON sc.id = i.schedule_id AND sc.is_current
          JOIN loans l ON l.id = i.loan_id WHERE l.status = 'active' AND i.due_date <= ${r.today} ${lwAny}`),
      total_active_agents: n(sql`
        SELECT count(*)::int AS v FROM (${this.scope.handlers()}) h WHERE EXISTS (SELECT 1 FROM agent_assignments x WHERE x.agent_id = h.id AND x.effective_to IS NULL)
          ${f.agent_id ? sql`AND h.id = ${f.agent_id}` : sql``}
          ${s.all ? sql`` : sql`AND h.id = ${s.agentId}`}`),
    });
    return {
      as_of: new Date().toISOString(),
      range: { from: r.from, to: r.to, today: r.today },
      /** C-01: the three rows of boxes. The week is the sum of its days, and today is one of them. */
      day: week.days.find((d) => d.date === r.today)!,
      week,
      left,
      ...counted,
    };
  }

  /**
   * C-03: the work below the boxes. Every list and its number come from the page behind "View all",
   * so the two cannot differ. Each person gets only what their role may use, for the people they may see.
   */
  async work(principal: Principal, { branch_id }: { branch_id?: string | undefined }) {
    const may = (right: PermissionCode) => principal.permissions.has(right);
    const today = todayIst();
    const [weekStart] = weekOf(today);
    const q = { branch_id, limit: ROWS };
    const f = { branch_id };
    const tab = async <T>(allowed: boolean, make: () => Promise<{ count: number; rows: T[] }>) => (allowed ? make() : null);
    const money = may('collection.read') || may('overdue.read') ? this.desk.head(principal, { branch_id }) : null;
    const desk = (t: 'overdue' | 'unpaid' | 'collected') => async () => ({ count: (await money)!.counts[t], rows: (await this.desk.list(principal, t, q)).data });
    const [approvals, verification, to_disburse, overdue, not_collected, collected, sales, enrolment, other, differences] = await Promise.all([
      tab(may('approval.decide'), async () => {
        const r = await this.approvals.queue(principal, q);
        return { count: r.meta.total, rows: r.data };
      }),
      tab(may('verification.initiate') || may('verification.review'), async () => {
        const r = await this.walkIns.list(principal, { ...q, oldest_first: true });
        return { count: Object.entries(r.counts).reduce((t, [k, v]) => t + (k === 'converted' ? 0 : v), 0), rows: r.data };
      }),
      tab(may('disbursement.read'), async () => {
        const r = await this.payouts.desk(principal, { ...q, tab: 'to_pay' });
        return { count: r.counts.to_pay, rows: r.data };
      }),
      tab(may('overdue.read'), desk('overdue')),
      tab(may('collection.read'), desk('unpaid')),
      tab(may('collection.read'), desk('collected')),
      tab(may('application.read'), async () => {
        const at = istDate(sql`a.submitted_at`);
        const where = sql`FROM loan_applications a WHERE ${at} BETWEEN ${weekStart} AND ${today} ${applicationWhere(this.scope, principal, f)}`;
        const n = await sql<{ today: number; today_amount: string; count: number; amount: string }>`
          SELECT count(*) FILTER (WHERE ${at} = ${today})::int AS today, coalesce(sum(a.requested_total) FILTER (WHERE ${at} = ${today}), 0)::numeric(14,2)::text AS today_amount, count(*)::int AS count, coalesce(sum(a.requested_total), 0)::numeric(14,2)::text AS amount ${where}`.execute(this.db);
        return { ...n.rows[0]!, rows: [] };
      }),
      tab(may('customer.read'), async () => {
        const at = istDate(sql`c.created_at`);
        const where = sql`FROM customers c WHERE ${at} BETWEEN ${weekStart} AND ${today} ${customerWhere(this.scope, principal, f)}`;
        const n = await sql<{ today: number; count: number }>`SELECT count(*) FILTER (WHERE ${at} = ${today})::int AS today, count(*)::int AS count ${where}`.execute(this.db);
        const rows = await sql<{ id: string; full_name: string; customer_code: string }>`SELECT c.id, c.full_name, c.customer_code ${where} ORDER BY c.created_at DESC LIMIT ${ROWS}`.execute(this.db);
        return { ...n.rows[0]!, rows: rows.rows };
      }),
      this.other(principal, branch_id),
      may('disbursement.authorise') ? this.differences() : null,
    ]);
    return { tabs: { approvals, verification, to_disburse, overdue, not_collected }, other, sales, enrolment, collected, differences };
  }

  /** C-27: what the check of last night found. Nothing when money given, collected and owed agree with the ledger. */
  private async differences() {
    const r = await sql<{ id: string; loan_id: string | null; loan_no: string | null; detail: string; expected: string | null; actual: string | null }>`
      SELECT f.id::text, f.loan_id, l.loan_no, f.detail, f.expected, f.actual FROM reconciliation_findings f LEFT JOIN loans l ON l.id = f.loan_id
       WHERE f.run_id = (SELECT id FROM reconciliation_runs ORDER BY finished_at DESC LIMIT 1) ORDER BY f.id LIMIT 20`.execute(this.db);
    return r.rows;
  }

  /** What else waits for this person: one line each. The ones above have a tab of their own. */
  private async other(principal: Principal, branch?: string): Promise<{ key: string; count: number }[]> {
    const s = this.scope.of(principal);
    const only = (column: RawBuilder<unknown>, ids: (who: Limited) => RawBuilder<{ id: string }>) => (s.all ? sql`` : sql`AND ${column} IN (SELECT id FROM (${ids(s)}) mine)`);
    const here = (column: RawBuilder<unknown>) => (branch ? sql`AND ${column} = ${branch}` : sql``);
    const loans = sql`${only(sql`l.id`, (w) => this.scope.loansOf(w))} ${here(sql`l.branch_id`)}`;
    const applications = sql`${only(sql`a.id`, (w) => this.scope.applicationsOf(w))} ${here(sql`a.branch_id`)}`;
    const groups = sql`${only(sql`g.id`, (w) => this.scope.groupsOf(w))} ${here(sql`g.branch_id`)}`;
    const customers = sql`${only(sql`v.customer_id`, (w) => this.scope.customersFull(w))} ${here(sql`c.branch_id`)}`;
    const today = todayIst();
    const work: [PermissionCode, string, RawBuilder<unknown>][] = [
      ['verification.review', 'checks_to_review', sql`SELECT count(*)::int AS v FROM verifications v WHERE v.status = 'manual_review' AND v.customer_id IS NOT NULL`],
      ['application.write', 'applications_returned', sql`SELECT count(*)::int AS v FROM loan_applications a WHERE a.status = 'correction_required' ${applications}`],
      ['application.write', 'applications_to_submit', sql`SELECT count(*)::int AS v FROM sales_drafts d WHERE d.status = 'open' AND (d.version > 1 OR d.group_id IS NOT NULL OR d.application_id IS NOT NULL) AND NOT EXISTS (SELECT 1 FROM loan_applications a WHERE a.id = d.application_id AND a.status = 'correction_required') ${s.all ? sql`` : sql`AND d.created_by = ${principal.userId}`}`],
      ['grt.write', 'cgt_due', sql`SELECT count(*)::int AS v FROM groups g JOIN v_group_stage st ON st.group_id = g.id WHERE st.stage = 'cgt_planned' AND g.cgt_on <= ${today} ${groups}`],
      ['grt.write', 'grt_due', sql`SELECT count(*)::int AS v FROM groups g JOIN v_group_stage st ON st.group_id = g.id WHERE st.stage = 'grt' AND g.grt_on <= ${today} ${groups}`],
      ['customer.write', 'customers_not_ready', sql`SELECT count(*)::int AS v FROM v_customer_ready v JOIN customers c ON c.id = v.customer_id WHERE NOT v.is_ready AND c.status = 'active' ${customers}`],
      ['collection.confirm', 'payments_to_confirm', sql`SELECT count(*)::int AS v FROM payments p JOIN loans l ON l.id = p.loan_id WHERE p.status = 'pending_confirmation' AND ${confirmerOf} = ${confirms(principal)} AND p.collected_by <> ${principal.userId} ${loans}`],
      ['reversal.decide', 'reversals_to_decide', sql`SELECT count(*)::int AS v FROM payment_reversals x JOIN payments p ON p.id = x.payment_id JOIN loans l ON l.id = p.loan_id WHERE x.status = 'requested' ${loans}`],
      ['disbursement.authorise', 'payouts_to_decide', sql`SELECT count(*)::int AS v FROM loan_requests r JOIN loans l ON l.id = r.loan_id WHERE r.status = 'requested' ${loans}`],
      ['disbursement.prepare', 'payouts_failed', sql`SELECT count(*)::int AS v FROM loans l WHERE l.status = 'sanctioned' AND (SELECT d.status FROM disbursements d WHERE d.loan_id = l.id AND d.status <> 'reversed' ORDER BY d.created_at DESC LIMIT 1) = 'failed' ${loans}`],
      ['disbursement.authorise', 'savings_to_approve', sql`SELECT count(*)::int AS v FROM savings_returns r JOIN loans l ON l.id = r.loan_id WHERE r.status = 'requested' ${loans}`],
      ['disbursement.prepare', 'savings_to_return', sql`SELECT count(*)::int AS v FROM loans l JOIN v_savings v ON v.loan_id = l.id AND v.balance > 0 WHERE l.status = 'closed' AND NOT EXISTS (SELECT 1 FROM savings_returns r WHERE r.loan_id = l.id AND r.status = 'requested') ${loans}`],
      ['expense.approve', 'expenses_to_approve', expensesWaiting(branch)],
    ];
    const mine = work.filter(([right]) => principal.permissions.has(right));
    const counts = await Promise.all(mine.map(([, , q]) => this.value(q as RawBuilder<{ v: number }>).then(Number)));
    return mine.map(([, key], i) => ({ key, count: counts[i]! }));
  }
}
