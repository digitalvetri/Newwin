import { z } from 'zod';
import { isoDate, pastDate } from './dates.js';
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
/** 12 digits in a box for words: refused before the database refuses them (rule 5). */
export const noAadhaar = (v: string | null | undefined) => !v || !/\d{4} ?\d{4} ?\d{4}/.test(v);
export const NO_AADHAAR = 'Do not type an Aadhaar number here';
/** A long number in a box for words: one in ten of other 12-digit numbers looks the same. */
export const LIKE_AADHAAR = 'This looks like an Aadhaar number, which is never kept. A payment reference or an account number has a box of its own';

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
  /** Ready for loan, or something still missing (C-08). */
  ready: z.enum(['yes', 'no']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().max(200).optional(),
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
    extra_mobiles: z.array(phoneSchema).max(5, 'At most 5 more numbers').optional(),
    email: emailSchema.nullable().optional(),
    photo_file_id: uuid.nullable().optional(),
    /** Deactivate or activate again (F-20). Not while the customer has a loan or one being decided. */
    status: z.enum(['active', 'inactive']).optional(),
    /** Needed to change anything that came from a checked Aadhaar QR (C-04). Goes to the audit log. */
    correction_reason: z.string().trim().min(5, 'Write why, at least 5 characters').max(300).optional(),
  })
  .refine((v) => Object.keys(v).some((k) => k !== 'version' && k !== 'correction_reason'), { message: 'Change at least one field', path: ['version'] });

const place = (max: number) => optionalText(max).refine(noAadhaar, NO_AADHAAR);
export const OWNERSHIP = ['self_owned', 'rented', 'parental'] as const;
const addressParts = {
  door_number: place(30),
  street: place(120),
  area: place(120),
  village: place(120),
  city: text(80).refine(noAadhaar, NO_AADHAAR),
  district: place(80),
  state: text(80).refine(noAadhaar, NO_AADHAAR),
  pin_code: z.string().regex(/^[1-9]\d{5}$/, 'Six digits, not starting with 0'),
  landmark: place(120),
};
const lives = { residence_years: z.number().min(0).max(99.9).multipleOf(0.1), ownership_status: z.enum(OWNERSHIP) };
const streetOrArea = (v: { street?: string | undefined; area?: string | undefined }) => Boolean(v.street || v.area);
const STREET = { message: 'Enter the street or the area', path: ['street'] };

/** Where the person lives now: the Aadhaar address by one tick, or typed (C-08 part 3). */
export const addressPutRequest = z.discriminatedUnion('same_as_aadhaar', [
  z.strictObject({ same_as_aadhaar: z.literal(true), ...lives }),
  z.strictObject({ same_as_aadhaar: z.literal(false), ...addressParts, ...lives }).refine(streetOrArea, STREET),
]);
/** The address on the card, typed only when it did not come from the QR. */
export const aadhaarAddressRequest = z.strictObject({ ...addressParts, correction_reason: z.string().trim().min(5, 'Write why, at least 5 characters').max(300).optional() }).refine(streetOrArea, STREET);

/** Pin this house (C-08). The consent is sent when the person agrees on the same screen. */
export const housePinRequest = z.strictObject({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  accuracy_m: z.number().min(0).max(100000).nullable(),
  moved_by_hand: z.boolean().default(false),
  consent: z.strictObject({ notice_version: z.string().trim().min(1).max(40), language: z.enum(['ta', 'en']) }).optional(),
});
/** Above this the page asks to try again. */
export const PIN_GOOD_METRES = 50;

/** Moving a customer to another branch: Admin only, with a reason (C-07). */
export const branchMoveRequest = z.strictObject({ branch_id: uuid, center_id: uuid.nullable().default(null), reason: z.string().trim().min(5, 'Write why, at least 5 characters').max(300) });

export const MAP_STATES = ['paid', 'not_paid', 'overdue', 'nothing_due'] as const;
export const customerMapQuery = z.strictObject({ branch_id: uuid.optional(), center_id: uuid.optional(), agent_id: uuid.optional(), state: z.enum(MAP_STATES).optional() });

export const ID_TYPES = ['aadhaar'] as const;
/** The last four digits only, when no QR gave them. Every other ID goes through the ID card page. */
export const identifierPutRequest = z.strictObject({
  id_type: z.enum(ID_TYPES),
  value: z.string().trim().min(1, 'Required').max(30),
});

export const ASSET_TYPES = ['fridge', 'washing_machine', 'air_cooler', 'television', 'gas_cylinder', 'two_wheeler', 'auto_tempo', 'other_four_wheeler', 'land', 'shop', 'other_property'] as const;
/** A month's income: twelve of them must still fit the money columns. */
const monthIncome = moneyString.refine((v) => v.length <= 13, 'This amount is too large');
const familyRow = z.strictObject({
  full_name: text(100),
  age: z.number().int().min(0).max(120).nullable().optional(),
  relationship: text(60),
  is_earning: z.boolean().default(false),
  work_place: optionalText(120),
  monthly_income: monthIncome.nullable().optional(),
});
/**
 * Family and income in one save (C-08 part 4). The family rows are everybody except the customer:
 * family size and earners are counted by the server, and the year's income is twelve times the month's.
 */
export const familyIncomeRequest = z
  .strictObject({
    area_type: z.enum(['urban', 'rural']),
    family: z.array(familyRow).max(30),
    customer_monthly_income: monthIncome,
    household_monthly_income: monthIncome,
    other_income_sources: optionalText(300),
    /** The newest income record when the form was opened (null: none). Another one now means that somebody else saved meanwhile. */
    based_on: uuid.nullable().optional(),
    /** Neither is chosen in advance. */
    has_existing_loans: z.boolean({ message: 'Choose Yes or No' }),
    existing_loans: z.array(z.strictObject({ lender: text(100), loan_amount: moneyString, instalment: moneyString })).max(20),
    housing: z.strictObject({ pucca_tile_flooring: z.boolean(), pucca_cement_flooring: z.boolean(), patra_roof_wall: z.boolean(), pucca_with_slab: z.boolean() }).partial().optional(),
    assets: z.array(z.strictObject({ asset_type: z.enum(ASSET_TYPES), size_sqft: z.number().positive().max(1e9).optional(), description: optionalText(200) })).max(ASSET_TYPES.length).optional(),
  })
  .superRefine((v, c) => {
    v.family.forEach((f, i) => {
      if (f.is_earning && !f.work_place) c.addIssue({ code: 'custom', message: 'Where do they work?', path: ['family', i, 'work_place'] });
      if (f.is_earning && !f.monthly_income) c.addIssue({ code: 'custom', message: 'How much do they earn a month?', path: ['family', i, 'monthly_income'] });
    });
    if (v.has_existing_loans !== v.existing_loans.length > 0) c.addIssue({ code: 'custom', message: v.has_existing_loans ? 'Add each loan' : 'Choose Yes to add loans', path: ['existing_loans'] });
    if (v.assets && new Set(v.assets.map((a) => a.asset_type)).size !== v.assets.length) c.addIssue({ code: 'custom', message: 'List each asset once', path: ['assets'] });
  });

/**
 * Co-borrower (C-08 part 5): shares the duty to repay. The photo ID and the signature can follow
 * later, but a loan cannot be sent for approval without them.
 */
export const coBorrowerRequest = z
  .strictObject({
    full_name: z.string().trim().min(2, 'At least 2 characters').max(100, 'At most 100 characters'),
    relationship: text(60),
    age: z.number().int().min(18, 'A co-borrower must be 18 or older').max(120),
    phone: phoneSchema,
    agreed: z.literal(true, { message: 'The co-borrower must agree to repay together' }),
    id_type: z.enum(['aadhaar', 'pan', 'voter_id', 'driving_licence', 'ration_card', 'passport']).nullable().default(null),
    id_file_id: uuid.nullable().default(null),
    signature_file_id: uuid.nullable().default(null),
    is_nominee: z.boolean(),
    /** When the nominee is somebody else. Optional: it can be added later. */
    nominee: z.strictObject({ full_name: text(100), relationship: text(60), age: z.number().int().min(0).max(120), phone: phoneSchema.optional() }).optional(),
  })
  .refine((v) => (v.id_type === null) === (v.id_file_id === null), { message: 'Choose the kind of ID and add its photo', path: ['id_file_id'] })
  .refine((v) => !(v.is_nominee && v.nominee), { message: 'Take off the tick first', path: ['nominee'] });

export const panNumber = z.string().trim().toUpperCase().pipe(z.string().regex(/^[A-Z]{5}\d{4}[A-Z]$/, 'Enter a 10-character PAN like ABCDE1234F'));

// ---------- Second ID, credit, bank statement (C-05) ----------
export const SECOND_ID_TYPES = ['pan', 'voter_id', 'driving_licence', 'ration_card', 'passport'] as const;
export type SecondIdType = (typeof SECOND_ID_TYPES)[number];
export const SECOND_ID_NAMES: Readonly<Record<SecondIdType | 'aadhaar', string>> = { pan: 'PAN', voter_id: 'Voter ID', driving_licence: 'Driving licence', ration_card: 'Ration card', passport: 'Passport', aadhaar: 'Aadhaar' };
/** The boxes each card has. Everything except the number may be left empty when the card does not show it. */
export const SECOND_ID_BOXES: Readonly<Record<SecondIdType, readonly ('name_on_card' | 'relative_name' | 'date_of_birth' | 'age_on_card' | 'address' | 'valid_until' | 'family')[]>> = {
  pan: ['name_on_card', 'relative_name', 'date_of_birth'],
  voter_id: ['name_on_card', 'relative_name', 'date_of_birth', 'age_on_card', 'address'],
  driving_licence: ['name_on_card', 'date_of_birth', 'address', 'valid_until'],
  ration_card: ['name_on_card', 'family', 'address'],
  passport: ['name_on_card', 'date_of_birth', 'valid_until'],
};
/** The photo is uploaded first, then its words are read. */
export const idCardReadRequest = z.strictObject({ id_type: z.enum(SECOND_ID_TYPES), file_id: uuid });
export const idCardRequest = z
  .strictObject({
    id_type: z.enum(SECOND_ID_TYPES),
    number: z.string().trim().toUpperCase().min(1, 'Required').max(30),
    name_on_card: optionalText(100),
    relative_name: optionalText(100),
    date_of_birth: pastDate.nullable().optional(),
    age_on_card: z.number().int().min(0).max(120).nullable().optional(),
    address: optionalText(400).refine(noAadhaar, NO_AADHAAR),
    valid_until: isoDate.nullable().optional(),
    family: z.array(z.strictObject({ full_name: text(100).refine(noAadhaar, NO_AADHAAR), relationship: optionalText(60).refine(noAadhaar, NO_AADHAAR), age: z.number().int().min(0).max(120).nullable().optional() })).max(30).default([]),
    /** The photo of the card, uploaded first. */
    file_id: uuid.nullable().default(null),
    read_from_photo: z.boolean().default(false),
  })
  .refine((v) => (v.id_type !== 'driving_licence' && v.id_type !== 'passport') || Boolean(v.valid_until), { message: 'Type the date until which it is valid', path: ['valid_until'] });

/**
 * One press, one paid call. The screen makes the key when the button is pressed: the same key again
 * (a double press, a retry) gives the first answer and pays nothing.
 */
export const creditPullRequest = z.strictObject({
  request_key: uuid,
  /** Buy a new report although one of the last 30 days is there. Asked on the screen first. */
  buy_new: z.boolean().default(false),
  consent: z.strictObject({ notice_version: z.string().trim().min(1).max(40), language: z.enum(['ta', 'en']) }).optional(),
});
export const CREDIT_REPORT_FREE_DAYS = 30;

export const statementReviewRequest = z.strictObject({ remarks: z.string().trim().min(5, 'Write what you found, at least 5 characters').max(500) });
export const REPAYMENT_RESULTS = { fine: 'Looks fine', check: 'Check carefully', high: 'High risk' } as const;
export type RepaymentResult = keyof typeof REPAYMENT_RESULTS;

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
export const DOCUMENT_TYPES = ['aadhaar_front', 'aadhaar_back', 'pan', 'voter_id_front', 'voter_id_back', 'driving_licence', 'ration_card', 'passport', 'other'] as const;
export const documentAttachRequest = z
  .strictObject({ document_type: z.enum(DOCUMENT_TYPES), file_id: uuid, name: z.string().trim().min(1).max(80).refine(noAadhaar, NO_AADHAAR).optional() })
  .refine((v) => v.document_type !== 'other' || Boolean(v.name), { message: 'Say what the document is', path: ['name'] });
export const documentListQuery = z.strictObject({ include_old: z.enum(['true', 'false']).default('false') });
export const viewLinkRequest = z.strictObject({ purpose: z.string().trim().min(3, 'Say why you are opening this file').max(200) });
