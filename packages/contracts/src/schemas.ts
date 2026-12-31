import { z } from 'zod';
import { TICK_KEYS } from './permissions.js';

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
  .toUpperCase()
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
});
const pastDate = z.iso.date('Choose a date');
/** What a person may change about themselves (C-16). */
const ownDetails = {
  email: emailSchema.nullable().optional(),
  address: z.string().trim().max(500).nullable().optional(),
  date_of_birth: pastDate.nullable().optional(),
  emergency_contact_name: name.nullable().optional(),
  emergency_contact_phone: phoneSchema.nullable().optional(),
  photo_file_id: uuid.nullable().optional(),
};
export const ownDetailsRequest = z.strictObject({ ...ownDetails, full_name: name.optional() });
export const userPatchRequest = z.strictObject({
  ...ownDetails,
  full_name: name.optional(),
  phone: phoneSchema.optional(),
  joining_date: pastDate.nullable().optional(),
  role_ids: z.array(uuid).length(1, 'Choose one role').optional(),
});
/** A role made of ticks (C-12). */
export const roleRequest = z.strictObject({
  name,
  ticks: z.array(z.string().refine((k) => TICK_KEYS.includes(k), 'Unknown right')).min(1, 'Tick at least one page').max(TICK_KEYS.length),
  sees_all: z.boolean(),
});
export const stopLoginRequest = z.strictObject({ reason, take_over_id: uuid.optional() });
/** A temporary role while someone is on leave; both days are included. */
export const roleCoverRequest = z
  .strictObject({ role_id: uuid, from_date: z.iso.date('Choose a date'), to_date: z.iso.date('Choose a date'), reason })
  .refine((x) => x.to_date >= x.from_date, { path: ['to_date'], message: 'Must be on or after the first day' });
export const roleCoverEndRequest = z.strictObject({ reason });

// ---------- Branches and centers (§27.6, §27.7) ----------
const branchFields = {
  city: name.nullable().optional(),
  district: name.nullable().optional(),
  address: z.string().trim().max(500, 'At most 500 characters').nullable().optional(),
  phone: phoneSchema.nullable().optional(),
};
export const branchCreateRequest = z.strictObject({ code, name, ...branchFields });
export const branchPatchRequest = z.strictObject({ code: code.optional(), name: name.optional(), ...branchFields, status: z.enum(['active', 'inactive']).optional() });
const meetingTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM, 24-hour');
/** The exact place where a center meets, from the phone or a moved pin (C-18). */
const centerPlace = z.strictObject({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  accuracy_m: z.number().min(0).max(100_000).nullable().default(null),
  address: z.string().trim().max(500).nullable().default(null),
});
const centerFields = {
  meeting_place: z.string().trim().max(200).nullable().optional(),
  /** The first meeting. Its weekday becomes the meeting day. */
  first_meeting_on: z.iso.date('Choose a date').nullable().optional(),
  meeting_weekday: z.number().int().min(1, 'Weekday 1 to 7').max(7, 'Weekday 1 to 7').nullable().optional(),
  meeting_time: meetingTime.nullable().optional(),
  /** The Field Executive of the center and of all its customers (C-15). */
  agent_id: uuid.nullable().optional(),
  location: centerPlace.nullable().optional(),
};
/** Without a code the app gives the next one, such as CEN-0005. */
export const centerCreateRequest = z.strictObject({ branch_id: uuid, code: code.optional(), name, ...centerFields });
export const centerPatchRequest = z.strictObject({ name: name.optional(), ...centerFields, status: z.enum(['active', 'inactive']).optional() });

// ---------- Agents and assignments (§27.8) ----------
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
// ---------- Lists ----------
export const listQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().max(200).optional(),
});

export type LoginRequest = z.infer<typeof loginRequest>;
export type AssignmentCreateRequest = z.infer<typeof assignmentCreateRequest>;
