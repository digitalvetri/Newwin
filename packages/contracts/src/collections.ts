import { z } from 'zod';
import { isoDate } from './dates.js';
import { moneyAbove, moneyString } from './money.js';

/**
 * Slice 7 request schemas: collection (§19, §27.22), receipts (§23.6, §27.23), overdue and
 * follow-ups (§20, §27.24). Every object is strict (§29.2 "Input").
 */

const uuid = z.uuid({ message: 'Enter a valid ID' });
const text = (max: number) => z.string().trim().min(1, 'Required').max(max, `At most ${max} characters`);
const page = { limit: z.coerce.number().int().min(1).max(100).default(50), cursor: z.string().max(200).optional() };
const at = z.iso.datetime({ offset: true, message: 'Enter a date and time with its offset' });

export const PAYMENT_MODES = ['cash', 'upi', 'bank_transfer', 'other'] as const;
export const PAYMENT_STATUSES = ['pending_confirmation', 'posted', 'rejected', 'reversed'] as const;
/** Why a member on the group sheet paid nothing (§19.3: "The agent records a follow-up reason"). */
export const UNPAID_REASONS = ['not_available', 'promise_to_pay', 'hardship', 'dispute', 'other'] as const;

const reference = z.string().trim().min(4, 'Enter the UPI or bank reference').max(64).optional();

export const collectionDueQuery = z.strictObject({
  date: isoDate.optional(),
  loan_id: uuid.optional(),
  group_id: uuid.optional(),
  agent_id: uuid.optional(),
  loan_type: z.enum(['group', 'individual', 'business']).optional(),
  ...page,
});

export const groupSheetQuery = z.strictObject({ date: isoDate.optional() });

/** Idempotency-Key header required (§19.2 step 1). */
export const paymentRequest = z.strictObject({
  client_uuid: uuid,
  loan_id: uuid,
  amount: moneyAbove,
  payment_mode: z.enum(PAYMENT_MODES),
  transaction_reference: reference,
  paid_by_name: text(150).optional(),
  collected_at: at,
  remarks: text(500).optional(),
  /** "Next week too": how many coming payments this money also pays (C-28). */
  next_payments: z.number().int().min(0).max(520).optional(),
  /** How many payments the loan had when the box was opened. Another number now means that somebody else entered one. */
  payments_before: z.number().int().min(0).optional(),
});

/** What the Collect box shows while the amount is typed. */
export const paymentQuoteQuery = z.strictObject({ amount: moneyString.optional(), next_payments: z.coerce.number().int().min(0).max(520).default(0), date: isoDate.optional() });

export const groupCollectionRequest = z.strictObject({
  batch_id: uuid,
  group_id: uuid,
  collected_at: at,
  confirmed_total: moneyString,
  lines: z
    .array(
      z.strictObject({
        client_uuid: uuid,
        loan_id: uuid,
        amount: moneyAbove,
        payment_mode: z.enum(PAYMENT_MODES),
        transaction_reference: reference,
        paid_through_leader: z.boolean().default(false),
      }),
    )
    .min(1, 'Enter at least one payment')
    .max(60),
  unpaid: z
    .array(
      z
        .strictObject({ loan_id: uuid, reason: z.enum(UNPAID_REASONS), promised_date: isoDate.optional(), notes: text(500).optional() })
        .refine((u) => u.reason !== 'promise_to_pay' || !!u.promised_date, { path: ['promised_date'], message: 'A promise to pay needs a date' }),
    )
    .max(60)
    .default([]),
});

export const paymentListQuery = z.strictObject({
  from: isoDate.optional(),
  to: isoDate.optional(),
  agent_id: uuid.optional(),
  loan_id: uuid.optional(),
  mode: z.enum(PAYMENT_MODES).optional(),
  status: z.enum(PAYMENT_STATUSES).optional(),
  batch_id: uuid.optional(),
  ...page,
});

export const confirmPaymentRequest = z.strictObject({ decision: z.enum(['posted', 'rejected']), remarks: text(500).optional() });
export const reversalRequest = z.strictObject({ reason: text(500), evidence_file_id: uuid.nullable().optional() });
export const reversalDecisionRequest = z.strictObject({ decision: z.enum(['approved', 'rejected']), remarks: text(500).optional() });
export const reversalListQuery = z.strictObject({ status: z.enum(['requested', 'approved', 'rejected']).optional(), ...page });

export const printLinkRequest = z.strictObject({ duplicate: z.boolean().default(false) });

// ---------- Overdue and follow-ups ----------
export const OVERDUE_GROUP_BY = ['agent', 'branch', 'center', 'location'] as const;
export const FOLLOWUP_CHANNELS = ['meeting', 'visit', 'phone', 'sms', 'whatsapp'] as const;
export const FOLLOWUP_OUTCOMES = ['promise_to_pay', 'paid', 'not_available', 'hardship', 'dispute', 'other'] as const;

export const overdueQuery = z.strictObject({
  band: z.string().regex(/^\d+(-\d+|\+)$/, 'Use a band such as 1-7 or 91+').optional(),
  agent_id: uuid.optional(),
  branch_id: uuid.optional(),
  center_id: uuid.optional(),
  pin_code: z.string().regex(/^\d{6}$/, 'Enter a 6-digit PIN code').optional(),
  hardship: z.coerce.boolean().optional(),
  ...page,
});
export const overdueSummaryQuery = z.strictObject({ group_by: z.enum(OVERDUE_GROUP_BY).optional() });

export const followupRequest = z
  .strictObject({
    loan_id: uuid,
    channel: z.enum(FOLLOWUP_CHANNELS),
    contacted_at: at,
    outcome: z.enum(FOLLOWUP_OUTCOMES),
    promised_amount: moneyAbove.optional(),
    promised_date: isoDate.optional(),
    next_followup_at: at.optional(),
    notes: text(1000).optional(),
    outside_hours_reason: text(500).optional(),
  })
  .refine((b) => b.outcome !== 'promise_to_pay' || !!b.promised_date, { path: ['promised_date'], message: 'A promise to pay needs a date' })
  .refine((b) => !b.promised_amount || !!b.promised_date, { path: ['promised_date'], message: 'Choose the promised date too' });

// ---------- The Collection page (C-28) ----------
export const DESK_TABS = ['to_collect', 'collected', 'not_collected', 'part_paid', 'promises', 'overdue', 'advance', 'unpaid'] as const;
export type DeskTab = (typeof DESK_TABS)[number];
export const PROMISE_STATES = ['coming', 'today', 'kept', 'broken'] as const;
export type PromiseState = (typeof PROMISE_STATES)[number];
const deskFilters = {
  date: isoDate.optional(),
  branch_id: uuid.optional(),
  center_id: uuid.optional(),
  group_id: uuid.optional(),
  agent_id: uuid.optional(),
  loan_type: z.enum(['group', 'individual', 'business']).optional(),
  pin_code: z.string().regex(/^\d{6}$/, 'Enter a 6-digit PIN code').optional(),
  q: z.string().trim().max(100).optional(),
  /** Due dates in To collect, Overdue and Advance; the day paid or promised in the others. */
  from: isoDate.optional(),
  to: isoDate.optional(),
  /** Days late: "1-7", "91+". */
  delay: z.string().regex(/^\d+(-\d+|\+)$/, 'Use days such as 1-7 or 91+').optional(),
};
export const deskQuery = z.strictObject(deskFilters);
export const deskListQuery = z.strictObject({ ...deskFilters, promise: z.enum(PROMISE_STATES).optional(), ...page, limit: z.coerce.number().int().min(1).max(500).default(100) });
export const deskExportQuery = z.strictObject({ ...deskFilters, promise: z.enum(PROMISE_STATES).optional() });
/** "Did not pay" on a row: the reason, and the day the person promised. */
export const notPaidRequest = z
  .strictObject({ loan_id: uuid, reason: z.enum(UNPAID_REASONS), promised_date: isoDate.optional(), promised_amount: moneyAbove.optional(), notes: text(500).optional(), outside_hours_reason: text(500).optional() })
  .refine((u) => u.reason !== 'promise_to_pay' || !!u.promised_date, { path: ['promised_date'], message: 'A promise to pay needs a date' })
  .refine((u) => !u.promised_amount || !!u.promised_date, { path: ['promised_date'], message: 'Choose the promised date too' });

// ---------- Savings (C-02) ----------
export const savingsReturnRequest = z.strictObject({ loan_id: uuid });
export const savingsReturnListQuery = z.strictObject({ status: z.enum(['requested', 'approved', 'rejected', 'paid']).optional(), ...page });
export const savingsReturnDecision = z.strictObject({ decision: z.enum(['approved', 'rejected']), note: text(500).optional() }).refine((b) => b.decision === 'approved' || !!b.note, { path: ['note'], message: 'Say why' });
export const savingsReturnPayment = z.strictObject({ payment_mode: z.enum(['cash', 'upi', 'bank_transfer']), reference }).refine((b) => b.payment_mode === 'cash' || !!b.reference, { path: ['reference'], message: 'Enter the reference of the transfer' });
