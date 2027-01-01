import { bottomBar, firstPage, NAVIGATION, type NavItem } from '@newwin/contracts';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router';
import { useSession } from '../session';
import { CheckInBar } from './check-in-bar';
import { Icon } from './icons';
import { Avatar, cx, fmtDate } from './ui';

export function useNav(): NavItem[] {
  const { can } = useSession();
  return NAVIGATION.filter((n) => can(...n.anyOf));
}

/** True when `path` is `base` or a page under it. */
const within = (path: string, base: string) => (base === '/' ? path === '/' : path === base || path.startsWith(`${base}/`));

function Brand({ folded }: { folded?: boolean }) {
  return (
    <span className="flex items-center gap-3">
      <img src="/logo-gold.svg" alt="" width={44} height={44} className="size-11 shrink-0" />
      <span className={cx('leading-tight', folded && 'hidden xl:block')}>
        <span className="block text-lg font-bold tracking-[0.06em] text-gold">NEWWIN</span>
        <span className="block text-xs text-cream">Microfinance</span>
      </span>
    </span>
  );
}

/** Only the group that holds the current page is open, so the menu fits on one screen. */
function SideNav({ folded, onNavigate }: { folded?: boolean; onNavigate?: () => void }) {
  const { can } = useSession();
  const items = useNav();
  const { pathname } = useLocation();
  const [opened, setOpened] = useState<string | null>(null);
  return (
    <nav aria-label="Main" className="relative flex flex-col gap-1 px-3 py-4">
      {items.map((n) => {
        const children = n.children?.filter((c) => can(...c.anyOf)) ?? [];
        const to = n.pathAnyOf && !can(...n.pathAnyOf) && children[0] ? children[0].path : n.path;
        const here = within(pathname, n.path) || children.some((c) => within(pathname, c.path));
        const open = children.length > 0 && (opened === n.key || (opened === null && here));
        const text = cx(folded && 'hidden xl:block');
        return (
          <div key={n.key}>
            <div className="flex items-center">
              <NavLink
                to={to}
                end={n.path === '/'}
                aria-current={here ? 'page' : undefined}
                title={folded ? n.label : undefined}
                onClick={() => { setOpened(n.key); onNavigate?.(); }}
                className={cx(
                  'relative flex min-h-11 flex-1 items-center gap-3 rounded-[var(--radius-control)] px-3 text-sm transition-colors duration-150 focus-visible:outline-gold',
                  folded && 'justify-center xl:justify-start',
                  here ? 'bg-white/8 font-semibold text-gold before:absolute before:inset-y-2 before:left-0 before:w-0.5 before:rounded-full before:bg-gold' : 'text-white hover:bg-white/8',
                )}
              >
                <Icon name={n.key} className="size-5 shrink-0 text-gold" />
                <span className={cx('flex-1', text)}>{n.label}</span>
              </NavLink>
              {children.length > 0 && (
                <button type="button" aria-expanded={open} aria-label={`${open ? 'Hide' : 'Show'} ${n.label} pages`} onClick={() => setOpened(open ? '' : n.key)} className={cx('size-10 shrink-0 place-items-center rounded-[var(--radius-control)] text-cream hover:bg-white/8 focus-visible:outline-gold', folded ? 'hidden xl:grid' : 'grid')}>
                  <Icon name="chevron" className={cx('size-4 transition-transform duration-150', open && 'rotate-90')} />
                </button>
              )}
            </div>
            {open && (
              <div className={cx('ml-8 mt-1 flex-col border-l border-gold/30 pl-2', folded ? 'hidden xl:flex' : 'flex')}>
                {children.map((c) => (
                  <NavLink key={c.path} to={c.path} end onClick={onNavigate} className={({ isActive }) => cx('flex min-h-9 items-center rounded-[var(--radius-control)] px-3 text-sm focus-visible:outline-gold', isActive ? 'font-semibold text-gold' : 'text-cream hover:text-white')}>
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

/** Header search: opens the customer list filtered by name, customer ID or mobile. */
function HeaderSearch() {
  const { can } = useSession();
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  if (!can('customer.read')) return null;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const v = q.trim();
    navigate(v ? `/customers?q=${encodeURIComponent(v)}` : '/customers');
  };
  return (
    <form role="search" onSubmit={submit} className="hidden w-full max-w-sm lg:block">
      <label className="flex min-h-11 items-center gap-2 rounded-[var(--radius-control)] border border-line bg-bg px-3 text-muted focus-within:border-primary focus-within:bg-surface">
        <Icon name="search" className="size-4 shrink-0" />
        <input value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search customers by name, customer ID or mobile" placeholder="Name, customer ID or mobile" className="w-full bg-transparent text-sm text-ink outline-none placeholder:text-muted" />
      </label>
    </form>
  );
}

/** The photo and name; a press opens Profile and Sign out. */
function UserMenu() {
  const { session, signOut } = useSession();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => { if (e instanceof KeyboardEvent ? e.key === 'Escape' : !box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', away);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', away); };
  }, [open]);
  if (!session) return null;
  const item = 'flex min-h-11 w-full items-center px-4 text-left text-sm hover:bg-bg';
  return (
    <div ref={box} className="relative shrink-0">
      <button type="button" aria-haspopup="menu" aria-expanded={open} aria-label={`${session.full_name}, open the menu`} onClick={() => setOpen(!open)} className="flex min-h-11 items-center gap-3 rounded-[var(--radius-control)] px-1 text-left hover:bg-bg sm:px-2">
        <Avatar id={session.user_id} name={session.full_name} photo={session.photo_file_id} />
        <span className="hidden max-w-44 sm:block">
          <span className="block truncate text-sm font-semibold leading-tight">{session.full_name}</span>
          <span className="block truncate text-xs text-muted">{session.role_name}{session.cover_until && `, until ${fmtDate(session.cover_until)}`}</span>
        </span>
      </button>
      {open && (
        <div role="menu" className="nw-fade-in absolute right-0 top-full z-40 mt-1 w-52 overflow-hidden rounded-card border border-line bg-surface py-1 shadow-card">
          <Link role="menuitem" to="/profile" onClick={() => setOpen(false)} className={item}>Profile</Link>
          <button role="menuitem" type="button" disabled={busy} className={item} onClick={async () => { setBusy(true); try { await signOut(); } finally { navigate('/login'); } }}>Sign out</button>
        </div>
      )}
    </div>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const [drawer, setDrawer] = useState(false);
  const { pathname } = useLocation();
  const { can } = useSession();
  const items = useNav();
  const bar = bottomBar(can);
  const page = pathname.startsWith('/profile') ? 'Profile' : items.find((n) => within(pathname, n.path) || n.children?.some((c) => within(pathname, c.path)))?.label ?? '';
  useEffect(() => { setDrawer(false); window.scrollTo(0, 0); }, [pathname]);
  useEffect(() => {
    if (!drawer) return;
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setDrawer(false); };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [drawer]);

  return (
    <div className="flex min-h-dvh">
      {/* 240 px wide on a desktop, icons only on a laptop, slides in on a phone. */}
      <aside className="nw-sidebar nw-cherry sticky top-0 hidden h-dvh w-[76px] shrink-0 overflow-y-auto border-r border-gold md:block xl:w-60">
        <div className="relative flex min-h-full flex-col">
          <div aria-hidden className="nw-kolam" />
          <Link to="/" aria-label="NEWWIN Microfinance, first page" className="relative flex h-20 items-center justify-center px-4 focus-visible:outline-gold xl:justify-start"><Brand folded /></Link>
          <SideNav folded />
        </div>
      </aside>

      {drawer && (
        <div className="fixed inset-0 z-40 md:hidden" role="dialog" aria-modal="true" aria-label="Menu">
          <button type="button" tabIndex={-1} className="absolute inset-0 bg-ink/50" aria-label="Close the menu" onClick={() => setDrawer(false)} />
          <div className="nw-sidebar nw-cherry nw-slide-in absolute inset-y-0 left-0 w-72 max-w-[85%] overflow-y-auto border-r border-gold">
            <div className="relative flex min-h-full flex-col">
              <div aria-hidden className="nw-kolam" />
              <div className="relative flex h-20 items-center justify-between pl-4 pr-2">
                <Brand />
                <button type="button" autoFocus className="grid size-11 place-items-center text-cream focus-visible:outline-gold" aria-label="Close the menu" onClick={() => setDrawer(false)}><Icon name="close" /></button>
              </div>
              <SideNav onNavigate={() => setDrawer(false)} />
            </div>
          </div>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-4 border-b border-gold bg-surface px-3 md:px-8">
          <div className="flex min-w-0 items-center gap-1">
            <button type="button" className="grid size-11 shrink-0 place-items-center md:hidden" aria-label="Open the menu" onClick={() => setDrawer(true)}><Icon name="menu" /></button>
            <p className="truncate text-base font-semibold">{page}</p>
          </div>
          <div className="flex min-w-0 flex-1 items-center justify-end gap-3"><HeaderSearch /><UserMenu /></div>
        </header>
        <main className="mx-auto w-full max-w-[1440px] flex-1 px-4 pb-24 pt-6 md:px-8 md:pb-8">
          {pathname === firstPage(can) && <CheckInBar />}
          {children}
        </main>
      </div>

      <nav aria-label="Most used pages" className="fixed inset-x-0 bottom-0 z-30 flex border-t border-gold bg-surface md:hidden">
        {bar.map((b) => {
          const here = within(pathname, b.path);
          return (
            <NavLink key={b.key} to={b.path} end={b.path === '/'} className={cx('flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 text-xs', here ? 'font-semibold text-primary' : 'text-muted')}>
              <Icon name={b.key} />
              {b.short ?? b.label}
            </NavLink>
          );
        })}
      </nav>
    </div>
  );
}
