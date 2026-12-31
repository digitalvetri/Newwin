import type { PermissionCode } from './permissions.js';

/**
 * The menu (NEWWIN_FINAL A3). What a person sees follows the ticks of the role, never its name.
 * Profile stands under the photo.
 */
export interface NavItem {
  readonly key: string;
  readonly label: string;
  /** For the narrow bar on a phone. */
  readonly short?: string;
  readonly path: string;
  /** Shown when the user holds any of these permissions. */
  readonly anyOf: readonly PermissionCode[];
  /** Needed to open `path` itself; without it the item opens its first visible child instead. */
  readonly pathAnyOf?: readonly PermissionCode[];
  readonly children?: readonly { label: string; path: string; anyOf: readonly PermissionCode[] }[];
}

export const NAVIGATION: readonly NavItem[] = [
  { key: 'dashboard', label: 'Dashboard', short: 'Home', path: '/', anyOf: ['dashboard.view'] },
  { key: 'verification', label: 'Verification', short: 'Verify', path: '/verification', anyOf: ['verification.read'] },
  { key: 'customers', label: 'Customers', path: '/customers', anyOf: ['customer.read'] },
  { key: 'sales', label: 'Sales', path: '/sales', anyOf: ['application.read', 'application.write'], children: [{ label: 'Groups', path: '/sales/groups', anyOf: ['group.read'] }, { label: 'Centers', path: '/sales/centers', anyOf: ['application.read'] }] },
  { key: 'approval', label: 'Loan Approval', short: 'Approve', path: '/approval', anyOf: ['approval.read', 'policy.manage'], pathAnyOf: ['approval.read'], children: [{ label: 'Interest policies', path: '/approval/policies', anyOf: ['policy.manage'] }] },
  {
    key: 'disbursement', label: 'Disbursement', short: 'Pay out', path: '/disbursement', anyOf: ['disbursement.read'],
    children: [{ label: 'Loans', path: '/disbursement/loans', anyOf: ['disbursement.read'] }, { label: 'Reconciliation', path: '/disbursement/reconciliation', anyOf: ['disbursement.authorise'] }],
  },
  { key: 'collection', label: 'Collection', short: 'Collect', path: '/collection', anyOf: ['collection.read', 'collection.record', 'overdue.read'], pathAnyOf: ['collection.read', 'collection.record'], children: [{ label: 'Overdue', path: '/overdue', anyOf: ['overdue.read'] }] },
  { key: 'expenses', label: 'Expenses', path: '/expenses', anyOf: ['expense.read'] },
  { key: 'reports', label: 'Reports', path: '/reports', anyOf: ['report.run'] },
  { key: 'attendance', label: 'Attendance', short: 'Days', path: '/attendance', anyOf: ['attendance.read'] },
  {
    key: 'settings', label: 'Settings', path: '/settings', anyOf: ['settings.manage'],
    children: [
      { label: 'Company details', path: '/settings/company', anyOf: ['settings.manage'] },
      { label: 'Branches', path: '/settings/branches', anyOf: ['branch.manage'] },
      { label: 'Users and Roles', path: '/settings/users', anyOf: ['user.manage'] },
      { label: 'Loan products', path: '/settings/products', anyOf: ['product.manage'] },
      { label: 'Integrations', path: '/settings/integrations', anyOf: ['settings.manage'] },
      { label: 'Audit log', path: '/settings/audit', anyOf: ['audit.read'] },
    ],
  },
];

/** The four pages a person uses most, for the bar at the bottom of a phone. */
const MOST_USED = ['dashboard', 'collection', 'customers', 'sales', 'verification', 'disbursement', 'approval', 'expenses', 'reports', 'attendance'];
export function bottomBar(can: (...anyOf: PermissionCode[]) => boolean): NavItem[] {
  return MOST_USED.map((k) => NAVIGATION.find((n) => n.key === k)!).filter((n) => can(...n.anyOf)).slice(0, 4);
}

/** The first page after signing in: the Dashboard, or the first page the person may open. */
export const firstPage = (can: (...anyOf: PermissionCode[]) => boolean): string => NAVIGATION.find((n) => can(...n.anyOf))?.path ?? '/profile';
