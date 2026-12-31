import { z } from 'zod';
import { isoDate } from './customers.js';
import { isMoneyAboveZero, moneyString } from './money.js';

/**
 * Slice 6 request schemas: interest policies (§18.2, §27.15), approval (§16, §27.18), loans and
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

// ---------- Interest policies ----------
export const POLICY_METHODS = ['flat', 'reducing'] as const;
export const POLICY_STATUSES = ['draft', 'approved', 'retired'] as const;
export const FEE_TYPES = ['none', 'fixed', 'percent'] as const;
export const FEE_COLLECTION_MODES = ['deducted', 'paid_separately'] as const;
export const ALLOCATION_COMPONENTS = ['penalty', 'fee', 'interest', 'principal'] as const;
export const POLICY_ROUNDING_MODES = ['half_up', 'up', 'down'] as const;
export const POLICY_HOLIDAY_RULES = ['no_shift', 'next_working_day', 'previous_working_day'] as const;

/** Percent a year with up to four decimals, as a string: "12.0000" (NUMERIC(7,4)). */
export const ratePercent = z.string().regex(/^(0|[1-9]\d{0,2})(\.\d{1,4})?$/, 'Enter a rate such as 12.0000');

export const policyListQuery = z.strictObject({ status: z.enum(POLICY_STATUSES).optional(), code: z.string().trim().max(40).optional(), ...page });

/**
 * §27.15 "No default values: every field must be sent". A fee value and how it is collected are
 * required unless the fee type is none. Penalty and early-repayment rules stay unset until the
 * company answers Q-41 and Q-35.
 */
export const policyCreateRequest = z
  .strictObject({
    code: z.string().trim().regex(/^[A-Z][A-Z0-9_-]{1,39}$/, 'Use capital letters, digits, - or _'),
    method: z.enum(POLICY_METHODS),
    annual_rate_pct: ratePercent,
    periods_per_year: z.number().int().min(1).max(366),
    processing_fee_type: z.enum(FEE_TYPES),
    processing_fee_value: z.string().regex(/^(0|[1-9]\d{0,7})(\.\d{1,4})?$/).nullable(),
    processing_fee_collection: z.enum(FEE_COLLECTION_MODES).nullable(),
    allocation_order: z.array(z.enum(ALLOCATION_COMPONENTS)).length(4).refine((a) => new Set(a).size === 4, 'List each component once'),
    rounding_unit: moneyString.refine(isMoneyAboveZero, 'Must be above zero'),
    rounding_mode: z.enum(POLICY_ROUNDING_MODES),
    holiday_rule: z.enum(POLICY_HOLIDAY_RULES),
  })
  .superRefine((v, ctx) => {
    // F-08: every instalment of a flat loan is a whole rupee.
    if (v.method === 'flat' && !/^\d+(\.0{1,2})?$/.test(v.rounding_unit)) ctx.addIssue({ code: 'custom', path: ['rounding_unit'], message: 'Use whole rupees, such as 1.00' });
    if (v.processing_fee_type === 'none') {
      if (v.processing_fee_value !== null) ctx.addIssue({ code: 'custom', path: ['processing_fee_value'], message: 'Leave empty when there is no fee' });
      if (v.processing_fee_collection !== null) ctx.addIssue({ code: 'custom', path: ['processing_fee_collection'], message: 'Leave empty when there is no fee' });
    } else {
      if (v.processing_fee_value === null || Number(v.processing_fee_value) <= 0) ctx.addIssue({ code: 'custom', path: ['processing_fee_value'], message: 'Enter the fee' });
      if (v.processing_fee_collection === null) ctx.addIssue({ code: 'custom', path: ['processing_fee_collection'], message: 'Choose how the fee is collected' });
    }
  });

/** Decision 0016: the signed company document is optional; the password check stays. */
export const policyApproveRequest = z.strictObject({ approval_document_file_id: uuid.optional(), effective_from: isoDate });

export const policyPreviewRequest = z.strictObject({
  policy_id: uuid,
  principal: moneyString,
  tenure_weeks: z.number().int().min(1).max(520),
  first_due_date: isoDate,
});

// ---------- Approval ----------
export const approvalQueueQuery = z.strictObject({
  branch_id: uuid.optional(),
  loan_type: z.enum(['group', 'individual', 'business']).optional(),
  status: z.enum(['verification_completed', 'under_review']).optional(),
  ...page,
});

export const approveRequest = z.strictObject({
  interest_policy_id: uuid,
  tenure_weeks: z.number().int().min(1).max(520),
  members: z
    .array(
      z.discriminatedUnion('decision', [
        z.strictObject({ application_member_id: uuid, decision: z.literal('approved'), sanctioned_amount: moneyString }),
        z.strictObject({ application_member_id: uuid, decision: z.literal('rejected'), reason: text(500) }),
      ]),
    )
    .min(1)
    .max(100),
  remarks: z.string().trim().max(2000).nullable().optional(),
  version,
});

export const rejectRequest = z.strictObject({ reason: z.string().trim().max(500), version });
export const remarkRequest = z.strictObject({ text: text(2000) });

// ---------- Loans ----------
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

export const disbursementListQuery = z.strictObject({
  status: z.enum(DISBURSEMENT_STATUSES).optional(),
  branch_id: uuid.optional(),
  group_id: uuid.optional(),
  loan_id: uuid.optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  ...page,
});

/** Not in §27.20 (decision 0018): what the guided Disbursement screen needs before preparing. */
export const disbursementReadinessQuery = z.strictObject({ loan_id: uuid });
export const disbursementPrepareRequest = z.strictObject({
  loan_id: uuid,
  net_amount: moneyString,
  deductions: z.array(z.strictObject({ type: z.literal('processing_fee'), amount: moneyString })).max(5),
  payment_method: z.enum(PAYMENT_METHODS),
  bank_account_id: uuid.nullable().optional(),
  beneficiary_name: text(150),
  /** Decision 0019: the required forms are signed and kept on paper, so no photo is uploaded. */
  form_signed_on_paper: z.boolean().optional(),
});

export const disbursementAuthoriseRequest = z.strictObject({ confirm_amount: moneyString });

/** Idempotency-Key header required (§27.1 "Retry safety"). */
export const disbursementResultRequest = z.discriminatedUnion('result', [
  z.strictObject({
    result: z.literal('successful'),
    // Both optional here so the API can answer 422 evidence_required in words (§17.3 "no evidence, no success").
    transaction_reference: z.string().trim().min(4, 'Enter the UTR or receipt number').max(64).optional(),
    evidence_file_id: uuid.optional(),
    /** Decision 0020: the recorder confirms the money was given and has no reference or file to attach. */
    without_proof: z.boolean().optional(),
    occurred_at: z.iso.datetime({ offset: true }),
    /** Not needed: it is always 7 days after the money is given (F-09). If sent, it must be that date. */
    first_due_date: isoDate.optional(),
  }),
  z.strictObject({
    result: z.literal('failed'),
    failure_reason: text(500),
    occurred_at: z.iso.datetime({ offset: true }),
  }),
]);

export const disbursementRetryRequest = z.strictObject({ reason: text(500) });
export const disbursementReverseRequest = z.strictObject({ reason: text(500), evidence_file_id: uuid });

// ---------- Generated and signed documents ----------
export const GENERATABLE_TEMPLATES = ['INCOME_GEN_APPLICATION', 'SANCTION_LETTER', 'TERMS_STATEMENT', 'DISBURSEMENT_ACK'] as const;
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
export const RECONCILIATION_CHECKS = ['ledger_principal', 'instalment_paid', 'active_loan_disbursement', 'active_loan_schedule'] as const;
export const reconciliationListQuery = z.strictObject({ ...page });
