import { z } from 'zod';

/**
 * Request schemas for Slice 1 endpoints (§27.4 to §27.8, §27.28).
 * Every object is strict: unknown fields are refused (§29.2 "Input").
 */

const uuid = z.uuid({ message: 'Enter a valid ID' });
const name = z.string().trim().min(1, 'Required').max(120, 'At most 120 characters');
const reason = z.string().trim().min(3, 'Give a reason').max(500, 'At most 500 characters');
const code = z
  .string()
  .trim()
  .min(1, 'Required')
  .max(20, 'At most 20 characters')
  .regex(/^[A-Z0-9-]+$/, 'Use capital letters, digits and hyphens');

/** Indian mobile number, 10 digits starting 6 to 9. */
export const phoneSchema = z.string().regex(/^[6-9]\d{9}$/, 'Enter a 10-digit mobile number');
export const emailSchema = z.email('Enter a valid email').max(254);
export const passwordSchema = z
  .string()
  .min(12, 'Use at least 12 characters')
  .max(128, 'At most 128 characters');

// ---------- Auth (§27.4) ----------
export const loginRequest = z.strictObject({
  identifier: z.string().trim().min(1, 'Required').max(254),
  password: z.string().min(1, 'Required').max(128),
});
export const passwordChangeRequest = z.strictObject({
  current_password: z.string().min(1).max(128),
  new_password: passwordSchema,
});
export const passwordResetRequestRequest = z.strictObject({
  identifier: z.string().trim().min(1).max(254),
});
export const passwordResetRequest = z.strictObject({
  token: z.string().min(20).max(200),
  new_password: passwordSchema,
});

// ---------- Users (§27.5) ----------
export const userCreateRequest = z.strictObject({
  full_name: name,
  phone: phoneSchema,
  email: emailSchema.optional(),
  role_ids: z.array(uuid).length(1, 'Choose one role'),
  /** Needed for a Branch Manager or Credit Manager, and only for them. */
  branch_id: uuid.nullable().optional(),
});
export const userPatchRequest = z.strictObject({
  full_name: name.optional(),
  email: emailSchema.nullable().optional(),
  role_ids: z.array(uuid).length(1, 'Choose one role').optional(),
  branch_id: uuid.nullable().optional(),
});
/** A temporary role while someone is on leave; both days are included. */
export const roleCoverRequest = z
  .strictObject({ role_id: uuid, branch_id: uuid.nullable().optional(), from_date: z.iso.date('Choose a date'), to_date: z.iso.date('Choose a date'), reason })
  .refine((x) => x.to_date >= x.from_date, { path: ['to_date'], message: 'Must be on or after the first day' });
export const roleCoverEndRequest = z.strictObject({ reason });
export const deactivateRequest = z.strictObject({ reason });

// ---------- Branches and centers (§27.6, §27.7) ----------
export const branchCreateRequest = z.strictObject({
  organization_id: uuid,
  code,
  name,
  city: name,
  district: name.optional(),
  address: z.string().trim().max(500).optional(),
  phone: phoneSchema.optional(),
});
export const branchPatchRequest = z.strictObject({
  name: name.optional(),
  city: name.optional(),
  district: name.nullable().optional(),
  address: z.string().trim().max(500).nullable().optional(),
  phone: phoneSchema.nullable().optional(),
  status: z.enum(['active', 'inactive']).optional(),
});
const meetingTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM, 24-hour');
export const centerCreateRequest = z.strictObject({
  branch_id: uuid,
  code,
  name,
  meeting_place: z.string().trim().max(200).optional(),
  meeting_weekday: z.number().int().min(1, 'Weekday 1 to 7').max(7, 'Weekday 1 to 7').optional(),
  meeting_time: meetingTime.optional(),
});
export const centerPatchRequest = z.strictObject({
  name: name.optional(),
  meeting_place: z.string().trim().max(200).nullable().optional(),
  meeting_weekday: z.number().int().min(1).max(7).nullable().optional(),
  meeting_time: meetingTime.nullable().optional(),
  status: z.enum(['active', 'inactive']).optional(),
});

// ---------- Agents and assignments (§27.8) ----------
export const agentCreateRequest = z.strictObject({
  full_name: name,
  phone: phoneSchema,
  email: emailSchema.optional(),
  agent_code: code,
  branch_id: uuid,
  joined_on: z.iso.date().optional(),
});
export const agentPatchRequest = z.strictObject({
  full_name: name.optional(),
  branch_id: uuid.optional(),
  email: emailSchema.nullable().optional(),
});
export const agentDeactivateRequest = z.strictObject({
  reason,
  force_block: z.boolean().default(false),
});
export const assignmentTarget = z.strictObject({
  type: z.enum(['center', 'group', 'customer']),
  id: uuid,
});
export const assignmentCreateRequest = z.strictObject({
  agent_id: uuid,
  targets: z.array(assignmentTarget).min(1, 'Choose at least one').max(200, 'Up to 200 at once'),
  move_collections: z.boolean().default(false),
  /** A move: this agent's own assignments to the targets end (centers are otherwise shared, §21.2, E8). */
  from_agent_id: uuid.optional(),
  reason,
});

// ---------- Settings, organization, holidays (§27.28) ----------
export const settingPutRequest = z.strictObject({
  value: z.unknown(),
  is_confirmed: z.boolean(),
  reason,
});
export const organizationPatchRequest = z.strictObject({
  legal_name: name.optional(),
  display_name: name.optional(),
  entity_type: z
    .enum(['unconfirmed', 'nbfc_mfi', 'nbfc_other', 'section_8', 'trust', 'society', 'partnership', 'other'])
    .optional(),
  is_lender: z.boolean().optional(),
  rbi_registration_no: z.string().trim().max(50).nullable().optional(),
  tn_mle_registration_no: z.string().trim().max(50).nullable().optional(),
  tn_mle_valid_until: z.iso.date().nullable().optional(),
  reason: reason.optional(),
});

// ---------- Lists ----------
export const listQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().max(200).optional(),
});

export type LoginRequest = z.infer<typeof loginRequest>;
export type AssignmentCreateRequest = z.infer<typeof assignmentCreateRequest>;
