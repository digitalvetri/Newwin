import { z } from 'zod';
import { phoneSchema } from './schemas.js';
import { CONSENT_METHODS, GENDERS, NO_AADHAAR, noAadhaar } from './customers.js';
import { pastDate } from './dates.js';

/**
 * Walk-ins (decision 0011): a person is verified before they become a customer. The agent records
 * the person and their consent, uploads the Aadhaar (photos or e-Aadhaar PDF), and sends it for
 * checking. Only a walk-in whose Aadhaar check is Verified can be registered as a customer.
 */

const uuid = z.uuid({ message: 'Enter a valid ID' });

export const WALK_IN_STATUSES = ['new', 'in_review', 'verified', 'rejected', 'converted'] as const;
export type WalkInStatus = (typeof WALK_IN_STATUSES)[number];

/** The parts an agent can upload. A PDF page is stored as a masked image; the PDF never is. */
export const AADHAAR_PARTS = ['front', 'back', 'pdf'] as const;
export type AadhaarPart = (typeof AADHAAR_PARTS)[number];

export const walkInConsent = z
  .strictObject({
    notice_version: z.string().trim().min(1).max(40),
    language: z.enum(['ta', 'en']),
    method: z.enum(CONSENT_METHODS),
    evidence_file_id: uuid.optional(),
  })
  .refine((v) => !['signature', 'thumb_impression'].includes(v.method) || Boolean(v.evidence_file_id), {
    message: 'Attach the signed or thumb-printed consent',
    path: ['evidence_file_id'],
  });

const addrText = (max: number) => z.string().trim().min(1).max(max).refine(noAadhaar, NO_AADHAAR).optional();
/** The address as printed on the Aadhaar, checked by the agent (decision 0012). Every part may be blank. */
export const walkInAddress = z.strictObject({
  door_number: addrText(30),
  street: addrText(120),
  area: addrText(120),
  village: addrText(120),
  city: addrText(80),
  district: addrText(80),
  state: addrText(80),
  pin_code: z.string().regex(/^[1-9]\d{5}$/, 'Six digits, not starting with 0').optional(),
  landmark: addrText(120),
});

const relative = z.string().trim().min(2, 'At least 2 characters').max(100, 'At most 100 characters').refine(noAadhaar, NO_AADHAAR).optional();

/** The digits a phone or laptop camera read from the QR. Held in memory only, never stored. */
const qrText = z.string().trim().min(20, 'This is not an Aadhaar QR').max(8000, 'This is not an Aadhaar QR');
export const aadhaarScanRequest = z.strictObject({ qr_text: qrText });
/** The typed mobile against the coded one in the QR; `check` is the sealed value the reading gave. */
export const mobileMatchRequest = z.strictObject({ check: z.string().min(20).max(1000), mobile: phoneSchema });

export const walkInCreateRequest = z
  .strictObject({
    /** Needed when no QR is sent; with a genuine QR everything it holds is taken from it. */
    full_name: z.string().trim().min(2, 'At least 2 characters').max(100, 'At most 100 characters').optional(),
    date_of_birth: pastDate.optional(),
    gender: z.enum(GENDERS).optional(),
    primary_mobile: phoneSchema,
    /** Only the branch (C-07). The center is chosen in Sales. */
    branch_id: uuid,
    /** Consent for Aadhaar verification (§8.2). No check starts without it. */
    consent: walkInConsent,
    /**
     * The loan-processing notice version, when the person also agreed to it at the walk-in. The same
     * language, method and evidence as the Aadhaar consent are recorded; it moves to the customer.
     */
    loan_processing_notice_version: z.string().trim().min(1).max(40).optional(),
    address: walkInAddress.optional(),
    /** From "S/O", "D/O" or "W/O" on the Aadhaar, checked by the agent (decision 0022). */
    father_name: relative,
    spouse_name: relative,
    /** A scan with the camera: the check is made in the same step, no picture is needed (C-04). */
    qr_text: qrText.optional(),
    photo_matches: z.boolean().default(false),
  })
  .superRefine((v, c) => {
    if (v.qr_text) return;
    if (!v.full_name) c.addIssue({ code: 'custom', message: 'Required', path: ['full_name'] });
    if (!v.date_of_birth) c.addIssue({ code: 'custom', message: 'Required', path: ['date_of_birth'] });
  });

/** Sending the Aadhaar for checking. The tick says the person in front of the agent is the one in the photo. */
export const walkInSubmitRequest = z.strictObject({ photo_matches: z.boolean().default(false) }).prefault({});

export const walkInListQuery = z.strictObject({
  status: z.enum(WALK_IN_STATUSES).optional(),
  branch_id: z.uuid().optional(),
  q: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const aadhaarUploadQuery = z.strictObject({
  part: z.enum(AADHAAR_PARTS),
});

export const walkInReviewRequest = z.strictObject({
  decision: z.enum(['accept', 'reject']),
  remarks: z.string().trim().min(5, 'Write at least 5 characters').max(500, 'At most 500 characters'),
  /** Typed by the admin from the card when the reader could not read them. Never the full number. */
  aadhaar_last4: z.string().regex(/^\d{4}$/, 'The last four digits only').optional(),
});

export const walkInConvertRequest = z.strictObject({
  /** Set after the agent has seen a "may already exist" warning and asks for a review. */
  duplicate_ack: z.boolean().default(false),
});

/** Reading the details printed on an Aadhaar side (decision 0012). Nothing is stored. */
export const aadhaarReadQuery = z.strictObject({ part: z.enum(AADHAAR_PARTS) });
