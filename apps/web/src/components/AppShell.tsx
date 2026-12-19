import { AGENT_BOTTOM_BAR, NAVIGATION, type NavItem } from '@newwin/contracts';
import { useEffect, useState, type ReactNode } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router';
import { useSession } from '../session';
import { Icon } from './icons';
import { cx } from './ui';

export function useNav(): NavItem[] {
  const { can } = useSession();
  return NAVIGATION.filter((n) => n.anyOf.length === 0 || can(...n.anyOf));
}

export function DummyDataBanner() {
  return null;
}

function SideNav({ collapsed, onNavigate }: { collapsed: boolean; onNavigate?: () => void }) {
  const { session, can } = useSession();
  const items = useNav();
  const isAgent = session?.base_role === 'FIELD_AGENT';
  const location = useLocation();
  const activeParent = items.find((n) => {
    if (location.pathname === n.path) return true;
    const kids = n.children?.filter((c) => c.anyOf.length === 0 || can(...c.anyOf)) ?? [];
    return kids.some((c) => location.pathname === c.path || location.pathname.startsWith(`${c.path}/`));
  })?.key;
  const [open, setOpen] = useState<Set<string>>(() => (activeParent ? new Set([activeParent]) : new Set()));
  useEffect(() => { if (activeParent) setOpen((s) => (s.has(activeParent) ? s : new Set([...s, activeParent]))); }, [activeParent]);
  const toggle = (key: string) => setOpen((s) => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  return (
    <nav aria-label="Main" className="flex flex-col gap-0.5 p-2">
      {items.map((n) => {
        const label = isAgent && n.agentLabel ? n.agentLabel : n.label;
        const children = n.children?.filter((c) => c.anyOf.length === 0 || can(...c.anyOf)) ?? [];
        const hasChildren = children.length >= 1;
        const expanded = open.has(n.key);
        return (
          <div key={n.key}>
            <div className="flex items-stretch">
              <NavLink
                to={n.path}
                end={n.path === '/'}
                onClick={onNavigate}
                title={collapsed ? label : undefined}
                className={({ isActive }) =>
                  cx('flex min-h-11 flex-1 items-center gap-3 rounded-[8px] px-3 text-sm', isActive ? 'bg-primary-soft font-semibold text-primary' : 'text-ink hover:bg-bg', collapsed && 'justify-center px-0')
                }
              >
                <Icon name={n.key} />
                {!collapsed && <span className="flex-1">{label}</span>}
                {!collapsed && !hasChildren && n.slice > 1 && <span className="text-[11px] text-muted">S{n.slice}</span>}
              </NavLink>
              {!collapsed && hasChildren && (
                <button
                  type="button"
                  aria-label={`${expanded ? 'Hide' : 'Show'} ${label} sub items`}
                  aria-expanded={expanded}
                  onClick={() => toggle(n.key)}
                  className="ml-1 grid min-h-11 w-8 place-items-center rounded-[8px] text-muted hover:bg-bg hover:text-ink"
                >
                  <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" className={cx('transition-transform', expanded && 'rotate-180')}>
                    <path d="M4 6 L8 10 L12 6" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
              )}
            </div>
            {!collapsed && hasChildren && expanded && (
              <div className="ml-8 flex flex-col">
                {children.map((c) => (
                  <NavLink key={c.path} to={c.path} end onClick={onNavigate} className={({ isActive }) => cx('flex min-h-9 items-center rounded-[8px] px-3 text-sm', isActive ? 'font-semibold text-primary' : 'text-muted hover:text-ink')}>
                    {c.label}
                  </NavLink>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </nav>
  );
}

function UserMenu() {
  const { session, signOut } = useSession();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  if (!session) return null;
  return (
    <div className="flex items-center gap-3">
      <div className="hidden text-right sm:block">
        <p className="text-sm font-medium leading-tight">{session.full_name}</p>
        <p className="text-xs text-muted">{session.base_role === 'ADMIN' ? 'Admin' : 'Field agent'}</p>
      </div>
      <button
        type="button"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            await signOut();
          } finally {
            navigate('/login');
          }
        }}
        className="min-h-11 rounded-[8px] border border-line px-3 text-sm hover:bg-bg"
      >
        Sign out
      </button>
    </div>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const { session } = useSession();
  const [drawer, setDrawer] = useState(false);
  const location = useLocation();
  const isAgent = session?.base_role === 'FIELD_AGENT';
  useEffect(() => setDrawer(false), [location.pathname]);

  return (
    <div className="min-h-dvh">
      <DummyDataBanner />
      <div className="flex">
        {/* 240 px at 1200 and up; icons only from 768 to 1199; drawer below 768 (§28.3). */}
        <aside className="nw-sidebar sticky top-0 hidden h-dvh w-16 shrink-0 overflow-y-auto border-r border-line bg-surface md:block xl:w-60">
          <div className="flex h-14 items-center justify-center border-b border-line px-4 xl:justify-start">
            <span className="text-base font-bold text-primary xl:hidden">NW</span>
            <span className="hidden text-base font-bold text-primary xl:inline">New Win CRM</span>
          </div>
          <div className="xl:hidden">
            <SideNav collapsed />
          </div>
          <div className="hidden xl:block">
            <SideNav collapsed={false} />
          </div>
        </aside>

        {drawer && (
          <div className="fixed inset-0 z-40 md:hidden" role="dialog" aria-modal="true" aria-label="Menu">
            <button type="button" className="absolute inset-0 bg-ink/40" aria-label="Close menu" onClick={() => setDrawer(false)} />
            <div className="absolute inset-y-0 left-0 w-72 max-w-[85%] overflow-y-auto bg-surface shadow-xl">
              <div className="flex h-14 items-center justify-between border-b border-line px-4">
                <span className="font-bold text-primary">New Win CRM</span>
                <button type="button" className="grid size-11 place-items-center" aria-label="Close menu" onClick={() => setDrawer(false)}>
                  <Icon name="close" />
                </button>
              </div>
              <SideNav collapsed={false} onNavigate={() => setDrawer(false)} />
            </div>
          </div>
        )}

        <div className="flex min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-3 border-b border-line bg-surface px-4 md:px-6">
            <div className="flex items-center gap-2">
              <button type="button" className="grid size-11 place-items-center md:hidden" aria-label="Open menu" onClick={() => setDrawer(true)}>
                <Icon name="menu" />
              </button>
              <span className="font-bold text-primary md:hidden">New Win</span>
            </div>
            <UserMenu />
          </header>
          <main className={cx('flex-1 px-4 py-6 md:px-6', isAgent && 'pb-24 md:pb-6')}>{children}</main>
        </div>
      </div>

      {isAgent && (
        <nav aria-label="Agent" className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-line bg-surface md:hidden">
          {AGENT_BOTTOM_BAR.map((b) => (
            <NavLink
              key={b.path}
              to={b.path}
              end={b.path === '/'}
              className={({ isActive }) => cx('flex min-h-14 flex-col items-center justify-center gap-0.5 text-[11px]', isActive ? 'font-semibold text-primary' : 'text-muted')}
            >
              <Icon name={b.label === 'Home' ? 'home' : b.label === 'Collect' ? 'collection' : b.label.toLowerCase()} />
              {b.label}
            </NavLink>
          ))}
        </nav>
      )}
    </div>
  );
}
