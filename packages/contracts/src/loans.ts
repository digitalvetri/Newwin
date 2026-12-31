import { z } from 'zod';
import { isoDate } from './customers.js';
import { isMoneyAboveZero, moneyString } from './money.js';

/**
 * Slice 6 request schemas: approval (§16, §27.18), loans and
 * schedules (§27.19, §27.21), disbursement (§17, §27.20), generated and signed documents, and the
 * fresh password check that sensitive actions need. Every object is strict (§29.2 "Input").
 */

const uuid = z.uuid({ message: 'Enter a valid ID' });
const text = (max: number) => z.string().trim().min(1, 'Required').max(max, `At most ${max} characters`);
const page = { limit: z.coerce.number().int().min(1).max(100).default(50), cursor: z.string().max(200).optional() };
const version = z.number().int().positive();

// ---------- Re-check ----------
/** How long a password re-check lasts (§27.10; decision 0010 removed TOTP). */
export const REAUTH_WINDOW_SECONDS = 300;
export const reauthRequest = z.strictObject({ password: z.string().min(1).max(200) });

/** What a payment is set against, in the order the loan's terms say. */
export const ALLOCATION_COMPONENTS = ['penalty', 'fee', 'interest', 'principal'] as const;

// ---------- Approval ----------
export const approvalQueueQuery = z.strictObject({
  branch_id: uuid.optional(),
  loan_type: z.enum(['group', 'individual', 'business']).optional(),
  status: z.enum(['verification_completed', 'under_review']).optional(),
  ...page,
});

export const approveRequest = z.strictObject({
  members: z
    .array(
      z.discriminatedUnion('decision', [
        z.strictObject({ application_member_id: uuid, decision: z.literal('approved'), sanctioned_amount: moneyString, tenure_weeks: z.number().int().min(1).max(520) }),
        z.strictObject({ application_member_id: uuid, decision: z.literal('rejected'), reason: text(500) }),
      ]),
    )
    .min(1)
    .max(500),
  remarks: z.string().trim().max(2000).nullable().optional(),
  version,
});

/** The amounts and number of payments the approver is about to allow; the answer says what each borrower would pay. */
export const approvePreviewRequest = z.strictObject({
  members: z.array(z.strictObject({ application_member_id: uuid, tenure_weeks: z.number().int().min(1).max(520), amount: moneyString.refine(isMoneyAboveZero, 'Enter an amount above zero') })).min(1).max(500),
});

export const rejectRequest = z.strictObject({ reason: z.string().trim().max(500), version });
export const remarkRequest = z.strictObject({ text: text(2000) });

// ---------- Loans ----------
export const firstDueQuery = z.strictObject({ given_on: isoDate });
export const LOAN_STATUSES = ['sanctioned', 'active', 'closed', 'written_off', 'cancelled'] as const;
export const loanListQuery = z.strictObject({
  status: z.enum(LOAN_STATUSES).optional(),
  loan_type: z.enum(['group', 'individual', 'business']).optional(),
  group_id: uuid.optional(),
  customer_id: uuid.optional(),
  application_id: uuid.optional(),
  branch_id: uuid.optional(),
  agent_id: uuid.optional(),
  q: z.string().trim().max(100).optional(),
  ...page,
});
export const ledgerQuery = z.strictObject({ from: isoDate.optional(), to: isoDate.optional(), ...page });
export const scheduleQuery = z.strictObject({ version: z.coerce.number().int().positive().optional() });

// ---------- Disbursement ----------
export const DISBURSEMENT_STATUSES = ['pending', 'processing', 'successful', 'failed', 'reversed'] as const;
export type DisbursementStatus = (typeof DISBURSEMENT_STATUSES)[number];
export const PAYMENT_METHODS = ['bank_transfer', 'upi', 'cash', 'other'] as const;

export const PAYOUT_TABS = ['to_pay', 'paid', 'problem'] as const;
export type PayoutTab = (typeof PAYOUT_TABS)[number];
/** C-27: the Disbursement page, one line for each group or borrower. */
export const payoutListQuery = z.strictObject({ tab: z.enum(PAYOUT_TABS).default('to_pay'), q: z.string().trim().max(100).optional(), branch_id: uuid.optional(), center_id: uuid.optional(), from: isoDate.optional(), to: isoDate.optional(), ...page });
export const disbursementListQuery = z.strictObject({
  status: z.enum(DISBURSEMENT_STATUSES).optional(),
  branch_id: uuid.optional(),
  group_id: uuid.optional(),
  loan_id: uuid.optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  ...page,
});
/** What the "Give money" box shows. */
export const disbursementReadinessQuery = z.strictObject({ loan_id: uuid });

const transferReference = z.string().trim().min(4, 'Enter the reference number of the transfer').max(64);
export const upiId = z.string().trim().max(100).regex(/^[A-Za-z0-9._-]{2,}@[A-Za-z][A-Za-z0-9]{1,}$/, 'Enter a UPI ID such as name@bank');
export const bankAccount = z.strictObject({
  holder: text(150),
  number: z.string().trim().regex(/^\d{9,18}$/, 'Enter 9 to 18 digits'),
  ifsc: z.string().trim().toUpperCase().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'Enter an IFSC such as SBIN0001234'),
  bank_name: text(120),
});
/** How the money went. The amount is never sent: it is the approved amount. */
const way = {
  loan_id: uuid,
  payment_method: z.enum(['cash', 'bank_transfer', 'upi']),
  bank_account_id: uuid.optional(),
  bank: bankAccount.optional(),
  upi_id: upiId.optional(),
  /** Why the Admin gives the money and not the Branch Credit Manager (C-27). */
  admin_reason: text(500).optional(),
  /** When it was given; now, unless it is written down later. */
  given_at: z.iso.datetime({ offset: true }).optional(),
};
const wayComplete = (b: { payment_method: string; bank_account_id?: string; bank?: unknown; upi_id?: string; reference?: string }, ctx: z.RefinementCtx, reference: boolean) => {
  const miss = (field: string, message: string) => ctx.addIssue({ code: 'custom', path: [field], message });
  if (b.payment_method === 'bank_transfer' && !b.bank_account_id && !b.bank) miss('bank', 'Enter the bank account');
  if (b.payment_method === 'upi' && !b.upi_id) miss('upi_id', 'Enter the UPI ID');
  if (reference && b.payment_method !== 'cash' && !b.reference) miss('reference', 'Enter the reference number of the transfer');
};
/** "Money given". Idempotency-Key header required. */
export const payoutRequest = z
  .strictObject({ ...way, reference: transferReference.optional(), photo_file_id: uuid.optional(), /** How the processing and document charges were received; needed when there are any. */ charges_mode: z.enum(['cash', 'upi']).optional() })
  .superRefine((b, ctx) => wayComplete(b, ctx, true));
/** "Did not go through": nothing enters the ledger; it can be tried again. */
export const payoutFailedRequest = z
  .strictObject({ ...way, reason: text(500) })
  .superRefine((b, ctx) => {
    if (b.payment_method === 'cash') ctx.addIssue({ code: 'custom', path: ['payment_method'], message: 'Only a bank or UPI transfer can fail' });
    wayComplete(b, ctx, false);
  });

export const LOAN_REQUEST_KINDS = ['wrong_payout', 'send_back'] as const;
export type LoanRequestKind = (typeof LOAN_REQUEST_KINDS)[number];
/** "Wrong entry" on a payout, or an approved loan sent back to the Admin. */
export const loanRequestCreate = z.strictObject({ kind: z.enum(LOAN_REQUEST_KINDS), loan_id: uuid, reason: text(500) });
export const loanRequestListQuery = z.strictObject({ status: z.enum(['requested', 'approved', 'rejected']).default('requested'), loan_id: uuid.optional(), ...page });
export const loanRequestDecision = z.strictObject({ decision: z.enum(['approved', 'rejected']), note: text(500).optional() });

// ---------- Generated and signed documents ----------
export const GENERATABLE_TEMPLATES = ['INCOME_GEN_APPLICATION', 'TAMIL_LOAN_FORM', 'LOAN_TERMS_SHEET', 'SANCTION_LETTER', 'TERMS_STATEMENT', 'DISBURSEMENT_ACK'] as const;
export type GeneratableTemplate = (typeof GENERATABLE_TEMPLATES)[number];
export const SIGNER_ROLES = ['borrower', 'group_leader', 'contact_officer', 'guarantor', 'admin'] as const;
export const SIGNATURE_METHODS = ['ink', 'thumb_impression'] as const;

export const documentGenerateRequest = z.strictObject({ template_code: z.enum(GENERATABLE_TEMPLATES), loan_id: uuid });
export const generatedDocumentListQuery = z.strictObject({ loan_id: uuid.optional(), application_id: uuid.optional() });
export const signedCopyRequest = z.strictObject({
  signer_role: z.enum(SIGNER_ROLES),
  signer_name: text(150),
  signature_method: z.enum(SIGNATURE_METHODS),
  file_id: uuid,
  signed_on: isoDate,
});

// ---------- Reconciliation ----------
export const RECONCILIATION_CHECKS = ['ledger_principal', 'instalment_paid', 'active_loan_disbursement', 'active_loan_schedule', 'payment_split', 'savings_balance'] as const;
export const reconciliationListQuery = z.strictObject({ ...page });
