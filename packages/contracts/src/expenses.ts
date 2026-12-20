import { z } from 'zod';

/** Decision 0014: expenses and the monthly profit and loss. Money is a string with 2 decimals. */
const money = z.string().regex(/^\d{1,12}(\.\d{1,2})?$/, 'Enter an amount like 1500 or 1500.50');

export const expenseCategoryCreateRequest = z.strictObject({
  name: z.string().trim().min(2).max(60),
});

export const expenseCategoryPatchRequest = z.strictObject({
  is_active: z.boolean(),
});

export const expenseCreateRequest = z.strictObject({
  branch_id: z.uuid(),
  category_id: z.uuid(),
  expense_date: z.iso.date(),
  amount: money.refine((v) => Number(v) > 0, 'The amount must be more than zero'),
  note: z.string().trim().max(500).optional(),
  receipt_file_id: z.uuid().optional(),
});

export const expenseReverseRequest = z.strictObject({
  reason: z.string().trim().min(3).max(500),
});

export const expenseMonthQuery = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM'),
  branch_id: z.uuid().optional(),
});
