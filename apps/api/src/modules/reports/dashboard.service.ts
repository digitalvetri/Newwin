import { Inject, Injectable } from '@nestjs/common';
import type { DashboardFilters, PermissionCode } from '@newwin/contracts';
import Decimal from 'decimal.js';
import { sql, type RawBuilder } from 'kysely';
import type { Principal } from '../../common/access';
import { ScopeService, type Limited } from '../../common/scope.service';
import { DATABASE, type Database } from '../../db/database';
import { confirmerOf, confirms } from '../collections/confirmer';
import { expensesWaiting } from '../expenses/expenses.queries';
import { applicationWhere, customerWhere, istDate, loanWhere, rangeOf } from './filters';

const m = (v: unknown) => new Decimal(String(v ?? 0)).toFixed(2);
const WIDGET_ROWS = 10;

/**
 * Dashboards (§6). Each KPI has exactly one definition (§6.1). Money KPIs read the ledger or the
 * schedule; the reports read payments, allocations and disbursements, so the two can be compared.
 */
/** The agent of the ranking row, passed where the scope rules take an agent ID (a correlated reference). */
const AGENT_COLUMN = sql`u.id` as unknown as string;

@Injectable()
export class DashboardService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly scope: ScopeService,
  ) {}

  private async value(q: RawBuilder<{ v: string | number }>) {
    return (await q.execute(this.db)).rows[0]?.v ?? 0;
  }


  /**
   * Monday to Sunday of today's IST week, one row a day: dues scheduled that day (current
   * schedules of active and closed loans) and collections posted that day, net of reversals.
   * Same definitions as "Due today" and "Collected today"; future days carry dues only.
   */
  private async week(today: string, loanFilter: RawBuilder<unknown>, collectedSql?: (from: string, to: string) => RawBuilder<{ d: string; v: string }>) {
    const dow = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7;
    const day = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
    const from = day(-dow);
    const to = day(6 - dow);
    const due = await sql<{ d: string; v: string }>`
      SELECT i.due_date::text AS d, sum(i.total_due)::text AS v FROM repayment_instalments i
        JOIN repayment_schedules sc ON sc.id = i.schedule_id AND sc.is_current JOIN loans l ON l.id = i.loan_id
       WHERE i.due_date BETWEEN ${from} AND ${to} AND l.status IN ('active','closed') ${loanFilter} GROUP BY 1`.execute(this.db);
    const got = await (collectedSql
      ? collectedSql(from, to)
      : sql<{ d: string; v: string }>`
      SELECT g.value_date::text AS d, (coalesce(sum(g.credit) FILTER (WHERE g.entry_type = 'payment'), 0) - coalesce(sum(g.debit) FILTER (WHERE g.entry_type = 'payment_reversal'), 0))::text AS v
        FROM loan_ledger g JOIN loans l ON l.id = g.loan_id
       WHERE g.entry_type IN ('payment','payment_reversal') AND g.value_date BETWEEN ${from} AND ${to} ${loanFilter} GROUP BY 1`
    ).execute(this.db);
    const byDay = (rows: { d: string; v: string }[]) => new Map(rows.map((r) => [r.d, r.v]));
    const dues = byDay(due.rows);
    const cols = byDay(got.rows);
    return Array.from({ length: 7 }, (_, i) => {
      const date = day(i - dow);
      return { date, due: m(dues.get(date)), collected: date > today ? null : m(cols.get(date)), future: date > today };
    });
  }

  /** §6.1, the 15 admin KPIs, for the filters given. "Today" measures use today's IST date. */
  async summary(principal: Principal, f: DashboardFilters) {
    const r = rangeOf(f);
    const lw = loanWhere(this.scope, principal, f);
    const lwAny = loanWhere(this.scope, principal, f, { status: false });
    const lwThen = loanWhere(this.scope, principal, f, { at: sql`g.posted_at` });
    const n = (q: RawBuilder<{ v: string | number }>) => this.value(q).then(Number);
    const money = (q: RawBuilder<{ v: string | number }>) => this.value(q).then(m);
    const s = this.scope.of(principal);
    const appScope = applicationWhere(this.scope, principal, f);
    return {
      as_of: new Date().toISOString(),
      range: { from: r.from, to: r.to, today: r.today },
      total_customers: await n(sql`SELECT count(*)::int AS v FROM customers c WHERE c.status IN ('active','inactive') ${customerWhere(this.scope, principal, f)}`),
      total_active_customers: await n(sql`SELECT count(DISTINCT l.customer_id)::int AS v FROM loans l WHERE l.status = 'active' ${lwAny}`),
      total_active_groups: await n(sql`
        SELECT count(*)::int AS v FROM groups g WHERE g.status = 'active'
          ${f.branch_id ? sql`AND g.branch_id = ${f.branch_id}` : sql``}
          ${f.center_id ? sql`AND g.center_id = ${f.center_id}` : sql``}
          ${f.agent_id ? sql`AND g.id IN (SELECT id FROM (${this.scope.groupsOf(f.agent_id)}) x)` : sql``}
          ${!s.all ? sql`AND g.id IN (SELECT id FROM (${this.scope.groupsOf(s)}) y)` : sql``}`),
      total_active_loans: await n(sql`SELECT count(*)::int AS v FROM loans l WHERE l.status = 'active' ${lwAny}`),
      total_applications: await n(sql`SELECT count(*)::int AS v FROM loan_applications a WHERE a.status <> 'draft' AND ${istDate(sql`a.created_at`)} BETWEEN ${r.from} AND ${r.to} ${appScope}`),
      pending_verification: 0,
      pending_approvals: await n(sql`SELECT count(*)::int AS v FROM loan_applications a WHERE a.status IN ('verification_completed','under_review') ${appScope}`),
      approved_loans: await n(sql`SELECT count(*)::int AS v FROM loans l WHERE ${istDate(sql`l.sanctioned_at`)} BETWEEN ${r.from} AND ${r.to} ${lw}`),
      total_disbursed: await money(sql`
        SELECT coalesce(sum(g.debit) FILTER (WHERE g.entry_type = 'disbursement'), 0) - coalesce(sum(g.credit) FILTER (WHERE g.entry_type = 'disbursement_reversal'), 0) AS v
          FROM loan_ledger g JOIN loans l ON l.id = g.loan_id
         WHERE g.component = 'principal' AND g.entry_type IN ('disbursement','disbursement_reversal') AND g.value_date BETWEEN ${r.from} AND ${r.to} ${lwThen}`),
      collection_target_today: await money(sql`
        SELECT coalesce(sum(i.total_due), 0) AS v FROM repayment_instalments i JOIN repayment_schedules sc ON sc.id = i.schedule_id AND sc.is_current
          JOIN loans l ON l.id = i.loan_id WHERE i.due_date = ${r.today} AND l.status IN ('active','closed') ${lwAny}`),
      collected_today: await money(sql`
        SELECT coalesce(sum(g.credit) FILTER (WHERE g.entry_type = 'payment'), 0) - coalesce(sum(g.debit) FILTER (WHERE g.entry_type = 'payment_reversal'), 0) AS v
          FROM loan_ledger g JOIN loans l ON l.id = g.loan_id
         WHERE g.entry_type IN ('payment','payment_reversal') AND g.value_date = ${r.today} ${lwThen}`),
      principal_outstanding: await money(sql`
        SELECT coalesce(sum(g.debit - g.credit), 0) AS v FROM loan_ledger g JOIN loans l ON l.id = g.loan_id WHERE g.component = 'principal' AND g.value_date <= ${r.to} ${lw}`),
      interest_outstanding: await money(sql`
        SELECT coalesce(sum(i.interest_due - i.interest_paid), 0) AS v FROM repayment_instalments i JOIN repayment_schedules sc ON sc.id = i.schedule_id AND sc.is_current
          JOIN loans l ON l.id = i.loan_id WHERE l.status = 'active' ${lwAny}`),
      interest_outstanding_due: await money(sql`
        SELECT coalesce(sum(i.interest_due - i.interest_paid), 0) AS v FROM repayment_instalments i JOIN repayment_schedules sc ON sc.id = i.schedule_id AND sc.is_current
          JOIN loans l ON l.id = i.loan_id WHERE l.status = 'active' AND i.due_date <= ${r.today} ${lwAny}`),
      total_overdue: await money(sql`SELECT coalesce(sum(o.overdue_amount), 0) AS v FROM v_overdue_loans o JOIN loans l ON l.id = o.loan_id WHERE true ${lwAny}`),
      total_active_agents: await n(sql`
        SELECT count(*)::int AS v FROM (${this.scope.handlers()}) h WHERE true
          ${f.agent_id ? sql`AND h.id = ${f.agent_id}` : sql``}
          ${s.all ? sql`` : sql`AND h.id = ${s.agentId}`}`),
      week: await this.week(r.today, lwAny),
    };
  }

  /**
   * A7 rule 6: the work waiting for this person's role, shown first on its dashboard. Counted for the
   * person's whole scope, not for the dates and filters of the page. Someone who sees only their own customers has a page of their own.
   */
  private async waiting(principal: Principal): Promise<{ key: string; count: number }[]> {
    const s = this.scope.of(principal);
    if (principal.agentId) return [];
    const only = (column: RawBuilder<unknown>, ids: (who: Limited) => RawBuilder<{ id: string }>) => (s.all ? sql`` : sql`AND ${column} IN (SELECT id FROM (${ids(s)}) mine)`);
    const loans = only(sql`l.id`, (w) => this.scope.loansOf(w));
    const applications = only(sql`a.id`, (w) => this.scope.applicationsOf(w));
    const groups = only(sql`g.id`, (w) => this.scope.groupsOf(w));
    const walkIns = only(sql`w.id`, (w) => this.scope.walkInsOf(w));
    const toConfirm = sql`SELECT count(*)::int AS v FROM payments p JOIN loans l ON l.id = p.loan_id WHERE p.status = 'pending_confirmation' AND ${confirmerOf} = ${confirms(principal)} AND p.collected_by <> ${principal.userId} ${loans}`;
    const customers = only(sql`v.customer_id`, (w) => this.scope.customersFull(w));
    const work: [PermissionCode, string, RawBuilder<unknown>][] = [
      ['approval.decide', 'loans_to_approve', sql`SELECT count(*)::int AS v FROM loan_applications a JOIN v_application_stage st ON st.application_id = a.id WHERE st.stage = 'approval' AND a.status IN ('verification_completed','under_review') ${applications}`],
      ['verification.review', 'aadhaar_to_check', sql`SELECT count(*)::int AS v FROM walk_ins w WHERE w.status = 'in_review' ${walkIns}`],
      ['verification.review', 'checks_to_review', sql`SELECT count(*)::int AS v FROM verifications v WHERE v.status = 'manual_review' AND v.customer_id IS NOT NULL`],
      ['application.write', 'applications_returned', sql`SELECT count(*)::int AS v FROM loan_applications a WHERE a.status = 'correction_required' ${applications}`],
      ['application.write', 'applications_to_submit', sql`SELECT count(*)::int AS v FROM sales_drafts d WHERE d.status = 'open' AND (d.version > 1 OR d.group_id IS NOT NULL OR d.application_id IS NOT NULL) AND NOT EXISTS (SELECT 1 FROM loan_applications a WHERE a.id = d.application_id AND a.status = 'correction_required') ${s.all ? sql`` : sql`AND d.created_by = ${principal.userId}`}`],
      ['grt.write', 'cgt_due', sql`SELECT count(*)::int AS v FROM groups g JOIN v_group_stage st ON st.group_id = g.id WHERE st.stage = 'cgt_planned' AND g.cgt_on <= ${rangeOf({}).today} ${groups}`],
      ['grt.write', 'grt_due', sql`SELECT count(*)::int AS v FROM groups g JOIN v_group_stage st ON st.group_id = g.id WHERE st.stage = 'grt' AND g.grt_on <= ${rangeOf({}).today} ${groups}`],
      ['verification.initiate', 'walk_ins_to_finish', sql`SELECT count(*)::int AS v FROM walk_ins w WHERE w.status IN ('new','rejected') ${walkIns}`],
      ['customer.write', 'walk_ins_to_register', sql`SELECT count(*)::int AS v FROM walk_ins w WHERE w.status = 'verified' ${walkIns}`],
      ['customer.write', 'customers_not_ready', sql`SELECT count(*)::int AS v FROM v_customer_ready v JOIN customers c ON c.id = v.customer_id WHERE NOT v.is_ready AND c.status = 'active' ${customers}`],
      ['disbursement.prepare', 'loans_to_pay', sql`SELECT count(*)::int AS v FROM loans l WHERE l.status = 'sanctioned' ${loans}`],
      ['collection.confirm', 'payments_to_confirm', toConfirm],
      ['reversal.decide', 'reversals_to_decide', sql`SELECT count(*)::int AS v FROM payment_reversals x WHERE x.status = 'requested'`],
      ['expense.approve', 'expenses_to_approve', expensesWaiting],
      ['collection.record', 'loans_due_today', sql`SELECT count(DISTINCT l.id)::int AS v FROM loans l JOIN repayment_schedules sc ON sc.loan_id = l.id AND sc.is_current JOIN repayment_instalments i ON i.schedule_id = sc.id
          WHERE l.status = 'active' AND i.due_date = ${rangeOf({}).today} AND i.total_due > i.principal_paid + i.interest_paid ${loans}`],
      ['followup.write', 'loans_overdue', sql`SELECT count(*)::int AS v FROM v_overdue_loans o JOIN loans l ON l.id = o.loan_id WHERE true ${loans}`],
    ];
    const out: { key: string; count: number }[] = [];
    for (const [right, key, q] of work) if (principal.permissions.has(right)) out.push({ key, count: Number(await this.value(q as RawBuilder<{ v: number }>)) });
    return out;
  }

  /** §6.3 widgets: ten rows each, for the same filters. */
  async widgets(principal: Principal, f: DashboardFilters) {
    const r = rangeOf(f);
    const lw = loanWhere(this.scope, principal, f);
    const lwAny = loanWhere(this.scope, principal, f, { status: false });
    const rows = async <T>(q: RawBuilder<T>) => (await q.execute(this.db)).rows;
    return {
      waiting: await this.waiting(principal),
      due_today: await rows(sql`
        SELECT l.id AS loan_id, l.loan_no, c.full_name AS borrower, g.name AS "group", sum(i.total_due)::text AS due, sum(i.principal_paid + i.interest_paid)::text AS paid
          FROM repayment_instalments i JOIN repayment_schedules sc ON sc.id = i.schedule_id AND sc.is_current JOIN loans l ON l.id = i.loan_id
          JOIN customers c ON c.id = l.customer_id LEFT JOIN groups g ON g.id = l.group_id
         WHERE i.due_date = ${r.today} AND l.status IN ('active','closed') ${lwAny}
         GROUP BY l.id, c.id, g.id ORDER BY sum(i.total_due - i.principal_paid - i.interest_paid) DESC, l.loan_no LIMIT ${WIDGET_ROWS}`),
      collected_today: await rows(sql`
        SELECT p.id, p.payment_no, l.loan_no, c.full_name AS borrower, p.amount::text AS amount, p.payment_mode AS mode, u.full_name AS agent, p.status
          FROM payments p JOIN loans l ON l.id = p.loan_id JOIN customers c ON c.id = l.customer_id JOIN users u ON u.id = p.collected_by
         WHERE p.status = 'posted' AND ${istDate(sql`p.collected_at`)} = ${r.today} ${loanWhere(this.scope, principal, f, { at: sql`p.collected_at` })}
         ORDER BY p.collected_at DESC LIMIT ${WIDGET_ROWS}`),
      overdue: await rows(sql`
        SELECT l.id AS loan_id, l.loan_no, c.full_name AS borrower, o.days_overdue AS days, o.overdue_amount::text AS amount
          FROM v_overdue_loans o JOIN loans l ON l.id = o.loan_id JOIN customers c ON c.id = l.customer_id
         WHERE true ${lwAny} ORDER BY o.days_overdue DESC, o.overdue_amount DESC LIMIT ${WIDGET_ROWS}`),
      pending_verifications: [] as unknown[],
      pending_approvals: await rows(sql`
        SELECT a.id, a.application_no, a.loan_type, a.requested_total::text AS amount, a.status, a.submitted_at
          FROM loan_applications a WHERE a.status IN ('verification_completed','under_review') ${applicationWhere(this.scope, principal, f)}
         ORDER BY a.submitted_at NULLS LAST LIMIT ${WIDGET_ROWS}`),
      recent_applications: await rows(sql`
        SELECT a.id, a.application_no, a.loan_type, a.requested_total::text AS amount, a.status, a.created_at, u.full_name AS agent
          FROM loan_applications a LEFT JOIN users u ON u.id = a.agent_id WHERE a.status <> 'draft' ${applicationWhere(this.scope, principal, f)}
         ORDER BY a.created_at DESC LIMIT ${WIDGET_ROWS}`),
      // A7: a Branch Manager does not see payouts.
      recent_disbursements: !principal.permissions.has('disbursement.read') ? [] : await rows(sql`
        SELECT d.id, d.disbursement_no, l.loan_no, c.full_name AS borrower, d.approved_amount::text AS amount, d.status, d.disbursed_on::text AS disbursed_on
          FROM disbursements d JOIN loans l ON l.id = d.loan_id JOIN customers c ON c.id = l.customer_id
         WHERE true ${lw} ORDER BY d.updated_at DESC LIMIT ${WIDGET_ROWS}`),
      recent_transactions: await rows(sql`
        SELECT g.id::text AS id, g.entry_type, g.component, g.debit::text AS debit, g.credit::text AS credit, g.value_date::text AS value_date, l.loan_no, l.id AS loan_id
          FROM loan_ledger g JOIN loans l ON l.id = g.loan_id WHERE true ${loanWhere(this.scope, principal, f, { at: sql`g.posted_at` })} ORDER BY g.id DESC LIMIT ${WIDGET_ROWS}`),
      agent_ranking: await this.ranking(principal, f, r.from, r.to),
    };
  }

  /**
   * §21.4: collection efficiency beside the quality figures, never alone (rewarding collection
   * alone can push agents towards harsh recovery). Complaints arrive with grievances (R2).
   */
  async ranking(principal: Principal, f: DashboardFilters, from: string, to: string) {
    const s = this.scope.of(principal);
    const rows = await sql<{ agent_id: string; agent: string; due: string; collected: string; returned: number; reversed: number }>`
      SELECT u.id AS agent_id, u.full_name AS agent,
             (SELECT coalesce(sum(i.total_due), 0) FROM repayment_instalments i JOIN repayment_schedules sc ON sc.id = i.schedule_id AND sc.is_current
                JOIN loans l ON l.id = i.loan_id AND l.id IN (SELECT id FROM (${this.scope.loansOf(AGENT_COLUMN)}) al)
               WHERE i.due_date BETWEEN ${from} AND ${to} ${loanWhere(this.scope, principal, { ...f, agent_id: undefined }, { status: false })})::text AS due,
             (SELECT coalesce(sum(p.amount), 0) FROM payments p JOIN loans l ON l.id = p.loan_id
               WHERE p.collected_by = u.id AND p.status = 'posted' AND ${istDate(sql`p.collected_at`)} BETWEEN ${from} AND ${to} ${loanWhere(this.scope, principal, { ...f, agent_id: undefined }, { at: sql`p.collected_at` })})::text AS collected,
             (SELECT count(DISTINCT ci.application_id)::int FROM application_correction_items ci JOIN loan_applications a ON a.id = ci.application_id
               WHERE a.agent_id = u.id AND ${istDate(sql`ci.requested_at`)} BETWEEN ${from} AND ${to} ${applicationWhere(this.scope, principal, { ...f, agent_id: undefined })}) AS returned,
             (SELECT count(*)::int FROM payment_reversals x JOIN payments p ON p.id = x.payment_id JOIN loans l ON l.id = p.loan_id
               WHERE p.collected_by = u.id AND x.status = 'approved' AND ${istDate(sql`x.decided_at`)} BETWEEN ${from} AND ${to} ${loanWhere(this.scope, principal, { ...f, agent_id: undefined })}) AS reversed
        FROM users u
       WHERE u.id IN (SELECT id FROM (${this.scope.handlers()}) h)
         ${f.agent_id ? sql`AND u.id = ${f.agent_id}` : sql``}
         ${s.all ? sql`` : sql`AND u.id = ${s.agentId}`}`.execute(this.db);
    // Efficiency is of the dues given to a person: whoever has none this time is not ranked.
    return rows.rows
      .filter((x) => !new Decimal(x.due).isZero())
      .map((x) => {
        const due = new Decimal(x.due);
        return { agent_id: x.agent_id, agent: x.agent, due: m(x.due), collected: m(x.collected), efficiency_pct: due.isZero() ? null : new Decimal(x.collected).div(due).times(100).toFixed(1), returned_for_correction: x.returned, reversals: x.reversed, complaints: null as number | null };
      })
      .sort((a, b) => Number(b.efficiency_pct ?? -1) - Number(a.efficiency_pct ?? -1) || a.agent.localeCompare(b.agent))
      .slice(0, WIDGET_ROWS);
  }

  /** §6.4 field agent dashboard: the signed-in agent's own figures. */
  async agent(principal: Principal) {
    const me = principal.agentId!;
    const today = rangeOf({}).today;
    const month = today.slice(0, 7);
    const monthStart = `${month}-01`;
    // The loans the agent works: the same scope rule as the Today list and the reports (§4.3).
    const myLoans = sql`l.id IN (SELECT id FROM (${this.scope.loansOf(me)}) ml)`;
    const one = async <T>(q: RawBuilder<T>) => (await q.execute(this.db)).rows[0]!;
    const sales = await one(sql<{ n: number; amount: string }>`
      SELECT count(*)::int AS n, coalesce(sum(a.requested_total), 0)::text AS amount FROM loan_applications a WHERE a.agent_id = ${me} AND ${istDate(sql`a.submitted_at`)} = ${today}`);
    const apps = await one(sql<{ all: number; month: number; pending: number }>`
      SELECT count(*) FILTER (WHERE a.submitted_at IS NOT NULL)::int AS all,
             count(*) FILTER (WHERE a.submitted_at IS NOT NULL AND ${istDate(sql`a.submitted_at`)} >= ${monthStart})::int AS month,
             count(*) FILTER (WHERE a.status NOT IN ('draft','approved','rejected'))::int AS pending
        FROM loan_applications a WHERE a.agent_id = ${me}`);
    const approved = await one(sql<{ n: number }>`
      SELECT count(*)::int AS n FROM loans l JOIN loan_applications a ON a.id = l.application_id WHERE a.agent_id = ${me} AND ${istDate(sql`l.sanctioned_at`)} >= ${monthStart}`);
    const dues = await one(sql<{ target: string; remaining: string; people: number }>`
      SELECT coalesce(sum(i.total_due), 0)::text AS target,
             coalesce(sum(greatest(i.total_due - i.principal_paid - i.interest_paid, 0)), 0)::text AS remaining,
             count(DISTINCT l.customer_id) FILTER (WHERE i.total_due > i.principal_paid + i.interest_paid)::int AS people
        FROM repayment_instalments i JOIN repayment_schedules sc ON sc.id = i.schedule_id AND sc.is_current JOIN loans l ON l.id = i.loan_id
       WHERE i.due_date = ${today} AND l.status IN ('active','closed') AND ${myLoans}`);
    const collected = await one(sql<{ v: string }>`
      SELECT coalesce(sum(p.amount), 0)::text AS v FROM payments p WHERE p.collected_by = ${me} AND p.status = 'posted' AND ${istDate(sql`p.collected_at`)} = ${today}`);
    const monthDue = await one(sql<{ v: string }>`
      SELECT coalesce(sum(i.total_due), 0)::text AS v FROM repayment_instalments i JOIN repayment_schedules sc ON sc.id = i.schedule_id AND sc.is_current JOIN loans l ON l.id = i.loan_id
       WHERE i.due_date BETWEEN ${monthStart} AND ${today} AND l.status IN ('active','closed') AND ${myLoans}`);
    const monthCollected = await one(sql<{ v: string }>`
      SELECT coalesce(sum(p.amount), 0)::text AS v FROM payments p WHERE p.collected_by = ${me} AND p.status = 'posted' AND ${istDate(sql`p.collected_at`)} BETWEEN ${monthStart} AND ${today}`);
    const overdue = await one(sql<{ n: number; v: string }>`
      SELECT count(*)::int AS n, coalesce(sum(o.overdue_amount), 0)::text AS v FROM v_overdue_loans o JOIN loans l ON l.id = o.loan_id WHERE ${myLoans}`);
    return {
      as_of: new Date().toISOString(),
      today,
      assigned_customers: Number((await one(sql<{ n: number }>`SELECT count(*)::int AS n FROM (${this.scope.customersFull(me)}) x`)).n),
      assigned_groups: Number((await one(sql<{ n: number }>`SELECT count(*)::int AS n FROM (${this.scope.groupsOf(me)}) x`)).n),
      todays_sales: { count: sales.n, requested: m(sales.amount) },
      applications_submitted: { all_time: apps.all, this_month: apps.month },
      pending_applications: apps.pending,
      approved_loans_this_month: approved.n,
      collection_target_today: m(dues.target),
      collected_today: m(collected.v),
      // §6.4: from unpaid dues, never target minus collected (an arrears payment can exceed the target).
      remaining_target: m(dues.remaining),
      remaining_people: dues.people,
      overdue: { loans: overdue.n, amount: m(overdue.v) },
      month: { from: monthStart, due: m(monthDue.v), collected: m(monthCollected.v), applications: apps.month },
      // Collected the same way as collected_today: payments this agent posted.
      week: await this.week(today, sql`AND ${myLoans}`, (from, to) => sql<{ d: string; v: string }>`
        SELECT ${istDate(sql`p.collected_at`)}::text AS d, sum(p.amount)::text AS v FROM payments p
         WHERE p.collected_by = ${me} AND p.status = 'posted' AND ${istDate(sql`p.collected_at`)} BETWEEN ${from} AND ${to} GROUP BY 1`),
    };
  }
}
