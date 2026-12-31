/** Error codes and body shape from §27.1. */
export const ERROR_TITLES = {
  malformed_request: 'The request could not be read',
  unauthenticated: 'Please sign in',
  forbidden: 'You do not have access to this',
  csrf_failed: 'Your session needs refreshing. Reload the page',
  not_found: 'Not found',
  version_conflict: 'Someone else changed this first. Reload and try again',
  idempotency_mismatch: 'This request key was already used for different content',
  validation_failed: 'Some details need attention',
  rate_limited: 'Too many attempts. Wait and try again',
  internal_error: 'Something went wrong on our side',
  invalid_credentials: 'The details you entered do not match',
  account_locked: 'This account is locked for a while',
  invalid_code: 'That code is not right',
  challenge_expired: 'That sign-in step expired. Start again',
  token_expired: 'This link has expired',
  weak_password: 'Choose a stronger password',
  phone_in_use: 'This phone number is already used',
  email_in_use: 'This email is already used',
  code_in_use: 'This code is already used',
  last_admin: 'At least one active admin must remain',
  self_role_change: 'You cannot change your own roles',
  branch_in_use: 'This branch still has active loans or agents',
  center_in_use: 'This center still has active groups',
  open_assignments: 'Close this agent’s open assignments first',
  checklist_incomplete: 'The deactivation checklist is not complete',
  agent_inactive: 'This agent is not active',
  wrong_type: 'The value has the wrong type',
  unknown_setting: 'There is no such setting',
  entity_unconfirmed: 'Confirm the entity type first',
  setting_unconfirmed: 'A required company policy is not confirmed yet',
  // Slice 3: customers, consents and files (§27.9 to §27.11)
  duplicate_strong: 'This customer is already registered',
  duplicate_possible: 'A customer with these details may already exist. Request a review.',
  full_aadhaar_refused: 'Enter only the last four digits of the Aadhaar number',
  consent_required: 'Record the customer’s consent for this first',
  ocr_unavailable: 'The card cannot be read right now. Type the details instead',
  notice_outdated: 'This consent notice has been replaced. Show the current notice',
  already_withdrawn: 'This consent was already withdrawn',
  file_too_large: 'The file is larger than 10 MB',
  unsupported_type: 'Use a JPEG, PNG or PDF file',
  link_expired: 'This link has expired. Ask for a new one',
  unmasked_aadhaar: 'Mask the first eight Aadhaar digits before uploading',
  wrong_pdf_password: 'The PDF password is wrong, or the PDF needs one. Ask the person for it',
  aadhaar_not_ready: 'Upload the Aadhaar (both sides, or the e-Aadhaar PDF) first',
  aadhaar_not_verified: 'Only a walk-in with a verified Aadhaar can be registered as a customer',
  walk_in_locked: 'This walk-in is not at a step where that can be done',
  already_converted: 'This walk-in is already a customer',
  masking_check_failed: 'The image could not be checked for an Aadhaar number. Try a clearer photo',
  file_not_ready: 'This file is still being checked or failed its check',
  file_unusable: 'This file cannot be used here',
  customer_has_loan: 'This customer has a loan, or one being decided. Close it first',
  customer_merged: 'This record was merged into another customer. Open the kept record',
  unsafe_html: 'The template contains something that is not allowed',
  unknown_field: 'The template uses a field it does not declare',
  pending_text: 'The template still contains PENDING text. Replace it with the confirmed wording first',
  confirmation_required: 'Attach the source scan and the name of the person who confirmed the text',
  dummy_layout: 'This is a DUMMY layout. Replace it with the signed-off layout before using it in production',
  template_not_draft: 'Only a draft version can be changed or activated',
  render_failed: 'The PDF could not be made. Try again, and tell the administrator if it keeps failing',
  // Slice 5: groups, applications and verification (§27.12, §27.13, §27.16, §27.17)
  name_in_use: 'Another group in this center already has this name',
  active_loans: 'This group still has members with active loans',
  already_member: 'This customer is already a member of the group',
  new_leader_required: 'Choose a new leader in the same step',
  not_a_member: 'Choose someone who is an active member of this group',
  option_not_allowed: 'Choose one of the listed options for this product',
  product_inactive: 'This product is not available yet',
  not_editable: 'This cannot be changed now',
  submission_incomplete: 'Some details are missing before this can be submitted',
  invalid_transition: 'This application cannot move to that status',
  already_processing: 'A check of this kind is already running',
  already_verified: 'This check is already verified and still valid',
  already_reversed: 'This entry has already been corrected',
  duplicate_name: 'That name is already in use',
  product_incomplete: 'This product is missing something it needs before it can be turned on',
  provider_not_configured: 'This check is not switched on yet',
  not_retryable: 'Only a failed or expired check can be tried again',
  not_in_review: 'This check is not waiting for a decision',
  reason_required: 'Give a reason and at least one item to fix',
  // Slice 6: policies, approval, loans and disbursement (§27.15, §27.18 to §27.21)
  reauth_required: 'Confirm your password or authenticator code first',
  not_draft: 'Only a draft can be changed or approved',
  document_required: 'Attach the signed company document first',
  dummy_policy: 'A DUMMY policy cannot be approved in production',
  policy_not_approved: 'Choose an approved interest policy',
  approval_limit: 'This amount is above your approval limit',
  amount_too_high: 'The sanctioned amount cannot be above the amount requested',
  members_undecided: 'Decide every borrower on the application',
  live_disbursement_exists: 'This loan already has a disbursement in progress or done',
  documents_unsigned: 'The signed form is missing',
  deductions_mismatch: 'Net amount plus deductions must equal the sanctioned amount',
  same_person: 'Another person must do this step',
  cover_overlap: 'This person already has a temporary role on some of those days',
  evidence_required: 'A successful transfer needs its reference and evidence',
  reference_in_use: 'This transaction reference is already recorded',
  repayments_exist: 'Repayments are already posted on this loan',
  terms_missing: 'This loan has no approved terms',
  policy_tbd: 'The company has not set this policy yet',
  idempotency_key_required: 'Send an Idempotency-Key header with this request',
  template_not_active: 'This document template is not active yet',
  not_signable: 'This document is not ready to be signed',
  calendar_unconfirmed: 'The working-day calendar is not confirmed yet',
  loan_not_active: 'Payments can be recorded only on an active loan',
  amount_exceeds_due: 'The amount is more than is due to date',
  partial_not_allowed: 'Only the full amount due can be accepted',
  reference_required: 'Enter the UPI or bank reference',
  total_mismatch: 'The counted total does not match the lines',
  not_pending: 'This payment is not waiting for confirmation',
  reversal_open: 'A reversal is already requested for this payment',
  not_reversible: 'Only a posted payment can be reversed',
  outside_contact_hours: 'This contact is outside the permitted hours; give a reason',
  document_not_ready: 'The document is not ready yet',
  range_too_long: 'Choose a shorter date range',
  unknown_report: 'There is no such report',
  does_not_reconcile: 'The report does not reconcile, so it cannot be exported as final',
} as const;

export type ErrorCode = keyof typeof ERROR_TITLES;

export interface FieldError {
  field: string;
  message: string;
  /** Set when the error belongs to one borrower on an application (§15.3: "with the field and the member"). */
  member_id?: string;
}

export interface ProblemBody {
  type: string;
  title: string;
  status: number;
  code: ErrorCode;
  request_id: string;
  errors?: FieldError[];
  detail?: string;
  /** duplicate_strong only, and only when the caller may see that customer (§9.4). */
  existing_customer_id?: string;
}

export const ERROR_TYPE_BASE = 'https://docs.newwin.example/errors/';
