import { counted, type RepaymentResult } from '@newwin/contracts';
import Decimal from 'decimal.js';

/** The figures of C-15 behind the result, from the setting repayment_rules. */
export interface RepaymentRules {
  high_ratio_pct: number;
  check_ratio_pct: number;
  high_bounces: number;
  bounce_months: number;
  large_cash_deposit: string;
  household_yearly_warning: string;
}

export interface RepaymentFacts {
  /** From the statement, when one was read. */
  statement: { average_money_in: string; loan_payments_monthly: string; bounced: number; bounced_recent: number; name_match: boolean | null; may_be_changed: boolean } | null;
  /** Typed in the profile. */
  household_monthly_income: string | null;
  typed_loan_payments: string | null;
  bureau_loan_payments: string | null;
  /** Loans in this CRM (R-03), without the one being asked for. */
  crm_loan_payments: string;
  late_loans: { loan_no: string; days: number }[];
  bureau_late_loans: number | null;
  /** A second ID whose name or date of birth differs from the Aadhaar. */
  id_differs: boolean;
  /** The loan being asked for, a month. Null while no amount is known. */
  this_loan: string | null;
}

export interface Repayment {
  result: RepaymentResult | null;
  reasons: string[];
  income: string | null;
  income_from: 'statement' | 'profile' | null;
  other_loans: string;
  this_loan: string | null;
  ratio_pct: string | null;
}

/**
 * Can this person repay (C-05)? Fixed rules, so every result can be explained. Advice only: the app
 * never rejects anyone by itself.
 */
export function repayment(f: RepaymentFacts, r: RepaymentRules): Repayment {
  const high: string[] = [];
  const check: string[] = [];
  const income = f.statement && !f.statement.may_be_changed ? f.statement.average_money_in : f.household_monthly_income;
  const income_from = income === null ? null : f.statement && !f.statement.may_be_changed ? ('statement' as const) : ('profile' as const);
  // The same loan may be typed, on the statement and in the bureau report: the highest of the three counts once.
  const outside = [f.typed_loan_payments, f.statement?.loan_payments_monthly, f.bureau_loan_payments].reduce((m: Decimal, v) => (v != null && new Decimal(v).gt(m) ? new Decimal(v) : m), new Decimal(0));
  // This CRM's loans can be among them too, so the total is never less than they are and never counts them twice.
  const typedOnly = new Decimal(f.typed_loan_payments ?? 0).plus(f.crm_loan_payments);
  const other = Decimal.max(outside, typedOnly);
  const all = other.plus(f.this_loan ?? 0);
  const ratio = income !== null && new Decimal(income).gt(0) ? all.div(income).mul(100) : null;

  for (const l of f.late_loans) high.push(`Loan ${l.loan_no} is ${counted(l.days, 'day')} late now`);
  if (f.bureau_late_loans) high.push(`${counted(f.bureau_late_loans, 'loan')} with other companies ${f.bureau_late_loans === 1 ? 'is' : 'are'} late`);
  if (ratio?.gt(r.high_ratio_pct)) high.push(`All loan payments take ${ratio.toFixed(1)}% of the income, more than ${r.high_ratio_pct}%`);
  else if (ratio?.gte(r.check_ratio_pct)) check.push(`All loan payments take ${ratio.toFixed(1)}% of the income`);
  if (income !== null && ratio === null && all.gt(0)) high.push('There are loan payments but no income');
  if (f.statement) {
    if (f.statement.bounced_recent >= r.high_bounces) high.push(`${counted(f.statement.bounced_recent, 'bounced payment')} in the last ${r.bounce_months} months`);
    else if (f.statement.bounced > 0) check.push(counted(f.statement.bounced, 'bounced payment'));
    if (f.statement.name_match === false) check.push('The name on the bank statement is not the name on the Aadhaar');
    if (f.statement.may_be_changed) check.push('The bank statement may have been changed');
  }
  if (income_from !== 'statement') check.push(income === null ? 'No income is entered yet' : 'Income not proved: no bank statement was read');
  if (f.id_differs) check.push('The second ID does not match the Aadhaar');
  // Without any income there is nothing to answer yet, unless a loan is late.
  const result = high.length ? 'high' : income === null ? null : check.length ? 'check' : 'fine';
  return { result, reasons: [...high, ...check], income, income_from, other_loans: other.toFixed(2), this_loan: f.this_loan, ratio_pct: ratio?.toFixed(1) ?? null };
}
