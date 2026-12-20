import type { PermissionCode } from './permissions.js';

/**
 * Sidebar from §5.1. Visibility follows permissions, never the role name, so a narrowed
 * admin bundle (for example a cashier) gets the right menu automatically.
 * `slice` is the build slice (§32.4) in which the module's screens arrive.
 */
export interface NavItem {
  readonly key: string;
  readonly label: string;
  readonly agentLabel?: string;
  readonly path: string;
  /** Shown when the user holds any of these permissions. */
  readonly anyOf: readonly PermissionCode[];
  /** Needed to open `path` itself; without it the item opens its first visible child instead. */
  readonly pathAnyOf?: readonly PermissionCode[];
  readonly slice: number;
  /** Sidebar heading the item sits under (decision 0014). */
  readonly section: 'Work' | 'Loans' | 'Money' | 'General';
  readonly children?: readonly { label: string; path: string; anyOf: readonly PermissionCode[]; adminOnly?: boolean; agentOnly?: boolean }[];
}

export const NAVIGATION: readonly NavItem[] = [
  { key: 'dashboard', section: 'Work', label: 'Dashboard', agentLabel: 'My dashboard', path: '/', anyOf: ['dashboard.view'], slice: 8 },
  // Decision 0011: a person is verified before they become a customer.
  { key: 'verification', section: 'Work', label: 'Verification', agentLabel: 'Walk-ins', path: '/verification', anyOf: ['verification.read'], slice: 3 },
  { key: 'customers', section: 'Work', label: 'Customers', agentLabel: 'My customers', path: '/customers', anyOf: ['customer.read'], slice: 3 },
  { key: 'sales', section: 'Work', label: 'Sales', path: '/sales', anyOf: ['application.read', 'application.write'], slice: 5 },
  {
    key: 'approval', section: 'Loans',
    label: 'Loan Approval',
    path: '/approval',
    anyOf: ['approval.decide', 'policy.manage'],
    // The heading itself opens the approval queue; there is no separate "Queue" item.
    pathAnyOf: ['approval.decide'],
    slice: 6,
    children: [{ label: 'Interest policies', path: '/approval/policies', anyOf: ['policy.manage'] }],
  },
  {
    key: 'disbursement', section: 'Loans',
    label: 'Disbursement',
    agentLabel: 'Loans',
    path: '/disbursement',
    anyOf: ['disbursement.prepare', 'disbursement.authorise', 'loan.read'],
    slice: 6,
    children: [
      { label: 'Loans', path: '/disbursement/loans', anyOf: ['loan.read'] },
      { label: 'Reconciliation', path: '/disbursement/reconciliation', anyOf: ['disbursement.authorise'], adminOnly: true },
    ],
  },
  {
    key: 'collection', section: 'Loans',
    label: 'Collection',
    path: '/collection',
    anyOf: ['collection.read', 'collection.record'],
    slice: 7,
    children: [],
  },
  { key: 'overdue', section: 'Loans', label: 'Overdue Management', agentLabel: 'Overdue', path: '/overdue', anyOf: ['overdue.read'], slice: 7 },
  { key: 'expenses', section: 'Money', label: 'Expenses', path: '/expenses', anyOf: ['expense.read'], slice: 8 },
  { key: 'reports', section: 'Money', label: 'Reports', path: '/reports', anyOf: ['report.run'], slice: 8 },
  {
    key: 'settings', section: 'General',
    label: 'Settings',
    path: '/settings',
    anyOf: ['settings.manage', 'branch.manage', 'user.manage', 'audit.read', 'agent.manage', 'assignment.manage', 'product.manage'],
    slice: 1,
    children: [
      { label: 'Company & branches', path: '/settings/company', anyOf: ['settings.manage', 'branch.manage'] },
      { label: 'Users & agents', path: '/settings/users', anyOf: ['user.manage', 'agent.manage'] },
      { label: 'Loan products', path: '/settings/products', anyOf: ['product.manage'] },
      { label: 'Agent assignments', path: '/agents/assignments', anyOf: ['assignment.manage'] },
      { label: 'Integrations', path: '/settings/integrations', anyOf: ['settings.manage'] },
      { label: 'System settings', path: '/settings/system', anyOf: ['settings.manage'] },
      { label: 'Audit log', path: '/settings/audit', anyOf: ['audit.read'] },
    ],
  },
  { key: 'profile', section: 'General', label: 'Profile', path: '/profile', anyOf: [], slice: 1 },
];

/** Phone bottom bar for agents (§5.1). */
export const AGENT_BOTTOM_BAR = [
  { label: 'Home', path: '/' },
  { label: 'Customers', path: '/customers' },
  { label: 'Sales', path: '/sales' },
  { label: 'Collect', path: '/collection' },
  { label: 'More', path: '/more' },
] as const;
