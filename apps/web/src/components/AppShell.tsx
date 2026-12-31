import { AGENT_BOTTOM_BAR, NAVIGATION, ROLE_NAMES, type NavItem } from '@newwin/contracts';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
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

const SECTIONS = ['Work', 'Loans', 'Money', 'General'] as const;

/** True when `path` is `base` or a page under it. */
const within = (path: string, base: string) => base !== '/' && (path === base || path.startsWith(`${base}/`));

/**
 * Decision 0014: items sit under four headings; only the group holding the current page
 * stays open, so the menu fits on one screen without scrolling.
 */
function SideNav({ collapsed, onNavigate }: { collapsed: boolean; onNavigate?: () => void }) {
  const { session, can } = useSession();
  const items = useNav();
  const { pathname } = useLocation();
  const [opened, setOpened] = useState<string | null>(null);
  const isAgent = session?.base_role === 'FIELD_AGENT';
  const groups = SECTIONS.map((title) => ({ title, items: items.filter((n) => n.section === title) })).filter((g) => g.items.length > 0);
  return (
    <nav aria-label="Main" className="flex flex-col gap-3 p-3">
      {groups.map((g) => (
        <div key={g.title} className="flex flex-col gap-0.5">
          {!collapsed && <p className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">{g.title}</p>}
          {g.items.map((n) => {
            const label = isAgent && n.agentLabel ? n.agentLabel : n.label;
            const children = n.children?.filter((c) => c.anyOf.length === 0 || can(...c.anyOf)) ?? [];
            // A heading whose own page the user may not open leads to its first page they may.
            const to = n.pathAnyOf && !can(...n.pathAnyOf) && children[0] ? children[0].path : n.path;
            // Sub-items are listed unless the only one is the heading's own page.
            const listChildren = children.length > 1 || (children.length === 1 && children[0]!.path !== to);
            const here = within(pathname, n.path) || children.some((c) => within(pathname, c.path));
            const open = listChildren && (opened === n.key || (opened === null && here));
            return (
              <div key={n.key}>
                <div className="flex items-center">
                  <NavLink
                    to={to}
                    end={n.path === '/'}
                    onClick={() => {
                      setOpened(n.key);
                      onNavigate?.();
                    }}
                    title={collapsed ? label : undefined}
                    className={({ isActive }) =>
                      cx(
                        'relative flex min-h-10 flex-1 items-center gap-3 rounded-[var(--radius-control)] px-3 text-sm transition-colors',
                        isActive || here ? 'bg-primary-soft font-semibold text-primary before:absolute before:-left-3 before:top-2 before:bottom-2 before:w-1 before:rounded-r-full before:bg-primary' : 'text-ink hover:bg-bg',
                        collapsed && 'justify-center px-0',
                      )
                    }
                  >
                    <Icon name={n.key} />
                    {!collapsed && <span className="flex-1">{label}</span>}
                  </NavLink>
                  {!collapsed && listChildren && (
                    <button
                      type="button"
                      aria-expanded={open}
                      aria-label={`${open ? 'Hide' : 'Show'} ${label} pages`}
                      onClick={() => setOpened(open ? '' : n.key)}
                      className="grid size-10 shrink-0 place-items-center rounded-[var(--radius-control)] text-muted hover:bg-bg hover:text-ink"
                    >
                      <Icon name="chevron" className={cx('size-4 transition-transform', open && 'rotate-90')} />
                    </button>
                  )}
                </div>
                {!collapsed && open && (
                  <div className="ml-9 mt-0.5 flex flex-col border-l border-line pl-2">
                    {children.map((c) => (
                      <NavLink key={c.path} to={c.path} end onClick={onNavigate} className={({ isActive }) => cx('flex min-h-9 items-center rounded-[var(--radius-control)] px-3 text-sm', isActive ? 'font-semibold text-primary' : 'text-muted hover:text-ink')}>
                        {c.label}
                      </NavLink>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ))}
    </nav>
  );
}

/** Header search: opens the customer list filtered by name, customer ID or mobile. */
function HeaderSearch() {
  const { can } = useSession();
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  if (!can('customer.read')) return <span />;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const v = q.trim();
    navigate(v ? `/customers?q=${encodeURIComponent(v)}` : '/customers');
  };
  return (
    <form role="search" onSubmit={submit} className="hidden w-full max-w-md md:block">
      <label className="flex min-h-11 items-center gap-2 rounded-full border border-line bg-bg px-4 text-muted focus-within:border-primary focus-within:bg-surface">
        <Icon name="search" className="size-4 shrink-0" />
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          aria-label="Search customers by name, customer ID or mobile"
          placeholder="Search customers: name, ID or mobile"
          className="w-full bg-transparent text-sm text-ink outline-none placeholder:text-muted"
        />
      </label>
    </form>
  );
}

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter((w) => /^[A-Za-z]/.test(w) && w !== 'DUMMY')
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('') || '?';

function UserMenu() {
  const { session, signOut } = useSession();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  if (!session) return null;
  return (
    <div className="flex items-center gap-3">
      <div className="flex items-center gap-2.5">
        <span className="grid size-10 place-items-center rounded-full bg-primary-soft text-sm font-semibold text-primary" aria-hidden>
          {initials(session.full_name)}
        </span>
        <div className="hidden sm:block">
          <p className="text-sm font-semibold leading-tight">{session.full_name}</p>
          <p className="text-xs text-muted">{ROLE_NAMES[session.base_role]}{session.cover_until && `, until ${session.cover_until.split('-').reverse().join('-')}`}</p>
        </div>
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
        className="min-h-11 rounded-full border border-line px-4 text-sm hover:bg-bg"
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
        <aside className="nw-sidebar sticky top-0 hidden h-dvh w-[72px] shrink-0 overflow-y-auto border-r border-line bg-surface md:block xl:w-60">
          <div className="flex h-16 items-center justify-center gap-2.5 px-4 xl:justify-start xl:px-5">
            <img src="/logo-64.png" alt="" width={36} height={36} className="size-9 shrink-0 object-contain" />
            <span className="hidden text-lg font-bold tracking-tight text-ink xl:inline">New Win CRM</span>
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
              <div className="flex h-16 items-center justify-between px-4">
                <span className="flex items-center gap-2.5 font-bold text-ink">
                  <img src="/logo-64.png" alt="" width={36} height={36} className="size-9 shrink-0 object-contain" />
                  New Win CRM
                </span>
                <button type="button" className="grid size-11 place-items-center" aria-label="Close menu" onClick={() => setDrawer(false)}>
                  <Icon name="close" />
                </button>
              </div>
              <SideNav collapsed={false} onNavigate={() => setDrawer(false)} />
            </div>
          </div>
        )}

        <div className="flex min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-4 border-b border-line bg-surface/95 px-4 backdrop-blur md:px-8">
            <div className="flex items-center gap-2 md:hidden">
              <button type="button" className="grid size-11 place-items-center" aria-label="Open menu" onClick={() => setDrawer(true)}>
                <Icon name="menu" />
              </button>
              <span className="flex items-center gap-2 font-bold text-primary"><img src="/logo-64.png" alt="" width={28} height={28} className="size-7 object-contain" />New Win</span>
            </div>
            <HeaderSearch />
            <UserMenu />
          </header>
          <main className={cx('mx-auto w-full max-w-[1440px] flex-1 px-4 py-6 md:px-8 md:py-8', isAgent && 'pb-24 md:pb-8')}>{children}</main>
        </div>
      </div>

      {isAgent && (
        <nav aria-label="Agent" className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-line bg-surface md:hidden">
          {AGENT_BOTTOM_BAR.map((b) => (
            <NavLink
              key={b.path}
              to={b.path}
              end={b.path === '/'}
              className={({ isActive }) => cx('flex min-h-14 flex-col items-center justify-center gap-0.5 text-xs', isActive ? 'font-semibold text-primary' : 'text-muted')}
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
