import { z } from 'zod';
import { isoDate } from './dates.js';
import { emailSchema, phoneSchema } from './schemas.js';

/** Company details (NEWWIN_FINAL C-10). Nothing is filled in by the app; the Admin types it. */
export const ENTITY_TYPES = {
  company: 'Company', nbfc_mfi: 'NBFC-MFI', nbfc_other: 'NBFC', section_8: 'Section 8 company', society: 'Society', trust: 'Trust', partnership: 'Partnership', proprietorship: 'Proprietorship', other: 'Other',
} as const;
export type EntityType = keyof typeof ENTITY_TYPES;
/** Bodies registered under the Companies Act: their number is a CIN with a fixed shape. */
export const CIN_TYPES: readonly EntityType[] = ['company', 'nbfc_mfi', 'nbfc_other', 'section_8'];

const required = (label: string, max: number) => z.string().trim().min(1, `Fill in the ${label}`).max(max, `At most ${max} characters`);
const text = (max: number) => z.string().trim().max(max, `At most ${max} characters`).nullable().default(null).transform((v) => v || null);
const day = isoDate.nullable().default(null);
const file = z.uuid().nullable().default(null);
const shaped = (re: RegExp, say: string) => z.string().trim().toUpperCase().refine((v) => v === '' || re.test(v), say).nullable().default(null).transform((v) => v || null);
const optional = <T extends z.ZodType<string>>(s: T) => z.union([s, z.literal('')]).nullable().default(null).transform((v) => v || null);

export const CIN_RE = /^[LU]\d{5}[A-Z]{2}\d{4}[A-Z]{3}\d{6}$/;

export const companyRequest = z
  .strictObject({
    display_name: required('display name', 120),
    legal_name: required('legal name', 200),
    entity_type: z.enum(Object.keys(ENTITY_TYPES) as [EntityType, ...EntityType[]], 'Choose the entity type'),
    registration_no: text(50),
    registered_on: day,
    rbi_registration_no: text(50),
    rbi_registered_on: day,
    rbi_file_id: file,
    tn_mle_registration_no: text(50),
    tn_mle_registered_on: day,
    tn_mle_valid_until: day,
    tn_mle_file_id: file,
    other_licence_name: text(100),
    other_licence_no: text(50),
    other_licence_valid_until: day,
    other_licence_file_id: file,
    registered_address: required('registered address', 500),
    office_address: text(500),
    phone: z.string().trim().regex(/^(\+91[ -]?)?\d[\d -]{6,14}$/, 'Enter a phone number, for example 9876543210 or 0422 1234567'),
    whatsapp: optional(phoneSchema),
    email: optional(emailSchema),
    website: optional(z.string().trim().max(200).regex(/^(https?:\/\/)?[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i, 'Enter a web address such as www.example.in')),
    grievance_name: required('name of the grievance officer', 120),
    grievance_phone: z.string().trim().regex(/^(\+91[ -]?)?\d[\d -]{6,14}$/, 'Enter a phone number'),
    grievance_email: optional(emailSchema),
    gst_no: shaped(/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, 'A GST number has 15 characters, for example 33ABCDE1234F1Z5'),
    pan_no: shaped(/^[A-Z]{5}\d{4}[A-Z]$/, 'A PAN has 5 letters, 4 digits and 1 letter'),
    logo_file_id: file,
    receipt_note: text(160),
    payment_qr_file_id: file,
  })
  .superRefine((b, ctx) => {
    if (b.registration_no && CIN_TYPES.includes(b.entity_type) && !CIN_RE.test(b.registration_no.toUpperCase())) ctx.addIssue({ code: 'custom', path: ['registration_no'], message: 'A CIN has 21 characters, for example U65990TN2015PTC123456' });
    if (b.gst_no && b.pan_no && b.gst_no.slice(2, 12) !== b.pan_no) ctx.addIssue({ code: 'custom', path: ['gst_no'], message: 'The GST number does not hold the PAN below. Check both' });
  });
export type CompanyRequest = z.infer<typeof companyRequest>;
export type CompanyField = keyof CompanyRequest;

/** Days before a licence ends when the Admin is reminded. */
export const LICENCE_REMINDER_DAYS = [60, 30, 7] as const;
