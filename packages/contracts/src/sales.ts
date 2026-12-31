import { z } from 'zod';
import { isoDate } from './customers.js';
import { moneyString } from './money.js';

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
export const GROUP_STATUSES = ['forming', 'active', 'inactive', 'dissolved'] as const;

export const groupListQuery = z.strictObject({
  branch_id: uuid.optional(),
  center_id: uuid.optional(),
  agent_id: uuid.optional(),
  status: z.enum(GROUP_STATUSES).optional(),
  q: z.string().trim().max(100).optional(),
  ...page,
});

export const groupCreateRequest = z.strictObject({
  name: text(100),
  branch_id: uuid,
  center_id: uuid,
  main_location: text(200),
  formed_on: notFuture,
  rc_no: z.string().trim().max(50).nullable().optional(),
  vc_no: z.string().trim().max(50).nullable().optional(),
  /** Admin only (§10.1 "Assigned field agent: defaults to the signed-in agent; admin can change it"). */
  agent_id: uuid.optional(),
});

export const groupPatchRequest = z.strictObject({
  version: z.number().int().positive(),
  name: text(100).optional(),
  main_location: text(200).optional(),
  formed_on: notFuture.optional(),
  rc_no: z.string().trim().max(50).nullable().optional(),
  vc_no: z.string().trim().max(50).nullable().optional(),
  photo_file_id: uuid.nullable().optional(),
  status: z.enum(GROUP_STATUSES).optional(),
});

export const groupMemberAddRequest = z.strictObject({ customer_id: uuid, joined_on: notFuture });
export const groupMemberLeaveRequest = z.strictObject({
  left_on: notFuture,
  reason: text(300),
  new_leader_member_id: uuid.nullable().optional(),
});
export const groupLeaderRequest = z.strictObject({ group_member_id: uuid });

// ---------- Applications ----------
export const LOAN_TYPES = ['group', 'individual', 'business'] as const;
export const APPLICATION_STATUSES = ['draft', 'submitted', 'verification_pending', 'verification_completed', 'under_review', 'correction_required', 'approved', 'rejected'] as const;
export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];

/** Items an admin can flag on a returned application (§15.4). Member items need member_id. */
export const APPLICATION_FIELDS = ['requested_total', 'tenure_weeks', 'purpose', 'members'] as const;
export const MEMBER_FIELDS = ['requested_amount', 'co_borrower', 'nominee', 'guarantor', 'income', 'address', 'documents', 'photo', 'personal'] as const;
export const CORRECTION_FIELDS = [...APPLICATION_FIELDS, ...MEMBER_FIELDS] as const;
export type CorrectionField = (typeof CORRECTION_FIELDS)[number];

export const applicationListQuery = z.strictObject({
  status: z.enum(APPLICATION_STATUSES).optional(),
  loan_type: z.enum(LOAN_TYPES).optional(),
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

export const applicationCreateRequest = z.strictObject({
  product_id: uuid,
  group_id: uuid.optional(),
  /** Individual loans: the borrower, which fixes the branch (an addition to §27.16, decision 0003). */
  customer_id: uuid.optional(),
  requested_total: moneyString.optional(),
  tenure_weeks: z.number().int().positive().optional(),
  purpose: text(300).optional(),
  /** Business loans: what the business is (C-14). */
  business: businessRequest.optional(),
  /** Admin only: the agent the application belongs to. */
  agent_id: uuid.optional(),
});

/** Exactly one of the two: the borrower of an individual loan or the group (decision 0009). */
export const responsibleAgentQuery = z
  .strictObject({ customer_id: uuid.optional(), group_id: uuid.optional() })
  .refine((q) => Boolean(q.customer_id) !== Boolean(q.group_id), { message: 'Give either customer_id or group_id' });

export const applicationPatchRequest = z.strictObject({
  version: z.number().int().positive(),
  requested_total: moneyString.optional(),
  tenure_weeks: z.number().int().positive().optional(),
  purpose: text(300).optional(),
});

export const applicationMembersRequest = z.strictObject({
  members: z
    .array(
      z.strictObject({
        customer_id: uuid,
        requested_amount: moneyString,
        nominee_id: uuid.nullable().optional(),
        guarantor_id: uuid.nullable().optional(),
      }),
    )
    .max(100),
});

export const applicationSubmitRequest = z.strictObject({ version: z.number().int().positive() });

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
