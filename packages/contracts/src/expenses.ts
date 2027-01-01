import { z } from 'zod';
import { isoDate } from './dates.js';
import { isMoneyAboveZero, moneyString } from './money.js';

/** C-29: expenses and the monthly profit or loss. Money is a string with 2 decimals. */

export const EXPENSE_MODES = ['cash', 'bank_transfer', 'upi'] as const;
export const EXPENSE_MODE_NAMES: Readonly<Record<(typeof EXPENSE_MODES)[number], string>> = { cash: 'Cash', bank_transfer: 'Bank', upi: 'UPI' };
/** Only counted, wrong entry and correction are in a total; the last two come to nothing together. */
export const EXPENSE_STATUSES = ['counted', 'waiting', 'rejected', 'wrong_entry', 'correction'] as const;
export type ExpenseStatus = (typeof EXPENSE_STATUSES)[number];
export const EXPENSE_STATUS_NAMES: Readonly<Record<ExpenseStatus, string>> = { counted: 'Counted', waiting: 'Waiting for OK', rejected: 'Not accepted', wrong_entry: 'Wrong entry', correction: 'Correction' };
/** What the app writes by itself, once. */
export const EXPENSE_SOURCES = ['salary', 'credit_check'] as const;
export type ExpenseSource = (typeof EXPENSE_SOURCES)[number];

const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Choose a month');
const amount = moneyString.refine(isMoneyAboveZero, 'The amount must be more than zero');
const paidTo = z.string().trim().min(2, 'Write who was paid').max(120);
const reason = z.string().trim().min(3, 'Write the reason').max(500);
const note = z.string().trim().max(500);

export const expenseCategoryCreateRequest = z.strictObject({
  name: z.string().trim().min(2).max(60),
  monthly_limit: amount.nullish(),
});

export const expenseCategoryPatchRequest = z.strictObject({
  name: z.string().trim().min(2).max(60).optional(),
  is_active: z.boolean().optional(),
  /** null takes the limit away. */
  monthly_limit: amount.nullable().optional(),
});

export const expenseCreateRequest = z.strictObject({
  branch_id: z.uuid(),
  category_id: z.uuid(),
  expense_date: isoDate,
  amount,
  paid_to: paidTo.optional(),
  payment_mode: z.enum(EXPENSE_MODES).optional(),
  /** Who spent the money; the person who enters it when left out. */
  spent_by: z.uuid().optional(),
  note: note.optional(),
  receipt_file_id: z.uuid().optional(),
});

export const expenseReverseRequest = z.strictObject({ reason });

export const expenseDecideRequest = z
  .strictObject({ decision: z.enum(['approved', 'rejected']), reason: reason.optional() })
  .refine((b) => b.decision === 'approved' || b.reason, { path: ['reason'], message: 'Write the reason' });

const filters = {
  branch_id: z.uuid().optional(),
  category_id: z.uuid().optional(),
  spent_by: z.uuid().optional(),
  payment_mode: z.enum(EXPENSE_MODES).optional(),
  expense_status: z.enum(EXPENSE_STATUSES).optional(),
};
/** A whole month, or any dates from and to. */
export const expenseListQuery = z
  .object({ month: month.optional(), from: isoDate.optional(), to: isoDate.optional(), ...filters })
  .refine((q) => Boolean(q.month) !== Boolean(q.from && q.to) && Boolean(q.from) === Boolean(q.to), { path: ['month'], message: 'Choose a month, or a first and a last date' });

export const expenseIncomeQuery = z.object({ from: isoDate, to: isoDate, branch_id: z.uuid().optional() });
/** The 12 months that end with this one. */
export const expenseYearQuery = z.object({ to: month, branch_id: z.uuid().optional() });

export const expenseRepeatCreateRequest = z.strictObject({
  branch_id: z.uuid(),
  category_id: z.uuid(),
  amount,
  paid_to: paidTo.optional(),
  payment_mode: z.enum(EXPENSE_MODES),
  day_of_month: z.number().int().min(1).max(31),
  first_month: month,
  note: note.optional(),
});
export const expenseRepeatPatchRequest = z.strictObject({ amount: amount.optional(), is_active: z.boolean().optional() });
export const expenseRepeatConfirmRequest = z.strictObject({
  month,
  expense_date: isoDate,
  amount,
  payment_mode: z.enum(EXPENSE_MODES),
  receipt_file_id: z.uuid().optional(),
});
export const expenseRepeatSkipRequest = z.strictObject({ month, reason });
