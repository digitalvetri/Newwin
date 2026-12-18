import { NAVIGATION } from '@newwin/contracts';
import { Link, useLocation } from 'react-router';
import { EmptyState, PageHeader } from '../components/ui';
import { useNav } from '../components/AppShell';
import { useSession } from '../session';

export function NotFoundPage() {
  const { pathname } = useLocation();
  return (
    <>
      <PageHeader title="Page not found" />
      <EmptyState title={`Nothing at ${pathname}`} action={<Link className="text-primary underline" to="/">Go to the start page</Link>}>
        The page may have moved, or you may not have access to it.
      </EmptyState>
    </>
  );
}

/** Phone "More" tab for agents: every menu entry they can open. */
export function MorePage() {
  const items = useNav();
  const { session } = useSession();
  return (
    <>
      <PageHeader title="More" />
      <ul className="divide-y divide-line rounded-[8px] border border-line bg-surface">
        {items.map((n) => (
          <li key={n.key}>
            <Link to={n.path} className="flex min-h-12 items-center justify-between px-4 text-sm">
              {session?.base_role === 'FIELD_AGENT' && n.agentLabel ? n.agentLabel : n.label}
              {n.slice > 1 && <span className="text-xs text-muted">Slice {n.slice}</span>}
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}
