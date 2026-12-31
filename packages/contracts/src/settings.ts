/**
 * Settings catalogue. Every value here is a configuration point for a policy the company has
 * not confirmed yet (CLAUDE.md rule 1). Seeds write each key with is_confirmed = false.
 *
 * - `value` is a starting value for development and staging only, taken from the document where
 *   the document suggests one (§4.4 [R]). It is null where the document has no value.
 * - In production, reading an unconfirmed setting throws, and the API refuses to start while any
 *   setting marked `requiredAtStartup` is unconfirmed (§3.3, rule 2 of "How to read").
 */

export type SettingType = 'boolean' | 'integer' | 'money' | 'text' | 'json';

export interface SettingDef {
  readonly key: string;
  readonly type: SettingType;
  /** Starting value for non-production use. null = TBD with no suggestion. */
  readonly value: unknown;
  /** Question in §35, or the section that proposes the value. */
  readonly questionRef: string;
  readonly description: string;
  /** Production start-up refuses while this setting is unconfirmed. */
  readonly requiredAtStartup: boolean;
  /** Encrypted at rest, never sent back to a screen and never written to the audit log. */
  readonly secret?: boolean;
  /** Integer bounds, where they apply. */
  readonly min?: number;
  readonly max?: number;
}

export const SETTINGS = [
  {
    key: 'session_admin_idle_minutes',
    type: 'integer',
    value: 30,
    questionRef: '§4.4 [R]',
    description: 'Admin session ends after this many idle minutes.',
    requiredAtStartup: true,
    min: 5,
    max: 240,
  },
  {
    key: 'session_admin_absolute_hours',
    type: 'integer',
    value: 8,
    questionRef: '§4.4 [R]',
    description: 'Admin session ends this many hours after sign-in, whatever the activity.',
    requiredAtStartup: true,
    min: 1,
    max: 24,
  },
  {
    key: 'session_agent_absolute_hours',
    type: 'integer',
    value: 12,
    questionRef: '§4.4 [R]',
    description: 'Field Executive session ends this many hours after sign-in.',
    requiredAtStartup: true,
    min: 1,
    max: 24,
  },
  {
    key: 'hierarchy_model',
    type: 'text',
    value: 'organization > branch > center > group',
    questionRef: 'Q-06, Q-07',
    description: 'How branches, centers, groups and Field Executives relate (§7.1, proposed).',
    requiredAtStartup: true,
  },
  {
    key: 'expected_branch_count',
    type: 'integer',
    value: null,
    questionRef: 'Q-66',
    description: 'Number of branches now and in two years; sizes the office computer.',
    requiredAtStartup: false,
    min: 1,
    max: 1000,
  },
  {
    key: 'expected_agent_count',
    type: 'integer',
    value: null,
    questionRef: 'Q-67',
    description: 'Number of Field Executives now and in two years.',
    requiredAtStartup: false,
    min: 1,
    max: 100000,
  },
  {
    key: 'offline_collection_enabled',
    type: 'boolean',
    value: false,
    questionRef: 'Q-44',
    description: 'Allow Field Executives to record payments while offline (§19.7).',
    requiredAtStartup: false,
  },
  {
    key: 'agent_cash_limit',
    type: 'money',
    value: null,
    questionRef: 'Q-46',
    description: 'Most cash a Field Executive may hold before handover.',
    requiredAtStartup: false,
  },
  {
    key: 'notification_channels',
    type: 'json',
    value: null,
    questionRef: 'Q-70',
    description: 'Which of SMS, WhatsApp and in-app messages are used.',
    requiredAtStartup: false,
  },
  {
    key: 'retention_policy',
    type: 'json',
    value: null,
    questionRef: 'Q-63',
    description: 'Retention period for each kind of record (§29.4).',
    requiredAtStartup: false,
  },
  {
    key: 'consent_notice_versions',
    type: 'json',
    value: {
      loan_processing: 'DUMMY-v1',
      aadhaar_verification: 'DUMMY-v1',
      pan_verification: 'DUMMY-v1',
      credit_bureau: 'DUMMY-v1',
      location_capture: 'DUMMY-v1',
      demographics: 'DUMMY-v1',
      communications: 'DUMMY-v1',
      third_party_sharing: 'DUMMY-v1',
    },
    questionRef: 'Q-53',
    description: 'Current consent notice version for each purpose (§8.2). The wording comes from the company\'s legal adviser; DUMMY versions show "DUMMY NOTICE – NOT LEGAL TEXT".',
    requiredAtStartup: true,
  },
  {
    key: 'duplicate_name_similarity',
    type: 'integer',
    value: 60,
    questionRef: '§9.4 [proposed]',
    description: 'How alike two names must be, from 0 to 100 (trigram similarity), to count as "similar name" in the duplicate check with the same date of birth and PIN code.',
    requiredAtStartup: true,
    min: 30,
    max: 100,
  },
  {
    key: 'group_size_limits',
    type: 'json',
    value: null,
    questionRef: 'Q-33',
    description: 'Smallest and largest number of members in a group, as {"min": n, "max": n} (§10.2). Not set: submission reports that no limit is confirmed; production refuses to submit.',
    requiredAtStartup: false,
  },
  {
    key: 'aadhaar_ovse_registration',
    type: 'text',
    value: null,
    questionRef: 'Q-19, C-04',
    description: 'UIDAI OVSE registration number, if New Win has one. Optional: UIDAI’s offline verification handbook (January 2026, page 18) says registration is not mandatory for checking a secure QR and showing its details. New Win also saves the details, so UIDAI’s answer on that is kept in integration_aadhaar_uidai_reply.',
    requiredAtStartup: false,
  },
  {
    key: 'integration_aadhaar_uidai_reply',
    type: 'text',
    value: null,
    questionRef: 'C-04',
    description: 'What UIDAI answered when asked whether New Win may also save the details read from the QR without registering.',
    requiredAtStartup: false,
  },
  {
    key: 'second_id_types',
    type: 'json',
    value: ['pan', 'voter_id', 'driving_licence', 'ration_card', 'passport'],
    questionRef: 'C-05, C-15',
    description: 'Which cards count as the second ID. One is enough.',
    requiredAtStartup: false,
  },
  {
    key: 'repayment_rules',
    type: 'json',
    value: { high_ratio_pct: 50, check_ratio_pct: 40, high_bounces: 3, bounce_months: 3, large_cash_deposit: '50000.00', household_yearly_warning: '300000.00' },
    questionRef: 'C-05, C-08, C-15',
    description: 'When the result says High risk or Check carefully: share of income that all loan payments take, bounced payments in the last months, the cash deposit that is shown as large, and the yearly household income above which the Admin is warned. Advice only.',
    requiredAtStartup: false,
  },
  {
    key: 'integration_credit_bureau_price',
    type: 'money',
    value: '98.00',
    questionRef: 'C-05',
    description: 'What one credit check costs, shown on its button. ₹98 is an estimate until the Admin saves the provider’s price in Integrations.',
    requiredAtStartup: false,
  },
  {
    key: 'verification_consent_purposes',
    type: 'json',
    value: {
      aadhaar: 'aadhaar_verification',
      pan: 'pan_verification',
      credit_bureau: 'credit_bureau',
      voter_id: 'loan_processing',
      bank_account: 'loan_processing',
      business_document: 'loan_processing',
    },
    questionRef: '§8.2 (new question, docs/later.md)',
    description: 'Which consent purpose each check needs. §8.2 names purposes for Aadhaar, PAN and credit bureau only (the database enforces those three); Voter ID, bank and business document checks use loan_processing here as a DUMMY choice until the company confirms.',
    requiredAtStartup: false,
  },
  {
    key: 'verification_validity_days',
    type: 'json',
    value: {},
    questionRef: 'Q-54, §9',
    description: 'How many days a verified check stays valid, per check type, e.g. {"pan": 365}. Not confirmed: empty, so no check expires. When set, a verified check gets valid_until and the daily job marks it Expired after that date; a repeat loan then needs the check again (E3).',
    requiredAtStartup: false,
  },
  {
    key: 'disbursement_required_signed_documents',
    type: 'json',
    value: ['INCOME_GEN_APPLICATION'],
    questionRef: 'Q-60, §17.5 rule 6',
    description: 'Document templates that need an uploaded signed copy before a disbursement can be prepared. DUMMY: the application form, whose page 2 holds the company Tamil terms and loan form (decision 0014).',
    requiredAtStartup: false,
  },
  {
    key: 'minimum_customer_age_years',
    type: 'integer',
    value: 18,
    questionRef: '§9.3, fix list 31 Dec 2026 F-19',
    description: 'Youngest age, in completed years, for a walk-in, a customer and a loan. Someone whose birthday is today counts. There is no upper limit.',
    requiredAtStartup: false,
    min: 18,
  },
  {
    key: 'disbursement_paper_signature_accepted',
    type: 'boolean',
    value: true,
    questionRef: 'Q-60, §17.5 rule 6',
    description: 'Whether the person preparing a payment may tick that the required forms are signed on paper, instead of uploading a photo. On by the owner’s choice (decision 0019), not yet checked by a lawyer. When off, the signed copy must be uploaded first.',
    requiredAtStartup: false,
  },
  {
    key: 'disbursement_proof_required',
    type: 'boolean',
    value: false,
    questionRef: 'Q-65, §17.5 rules 1 and 7',
    description: 'Whether recording a payment as given needs a bank reference and a proof file. Off by the owner’s choice (decision 0020), not yet checked by a lawyer. When on, a payment without both is refused.',
    requiredAtStartup: false,
  },
  {
    key: 'approval_amount_limit',
    type: 'money',
    value: null,
    questionRef: 'Q-64, §16.4',
    description: 'Largest sanctioned total one admin may approve. Not set: no limit is applied outside production; production refuses to approve while it is unconfirmed.',
    requiredAtStartup: false,
  },
  {
    key: 'obligation_ratio_limit_pct',
    type: 'integer',
    value: null,
    questionRef: 'Q-28, §16.3',
    description: 'Obligation ratio above which the approval screen warns. A warning only; RBI caps the ratio at 50% for the lenders its microfinance framework covers. Not set: the ratio is shown with no warning.',
    requiredAtStartup: false,
    min: 1,
    max: 100,
  },
  {
    key: 'partial_payment_allowed',
    type: 'boolean',
    value: true,
    questionRef: 'Q-39',
    description: 'Whether a payment smaller than the amount due is accepted (§18.4 Example 4). DUMMY: allowed. Production refuses collections while this is unconfirmed.',
    requiredAtStartup: false,
  },
  {
    key: 'paid_through_leader_allowed',
    type: 'boolean',
    value: false,
    questionRef: 'Q-38',
    description: 'Whether the group sheet may mark a member\'s payment as brought by the group leader (§19.3). Each member is still a separate payment. DUMMY: not allowed.',
    requiredAtStartup: false,
  },
  {
    key: 'contact_hours',
    type: 'json',
    value: { from: '09:00', to: '18:00' },
    questionRef: '§20.4 [R]',
    description: 'IST hours in which borrowers may be contacted about dues. A follow-up recorded outside them needs a reason and alerts the admins.',
    requiredAtStartup: false,
  },
  {
    key: 'contacts_per_week_limit',
    type: 'integer',
    value: null,
    questionRef: 'Q-41, §20.4',
    description: 'Most dues contacts per borrower per week. Not set: the follow-up screen shows the count this week and enforces nothing.',
    requiredAtStartup: false,
    min: 1,
    max: 14,
  },
  {
    key: 'overdue_ageing_bands',
    type: 'json',
    value: [[1, 7], [8, 14], [15, 30], [31, 60], [61, 90], [91, null]],
    questionRef: '§20.2 [T]',
    description: 'Days-overdue bands for internal monitoring; not a regulatory asset classification. The last band has no upper end.',
    requiredAtStartup: false,
  },
  {
    key: 'weekly_off_days',
    type: 'json',
    value: null,
    questionRef: 'Q-27',
    description: 'Weekly days off for due dates, 0 = Sunday to 6 = Saturday, as a list. Used only by loans made before 31 December 2026 on a policy that moves a due date to the next working day. New loans use the holiday list alone (C-26 term 4).',
    requiredAtStartup: false,
  },
  {
    key: 'legacy_income_bands',
    type: 'json',
    value: {
      rural: [
        { label: 'Up to ₹30,000', max: '30000.00' },
        { label: '₹30,001–₹60,000', max: '60000.00' },
        { label: '₹60,001–₹1,00,000', max: '100000.00' },
      ],
      urban: [
        { label: 'Up to ₹70,000', max: '70000.00' },
        { label: '₹70,001–₹1,20,000', max: '120000.00' },
        { label: '₹1,20,001–₹1,60,000', max: '160000.00' },
      ],
    },
    questionRef: '§13 H, Q-56',
    description: 'Historic income bands printed on the application form for continuity. Not current RBI limits and not company policy; never used to decide anything.',
    requiredAtStartup: false,
  },
  {
    key: 'integration_credit_bureau_provider',
    type: 'text',
    value: 'none',
    questionRef: '§8.7',
    description: 'Credit bureau provider. Options: none, surepass_cibil, surepass_experian, surepass_equifax, crif_highmark (chosen by New Win; its connection is built when CRIF gives its technical papers and a test account), mock (DUMMY answers marked MOCK, refused in production).',
    requiredAtStartup: false,
  },
  {
    key: 'integration_credit_bureau_base_url',
    type: 'text',
    value: 'https://kyc-api.surepass.io',
    questionRef: '§8.7',
    description: 'Base URL of the credit bureau provider API (https). Defaults to SurePass live base.',
    requiredAtStartup: false,
  },
  {
    key: 'integration_credit_bureau_api_key',
    type: 'text',
    value: null,
    questionRef: '§8.7',
    description: 'API key of the credit bureau provider. Stored encrypted; it is never shown again after saving.',
    requiredAtStartup: false,
    secret: true,
  },
  {
    key: 'integration_credit_bureau_enabled',
    type: 'boolean',
    value: false,
    questionRef: '§8.7',
    description: 'Switch the credit bureau provider on. When off the Pull button is disabled.',
    requiredAtStartup: false,
  },
  {
    key: 'integration_aadhaar_qr_enabled',
    type: 'boolean',
    value: true,
    questionRef: 'Q-19',
    description: 'Check the Aadhaar Secure QR on our own server. When off, an admin checks every Aadhaar.',
    requiredAtStartup: false,
  },
] as const satisfies readonly SettingDef[];

export type SettingKey = (typeof SETTINGS)[number]['key'];

export const SETTINGS_BY_KEY: ReadonlyMap<string, SettingDef> = new Map(
  (SETTINGS as readonly SettingDef[]).map((s) => [s.key, s]),
);

const MONEY_RE = /^(0|[1-9]\d{0,11})\.\d{2}$/;

/** Returns an error message, or null when the value fits the setting's type. null is always allowed (TBD). */
export function validateSettingValue(def: SettingDef, value: unknown): string | null {
  if (value === null) return null;
  switch (def.type) {
    case 'boolean':
      return typeof value === 'boolean' ? null : 'Expected true or false';
    case 'integer':
      if (typeof value !== 'number' || !Number.isInteger(value)) return 'Expected a whole number';
      if (def.min !== undefined && value < def.min) return `Must be at least ${def.min}`;
      if (def.max !== undefined && value > def.max) return `Must be at most ${def.max}`;
      return null;
    case 'money':
      return typeof value === 'string' && MONEY_RE.test(value) ? null : 'Expected an amount such as "1000.00"';
    case 'text':
      return typeof value === 'string' && value.trim().length > 0 && value.length <= 500 ? null : 'Expected text';
    case 'json':
      return typeof value === 'object' ? null : 'Expected an object or list';
  }
}
