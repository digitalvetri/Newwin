import {
  addMoney, BUSINESS_KINDS, counted, dateWords, howLong, LOAN_PURPOSES, parseMoney, PAY_WAYS, PRODUCT_TYPES, rupees, STAGES,
  type PayWay, type Product, type ProductType, type SaleData, type SaleMemberView, type SalePerson, type SaleResult, type SaleView,
} from '@newwin/contracts';
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router';
import { api, ApiError, type List } from '../api';
import { CenterSelect } from '../components/center-box';
import { StoredPhoto } from '../components/aadhaar-card';
import { istToday, toApiError } from '../components/loan-ui';
import { spaced } from '../components/mobile';
import { unsaved } from '../components/draft';
import { PhotoField } from '../components/photo-field';
import { Button, Card, cx, Dialog, EmptyState, ErrorState, Field, fieldErrors, fmtDate, fmtTime, FormError, Input, PageHeader, Select, sentence, Skeleton, StatusBadge, useLoad } from '../components/ui';
import { useSession } from '../session';
import { loadOpenBranches } from './organization';

type Member = SaleData['members'][number];
export interface Unfinished { id: string; kind: ProductType; group_code: string | null; name: string; center_name: string | null; members: number; first_borrower: string | null; created_by_name: string; updated_at: string; sent_back: boolean }
export const loadUnfinished = () => api<List<Unfinished>>('GET', '/sales').then((r) => r.data);
const formPath = (id: string, add?: string | null) => `/sales/forms/${id}${add ? `?add=${add}` : ''}`;
const isKind = (k: string | undefined): k is ProductType => Boolean(k && k in PRODUCT_TYPES);

// ---------- Starting ----------

/** What was started and not sent, with the place where it stopped (C-18). */
export function UnfinishedList({ rows, add }: { rows: Unfinished[]; add?: string | null }) {
  return (
    <ul className="grid gap-2">
      {rows.map((u) => (
        <li key={u.id}>
          <Link to={formPath(u.id, add)} className="flex min-h-14 flex-wrap items-center justify-between gap-x-6 gap-y-1 rounded-card border border-line bg-surface px-4 py-3 hover:border-primary">
            <span>
              <span className="font-semibold">{u.kind === 'group' ? u.name || 'No name yet' : u.first_borrower ?? 'No borrower yet'}</span>{' '}
              <span className="text-sm text-muted">{[u.group_code, u.center_name, u.kind === 'group' ? `${counted(u.members, 'member')} added` : PRODUCT_TYPES[u.kind]].filter(Boolean).join(' · ')}</span>
              {u.sent_back && <span className="ml-2"><StatusBadge status="Sent back" tone="red" /></span>}
            </span>
            <span className="text-sm text-muted">{u.created_by_name}, {fmtDate(u.updated_at)} {fmtTime(u.updated_at)}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** /sales/new/group and the others: straight into a new form, or first the choice when one is not finished. */
export function NewSalePage() {
  const { kind } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const add = params.get('customer');
  const list = useLoad(loadUnfinished);
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const begun = useRef(false);
  const start = useCallback(async () => {
    if (!isKind(kind)) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ data: { id: string } }>('POST', '/sales', { kind });
      navigate(formPath(r.data.id, add), { replace: true });
    } catch (e) {
      setError(toApiError(e));
      setBusy(false);
    }
  }, [kind, add, navigate]);
  const mine = (list.data ?? []).filter((u) => u.kind === kind);
  useEffect(() => {
    if (!list.data || mine.length || begun.current) return;
    begun.current = true;
    void start();
  });
  if (!isKind(kind)) return <Navigate to="/sales" replace />;
  if (list.error ?? error) return <ErrorState error={(list.error ?? error)!} onRetry={() => void (list.error ? list.reload() : start())} />;
  if (!list.data || !mine.length) return <Skeleton />;
  const what = kind === 'group' ? 'group' : 'loan';
  return (
    <>
      <PageHeader title={PRODUCT_TYPES[kind]} crumbs={['Sales']} actions={<Button variant="primary" busy={busy} onClick={() => void start()}>New {what}</Button>} />
      <h2 className="mb-3">Continue an unfinished {what}</h2>
      <UnfinishedList rows={mine} add={add} />
    </>
  );
}

// ---------- The form, saved while typing ----------

type SaveNow = 'saved' | 'saving' | 'offline' | 'refused';

/** Keeps what is typed and what the server worked out from it together. One save at a time, the newest wins. */
function useSale(id: string, user: string | undefined) {
  const tab = useMemo(() => unsaved(`${user}:${id}:sale`), [user, id]);
  const [view, setView] = useState<SaleView | null>(null);
  const [data, setData] = useState<SaleData | null>(null);
  const [state, setState] = useState<SaveNow>('saved');
  const [error, setError] = useState<ApiError | null>(null);
  const [failed, setFailed] = useState<ApiError | null>(null);
  const now = useRef({ version: 0, data: null as SaleData | null, saved: null as SaleData | null, dirty: false, edits: 0, running: null as Promise<boolean> | null, timer: 0 });

  const take = (v: SaleView, keepTyped: boolean) => {
    const n = now.current;
    n.version = v.version;
    n.saved = v.data;
    setView(v);
    if (!keepTyped) { n.data = v.data; setData(v.data); }
  };
  /** An answer that comes late never replaces what was typed or saved while it was on its way, or what is not saved yet. */
  const reload = useCallback(async (serverWins = false) => {
    const n = now.current;
    const edits = n.edits;
    try {
      const r = await api<{ data: SaleView }>('GET', `/sales/${id}`);
      if (r.data.version < n.version) return;
      // A save on its way counts as typed: this answer may be from before it.
      const typed = !serverWins && n.data !== null && (n.dirty || n.running !== null || n.edits !== edits);
      // Saved on another screen meanwhile: the next save here is told so, and does not write over it.
      if (typed && r.data.version !== n.version) return;
      if (!typed) n.dirty = false;
      take(r.data, typed);
      setFailed(null);
    } catch (e) { setFailed(toApiError(e)); }
  }, [id]);

  const run = useCallback(async (): Promise<boolean> => {
    const n = now.current;
    while (n.dirty && n.data) {
      n.dirty = false;
      setState('saving');
      try {
        const r = await api<{ data: SaleView }>('PUT', `/sales/${id}`, { version: n.version, data: n.data });
        take(r.data, n.dirty);
        setError(null);
      } catch (e) {
        const err = toApiError(e);
        if (err.problem.status === 0) {
          // The typed text stays on the page and is sent again by itself.
          n.dirty = true;
          tab.keep({ version: n.version, data: n.data });
          setState('offline');
          window.clearTimeout(n.timer);
          n.timer = window.setTimeout(() => void flush(), 3000);
          return false;
        }
        if (err.problem.status === 422) {
          // The typed text stays in its box, with what is wrong beside it, and is sent again after the next change.
          n.dirty = true;
          tab.keep({ version: n.version, data: n.data });
          setError(err);
          setState('refused');
          return false;
        }
        tab.drop();
        await reload(true);
        setError(err.problem.code === 'version_conflict' ? new ApiError({ ...err.problem, title: 'This form was changed on another screen. Its newest state is shown now; check it and go on.' }) : err);
        setState('saved');
        return false;
      }
    }
    tab.drop();
    setState('saved');
    return true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, reload, tab]);
  const flush = useCallback(async (): Promise<boolean> => {
    const n = now.current;
    window.clearTimeout(n.timer);
    while (n.running) await n.running;
    if (!n.dirty) return true;
    n.running = run();
    const ok = await n.running;
    n.running = null;
    return ok;
  }, [run]);
  const change = useCallback((work: (d: SaleData) => SaleData, wait = 500) => {
    const n = now.current;
    if (!n.data) return;
    n.data = work(n.data);
    n.edits += 1;
    n.dirty = true;
    tab.keep({ version: n.version, data: n.data });
    setData(n.data);
    setState('saving');
    window.clearTimeout(n.timer);
    n.timer = window.setTimeout(() => void flush(), wait);
  }, [flush, tab]);

  useEffect(() => {
    void reload().then(() => {
      if (!now.current.version) return;
      // What was typed here before the page was left, and could not be saved, unless the form was changed since.
      const kept = tab.read<{ version: number; data: SaleData }>();
      if (kept && kept.version === now.current.version) change(() => kept.data, 0);
      else tab.drop();
    });
  }, [reload, change, tab]);
  useEffect(() => {
    const away = () => { if (document.visibilityState === 'hidden') void flush(); };
    document.addEventListener('visibilitychange', away);
    return () => { document.removeEventListener('visibilitychange', away); void flush(); };
  }, [flush]);
  return { view, data, state, error, setError, failed, reload, change, flush, version: () => now.current.version, take };
}

const boxId = (field: string, who?: string) => `sale-${field.replace('.', '-')}${who ? `-${who}` : ''}`;
function jump(field: string, who?: string) {
  const el = document.getElementById(boxId(field, who)) ?? document.getElementById(boxId(field)) ?? document.getElementById(boxId('members'));
  if (!el) return;
  el.scrollIntoView({ block: 'center' });
  (el.matches('input,select,button,textarea,[tabindex]') ? el : el.querySelector<HTMLElement>('input,select,button'))?.focus({ preventScroll: true });
}
/** Enter, or choosing with a finger or the mouse, moves to the next box. The arrow keys in a list do not. */
function next(from: HTMLElement) {
  const all = [...(from.closest('[data-sale]')?.querySelectorAll<HTMLElement>('input:not([type=file]):not([type=hidden]), select, [data-next]') ?? [])].filter((x) => !(x as HTMLInputElement).disabled && x.offsetParent !== null);
  all[all.indexOf(from) + 1]?.focus();
}
/** The person is already in another box: the page does not move them, or what they type would land in the wrong one. */
const elsewhere = (from?: HTMLElement) => { const at = document.activeElement; return at !== from && !!at?.matches('input, select, textarea'); };
const chose = (el: HTMLElement) => { if (!el.matches(':focus-visible')) window.setTimeout(() => { if (!elsewhere(el)) next(el); }, 0); };

export function SaleFormPage() {
  const { id = '' } = useParams();
  const { can, session } = useSession();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const sale = useSale(id, session?.user_id);
  const products = useLoad(() => api<List<Product>>('GET', '/products').then((r) => r.data));
  const branches = useLoad(loadOpenBranches);
  const people = useLoad(() => api<List<{ id: string; full_name: string }>>('GET', '/agents?status=active&limit=200').then((r) => r.data));
  const [tried, setTried] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<ApiError | null>(null);
  const [all, setAll] = useState(false);
  const [adding, setAdding] = useState(false);
  const [dropping, setDropping] = useState(false);
  const { view: v, data: d, change } = sale;

  // Back from "Complete now" or "New customer": this person is added now.
  const add = params.get('add');
  useEffect(() => {
    if (!d || !add || !v) return;
    setParams({}, { replace: true });
    if (v.status !== 'open' || d.members.some((m) => m.customer_id === add)) return;
    if (v.kind !== 'group' && d.members.length) return;
    change((x) => ({ ...x, members: [...x.members, blank(add)] }), 0);
  }, [d, v, add, change, setParams]);

  const failed = sale.failed ?? products.error ?? branches.error ?? people.error;
  if (failed) return <ErrorState error={failed} onRetry={() => { void sale.reload(); void products.reload(); void branches.reload(); void people.reload(); }} />;
  if (!v || !d || !products.data || !branches.data || !people.data) return <Skeleton />;
  if (v.result) return <Done v={v} r={v.result} />;

  const group = v.kind === 'group';
  const fix = v.correction;
  const write = can('application.write');
  const locked = !write || fix !== null;
  const list = !write || (fix !== null && !fix.application.includes('members'));
  const product = products.data.find((p) => p.id === d.product_id) ?? null;
  const way: PayWay = v.way ?? product?.way ?? 'weekly';
  const branch = branches.data.find((b) => b.id === d.branch_id) ?? null;
  const own = session?.sees_all === false;
  const refused = fieldErrors(sale.error);
  const say = (field: string, who?: string) => {
    const at = who ? `data.members.${d.members.findIndex((m) => m.customer_id === who)}.${field}` : `data.${field}`;
    if (refused[at] ?? refused[`${at}_other`]) return refused[at] ?? refused[`${at}_other`];
    const n = v.needs.find((x) => x.field === field && (!who || x.customer_id === who) && (x.wrong || tried));
    return n && `Needed: ${n.text}`;
  };
  const set = (more: Partial<SaleData>, wait?: number) => change((x) => ({ ...x, ...more }), wait);
  const submit = async () => {
    setTried(true);
    setSendError(null);
    setSending(true);
    try {
      if (!(await sale.flush())) return;
      const r = await api<{ data: SaleView }>('POST', `/sales/${id}/submit`, { version: sale.version() });
      sale.take(r.data, false);
      window.scrollTo({ top: 0 });
    } catch (e) {
      const err = toApiError(e);
      await sale.reload();
      if (err.problem.code !== 'submission_incomplete') setSendError(err);
      else if (err.problem.errors?.[0]) window.setTimeout(() => jump(err.problem.errors![0]!.field, err.problem.errors![0]!.member_id), 50);
    } finally {
      setSending(false);
    }
  };
  const drop = async () => {
    try {
      await sale.flush();
      await api('DELETE', `/sales/${id}`);
      navigate('/sales');
    } catch (e) { setDropping(false); setSendError(toApiError(e)); }
  };
  const key = (e: KeyboardEvent<HTMLElement>) => { if (e.key === 'Enter' && e.target instanceof HTMLInputElement && e.target.type !== 'file') { e.preventDefault(); next(e.target); } };
  const first = all ? v.needs : v.needs.slice(0, 1);
  const names = people.data;
  const fe = (
    <Field label="Field Executive" required error={say('agent_id')}>
      {own ? <Input id={boxId('agent_id')} readOnly disabled value={`${session!.full_name} (you)`} /> : (
        <Select id={boxId('agent_id')} value={d.agent_id ?? ''} disabled={locked} onChange={(e) => { set({ agent_id: e.target.value || null }); chose(e.target); }}>
          <option value="">Choose</option>
          {names.map((a) => <option key={a.id} value={a.id}>{a.full_name}{a.id === session?.user_id ? ' (you)' : ''}</option>)}
        </Select>
      )}
    </Field>
  );
  const goods = products.data.filter((p) => p.loan_type === v.kind && (p.id === d.product_id || (p.is_active && p.ready)));
  const pick = (
    <Field label="Product" required error={say('product_id')} hint={goods.length ? undefined : `No ${PRODUCT_TYPES[v.kind].toLowerCase()} product is turned on. The Admin turns one on under Settings, Loan products.`}>
      <Select id={boxId('product_id')} value={d.product_id ?? ''} disabled={locked} onChange={(e) => { set({ product_id: e.target.value || null }, 0); chose(e.target); }}>
        <option value="">Choose</option>
        {goods.map((p) => <option key={p.id} value={p.id}>{p.name}, {p.annual_rate_pct}%, {p.way ? PAY_WAYS[p.way].label.toLowerCase() : ''}{p.is_dummy ? ' (DUMMY rate)' : ''}</option>)}
      </Select>
    </Field>
  );
  return (
    <div data-sale onKeyDown={key}>
      <PageHeader title={fix ? `Correct ${v.group_code ?? 'the loan'}` : `New ${PRODUCT_TYPES[v.kind].toLowerCase()}`} crumbs={['Sales', PRODUCT_TYPES[v.kind]]}
        actions={write && !fix && <Button variant="ghost" onClick={() => setDropping(true)}>Delete this form</Button>}>
        <span aria-live="polite" className={cx((sale.state === 'offline' || sale.state === 'refused') && 'font-semibold text-danger')}>{sale.state === 'saving' ? 'Saving…' : sale.state === 'offline' ? 'No connection. What you typed is kept here and saved when it is back.' : sale.state === 'refused' ? 'Not saved yet. Put right what is marked below.' : `Saved ${fmtTime(v.updated_at)}`}</span>
      </PageHeader>
      {fix && (
        <div role="alert" className="mb-4 rounded-card border border-warning bg-warning/10 p-4 text-sm">
          <p className="font-semibold">Sent back: {fix.reason}</p>
          <p>Only what the approver named can be changed. Then press Submit application again.</p>
        </div>
      )}
      <div className="mb-4 empty:hidden"><FormError error={sale.error} /></div>

      {group && (
        <Part letter="A" title="Where">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="Branch" required error={say('branch_id')}>
              <Select id={boxId('branch_id')} value={d.branch_id ?? ''} disabled={locked} onChange={(e) => { set({ branch_id: e.target.value || null, center_id: null }, 0); chose(e.target); }}>
                <option value="">Choose</option>{branches.data.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </Select>
            </Field>
            <div id={boxId('center_id')} className="sm:col-span-1 lg:col-span-2"><CenterSelect branch={branch} value={d.center_id ?? ''} required disabled={locked} error={say('center_id')} onChange={(center_id, el) => { set({ center_id: center_id || null, center_leader_id: null }, 0); if (el) chose(el); }} /></div>
            <Field label="CGT name" required error={say('cgt.name')}>
              <Input id={boxId('cgt.name')} list="sale-people" autoComplete="off" disabled={locked} placeholder="Choose or type" value={d.cgt.name}
                onChange={(e) => { const same = names.filter((a) => a.full_name === e.target.value); set({ cgt: { ...d.cgt, name: e.target.value, user_id: same.length === 1 ? same[0]!.id : null } }); }} />
              <datalist id="sale-people">{names.map((a) => <option key={a.id} value={a.full_name} />)}</datalist>
            </Field>
            <Field label="CGT date" required error={say('cgt.date')}><Input id={boxId('cgt.date')} type="date" disabled={locked} value={d.cgt.date} onChange={(e) => set({ cgt: { ...d.cgt, date: e.target.value } })} /></Field>
            <Field label="CGT time" required error={say('cgt.time')}><Input id={boxId('cgt.time')} type="time" disabled={locked} value={d.cgt.time} onChange={(e) => set({ cgt: { ...d.cgt, time: e.target.value } })} /></Field>
          </div>
        </Part>
      )}
      {group ? (
        <Part letter="B" title="Group">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="Group name" required error={say('name')}><Input id={boxId('name')} disabled={locked} value={d.name} onChange={(e) => set({ name: e.target.value })} /></Field>
            <div><p className="mb-1 text-sm font-medium">Group ID</p><p className="flex min-h-11 items-center font-semibold tabular">{v.group_code}</p></div>
            <Field label="Group created date" required error={say('created_on')}><Input id={boxId('created_on')} type="date" max={istToday()} disabled={locked} value={d.created_on} onChange={(e) => set({ created_on: e.target.value })} /></Field>
            {fe}<div className="sm:col-span-2 lg:col-span-2">{pick}</div>
          </div>
        </Part>
      ) : (
        <Part letter="A" title="Loan"><div className="grid gap-4 sm:grid-cols-2">{pick}{fe}</div></Part>
      )}

      <Part letter={group ? 'C' : 'B'} title={group ? 'Members' : 'Borrower'}
        side={!list && (group || !d.members.length) && <span className="flex flex-wrap items-center gap-x-4 gap-y-2"><span className="text-sm text-muted">{group && `${d.members.length} added${d.members.length < v.minimum_members ? `, ${v.minimum_members - d.members.length} more needed` : ''}`}</span><Button id={boxId('members')} data-next variant={d.members.length ? 'secondary' : 'primary'} disabled={group && !d.branch_id} title={group && !d.branch_id ? 'Choose the branch first' : undefined} onClick={() => setAdding(true)}>+ {group ? 'Add member' : 'Choose the borrower'}</Button></span>}>
        {say('members') && <p role="alert" className="mb-3 text-sm text-danger">{say('members')}</p>}
        <Members {...{ v, d, change, way, product, say, group, list, write, fix, tried }} reload={async () => { await sale.flush(); await sale.reload(); }} formId={id} />
        {group && (
          <div className="mt-5 border-t border-line pt-4">
            <PhotoField id={boxId('photo_file_id')} title="Group photo" purpose="Group photo in the loan form" fileId={d.photo_file_id} note="One photo of all members together. It can be given later, but is needed before the GRT is done."
              onSaved={locked ? undefined : async (photo_file_id) => { set({ photo_file_id }, 0); await sale.flush(); }} />
          </div>
        )}
      </Part>

      {v.kind === 'business' && <Business {...{ d, set, say }} locked={locked} />}

      <Part letter={group || v.kind === 'business' ? 'D' : 'C'} title="Total">
        <Total v={v} d={d} way={way} group={group} />
      </Part>

      <div className="mb-3 empty:hidden"><FormError error={sendError} /></div>
      {write && (
        <div className="sticky bottom-[calc(3.5rem+var(--safe-bottom))] z-20 -mx-4 flex flex-col gap-3 border-t border-line bg-surface px-4 py-3 shadow-card md:bottom-0 md:-mx-8 md:flex-row md:items-center md:justify-between md:px-8">
          <div aria-live="polite" className="min-w-0 text-sm">
            {v.needs.length === 0 ? <p className="font-semibold text-success">Everything needed is here.</p> : (
              <p className="flex max-h-40 flex-wrap items-center gap-x-2 overflow-y-auto">
                <span className="font-semibold">Needed now:</span>
                {first.map((n, i) => <button key={i} type="button" className="min-h-9 text-left text-primary underline" onClick={() => jump(n.field, n.customer_id)}>{n.text}{i < first.length - 1 ? ',' : ''}</button>)}
                {v.needs.length > 1 && <button type="button" className="min-h-9 text-muted underline" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Show less' : `and ${v.needs.length - 1} more`}</button>}
              </p>
            )}
          </div>
          <Button variant="primary" className="shrink-0" busy={sending} onClick={() => void submit()}>Submit application</Button>
        </div>
      )}
      {adding && <AddPeople saleId={id} group={group} has={new Set(d.members.map((m) => m.customer_id))} onClose={() => setAdding(false)} onAdd={(ids) => {
        setAdding(false);
        change((x) => ({ ...x, members: [...x.members, ...ids.filter((c) => !x.members.some((m) => m.customer_id === c)).map(blank)] }), 0);
        window.setTimeout(() => { if (!elsewhere()) jump('amount', ids[0]); }, 400);
      }} />}
      {dropping && (
        <Dialog title="Delete this form" onClose={() => setDropping(false)}>
          <p className="mb-4 text-sm">What was typed here is lost. The customers and the center stay as they are.</p>
          <div className="flex gap-2"><Button variant="danger" onClick={() => void drop()}>Delete</Button><Button onClick={() => setDropping(false)}>Keep it</Button></div>
        </Dialog>
      )}
    </div>
  );
}

const blank = (customer_id: string): Member => ({ customer_id, amount: '', times: null, purpose: '', purpose_other: '' });

function Part({ letter, title, side, children }: { letter: string; title: string; side?: ReactNode; children: ReactNode }) {
  return (
    <Card className="mb-4">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2"><h2><span className="mr-2 inline-grid size-7 place-items-center rounded-full bg-primary-soft text-sm font-bold text-primary" aria-hidden>{letter}</span>{title}</h2>{side}</div>
      {children}
    </Card>
  );
}

function Total({ v, d, way, group }: { v: SaleView; d: SaleData; way: PayWay; group: boolean }) {
  const loans = v.members.map((m) => m.loan);
  const charges = loans.every(Boolean) && loans.length ? addMoney(loans.flatMap((l) => [l!.processing_charge, l!.document_charge])) : null;
  const line = (label: string, value: string, more?: string) => <div><dt className="text-sm text-muted">{label}</dt><dd className="text-xl font-semibold tabular">{value}</dd>{more && <dd className="text-xs text-muted">{more}</dd>}</div>;
  const last = !group ? loans[0] : null;
  return (
    <>
      <dl className="grid grid-cols-2 gap-4 lg:grid-cols-4" aria-live="polite">
        {group && line('Members', String(d.members.length))}
        {line(group ? 'Total group amount' : 'Loan amount', rupees(v.total))}
        {line(group ? 'Group duration' : 'Duration', v.longest ? howLong(v.longest, way) : '—', group ? 'The longest of all members' : undefined)}
        {line(group ? 'First payments together' : PAY_WAYS[way].each, v.together ? rupees(v.together) : '—', group ? `What the whole group pays ${PAY_WAYS[way].each.toLowerCase()} while all are paying` : last && last.last !== last.each ? `The last one ${rupees(last.last)}` : undefined)}
        {last && line('Total to pay', rupees(last.total), `${rupees(last.interest)} interest`)}
      </dl>
      <p className="mt-3 text-xs text-muted">Worked out by the app.{charges && parseMoney(charges) !== '0.00' ? ` Charges, paid apart: ${rupees(charges)}.` : ''} The payment dates are fixed on the day the money is given.</p>
    </>
  );
}

const BUSY_PART: Record<string, [string, string]> = { address: ['Address', 'address'], documents: ['Documents', 'documents'], photo: ['Photo', 'personal'], personal: ['Personal details', 'personal'], income: ['Family and income', 'family'], co_borrower: ['Co-borrower', 'co_borrower'], nominee: ['Nominee', 'co_borrower'], guarantor: ['Guarantor', 'co_borrower'] };

interface MembersProps {
  v: SaleView; d: SaleData; change: (work: (d: SaleData) => SaleData, wait?: number) => void; way: PayWay; product: Product | null; say: (field: string, who?: string) => string | undefined;
  group: boolean; list: boolean; write: boolean; fix: SaleView['correction']; tried: boolean; reload: () => Promise<void>; formId: string;
}
const COLS = 'lg:grid lg:grid-cols-[2rem_minmax(11rem,1.6fr)_minmax(7rem,1fr)_minmax(6.25rem,0.8fr)_minmax(8rem,1.1fr)_minmax(6.5rem,0.9fr)_minmax(6rem,0.9fr)] lg:gap-3';

/** One member, one row from left to right; on a phone one card with the same order (C-21). */
function Members({ v, d, change, way, product, say, group, list, write, fix, reload, formId }: MembersProps) {
  const [ask, setAsk] = useState<SaleMemberView | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  if (!d.members.length) return <p className="text-sm text-muted">{group ? 'Add the members first. Their amounts, times and purposes come in the same row.' : 'Choose the person who takes the loan.'}</p>;
  const setM = (who: string, more: Partial<Member>, wait?: number) => change((x) => ({ ...x, members: x.members.map((m) => (m.customer_id === who ? { ...m, ...more } : m)) }), wait);
  const top = d.members[0]!;
  const same = () => change((x) => ({ ...x, members: x.members.map((m) => ({ ...m, amount: top.amount, times: top.times, purpose: top.purpose, purpose_other: top.purpose_other })) }), 0);
  const leads = v.center?.leader ?? null;
  const head = d.center_leader_id ?? leads?.customer_id ?? null;
  const unchanged = async (who: string) => {
    setBusy(true);
    setError(null);
    try { await api('POST', `/customers/${who}/nothing-changed`); await reload(); } catch (e) { setError(toApiError(e)); } finally { setBusy(false); }
  };
  const lead = (m: SaleMemberView) => {
    if (leads && !d.center_leader_id && leads.customer_id !== m.customer_id) setAsk(m);
    else change((x) => ({ ...x, center_leader_id: leads?.customer_id === m.customer_id ? null : m.customer_id }), 0);
  };
  const small = 'min-h-9! px-3! text-xs!';
  return (
    <>
      {group && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-sm">
          <p>{leads ? <>Center leader now: <span className="font-semibold">{leads.full_name}</span></> : <span className="text-muted">Choose the leaders with the buttons in the rows.</span>}</p>
          {d.members.length > 1 && !list && <Button disabled={!top.amount && !top.times && !top.purpose} onClick={same}>Same for all</Button>}
        </div>
      )}
      {(say('leader_id') || say('center_leader_id')) && <p role="alert" className="mb-2 text-sm text-danger">{[say('leader_id'), say('center_leader_id')].filter(Boolean).join('. ')}</p>}
      <FormError error={error} />
      <div aria-hidden className={cx('hidden border-b border-line pb-2 text-xs font-medium text-muted', COLS)}><span>No</span><span>Borrower</span><span>Loan amount</span><span>{PAY_WAYS[way].short}</span><span>Purpose</span><span>{PAY_WAYS[way].each}</span><span>Note</span></div>
      <ol className="grid gap-3 lg:gap-0">
        {d.members.map((m, i) => {
          const who = v.members.find((x) => x.customer_id === m.customer_id);
          const name = who?.full_name ?? 'Loading…';
          const may = (f: string) => write && (!fix || fix.application.includes('members') || (fix.members[m.customer_id] ?? []).includes(f));
          const parts = (fix?.members[m.customer_id] ?? []).filter((f) => BUSY_PART[f]);
          const bad = say('member', m.customer_id);
          const loan = who?.loan;
          const form = (part?: string) => `/customers/${m.customer_id}/form?${part ? `part=${part}&` : ''}back=${encodeURIComponent(`/sales/forms/${formId}`)}`;
          return (
            <li key={m.customer_id} id={boxId('member', m.customer_id)} tabIndex={-1} aria-label={name} data-testid={`member-${i + 1}`} className="rounded-card border border-line p-3 outline-none lg:rounded-none lg:border-0 lg:border-b lg:px-0">
              <div className={cx('grid gap-3 sm:grid-cols-2 lg:items-start', COLS)}>
                <span className="hidden pt-2.5 text-sm text-muted lg:block">{i + 1}</span>
                <div className="flex min-w-0 items-center gap-3 sm:col-span-2 lg:col-span-1">
                  <Face id={who?.photo_file_id ?? null} name={name} />
                  <span className="min-w-0"><span className="block text-xs text-muted"><span className="lg:hidden">{group ? `${i + 1}. ` : ''}</span>{who?.customer_code}</span><span className="block font-medium [overflow-wrap:anywhere]">{name}</span></span>
                </div>
                <Cell label="Loan amount" error={say('amount', m.customer_id)}>
                  <span className="relative block"><span aria-hidden className="absolute left-3 top-1/2 -translate-y-1/2 text-muted">₹</span>
                    <Input id={boxId('amount', m.customer_id)} aria-label={`Loan amount for ${name}`} className="pl-7! tabular" inputMode="decimal" list="sale-amounts" autoComplete="off" disabled={!may('requested_amount')} value={m.amount}
                      onChange={(e) => setM(m.customer_id, { amount: e.target.value })} onBlur={(e) => { const p = parseMoney(e.target.value); const nice = p && rupees(p).slice(1); if (nice && nice !== e.target.value) setM(m.customer_id, { amount: nice }); }} /></span>
                </Cell>
                <Cell label={PAY_WAYS[way].short} error={say('times', m.customer_id)}>
                  <Select id={boxId('times', m.customer_id)} aria-label={`${PAY_WAYS[way].short} for ${name}`} disabled={!may('tenure_weeks')} value={m.times ?? ''} onChange={(e) => { setM(m.customer_id, { times: e.target.value ? Number(e.target.value) : null }, 0); chose(e.target); }}>
                    <option value="">Choose</option>
                    {[...new Set([...(product?.times ?? []), ...(m.times ? [m.times] : [])])].sort((a, b) => a - b).map((t) => <option key={t} value={t}>{t}</option>)}
                  </Select>
                </Cell>
                <Cell label="Purpose" error={say('purpose', m.customer_id)}>
                  <Select id={boxId('purpose', m.customer_id)} aria-label={`Purpose for ${name}`} disabled={!may('purpose')} value={m.purpose} onChange={(e) => { setM(m.customer_id, { purpose: e.target.value as Member['purpose'] }); chose(e.target); }}>
                    <option value="">Choose</option>{LOAN_PURPOSES.map((p) => <option key={p} value={p}>{p}</option>)}
                  </Select>
                  {m.purpose === 'Other' && <Input aria-label={`Other purpose for ${name}`} className="mt-1" placeholder="What for?" disabled={!may('purpose')} value={m.purpose_other} onChange={(e) => setM(m.customer_id, { purpose_other: e.target.value })} />}
                </Cell>
                <Cell label={PAY_WAYS[way].each}>
                  {loan ? <button type="button" aria-expanded={open === m.customer_id} className="min-h-11 text-left" onClick={() => setOpen(open === m.customer_id ? null : m.customer_id)}><span className="font-semibold tabular underline decoration-dotted">{rupees(loan.each)}</span><span className="block text-xs text-muted">{rupees(loan.total)} in all</span></button> : <span className="flex min-h-11 items-center text-muted">—</span>}
                </Cell>
                <Cell label="Note"><span className={cx('flex min-h-11 items-center text-sm', who && !bad && who.note === 'Ready' ? 'text-success' : 'text-muted')}>{bad ? '' : who?.note}</span></Cell>
              </div>
              {open === m.customer_id && loan && <p className="mt-2 rounded-[var(--radius-control)] bg-bg p-3 text-sm">{loan.last !== loan.each ? `${loan.times - 1} of ${rupees(loan.each)} and a last one of ${rupees(loan.last)}` : `${loan.times} of ${rupees(loan.each)}`}. {rupees(loan.amount)} loan and {rupees(loan.interest)} interest at {loan.annual_rate_pct}% a year, flat.</p>}
              {bad && <p role="alert" className="mt-2 text-sm text-danger">{bad} {can1(who) && <Link className="underline" to={form()}>Complete now</Link>}</p>}
              {who?.ask_changed && write && (
                <div id={boxId('changed', m.customer_id)} className="mt-2 flex flex-wrap items-center gap-2 rounded-[var(--radius-control)] bg-gold/15 p-2 text-sm">
                  <span className="mr-auto">A new loan for {name}. Is anything changed since the last one?</span>
                  <Button className={small} busy={busy} onClick={() => void unchanged(m.customer_id)}>Nothing changed</Button><Link className="px-2 text-primary underline" to={form('personal')}>Yes, change it</Link>
                </div>
              )}
              {parts.length > 0 && <p className="mt-2 text-sm">Put right with the customer: {parts.map((f, n) => <span key={f}>{n ? ', ' : ''}<Link className="text-primary underline" to={form(BUSY_PART[f]![1])}>{BUSY_PART[f]![0]}</Link></span>)}</p>}
              <div className="mt-2 flex flex-wrap items-center gap-2 lg:pl-11">
                {group && (d.leader_id === m.customer_id ? <StatusBadge status="Group leader" tone="blue" /> : !list && <Button id={i === 0 || (i === 1 && d.leader_id === top.customer_id) ? boxId('leader_id') : undefined} className={small} aria-label={`Make ${name} the group leader`} onClick={() => change((x) => ({ ...x, leader_id: m.customer_id }), 0)}>Make leader</Button>)}
                {group && (head === m.customer_id ? <StatusBadge status="Center leader" tone="blue" /> : !list && who && <Button id={i === 0 ? boxId('center_leader_id') : undefined} className={small} aria-label={`Make ${name} the center leader`} onClick={() => lead(who)}>Make center leader</Button>)}
                {!list && <Button variant="ghost" className={cx(small, 'ml-auto')} aria-label={`Take ${name} off`} onClick={() => change((x) => ({ ...x, members: x.members.filter((y) => y.customer_id !== m.customer_id), leader_id: x.leader_id === m.customer_id ? null : x.leader_id, center_leader_id: x.center_leader_id === m.customer_id ? null : x.center_leader_id }), 0)}>Take off</Button>}
              </div>
            </li>
          );
        })}
      </ol>
      <datalist id="sale-amounts">{(product?.amounts ?? []).map((a) => <option key={a} value={rupees(a).slice(1)} />)}</datalist>
      {ask && leads && (
        <Dialog title="Change the center leader" onClose={() => setAsk(null)}>
          <p className="mb-4">Change the center leader from {leads.full_name} to {ask.full_name}?</p>
          <div className="flex flex-wrap gap-2"><Button variant="primary" onClick={() => { change((x) => ({ ...x, center_leader_id: ask.customer_id }), 0); setAsk(null); }}>Change</Button><Button onClick={() => setAsk(null)}>Keep {leads.full_name}</Button></div>
        </Dialog>
      )}
    </>
  );
}
const can1 = (who: SalePerson | undefined) => Boolean(who && !who.cannot && who.missing.length);

const Cell = ({ label, error, children }: { label: string; error?: string; children: ReactNode }) => (
  <div className="min-w-0"><span aria-hidden className="mb-1 block text-xs font-medium text-muted lg:hidden">{label}</span>{children}{error && <span role="alert" className="mt-1 block text-xs text-danger">{error}</span>}</div>
);
const Face = ({ id, name }: { id: string | null; name: string }) => (id ? <StoredPhoto fileId={id} purpose="Loan form" alt="" className="size-10 shrink-0 rounded-full object-cover" /> : <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-full bg-primary-soft text-sm font-semibold text-primary">{name.replace(/^DUMMY\s+/, '').slice(0, 1)}</span>);

function Business({ d, set, say, locked }: { d: SaleData; set: (more: Partial<SaleData>) => void; say: (f: string) => string | undefined; locked: boolean }) {
  const b = d.business;
  const on = (more: Partial<SaleData['business']>) => set({ business: { ...b, ...more } });
  return (
    <Part letter="C" title="Business">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Business name" required error={say('business.name')}><Input id={boxId('business.name')} disabled={locked} value={b.name} onChange={(e) => on({ name: e.target.value })} /></Field>
        <Field label="Kind of business" required error={say('business.business_type')}><Select id={boxId('business.business_type')} disabled={locked} value={b.business_type} onChange={(e) => { on({ business_type: e.target.value }); chose(e.target); }}><option value="">Choose</option>{Object.entries(BUSINESS_KINDS).map(([k, t]) => <option key={k} value={k}>{t}</option>)}</Select></Field>
        {b.business_type === 'other' && <Field label="What kind?" required error={say('business.business_type_other')}><Input id={boxId('business.business_type_other')} disabled={locked} value={b.business_type_other} onChange={(e) => on({ business_type_other: e.target.value })} /></Field>}
        <Field label="Business address" required error={say('business.address')}><Input id={boxId('business.address')} disabled={locked} value={b.address} onChange={(e) => on({ address: e.target.value })} /></Field>
      </div>
    </Part>
  );
}

/** Customers who are Ready for loan first, the newest on top; the others in grey with the reason (C-19). */
function AddPeople({ saleId, group, has, onClose, onAdd }: { saleId: string; group: boolean; has: Set<string>; onClose: () => void; onAdd: (ids: string[]) => void }) {
  const { can } = useSession();
  const [q, setQ] = useState('');
  const [ask, setAsk] = useState('');
  const [size, setSize] = useState(30);
  const [picked, setPicked] = useState<string[]>([]);
  useEffect(() => { const t = window.setTimeout(() => setAsk(q.trim()), 300); return () => window.clearTimeout(t); }, [q]);
  const list = useLoad(() => api<List<SalePerson>>('GET', `/sales/${saleId}/people?limit=${size}${ask ? `&q=${encodeURIComponent(ask)}` : ''}`), [saleId, ask, size]);
  const back = encodeURIComponent(formPath(saleId));
  const press = (id: string) => (group ? setPicked((x) => (x.includes(id) ? x.filter((y) => y !== id) : [...x, id])) : onAdd([id]));
  return (
    <Dialog wide title={group ? 'Add members' : 'Choose the borrower'} onClose={onClose}>
      <Input type="search" aria-label="Find a customer" placeholder="Name, customer ID or mobile" value={q} onChange={(e) => { setQ(e.target.value); setSize(30); }} />
      <div className="my-3 max-h-[52dvh] overflow-y-auto">
        {list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : !list.data ? <Skeleton /> : list.data.data.length === 0 ? <EmptyState title="No customer found">A new person starts in Verification.</EmptyState> : (
          <ul className="grid gap-1" aria-label="Customers">
            {list.data.data.map((c) => {
              const why = has.has(c.customer_id) ? 'Added already' : c.cannot ?? (c.missing.length ? `Not ready: ${c.missing.join(', ')}` : null);
              const text = <span className="min-w-0 flex-1"><span className="font-medium">{c.full_name}</span> <span className="text-sm text-muted">{c.customer_code} · {spaced(c.primary_mobile)}{c.center_name && ` · ${c.center_name}`}</span>{why && <span className="block text-sm">{why}</span>}</span>;
              return why ? (
                <li key={c.customer_id} className="flex min-h-14 items-center gap-3 rounded-[var(--radius-control)] bg-bg px-3 py-2 text-muted"><Face id={c.photo_file_id} name={c.full_name} />{text}{!c.cannot && !has.has(c.customer_id) && can('customer.write') && <Link className="shrink-0 text-sm font-semibold text-primary underline" to={`/customers/${c.customer_id}/form?back=${encodeURIComponent(formPath(saleId, c.customer_id))}`}>Complete now</Link>}</li>
              ) : (
                <li key={c.customer_id}><label className={cx('flex min-h-14 cursor-pointer items-center gap-3 rounded-[var(--radius-control)] border px-3 py-2 focus-within:outline-2 focus-within:outline-primary', picked.includes(c.customer_id) ? 'border-primary bg-primary-soft' : 'border-line hover:border-primary')}><input type="checkbox" className="size-5 accent-primary" checked={picked.includes(c.customer_id)} onChange={() => press(c.customer_id)} /><Face id={c.photo_file_id} name={c.full_name} />{text}<span className={cx('shrink-0 text-sm font-medium', c.running_loan ? 'text-warning' : 'text-success')}>{c.running_loan ? 'Has a running loan' : 'Ready'}</span></label></li>
              );
            })}
          </ul>
        )}
        {(list.data?.meta.total ?? 0) > size && size < 100 && <Button className="mt-2" busy={list.loading} onClick={() => setSize((n) => Math.min(100, n + 35))}>Show more</Button>}
      </div>
      <div className="flex flex-wrap items-center gap-3 border-t border-line pt-3">
        {group && <Button variant="primary" disabled={!picked.length} onClick={() => onAdd(picked)}>{picked.length ? `Add ${counted(picked.length, 'member')}` : 'Add'}</Button>}
        <Button onClick={onClose}>Cancel</Button>
        {can('verification.initiate') && <Link className="ml-auto text-sm text-primary underline" to={`/verification/new?back=${back}`}>New customer</Link>}
      </div>
    </Dialog>
  );
}

// ---------- After "Submit application" ----------

function Done({ v, r }: { v: SaleView; r: SaleResult }) {
  return (
    <>
      <PageHeader title={r.group_id ? `${r.group_name} is submitted` : `${r.application_no} is submitted`} crumbs={['Sales', PRODUCT_TYPES[v.kind]]} />
      <Card className="mb-4">
        <dl className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          {r.group_code && <div><dt className="text-sm text-muted">Group ID</dt><dd className="text-xl font-semibold">{r.group_code}</dd></div>}
          <div><dt className="text-sm text-muted">Total</dt><dd className="text-xl font-semibold tabular">{rupees(r.total)}</dd></div>
          {r.cgt_on ? <div><dt className="text-sm text-muted">CGT</dt><dd className="text-xl font-semibold">{dateWords(r.cgt_on)}{r.cgt_time && `, ${r.cgt_time.slice(0, 5)}`}</dd></div> : <div><dt className="text-sm text-muted">Next</dt><dd className="text-xl font-semibold">{STAGES.approval}</dd></div>}
        </dl>
        <h2 className="mb-2 mt-6">{r.applications.length > 1 ? 'Applications' : 'Application'}</h2>
        <table className="w-full max-w-2xl text-left text-sm"><tbody>{r.applications.map((a) => <tr key={a.application_no} className="border-t border-line"><td className="py-2 pr-4 tabular">{a.application_no}</td><td className="pr-4 font-medium [overflow-wrap:anywhere]">{a.full_name}</td><td className="text-right tabular">{rupees(a.amount)}</td></tr>)}</tbody></table>
        {r.still_to_give.length > 0 && <><h2 className="mb-1 mt-6">Still to be given</h2><ul className="list-disc pl-5 text-sm">{r.still_to_give.map((x) => <li key={x}>{sentence(x)}</li>)}</ul></>}
        <div className="mt-6 flex flex-wrap gap-2">
          {r.group_id && <Link to={`/sales/groups/${r.group_id}`}><Button variant="primary">Open the group</Button></Link>}
          <Link to={`/sales/applications/${r.application_id}`}><Button variant={r.group_id ? 'secondary' : 'primary'}>Open the application</Button></Link>
          <Link to={`/sales/new/${v.kind}`}><Button>New {PRODUCT_TYPES[v.kind].toLowerCase()}</Button></Link>
        </div>
      </Card>
    </>
  );
}
