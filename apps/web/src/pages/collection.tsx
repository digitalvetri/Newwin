import { addMoney, counted } from '@newwin/contracts';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, Navigate, useParams, useSearchParams } from 'react-router';
import { api, openDownload, type List } from '../api';
import { loadCenters } from '../components/center-box';
import { CollectBox, FollowupBox, NotPaidBox, reasonName, WrongEntryBox, type Person, type Saved } from '../components/collect-box';
import { FiveBoxes, type Figures } from '../components/figures';
import { rupees, toApiError } from '../components/loan-ui';
import { Mobile } from '../components/mobile';
import { SavingsToReturn } from '../components/savings';
import { Button, cx, EmptyState, ErrorState, Field, fmtDate, FormError, Input, intoRow, PageHeader, Select, Skeleton, StatusBadge, useLoad, useSubmit } from '../components/ui';
import { useSession } from '../session';
import { loadOpenBranches } from './organization';
import { HOW, ReceiptButtons } from './payment';
import { clock } from './payouts';
import { Directions } from './sales';

/** C-28: Collection. The boxes, then everyone to collect from; each other tab is one question about the same people. */

const TABS = { to_collect: 'To collect', collected: 'Collected', not_collected: 'Not collected', part_paid: 'Part paid', promises: 'Promise to pay', overdue: 'Overdue', advance: 'Advance', unpaid: 'Due and unpaid' } as const;
type Tab = keyof typeof TABS;
const SHOWN: Tab[] = ['to_collect', 'collected', 'not_collected', 'part_paid', 'promises', 'overdue', 'advance'];
const PROMISE = { coming: 'Coming', today: 'Today', kept: 'Kept', broken: 'Broken' } as const;
type Promised = keyof typeof PROMISE;
const FILTERS = ['date', 'branch_id', 'center_id', 'group_id', 'agent_id', 'loan_type', 'pin_code', 'q', 'from', 'to', 'delay'] as const;
type Filter = (typeof FILTERS)[number];

interface Row extends Person {
  loan_no: string; loan_type: string; customer_id: string; primary_mobile: string; group_id: string | null; group_code: string | null; group_name: string | null; center: string | null; meeting_time: string | null; place: string | null; latitude: string | null; longitude: string | null;
  instalment_no: number | null; payments: number; periods_per_year: number | null; due_today: string; arrears: string; to_collect: string; to_be_checked: string; days_late: number; missed: number; overdue: string;
  part_paid: string; part_left: string; last_paid: string | null; ahead: string; ahead_from: number | null; ahead_to: number | null; next_due: string | null; said: string | null; last_outcome: string | null; last_contacted_at: string | null; last_by: string | null;
  promise: Promised | null; promised_amount: string | null; promised_date: string | null; taken_by: string | null; field_executive: string | null;
}
interface Paid {
  payment_id: string; payment_no: string; amount: string; to_loan: string; to_savings: string; payment_mode: string; transaction_reference: string | null; status: string; collected_at: string; receipt_no: string | null; paid_by_name: string | null; loan_id: string; loan_no: string; customer_id: string; customer: string; customer_code: string; primary_mobile: string; group_code: string | null; center: string | null;
  taken_by: string; mine: boolean; wrong_entry: { id: string; reason: string; by_name: string; mine: boolean } | null; cancelled_because: string | null;
}
interface Head { date: string; today: string; boxes: Figures; left: { overdue: { amount: string; people: number } }; counts: Record<Tab, number>; promises: Record<Promised, number>; late: { days: string; people: number; amount: string }[] }

const days = (n: number) => `${counted(n, 'day')} late`;
const lastPart = (r: Row) => `${r.periods_per_year === 52 ? 'Week' : r.periods_per_year === 12 ? 'Month' : 'Payment'} ${r.instalment_no ?? 1} of ${r.payments}`;
const time12 = (t: string) => { const h = Number(t.slice(0, 2)); return `${h % 12 || 12}:${t.slice(3, 5)} ${h < 12 ? 'am' : 'pm'}`; };

type Box = { kind: 'collect' | 'not_paid' | 'followup'; who: Person } | { kind: 'wrong'; p: Paid } | null;

export function CollectionPage() {
  const { can } = useSession();
  const [params, setParams] = useSearchParams();
  const asked = params.get('tab') as Tab | null;
  const tab: Tab = asked && asked in TABS ? asked : 'to_collect';
  const filters = Object.fromEntries(FILTERS.map((k) => [k, params.get(k) ?? ''])) as Record<Filter, string>;
  const promise = params.get('promise') ?? '';
  const [q, setQ] = useState(filters.q);
  const [more, setMore] = useState(['group_id', 'agent_id', 'loan_type', 'pin_code', 'from', 'to'].some((k) => filters[k as Filter]));
  const [box, setBox] = useState<Box>(null);
  const [saved, setSaved] = useState<Saved | null>(null);
  const [exporting, setExporting] = useState(false);
  const [problem, setProblem] = useState<ReturnType<typeof toApiError> | null>(null);

  const change = (next: Partial<Record<Filter | 'tab' | 'promise', string>>) => setParams((old) => {
    const p = new URLSearchParams(old);
    for (const [k, v] of Object.entries(next)) { if (v) p.set(k, v); else p.delete(k); }
    return p;
  }, { replace: true });
  useEffect(() => {
    if (q.trim() === filters.q) return;
    const t = setTimeout(() => change({ q: q.trim() }), 300);
    return () => clearTimeout(t);
  }, [q]); // eslint-disable-line react-hooks/exhaustive-deps

  const query = new URLSearchParams(FILTERS.filter((k) => filters[k] && (k !== 'pin_code' || /^\d{6}$/.test(filters.pin_code))).map((k) => [k, filters[k]])).toString();
  const listQuery = `${query}${tab === 'promises' && promise ? `${query ? '&' : ''}promise=${promise}` : ''}`;
  const head = useLoad(() => api<{ data: Head }>('GET', `/collections/desk?${query}`).then((r) => r.data), [query]);
  const list = useLoad(() => api<List<Row | Paid>>('GET', `/collections/desk/${tab}?${listQuery}${listQuery ? '&' : ''}limit=300`).then((r) => ({ tab, ...r })), [tab, listQuery]);
  const reload = () => Promise.all([head.reload(), list.reload()]);
  // A box closed after a lost answer may have saved something, so the list is read again.
  const shut = () => { setBox(null); void reload(); };
  const branches = useLoad(loadOpenBranches);
  const centers = useLoad(() => loadCenters(filters.branch_id || undefined), [filters.branch_id]);

  // A link from another page can open the box of one person: ?collect= or ?followup=.
  const [wanted, wantedFor] = params.get('collect') ? (['collect', params.get('collect')!] as const) : params.get('followup') ? (['followup', params.get('followup')!] as const) : [null, ''];
  useEffect(() => {
    if (!wanted) return;
    api<{ data: { id: string; full_name: string; customer_code: string } }>('GET', `/loans/${wantedFor}`).then(({ data: l }) => { setBox({ kind: wanted, who: { loan_id: l.id, customer: l.full_name, customer_code: l.customer_code } }); }, (e) => { setProblem(toApiError(e)); });
    setParams((old) => { const p = new URLSearchParams(old); p.delete('collect'); p.delete('followup'); return p; }, { replace: true });
  }, [wanted, wantedFor]); // eslint-disable-line react-hooks/exhaustive-deps

  const link = (t: Tab) => `/collection?${new URLSearchParams([...(FILTERS.filter((k) => filters[k]).map((k) => [k, filters[k]] as [string, string])), ['tab', t]])}`;
  const exportList = async () => {
    setExporting(true);
    setProblem(null);
    try {
      const a = document.createElement('a');
      a.href = await openDownload(`/api/v1/collections/desk/${tab}/export?${listQuery}`);
      a.download = `collection-${tab.replace('_', '-')}.xlsx`;
      a.click();
    } catch (e) {
      setProblem(toApiError(e));
    } finally {
      setExporting(false);
    }
  };
  const h = head.data;
  const today = !h || h.date === h.today;
  const word = today ? 'Today' : fmtDate(h.date);
  const names: [string, string, string, string, string] = [today ? 'Today collection' : `Collection ${word}`, `${word} collected`, `${word} savings collection`, `${word} savings collected`, today ? 'Overall collected today' : `Overall collected ${word}`];
  const filtered = FILTERS.some((k) => filters[k]);
  return (
    <>
      <PageHeader title="Collection" crumbs={['Collection']} />
      <div className="mb-3 grid grid-cols-2 gap-2 lg:grid-cols-[10rem_1fr_1fr_1.4fr]">
        <Input type="date" aria-label="Date" value={filters.date || h?.today || ''} onChange={(e) => change({ date: e.target.value === h?.today ? '' : e.target.value })} />
        <Select aria-label="Branch" value={filters.branch_id} onChange={(e) => change({ branch_id: e.target.value, center_id: '', group_id: '' })}><option value="">All branches</option>{branches.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>
        <Select aria-label="Center" value={filters.center_id} onChange={(e) => change({ center_id: e.target.value, group_id: '' })}><option value="">All centers</option>{centers.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
        <Input type="search" aria-label="Name, ID or mobile" placeholder="Name, ID or mobile" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {head.error ? <ErrorState error={head.error} onRetry={head.reload} /> : !h ? <Skeleton rows={2} /> : <FiveBoxes f={h.boxes} label={today ? 'Today' : word} names={names} to={(k) => link(k === 'collection' || k === 'savings_collection' ? 'to_collect' : 'collected')} />}

      <div role="tablist" aria-label="Collection" className="mb-3 mt-5 flex gap-1 overflow-x-auto border-b border-line">
        {(tab === 'unpaid' ? [...SHOWN, 'unpaid' as const] : SHOWN).map((t) => <button key={t} type="button" role="tab" aria-selected={tab === t} ref={tab === t ? intoRow : undefined} onClick={() => { setSaved(null); change({ tab: t === 'to_collect' ? '' : t, promise: '' }); }} className={cx('-mb-px min-h-11 shrink-0 border-b-2 px-3 text-sm', tab === t ? 'border-primary font-semibold text-primary' : 'border-transparent text-muted hover:text-ink')}>{TABS[t]} {h && <span className="tabular">{h.counts[t]}</span>}</button>)}
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
        <Button variant="ghost" aria-expanded={more} onClick={() => setMore(!more)}>{more ? 'Fewer filters' : 'More filters'}</Button>
        {filtered && <Button variant="ghost" onClick={() => { setQ(''); change(Object.fromEntries(FILTERS.map((k) => [k, '']))); }}>Clear</Button>}
        <Button variant="ghost" busy={exporting} onClick={() => void exportList()}>Export</Button>
      </div>
      {more && <MoreFilters f={filters} change={change} late={h?.late.map((l) => l.days) ?? []} />}
      {tab === 'promises' && h && <Chips label="Promises" all={h.promises.coming + h.promises.today + h.promises.kept + h.promises.broken} items={(Object.keys(PROMISE) as Promised[]).map((k) => ({ key: k, text: PROMISE[k], n: h.promises[k] }))} value={promise} onChange={(v) => change({ promise: v })} />}
      {tab === 'overdue' && h && <Chips label="Delay" all={h.late.reduce((n, l) => n + l.people, 0)} items={h.late.map((l) => ({ key: l.days, text: `${l.days} days`, n: l.people, sub: rupees(l.amount) }))} value={filters.delay} onChange={(v) => change({ delay: v })} />}
      <FormError error={problem} />
      {saved && <SavedStrip s={saved} onClose={() => setSaved(null)} />}

      {list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : !list.data || list.data.tab !== tab ? <Skeleton /> : list.data.data.length === 0 ? <Empty tab={tab} filtered={filtered} /> : (
        <div aria-busy={list.loading}>
          {tab === 'collected' ? <ul className="grid gap-2">{(list.data.data as Paid[]).map((p) => <PaidRow key={p.payment_id} p={p} onWrong={() => setBox({ kind: 'wrong', p })} onChanged={reload} />)}</ul> : <People tab={tab} rows={list.data.data as Row[]} open={(kind, who) => setBox({ kind, who })} />}
          {(list.data.meta.total ?? 0) > list.data.data.length && <p role="status" className="mt-3 text-sm text-muted">The first {list.data.data.length} of {list.data.meta.total}. Choose a center or search to see the others, or use Export.</p>}
        </div>
      )}
      {(can('disbursement.prepare') || can('disbursement.authorise')) && <SavingsToReturn />}

      {box?.kind === 'collect' && <CollectBox who={box.who} onClose={shut} onSaved={(s) => { setBox(null); setSaved(s); void reload(); }} />}
      {box?.kind === 'not_paid' && <NotPaidBox who={box.who} onClose={shut} onDone={() => { setBox(null); setSaved(null); void reload(); }} />}
      {box?.kind === 'followup' && <FollowupBox who={box.who} onClose={() => setBox(null)} onDone={() => void reload()} />}
      {box?.kind === 'wrong' && <WrongEntryBox paymentId={box.p.payment_id} title={`Wrong entry: ${box.p.customer}, ${rupees(box.p.amount)}`} onClose={shut} onDone={() => { setBox(null); void reload(); }} />}
    </>
  );
}

function MoreFilters({ f, change, late }: { f: Record<Filter, string>; change: (n: Partial<Record<Filter, string>>) => void; late: string[] }) {
  const { can } = useSession();
  const groups = useLoad(() => (can('group.read') ? api<List<{ id: string; name: string; group_code: string }>>('GET', `/groups?limit=100${f.center_id ? `&center_id=${f.center_id}` : ''}${f.branch_id ? `&branch_id=${f.branch_id}` : ''}`).then((r) => r.data) : Promise.resolve([])), [f.center_id, f.branch_id]);
  const people = useLoad(() => api<List<{ id: string; full_name: string }>>('GET', '/agents?status=active&limit=200').then((r) => r.data));
  const [pin, setPin] = useState(f.pin_code);
  useEffect(() => setPin(f.pin_code), [f.pin_code]);
  return (
    <div className="mb-4 grid grid-cols-2 gap-3 rounded-card border border-line bg-surface p-3 md:grid-cols-4">
      <Field label="Group"><Select value={f.group_id} onChange={(e) => change({ group_id: e.target.value })}><option value="">All</option>{groups.data?.map((g) => <option key={g.id} value={g.id}>{g.group_code} {g.name}</option>)}</Select></Field>
      <Field label="PIN code"><Input inputMode="numeric" maxLength={6} value={pin} onChange={(e) => { const v = e.target.value.replace(/\D/g, ''); setPin(v); if (v.length === 6 || !v) change({ pin_code: v }); }} /></Field>
      <Field label="Field Executive"><Select value={f.agent_id} onChange={(e) => change({ agent_id: e.target.value })}><option value="">All</option>{people.data?.map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}</Select></Field>
      <Field label="Loan type"><Select value={f.loan_type} onChange={(e) => change({ loan_type: e.target.value })}><option value="">All</option><option value="group">Group</option><option value="individual">Individual</option><option value="business">Business</option></Select></Field>
      <Field label="Date from"><Input type="date" value={f.from} max={f.to || undefined} onChange={(e) => change({ from: e.target.value })} /></Field>
      <Field label="Date to"><Input type="date" value={f.to} min={f.from || undefined} onChange={(e) => change({ to: e.target.value })} /></Field>
      <Field label="Delay days"><Select value={f.delay} onChange={(e) => change({ delay: e.target.value })}><option value="">All</option>{late.map((d) => <option key={d} value={d}>{d}</option>)}</Select></Field>
    </div>
  );
}

function Chips({ label, all, items, value, onChange }: { label: string; all: number; items: { key: string; text: string; n: number; sub?: string }[]; value: string; onChange: (v: string) => void }) {
  const chip = (key: string, text: string, n: number, sub?: string) => <button key={key} type="button" aria-pressed={value === key} onClick={() => onChange(key)} className={cx('min-h-11 rounded-[var(--radius-control)] border px-3 py-1 text-left text-sm', value === key ? 'border-primary bg-primary-soft font-semibold text-primary' : 'border-line bg-surface')}>{text} <span className="tabular">{n}</span>{sub && <span className="tabular block text-xs text-muted">{sub}</span>}</button>;
  return <div role="group" aria-label={label} className="mb-3 flex flex-wrap gap-2">{chip('', 'All', all)}{items.map((i) => chip(i.key, i.text, i.n, i.sub))}</div>;
}

function SavedStrip({ s, onClose }: { s: Saved; onClose: () => void }) {
  return (
    <div role="status" className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-card border border-success/40 bg-success/5 p-3 text-sm">
      <span><span className="font-semibold">{s.person} paid <span className="tabular">{rupees(s.amount)}</span></span>{s.status === 'posted' ? <span className="block text-muted">Loan <span className="tabular">{rupees(s.split.loan)}</span>, savings <span className="tabular">{rupees(s.split.savings)}</span>, savings total <span className="tabular">{rupees(s.split.savings_total)}</span></span> : <span className="block text-warning">To be checked. It is counted when the money is seen on the bank statement.</span>}</span>
      <span className="flex flex-wrap items-center gap-2">{s.receipt_no && <ReceiptButtons receiptNo={s.receipt_no} name={false} />}<Button variant="ghost" onClick={onClose}>Close</Button></span>
    </div>
  );
}

function Empty({ tab, filtered }: { tab: Tab; filtered: boolean }) {
  const words: Record<Tab, [string, string]> = {
    to_collect: ['Nobody left to collect from', 'Everyone due on this day has paid, or is in another tab.'], collected: ['Nothing collected yet', 'Payments of this day show here.'], not_collected: ['Nobody missed a payment', 'People marked "Did not pay" show here.'],
    part_paid: ['No part payments', 'People who paid less than their payment show here.'], promises: ['No promises', 'People who gave a date to pay show here.'], overdue: ['Nobody is late', 'People with an unpaid payment after its due date show here.'], advance: ['Nobody paid in advance', 'People who chose "Next week too" show here.'], unpaid: ['Everyone paid', 'People due on this day who have not paid show here.'],
  };
  return <EmptyState title={filtered ? 'Nobody found' : words[tab][0]}>{filtered ? 'Change the filters, or press Clear.' : words[tab][1]}</EmptyState>;
}

/** People under their meeting: center, time, group and the sum to collect. The other tabs are one plain list. */
function People({ tab, rows, open }: { tab: Tab; rows: Row[]; open: (kind: 'collect' | 'not_paid' | 'followup', who: Person) => void }) {
  if (tab !== 'to_collect' && tab !== 'unpaid') return <ul className="grid gap-2">{rows.map((r) => <PersonRow key={r.loan_id} tab={tab} r={r} open={open} />)}</ul>;
  const parts = new Map<string, Row[]>();
  for (const r of rows) {
    const key = `${Number(r.due_today) > 0 ? 'due' : 'late'}:${r.group_id ?? ''}`;
    parts.set(key, [...(parts.get(key) ?? []), r]);
  }
  return (
    <div className="grid gap-5">
      {[...parts].map(([key, list]) => {
        const g = list[0]!;
        const late = key.startsWith('late');
        return (
          <section key={key} aria-label={g.group_id ? g.group_code! : late ? 'Late loans without a group' : 'Individual and business loans'}>
            <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm [overflow-wrap:anywhere]">
              <h2 className="text-base font-semibold">{g.group_id ? g.center : 'Individual and business loans'}</h2>
              {g.group_id && <><span>{g.group_code}{g.group_name && g.group_name !== g.group_code ? `, ${g.group_name}` : ''}</span>{!late && g.meeting_time && <span>{time12(g.meeting_time)}</span>}</>}
              {late && <StatusBadge status="Late from earlier days" tone="red" />}
              <span className="text-muted">{counted(list.length, g.group_id ? 'member' : 'person', g.group_id ? undefined : 'people')}</span>
              <span className="tabular font-semibold">{rupees(addMoney(list.map((r) => r.to_collect)))}</span>
              {g.group_id && g.latitude && <Directions lat={g.latitude} lng={g.longitude!} />}
            </div>
            <ul className="grid gap-2">{list.map((r) => <PersonRow key={r.loan_id} tab={tab} r={r} open={open} />)}</ul>
          </section>
        );
      })}
    </div>
  );
}

const line = 'grid gap-x-4 gap-y-2 rounded-card border border-line bg-surface p-3 text-sm shadow-card md:grid-cols-[1fr_1fr_auto] md:items-center xl:grid-cols-[minmax(12rem,1.2fr)_minmax(10rem,1fr)_minmax(9rem,.8fr)_auto]';

const Who = ({ r }: { r: { customer: string; customer_code: string; customer_id: string; primary_mobile: string; group_code?: string | null } }) => (
  <div className="flex flex-wrap items-center gap-x-4 md:block"><span><Link className="font-semibold text-primary underline" to={`/customers/${r.customer_id}`}>{r.customer}</Link><span className="block font-mono text-xs text-muted">{r.customer_code}</span></span><Mobile n={r.primary_mobile} /></div>
);

function PersonRow({ tab, r, open }: { tab: Tab; r: Row; open: (kind: 'collect' | 'not_paid' | 'followup', who: Person) => void }) {
  const { can } = useSession();
  const grouped = tab === 'to_collect' || tab === 'unpaid';
  const late = r.days_late > 0 && <span className="font-medium text-danger">{days(r.days_late)}</span>;
  const about: Record<Exclude<Tab, 'collected'>, ReactNode> = {
    to_collect: lastPart(r), unpaid: lastPart(r),
    not_collected: <>{r.said ? reasonName(r.said) : 'No reason given'}{r.promised_date && r.promise !== 'kept' && <span className="block text-muted">Promised for {fmtDate(r.promised_date)}</span>}</>,
    part_paid: <>Paid <span className="tabular font-medium">{rupees(r.part_paid)}</span>{r.last_paid && ` on ${fmtDate(r.last_paid)}`}{r.promised_date && r.promise !== 'kept' && <span className="block text-muted">Promised for {fmtDate(r.promised_date)}</span>}</>,
    promises: <><StatusBadge status={r.promise ? PROMISE[r.promise] : ''} tone={r.promise === 'kept' ? 'green' : r.promise === 'broken' ? 'red' : r.promise === 'today' ? 'amber' : 'blue'} /><span className="block">{fmtDate(r.promised_date)}, told {r.taken_by}</span></>,
    overdue: <>{counted(r.missed, 'payment')} missed{r.field_executive && <span className="block text-muted">Field Executive {r.field_executive}</span>}</>,
    advance: <>{r.ahead_from === r.ahead_to ? `Payment ${r.ahead_from}` : `Payments ${r.ahead_from} to ${r.ahead_to}`} of {r.payments}<span className="block text-muted">Next due {fmtDate(r.next_due)}</span></>,
  };
  const sum: Record<Exclude<Tab, 'collected'>, [string, string]> = { to_collect: ['To collect', r.to_collect], unpaid: ['To collect', r.to_collect], not_collected: ['To collect', r.to_collect], part_paid: ['Still to pay', r.part_left], promises: ['Promised', r.promised_amount ?? r.to_collect], overdue: ['Overdue', r.overdue], advance: ['In advance', r.ahead] };
  const [name, amount] = sum[tab as Exclude<Tab, 'collected'>];
  const followup = tab !== 'to_collect' && tab !== 'unpaid' && can('overdue.read');
  const collect = can('collection.record') && tab !== 'advance' && !(tab === 'promises' && r.promise === 'kept');
  return (
    <li className={line} aria-label={r.customer}>
      <Who r={r} />
      <div>
        {!grouped && r.group_code && <span className="block text-xs text-muted">{r.group_code}, {r.center}</span>}
        {about[tab as Exclude<Tab, 'collected'>]}
        {late && <span className="block">{late}</span>}
        {Number(r.to_be_checked) > 0 && <span className="block text-warning"><span className="tabular">{rupees(r.to_be_checked)}</span> to be checked</span>}
        {followup && r.last_contacted_at && <button type="button" className="block min-h-11 text-left text-muted underline [overflow-wrap:anywhere] md:min-h-0" onClick={() => open('followup', r)}>Last follow-up {fmtDate(r.last_contacted_at)}, {r.last_by}</button>}
      </div>
      <div className="flex items-baseline justify-between gap-2 md:block md:text-right"><span className="text-xs text-muted">{name}</span><span className="tabular block text-lg font-semibold">{rupees(amount)}</span></div>
      <div className="flex flex-wrap gap-2 md:col-span-3 md:justify-end xl:col-span-1 xl:w-72">
        {collect && <Button variant="primary" className="!min-h-12 grow md:!min-h-11 md:grow-0" onClick={() => open('collect', r)}>Collect</Button>}
        {can('collection.record') && grouped && <Button onClick={() => open('not_paid', r)}>Did not pay</Button>}
        {followup && can('followup.write') && <Button onClick={() => open('followup', r)}>Add follow-up</Button>}
      </div>
    </li>
  );
}

function PaidRow({ p, onWrong, onChanged }: { p: Paid; onWrong: () => void; onChanged: () => Promise<unknown> }) {
  const { can } = useSession();
  const [decision, setDecision] = useState('');
  const check = useSubmit(() => api('POST', `/collections/${p.payment_id}/confirm`, { decision }), () => void onChanged(), () => void onChanged());
  const answer = useSubmit(() => api('POST', `/reversal-requests/${p.wrong_entry!.id}/decide`, { decision }), () => void onChanged(), () => void onChanged());
  const gone = p.status === 'reversed' || p.status === 'rejected';
  const waits = p.status === 'pending_confirmation';
  const cut = (v: ReactNode) => (gone ? <s className="text-muted">{v}</s> : v);
  return (
    <li className={line} aria-label={`${p.customer} ${p.payment_no}`}>
      <Who r={p} />
      <div>
        <Link className="underline" to={`/collection/payments/${p.payment_id}`}>{cut(<>{HOW[p.payment_mode]}, {clock(p.collected_at)}</>)}</Link>
        {p.transaction_reference && <span className="block break-all font-mono text-xs text-muted">{p.transaction_reference}</span>}
        <span className="block text-muted">{p.taken_by}{p.paid_by_name && `. Paid by ${p.paid_by_name}`}</span>
        {waits && <StatusBadge status="To be checked" tone="amber" />}
        {p.status === 'reversed' && <span className="block text-danger">Cancelled: {p.cancelled_because}</span>}
        {p.status === 'rejected' && <span className="block text-danger">Not received</span>}
        {p.wrong_entry && <span className="block text-warning">Wrong entry, with the Admin: {p.wrong_entry.reason} ({p.wrong_entry.by_name})</span>}
      </div>
      <div className="flex items-baseline justify-between gap-2 md:block md:text-right"><span className="tabular block text-lg font-semibold">{cut(rupees(p.amount))}</span>{p.status === 'posted' && <span className="text-xs text-muted">Loan {rupees(p.to_loan)}, savings {rupees(p.to_savings)}</span>}</div>
      <div className="flex flex-wrap items-center gap-2 md:col-span-3 md:justify-end xl:col-span-1 xl:w-72">
        {waits && can('collection.confirm') && <form className="contents" onSubmit={check.submit}><Button type="submit" variant="primary" busy={check.busy && decision === 'posted'} disabled={check.busy} onClick={() => setDecision('posted')}>Money received</Button><Button type="submit" busy={check.busy && decision === 'rejected'} disabled={check.busy} onClick={() => setDecision('rejected')}>Not received</Button></form>}
        {p.wrong_entry && can('reversal.decide') && !p.wrong_entry.mine && <form className="contents" onSubmit={answer.submit}><Button type="submit" variant="danger" busy={answer.busy && decision === 'approved'} disabled={answer.busy} onClick={() => setDecision('approved')}>Cancel this payment</Button><Button type="submit" busy={answer.busy && decision === 'rejected'} disabled={answer.busy} onClick={() => setDecision('rejected')}>Keep it</Button></form>}
        {p.receipt_no && p.status === 'posted' && <ReceiptButtons receiptNo={p.receipt_no} name={false} />}
        {p.status === 'posted' && !p.wrong_entry && can('reversal.request') && <Button variant="ghost" onClick={onWrong}>Wrong entry</Button>}
        <FormError error={check.error ?? answer.error} />
      </div>
    </li>
  );
}

/** Old addresses of one loan or one group open the same thing on the one page. */
export function OldCollectionLink({ as, tab }: { as: 'collect' | 'followup' | 'group_id'; tab?: Tab }) {
  const { id = '' } = useParams();
  return <Navigate to={`/collection?${new URLSearchParams({ ...(tab ? { tab } : {}), [as]: id })}`} replace />;
}
