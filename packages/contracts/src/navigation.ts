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
  readonly children?: readonly { label: string; path: string; anyOf: readonly PermissionCode[]; adminOnly?: boolean; agentOnly?: boolean }[];
}

export const NAVIGATION: readonly NavItem[] = [
  { key: 'dashboard', label: 'Dashboard', agentLabel: 'My dashboard', path: '/', anyOf: ['dashboard.view'], slice: 8 },
  { key: 'verification', label: 'Verification', agentLabel: 'My verifications', path: '/verification', anyOf: ['verification.read'], slice: 5 },
  { key: 'customers', label: 'Customers', agentLabel: 'My customers', path: '/customers', anyOf: ['customer.read'], slice: 3 },
  { key: 'sales', label: 'Sales', path: '/sales', anyOf: ['application.read', 'application.write'], slice: 5 },
  {
    key: 'approval',
    label: 'Loan Approval',
    path: '/approval',
    anyOf: ['approval.decide', 'policy.manage'],
    // The heading itself opens the approval queue; there is no separate "Queue" item.
    pathAnyOf: ['approval.decide'],
    slice: 6,
    children: [{ label: 'Interest policies', path: '/approval/policies', anyOf: ['policy.manage'] }],
  },
  {
    key: 'disbursement',
    label: 'Disbursement',
    agentLabel: 'Loans',
    path: '/disbursement',
    anyOf: ['disbursement.prepare', 'disbursement.authorise', 'loan.read'],
    slice: 6,
    children: [
      { label: 'Disbursements', path: '/disbursement', anyOf: ['disbursement.prepare', 'disbursement.authorise'], adminOnly: true },
      { label: 'Loans', path: '/disbursement/loans', anyOf: ['loan.read'] },
      { label: 'Reconciliation', path: '/disbursement/reconciliation', anyOf: ['disbursement.authorise'], adminOnly: true },
    ],
  },
  {
    key: 'collection',
    label: 'Collection',
    path: '/collection',
    anyOf: ['collection.read', 'collection.record'],
    slice: 7,
    children: [
      { label: 'Today', path: '/collection/today', anyOf: ['collection.record'] },
      { label: 'Payments', path: '/collection/payments', anyOf: ['collection.read'] },
    ],
  },
  { key: 'overdue', label: 'Overdue Management', agentLabel: 'Overdue', path: '/overdue', anyOf: ['overdue.read'], slice: 7 },
  {
    key: 'agents',
    label: 'Field Agents',
    path: '/agents',
    anyOf: ['agent.manage', 'assignment.manage'],
    slice: 1,
    children: [
      { label: 'Agents', path: '/agents', anyOf: ['agent.manage'] },
      { label: 'Assignments', path: '/agents/assignments', anyOf: ['assignment.manage'] },
    ],
  },
  { key: 'reports', label: 'Reports', path: '/reports', anyOf: ['report.run'], slice: 8 },
  {
    key: 'settings',
    label: 'Settings',
    path: '/settings',
    anyOf: ['settings.manage', 'branch.manage', 'user.manage', 'audit.read', 'template.manage'],
    slice: 1,
    children: [
      { label: 'Organization', path: '/settings/organization', anyOf: ['settings.manage'] },
      { label: 'Branches and centers', path: '/settings/branches', anyOf: ['branch.manage'] },
      { label: 'Users', path: '/settings/users', anyOf: ['user.manage'] },
      { label: 'Holidays', path: '/settings/holidays', anyOf: ['settings.manage'] },
      { label: 'System settings', path: '/settings/system', anyOf: ['settings.manage'] },
      { label: 'Document templates', path: '/settings/templates', anyOf: ['template.manage'] },
      { label: 'Audit log', path: '/settings/audit', anyOf: ['audit.read'] },
    ],
  },
  { key: 'profile', label: 'Profile', path: '/profile', anyOf: [], slice: 1 },
];

/** Phone bottom bar for agents (§5.1). */
export const AGENT_BOTTOM_BAR = [
  { label: 'Home', path: '/' },
  { label: 'Customers', path: '/customers' },
  { label: 'Sales', path: '/sales' },
  { label: 'Collect', path: '/collection' },
  { label: 'More', path: '/more' },
] as const;
