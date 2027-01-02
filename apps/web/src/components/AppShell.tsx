import { bottomBar, firstPage, NAVIGATION, type NavItem } from '@newwin/contracts';
import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router';
import { useSession } from '../session';
import { CheckInBar } from './check-in-bar';
import { GoldPaint, Icon, SolidIcon } from './icons';
import { Avatar, cx, fmtDate } from './ui';
import { useWaiting } from './waiting';
import { Wordmark } from './wordmark';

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
      <span className={cx('leading-tight', folded && 'hidden')}>
        <Wordmark className="w-32" />
        <span className="mt-0.5 block text-sm text-cream">Microfinance</span>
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
    <nav aria-label="Main" className="relative flex flex-col gap-px px-3 pb-4 pt-1">
      {items.map((n) => {
        const children = n.children?.filter((c) => can(...c.anyOf)) ?? [];
        const to = n.pathAnyOf && !can(...n.pathAnyOf) && children[0] ? children[0].path : n.path;
        const here = within(pathname, n.path) || children.some((c) => within(pathname, c.path));
        const open = children.length > 0 && (opened === n.key || (opened === null && here));
        const text = cx(folded && 'hidden');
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
                  'relative flex min-h-11 flex-1 items-center gap-4 rounded-2xl border border-transparent px-3 text-sm transition-colors duration-150 focus-visible:outline-gold',
                  folded && 'justify-center',
                  here ? 'nw-open font-semibold text-white' : 'text-white hover:bg-white/8',
                )}
              >
                <SolidIcon name={n.key} gold className="size-6 shrink-0" />
                <span className={cx('flex-1', text)}>{n.label}</span>
              </NavLink>
              {children.length > 0 && (
                <button type="button" aria-expanded={open} aria-label={`${open ? 'Hide' : 'Show'} ${n.label} pages`} onClick={() => setOpened(open ? '' : n.key)} className={cx('size-10 shrink-0 place-items-center rounded-[var(--radius-control)] text-cream hover:bg-white/8 focus-visible:outline-gold', folded ? 'hidden' : 'grid')}>
                  <Icon name="chevron" className={cx('size-4 transition-transform duration-150', open && 'rotate-90')} />
                </button>
              )}
            </div>
            {open && (
              <div className={cx('ml-8 mt-1 flex-col border-l border-gold/30 pl-2', folded ? 'hidden' : 'flex')}>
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
      <label className="flex min-h-11 items-center gap-3 rounded-full border border-line bg-surface px-4 text-ink shadow-pill focus-within:border-primary">
        <Icon name="search" className="size-5 shrink-0" />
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
      <button type="button" aria-haspopup="menu" aria-expanded={open} aria-label={`${session.full_name}, open the menu`} onClick={() => setOpen(!open)} className="flex min-h-11 items-center gap-3 rounded-full px-1 text-left hover:bg-surface/70 sm:px-2">
        <span className="rounded-full border-2 border-surface shadow-pill"><Avatar id={session.user_id} name={session.full_name} photo={session.photo_file_id} /></span>
        <span className="hidden max-w-44 sm:block">
          <span className="block truncate text-sm font-semibold leading-tight">{session.full_name}</span>
          <span className="block truncate text-xs text-muted">{session.role_name}{session.cover_until && `, until ${fmtDate(session.cover_until)}`}</span>
        </span>
        <Icon name="down" className={cx('hidden size-4 transition-transform duration-150 sm:block', open && 'rotate-180')} />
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

/** The app sends no notices. The bell shows how much work waits and opens that list. */
function Bell({ pathname }: { pathname: string }) {
  const { can } = useSession();
  const n = useWaiting(pathname);
  if (!can('dashboard.view')) return null;
  const words = n === 'failed' ? 'The waiting work could not be counted. See Work to do' : n === null ? 'Work to do' : n === 0 ? 'Nothing waits for you. See Work to do' : `${n} waiting. See Work to do`;
  return (
    <Link to="/#work" aria-label={words} title={words} className="relative grid size-11 shrink-0 place-items-center rounded-full border border-line bg-surface shadow-pill hover:border-primary/40 hover:text-primary">
      <Icon name="bell" />
      {n !== null && n !== 0 && <span aria-hidden className="tabular absolute -right-1.5 -top-1.5 grid h-5.5 min-w-5.5 place-items-center rounded-full bg-primary px-1 text-[11px] font-semibold text-white ring-2 ring-bg">{n === 'failed' ? '!' : n > 99 ? '99+' : n}</span>}
    </Link>
  );
}

/** True while the screen is at least this wide. */
function useWidth(px: number) {
  const q = `(min-width: ${px}px)`;
  return useSyncExternalStore((f) => { const m = matchMedia(q); m.addEventListener('change', f); return () => m.removeEventListener('change', f); }, () => matchMedia(q).matches);
}

/** The lamp on its kolam, at the foot of the menu when there is room for it. */
const Lamp = () => (
  <div aria-hidden className="nw-lamp-room">
    <div className="nw-lamp">
      <img src="/wave-menu.svg" alt="" className="absolute inset-x-0 top-0 w-full" />
      <img src="/art-lamp.svg" alt="" width={480} height={330} loading="lazy" className="absolute inset-0 h-full w-full object-contain object-bottom" />
    </div>
  </div>
);

export function AppShell({ children }: { children: ReactNode }) {
  const [drawer, setDrawer] = useState(false);
  // Open on a desktop, only icons on a laptop; the button turns it round until the window changes.
  const roomy = useWidth(1200);
  const [turned, setTurned] = useState(false);
  useEffect(() => setTurned(false), [roomy]);
  const folded = roomy === turned;
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => { const f = () => setScrolled(window.scrollY > 8); f(); window.addEventListener('scroll', f, { passive: true }); return () => window.removeEventListener('scroll', f); }, []);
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
      <GoldPaint />
      <aside className={cx('sticky top-0 z-[31] hidden h-dvh shrink-0 md:block', folded ? 'w-[76px]' : 'w-64')}>
        <div className="nw-sidebar nw-cherry h-full overflow-y-auto">
          <div className="relative flex min-h-full flex-col">
            <div aria-hidden className="nw-kolam" />
            <Link to="/" aria-label="NEWWIN Microfinance, first page" className={cx('relative flex h-[5.25rem] shrink-0 items-center px-4 focus-visible:outline-gold', folded && 'justify-center')}><Brand folded={folded} /></Link>
            <SideNav folded={folded} />
            {!folded && <Lamp />}
          </div>
        </div>
        <span aria-hidden className="pointer-events-none absolute inset-y-7 right-0 w-[1.5px] bg-gold" />
        <span aria-hidden className="nw-corner nw-corner-top" /><span aria-hidden className="nw-corner nw-corner-bottom" />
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
              <Lamp />
            </div>
          </div>
        </div>
      )}

      <div className="relative flex min-w-0 flex-1 flex-col">
        <div aria-hidden className={cx('nw-waves', pathname === '/' && 'nw-waves-first')} />
        <header className={cx('sticky top-0 z-30 flex h-16 items-center justify-between gap-4 border-b px-3 transition-colors duration-150 md:h-[4.5rem] md:px-8', scrolled ? 'border-line bg-bg shadow-card' : 'border-transparent')}>
          <div className="flex min-w-0 items-center gap-1 md:gap-5">
            <button type="button" className="grid size-11 shrink-0 place-items-center md:hidden" aria-label="Open the menu" onClick={() => setDrawer(true)}><Icon name="menu" /></button>
            <button type="button" aria-expanded={!folded} aria-label={folded ? 'Show the names in the menu' : 'Fold the menu'} onClick={() => setTurned(!turned)} className="hidden size-11 shrink-0 place-items-center rounded-2xl border border-line bg-surface shadow-pill hover:border-primary/40 hover:text-primary md:grid"><Icon name="menu" /></button>
            <p className="truncate text-lg font-semibold md:text-xl">{page}</p>
          </div>
          <div className="flex min-w-0 flex-1 items-center justify-end gap-3 md:gap-5"><HeaderSearch /><Bell pathname={pathname} /><UserMenu /></div>
        </header>
        <main className="relative mx-auto w-full max-w-[1440px] flex-1 px-4 pb-[calc(6rem+var(--safe-bottom))] pt-4 md:px-8 md:pb-8">
          {pathname === firstPage(can) && <CheckInBar />}
          {children}
        </main>
      </div>

      <nav aria-label="Most used pages" className="nw-bottom-bar fixed inset-x-0 bottom-0 z-30 flex rounded-t-3xl border-t border-gold bg-surface shadow-[0_-6px_20px_rgb(74_20_30/0.1)] md:hidden">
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
