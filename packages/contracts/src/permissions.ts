/**
 * Rights: what the server checks (permission codes) and what the Admin ticks for a role
 * (docs/NEWWIN_FINAL.md C-12, with the rights of K3 as the start). The database `permissions` and
 * `role_permissions` tables are seeded from this file, so the code and the database never disagree.
 *
 * Whose records a person sees is not in the code of a right: it is `sees_all` of the role.
 */
export interface PermissionDef {
  readonly code: string;
  readonly description: string;
  /** Every use is written to the audit log. */
  readonly sensitive: boolean;
}

const p = <C extends string>(code: C, description: string, sensitive = false) => ({ code, description, sensitive }) as const;

export const PERMISSIONS = [
  p('dashboard.view', 'Dashboard'),
  p('branch.read', 'View branches and centers'),
  p('branch.manage', 'Create and edit branches'),
  p('center.manage', 'Create, edit and close centers'),
  p('user.manage', 'Users and roles', true),
  p('agent.read', 'Names of the people who handle customers'),
  p('agent.manage', 'Edit the people who handle customers'),
  p('assignment.manage', 'Give centers, groups, customers and loans to another person'),
  p('customer.read', 'Customer profile with masked identifiers'),
  p('customer.write', 'Register and edit customers'),
  p('customer.mobile', 'See the full mobile number of a customer'),
  p('customer.branch', 'Move a customer to another branch', true),
  p('customer.merge', 'Resolve duplicates', true),
  p('customer.sensitive', 'Reveal full PAN or bank number, with a reason', true),
  p('document.upload', 'Upload photos and documents'),
  p('document.view', 'Open a document through a short-lived link', true),
  p('group.read', 'View groups'),
  p('group.write', 'Create groups, add members, choose the leader'),
  p('business.read', 'View business profiles'),
  p('business.write', 'Create and edit business profiles'),
  p('product.read', 'View products and options'),
  p('product.manage', 'Manage loan products'),
  p('application.read', 'View applications'),
  p('application.write', 'Create, edit drafts and submit'),
  p('verification.read', 'View verification status'),
  p('verification.initiate', 'Add a walk-in and start a verification'),
  p('verification.paid', 'Run checks that cost money', true),
  p('verification.review', 'Decide manual reviews', true),
  p('credit_report.view', 'Open credit report detail', true),
  p('approval.read', 'See loans waiting for approval'),
  p('approval.decide', 'Approve, reject or send back a loan', true),
  p('loan.read', 'Loans, schedules and balances'),
  p('schedule.revise', 'Create a new schedule version', true),
  p('disbursement.read', 'View payouts'),
  p('disbursement.edit', 'Prepare a payout or send it back'),
  p('disbursement.prepare', 'Give approved money and record it', true),
  p('disbursement.authorise', 'Cancel a payout and reconcile the books', true),
  p('collection.read', 'View collections and receipts'),
  p('collection.record', 'Record a collection'),
  p('collection.confirm', 'Confirm UPI and bank payments', true),
  p('reversal.request', 'Report a wrong entry'),
  p('reversal.decide', 'Decide a wrong entry', true),
  p('handover.submit', "Submit the day's cash"),
  p('handover.accept', 'Count and accept cash'),
  p('overdue.read', 'Overdue list'),
  p('followup.write', 'Record a borrower contact'),
  p('report.run', 'See reports'),
  p('report.export', 'Export reports'),
  p('expense.read', 'Expenses and monthly profit and loss'),
  p('expense.write', 'Record expenses', true),
  p('expense.approve', 'Approve expenses', true),
  p('expense.correct', 'Correct expenses and manage their categories', true),
  p('grt.read', 'See CGT and GRT'),
  p('grt.write', 'Record CGT and GRT visits'),
  p('grt.done', 'Mark GRT as done', true),
  p('attendance.check', 'Check in and check out'),
  p('attendance.read', 'See own attendance'),
  p('attendance.all', 'See the attendance of everybody'),
  p('attendance.correct', 'Correct attendance and set office times', true),
  p('salary.manage', 'Salaries, advances and pay slips of everybody', true),
  p('template.manage', 'Draft and activate templates', true),
  p('generated_document.create', 'Generate and print documents'),
  p('notification.read', 'Personal notifications'),
  p('audit.read', 'Audit log', true),
  p('company.read', 'View company details'),
  p('settings.manage', 'Company details and integrations', true),
  p('grievance.write', 'Log a complaint'),
  p('grievance.manage', 'Assign and resolve complaints'),
] as const satisfies readonly PermissionDef[];

export type PermissionCode = (typeof PERMISSIONS)[number]['code'];

export const PERMISSION_CODES: readonly PermissionCode[] = PERMISSIONS.map((x) => x.code);

export const SENSITIVE_PERMISSIONS: ReadonlySet<string> = new Set(PERMISSIONS.filter((x) => x.sensitive).map((x) => x.code));

export function isPermissionCode(value: string): value is PermissionCode {
  return (PERMISSION_CODES as readonly string[]).includes(value);
}

// ---------- What the Admin ticks (C-12) ----------

export interface TickDef {
  readonly key: string;
  readonly page: string;
  /** Column of the table: See, Add or edit, or a special right with its own words. */
  readonly kind: 'see' | 'edit' | 'special';
  readonly label: string;
  /** The first code tells whether the tick is on; the others are what its page needs to work. */
  readonly codes: readonly PermissionCode[];
  /** Ticks this one cannot work without. */
  readonly needs?: readonly string[];
}

const see = (key: string, page: string, codes: PermissionCode[], needs?: string[]): TickDef => ({ key: `${key}.see`, page, kind: 'see', label: 'See', codes, needs });
const edit = (key: string, page: string, codes: PermissionCode[], needs: string[] = []): TickDef => ({ key: `${key}.edit`, page, kind: 'edit', label: 'Add or edit', codes, needs: [`${key}.see`, ...needs] });
const special = (key: string, name: string, page: string, label: string, codes: PermissionCode[], needs: string[] = []): TickDef => ({ key: `${key}.${name}`, page, kind: 'special', label, codes, needs: [`${key}.see`, ...needs] });

export const TICKS: readonly TickDef[] = [
  see('dashboard', 'Dashboard', ['dashboard.view']),
  see('verification', 'Verification', ['verification.read', 'branch.read', 'document.view', 'credit_report.view']),
  edit('verification', 'Verification', ['verification.initiate', 'document.upload']),
  special('verification', 'paid', 'Verification', 'Run paid checks', ['verification.paid']),
  see('customers', 'Customers', ['customer.read', 'business.read', 'branch.read', 'document.view', 'generated_document.create', 'loan.read']),
  edit('customers', 'Customers', ['customer.write', 'business.write', 'document.upload']),
  special('customers', 'mobile', 'Customers', 'See full mobile number', ['customer.mobile']),
  special('customers', 'branch', 'Customers', 'Change branch', ['customer.branch']),
  see('sales', 'Sales and centers', ['application.read', 'group.read', 'product.read', 'branch.read', 'loan.read', 'document.view', 'generated_document.create'], ['customers.see']),
  edit('sales', 'Sales and centers', ['application.write', 'group.write', 'center.manage', 'document.upload']),
  see('grt', 'GRT', ['grt.read', 'group.read', 'branch.read'], ['sales.see']),
  edit('grt', 'GRT', ['grt.write', 'document.upload']),
  special('grt', 'done', 'GRT', 'GRT done', ['grt.done'], ['grt.edit']),
  see('approval', 'Loan Approval', ['approval.read'], ['sales.see']),
  special('approval', 'decide', 'Loan Approval', 'Approve or reject', ['approval.decide', 'credit_report.view']),
  see('disbursement', 'Disbursement', ['disbursement.read', 'loan.read', 'branch.read', 'document.view', 'generated_document.create']),
  edit('disbursement', 'Disbursement', ['disbursement.edit', 'document.upload']),
  special('disbursement', 'pay', 'Disbursement', 'Pay out', ['disbursement.prepare'], ['disbursement.edit']),
  see('collection', 'Collection', ['collection.read', 'loan.read', 'branch.read', 'document.view', 'generated_document.create']),
  edit('collection', 'Collection', ['collection.record', 'document.upload']),
  special('collection', 'ask', 'Collection', 'Ask for a reversal', ['reversal.request', 'document.upload']),
  special('collection', 'approve', 'Collection', 'Approve a reversal', ['reversal.decide']),
  see('followup', 'Follow-up and promises', ['overdue.read', 'loan.read', 'branch.read']),
  edit('followup', 'Follow-up and promises', ['followup.write']),
  see('expenses', 'Expenses', ['expense.read', 'branch.read', 'document.view']),
  edit('expenses', 'Expenses', ['expense.write', 'document.upload']),
  special('expenses', 'approve', 'Expenses', 'Approve', ['expense.approve']),
  see('reports', 'Reports', ['report.run', 'branch.read']),
  special('reports', 'export', 'Reports', 'Export', ['report.export']),
  see('attendance', 'Attendance', ['attendance.read']),
  special('attendance', 'all', 'Attendance', 'See all', ['attendance.all']),
  special('attendance', 'correct', 'Attendance', 'Correct', ['attendance.correct'], ['attendance.all']),
];

export const TICK_KEYS: readonly string[] = TICKS.map((t) => t.key);
const TICK = new Map(TICKS.map((t) => [t.key, t]));

/** What every person who can sign in has. */
const ALWAYS: readonly PermissionCode[] = ['notification.read', 'grievance.write', 'agent.read', 'company.read', 'attendance.check'];

/** The ticks given, with the ones they cannot work without. */
export function withNeeded(keys: Iterable<string>): string[] {
  const on = new Set<string>();
  const add = (k: string) => {
    const t = TICK.get(k);
    if (!t) throw new Error(`Unknown right ${k}`);
    if (on.has(k)) return;
    on.add(k);
    t.needs?.forEach(add);
  };
  for (const k of keys) add(k);
  return TICK_KEYS.filter((k) => on.has(k));
}

/**
 * The permission codes of a role made of ticks. Who may record payments and sees all customers also
 * confirms UPI and bank payments that others recorded (K2 R-06); who sees only their own customers
 * hands over the day's cash instead.
 */
export function codesOfTicks(keys: Iterable<string>, seesAll: boolean): PermissionCode[] {
  const on = withNeeded(keys);
  const codes = new Set<PermissionCode>(ALWAYS);
  for (const k of on) for (const c of TICK.get(k)!.codes) codes.add(c);
  if (codes.has('collection.record')) codes.add(seesAll ? 'collection.confirm' : 'handover.submit');
  return PERMISSION_CODES.filter((c) => codes.has(c));
}

/** The ticks that a set of permission codes stands for. */
export const ticksOfCodes = (codes: ReadonlySet<string>): string[] => TICKS.filter((t) => codes.has(t.codes[0]!)).map((t) => t.key);

// ---------- Roles ----------

export const BASE_ROLES = ['ADMIN', 'BRANCH_MANAGER', 'CREDIT_MANAGER', 'FIELD_AGENT', 'CUSTOM'] as const;
export type BaseRole = (typeof BASE_ROLES)[number];
export const isBaseRole = (x: unknown): x is BaseRole => (BASE_ROLES as readonly unknown[]).includes(x);

/** First name of each role that is there from the start. The Admin can rename all but the first. */
export const ROLE_NAMES = { ADMIN: 'Admin', BRANCH_MANAGER: 'Branch Manager', CREDIT_MANAGER: 'Branch Credit Manager', FIELD_AGENT: 'Field Executive' } as const;
export type SystemRole = keyof typeof ROLE_NAMES;

/** Ticks the roles start with (K3, and C-12 for the Field Executive: collect, own customers only). */
export const START_TICKS: Readonly<Record<Exclude<SystemRole, 'ADMIN'>, readonly string[]>> = {
  BRANCH_MANAGER: ['dashboard.see', 'verification.edit', 'verification.paid', 'customers.edit', 'customers.mobile', 'sales.edit', 'grt.done', 'collection.see', 'followup.see', 'expenses.see', 'reports.export', 'attendance.see'],
  CREDIT_MANAGER: ['dashboard.see', 'verification.see', 'customers.mobile', 'sales.see', 'grt.see', 'disbursement.pay', 'collection.edit', 'collection.ask', 'followup.edit', 'expenses.edit', 'reports.export', 'attendance.see'],
  FIELD_AGENT: ['dashboard.see', 'customers.mobile', 'collection.edit', 'collection.ask', 'followup.edit', 'attendance.see'],
};

export const SYSTEM_ROLES: ReadonlyArray<{ code: SystemRole; name: string; base_role: SystemRole; sees_all: boolean }> = (Object.keys(ROLE_NAMES) as SystemRole[]).map((r) => ({ code: r, name: ROLE_NAMES[r], base_role: r, sees_all: r !== 'FIELD_AGENT' }));

/**
 * What the Admin does not do (K3). Everything else is the Admin's. Since decision 0027 the Admin also adds
 * customers, runs the checks and applies for loans; that one person never creates a loan and approves or
 * pays it is checked on each loan (`whyNotDecide` and `whyNotPay`), not by taking these rights away. Giving the money is the Branch Credit Manager's work; the Admin
 * may do it in their absence, with a reason that is kept (C-27).
 */
const NOT_ADMIN: readonly PermissionCode[] = [
  'expense.write', 'collection.record', 'reversal.request', 'handover.submit', 'followup.write', 'grt.write', 'grt.done',
];

export function permissionsForBaseRole(role: SystemRole): PermissionCode[] {
  return role === 'ADMIN' ? PERMISSION_CODES.filter((c) => !NOT_ADMIN.includes(c)) : codesOfTicks(START_TICKS[role], role !== 'FIELD_AGENT');
}
