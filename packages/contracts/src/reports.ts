import type { PermissionCode } from './permissions.js';
import { z } from 'zod';
import { isoDate } from './customers.js';
import { EXPENSE_STATUSES } from './expenses.js';

/**
 * Slice 8 request schemas: dashboards (§6, §27.25) and reports (§22, §27.25). Every object is
 * strict (§29.2 "Input"). Filters that do not apply to a report are ignored (§22.2: "hidden").
 */

const uuid = z.uuid({ message: 'Enter a valid ID' });

/** The reports built in Slice 8 (§22.1 rows 4, 7, 8, 9, 12, 15) and the list of expenses (C-29). */
export const REPORT_CODES = ['daily_collection', 'active_loan', 'disbursement', 'overdue', 'sales', 'financial_summary', 'expenses'] as const;
export type ReportCode = (typeof REPORT_CODES)[number];
/** Reports a field agent may run, on their own data only (§27.25 "Own"). */
/** C-30: a person sees the reports of the pages they may open. */
export const REPORT_NEEDS: Readonly<Record<ReportCode, PermissionCode>> = {
  daily_collection: 'collection.read', active_loan: 'loan.read', disbursement: 'disbursement.read', overdue: 'overdue.read', sales: 'application.read', financial_summary: 'expense.read', expenses: 'expense.read',
};
/** Reports that end with the §22.3 principal check. */
export const RECONCILED_REPORTS: readonly ReportCode[] = ['daily_collection', 'active_loan', 'disbursement', 'financial_summary'];
export const REPORT_TITLES: Record<ReportCode, string> = {
  daily_collection: 'Daily Collection',
  active_loan: 'Active Loan',
  disbursement: 'Disbursement',
  overdue: 'Overdue',
  sales: 'Sales',
  financial_summary: 'Financial Summary',
  expenses: 'Expenses',
};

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

export const DASHBOARD_WIDGETS = ['due_today', 'collected_today', 'overdue', 'pending_verifications', 'pending_approvals', 'recent_applications', 'recent_disbursements', 'recent_transactions', 'agent_ranking'] as const;

/** §27.25: final exports are refused while the report does not reconcile; a draft is marked DRAFT. */
export const reportExportRequest = z.strictObject({
  format: z.enum(['pdf', 'xlsx']),
  final: z.boolean().default(true),
  filters: z.strictObject(filterShape).default({}),
});
