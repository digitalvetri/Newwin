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
  mfa_setup_required: 'Set up your authenticator app first',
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
} as const;

export type ErrorCode = keyof typeof ERROR_TITLES;

export interface FieldError {
  field: string;
  message: string;
}

export interface ProblemBody {
  type: string;
  title: string;
  status: number;
  code: ErrorCode;
  request_id: string;
  errors?: FieldError[];
  detail?: string;
}

export const ERROR_TYPE_BASE = 'https://docs.newwin.example/errors/';
