/**
 * Permission catalogue: §4.2 of docs/NEW_WIN_MICROFINANCE_CRM.md, with the office roles of A7 in
 * docs/NEW_WIN_FIX_ALL.md (31 Dec 2026).
 * The database `permissions` and `role_permissions` tables are seeded from this file,
 * so the code and the database can never disagree.
 */

export type PermissionScope = 'all' | 'branch' | 'own' | 'active_only' | 'own_status_only';

export interface PermissionDef {
  readonly code: string;
  readonly description: string;
  /** `*` in §4.2: every use is written to the audit log. */
  readonly sensitive: boolean;
  /** Scope granted to each base role, or null when not granted (A7 of docs/NEW_WIN_FIX_ALL.md). */
  readonly admin: PermissionScope | null;
  readonly manager: PermissionScope | null;
  readonly credit: PermissionScope | null;
  readonly agent: PermissionScope | null;
}

const p = (
  code: string,
  admin: PermissionScope | null,
  manager: PermissionScope | null,
  credit: PermissionScope | null,
  agent: PermissionScope | null,
  description: string,
  sensitive = false,
): PermissionDef => ({ code, admin, manager, credit, agent, description, sensitive });

export const PERMISSIONS = [
  p('dashboard.view', 'all', 'branch', 'branch', 'own', 'Dashboard'),
  p('branch.read', 'all', 'branch', 'branch', 'own', 'View branches and centers'),
  p('branch.manage', 'all', null, null, null, 'Create and edit branches and centers'),
  p('user.manage', 'all', null, null, null, 'Users, roles and permission bundles', true),
  p('agent.read', 'all', 'branch', 'branch', 'own', 'Agent profile and performance'),
  p('agent.manage', 'all', null, null, null, 'Create, edit and deactivate agents'),
  p('assignment.manage', 'all', null, null, null, 'Assign and reassign centers, groups, customers and loans'),
  p('customer.read', 'all', 'branch', 'branch', 'own', 'Customer profile with masked identifiers'),
  p('customer.write', null, 'branch', null, 'own', 'Register and edit customers'),
  p('customer.merge', 'all', null, null, null, 'Resolve duplicates', true),
  p('customer.sensitive', 'all', null, null, null, 'Reveal full PAN or bank number, with a reason', true),
  p('document.upload', 'all', 'branch', 'branch', 'own', 'Upload photos and documents'),
  p('document.view', 'all', 'branch', 'branch', 'own', 'Open a document through a short-lived link', true),
  p('group.read', 'all', 'branch', 'branch', 'own', 'View groups'),
  p('group.write', null, 'branch', null, 'own', 'Create groups, add members, choose the leader'),
  p('business.read', 'all', 'branch', 'branch', 'own', 'View business profiles'),
  p('business.write', null, 'branch', null, 'own', 'Create and edit business profiles'),
  p('product.read', 'all', 'active_only', 'active_only', 'active_only', 'View products and options'),
  p('product.manage', 'all', null, null, null, 'Manage products and options'),
  p('policy.manage', 'all', null, null, null, 'Draft and approve interest policies', true),
  p('application.read', 'all', 'branch', 'branch', 'own', 'View applications'),
  p('application.write', null, 'branch', null, 'own', 'Create, edit drafts and submit'),
  p('verification.read', 'all', 'branch', 'branch', 'own_status_only', 'View verification status'),
  p('verification.initiate', null, 'branch', null, 'own', 'Start a verification'),
  p('verification.review', 'all', null, null, null, 'Decide manual reviews', true),
  p('credit_report.view', 'all', null, null, null, 'Open credit report detail', true),
  p('approval.decide', 'all', null, null, null, 'Review, sanction, reject, request correction', true),
  p('loan.read', 'all', 'branch', 'branch', 'own', 'Loans, schedules and balances'),
  p('schedule.revise', 'all', null, null, null, 'Create a new schedule version', true),
  p('disbursement.read', 'all', null, 'branch', 'own_status_only', 'View disbursement status'),
  p('disbursement.prepare', null, null, 'branch', null, 'Give approved money and record it', true),
  p('disbursement.authorise', 'all', null, null, null, 'Cancel a payout and reconcile the books', true),
  p('collection.read', 'all', 'branch', 'branch', 'own', 'View collections and receipts'),
  p('collection.record', null, null, 'branch', 'own', 'Record a collection'),
  p('collection.confirm', 'all', null, 'branch', null, 'Confirm UPI and bank payments', true),
  p('reversal.request', null, null, 'branch', 'own', 'Ask for a correction'),
  p('reversal.decide', 'all', null, null, null, 'Approve or reject a correction', true),
  p('handover.submit', null, null, null, 'own', "Submit the day's cash"),
  p('handover.accept', 'all', null, null, null, 'Count and accept cash'),
  p('overdue.read', 'all', 'branch', 'branch', 'own', 'Overdue list'),
  p('followup.write', null, null, 'branch', 'own', 'Record a borrower contact'),
  p('report.run', 'all', 'branch', 'branch', 'own', 'Run and export reports'),
  p('expense.read', 'all', 'branch', 'branch', null, 'Expenses and monthly profit and loss'),
  p('expense.write', null, null, 'branch', null, 'Record expenses', true),
  p('expense.correct', 'all', null, null, null, 'Correct expenses and manage their categories', true),
  p('template.manage', 'all', null, null, null, 'Draft and activate templates', true),
  p('generated_document.create', 'all', 'branch', 'branch', 'own', 'Generate and print documents'),
  p('notification.read', 'own', 'own', 'own', 'own', 'Personal notifications'),
  p('audit.read', 'all', null, null, null, 'Audit log', true),
  p('settings.manage', 'all', null, null, null, 'System settings', true),
  p('grievance.write', 'all', 'branch', 'branch', 'own', 'Log a complaint'),
  p('grievance.manage', 'all', null, null, null, 'Assign and resolve complaints'),
] as const satisfies readonly PermissionDef[];

export type PermissionCode = (typeof PERMISSIONS)[number]['code'];

export const PERMISSION_CODES: readonly PermissionCode[] = PERMISSIONS.map((x) => x.code);

export const SENSITIVE_PERMISSIONS: ReadonlySet<string> = new Set(
  PERMISSIONS.filter((x) => x.sensitive).map((x) => x.code),
);

export function isPermissionCode(value: string): value is PermissionCode {
  return (PERMISSION_CODES as readonly string[]).includes(value);
}

export const BASE_ROLES = ['ADMIN', 'BRANCH_MANAGER', 'CREDIT_MANAGER', 'FIELD_AGENT'] as const;
export type BaseRole = (typeof BASE_ROLES)[number];
export const isBaseRole = (x: unknown): x is BaseRole => (BASE_ROLES as readonly unknown[]).includes(x);

/** What people see for each base role. */
export const ROLE_NAMES: Readonly<Record<BaseRole, string>> = { ADMIN: 'Admin', BRANCH_MANAGER: 'Branch Manager', CREDIT_MANAGER: 'Branch Credit Manager', FIELD_AGENT: 'Field agent' };

/** Roles that belong to one branch and see only that branch (A7 rule 1). */
export const BRANCH_ROLES: readonly BaseRole[] = ['BRANCH_MANAGER', 'CREDIT_MANAGER'];

/** The system roles seeded by migration seeds (§4.1, A7). */
export const SYSTEM_ROLES: ReadonlyArray<{ code: BaseRole; name: string; base_role: BaseRole }> = BASE_ROLES.map((r) => ({ code: r, name: ROLE_NAMES[r], base_role: r }));

export function permissionsForBaseRole(role: BaseRole): PermissionCode[] {
  const column = { ADMIN: 'admin', BRANCH_MANAGER: 'manager', CREDIT_MANAGER: 'credit', FIELD_AGENT: 'agent' } as const;
  return PERMISSIONS.filter((x) => x[column[role]] !== null).map((x) => x.code);
}
