import type { ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import { cx } from '../components/ui';
import { useSession } from '../session';
import type { PermissionCode } from '@newwin/contracts';
import { AgentsPage } from './agents';
import { UsersPage } from './admin';
import { BranchesPage, OrganizationPage } from './organization';

interface Tab {
  key: string;
  label: string;
  anyOf: PermissionCode[];
  page: () => ReactNode;
}

/** Decision 0014: settings pages that belong together share one menu item, with tabs. */
function TabbedSettings({ tabs }: { tabs: Tab[] }) {
  const { can } = useSession();
  const [params, setParams] = useSearchParams();
  const visible = tabs.filter((t) => can(...t.anyOf));
  const current = visible.find((t) => t.key === params.get('tab')) ?? visible[0];
  if (!current) return null;
  return (
    <div className="flex flex-col gap-4">
      {visible.length > 1 && (
        <div role="tablist" aria-label="Sections" className="flex w-fit gap-1 rounded-full border border-line bg-surface p-1">
          {visible.map((t) => (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={t.key === current.key}
              onClick={() => setParams({ tab: t.key }, { replace: true })}
              className={cx('min-h-10 rounded-full px-4 text-sm', t.key === current.key ? 'bg-primary font-semibold text-white' : 'text-muted hover:text-ink')}
            >
              {t.label}
            </button>
          ))}
        </div>
      )}
      <div role="tabpanel">{current.page()}</div>
    </div>
  );
}

export function CompanyBranchesPage() {
  return (
    <TabbedSettings
      tabs={[
        { key: 'company', label: 'Company details', anyOf: ['settings.manage'], page: () => <OrganizationPage /> },
        { key: 'branches', label: 'Branches and centers', anyOf: ['branch.manage', 'branch.read'], page: () => <BranchesPage /> },
      ]}
    />
  );
}

export function UsersAgentsPage() {
  return (
    <TabbedSettings
      tabs={[
        { key: 'agents', label: 'Field agents', anyOf: ['agent.manage'], page: () => <AgentsPage /> },
        { key: 'admins', label: 'Office users', anyOf: ['user.manage'], page: () => <UsersPage /> },
      ]}
    />
  );
}
