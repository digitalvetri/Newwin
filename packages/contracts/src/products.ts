import { z } from 'zod';
import { counted, isMoneyAboveZero, moneyString, parseMoney } from './money.js';

/**
 * Loan products (NEWWIN_FINAL C-14). Admin only. The system never supplies a rate, a charge or an
 * amount itself: the Admin enters what the company decided.
 */
export const PRODUCT_TYPES = { group: 'Group loan', individual: 'Individual loan', business: 'Business loan' } as const;
export type ProductType = keyof typeof PRODUCT_TYPES;

/** Exactly three ways to pay. The periods a year are what the loan's terms keep. */
export const PAY_WAYS = {
  weekly: { label: 'Weekly', periods: 52, each: 'Each week', unit: 'week', short: 'Weeks', emi: 'Weekly' },
  two_weekly: { label: 'Every 2 weeks', periods: 26, each: 'Every 2 weeks', unit: 'payment', short: 'Payments', emi: 'Every 2 weeks' },
  monthly: { label: 'Monthly', periods: 12, each: 'Each month', unit: 'month', short: 'Months', emi: 'Monthly' },
} as const;
export type PayWay = keyof typeof PAY_WAYS;
export const payWay = (periodsPerYear: number | null | undefined): PayWay => (periodsPerYear === 12 ? 'monthly' : periodsPerYear === 26 ? 'two_weekly' : 'weekly');

/** "10 weeks", "6 payments, one every 2 weeks", "3 months". */
export const howLong = (times: number, way: PayWay): string => `${counted(times, PAY_WAYS[way].unit)}${way === 'two_weekly' ? ', one every 2 weeks' : ''}`;
/** "10 weekly payments", "6 payments every 2 weeks", "3 monthly payments". */
export const payments = (times: number, way: PayWay): string =>
  way === 'two_weekly' ? `${counted(times, 'payment')} every 2 weeks` : counted(times, `${PAY_WAYS[way].label.toLowerCase()} payment`);

/** The most payments of one loan: ten years. */
export const MAX_TIMES: Record<PayWay, number> = { weekly: 520, two_weekly: 260, monthly: 120 };

const charge = moneyString;
const amount = moneyString.refine(isMoneyAboveZero, 'Enter an amount above zero').refine((v) => v.endsWith('.00'), 'Whole rupees only');
const once = <T>(list: T[]) => new Set(list).size === list.length;

const terms = {
  annual_rate_pct: z.string().trim().regex(/^(0|[1-9]\d{0,1})(\.\d{1,2})?$/, 'Enter a yearly rate such as 12 or 12.5, below 100'),
  way: z.enum(Object.keys(PAY_WAYS) as [PayWay, ...PayWay[]], 'Choose how it is paid'),
  processing_charge: charge,
  document_charge: charge,
};
const times = z.number('Enter a whole number').int('Enter a whole number').min(1, 'At least 1');

export const productCode = z.string().trim().toUpperCase().regex(/^[A-Z][A-Z0-9-]{1,19}$/, 'Use letters, digits and -, such as LP-003');

export const productSaveRequest = z
  .strictObject({
    code: productCode.optional(),
    name: z.string().trim().min(2, 'Enter a name').max(80),
    loan_type: z.enum(Object.keys(PRODUCT_TYPES) as [ProductType, ...ProductType[]], 'Choose the type'),
    amounts: z.array(amount).min(1, 'Add at least one amount').max(30).refine(once, 'Each amount can be listed once'),
    times: z.array(times).min(1, 'Add at least one number').max(30).refine(once, 'Each number can be listed once'),
    pan_needed: z.boolean().default(false),
    /** Usual savings with each payment (C-02). Only for "savings to collect". */
    usual_savings: charge.default('0.00'),
    ...terms,
  })
  .superRefine((b, ctx) => {
    b.times.forEach((t, i) => {
      if (t > MAX_TIMES[b.way]) ctx.addIssue({ code: 'custom', path: ['times', i], message: `At most ${MAX_TIMES[b.way]}` });
    });
  });

/** The switch in the list. Turning a product off hides it from new sales; nothing else changes. */
export const productSwitchRequest = z.strictObject({ is_active: z.boolean() });

/** What a loan costs. Either a product, or the terms being typed. Saves nothing. */
export const productPreviewRequest = z.union([
  z.strictObject({ product_id: z.uuid(), loans: z.array(z.strictObject({ amount, times })).min(1).max(900) }),
  z.strictObject({ ...terms, loans: z.array(z.strictObject({ amount, times })).min(1).max(900) }),
]);

/** A loan tried out in the result of C-05, before anything is applied for. Saves nothing. */
export const tryLoanQuery = z.strictObject({ product_id: z.uuid(), amount, times: z.coerce.number().pipe(times) });

export interface LoanPreview {
  amount: string; times: number; way: PayWay; annual_rate_pct: string; interest: string; total: string; each: string; last: string;
  processing_charge: string; document_charge: string; effective_annual_rate_pct: string; is_dummy: boolean;
}
export interface Product {
  id: string; code: string; name: string; loan_type: ProductType; is_active: boolean; pan_needed: boolean; usual_savings: string; amounts: string[]; times: number[];
  /** Null until the Admin has saved the product once in this form. */
  annual_rate_pct: string | null; way: PayWay | null; processing_charge: string; document_charge: string; is_dummy: boolean; used: boolean; ready: boolean;
}
/** Text typed in an amount box, as whole rupees or null. */
export const wholeRupees = (typed: string): string | null => { const m = parseMoney(typed); return m?.endsWith('.00') ? m : null; };
