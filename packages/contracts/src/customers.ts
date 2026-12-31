import { z } from 'zod';
import { moneyString } from './money.js';
import { phoneSchema, emailSchema } from './schemas.js';

/**
 * Slice 3 request schemas: customers (§9.3, §27.9), consents (§8.2, §27.10) and files (§27.11).
 * Every object is strict: unknown fields are refused (§29.2 "Input"). Field rules follow the §9.3
 * table; which fields are needed to submit an application is decided later per product (Q-55).
 */

const uuid = z.uuid({ message: 'Enter a valid ID' });
const text = (max: number) => z.string().trim().min(1, 'Required').max(max, `At most ${max} characters`);
const optionalText = (max: number) => z.string().trim().max(max, `At most ${max} characters`).optional();
const nullableText = (max: number) => z.string().trim().max(max, `At most ${max} characters`).nullable().optional();
export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v), 'Enter a real date');
const pastDate = isoDate.refine((v) => v < new Date().toISOString().slice(0, 10), 'Must be in the past');

export const GENDERS = ['female', 'male', 'other', 'undisclosed'] as const;
export const MARITAL_STATUSES = ['married', 'divorced', 'widow', 'single'] as const;
export const CUSTOMER_STATUSES = ['active', 'inactive', 'deceased', 'merged'] as const;

// ---------- Customers (§27.9) ----------
export const customerListQuery = z.strictObject({
  q: z.string().trim().max(100).optional(),
  branch_id: uuid.optional(),
  center_id: uuid.optional(),
  agent_id: uuid.optional(),
  status: z.enum(CUSTOMER_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().max(200).optional(),
});

/** The fields needed to save a draft customer (§9.3 "D"). */
export const customerCreateRequest = z.strictObject({
  full_name: z.string().trim().min(2, 'At least 2 characters').max(100, 'At most 100 characters'),
  full_name_ta: optionalText(100),
  date_of_birth: pastDate,
  primary_mobile: phoneSchema,
  branch_id: uuid,
  center_id: uuid,
  /** Set after the agent has seen a "may already exist" warning and asks for a review. */
  duplicate_ack: z.boolean().default(false),
});

export const customerPatchRequest = z
  .strictObject({
    version: z.number().int().positive(),
    full_name: z.string().trim().min(2).max(100).optional(),
    full_name_ta: nullableText(100),
    date_of_birth: pastDate.optional(),
    gender: z.enum(GENDERS).optional(),
    marital_status: z.enum(MARITAL_STATUSES).optional(),
    father_name: nullableText(100),
    father_dob: pastDate.nullable().optional(),
    spouse_name: nullableText(100),
    spouse_dob: pastDate.nullable().optional(),
    occupation: nullableText(100),
    education: nullableText(100),
    primary_mobile: phoneSchema.optional(),
    alternate_mobile: phoneSchema.nullable().optional(),
    email: emailSchema.nullable().optional(),
    photo_file_id: uuid.nullable().optional(),
    /** Deactivate or activate again (F-20). Not while the customer has a loan or one being decided. */
    status: z.enum(['active', 'inactive']).optional(),
  })
  .refine((v) => Object.keys(v).length > 1, { message: 'Change at least one field', path: ['version'] });

export const OWNERSHIP = ['self_owned', 'rented', 'parental'] as const;
export const addressPutRequest = z
  .strictObject({
    address_type: z.enum(['present', 'permanent']).default('present'),
    door_number: optionalText(30),
    street: optionalText(120),
    area: optionalText(120),
    village: optionalText(120),
    city: text(80),
    district: optionalText(80),
    state: text(80),
    pin_code: z.string().regex(/^[1-9]\d{5}$/, 'Six digits, not starting with 0'),
    landmark: optionalText(120),
    residence_years: z.number().min(0).max(99.9).multipleOf(0.1),
    ownership_status: z.enum(OWNERSHIP),
    gps: z
      .strictObject({
        latitude: z.number().min(-90).max(90),
        longitude: z.number().min(-180).max(180),
        accuracy_m: z.number().min(0).max(100000),
        consent_id: uuid,
      })
      .optional(),
  })
  .refine((v) => Boolean(v.street || v.area), { message: 'Enter the street or the area', path: ['street'] });

export const ID_TYPES = ['aadhaar', 'pan', 'voter_id'] as const;
/** Checked further by the server: PAN format, and for Aadhaar the last four digits only. */
export const identifierPutRequest = z.strictObject({
  id_type: z.enum(ID_TYPES),
  value: z.string().trim().min(1, 'Required').max(30),
});

export const ASSET_TYPES = ['fridge', 'washing_machine', 'air_cooler', 'television', 'gas_cylinder', 'two_wheeler', 'auto_tempo', 'other_four_wheeler', 'land', 'shop', 'other_property'] as const;
export const householdPutRequest = z
  .strictObject({
    family: z
      .array(
        z.strictObject({
          serial_no: z.number().int().min(1).max(99),
          full_name: text(100),
          age: z.number().int().min(0).max(120).nullable().optional(),
          relationship: text(60),
          education: optionalText(100),
          occupation: optionalText(100),
          is_earning: z.boolean().default(false),
        }),
      )
      .max(30),
    housing: z.strictObject({
      pucca_tile_flooring: z.boolean().default(false),
      pucca_cement_flooring: z.boolean().default(false),
      patra_roof_wall: z.boolean().default(false),
      pucca_with_slab: z.boolean().default(false),
      toilet_available: z.boolean().nullable().default(null),
    }),
    assets: z
      .array(z.strictObject({ asset_type: z.enum(ASSET_TYPES), size_sqft: z.number().positive().max(1e9).optional(), description: optionalText(200) }))
      .max(ASSET_TYPES.length),
  })
  .refine((v) => new Set(v.family.map((f) => f.serial_no)).size === v.family.length, { message: 'Serial numbers must be unique', path: ['family'] })
  .refine((v) => new Set(v.assets.map((a) => a.asset_type)).size === v.assets.length, { message: 'List each asset once', path: ['assets'] });

export const incomeAssessmentRequest = z
  .strictObject({
    area_type: z.enum(['rural', 'urban']),
    family_size: z.number().int().min(1).max(50),
    earning_members: z.number().int().min(0).max(50),
    dependent_members: z.number().int().min(0).max(50),
    customer_monthly_income: moneyString,
    household_annual_income: moneyString,
    other_income_sources: optionalText(300),
    existing_loans: z.array(z.strictObject({ lender: text(100), outstanding: moneyString, instalment: moneyString })).max(20),
    /** "None" must be chosen explicitly (§9.3). */
    no_existing_loans: z.boolean(),
    existing_monthly_obligations: moneyString,
    evidence_notes: optionalText(500),
  })
  .refine((v) => v.earning_members + v.dependent_members === v.family_size, { message: 'Earning plus dependent members must equal the family size', path: ['family_size'] })
  .refine((v) => v.no_existing_loans === (v.existing_loans.length === 0), { message: 'List the existing loans, or choose "None"', path: ['existing_loans'] });

export const nomineeRequest = z.strictObject({
  full_name: text(100),
  relationship: text(60),
  age: z.number().int().min(0).max(120),
  phone: phoneSchema.optional(),
  address: optionalText(300),
});

export const panNumber = z.string().trim().toUpperCase().pipe(z.string().regex(/^[A-Z]{5}\d{4}[A-Z]$/, 'Enter a 10-character PAN like ABCDE1234F'));

/**
 * A credit report pull (§8.8). The consent is sent when the person agrees on the same screen; without
 * it the server needs a credit-bureau consent already on record.
 */
export const creditPullRequest = z.strictObject({
  consent: z.strictObject({ notice_version: z.string().trim().min(1).max(40), language: z.enum(['ta', 'en']) }).optional(),
}).prefault({});

/** Admin enters what they read on the PAN card; server compares against the Aadhaar-sourced record. */
export const panCaptureRequest = z.strictObject({
  pan_number: panNumber,
  name_on_pan: text(100),
  date_of_birth_on_pan: pastDate,
  father_name_on_pan: optionalText(100),
});

export type PanMatchVerdict = 'match' | 'review_needed' | 'mismatch';

export const GUARANTOR_RELATIONSHIPS = ['husband', 'son', 'daughter', 'other'] as const;
export const guarantorRequest = z
  .strictObject({
    full_name: text(100),
    date_of_birth: pastDate.optional(),
    relationship: z.enum(GUARANTOR_RELATIONSHIPS),
    relationship_other: optionalText(60),
    phone: phoneSchema.optional(),
    address: optionalText(300),
    document_file_id: uuid.optional(),
  })
  .refine((v) => v.relationship !== 'other' || Boolean(v.relationship_other), { message: 'Describe the relationship', path: ['relationship_other'] });

export const bankAccountRequest = z.strictObject({
  account_holder_name: text(100),
  account_number: z.string().regex(/^\d{9,18}$/, 'Enter 9 to 18 digits'),
  bank_name: text(100),
  branch_address: optionalText(300),
  ifsc: z.string().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'Enter an IFSC such as ABCD0123456'),
  is_primary: z.boolean().default(false),
});

// ---------- Consents (§8.2, §27.10) ----------
export const CONSENT_PURPOSES = ['loan_processing', 'aadhaar_verification', 'pan_verification', 'credit_bureau', 'location_capture', 'demographics', 'communications', 'third_party_sharing'] as const;
export type ConsentPurpose = (typeof CONSENT_PURPOSES)[number];
export const CONSENT_METHODS = ['signature', 'thumb_impression', 'otp', 'in_app'] as const;
export const consentRequest = z
  .strictObject({
    customer_id: uuid,
    purpose: z.enum(CONSENT_PURPOSES),
    notice_version: text(40),
    language: z.enum(['ta', 'en']),
    method: z.enum(CONSENT_METHODS),
    evidence_file_id: uuid.optional(),
  })
  .refine((v) => !['signature', 'thumb_impression'].includes(v.method) || Boolean(v.evidence_file_id), {
    message: 'Attach the signed or thumb-printed image',
    path: ['evidence_file_id'],
  });
export const consentWithdrawRequest = z.strictObject({ reason: z.string().trim().min(3, 'Give a reason').max(500) });

// ---------- Files (§27.11) ----------
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
export const UPLOAD_MIME_TYPES = ['image/jpeg', 'image/png', 'application/pdf'] as const;
export const UPLOAD_CLASSIFICATIONS = ['identity', 'photo', 'signed_document', 'financial', 'general'] as const;
/** Type and size are checked by the server so it can answer 415 and 413 as §27.11 lists. */
export const uploadUrlRequest = z.strictObject({
  file_name: text(200),
  mime_type: z.string().trim().min(1).max(100),
  size_bytes: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  classification: z.enum(UPLOAD_CLASSIFICATIONS),
});
export const DOCUMENT_TYPES = ['aadhaar_front', 'aadhaar_back', 'pan', 'voter_id_front', 'voter_id_back', 'other'] as const;
export const documentAttachRequest = z.strictObject({ document_type: z.enum(DOCUMENT_TYPES), file_id: uuid });
export const documentListQuery = z.strictObject({ include_old: z.enum(['true', 'false']).default('false') });
export const viewLinkRequest = z.strictObject({ purpose: z.string().trim().min(3, 'Say why you are opening this file').max(200) });
