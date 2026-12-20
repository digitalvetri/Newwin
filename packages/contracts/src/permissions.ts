/**
 * Permission catalogue: §4.2 of docs/NEW_WIN_MICROFINANCE_CRM.md, row for row.
 * The database `permissions` and `role_permissions` tables are seeded from this file,
 * so the code and the database can never disagree.
 */

export type PermissionScope = 'all' | 'own' | 'active_only' | 'own_status_only';

export interface PermissionDef {
  readonly code: string;
  readonly description: string;
  /** `*` in §4.2: every use is written to the audit log. */
  readonly sensitive: boolean;
  /** Scope granted to the ADMIN base role, or null when not granted. */
  readonly admin: PermissionScope | null;
  /** Scope granted to the FIELD_AGENT base role, or null when not granted. */
  readonly agent: PermissionScope | null;
}

const p = (
  code: string,
  admin: PermissionScope | null,
  agent: PermissionScope | null,
  description: string,
  sensitive = false,
): PermissionDef => ({ code, admin, agent, description, sensitive });

export const PERMISSIONS = [
  p('dashboard.view', 'all', 'own', 'Dashboard'),
  p('branch.read', 'all', 'own', 'View branches and centers'),
  p('branch.manage', 'all', null, 'Create and edit branches and centers'),
  p('user.manage', 'all', null, 'Users, roles and permission bundles', true),
  p('agent.read', 'all', 'own', 'Agent profile and performance'),
  p('agent.manage', 'all', null, 'Create, edit and deactivate agents'),
  p('assignment.manage', 'all', null, 'Assign and reassign centers, groups, customers and loans'),
  p('customer.read', 'all', 'own', 'Customer profile with masked identifiers'),
  p('customer.write', 'all', 'own', 'Register and edit customers'),
  p('customer.merge', 'all', null, 'Resolve duplicates', true),
  p('customer.sensitive', 'all', null, 'Reveal full PAN or bank number, with a reason', true),
  p('document.upload', 'all', 'own', 'Upload photos and documents'),
  p('document.view', 'all', 'own', 'Open a document through a short-lived link', true),
  p('group.read', 'all', 'own', 'View groups'),
  p('group.write', 'all', 'own', 'Create groups, add members, choose the leader'),
  p('business.read', 'all', 'own', 'View business profiles'),
  p('business.write', 'all', 'own', 'Create and edit business profiles'),
  p('product.read', 'all', 'active_only', 'View products and options'),
  p('product.manage', 'all', null, 'Manage products and options'),
  p('policy.manage', 'all', null, 'Draft and approve interest policies', true),
  p('application.read', 'all', 'own', 'View applications'),
  p('application.write', 'all', 'own', 'Create, edit drafts and submit'),
  p('verification.read', 'all', 'own_status_only', 'View verification status'),
  p('verification.initiate', 'all', 'own', 'Start a verification'),
  p('verification.review', 'all', null, 'Decide manual reviews', true),
  p('credit_report.view', 'all', null, 'Open credit report detail', true),
  p('approval.decide', 'all', null, 'Review, sanction, reject, request correction', true),
  p('loan.read', 'all', 'own', 'Loans, schedules and balances'),
  p('schedule.revise', 'all', null, 'Create a new schedule version', true),
  p('disbursement.read', 'all', 'own_status_only', 'View disbursement status'),
  p('disbursement.prepare', 'all', null, 'Prepare an instruction and record the result', true),
  p('disbursement.authorise', 'all', null, 'Release the money', true),
  p('collection.read', 'all', 'own', 'View collections and receipts'),
  p('collection.record', 'all', 'own', 'Record a payment'),
  p('collection.confirm', 'all', null, 'Confirm UPI and bank payments', true),
  p('reversal.request', 'all', 'own', 'Ask for a correction'),
  p('reversal.decide', 'all', null, 'Approve or reject a correction', true),
  p('handover.submit', null, 'own', "Submit the day's cash"),
  p('handover.accept', 'all', null, 'Count and accept cash'),
  p('overdue.read', 'all', 'own', 'Overdue list'),
  p('followup.write', 'all', 'own', 'Record a borrower contact'),
  p('report.run', 'all', 'own', 'Run and export reports'),
  p('expense.read', 'all', null, 'Expenses and monthly profit and loss'),
  p('expense.write', 'all', null, 'Record and reverse expenses', true),
  p('template.manage', 'all', null, 'Draft and activate templates', true),
  p('generated_document.create', 'all', 'own', 'Generate and print documents'),
  p('notification.read', 'own', 'own', 'Personal notifications'),
  p('audit.read', 'all', null, 'Audit log', true),
  p('settings.manage', 'all', null, 'System settings', true),
  p('grievance.write', 'all', 'own', 'Log a complaint'),
  p('grievance.manage', 'all', null, 'Assign and resolve complaints'),
] as const satisfies readonly PermissionDef[];

export type PermissionCode = (typeof PERMISSIONS)[number]['code'];

export const PERMISSION_CODES: readonly PermissionCode[] = PERMISSIONS.map((x) => x.code);

export const SENSITIVE_PERMISSIONS: ReadonlySet<string> = new Set(
  PERMISSIONS.filter((x) => x.sensitive).map((x) => x.code),
);

export function isPermissionCode(value: string): value is PermissionCode {
  return (PERMISSION_CODES as readonly string[]).includes(value);
}

export const BASE_ROLES = ['ADMIN', 'FIELD_AGENT'] as const;
export type BaseRole = (typeof BASE_ROLES)[number];

/** The two system roles seeded by migration seeds (§4.1). */
export const SYSTEM_ROLES: ReadonlyArray<{ code: BaseRole; name: string; base_role: BaseRole }> = [
  { code: 'ADMIN', name: 'Admin', base_role: 'ADMIN' },
  { code: 'FIELD_AGENT', name: 'Field agent', base_role: 'FIELD_AGENT' },
];

export function permissionsForBaseRole(role: BaseRole): PermissionCode[] {
  return PERMISSIONS.filter((x) => (role === 'ADMIN' ? x.admin : x.agent) !== null).map((x) => x.code);
}
