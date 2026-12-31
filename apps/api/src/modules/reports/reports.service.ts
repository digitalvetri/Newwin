import { Inject, Injectable } from '@nestjs/common';
import { EXPENSE_MODE_NAMES, EXPENSE_STATUS_NAMES, RECONCILED_REPORTS, REPORT_NEEDS, REPORT_TITLES, type ReportCode, type ReportFilters, dateWords } from '@newwin/contracts';
import Decimal from 'decimal.js';
import { sql } from 'kysely';
import type { Principal } from '../../common/access';
import { AppError, forbidden } from '../../common/errors';
import { waitingCovers } from '../collections/figures.service';
import { ScopeService } from '../../common/scope.service';
import { DATABASE, type Database } from '../../db/database';
import { SettingsService } from '../settings/settings.service';
import { countedTotal, expenseEntries } from '../expenses/expenses.queries';
import { applicationWhere, dayBefore, istDate, loanWhere, rangeOf, type Range } from './filters';

export type ColumnType = 'text' | 'money' | 'date' | 'int' | 'datetime';
export interface Column {
  key: string;
  label: string;
  type: ColumnType;
}
export type Row = Record<string, string | number | null>;

/** §22.3: the principal check that ends every financial report. */
export interface Reconciliation {
  opening_principal: string;
  disbursed: string;
  disbursement_reversals: string;
  principal_collected: string;
  principal_reversed: string;
  waived: string;
  written_off: string;
  closing_principal: string;
  ledger_closing_principal: string;
  difference: string;
  matches: boolean;
}

export interface ReportResult {
  code: ReportCode;
  title: string;
  as_of: string;
  range: { from: string; to: string };
  filters: Partial<ReportFilters>;
  columns: Column[];
  rows: Row[];
  row_count: number;
  totals: Record<string, string | number>;
  /** Labels for the totals, in display order. */
  total_labels: Record<string, string>;
  reconciliation: Reconciliation | null;
  notes: string[];
  /** The chosen filters in words for the exported file, where the plain values would be IDs. */
  filter_words?: [string, string][];
}

/** Rows sent to the screen; exports carry every row (§22.4). */
export const SCREEN_ROWS = 500;

const D = (v: unknown) => new Decimal(String(v ?? 0));
const m = (v: unknown) => D(v).toFixed(2);
const sum = (rows: Row[], key: string) => rows.reduce((t, r) => t.plus(String(r[key] ?? 0)), new Decimal(0)).toFixed(2);
const col = (key: string, label: string, type: ColumnType = 'text'): Column => ({ key, label, type });

/**
 * Reports (§22, §27.25). The money in a report comes from the operational records (payments,
 * allocations, disbursements, schedules); the dashboard reads the ledger (§6.1). The two paths are
 * independent, so "KPI equals report" is a real check, and §22.3 compares the report's own
 * movement of principal with the ledger balance.
 */
@Injectable()
export class ReportsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly scope: ScopeService,
    private readonly settings: SettingsService,
  ) {}

  /** The reports of the pages a person may open. The company's income and expenses are for people who see all customers. */
  assertAllowed(principal: Principal, code: ReportCode) {
    if (!principal.permissions.has(REPORT_NEEDS[code]) || (code === 'financial_summary' && !principal.seesAll)) throw forbidden();
  }

  /** Totals always cover every row; `screen` keeps the first SCREEN_ROWS rows for the page. */
  async run(principal: Principal, code: string, f: Partial<ReportFilters>, o: { screen?: boolean } = {}): Promise<ReportResult> {
    if (!(code in REPORT_TITLES)) throw new AppError(404, 'unknown_report');
    const c = code as ReportCode;
    this.assertAllowed(principal, c);
    const range = rangeOf(f);
    const body = await this.build(principal, c, f, range);
    const reconciliation = RECONCILED_REPORTS.includes(c) ? await this.reconcile(principal, f, range) : null;
    return { code: c, title: REPORT_TITLES[c], as_of: new Date().toISOString(), range: { from: range.from, to: range.to }, filters: f, row_count: body.rows.length, reconciliation, ...body, rows: o.screen ? body.rows.slice(0, SCREEN_ROWS) : body.rows };
  }

  private build(principal: Principal, c: ReportCode, f: Partial<ReportFilters>, r: Range) {
    switch (c) {
      case 'daily_collection':
        return this.dailyCollection(principal, f, r);
      case 'active_loan':
        return this.activeLoan(principal, f, r);
      case 'disbursement':
        return this.disbursement(principal, f, r);
      case 'overdue':
        return this.overdue(principal, f, r);
      case 'sales':
        return this.sales(principal, f, r);
      case 'financial_summary':
        return this.financialSummary(principal, f, r);
      case 'expenses':
        return this.expenses(principal, f, r);
    }
  }

  // ---------- §22.3 reconciliation ----------

  async reconcile(principal: Principal, f: Partial<ReportFilters>, r: Range): Promise<Reconciliation> {
    const where = loanWhere(this.scope, principal, f);
    const ledgerAt = async (date: string) =>
      (await sql<{ v: string }>`SELECT coalesce(sum(g.debit - g.credit), 0)::text AS v FROM loan_ledger g JOIN loans l ON l.id = g.loan_id WHERE g.component = 'principal' AND g.value_date <= ${date} ${where}`.execute(this.db)).rows[0]!.v;
    const one = async (q: ReturnType<typeof sql<{ v: string }>>) => (await q.execute(this.db)).rows[0]!.v;
    const opening = await ledgerAt(dayBefore(r.from));
    const disbursed = await one(sql<{ v: string }>`
      SELECT coalesce(sum(d.approved_amount), 0)::text AS v FROM disbursements d JOIN loans l ON l.id = d.loan_id
       WHERE d.status IN ('successful','reversed') AND d.disbursed_on BETWEEN ${r.from} AND ${r.to} ${where}`);
    const reversedDisb = await one(sql<{ v: string }>`
      SELECT coalesce(sum(d.approved_amount), 0)::text AS v FROM disbursement_transactions t JOIN disbursements d ON d.id = t.disbursement_id JOIN loans l ON l.id = d.loan_id
       WHERE t.result = 'reversed' AND ${istDate(sql`t.occurred_at`)} BETWEEN ${r.from} AND ${r.to} ${where}`);
    const collected = await one(sql<{ v: string }>`
      SELECT coalesce(sum(a.amount), 0)::text AS v FROM payment_allocations a JOIN payments p ON p.id = a.payment_id JOIN loans l ON l.id = p.loan_id
       WHERE a.component = 'principal' AND a.amount > 0 AND p.status IN ('posted','reversed') AND ${istDate(sql`p.collected_at`)} BETWEEN ${r.from} AND ${r.to} ${where}`);
    const reversed = await one(sql<{ v: string }>`
      SELECT coalesce(-sum(a.amount), 0)::text AS v FROM payment_allocations a JOIN payments p ON p.id = a.payment_id JOIN loans l ON l.id = p.loan_id
        JOIN payment_reversals x ON x.payment_id = p.id AND x.status = 'approved'
       WHERE a.component = 'principal' AND a.amount < 0 AND ${istDate(sql`x.decided_at`)} BETWEEN ${r.from} AND ${r.to} ${where}`);
    // Principal waiver and write-off are not built yet (Q-47): none exist in the records, so any
    // such ledger entry shows up as a difference rather than being explained away.
    const waived = '0.00';
    const writtenOff = '0.00';
    const closing = D(opening).plus(disbursed).minus(reversedDisb).minus(collected).plus(reversed).minus(waived).minus(writtenOff);
    const ledgerClosing = D(await ledgerAt(r.to));
    const difference = closing.minus(ledgerClosing);
    return {
      opening_principal: m(opening),
      disbursed: m(disbursed),
      disbursement_reversals: m(reversedDisb),
      principal_collected: m(collected),
      principal_reversed: m(reversed),
      waived,
      written_off: writtenOff,
      closing_principal: closing.toFixed(2),
      ledger_closing_principal: ledgerClosing.toFixed(2),
      difference: difference.toFixed(2),
      matches: difference.isZero(),
    };
  }

  // ---------- 9 Daily Collection: one row per payment, and per reversal ----------

  private async dailyCollection(principal: Principal, f: Partial<ReportFilters>, r: Range) {
    // Money stays with the branch that collected it, also after the customer moves (C-07).
    const where = (at: ReturnType<typeof sql>) => loanWhere(this.scope, principal, f, { at });
    const payments = await sql<Row>`
      SELECT 'payment' AS kind, p.payment_no, rc.receipt_no, ${istDate(sql`p.collected_at`)}::text AS date, l.loan_no, c.customer_code, c.full_name AS borrower, g.name AS "group",
             coalesce((SELECT sum(a.amount) FROM payment_allocations a WHERE a.payment_id = p.id AND a.amount > 0 AND a.component = 'principal'), 0)::text AS principal,
             coalesce((SELECT sum(a.amount) FROM payment_allocations a WHERE a.payment_id = p.id AND a.amount > 0 AND a.component = 'interest'), 0)::text AS interest,
             p.amount::text AS amount, p.payment_mode AS mode, p.transaction_reference AS reference, u.full_name AS agent, p.status
        FROM payments p JOIN loans l ON l.id = p.loan_id JOIN customers c ON c.id = l.customer_id LEFT JOIN groups g ON g.id = l.group_id
        JOIN users u ON u.id = p.collected_by LEFT JOIN collection_receipts rc ON rc.payment_id = p.id
       WHERE p.status <> 'rejected' AND ${istDate(sql`p.collected_at`)} BETWEEN ${r.from} AND ${r.to}
         ${f.payment_mode ? sql`AND p.payment_mode = ${f.payment_mode}` : sql``}
         ${f.payment_status ? sql`AND p.status = ${f.payment_status}` : sql``}
         ${where(sql`p.collected_at`)}
       ORDER BY 4, p.payment_no`.execute(this.db);
    const reversals = await sql<Row>`
      SELECT 'reversal' AS kind, p.payment_no, rc.receipt_no, ${istDate(sql`x.decided_at`)}::text AS date, l.loan_no, c.customer_code, c.full_name AS borrower, g.name AS "group",
             coalesce((SELECT sum(a.amount) FROM payment_allocations a WHERE a.payment_id = p.id AND a.amount < 0 AND a.component = 'principal'), 0)::text AS principal,
             coalesce((SELECT sum(a.amount) FROM payment_allocations a WHERE a.payment_id = p.id AND a.amount < 0 AND a.component = 'interest'), 0)::text AS interest,
             (-p.amount)::text AS amount, p.payment_mode AS mode, p.transaction_reference AS reference, u.full_name AS agent, 'reversal' AS status
        FROM payment_reversals x JOIN payments p ON p.id = x.payment_id JOIN loans l ON l.id = p.loan_id JOIN customers c ON c.id = l.customer_id
        LEFT JOIN groups g ON g.id = l.group_id JOIN users u ON u.id = x.decided_by LEFT JOIN collection_receipts rc ON rc.payment_id = p.id
       WHERE x.status = 'approved' AND ${istDate(sql`x.decided_at`)} BETWEEN ${r.from} AND ${r.to}
         ${f.payment_mode ? sql`AND p.payment_mode = ${f.payment_mode}` : sql``}
         ${f.payment_status && f.payment_status !== 'reversed' ? sql`AND false` : sql``}
         ${where(sql`x.decided_at`)}
       ORDER BY 4, p.payment_no`.execute(this.db);
    const due = await sql<{ v: string }>`
      SELECT coalesce(sum(i.total_due), 0)::text AS v FROM repayment_instalments i JOIN repayment_schedules s ON s.id = i.schedule_id AND s.is_current
        JOIN loans l ON l.id = i.loan_id
       WHERE i.due_date = ${r.to} AND l.status IN ('active','closed') ${loanWhere(this.scope, principal, f, { status: false })}`.execute(this.db);
    const rows = [...payments.rows, ...reversals.rows].map((x): Row => ({ ...x, principal: m(x.principal), interest: m(x.interest), amount: m(x.amount) }));
    const counted = rows.filter((x) => x.kind === 'reversal' || x.status === 'posted' || x.status === 'reversed');
    const pending = rows.filter((x) => x.status === 'pending_confirmation');
    return {
      columns: [col('date', 'Date', 'date'), col('receipt_no', 'Receipt'), col('payment_no', 'Payment'), col('loan_no', 'Loan'), col('borrower', 'Borrower'), col('group', 'Group'), col('principal', 'Principal', 'money'), col('interest', 'Interest', 'money'), col('amount', 'Amount', 'money'), col('mode', 'Mode'), col('reference', 'Reference'), col('agent', 'Field Executive'), col('status', 'Status')],
      rows,
      totals: {
        gross_collected: sum(counted.filter((x) => x.kind === 'payment'), 'amount'),
        reversals: sum(counted.filter((x) => x.kind === 'reversal'), 'amount'),
        net_collected: sum(counted, 'amount'),
        principal: sum(counted, 'principal'),
        interest: sum(counted, 'interest'),
        pending_confirmation: sum(pending, 'amount'),
        due_on_date: m(due.rows[0]!.v),
      },
      total_labels: {
        gross_collected: 'Collected',
        reversals: 'Reversals',
        net_collected: 'Net collected',
        principal: 'Principal (net)',
        interest: 'Interest (net)',
        pending_confirmation: 'Waiting confirmation (not counted)',
        due_on_date: `Scheduled dues on ${dateWords(r.to)}`,
      },
      notes: ['Net collected counts posted payments on their business date and subtracts reversals on the date they were approved. Payments waiting confirmation are listed, not counted.'],
    };
  }

  // ---------- 7 Active Loan: one row per loan, balances as of the end date ----------

  private async activeLoan(principal: Principal, f: Partial<ReportFilters>, r: Range) {
    const status = f.loan_status ?? 'active';
    const rows = await sql<Row>`
      SELECT l.loan_no, c.customer_code, c.full_name AS borrower, g.name AS "group", l.loan_type, l.status,
             coalesce((SELECT sum(d.approved_amount) FROM disbursements d WHERE d.loan_id = l.id AND d.status = 'successful' AND d.disbursed_on <= ${r.to}), 0)::text AS disbursed,
             coalesce((SELECT sum(a.amount) FROM payment_allocations a JOIN payments p ON p.id = a.payment_id
                        LEFT JOIN payment_reversals x ON x.payment_id = p.id AND x.status = 'approved'
                       WHERE p.loan_id = l.id AND a.component = 'principal' AND p.status IN ('posted','reversed')
                         AND CASE WHEN a.amount > 0 THEN ${istDate(sql`p.collected_at`)} <= ${r.to} ELSE ${istDate(sql`x.decided_at`)} <= ${r.to} END), 0)::text AS principal_paid,
             coalesce((SELECT sum(i.interest_due) FROM repayment_instalments i JOIN repayment_schedules s ON s.id = i.schedule_id AND s.is_current WHERE i.loan_id = l.id), 0)::text AS interest_scheduled,
             coalesce((SELECT sum(i.interest_due) FROM repayment_instalments i JOIN repayment_schedules s ON s.id = i.schedule_id AND s.is_current WHERE i.loan_id = l.id AND i.due_date <= ${r.to}), 0)::text AS interest_due_to_date,
             coalesce((SELECT sum(a.amount) FROM payment_allocations a JOIN payments p ON p.id = a.payment_id
                        LEFT JOIN payment_reversals x ON x.payment_id = p.id AND x.status = 'approved'
                       WHERE p.loan_id = l.id AND a.component = 'interest' AND p.status IN ('posted','reversed')
                         AND CASE WHEN a.amount > 0 THEN ${istDate(sql`p.collected_at`)} <= ${r.to} ELSE ${istDate(sql`x.decided_at`)} <= ${r.to} END), 0)::text AS interest_paid,
             (SELECT count(*) FROM repayment_instalments i JOIN repayment_schedules s ON s.id = i.schedule_id AND s.is_current WHERE i.loan_id = l.id AND i.due_date <= ${r.to})::int AS payment_no,
             (SELECT count(*) FROM repayment_instalments i JOIN repayment_schedules s ON s.id = i.schedule_id AND s.is_current WHERE i.loan_id = l.id)::int AS payments,
             (SELECT min(i.due_date)::text FROM repayment_instalments i JOIN repayment_schedules s ON s.id = i.schedule_id AND s.is_current WHERE i.loan_id = l.id AND i.due_date > ${r.to}) AS next_due
        FROM loans l JOIN customers c ON c.id = l.customer_id LEFT JOIN groups g ON g.id = l.group_id
       WHERE l.status = ${status} ${loanWhere(this.scope, principal, f, { status: false })}
       ORDER BY l.loan_no`.execute(this.db);
    const out = rows.rows.map((x) => {
      const pOut = D(x.disbursed).minus(String(x.principal_paid));
      const iOut = D(x.interest_scheduled).minus(String(x.interest_paid));
      const iDue = Decimal.max(0, D(x.interest_due_to_date).minus(String(x.interest_paid)));
      return {
        loan_no: x.loan_no,
        customer_code: x.customer_code,
        borrower: x.borrower,
        group: x.group,
        loan_type: x.loan_type,
        disbursed: m(x.disbursed),
        principal_paid: m(x.principal_paid),
        principal_outstanding: pOut.toFixed(2),
        interest_paid: m(x.interest_paid),
        interest_outstanding: iOut.toFixed(2),
        interest_due_part: iDue.toFixed(2),
        payment: `${x.payment_no} of ${x.payments}`,
        next_due: x.next_due,
      } as Row;
    });
    return {
      columns: [col('loan_no', 'Loan'), col('borrower', 'Borrower'), col('group', 'Group'), col('loan_type', 'Type'), col('disbursed', 'Disbursed', 'money'), col('principal_paid', 'Principal paid', 'money'), col('principal_outstanding', 'Principal outstanding', 'money'), col('interest_paid', 'Interest paid', 'money'), col('interest_outstanding', 'Interest outstanding', 'money'), col('payment', 'Payment'), col('next_due', 'Next due', 'date')],
      rows: out,
      totals: { loans: out.length, disbursed: sum(out, 'disbursed'), principal_paid: sum(out, 'principal_paid'), principal_outstanding: sum(out, 'principal_outstanding'), interest_outstanding: sum(out, 'interest_outstanding'), interest_due_part: sum(out, 'interest_due_part') },
      total_labels: { loans: 'Loans', disbursed: 'Disbursed', principal_paid: 'Principal paid', principal_outstanding: 'Principal outstanding', interest_outstanding: 'Interest outstanding (scheduled, unpaid)', interest_due_part: 'of which already due' },
      notes: [`Loans with status ${status}; balances as of ${dateWords(r.to)}.`],
    };
  }

  // ---------- 8 Disbursement: one row per disbursement, and per reversal ----------

  private async disbursement(principal: Principal, f: Partial<ReportFilters>, r: Range) {
    const where = (at: ReturnType<typeof sql>) => loanWhere(this.scope, principal, f, { at });
    const rows = await sql<Row>`
      SELECT 'disbursement' AS kind, d.disbursed_on::text AS date, d.disbursement_no, l.loan_no, c.full_name AS borrower, d.approved_amount::text AS amount, d.net_amount::text AS net_amount,
             d.payment_method AS method, (SELECT t.transaction_reference FROM disbursement_transactions t WHERE t.disbursement_id = d.id AND t.result = 'successful' ORDER BY t.attempt_no DESC LIMIT 1) AS reference,
             d.status, pu.full_name AS prepared_by, au.full_name AS authorised_by
        FROM disbursements d JOIN loans l ON l.id = d.loan_id JOIN customers c ON c.id = l.customer_id
        JOIN users pu ON pu.id = d.prepared_by LEFT JOIN users au ON au.id = d.authorised_by
       WHERE d.status IN ('successful','reversed') AND d.disbursed_on BETWEEN ${r.from} AND ${r.to} ${where(sql`(SELECT min(g.posted_at) FROM loan_ledger g WHERE g.disbursement_id = d.id)`)}
      UNION ALL
      SELECT 'reversal', ${istDate(sql`t.occurred_at`)}::text, d.disbursement_no, l.loan_no, c.full_name, (-d.approved_amount)::text, (-d.net_amount)::text,
             d.payment_method, NULL, 'reversal', pu.full_name, ru.full_name
        FROM disbursement_transactions t JOIN disbursements d ON d.id = t.disbursement_id JOIN loans l ON l.id = d.loan_id JOIN customers c ON c.id = l.customer_id
        JOIN users pu ON pu.id = d.prepared_by JOIN users ru ON ru.id = t.recorded_by
       WHERE t.result = 'reversed' AND ${istDate(sql`t.occurred_at`)} BETWEEN ${r.from} AND ${r.to} ${where(sql`t.occurred_at`)}
      ORDER BY 2, 3`.execute(this.db);
    const out = rows.rows.map((x): Row => ({ ...x, amount: m(x.amount), net_amount: m(x.net_amount) }));
    return {
      columns: [col('date', 'Date', 'date'), col('disbursement_no', 'Disbursement'), col('loan_no', 'Loan'), col('borrower', 'Borrower'), col('amount', 'Sanctioned principal', 'money'), col('net_amount', 'Paid out', 'money'), col('method', 'Method'), col('reference', 'Reference'), col('status', 'Status'), col('prepared_by', 'Prepared by'), col('authorised_by', 'Authorised by')],
      rows: out,
      totals: { disbursed: sum(out.filter((x) => x.kind === 'disbursement'), 'amount'), reversed: sum(out.filter((x) => x.kind === 'reversal'), 'amount'), net_disbursed: sum(out, 'amount'), paid_out: sum(out, 'net_amount') },
      total_labels: { disbursed: 'Disbursed (principal)', reversed: 'Reversals', net_disbursed: 'Net disbursed', paid_out: 'Net paid out' },
      notes: ['Principal is the sanctioned amount; a deducted fee is the difference between principal and the amount paid out.'],
    };
  }

  // ---------- 12 Overdue: one row per loan, as of today ----------

  private async overdue(principal: Principal, f: Partial<ReportFilters>, r: Range) {
    const bands = await this.settings.get<[number, number | null][]>('overdue_ageing_bands');
    const rows = await sql<Row>`
      SELECT l.loan_no, c.full_name AS borrower, g.name AS "group",
             (SELECT u.full_name FROM users u WHERE u.id = ${ScopeService.agentOfLoan()}) AS agent,
             min(i.due_date)::text AS oldest_due, (${r.today}::date - min(i.due_date))::int AS days,
             sum(i.total_due - i.principal_paid - i.interest_paid)::text AS overdue_amount, count(*)::int AS unpaid_instalments,
             (SELECT f.outcome || ' ' || to_char(f.contacted_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') FROM followups f WHERE f.loan_id = l.id ORDER BY f.contacted_at DESC LIMIT 1) AS last_followup
        FROM repayment_instalments i JOIN repayment_schedules s ON s.id = i.schedule_id AND s.is_current
        JOIN loans l ON l.id = i.loan_id JOIN customers c ON c.id = l.customer_id LEFT JOIN groups g ON g.id = l.group_id
       WHERE l.status = 'active' AND i.due_date < ${r.today} AND i.principal_paid + i.interest_paid < i.total_due
         ${loanWhere(this.scope, principal, f, { status: false })}
       GROUP BY l.id, c.id, g.id
      HAVING NOT ${waitingCovers(sql`sum(i.total_due - i.principal_paid - i.interest_paid)`)}
       ORDER BY days DESC, l.loan_no`.execute(this.db);
    const band = (days: number) => {
      const b = bands.find(([lo, hi]) => days >= lo && (hi === null || days <= hi));
      return b ? (b[1] === null ? `${b[0]}+` : `${b[0]}-${b[1]}`) : 'unbanded';
    };
    const out = rows.rows.map((x) => ({ ...x, overdue_amount: m(x.overdue_amount), band: band(Number(x.days)) }));
    return {
      columns: [col('loan_no', 'Loan'), col('borrower', 'Borrower'), col('group', 'Group'), col('agent', 'Field Executive'), col('oldest_due', 'Oldest unpaid', 'date'), col('days', 'Days', 'int'), col('band', 'Band'), col('overdue_amount', 'Overdue', 'money'), col('unpaid_instalments', 'Instalments', 'int'), col('last_followup', 'Last follow-up')],
      rows: out,
      totals: { loans: out.length, overdue_amount: sum(out, 'overdue_amount') },
      total_labels: { loans: 'Loans overdue', overdue_amount: 'Overdue amount' },
      notes: [`As of ${dateWords(r.today)}: unpaid part of instalments due before today. Bands are for internal monitoring, not a regulatory classification.`],
    };
  }

  // ---------- 4 Sales: one row per application created in the range ----------

  private async sales(principal: Principal, f: Partial<ReportFilters>, r: Range) {
    const rows = await sql<Row>`
      SELECT a.application_no, ${istDate(sql`a.created_at`)}::text AS created, p.name AS product, a.loan_type, u.full_name AS agent, a.requested_total::text AS requested,
             coalesce((SELECT sum(l.sanctioned_amount) FROM loans l WHERE l.application_id = a.id), 0)::text AS sanctioned, a.status,
             ${istDate(sql`a.submitted_at`)}::text AS submitted, ${istDate(sql`a.decided_at`)}::text AS decided,
             CASE WHEN a.decided_at IS NOT NULL AND a.submitted_at IS NOT NULL THEN (${istDate(sql`a.decided_at`)} - ${istDate(sql`a.submitted_at`)})::int END AS days_to_decision
        FROM loan_applications a JOIN loan_products p ON p.id = a.product_id LEFT JOIN users u ON u.id = a.agent_id
       WHERE a.status <> 'draft' AND ${istDate(sql`a.created_at`)} BETWEEN ${r.from} AND ${r.to} ${applicationWhere(this.scope, principal, f)}
       ORDER BY a.application_no`.execute(this.db);
    const out = rows.rows.map((x) => ({ ...x, requested: m(x.requested), sanctioned: m(x.sanctioned) }));
    return {
      columns: [col('application_no', 'Application'), col('created', 'Created', 'date'), col('product', 'Product'), col('loan_type', 'Type'), col('agent', 'Field Executive'), col('requested', 'Requested', 'money'), col('sanctioned', 'Sanctioned', 'money'), col('status', 'Status'), col('days_to_decision', 'Days to decision', 'int')],
      rows: out,
      totals: { applications: out.length, requested: sum(out, 'requested'), sanctioned: sum(out, 'sanctioned') },
      total_labels: { applications: 'Applications', requested: 'Requested', sanctioned: 'Sanctioned' },
      notes: ['Applications created in the range; drafts are left out.'],
    };
  }

  // ---------- 15 Financial Summary: one row per component, from the ledger ----------

  private async financialSummary(principal: Principal, f: Partial<ReportFilters>, r: Range) {
    const where = loanWhere(this.scope, principal, f);
    const rows = await sql<Row>`
      SELECT k.component,
             coalesce(sum(g.debit - g.credit) FILTER (WHERE g.value_date < ${r.from}), 0)::text AS opening,
             coalesce(sum(g.debit) FILTER (WHERE g.value_date BETWEEN ${r.from} AND ${r.to}), 0)::text AS additions,
             coalesce(sum(g.credit) FILTER (WHERE g.value_date BETWEEN ${r.from} AND ${r.to}), 0)::text AS reductions,
             coalesce(sum(g.debit - g.credit) FILTER (WHERE g.value_date <= ${r.to}), 0)::text AS closing
        FROM (VALUES ('principal', 1), ('interest', 2), ('fee', 3), ('penalty', 4)) AS k(component, ord)
        LEFT JOIN (SELECT g.* FROM loan_ledger g JOIN loans l ON l.id = g.loan_id WHERE true ${where}) g ON g.component = k.component
       GROUP BY k.component, k.ord ORDER BY k.ord`.execute(this.db);
    const out = rows.rows.map((x) => ({ component: String(x.component), opening: m(x.opening), additions: m(x.additions), reductions: m(x.reductions), closing: m(x.closing) }));
    const p = out.find((x) => x.component === 'principal')!;
    return {
      columns: [col('component', 'Component'), col('opening', 'Opening', 'money'), col('additions', 'Additions', 'money'), col('reductions', 'Reductions', 'money'), col('closing', 'Closing', 'money')],
      rows: out,
      totals: { principal_closing: p.closing, opening: sum(out, 'opening'), closing: sum(out, 'closing') },
      total_labels: { principal_closing: 'Principal outstanding at the end date', opening: 'All components, opening', closing: 'All components, closing' },
      notes: ['Opening, additions, reductions and closing come from the ledger. The check below rebuilds principal from disbursements and payments.'],
    };
  }

  // ---------- C-29 Expenses: the entries of the page, with its filters ----------

  private async expenses(principal: Principal, f: Partial<ReportFilters>, r: Range) {
    const all = await expenseEntries(this.db, principal, { from: r.from, to: r.to, branch_id: f.branch_id, category_id: f.category_id, spent_by: f.spent_by, payment_mode: f.payment_mode, expense_status: f.expense_status });
    // Only counted rows, so the column adds up to the total. A chosen status shows its own rows.
    const shown = f.expense_status ? all : all.filter((x) => x.is_counted);
    const left = all.filter((x) => x.status === 'waiting');
    const name = async (table: 'branches' | 'expense_categories', id?: string) => (id ? (await this.db.selectFrom(table).select('name').where('id', '=', id).executeTakeFirst())?.name : undefined);
    const person = f.spent_by ? (await this.db.selectFrom('users').select('full_name').where('id', '=', f.spent_by).executeTakeFirst())?.full_name : undefined;
    const mode = (v: string | null | undefined) => (v ? (EXPENSE_MODE_NAMES as Record<string, string>)[v] ?? v : null);
    const words: [string, string | null | undefined][] = [
      ['Branch', (await name('branches', f.branch_id)) ?? 'All'], ['Category', (await name('expense_categories', f.category_id)) ?? 'All'], ['Who spent it', person ?? 'All'],
      ['Mode', mode(f.payment_mode) ?? 'All'], ['Status', f.expense_status ? EXPENSE_STATUS_NAMES[f.expense_status] : 'Counted'],
    ];
    return {
      columns: [
        col('date', 'Date', 'date'), col('category', 'Category'), col('paid_to', 'Paid to'), col('branch', 'Branch'), col('mode', 'Mode'), col('amount', 'Amount', 'money'), col('bill', 'Bill'), col('status', 'Status'),
        col('spent_by', 'Who spent it'), col('entered_by', 'Entered by'), col('note', 'Note'),
      ],
      rows: shown.map((x): Row => ({
        date: x.expense_date, category: x.category, paid_to: x.paid_to, branch: x.branch, mode: mode(x.payment_mode), amount: m(x.amount), bill: x.receipt_file_id ? 'Yes' : 'No', status: EXPENSE_STATUS_NAMES[x.status],
        spent_by: x.spent_by_name, entered_by: x.source ? 'By itself' : x.entered_by, note: x.note,
      })),
      totals: { counted: countedTotal(shown).toFixed(2), waiting: left.reduce((t, x) => t.plus(x.amount), new Decimal(0)).toFixed(2) },
      total_labels: { counted: 'Total expenses', waiting: 'Still waiting for OK, not in the total' },
      notes: ['An entry is counted only after the Admin says OK. A wrong entry and its correction are both shown and come to nothing.'],
      filter_words: words.map(([k, v]): [string, string] => [k, v ?? '']),
    };
  }
}
