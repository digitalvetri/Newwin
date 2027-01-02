import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from 'react';
import { createPortal } from 'react-dom';
import { ApiError, type FieldError, uuid } from '../api';

export function cx(...c: (string | false | null | undefined)[]) {
  return c.filter(Boolean).join(' ');
}

/** Loads data and keeps error and retry together, so no screen fails silently (§28.3 Error). */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState(true);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(load, deps);
  // Only the newest question may fill the screen: a slow answer to the one before is dropped.
  const newest = useRef(0);
  // Also a reload that was started from an older view asks the question of now.
  const asked = useRef(run);
  const reload = useCallback(async () => {
    const mine = ++newest.current;
    setLoading(true);
    try {
      const answer = await asked.current();
      if (mine !== newest.current) return;
      setData(answer);
      setError(null);
    } catch (e) {
      if (mine === newest.current) setError(e instanceof ApiError ? e : new ApiError({ code: 'client', title: (e as Error).message, status: 0 }));
    } finally {
      if (mine === newest.current) setLoading(false);
    }
  }, []);
  useEffect(() => {
    asked.current = run;
    void reload();
  }, [run, reload]);
  return { data, error, loading, reload };
}

export function Button({ variant = 'secondary', busy, children, className, disabled, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'danger' | 'ghost'; busy?: boolean }) {
  return (
    <button
      // A button with its own action never also submits the form around it.
      type={rest.onClick ? 'button' : undefined}
      {...rest}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      className={cx(
        'inline-flex min-h-11 items-center justify-center gap-2 rounded-full px-5 text-sm font-semibold transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-60',
        variant === 'primary' && 'nw-strong',
        variant === 'secondary' && 'border border-line bg-surface text-ink shadow-pill hover:border-primary/40 hover:text-primary',
        variant === 'danger' && 'bg-danger text-white hover:brightness-90',
        variant === 'ghost' && 'text-primary hover:bg-primary-soft',
        className,
      )}
    >
      {busy && <span className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden />}
      {children}
    </button>
  );
}

export function Field({ label, error, required, hint, children }: { label: string; error?: string; required?: boolean; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-sm font-medium text-ink">
        <span data-label={error}>{label}</span>
        {required && <span className="text-danger"> *</span>}
      </span>
      {children}
      {hint && !error && <span className="mt-1 block text-xs text-muted">{hint}</span>}
      {error && <span className="mt-1 block text-xs text-danger" role="alert">{error}</span>}
    </label>
  );
}

const inputCls = 'w-full min-h-11 rounded-[var(--radius-control)] border border-line bg-surface px-3.5 text-base md:text-sm transition-colors focus:border-primary focus:ring-2 focus:ring-primary/15 focus:outline-none aria-[invalid=true]:border-danger';
/** A number box as the server should get it: what is no number goes as typed, so the server says so and nothing is dropped. */
export const numberOf = (v: string) => (v.trim() === '' ? null : Number.isNaN(Number(v)) ? v : Number(v));
/** The digits of a mobile number, with +91 or a first 0 taken off. More than ten stay, so the server can say so. */
export const mobileOf = (v: string) => { const d = v.replace(/\D/g, ''); return d.length === 12 && d.startsWith('91') ? d.slice(2) : d.length === 11 && d.startsWith('0') ? d.slice(1) : d; };
/** The last four digits of an Aadhaar: of a whole pasted number only the last four stay on the screen. */
export const last4Of = (v: string) => { const d = v.replace(/\D/g, ''); return d.length === 12 ? d.slice(-4) : d.slice(0, 4); };
export const Input = (p: InputHTMLAttributes<HTMLInputElement>) => <input {...p} className={cx(inputCls, p.className)} />;
export const Select = (p: SelectHTMLAttributes<HTMLSelectElement>) => <select {...p} className={cx(inputCls, p.className)} />;

/** On a phone a row of tabs is wider than the screen: this keeps the open one in sight, also when the counts arrive later. Use it as the ref of the open tab. */
export const intoRow = (b: HTMLElement | null) => {
  const row = b?.closest<HTMLElement>('.overflow-x-auto');
  if (!b || !row) return undefined;
  const show = () => {
    const [tab, all] = [b.getBoundingClientRect(), row.getBoundingClientRect()];
    if (tab.left < all.left || tab.right > all.right) row.scrollLeft += tab.left - all.left - 16;
  };
  const sizes = new ResizeObserver(show);
  for (const t of row.querySelectorAll('button')) sizes.observe(t);
  return () => sizes.disconnect();
};

/** Field errors keyed by field name, plus a summary at the top of the form (§28.3 Forms). */
export function fieldErrors(e: ApiError | null): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of e?.problem.errors ?? ([] as FieldError[])) out[f.field] ??= f.message;
  return out;
}

const named = (m: HTMLElement) => m.dataset.name ?? m.textContent ?? '';

export function FormError({ error }: { error: ApiError | null }) {
  const box = useRef<HTMLDivElement>(null);
  const [names, setNames] = useState<Record<string, string>>({});
  // The server knows a box by its own name; here it is called what stands above it on the screen.
  useLayoutEffect(() => {
    const form = box.current?.closest('form, [role=dialog], main');
    if (!error || !form) return;
    const marked = [...form.querySelectorAll<HTMLElement>('[data-label]')];
    const found: Record<string, string> = {};
    for (const [field, message] of Object.entries(fieldErrors(error))) {
      const at = marked.findIndex((m) => m.dataset.label === message);
      if (at >= 0) found[field] = named(marked.splice(at, 1)[0]!).replace(/ \(optional\)|, optional| \(₹\)/, '');
    }
    setNames(found);
  }, [error]);
  if (!error) return null;
  // One line for each box, in the order of the form.
  const errs = Object.entries(fieldErrors(error));
  return (
    <div ref={box} role="alert" className="rounded-card border border-danger/30 bg-danger/5 p-3 text-sm text-danger">
      <p className="font-medium">{error.problem.title}</p>
      {error.problem.detail && <p>{error.problem.detail}</p>}
      {errs.length > 0 && (
        <ul className="mt-1 list-disc pl-5">
          {errs.map(([field, message]) => (
            <li key={field}>
              <span className="first-letter:uppercase inline-block">{names[field] ?? field.replace(/[._]/g, ' ').replace(/ ids?$/, '')}</span>{(names[field] ?? '').endsWith('?') ? '' : ':'} {message}
            </li>
          ))}
        </ul>
      )}
      {errs.length === 0 && error.problem.request_id && <p className="mt-1 text-xs text-muted">Request ID {error.problem.request_id}</p>}
    </div>
  );
}

export function ErrorState({ error, onRetry }: { error: ApiError; onRetry?: () => void }) {
  return (
    <div role="alert" className="rounded-card border border-line bg-surface shadow-card p-6 text-center">
      <p className="font-medium text-danger">{error.problem.title}</p>
      {error.problem.detail && <p className="mt-1 text-sm text-muted">{error.problem.detail}</p>}
      {error.problem.request_id && <p className="mt-2 text-xs text-muted">Request ID {error.problem.request_id}</p>}
      {onRetry && (
        <Button className="mt-4" onClick={onRetry}>
          Try again
        </Button>
      )}
    </div>
  );
}

export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="rounded-card border border-line bg-surface px-6 py-10 text-center shadow-card">
      <img src="/art-tasks.svg" alt="" width={260} height={210} loading="lazy" className="mx-auto mb-4 w-28" />
      <p className="text-lg font-semibold text-primary">{title}</p>
      {children && <div className="mx-auto mt-2 max-w-md text-sm text-muted">{children}</div>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function Skeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div className="space-y-2" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="h-11 animate-pulse rounded-card bg-line/60" />
      ))}
    </div>
  );
}

type Tone = 'grey' | 'blue' | 'green' | 'amber' | 'red';
const TONE: Record<Tone, string> = {
  grey: 'bg-line/50 text-muted',
  blue: 'bg-gold/20 text-gold-dark',
  green: 'bg-success/10 text-success',
  amber: 'bg-surface text-warning ring-1 ring-inset ring-warning/50',
  red: 'bg-danger/10 text-danger',
};
const STATUS_TONE: Record<string, Tone> = { active: 'green', inactive: 'grey', invited: 'blue', locked: 'red', deactivated: 'grey', blocked: 'red' };

/** Status is always text plus colour, never colour alone (§28.1, §28.2). */
/** ready_for_review: Ready for review */
export const sentence = (s: string) => { const t = s.replace(/_/g, ' '); return t.charAt(0).toUpperCase() + t.slice(1); };

export function StatusBadge({ status, tone }: { status: string; tone?: Tone }) {
  const t = tone ?? STATUS_TONE[status] ?? 'grey';
  return (
    <span className={cx('inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium', TONE[t])}>
      <span className="size-1.5 rounded-full bg-current" aria-hidden />
      {sentence(status)}
    </span>
  );
}

export function UnconfirmedBadge() {
  return <StatusBadge status="Not confirmed yet" tone="amber" />;
}

export function PageHeader({ title, crumbs, actions, children }: { title: string; crumbs?: string[]; actions?: ReactNode; children?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div>
        {crumbs && crumbs.length > 0 && (
          <nav aria-label="Breadcrumb" className="mb-1 text-xs text-muted">
            {crumbs.join(' / ')}
          </nav>
        )}
        <h1 className="text-[22px] font-semibold tracking-tight md:text-[32px]">{title}</h1>
        {children && <div className="mt-1 text-sm text-muted [overflow-wrap:anywhere]">{children}</div>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

export interface Column<T> {
  key: string;
  label: string;
  render: (row: T) => ReactNode;
  align?: 'left' | 'right';
}

/** The status column stays in view while a wide table scrolls under it (F-18). */
const isPinned = (c: { label: string }) => c.label === 'Status';
const PINNED = 'sticky right-0 border-l border-line';

/** Table on desktop; each row becomes a card on phones (§28.3 Tables). */
export function DataTable<T>({ rows, columns, rowKey, empty }: { rows: T[]; columns: Column<T>[]; rowKey: (r: T) => string; empty: ReactNode }) {
  if (rows.length === 0) return <>{empty}</>;
  return (
    <>
      <div className="hidden overflow-auto rounded-card border border-line bg-surface shadow-card lg:block">
        <table className="w-full text-left text-sm">
          <thead className="nw-head sticky top-0 text-xs uppercase tracking-wide">
            <tr className="border-b border-line">
              {columns.map((c) => (
                <th key={c.key} scope="col" className={cx('px-2 py-3 font-medium first:pl-3 last:pr-3 xl:px-4', c.align === 'right' && 'text-right', isPinned(c) && `nw-head ${PINNED}`)}>
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={rowKey(r)} className="border-b border-line last:border-0 hover:bg-primary-soft/40">
                {columns.map((c) => (
                  <td key={c.key} data-pinned={isPinned(c) || undefined} className={cx('px-2 py-3 first:pl-3 last:pr-3 xl:px-4', c.align === 'right' && 'text-right tabular', isPinned(c) && `bg-surface ${PINNED}`)}>
                    {c.render(r)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="grid gap-2 md:grid-cols-2 lg:hidden">
        {rows.map((r) => (
          <li key={rowKey(r)} className="rounded-card border border-line bg-surface shadow-card p-4">
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
              {columns.map((c) => (
                <div key={c.key} className="contents">
                  <dt className="text-muted">{c.label}</dt>
                  <dd className={cx(c.align === 'right' && 'tabular')}>{c.render(r)}</dd>
                </div>
              ))}
            </dl>
          </li>
        ))}
      </ul>
    </>
  );
}

export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return <section className={cx('nw-card p-4 md:p-5 xl:p-6', className)}>{children}</section>;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** 31 Dec 2026, everywhere (C-32). Takes a date or a time; a time is shown in India time. */
export const fmtDate = (v: string | null | undefined) => {
  if (!v) return '—';
  const d = v.length > 10 ? new Date(new Date(v).getTime() + 330 * 60_000).toISOString() : v;
  return `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;
};
/** 09:28, India time. */
export const fmtTime = (v: string | null | undefined) => (v ? new Date(new Date(v).getTime() + 330 * 60_000).toISOString().slice(11, 16) : '—');
export const fmtDateTime = (v: string | null | undefined) => (v ? `${fmtDate(new Date(v).toISOString())}, ${fmtTime(v)}` : '—');
export const fmtMonth = (m: string) => `${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;

const initials = (name: string) => name.split(/\s+/).filter((w) => /^\p{L}/u.test(w) && w !== 'DUMMY').slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';

/** The round photo of a colleague, or the first letters of the name. */
export function Avatar({ id, name, photo, size = 40, onCherry }: { id: string; name: string; photo?: string | boolean | null; size?: number; onCherry?: boolean }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [photo]);
  const style = { width: size, height: size, fontSize: size * 0.36 };
  if (photo && !broken) return <img src={`/api/v1/users/${id}/photo${typeof photo === 'string' ? `?v=${photo.slice(0, 8)}` : ''}`} alt="" width={size} height={size} style={style} onError={() => setBroken(true)} className="shrink-0 rounded-full object-cover" />;
  return <span aria-hidden style={style} className={cx('grid shrink-0 place-items-center rounded-full font-semibold', onCherry ? 'bg-gold text-cherry' : 'bg-primary-soft text-primary')}>{initials(name)}</span>;
}

/** One key for one entry. Pressing Save again after the answer got lost sends the same key, so the server saves the entry once. */
export function useKey() {
  const sent = useRef({ text: '', key: '' });
  const of = (body: unknown) => {
    const text = JSON.stringify(body);
    if (sent.current.text !== text) sent.current = { text, key: uuid() };
    return { 'Idempotency-Key': sent.current.key };
  };
  /** Saved: in a form that stays open, the same words typed again are a new entry. */
  const done = () => { sent.current = { text: '', key: '' }; };
  return { of, done };
}

/**
 * Runs a form's save once at a time and keeps its error for the form. `onStale` loads the page again when the
 * server says that somebody did this already, so the buttons show what is true now.
 */
export function useSubmit(send: () => Promise<unknown>, onDone: () => void, onStale?: (e: ApiError) => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const submit = async (e: { preventDefault: () => void }) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await send();
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err : new ApiError({ code: 'client', title: (err as Error).message, status: 0 }));
      if (err instanceof ApiError && err.status === 409) onStale?.(err);
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, submit };
}

/** A box over the page. Escape and the cross close it; the page behind keeps what was typed. */
export function Dialog({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; });
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const first = box.current?.querySelector<HTMLElement>('input:not([type=hidden]):not([disabled]), select, textarea') ?? box.current?.querySelector<HTMLElement>('button');
    first?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); close.current(); }
      if (e.key !== 'Tab' || !box.current) return;
      const all = [...box.current.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea')].filter((x) => !x.hasAttribute('disabled') && x.offsetParent !== null);
      const [a, z] = [all[0], all.at(-1)];
      if (e.shiftKey && document.activeElement === a) { e.preventDefault(); z?.focus(); } else if (!e.shiftKey && document.activeElement === z) { e.preventDefault(); a?.focus(); }
    };
    document.addEventListener('keydown', key);
    const scroll = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', key); document.body.style.overflow = scroll; before?.focus?.(); };
  }, []);
  return createPortal(
    // React passes events up to the page part that opened the dialog: its form must not be sent too.
    <div onSubmit={(e) => e.stopPropagation()} className="fixed inset-0 z-50 flex items-end justify-center bg-ink/40 sm:items-center sm:p-4">
      <div ref={box} role="dialog" aria-modal="true" aria-label={title} className={cx('nw-fade-in flex max-h-[92dvh] w-full flex-col rounded-t-card bg-surface shadow-xl sm:rounded-card', wide ? 'sm:max-w-3xl' : 'sm:max-w-lg')}>
        <div className="flex items-center justify-between gap-4 border-b border-line py-2 pl-5 pr-2">
          <h2>{title}</h2>
          <button type="button" aria-label="Close" onClick={onClose} className="grid size-11 shrink-0 place-items-center rounded-[var(--radius-control)] text-muted hover:bg-bg hover:text-ink">
            <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden><path d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </div>
        <div className="overflow-y-auto p-5 pb-[calc(1.25rem+var(--safe-bottom))]">{children}</div>
      </div>
    </div>,
    document.body,
  );
}
