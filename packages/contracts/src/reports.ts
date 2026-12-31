import type { PermissionCode } from './permissions.js';
import { z } from 'zod';
import { isoDate } from './customers.js';
import { EXPENSE_STATUSES } from './expenses.js';
import { STAGES } from './sales.js';

/**
 * Slice 8 request schemas: dashboards (§6, §27.25) and reports (§22, §27.25). Every object is
 * strict (§29.2 "Input"). Filters that do not apply to a report are ignored (§22.2: "hidden").
 */

const uuid = z.uuid({ message: 'Enter a valid ID' });

/** C-30: every report. The codes are kept in links and in report_exports. */
export const REPORT_CODES = [
  'daily_collection', 'weekly_collection', 'collection_by_agent', 'collection_by_center', 'part_paid', 'promise_to_pay', 'advance',
  'sales', 'disbursement', 'active_loan', 'closed_loan', 'loans_by_product', 'group_report',
  'overdue', 'followup',
  'savings',
  'financial_summary', 'income_expenses', 'expenses_by_category', 'charges', 'expenses',
  'customers', 'enrolment', 'attendance', 'salary',
] as const;
export type ReportCode = (typeof REPORT_CODES)[number];

export const REPORT_GROUPS = ['Collection', 'Loans', 'Late', 'Savings', 'Money', 'People'] as const;
export const REPORT_PERIODS = ['today', 'week', 'month', 'last_month'] as const;
export type ReportPeriod = (typeof REPORT_PERIODS)[number];
export type ReportFilterKey = 'branch_id' | 'center_id' | 'group_id' | 'agent_id' | 'loan_type' | 'payment_mode';

export interface ReportInfo {
  title: string;
  group: (typeof REPORT_GROUPS)[number];
  /** What the report answers, in one line. */
  about: string;
  /** The page a person must be able to open to see the report. */
  needs: PermissionCode;
  /** Money of the whole company: only for people who see all customers. */
  company?: true;
  /** The dates the page starts with. Without it the report is always as of today. */
  period?: ReportPeriod;
  filters: readonly ReportFilterKey[];
}
const LOAN_FILTERS = ['branch_id', 'center_id', 'group_id', 'agent_id', 'loan_type'] as const;
export const REPORTS: Readonly<Record<ReportCode, ReportInfo>> = {
  daily_collection: { title: 'Daily Collection', group: 'Collection', needs: 'collection.read', period: 'today', filters: [...LOAN_FILTERS, 'payment_mode'], about: 'Who paid, how much and how, and what was to be collected.' },
  weekly_collection: { title: 'Weekly Collection', group: 'Collection', needs: 'collection.read', period: 'month', filters: LOAN_FILTERS, about: 'What each week had to bring and what it brought, Sunday to Saturday.' },
  collection_by_agent: { title: 'Collection by Field Executive', group: 'Collection', needs: 'collection.read', period: 'today', filters: LOAN_FILTERS, about: 'What each Field Executive had to collect and what came in.' },
  collection_by_center: { title: 'Collection by Center', group: 'Collection', needs: 'collection.read', period: 'today', filters: LOAN_FILTERS, about: 'What each center had to pay and what came in.' },
  part_paid: { title: 'Part Paid', group: 'Collection', needs: 'collection.read', filters: LOAN_FILTERS, about: 'Who paid only a part, and what is still to pay.' },
  promise_to_pay: { title: 'Promise to Pay', group: 'Collection', needs: 'collection.read', filters: LOAN_FILTERS, about: 'Who promised to pay, how much and on which day.' },
  advance: { title: 'Advance', group: 'Collection', needs: 'collection.read', filters: LOAN_FILTERS, about: 'Who has paid before the day it was due.' },
  sales: { title: 'Sales', group: 'Loans', needs: 'application.read', period: 'month', filters: LOAN_FILTERS, about: 'Applications made, and what became of them.' },
  disbursement: { title: 'Disbursement', group: 'Loans', needs: 'disbursement.read', period: 'month', filters: LOAN_FILTERS, about: 'Loan money given to customers, and by whom.' },
  active_loan: { title: 'Active Loan', group: 'Loans', needs: 'loan.read', period: 'today', filters: LOAN_FILTERS, about: 'Every running loan: what is paid and what is left.' },
  closed_loan: { title: 'Closed Loans', group: 'Loans', needs: 'loan.read', period: 'month', filters: LOAN_FILTERS, about: 'Loans that are fully paid, and when they closed.' },
  loans_by_product: { title: 'Loans by Type and Product', group: 'Loans', needs: 'loan.read', period: 'month', filters: LOAN_FILTERS, about: 'Which kinds of loan we give, and how much is still out.' },
  group_report: { title: 'Group Report', group: 'Loans', needs: 'group.read', filters: ['branch_id', 'center_id', 'group_id', 'agent_id'], about: 'Every group: its leader, members, loans and late money.' },
  overdue: { title: 'Overdue', group: 'Late', needs: 'overdue.read', filters: LOAN_FILTERS, about: 'Who is late, by how many days and how much.' },
  followup: { title: 'Follow-up', group: 'Late', needs: 'overdue.read', period: 'week', filters: LOAN_FILTERS, about: 'Calls and visits made to people who are late, and what they said.' },
  savings: { title: 'Savings', group: 'Savings', needs: 'collection.read', period: 'month', filters: LOAN_FILTERS, about: 'Savings of each loan: at the start, collected, returned and now.' },
  financial_summary: { title: 'Financial Summary', group: 'Money', needs: 'expense.read', company: true, period: 'month', filters: LOAN_FILTERS, about: 'Loan money at the start, what was added, what came back and what is left.' },
  income_expenses: { title: 'Income and Expenses', group: 'Money', needs: 'expense.read', company: true, period: 'month', filters: ['branch_id'], about: 'What the company earned and spent, and the profit or loss.' },
  expenses_by_category: { title: 'Expenses by Category', group: 'Money', needs: 'expense.read', company: true, period: 'month', filters: ['branch_id'], about: 'What the money was spent on.' },
  charges: { title: 'Charges Received', group: 'Money', needs: 'expense.read', company: true, period: 'month', filters: ['branch_id'], about: 'Processing fees, document charges and other charges received.' },
  expenses: { title: 'Expenses', group: 'Money', needs: 'expense.read', period: 'month', filters: ['branch_id', 'payment_mode'], about: 'Every expense, one by one. Opens the Expenses page.' },
  customers: { title: 'Customers', group: 'People', needs: 'customer.read', filters: ['branch_id', 'center_id', 'agent_id'], about: 'Every customer, with running loans and what is left to pay.' },
  enrolment: { title: 'Enrolment', group: 'People', needs: 'customer.read', period: 'week', filters: ['branch_id', 'center_id', 'agent_id'], about: 'New customers, and who registered them.' },
  attendance: { title: 'Attendance', group: 'People', needs: 'attendance.read', period: 'month', filters: [], about: 'Days present, absent, late and on leave, for each person.' },
  salary: { title: 'Salary', group: 'People', needs: 'salary.manage', period: 'month', filters: [], about: 'Salary, advance and net pay of each person, month by month.' },
};
const each = <T>(pick: (r: ReportInfo) => T) => Object.fromEntries(REPORT_CODES.map((c) => [c, pick(REPORTS[c])])) as Record<ReportCode, T>;
export const REPORT_TITLES = each((r) => r.title);
export const REPORT_NEEDS = each((r) => r.needs);
/** The reports a person sees (C-30). The server refuses the others. */
export const reportAllowed = (code: ReportCode, who: { has: (p: PermissionCode) => boolean; seesAll: boolean }) => who.has(REPORTS[code].needs) && (who.seesAll || !REPORTS[code].company);
/** Reports that end with the §22.3 principal check. */
export const RECONCILED_REPORTS: readonly ReportCode[] = ['daily_collection', 'active_loan', 'disbursement', 'financial_summary'];
/** C-30: these can be sent to the Admin every day, once email sending is set up. */
export const DAILY_EMAIL_REPORTS: readonly ReportCode[] = ['daily_collection', 'overdue'];

// ---------- What a report looks like ----------

export type ReportColumnType = 'text' | 'money' | 'date' | 'month' | 'int';
export interface ReportColumn {
  key: string;
  label: string;
  type: ReportColumnType;
  /** The value is a code: the page and the files show it with `reportWord`. */
  code?: true;
  /** The total row adds this column up. */
  sum?: true;
  /** Pressing the value opens this record, whose ID is in the row under `customer_id`, `loan_id`, … */
  link?: 'customer' | 'loan' | 'group' | 'application';
}
export type ReportRow = Record<string, string | number | null>;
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
export interface ReportFigure { label: string; value: string | number; type: 'money' | 'int' }
export interface ReportChart {
  title: string;
  /** Money is a string with 2 decimals; a count is a number. */
  type: 'money' | 'int';
  series: string[];
  points: { label: string; values: (string | number)[] }[];
}
export interface ReportResult {
  code: ReportCode;
  title: string;
  as_of: string;
  range: { from: string; to: string };
  filters: Partial<ReportFilters>;
  /** The filters in words, for the file and for the page. */
  filter_words: [string, string][];
  columns: ReportColumn[];
  rows: ReportRow[];
  row_count: number;
  /** The total row: every column with `sum`, over all rows. */
  column_totals: Record<string, string | number>;
  figures: ReportFigure[];
  chart: ReportChart | null;
  totals: Record<string, string | number>;
  /** Labels for the totals, in display order. */
  total_labels: Record<string, string>;
  reconciliation: Reconciliation | null;
  notes: string[];
}

const WORDS: Record<string, string> = {
  ...STAGES,
  upi: 'UPI', bank_transfer: 'Bank transfer', pending_confirmation: 'To be checked', posted: 'Counted', reversal: 'Taken back', reversed: 'Taken back later', fee: 'Charges',
  promise_to_pay: 'Promised to pay later', not_available: 'Not at home', hardship: 'Has no money now', dispute: 'Does not agree with the amount', other: 'Another reason', coming: 'Still to come', today: 'Today', phone: 'Call', sms: 'SMS', whatsapp: 'WhatsApp message', meeting: 'At the meeting',
  scheduled: 'All payments made', early: 'Paid early', settlement: 'Settled', successful: 'Given', verification_completed: 'Checks finished',
};
/** pending_confirmation: To be checked */
export const reportWord = (v: string) => WORDS[v] ?? (v.charAt(0).toUpperCase() + v.slice(1)).replace(/_/g, ' ');

/** A date range of at most this many days (422 range_too_long). A technical limit, not a policy. */
export const MAX_RANGE_DAYS = 366;

const filterShape = {
  from: isoDate.optional(),
  to: isoDate.optional(),
  branch_id: uuid.optional(),
  center_id: uuid.optional(),
  agent_id: uuid.optional(),
  loan_type: z.enum(['group', 'individual', 'business']).optional(),
  loan_status: z.enum(['sanctioned', 'active', 'closed', 'written_off', 'cancelled']).optional(),
  group_id: uuid.optional(),
  payment_mode: z.enum(['cash', 'upi', 'bank_transfer', 'other']).optional(),
  payment_status: z.enum(['pending_confirmation', 'posted', 'rejected', 'reversed']).optional(),
  pin_code: z.string().regex(/^\d{6}$/, 'Enter a 6-digit PIN code').optional(),
  category_id: uuid.optional(),
  spent_by: uuid.optional(),
  expense_status: z.enum(EXPENSE_STATUSES).optional(),
};

/** §6.3 dashboard filters (date range, branch, center, agent, loan type, loan status). */
export const dashboardQuery = z.strictObject({
  from: filterShape.from,
  to: filterShape.to,
  branch_id: filterShape.branch_id,
  center_id: filterShape.center_id,
  agent_id: filterShape.agent_id,
  loan_type: filterShape.loan_type,
  loan_status: filterShape.loan_status,
});
export type DashboardFilters = z.infer<typeof dashboardQuery>;

/** §22.2 report filters. */
export const reportQuery = z.strictObject(filterShape);
export type ReportFilters = z.infer<typeof reportQuery>;
/** The page asks for a part of the rows, sorted by the server over the whole report. */
export const reportPageQuery = z.strictObject({
  ...filterShape,
  sort: z.string().regex(/^[a-z_]{1,40}$/).optional(),
  dir: z.enum(['asc', 'desc']).default('asc'),
  limit: z.coerce.number().int().min(1).max(500).default(500),
  offset: z.coerce.number().int().min(0).default(0),
});

export const DASHBOARD_WIDGETS = ['due_today', 'collected_today', 'overdue', 'pending_verifications', 'pending_approvals', 'recent_applications', 'recent_disbursements', 'recent_transactions', 'agent_ranking'] as const;

/** §27.25: final exports are refused while the report does not reconcile; a draft is marked DRAFT. */
export const reportExportRequest = z.strictObject({
  format: z.enum(['pdf', 'xlsx']),
  final: z.boolean().default(true),
  filters: z.strictObject(filterShape).default({}),
});
