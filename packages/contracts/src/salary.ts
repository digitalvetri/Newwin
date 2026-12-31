import { z } from 'zod';
import { monthSchema } from './attendance.js';
import { isMoneyAboveZero, moneyString } from './money.js';

/** Salary (NEWWIN_FINAL C-31). Only the Admin sees it; everybody sees their own pay slips. */
export const SALARY_MODES = { bank: 'Bank', upi: 'UPI', cash: 'Cash' } as const;
export const SALARY_PAID = { bank: 'through the bank', upi: 'by UPI', cash: 'in cash' } as const;
export type SalaryMode = keyof typeof SALARY_MODES;
const mode = z.enum(['bank', 'upi', 'cash'], 'Choose how it was paid');
const above = moneyString.refine(isMoneyAboveZero, 'Must be more than zero');
/** null: switched off. The app does not decide whether it applies. */
const statutory = above.nullable();
const reason = z.string().trim().min(3, 'Give a reason').max(500);

export const salaryMonthQuery = z.object({ month: monthSchema });

export const salaryRateRequest = z.strictObject({
  from_month: monthSchema,
  monthly_salary: above,
  allowances: moneyString,
  deductions: moneyString,
  pf: statutory,
  esi: statutory,
  professional_tax: statutory,
  leave_paid: z.boolean(),
});

export const salaryAdvanceRequest = z.strictObject({
  given_on: z.iso.date('Choose a date'),
  amount: above,
  mode,
  note: z.string().trim().max(500).optional(),
});
export const salaryAdvanceCancel = z.strictObject({ reason });

export const salaryChangeRequest = z.strictObject({
  /** null: from Attendance. */
  paid_days: z.number().min(0, 'At least 0').max(31, 'At most the days of the month').multipleOf(0.5, 'Use whole or half days').nullable(),
  /** null: as much as is open. */
  advance: moneyString.nullable(),
  /** Added to the pay, or taken off with a minus: something wrong in a month that is paid already. */
  correction: z.preprocess((v) => (typeof v === 'string' ? v.trim().replace(/^[-−]\s*/, '-') : v), z.string().regex(/^-?(0|[1-9]\d{0,11})(\.\d{2})?$/, 'Enter an amount such as 500 or -500')),
  reason,
});

export const salaryPayRequest = z.strictObject({
  paid_on: z.iso.date('Choose a date'),
  mode,
  branch_id: z.uuid('Choose a branch'),
  /** The net pay of everybody as the Admin saw it. When anything changed since, nothing is paid. */
  net_total: moneyString,
});

export interface SalaryLine {
  user_id: string; staff_code: string; full_name: string; role_name: string;
  days_in_month: number; paid_days: number; leave_days: number; absent_days: number;
  monthly_salary: string; salary: string; allowances: string; correction: string; advance: string; deductions: string; pf: string; esi: string; professional_tax: string; net_pay: string;
  change_reason: string | null;
  /** The pay slip, once the month is paid. */
  slip_id: string | null;
  /** Until the month is paid: what still needs the Admin, and what the rows were worked out from. */
  open?: { days_to_check: string[]; paid_days_from_attendance: number; changed: { paid_days: number | null; advance: string | null }; advance_open: string; below_zero: boolean };
}
export interface SalaryMonth {
  month: string;
  paid: { paid_on: string; mode: SalaryMode; branch: string; by: string } | null;
  lines: SalaryLine[];
  /** People who work this month and have no salary yet. */
  no_salary: { user_id: string; full_name: string; staff_code: string }[];
  totals: { salary: string; allowances: string; correction: string; advance: string; deductions: string; net_pay: string; expense: string };
}
