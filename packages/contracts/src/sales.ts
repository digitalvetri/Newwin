import { z } from 'zod';
import { isoDate } from './dates.js';
import type { LoanPreview, PayWay, ProductType } from './products.js';

/**
 * Slice 5 request schemas: groups (§10, §27.12, §27.13), applications (§15, §27.16), verification
 * (§8, §27.17) and the two review actions brought forward from §27.18 (start-review,
 * request-correction). Every object is strict (§29.2 "Input").
 */

const uuid = z.uuid({ message: 'Enter a valid ID' });
const text = (max: number) => z.string().trim().min(1, 'Required').max(max, `At most ${max} characters`);
const notFuture = isoDate.refine((v) => v <= new Date().toISOString().slice(0, 10), 'Cannot be in the future');
const page = { limit: z.coerce.number().int().min(1).max(100).default(50), cursor: z.string().max(200).optional() };

// ---------- Groups ----------
/** Where an application and its group are now, from the views v_application_stage and v_group_stage (C-22, C-25). */
export const STAGES = { unfinished: 'Not finished', sent_back: 'Sent back', cgt_planned: 'CGT planned', grt: 'GRT planned', checks: 'Checks not finished', approval: 'Waiting for approval', payout: 'Waiting for payout', running: 'Running', rejected: 'Rejected', closed: 'Closed' } as const;
export type Stage = keyof typeof STAGES;

export const GROUP_STATUSES = ['forming', 'active', 'inactive', 'dissolved'] as const;

export const groupListQuery = z.strictObject({
  branch_id: uuid.optional(),
  center_id: uuid.optional(),
  agent_id: uuid.optional(),
  stage: z.enum(Object.keys(STAGES) as [Stage, ...Stage[]]).optional(),
  q: z.string().trim().max(100).optional(),
  ...page,
});

/** After "Submit application" the group is fixed: only its name, created date and photo can be put right. */
export const groupPatchRequest = z.strictObject({
  version: z.number().int().positive(),
  name: text(100).optional(),
  formed_on: notFuture.optional(),
  photo_file_id: uuid.optional(),
  status: z.literal('dissolved').optional(),
});
export const leaderRequest = z.strictObject({ customer_id: uuid });

// ---------- CGT and GRT (C-22, C-23) ----------
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Choose the time');
const pinned = z.strictObject({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180), accuracy_m: z.number().min(0).max(100000).nullable() });
export const grtListQuery = z.strictObject({ when: z.enum(['today', 'coming', 'done']).default('today'), ...page });
/** Another name, date or time for the CGT, until it is over. */
export const cgtRequest = z.strictObject({ user_id: uuid.nullable(), name: text(100), date: isoDate, time: clock });
/** "New date": the group stays on the GRT page, with the reason. */
export const grtDateRequest = z.strictObject({ date: isoDate, time: clock.nullable(), reason: text(300) });
/** What the person at the center fills in; saved as it is ticked. */
export const grtSaveRequest = z.strictObject({
  goes: uuid.optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
  /** The photo of the training; the one of all members together is the group's own. */
  photo_file_id: uuid.nullable().optional(),
  group_photo_file_id: uuid.optional(),
  members: z.array(z.strictObject({ customer_id: uuid, came: z.boolean().optional(), no_pin_reason: z.string().trim().max(300).nullable().optional() })).max(500).optional(),
  meets: z
    .strictObject({
      at: z.enum(['leader', 'member', 'other']),
      customer_id: uuid.nullable().optional(),
      words: z.string().trim().max(200).nullable().optional(),
      pin: pinned.nullable().optional(),
      no_pin_reason: z.string().trim().max(300).nullable().optional(),
    })
    .optional(),
});
export type GrtSave = z.infer<typeof grtSaveRequest>;

// ---------- The loan form (C-18 to C-22): one page for each kind of loan, saved as it is typed ----------
export const LOAN_PURPOSES = ['Business', 'Tailoring', 'Animals', 'Farming', 'Education', 'Medical', 'House repair', 'Family function', 'Other'] as const;
const typed = (max: number) => z.string().max(max, `At most ${max} characters`).default('');
const chosen = uuid.nullable().default(null);
export const saleMember = z.strictObject({ customer_id: uuid, amount: typed(20), times: z.number().int().positive().max(999).nullable().default(null), purpose: z.union([z.enum(LOAN_PURPOSES), z.literal('')]).default(''), purpose_other: typed(100) });
/** Nothing is needed here: it is what has been typed so far. What a loan needs is checked by "Submit application". */
export const saleData = z.strictObject({
  branch_id: chosen, center_id: chosen, product_id: chosen, agent_id: chosen,
  name: typed(100), created_on: typed(10), photo_file_id: chosen,
  cgt: z.strictObject({ user_id: chosen, name: typed(100), date: typed(10), time: typed(5) }).prefault({}),
  leader_id: chosen, center_leader_id: chosen,
  members: z.array(saleMember).max(500).default([]),
  business: z.strictObject({ name: typed(120), business_type: typed(40), business_type_other: typed(80), address: typed(300) }).prefault({}),
});
export type SaleData = z.infer<typeof saleData>;
export const saleStartRequest = z.strictObject({ kind: z.enum(['group', 'individual', 'business']) });
export const saleSaveRequest = z.strictObject({ version: z.number().int().positive(), data: saleData });
export const saleSendRequest = z.strictObject({ version: z.number().int().positive() });
export const salePeopleQuery = z.strictObject({ q: z.string().trim().max(100).optional(), ...page });

/** One thing the loan still needs. `wrong`: something typed that cannot be right, shown at once beside its box. */
export interface SaleNeed { field: string; text: string; customer_id?: string; wrong?: boolean }
export interface SalePerson {
  customer_id: string; customer_code: string; full_name: string; primary_mobile: string; photo_file_id: string | null; center_name: string | null;
  /** What the registration still misses, in words; empty means Ready for loan. */
  missing: string[];
  /** Why this person cannot be on this loan, or null. */
  cannot: string | null;
  /** A loan of their own still runs. It does not stop an individual loan, but whoever fills in the form should know. */
  running_loan: boolean;
}
export interface SaleMemberView extends SalePerson {
  note: string; loan: LoanPreview | null;
  /** A returning borrower is asked once "Is anything changed?" (C-08). */
  ask_changed: boolean;
}
export interface SaleResult { group_id: string | null; group_code: string | null; group_name: string | null; application_id: string; application_no: string; applications: { application_no: string; full_name: string; amount: string }[]; total: string; cgt_on: string | null; cgt_time: string | null; still_to_give: string[] }
export interface SaleView {
  id: string; kind: ProductType; status: 'open' | 'sent' | 'dropped'; version: number; updated_at: string; created_by_name: string; group_code: string | null; data: SaleData;
  center: { id: string; name: string; code: string; meeting_weekday: number | null; meeting_time: string | null; leader: { customer_id: string; full_name: string } | null } | null;
  members: SaleMemberView[]; minimum_members: number;
  /** Worked out by the app from the members, never typed. */
  total: string; longest: number; together: string | null; way: PayWay | null;
  needs: SaleNeed[];
  /** Sent back by the approver: only these can be changed. */
  correction: { reason: string | null; application: string[]; members: Record<string, string[]> } | null;
  result: SaleResult | null;
}

// ---------- Applications ----------
export const LOAN_TYPES = ['group', 'individual', 'business'] as const;
export const APPLICATION_STATUSES = ['draft', 'submitted', 'verification_pending', 'verification_completed', 'under_review', 'correction_required', 'approved', 'rejected'] as const;
export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];

/** Items an admin can flag on a returned application (§15.4). Member items need member_id. */
export const APPLICATION_FIELDS = ['members'] as const;
export const MEMBER_FIELDS = ['requested_amount', 'tenure_weeks', 'purpose', 'co_borrower', 'nominee', 'guarantor', 'income', 'address', 'documents', 'photo', 'personal'] as const;
export const CORRECTION_FIELDS = [...APPLICATION_FIELDS, ...MEMBER_FIELDS] as const;
export type CorrectionField = (typeof CORRECTION_FIELDS)[number];

export const applicationListQuery = z.strictObject({
  status: z.enum(APPLICATION_STATUSES).optional(),
  loan_type: z.enum(LOAN_TYPES).optional(),
  stage: z.enum(Object.keys(STAGES) as [Stage, ...Stage[]]).optional(),
  q: z.string().trim().max(100).optional(),
  branch_id: uuid.optional(),
  center_id: uuid.optional(),
  agent_id: uuid.optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  ...page,
});

export const BUSINESS_KINDS = { grocery_shop: 'Grocery shop', retail_shop: 'Other shop', tailoring: 'Tailoring', manufacturing: 'Making goods', food_business: 'Food business', service_business: 'Service', other: 'Other' } as const;
export type BusinessKind = keyof typeof BUSINESS_KINDS;
export const businessRequest = z
  .strictObject({
    name: text(120),
    business_type: z.enum(Object.keys(BUSINESS_KINDS) as [BusinessKind, ...BusinessKind[]], 'Choose the kind of business'),
    business_type_other: text(80).optional(),
    address: text(300),
  })
  .refine((b) => (b.business_type === 'other') === Boolean(b.business_type_other), { path: ['business_type_other'], message: 'Write what kind of business it is' });

export const startReviewRequest = z.strictObject({ version: z.number().int().positive() });
export const requestCorrectionRequest = z.strictObject({
  reason: z.string().trim().max(500),
  items: z
    .array(z.strictObject({ field: z.enum(CORRECTION_FIELDS), member_id: uuid.nullable().optional() }))
    .max(50),
  version: z.number().int().positive(),
});

// ---------- Verification ----------
export const VERIFICATION_TYPES = ['aadhaar', 'pan', 'voter_id', 'credit_bureau', 'bank_account', 'business_document'] as const;
export type VerificationType = (typeof VERIFICATION_TYPES)[number];
export const VERIFICATION_STATUSES = ['not_submitted', 'pending', 'processing', 'verified', 'failed', 'manual_review', 'rejected', 'expired'] as const;
export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];
/** Checks an admin decides by looking at the document (§8.6). The others go to a provider (§8.7). */
export const MANUAL_VERIFICATION_TYPES = ['aadhaar', 'voter_id', 'bank_account', 'business_document'] as const satisfies readonly VerificationType[];

export const verificationListQuery = z.strictObject({
  status: z.enum(VERIFICATION_STATUSES).optional(),
  type: z.enum(VERIFICATION_TYPES).optional(),
  branch_id: uuid.optional(),
  agent_id: uuid.optional(),
  customer_id: uuid.optional(),
  ...page,
});

export const verificationStartRequest = z.strictObject({
  customer_id: uuid,
  verification_type: z.enum(VERIFICATION_TYPES),
  subject_document_id: uuid.nullable().optional(),
  consent_id: uuid,
});

export const verificationReviewRequest = z.strictObject({
  decision: z.enum(['verified', 'rejected']),
  remarks: text(500),
  /** Aadhaar only: the last four digits from the card, when none are saved yet. Never the full number. */
  aadhaar_last4: z.string().regex(/^\d{4}$/, 'The last four digits only').optional(),
});

/** What an agent may see of a check (§8.8, §27.17 "Agents receive status only"). */
export const agentVerificationView = z.strictObject({
  id: uuid,
  customer_id: uuid,
  verification_type: z.enum(VERIFICATION_TYPES),
  status: z.enum(VERIFICATION_STATUSES),
});
export type AgentVerificationView = z.infer<typeof agentVerificationView>;
