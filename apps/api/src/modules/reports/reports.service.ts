import { Inject, Injectable } from '@nestjs/common';
import { dateWords, EXPENSE_MODE_NAMES, EXPENSE_STATUS_NAMES, RECONCILED_REPORTS, reportAllowed, REPORT_TITLES, REPORTS, reportWord, type Reconciliation, type ReportCode, type ReportFilterKey, type ReportFilters, type ReportResult, type ReportRow as Row } from '@newwin/contracts';
import Decimal from 'decimal.js';
import { sql } from 'kysely';
import type { Principal } from '../../common/access';
import { AppError, forbidden, invalid } from '../../common/errors';
import { FiguresService, waitingCovers } from '../collections/figures.service';
import { mobileFor } from '../../common/mobile';
import { ScopeService } from '../../common/scope.service';
import { DATABASE, type Database } from '../../db/database';
import { SettingsService } from '../settings/settings.service';
import { countedTotal, expenseEntries } from '../expenses/expenses.queries';
import { applicationWhere, dayBefore, istDate, loansOnce, loanWhere, rangeOf, type Range } from './filters';
import { MoreReportsService } from './more-reports.service';
import { add, barsBy, barsInTime, col, columnTotals, count, CUSTOMER, D, LOAN, m, money, sorted, sum, TYPE, type ReportBody } from './report-parts';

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
    private readonly figures: FiguresService,
    private readonly more: MoreReportsService,
  ) {}

  /** The reports of the pages a person may open. The company's income and expenses are for people who see all customers. */
  assertAllowed(principal: Principal, code: ReportCode) {
    if (!reportAllowed(code, { has: (p) => principal.permissions.has(p), seesAll: principal.seesAll })) throw forbidden();
  }

  /** The whole report. Every total covers every row. `page` sorts it and keeps one part of the rows for the screen. */
  async run(principal: Principal, code: string, f: Partial<ReportFilters>, page?: { sort?: string; dir: 'asc' | 'desc'; limit: number; offset: number }): Promise<ReportResult> {
    if (!Object.hasOwn(REPORT_TITLES, code)) throw new AppError(404, 'unknown_report');
    const c = code as ReportCode;
    this.assertAllowed(principal, c);
    const r = rangeOf(f);
    const body = await this.build(principal, c, f, r);
    const reconciliation = RECONCILED_REPORTS.includes(c) ? await this.reconcile(principal, f, r) : null;
    let rows = body.rows;
    if (page) {
      const by = page.sort ? body.columns.find((x) => x.key === page.sort) : undefined;
      if (page.sort && !by) throw invalid('sort', 'This report has no such column');
      rows = (by ? sorted(rows, by, page.dir) : rows).slice(page.offset, page.offset + page.limit);
    }
    const range = body.range ?? { from: r.from, to: r.to };
    const dates: [string, string] = REPORTS[c].period ? ['Dates', range.from === range.to ? dateWords(range.from) : `${dateWords(range.from)} to ${dateWords(range.to)}`] : ['As of', dateWords(r.today)];
    return {
      code: c, title: REPORT_TITLES[c], as_of: new Date().toISOString(), range, filters: f, totals: {}, total_labels: {}, chart: null, reconciliation, ...body,
      rows, row_count: body.rows.length, column_totals: columnTotals(body.columns, body.rows), filter_words: [dates, ...(body.filter_words ?? (await this.filterWords(principal, c, f)))],
    };
  }

  /** The filters in words. A record outside the person's customers is not named. */
  private async filterWords(p: Principal, c: ReportCode, f: Partial<ReportFilters>): Promise<[string, string][]> {
    const name = async (table: 'branches' | 'centers' | 'groups' | 'users', id: string, seen: boolean) =>
      (seen && (await sql<{ v: string }>`SELECT ${sql.ref(table === 'users' ? 'full_name' : 'name')} AS v FROM ${sql.table(table)} WHERE id = ${id}`.execute(this.db)).rows[0]?.v) || 'Not found';
    const words: Record<ReportFilterKey, [string, (id: string) => Promise<string> | string]> = {
      branch_id: ['Branch', (id) => name('branches', id, true)],
      center_id: ['Center', async (id) => { const mine = await this.scope.centerIds(p); return name('centers', id, mine === 'all' || mine.includes(id)); }],
      group_id: ['Group', async (id) => name('groups', id, await this.scope.groupVisible(p, id))],
      agent_id: ['Field Executive', (id) => name('users', id, p.seesAll || id === p.userId)],
      loan_type: ['Loan type', reportWord],
      payment_mode: ['Paid by', reportWord],
    };
    const out: [string, string][] = [];
    for (const k of REPORTS[c].filters) out.push([words[k][0], f[k] ? await words[k][1](f[k]) : 'All']);
    // Filters that only a link sets.
    if (f.loan_status) out.push(['Loan status', reportWord(f.loan_status)]);
    if (f.payment_status) out.push(['Payment status', reportWord(f.payment_status)]);
    if (f.pin_code) out.push(['PIN code', f.pin_code]);
    if (!p.seesAll) out.push(['Customers', `Only those of ${p.fullName}`]);
    return out;
  }

  private build(principal: Principal, c: ReportCode, f: Partial<ReportFilters>, r: Range): Promise<ReportBody> {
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
      default:
        return this.more.builders[c]!(principal, f, r);
    }
  }

  // ---------- §22.3 reconciliation ----------

  async reconcile(principal: Principal, f: Partial<ReportFilters>, r: Range): Promise<Reconciliation> {
    const where = loanWhere(this.scope, principal, f, { once: true });
    const ledgerAt = (date: string) => sql`SELECT coalesce(sum(g.debit - g.credit), 0)::text FROM loan_ledger g JOIN loans l ON l.id = g.loan_id WHERE g.component = 'principal' AND g.value_date <= ${date} ${where}`;
    // One question, so that a payment saved meanwhile is in all of its parts or in none.
    const { opening, disbursed, reversed_disbursed: reversedDisb, collected, reversed, ledger_closing } = (await sql<Record<'opening' | 'disbursed' | 'reversed_disbursed' | 'collected' | 'reversed' | 'ledger_closing', string>>`
      WITH ${loansOnce(this.scope, principal)} here AS (SELECT 1)
      SELECT (${ledgerAt(dayBefore(r.from))}) AS opening, (${ledgerAt(r.to)}) AS ledger_closing,
      (SELECT coalesce(sum(d.approved_amount), 0)::text FROM disbursements d JOIN loans l ON l.id = d.loan_id
       WHERE d.status IN ('successful','reversed') AND d.disbursed_on BETWEEN ${r.from} AND ${r.to} ${where}) AS disbursed,
      (SELECT coalesce(sum(d.approved_amount), 0)::text FROM disbursement_transactions t JOIN disbursements d ON d.id = t.disbursement_id JOIN loans l ON l.id = d.loan_id
       WHERE t.result = 'reversed' AND ${istDate(sql`t.occurred_at`)} BETWEEN ${r.from} AND ${r.to} ${where}) AS reversed_disbursed,
      (SELECT coalesce(sum(a.amount), 0)::text FROM payment_allocations a JOIN payments p ON p.id = a.payment_id JOIN loans l ON l.id = p.loan_id
       WHERE a.component = 'principal' AND a.amount > 0 AND p.status IN ('posted','reversed') AND ${istDate(sql`p.collected_at`)} BETWEEN ${r.from} AND ${r.to} ${where}) AS collected,
      (SELECT coalesce(-sum(a.amount), 0)::text FROM payment_allocations a JOIN payments p ON p.id = a.payment_id JOIN loans l ON l.id = p.loan_id
        JOIN payment_reversals x ON x.payment_id = p.id AND x.status = 'approved'
       WHERE a.component = 'principal' AND a.amount < 0 AND ${istDate(sql`x.decided_at`)} BETWEEN ${r.from} AND ${r.to} ${where}) AS reversed`.execute(this.db)).rows[0]!;
    // Principal waiver and write-off are not built yet (Q-47): none exist in the records, so any
    // such ledger entry shows up as a difference rather than being explained away.
    const waived = '0.00';
    const writtenOff = '0.00';
    const closing = D(opening).plus(disbursed).minus(reversedDisb).minus(collected).plus(reversed).minus(waived).minus(writtenOff);
    const ledgerClosing = D(ledger_closing);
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

  private async dailyCollection(principal: Principal, f: Partial<ReportFilters>, r: Range): Promise<ReportBody> {
    // Money stays with the branch that collected it, also after the customer moves (C-07): the branch at the time the ledger took it in.
    const where = (type: 'payment' | 'payment_reversal', saved: 'collected' | 'collected_reversal', otherwise: ReturnType<typeof sql>) =>
      loanWhere(this.scope, principal, f, { at: sql`coalesce((SELECT min(e.posted_at) FROM loan_ledger e WHERE e.payment_id = p.id AND e.entry_type = ${type}), (SELECT min(e.posted_at) FROM savings_ledger e WHERE e.payment_id = p.id AND e.entry_type = ${saved}), ${otherwise})` });
    const parts = (sign: ReturnType<typeof sql>) => sql`LATERAL (SELECT coalesce(sum(a.amount), 0) AS loan, coalesce(sum(a.amount) FILTER (WHERE a.component = 'principal'), 0) AS principal, coalesce(sum(a.amount) FILTER (WHERE a.component = 'interest'), 0) AS interest FROM payment_allocations a WHERE a.payment_id = p.id AND a.amount ${sign} 0) s`;
    const who = sql`l.id AS loan_id, l.customer_id, l.group_id, l.loan_no, c.customer_code, c.full_name AS borrower, g.name AS "group"`;
    const mode = f.payment_mode ? sql`AND p.payment_mode = ${f.payment_mode}` : sql``;
    const payments = await sql<Row>`
      SELECT 'payment' AS kind, p.payment_no, rc.receipt_no, ${istDate(sql`p.collected_at`)}::text AS date, ${who}, s.principal::text AS principal, s.interest::text AS interest, s.loan::text AS loan_part,
             p.amount::text AS amount, p.payment_mode AS mode, p.transaction_reference AS reference, u.full_name AS agent, p.status
        FROM payments p JOIN loans l ON l.id = p.loan_id JOIN customers c ON c.id = l.customer_id LEFT JOIN groups g ON g.id = l.group_id
        JOIN users u ON u.id = p.collected_by LEFT JOIN collection_receipts rc ON rc.payment_id = p.id CROSS JOIN ${parts(sql`>`)}
       WHERE p.status <> 'rejected' AND ${istDate(sql`p.collected_at`)} BETWEEN ${r.from} AND ${r.to} ${mode}
         ${f.payment_status ? sql`AND p.status = ${f.payment_status}` : sql``}
         ${where('payment', 'collected', sql`p.collected_at`)}
       ORDER BY 4, p.payment_no`.execute(this.db);
    const reversals = await sql<Row>`
      SELECT 'reversal' AS kind, p.payment_no, rc.receipt_no, ${istDate(sql`x.decided_at`)}::text AS date, ${who}, s.principal::text AS principal, s.interest::text AS interest, s.loan::text AS loan_part,
             (-p.amount)::text AS amount, p.payment_mode AS mode, p.transaction_reference AS reference, u.full_name AS agent, 'reversal' AS status
        FROM payment_reversals x JOIN payments p ON p.id = x.payment_id JOIN loans l ON l.id = p.loan_id JOIN customers c ON c.id = l.customer_id
        LEFT JOIN groups g ON g.id = l.group_id JOIN users u ON u.id = x.decided_by LEFT JOIN collection_receipts rc ON rc.payment_id = p.id CROSS JOIN ${parts(sql`<`)}
       WHERE x.status = 'approved' AND ${istDate(sql`x.decided_at`)} BETWEEN ${r.from} AND ${r.to} ${mode}
         ${f.payment_status && f.payment_status !== 'reversed' ? sql`AND false` : sql``}
         ${where('payment_reversal', 'collected_reversal', sql`x.decided_at`)}
       ORDER BY 4, p.payment_no`.execute(this.db);
    // What waits to be checked has its own column, so that every column adds up to what counts.
    const rows = [...payments.rows, ...reversals.rows].map((x): Row => (x.status === 'pending_confirmation'
      ? { ...x, principal: null, interest: null, loan_part: null, savings: null, amount: null, to_check: m(x.amount) }
      : { ...x, principal: m(x.principal), interest: m(x.interest), loan_part: m(x.loan_part), savings: D(x.amount).minus(String(x.loan_part)).toFixed(2), amount: m(x.amount), to_check: null }));
    const days = await this.figures.days(principal, f, r.from, r.to);
    const all = (k: 'collection' | 'savings_collection') => days.reduce((t, d) => t.plus(d[k]), new Decimal(0)).toFixed(2);
    const totals = {
      due_on_date: all('collection'),
      net_collected: sum(rows, 'loan_part'),
      savings_due: all('savings_collection'),
      savings_collected: sum(rows, 'savings'),
      overall_collected: sum(rows, 'amount'),
      gross_collected: sum(rows.filter((x) => x.kind === 'payment'), 'loan_part'),
      reversals: sum(rows.filter((x) => x.kind === 'reversal'), 'loan_part'),
      principal: sum(rows, 'principal'),
      interest: sum(rows, 'interest'),
      pending_confirmation: sum(rows, 'to_check'),
    };
    const on = r.from === r.to ? `on ${dateWords(r.to)}` : 'in these dates';
    return {
      columns: [col('date', 'Date', 'date'), col('receipt_no', 'Receipt'), CUSTOMER, LOAN, col('group', 'Group', 'text', { link: 'group' }), add('principal', 'Principal'), add('interest', 'Interest'), add('loan_part', 'To the loan'), add('savings', 'Savings'), add('amount', 'Amount'), add('to_check', 'To be checked'), col('mode', 'Paid by', 'text', { code: true }), col('reference', 'Reference'), col('agent', 'Taken by'), col('status', 'Status', 'text', { code: true })],
      rows,
      figures: [money('Collection', totals.due_on_date), money('Collected', totals.net_collected), money('Savings collection', totals.savings_due), money('Savings collected', totals.savings_collected), money('Overall collected', totals.overall_collected)],
      chart: barsInTime('Each day', ['To collect', 'Collected'], days.map((d) => ({ date: d.date, values: [d.collection, sum(rows.filter((x) => x.date === d.date), 'loan_part')] }))) ?? barsBy('How it was paid', rows, 'mode', 'amount'),
      totals,
      total_labels: {
        due_on_date: `To be collected ${on}`,
        net_collected: 'Collected for loans',
        savings_due: `Savings to be collected ${on}`,
        savings_collected: 'Savings collected',
        overall_collected: 'Overall collected',
        gross_collected: 'Collected for loans, before wrong entries',
        reversals: 'Wrong entries taken back',
        principal: 'Principal',
        interest: 'Interest',
        pending_confirmation: 'Still to be checked, not counted',
      },
      notes: ['UPI and bank money is counted after it is checked. A wrong entry is taken off on the day it was cancelled.', ...(f.payment_mode || f.payment_status ? ['What was to be collected is for all payments: nobody knows before how a person will pay.'] : [])],
    };
  }

  // ---------- 7 Active Loan: one row per loan, balances as of the end date ----------

  private async activeLoan(principal: Principal, f: Partial<ReportFilters>, r: Range): Promise<ReportBody> {
    const status = f.loan_status ?? 'active';
    const rows = await sql<Row>`
      SELECT l.id AS loan_id, l.customer_id, l.group_id, l.loan_no, c.customer_code, c.full_name AS borrower, g.name AS "group", l.loan_type, l.status,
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
        loan_id: x.loan_id,
        customer_id: x.customer_id,
        group_id: x.group_id,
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
      columns: [LOAN, CUSTOMER, col('group', 'Group', 'text', { link: 'group' }), TYPE, add('disbursed', 'Loan amount'), add('principal_paid', 'Principal paid'), add('principal_outstanding', 'Principal left'), add('interest_paid', 'Interest paid'), add('interest_outstanding', 'Interest left'), col('payment', 'Payment'), col('next_due', 'Next due', 'date')],
      rows: out,
      figures: [count('Loans', out.length), money('Loan amount', sum(out, 'disbursed')), money('Principal left', sum(out, 'principal_outstanding')), money('Interest left', sum(out, 'interest_outstanding'))],
      totals: { loans: out.length, disbursed: sum(out, 'disbursed'), principal_paid: sum(out, 'principal_paid'), principal_outstanding: sum(out, 'principal_outstanding'), interest_outstanding: sum(out, 'interest_outstanding'), interest_due_part: sum(out, 'interest_due_part') },
      total_labels: { loans: 'Loans', disbursed: 'Loan amount', principal_paid: 'Principal paid', principal_outstanding: 'Principal left', interest_outstanding: 'Interest left', interest_due_part: 'Interest that is already due' },
      notes: [`${reportWord(status)} loans, with what is left on ${dateWords(r.to)}.`],
    };
  }

  // ---------- 8 Disbursement: one row per disbursement, and per reversal ----------

  private async disbursement(principal: Principal, f: Partial<ReportFilters>, r: Range): Promise<ReportBody> {
    const where = (at: ReturnType<typeof sql>) => loanWhere(this.scope, principal, f, { at });
    const rows = await sql<Row>`
      SELECT 'disbursement' AS kind, d.disbursed_on::text AS date, l.id AS loan_id, l.customer_id, d.disbursement_no, l.loan_no, c.full_name AS borrower, d.approved_amount::text AS amount, d.net_amount::text AS net_amount,
             d.payment_method AS method, (SELECT t.transaction_reference FROM disbursement_transactions t WHERE t.disbursement_id = d.id AND t.result = 'successful' ORDER BY t.attempt_no DESC LIMIT 1) AS reference,
             d.status, pu.full_name AS prepared_by, au.full_name AS authorised_by
        FROM disbursements d JOIN loans l ON l.id = d.loan_id JOIN customers c ON c.id = l.customer_id
        JOIN users pu ON pu.id = d.prepared_by LEFT JOIN users au ON au.id = d.authorised_by
       WHERE d.status IN ('successful','reversed') AND d.disbursed_on BETWEEN ${r.from} AND ${r.to} ${where(sql`(SELECT min(g.posted_at) FROM loan_ledger g WHERE g.disbursement_id = d.id)`)}
      UNION ALL
      SELECT 'reversal', ${istDate(sql`t.occurred_at`)}::text, l.id, l.customer_id, d.disbursement_no, l.loan_no, c.full_name, (-d.approved_amount)::text, (-d.net_amount)::text,
             d.payment_method, NULL, 'reversal', pu.full_name, ru.full_name
        FROM disbursement_transactions t JOIN disbursements d ON d.id = t.disbursement_id JOIN loans l ON l.id = d.loan_id JOIN customers c ON c.id = l.customer_id
        JOIN users pu ON pu.id = d.prepared_by JOIN users ru ON ru.id = t.recorded_by
       WHERE t.result = 'reversed' AND ${istDate(sql`t.occurred_at`)} BETWEEN ${r.from} AND ${r.to} ${where(sql`t.occurred_at`)}
      ORDER BY 2, 5`.execute(this.db);
    const out = rows.rows.map((x): Row => ({ ...x, amount: m(x.amount), net_amount: m(x.net_amount) }));
    return {
      columns: [col('date', 'Date', 'date'), col('disbursement_no', 'Payout'), LOAN, CUSTOMER, add('amount', 'Loan amount'), add('net_amount', 'Given to customer'), col('method', 'Given by', 'text', { code: true }), col('reference', 'Reference'), col('status', 'Status', 'text', { code: true }), col('prepared_by', 'Prepared by'), col('authorised_by', 'Approved by')],
      rows: out,
      figures: [count('Loans given', out.filter((x) => x.kind === 'disbursement').length), money('Loan amount', sum(out, 'amount')), money('Given to customers', sum(out, 'net_amount'))],
      chart: barsInTime('Loan amount', ['Loan amount'], out.map((x) => ({ date: String(x.date), values: [String(x.amount)] }))),
      totals: { disbursed: sum(out.filter((x) => x.kind === 'disbursement'), 'amount'), reversed: sum(out.filter((x) => x.kind === 'reversal'), 'amount'), net_disbursed: sum(out, 'amount'), paid_out: sum(out, 'net_amount') },
      total_labels: { disbursed: 'Loans given', reversed: 'Loans taken back', net_disbursed: 'Loans given, less taken back', paid_out: 'Given to customers' },
      notes: ['The difference between the loan amount and what was given to the customer is a charge cut from the loan.'],
    };
  }

  // ---------- 12 Overdue: one row per loan, as of today ----------

  private async overdue(principal: Principal, f: Partial<ReportFilters>, r: Range): Promise<ReportBody> {
    const bands = await this.settings.get<[number, number | null][]>('overdue_ageing_bands');
    const rows = await sql<Row>`
      SELECT l.id AS loan_id, l.customer_id, l.group_id, l.loan_no, c.full_name AS borrower, c.primary_mobile, g.name AS "group",
             (SELECT u.full_name FROM users u WHERE u.id = ${ScopeService.agentOfLoan()}) AS agent,
             min(i.due_date)::text AS oldest_due, (${r.today}::date - min(i.due_date))::int AS days,
             sum(i.total_due - i.principal_paid - i.interest_paid)::text AS overdue_amount, count(*)::int AS unpaid_instalments,
             (SELECT f.outcome FROM followups f WHERE f.loan_id = l.id ORDER BY f.contacted_at DESC LIMIT 1) AS last_followup,
             (SELECT max(${istDate(sql`f.contacted_at`)})::text FROM followups f WHERE f.loan_id = l.id) AS last_followup_on
        FROM repayment_instalments i JOIN repayment_schedules s ON s.id = i.schedule_id AND s.is_current
        JOIN loans l ON l.id = i.loan_id JOIN customers c ON c.id = l.customer_id LEFT JOIN groups g ON g.id = l.group_id
       WHERE l.status = 'active' AND i.due_date < ${r.today} AND i.principal_paid + i.interest_paid < i.total_due
         ${loanWhere(this.scope, principal, f, { status: false })}
       GROUP BY l.id, c.id, g.id
      HAVING NOT ${waitingCovers(sql`sum(i.total_due - i.principal_paid - i.interest_paid)`)}
       ORDER BY days DESC, l.loan_no`.execute(this.db);
    const band = (days: number) => {
      const b = bands.find(([lo, hi]) => days >= lo && (hi === null || days <= hi));
      return b ? (b[1] === null ? `${b[0]}+` : `${b[0]}-${b[1]}`) : 'Other';
    };
    const out = rows.rows.map((x): Row => ({ ...x, primary_mobile: mobileFor(principal, String(x.primary_mobile)), overdue_amount: m(x.overdue_amount), band: band(Number(x.days)) }));
    const late = bands.map(([lo]) => band(lo));
    const inBand = (b: string) => sum(out.filter((x) => x.band === b), 'overdue_amount');
    return {
      columns: [LOAN, CUSTOMER, col('primary_mobile', 'Mobile'), col('group', 'Group', 'text', { link: 'group' }), col('agent', 'Field Executive'), col('oldest_due', 'Unpaid since', 'date'), col('days', 'Delay days', 'int'), col('band', 'Late group'), add('overdue_amount', 'Overdue'), add('unpaid_instalments', 'Payments missed', 'int'), col('last_followup', 'Last follow-up', 'text', { code: true }), col('last_followup_on', 'Followed up on', 'date')],
      rows: out,
      figures: [count('Loans overdue', out.length), money('Overdue', sum(out, 'overdue_amount')), count('Longest delay, days', Math.max(0, ...out.map((x) => Number(x.days))))],
      chart: out.length ? { title: 'Overdue by days late', type: 'money', series: ['Overdue'], points: late.map((b) => ({ label: `${b} days`, values: [inBand(b)] })) } : null,
      totals: { loans: out.length, overdue_amount: sum(out, 'overdue_amount') },
      total_labels: { loans: 'Loans overdue', overdue_amount: 'Overdue amount' },
      notes: ['Payments that were due before today and are not paid in full. The late groups are for our own work only.'],
    };
  }

  // ---------- 4 Sales: one row per application created in the range ----------

  private async sales(principal: Principal, f: Partial<ReportFilters>, r: Range): Promise<ReportBody> {
    const rows = await sql<Row>`
      SELECT a.id AS application_id, a.application_no, ${istDate(sql`a.created_at`)}::text AS created, p.name AS product, a.loan_type, u.full_name AS agent, a.requested_total::text AS requested,
             coalesce((SELECT sum(l.sanctioned_amount) FROM loans l WHERE l.application_id = a.id), 0)::text AS sanctioned, a.status,
             ${istDate(sql`a.submitted_at`)}::text AS submitted, ${istDate(sql`a.decided_at`)}::text AS decided,
             CASE WHEN a.decided_at IS NOT NULL AND a.submitted_at IS NOT NULL THEN (${istDate(sql`a.decided_at`)} - ${istDate(sql`a.submitted_at`)})::int END AS days_to_decision
        FROM loan_applications a JOIN loan_products p ON p.id = a.product_id LEFT JOIN users u ON u.id = a.agent_id
       WHERE a.status <> 'draft' AND ${istDate(sql`a.created_at`)} BETWEEN ${r.from} AND ${r.to} ${applicationWhere(this.scope, principal, f)}
       ORDER BY a.application_no`.execute(this.db);
    const out = rows.rows.map((x) => ({ ...x, requested: m(x.requested), sanctioned: m(x.sanctioned) }));
    return {
      columns: [col('application_no', 'Application', 'text', { link: 'application' }), col('created', 'Date', 'date'), col('product', 'Product'), TYPE, col('agent', 'Field Executive'), add('requested', 'Asked for'), add('sanctioned', 'Approved'), col('status', 'Status', 'text', { code: true }), col('days_to_decision', 'Days to decide', 'int')],
      rows: out,
      figures: [count('Applications', out.length), money('Asked for', sum(out, 'requested')), money('Approved', sum(out, 'sanctioned'))],
      chart: barsBy('What became of them', out, 'status'),
      totals: { applications: out.length, requested: sum(out, 'requested'), sanctioned: sum(out, 'sanctioned') },
      total_labels: { applications: 'Applications', requested: 'Asked for', sanctioned: 'Approved' },
      notes: ['Applications started in these dates. One that is not finished yet is left out.'],
    };
  }

  // ---------- 15 Financial Summary: one row per component, from the ledger ----------

  private async financialSummary(principal: Principal, f: Partial<ReportFilters>, r: Range): Promise<ReportBody> {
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
      columns: [col('component', 'What', 'text', { code: true }), add('opening', 'At the start'), add('additions', 'Added'), add('reductions', 'Came back'), add('closing', 'At the end')],
      rows: out,
      figures: [money('Principal at the start', p.opening), money('Principal added', p.additions), money('Principal came back', p.reductions), money('Principal at the end', p.closing)],
      totals: { principal_closing: p.closing, opening: sum(out, 'opening'), closing: sum(out, 'closing') },
      total_labels: { principal_closing: 'Principal at the end', opening: 'All together at the start', closing: 'All together at the end' },
      notes: ['Money the customers owe, from the loan accounts. Savings are not in it. The principal check works out the principal a second time, from payouts and payments.'],
    };
  }

  // ---------- C-29 Expenses: the entries of the page, with its filters ----------

  private async expenses(principal: Principal, f: Partial<ReportFilters>, r: Range): Promise<ReportBody> {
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
        col('date', 'Date', 'date'), col('category', 'Category'), col('paid_to', 'Paid to'), col('branch', 'Branch'), col('mode', 'Mode'), add('amount', 'Amount'), col('bill', 'Bill'), col('status', 'Status'),
        col('spent_by', 'Who spent it'), col('entered_by', 'Entered by'), col('note', 'Note'),
      ],
      rows: shown.map((x): Row => ({
        date: x.expense_date, category: x.category, paid_to: x.paid_to, branch: x.branch, mode: mode(x.payment_mode), amount: m(x.amount), bill: x.receipt_file_id ? 'Yes' : 'No', status: EXPENSE_STATUS_NAMES[x.status],
        spent_by: x.spent_by_name, entered_by: x.source ? 'By itself' : x.entered_by, note: x.note,
      })),
      figures: [money('Total expenses', countedTotal(shown).toFixed(2)), money('Waiting for OK', sum(left as unknown as Row[], 'amount')), count('Entries', shown.length)],
      totals: { counted: countedTotal(shown).toFixed(2), waiting: left.reduce((t, x) => t.plus(x.amount), new Decimal(0)).toFixed(2) },
      total_labels: { counted: 'Total expenses', waiting: 'Still waiting for OK, not in the total' },
      notes: ['An entry is counted only after the Admin says OK. A wrong entry and its correction are both shown and come to nothing.'],
      filter_words: words.map(([k, v]): [string, string] => [k, v ?? '']),
    };
  }
}
