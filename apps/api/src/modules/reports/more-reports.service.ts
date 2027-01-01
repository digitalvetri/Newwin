import { Inject, Injectable } from '@nestjs/common';
import type { DeskTab, ReportCode, ReportFilters, ReportRow } from '@newwin/contracts';
import Decimal from 'decimal.js';
import { sql, type RawBuilder } from 'kysely';
import type { Principal } from '../../common/access';
import { mobileFor } from '../../common/mobile';
import { ScopeService } from '../../common/scope.service';
import { DATABASE, type Database } from '../../db/database';
import { AttendanceService } from '../attendance/attendance.service';
import { DeskService } from '../collections/desk.service';
import { figures, FiguresService, weekOf } from '../collections/figures.service';
import { countedTotal, expenseEntries, incomeByPart, incomeEntries, INCOME_PARTS, monthlyTotals } from '../expenses/expenses.queries';
import { SalaryService } from '../salary/salary.service';
import { customerWhere, istDate, loansOnce, loanWhere, type Range } from './filters';
import { add, barsBy, barsInTime, col, count, CUSTOMER, D, LOAN, m, money, sum, TYPE, type ReportBody } from './report-parts';

type F = Partial<ReportFilters>;
type Build = (p: Principal, f: F, r: Range) => Promise<ReportBody>;
const FIVE = [add('collection', 'To collect'), add('collected', 'Collected'), add('savings_collection', 'Savings to collect'), add('savings_collected', 'Savings collected'), add('overall', 'Overall collected')];
const GROUP = col('group', 'Group', 'text', { link: 'group' });
const FE = col('agent', 'Field Executive');
const INCOME_NAMES = { interest: 'Interest', processing: 'Processing charges', document: 'Document charges', other: 'Other charges' } as const;
/** More than any list has. One reading of the whole list is quicker than many pages. */
const ALL = 1_000_000;
const FIVE_NOTE = 'UPI and bank money counts after it is checked. A wrong entry is taken off on the day it was cancelled.';
const inIndia = (v: unknown) => (v ? new Date(new Date(v as string).getTime() + 330 * 60_000).toISOString().slice(0, 10) : null);

/** The reports that came with C-30. Each asks the service that already works out its figure; none has a calculation of its own. */
@Injectable()
export class MoreReportsService {
  readonly builders: Partial<Record<ReportCode, Build>>;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly scope: ScopeService,
    private readonly figures: FiguresService,
    private readonly desk: DeskService,
    private readonly attendance: AttendanceService,
    private readonly salaries: SalaryService,
  ) {
    this.builders = {
      weekly_collection: (p, f, r) => this.weekly(p, f, r),
      collection_by_agent: (p, f, r) => this.collectionBy('agent', p, f, r),
      collection_by_center: (p, f, r) => this.collectionBy('center', p, f, r),
      part_paid: (p, f) => this.partPaid(p, f),
      promise_to_pay: (p, f) => this.promises(p, f),
      advance: (p, f) => this.advance(p, f),
      closed_loan: (p, f, r) => this.closed(p, f, r),
      loans_by_product: (p, f, r) => this.byProduct(p, f, r),
      group_report: (p, f) => this.groups(p, f),
      followup: (p, f, r) => this.followups(p, f, r),
      savings: (p, f, r) => this.savings(p, f, r),
      income_expenses: (p, f, r) => this.incomeAndExpenses(p, f, r),
      expenses_by_category: (p, f, r) => this.byCategory(p, f, r),
      charges: (_p, f, r) => this.charges(f, r),
      customers: (p, f) => this.customers(p, f),
      enrolment: (p, f, r) => this.enrolment(p, f, r),
      attendance: (p, _f, r) => this.attendanceDays(p, r),
      salary: (p, _f, r) => this.salary(p, r),
    };
  }

  private async rows(q: RawBuilder<ReportRow>): Promise<ReportRow[]> {
    return (await q.execute(this.db)).rows;
  }

  // ---------- Collection ----------

  private five(rows: ReportRow[]) {
    const t = figures(rows as unknown as Parameters<typeof figures>[0]);
    return [money('To collect', t.collection), money('Collected', t.collected), money('Savings collected', t.savings_collected), money('Overall collected', t.overall)];
  }

  /** Whole weeks, so that a week here is the week of the dashboard. */
  private async weekly(p: Principal, f: F, r: Range): Promise<ReportBody> {
    const [from, to] = [weekOf(r.from)[0], weekOf(r.to)[1]];
    const days = await this.figures.days(p, f, from, to);
    const rows: ReportRow[] = [];
    for (let i = 0; i < days.length; i += 7) rows.push({ week_from: days[i]!.date, week_to: days[i + 6]!.date, ...figures(days.slice(i, i + 7)) });
    return {
      range: { from, to },
      columns: [col('week_from', 'Sunday', 'date'), col('week_to', 'Saturday', 'date'), ...FIVE],
      rows,
      figures: this.five(rows),
      chart: barsInTime('Each week', ['To collect', 'Collected'], rows.map((x) => ({ date: String(x.week_from), values: [String(x.collection), String(x.collected)] }))),
      notes: [`Whole weeks, Sunday to Saturday. ${FIVE_NOTE}`],
    };
  }

  private async collectionBy(by: 'agent' | 'center', p: Principal, f: F, r: Range): Promise<ReportBody> {
    const rows = (await this.figures.by(p, f, r.from, r.to, by)).map(({ id: _id, name, ...x }): ReportRow => ({ name: name ?? (by === 'agent' ? 'Nobody yet' : 'No center'), ...x }));
    const top = [...rows].sort((a, b) => D(b.collection).cmp(D(a.collection)) || D(b.collected).cmp(D(a.collected))).slice(0, 12);
    return {
      columns: [col('name', by === 'agent' ? 'Field Executive' : 'Center'), ...FIVE],
      rows,
      figures: this.five(rows),
      chart: top.length ? { title: top.length < rows.length ? 'The 12 biggest' : 'To collect and collected', type: 'money', series: ['To collect', 'Collected'], points: top.map((x) => ({ label: String(x.name), values: [String(x.collection), String(x.collected)] })) } : null,
      notes: [by === 'agent' ? `A loan is counted for the Field Executive it has now, also when another person took the money. ${FIVE_NOTE}` : FIVE_NOTE],
    };
  }

  /** The rows of a tab of the Collection page. */
  private async tab(p: Principal, tab: DeskTab, f: F): Promise<ReportRow[]> {
    const { branch_id, center_id, group_id, agent_id, loan_type, pin_code } = f;
    const { data } = await this.desk.list(p, tab, { branch_id, center_id, group_id, agent_id, loan_type, pin_code, limit: ALL });
    return data.map((x) => ({ ...(x as ReportRow), borrower: x.customer as string, group: x.group_name as string | null, agent: x.field_executive as string | null, last_paid: inIndia(x.last_paid) }));
  }

  private async partPaid(p: Principal, f: F): Promise<ReportBody> {
    const rows = await this.tab(p, 'part_paid', f);
    return {
      columns: [CUSTOMER, col('primary_mobile', 'Mobile'), LOAN, GROUP, col('center', 'Center'), add('part_paid', 'Paid'), add('part_left', 'Still to pay'), col('last_paid', 'Paid on', 'date'), col('days_late', 'Delay days', 'int'), col('promised_date', 'Promised for', 'date'), FE],
      rows,
      figures: [count('Loans', rows.length), money('Paid', sum(rows, 'part_paid')), money('Still to pay', sum(rows, 'part_left'))],
      notes: ['Only payments that were due and are paid in part. The same list is on the Collection page.'],
    };
  }

  private async promises(p: Principal, f: F): Promise<ReportBody> {
    const rows = await this.tab(p, 'promises', f);
    const of = (state: string) => rows.filter((x) => x.promise === state).length;
    return {
      columns: [CUSTOMER, col('primary_mobile', 'Mobile'), LOAN, GROUP, col('center', 'Center'), col('promise', 'Promise', 'text', { code: true }), add('promised_amount', 'Amount promised'), col('promised_date', 'Promised for', 'date'), col('days_late', 'Delay days', 'int'), col('taken_by', 'Taken by'), FE],
      rows,
      figures: [count('Still to come', of('coming')), count('For today', of('today')), count('Kept', of('kept')), count('Broken', of('broken'))],
      chart: barsBy('Promises', rows, 'promise'),
      notes: ['The last promise of each loan. A kept promise stays in the list for 30 days.'],
    };
  }

  private async advance(p: Principal, f: F): Promise<ReportBody> {
    const rows = await this.tab(p, 'advance', f);
    return {
      columns: [CUSTOMER, col('primary_mobile', 'Mobile'), LOAN, GROUP, col('center', 'Center'), add('ahead', 'Paid in advance'), col('ahead_from', 'From payment', 'int'), col('ahead_to', 'To payment', 'int'), col('next_due', 'Next due', 'date'), FE],
      rows,
      figures: [count('Loans', rows.length), money('Paid in advance', sum(rows, 'ahead'))],
      notes: ['Money paid for payments that are due after today.'],
    };
  }

  // ---------- Loans ----------

  private async closed(p: Principal, f: F, r: Range): Promise<ReportBody> {
    const paid = (part: string) => sql`coalesce((SELECT sum(x.credit - x.debit) FROM loan_ledger x WHERE x.loan_id = l.id AND x.component = ${part} AND x.entry_type IN ('payment','payment_reversal')), 0)::numeric(14,2)::text`;
    const rows = await this.rows(sql<ReportRow>`
      SELECT l.id AS loan_id, l.customer_id, l.group_id, l.loan_no, c.full_name AS borrower, g.name AS "group", l.loan_type, ${istDate(sql`l.activated_at`)}::text AS given_on, ${istDate(sql`l.closed_at`)}::text AS closed_on, l.closure_type,
             coalesce(l.disbursed_amount, 0)::numeric(14,2)::text AS disbursed, ${paid('principal')} AS principal_paid, ${paid('interest')} AS interest_paid
        FROM loans l JOIN customers c ON c.id = l.customer_id LEFT JOIN groups g ON g.id = l.group_id
       WHERE l.status = 'closed' AND ${istDate(sql`l.closed_at`)} BETWEEN ${r.from} AND ${r.to} ${loanWhere(this.scope, p, f, { status: false })}
       ORDER BY l.closed_at, l.loan_no`);
    return {
      columns: [LOAN, CUSTOMER, GROUP, TYPE, col('given_on', 'Given on', 'date'), col('closed_on', 'Closed on', 'date'), col('closure_type', 'How it closed', 'text', { code: true }), add('disbursed', 'Loan amount'), add('principal_paid', 'Principal paid'), add('interest_paid', 'Interest paid')],
      rows,
      figures: [count('Loans closed', rows.length), money('Loan amount', sum(rows, 'disbursed')), money('Interest paid', sum(rows, 'interest_paid'))],
      notes: ['Loans that closed in these dates.'],
    };
  }

  private async byProduct(p: Principal, f: F, r: Range): Promise<ReportBody> {
    const given = loanWhere(this.scope, p, f, { status: false, once: true, at: sql`g.posted_at` });
    const now = loanWhere(this.scope, p, f, { status: false, once: true });
    const rows = await this.rows(sql<ReportRow>`
      WITH ${loansOnce(this.scope, p)} parts AS (
        SELECT g.loan_id, (CASE WHEN g.entry_type = 'disbursement' THEN 1 ELSE -1 END) AS given, g.debit - g.credit AS disbursed, 0 AS running, 0::numeric AS balance
          FROM loan_ledger g JOIN loans l ON l.id = g.loan_id
         WHERE g.component = 'principal' AND g.entry_type IN ('disbursement','disbursement_reversal') AND g.value_date BETWEEN ${r.from} AND ${r.to} ${given}
        UNION ALL
        SELECT l.id, 0, 0, 1, 0 FROM loans l WHERE l.status = 'active' ${now}
        UNION ALL
        SELECT g.loan_id, 0, 0, 0, g.debit - g.credit FROM loan_ledger g JOIN loans l ON l.id = g.loan_id WHERE g.component = 'principal' AND g.value_date <= ${r.to} ${now})
      SELECT l.loan_type, pr.name AS product, sum(x.given)::int AS given, sum(x.disbursed)::numeric(14,2)::text AS disbursed, sum(x.running)::int AS running, sum(x.balance)::numeric(14,2)::text AS principal_outstanding
        FROM parts x JOIN loans l ON l.id = x.loan_id JOIN loan_applications a ON a.id = l.application_id JOIN loan_products pr ON pr.id = a.product_id
       GROUP BY l.loan_type, pr.id ORDER BY l.loan_type, pr.name`);
    const total = (k: string) => rows.reduce((t, x) => t + Number(x[k]), 0);
    return {
      columns: [TYPE, col('product', 'Product'), add('given', 'Loans given', 'int'), add('disbursed', 'Amount given'), add('running', 'Running now', 'int'), add('principal_outstanding', 'Principal left')],
      rows,
      figures: [count('Loans given', total('given')), money('Amount given', sum(rows, 'disbursed')), count('Running now', total('running')), money('Principal left', sum(rows, 'principal_outstanding'))],
      chart: barsBy('Principal left', rows, 'product', 'principal_outstanding'),
      notes: ['Loans given are of the chosen dates. Principal left is on the last day of them.'],
    };
  }

  private async groups(p: Principal, f: F): Promise<ReportBody> {
    const s = this.scope.of(p);
    const rows = await this.rows(sql<ReportRow>`
      WITH mine AS MATERIALIZED (
        SELECT g.* FROM groups g WHERE true
          ${f.branch_id ? sql`AND g.branch_id = ${f.branch_id}` : sql``} ${f.center_id ? sql`AND g.center_id = ${f.center_id}` : sql``} ${f.group_id ? sql`AND g.id = ${f.group_id}` : sql``}
          ${f.agent_id ? sql`AND g.id IN (SELECT id FROM (${this.scope.groupsOf(f.agent_id)}) x)` : sql``} ${s.all ? sql`` : sql`AND g.id IN (SELECT id FROM (${this.scope.groupsOf(s)}) y)`}),
      money AS (
        SELECT l.group_id, count(*) FILTER (WHERE l.status = 'active')::int AS running, sum(b.given) AS given, sum(b.balance) AS balance, sum(o.overdue_amount) AS late
          FROM loans l LEFT JOIN v_overdue_loans o ON o.loan_id = l.id
          LEFT JOIN (SELECT x.loan_id, sum(x.debit - x.credit) AS balance, sum(x.debit - x.credit) FILTER (WHERE x.entry_type IN ('disbursement','disbursement_reversal')) AS given FROM loan_ledger x WHERE x.component = 'principal' GROUP BY 1) b ON b.loan_id = l.id
         WHERE l.group_id IN (SELECT id FROM mine) GROUP BY 1)
      SELECT g.id AS group_id, g.group_code, g.name AS "group", ce.name AS center, b.name AS branch, st.stage,
             (SELECT c.full_name FROM group_leaders gl JOIN group_members gm ON gm.id = gl.group_member_id JOIN customers c ON c.id = gm.customer_id WHERE gl.group_id = g.id AND gl.effective_to IS NULL LIMIT 1) AS leader,
             (SELECT count(*)::int FROM group_members gm WHERE gm.group_id = g.id AND gm.left_on IS NULL) AS members,
             coalesce(x.running, 0) AS running, coalesce(x.given, 0)::numeric(14,2)::text AS disbursed, coalesce(x.balance, 0)::numeric(14,2)::text AS principal_outstanding, coalesce(x.late, 0)::numeric(14,2)::text AS overdue
        FROM mine g JOIN branches b ON b.id = g.branch_id LEFT JOIN centers ce ON ce.id = g.center_id LEFT JOIN v_group_stage st ON st.group_id = g.id LEFT JOIN money x ON x.group_id = g.id
       ORDER BY g.group_code`);
    return {
      columns: [col('group_code', 'Group ID', 'text', { link: 'group' }), col('group', 'Group'), col('center', 'Center'), col('branch', 'Branch'), col('leader', 'Leader'), col('stage', 'Stage', 'text', { code: true }), add('members', 'Members', 'int'), add('running', 'Running loans', 'int'), add('disbursed', 'Loans given'), add('principal_outstanding', 'Principal left'), add('overdue', 'Overdue')],
      rows,
      figures: [count('Groups', rows.length), count('Members', rows.reduce((t, x) => t + Number(x.members), 0)), money('Principal left', sum(rows, 'principal_outstanding')), money('Overdue', sum(rows, 'overdue'))],
      notes: ['Money of the group loans only. A loan a member has alone is not in it.'],
    };
  }

  // ---------- Late ----------

  private async followups(p: Principal, f: F, r: Range): Promise<ReportBody> {
    const day = istDate(sql`x.contacted_at`);
    const rows = await this.rows(sql<ReportRow>`
      SELECT l.id AS loan_id, l.customer_id, l.group_id, ${day}::text AS date, c.full_name AS borrower, l.loan_no, g.name AS "group", x.channel, x.outcome, x.promised_amount::text AS promised_amount, x.promised_date::text AS promised_date,
             ${istDate(sql`x.next_followup_at`)}::text AS next_on, u.full_name AS by_name, x.notes
        FROM followups x JOIN loans l ON l.id = x.loan_id JOIN customers c ON c.id = l.customer_id LEFT JOIN groups g ON g.id = l.group_id JOIN users u ON u.id = x.agent_id
       WHERE ${day} BETWEEN ${r.from} AND ${r.to} ${loanWhere(this.scope, p, f, { status: false })}
       ORDER BY x.contacted_at DESC, x.id`);
    return {
      columns: [col('date', 'Date', 'date'), CUSTOMER, LOAN, GROUP, col('channel', 'How', 'text', { code: true }), col('outcome', 'What they said', 'text', { code: true }), add('promised_amount', 'Amount promised'), col('promised_date', 'Promised for', 'date'), col('next_on', 'Next follow-up', 'date'), col('by_name', 'Done by'), col('notes', 'Notes')],
      rows,
      figures: [count('Follow-ups', rows.length), count('Customers', new Set(rows.map((x) => x.customer_id)).size), count('Promised to pay', rows.filter((x) => x.outcome === 'promise_to_pay').length)],
      chart: barsBy('What they said', rows, 'outcome'),
      notes: ['Every call, visit and message written down in these dates.'],
    };
  }

  // ---------- Savings ----------

  private async savings(p: Principal, f: F, r: Range): Promise<ReportBody> {
    const inside = sql`v.value_date BETWEEN ${r.from} AND ${r.to}`;
    const rows = await this.rows(sql<ReportRow>`
      SELECT l.id AS loan_id, l.customer_id, l.group_id, c.full_name AS borrower, l.loan_no, g.name AS "group", ce.name AS center,
             s.opening::text AS opening, s.collected::text AS collected, s.returned::text AS returned, (s.opening + s.collected - s.returned)::text AS closing
        FROM (SELECT v.loan_id, coalesce(sum(v.credit - v.debit) FILTER (WHERE v.value_date < ${r.from}), 0)::numeric(14,2) AS opening,
                     coalesce(sum(v.credit - v.debit) FILTER (WHERE ${inside} AND v.entry_type <> 'returned'), 0)::numeric(14,2) AS collected,
                     coalesce(sum(v.debit) FILTER (WHERE ${inside} AND v.entry_type = 'returned'), 0)::numeric(14,2) AS returned
                FROM savings_ledger v WHERE v.value_date <= ${r.to} GROUP BY v.loan_id) s
        JOIN loans l ON l.id = s.loan_id JOIN customers c ON c.id = l.customer_id LEFT JOIN groups g ON g.id = l.group_id LEFT JOIN centers ce ON ce.id = coalesce(g.center_id, c.center_id)
       WHERE (s.opening <> 0 OR s.collected <> 0 OR s.returned <> 0) ${loanWhere(this.scope, p, f, { status: false })}
       ORDER BY c.full_name, l.loan_no`);
    const t = (k: string) => sum(rows, k);
    return {
      columns: [CUSTOMER, LOAN, GROUP, col('center', 'Center'), add('opening', 'At the start'), add('collected', 'Collected'), add('returned', 'Returned'), add('closing', 'At the end')],
      rows,
      figures: [money('At the start', t('opening')), money('Collected', t('collected')), money('Returned', t('returned')), money('At the end', t('closing'))],
      notes: ['At the start + collected - returned = at the end. A wrong entry is taken off what was collected on the day it was cancelled.'],
    };
  }

  // ---------- Money: the whole company ----------

  private counted(p: Principal, f: F, r: Range) {
    return expenseEntries(this.db, p, { from: r.from, to: r.to, branch_id: f.branch_id }).then((all) => all.filter((x) => x.is_counted));
  }

  private categories(entries: Awaited<ReturnType<typeof expenseEntries>>): ReportRow[] {
    const all = new Map<string, { entries: number; amount: Decimal }>();
    for (const e of entries) {
      const x = all.get(e.category) ?? { entries: 0, amount: new Decimal(0) };
      all.set(e.category, { entries: x.entries + 1, amount: x.amount.plus(e.amount) });
    }
    return [...all].sort((a, b) => b[1].amount.cmp(a[1].amount)).map(([category, x]) => ({ category, entries: x.entries, amount: x.amount.toFixed(2) }));
  }

  private async incomeAndExpenses(p: Principal, f: F, r: Range): Promise<ReportBody> {
    const [income, spent] = await Promise.all([incomeByPart(this.db, { from: r.from, to: r.to, branch_id: f.branch_id }), this.counted(p, f, r)]);
    const expenses = countedTotal(spent);
    const profit = D(income.total).minus(expenses);
    const rows: ReportRow[] = [
      ...INCOME_PARTS.map((k) => ({ kind: 'Income', name: INCOME_NAMES[k], income: income[k], expense: null })),
      ...this.categories(spent).map((x) => ({ kind: 'Expense', name: x.category!, income: null, expense: x.amount! })),
    ];
    // Months are compared only when the dates begin with a whole month.
    const months = r.from.endsWith('-01') && r.from.slice(0, 7) !== r.to.slice(0, 7) ? await monthlyTotals(this.db, { from: r.from, to: r.to, branch_id: f.branch_id }) : null;
    return {
      columns: [col('kind', 'Kind'), col('name', 'What'), add('income', 'Income'), add('expense', 'Expenses')],
      rows,
      figures: [money('Income', income.total), money('Expenses', expenses.toFixed(2)), money(profit.isNeg() ? 'Loss' : 'Profit', profit.abs().toFixed(2))],
      chart: months
        ? barsInTime('Income against expenses', ['Income', 'Expenses'], months.map((x) => ({ date: `${x.month}-01`, values: [x.income, x.expenses] })))
        : { title: 'Income against expenses', type: 'money', series: ['Amount'], points: [{ label: 'Income', values: [income.total] }, { label: 'Expenses', values: [expenses.toFixed(2)] }] },
      notes: ['Income is interest and charges that were received. Principal and savings are never income. An expense counts after the Admin says OK.'],
    };
  }

  private async byCategory(p: Principal, f: F, r: Range): Promise<ReportBody> {
    const rows = this.categories(await this.counted(p, f, r));
    return {
      columns: [col('category', 'Category'), add('entries', 'Entries', 'int'), add('amount', 'Amount')],
      rows,
      figures: [money('Total expenses', sum(rows, 'amount')), count('Categories', rows.length), count('Entries', rows.reduce((t, x) => t + Number(x.entries), 0))],
      chart: barsBy('Spent on', rows, 'category', 'amount'),
      notes: ['An expense counts after the Admin says OK. A wrong entry and its correction come to nothing.'],
    };
  }

  private async charges(f: F, r: Range): Promise<ReportBody> {
    const entries = (await incomeEntries(this.db, { from: r.from, to: r.to, branch_id: f.branch_id }, null)).filter((x) => x.part !== 'interest');
    const people = new Map((entries.length ? await this.db.selectFrom('customers').select(['id', 'full_name']).where('id', 'in', [...new Set(entries.map((x) => x.customer_id))]).execute() : []).map((c) => [c.id, c.full_name]));
    const rows = entries.map((x): ReportRow => ({ loan_id: x.loan_id, customer_id: x.customer_id, date: x.date, borrower: people.get(x.customer_id) ?? null, loan_no: x.loan_no, charge: INCOME_NAMES[x.part], amount: m(x.amount), taken_back: x.taken_back ? 'Yes' : null }));
    const of = (part: 'processing' | 'document' | 'other') => sum(rows.filter((x) => x.charge === INCOME_NAMES[part]), 'amount');
    return {
      columns: [col('date', 'Date', 'date'), CUSTOMER, LOAN, col('charge', 'Charge'), col('taken_back', 'Taken back'), add('amount', 'Amount')],
      rows,
      figures: [money(INCOME_NAMES.processing, of('processing')), money(INCOME_NAMES.document, of('document')), money(INCOME_NAMES.other, of('other')), money('All charges', sum(rows, 'amount'))],
      chart: barsBy('Charges received', rows, 'charge', 'amount'),
      notes: ['Charges paid by the customer or cut from the loan. Interest is not in it.'],
    };
  }

  // ---------- People ----------

  private async customers(p: Principal, f: F): Promise<ReportBody> {
    const rows = await this.rows(sql<ReportRow>`
      WITH mine AS MATERIALIZED (SELECT c.* FROM customers c WHERE c.status IN ('active','inactive') ${customerWhere(this.scope, p, f)}),
      money AS (
        SELECT l.customer_id, count(*) FILTER (WHERE l.status = 'active')::int AS running, sum(b.balance) AS balance, sum(o.overdue_amount) AS late
          FROM loans l LEFT JOIN v_overdue_loans o ON o.loan_id = l.id LEFT JOIN (SELECT x.loan_id, sum(x.debit - x.credit) AS balance FROM loan_ledger x WHERE x.component = 'principal' GROUP BY 1) b ON b.loan_id = l.id
         WHERE l.customer_id IN (SELECT id FROM mine) GROUP BY 1)
      SELECT c.id AS customer_id, c.customer_code, c.full_name AS borrower, c.primary_mobile, ce.name AS center, b.name AS branch,
             (SELECT u.full_name FROM users u WHERE u.id = (SELECT ${ScopeService.agentOfLoan()} FROM (SELECT NULL::uuid AS id, NULL::uuid AS group_id, c.id AS customer_id) l)) AS agent,
             ${istDate(sql`c.created_at`)}::text AS joined, c.status, coalesce(x.running, 0) AS running, coalesce(x.balance, 0)::numeric(14,2)::text AS principal_outstanding, coalesce(x.late, 0)::numeric(14,2)::text AS overdue
        FROM mine c JOIN branches b ON b.id = c.branch_id LEFT JOIN centers ce ON ce.id = c.center_id LEFT JOIN money x ON x.customer_id = c.id
       ORDER BY c.full_name, c.customer_code`);
    for (const x of rows) x.primary_mobile = mobileFor(p, String(x.primary_mobile));
    return {
      columns: [col('customer_code', 'Customer ID'), CUSTOMER, col('primary_mobile', 'Mobile'), col('center', 'Center'), col('branch', 'Branch'), FE, col('joined', 'Registered', 'date'), add('running', 'Running loans', 'int'), add('principal_outstanding', 'Principal left'), add('overdue', 'Overdue'), col('status', 'Status', 'text', { code: true })],
      rows,
      figures: [count('Customers', rows.length), count('With a running loan', rows.filter((x) => Number(x.running) > 0).length), money('Principal left', sum(rows, 'principal_outstanding')), money('Overdue', sum(rows, 'overdue'))],
      notes: ['Everybody who is registered, with or without a loan.'],
    };
  }

  private async enrolment(p: Principal, f: F, r: Range): Promise<ReportBody> {
    const day = istDate(sql`c.created_at`);
    const rows = await this.rows(sql<ReportRow>`
      SELECT c.id AS customer_id, ${day}::text AS date, c.customer_code, c.full_name AS borrower, c.primary_mobile, ce.name AS center, b.name AS branch, u.full_name AS by_name, (SELECT count(*)::int FROM loans l WHERE l.customer_id = c.id AND l.status IN ('active','closed')) AS loans
        FROM customers c JOIN branches b ON b.id = c.branch_id LEFT JOIN centers ce ON ce.id = c.center_id LEFT JOIN users u ON u.id = c.created_by
       WHERE c.status <> 'merged' AND ${day} BETWEEN ${r.from} AND ${r.to} ${customerWhere(this.scope, p, f)}
       ORDER BY c.created_at, c.customer_code`);
    for (const x of rows) x.primary_mobile = mobileFor(p, String(x.primary_mobile));
    return {
      columns: [col('date', 'Date', 'date'), col('customer_code', 'Customer ID'), CUSTOMER, col('primary_mobile', 'Mobile'), col('center', 'Center'), col('branch', 'Branch'), col('by_name', 'Registered by'), add('loans', 'Loans given', 'int')],
      rows,
      figures: [count('New customers', rows.length), count('With a loan', rows.filter((x) => Number(x.loans) > 0).length), count('Centers', new Set(rows.map((x) => x.center).filter(Boolean)).size)],
      chart: barsInTime('New customers', ['New customers'], rows.map((x) => ({ date: String(x.date), values: ['1'] })), 'int'),
      notes: ['Customers registered in these dates.'],
    };
  }

  private months(r: Range): string[] {
    const out: string[] = [];
    for (let y = Number(r.from.slice(0, 4)), n = Number(r.from.slice(5, 7)); ; n === 12 ? ((y += 1), (n = 1)) : (n += 1)) {
      const month = `${y}-${String(n).padStart(2, '0')}`;
      if (month > r.to.slice(0, 7)) return out;
      out.push(month);
    }
  }

  /** The days of the Attendance page. Who may not see everybody gets their own row. */
  private async attendanceDays(p: Principal, r: Range): Promise<ReportBody> {
    const DAYS = [['present', 'Present'], ['half_day', 'Half day'], ['absent', 'Absent'], ['leave', 'Leave'], ['holiday', 'Holiday'], ['weekly_off', 'Weekly off'], ['check_out_missing', 'No check out'], ['worked', 'Worked, no times set'], ['late', 'Came late']] as const;
    const people = new Map<string, ReportRow>();
    for (const month of this.months(r)) {
      for (const x of (await this.attendance.month(p, month)).people) {
        const row = people.get(x.id) ?? { staff_code: x.staff_code, full_name: x.full_name, role_name: x.role_name, ...Object.fromEntries(DAYS.map(([k]) => [k, 0])) };
        for (const d of x.days) {
          if (d.date < r.from || d.date > r.to) continue;
          if (d.status in row) row[d.status] = Number(row[d.status]) + 1;
          if (d.late) row.late = Number(row.late) + 1;
        }
        people.set(x.id, row);
      }
    }
    const rows = [...people.values()].sort((a, b) => String(a.full_name).localeCompare(String(b.full_name)));
    const total = (k: string) => rows.reduce((t, x) => t + Number(x[k]), 0);
    return {
      columns: [col('staff_code', 'Staff ID'), col('full_name', 'Name'), col('role_name', 'Role'), ...DAYS.map(([k, label]) => add(k, label, 'int'))],
      rows,
      figures: [count('People', rows.length), count('Days present', total('present')), count('Days absent', total('absent')), count('Days on leave', total('leave'))],
      notes: ['The same days as on the Attendance page. A day that came late is also counted as present or half day.'],
    };
  }

  /** The months of the Salary page. A month that has not come has no salary. */
  private async salary(p: Principal, r: Range): Promise<ReportBody> {
    const rows: ReportRow[] = [];
    const missing = new Set<string>();
    const months = this.months(r).filter((x) => x <= r.today.slice(0, 7));
    for (const month of months) {
      const s = await this.salaries.month(p, month);
      for (const x of s.lines) rows.push({ month, staff_code: x.staff_code, full_name: x.full_name, role_name: x.role_name, paid_days: x.paid_days, salary: x.salary, allowances: x.allowances, correction: x.correction, advance: x.advance, deductions: D(x.deductions).plus(x.pf).plus(x.esi).plus(x.professional_tax).toFixed(2), net_pay: x.net_pay, paid: s.paid ? 'Paid' : 'Not paid yet' });
      for (const x of s.no_salary) missing.add(x.full_name);
    }
    return {
      columns: [col('month', 'Month', 'month'), col('staff_code', 'Staff ID'), col('full_name', 'Name'), col('role_name', 'Role'), col('paid_days', 'Paid days', 'int'), add('salary', 'Salary'), add('allowances', 'Allowances'), add('correction', 'Correction'), add('advance', 'Advance cut'), add('deductions', 'Deductions'), add('net_pay', 'Net pay'), col('paid', 'Status')],
      rows,
      figures: [money('Salary', sum(rows, 'salary')), money('Advance cut', sum(rows, 'advance')), money('Deductions', sum(rows, 'deductions')), money('Net pay', sum(rows, 'net_pay'))],
      notes: ['Whole months, also when the dates begin or end inside a month. A month that is not paid yet can still change.', ...(missing.size ? [`No salary is set for: ${[...missing].sort().join(', ')}.`] : [])],
    };
  }
}
