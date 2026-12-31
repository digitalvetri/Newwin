import { addMoney, counted, isMoneyAboveZero } from '@newwin/contracts';
import { useSearchParams } from 'react-router';
import { Link } from 'react-router';
import type { ReactNode } from 'react';
import { Cell, Pie, PieChart, ResponsiveContainer } from 'recharts';
import { api, type List } from '../api';
import { istToday, rupees } from '../components/loan-ui';
import { Icon } from '../components/icons';
import { Button, Card, cx, DataTable, EmptyState, ErrorState, Field, fmtDate, fmtDateTime, Input, PageHeader, Select, Skeleton, StatusBadge, useLoad } from '../components/ui';

function greeting(name?: string | null): { tag: string; line: string } {
  const h = new Date().getHours();
  const tag = h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
  const first = (name ?? '').split(' ')[0] ?? '';
  return { tag, line: first ? `${tag}, ${first}` : tag };
}
import { useSession } from '../session';

/** §6.3: the six filters live in the URL so a view can be shared with another admin. */
export const FILTER_KEYS = ['from', 'to', 'branch_id', 'center_id', 'agent_id', 'loan_type', 'loan_status'] as const;

interface Summary {
  as_of: string;
  range: { from: string; to: string; today: string };
  total_customers: number;
  total_active_customers: number;
  total_active_groups: number;
  total_active_loans: number;
  total_applications: number;
  pending_verification: number;
  pending_approvals: number;
  approved_loans: number;
  total_disbursed: string;
  collection_target_today: string;
  collected_today: string;
  principal_outstanding: string;
  interest_outstanding: string;
  interest_outstanding_due: string;
  total_overdue: string;
  total_active_agents: number;
  week: WeekDay[];
}
export interface WeekDay { date: string; due: string; collected: string | null; future: boolean }
type Row = Record<string, string | number | null>;
interface Widgets {
  waiting: { key: string; count: number }[];
  due_today: Row[];
  collected_today: Row[];
  overdue: Row[];
  pending_verifications: Row[];
  pending_approvals: Row[];
  recent_applications: Row[];
  recent_disbursements: Row[];
  recent_transactions: Row[];
  agent_ranking: Row[];
}
interface Named { id: string; name: string }

const exact = (v: string) => `₹${v} exactly`;
const words = (s: string | number | null | undefined) => String(s ?? '—').replace(/_/g, ' ');

export function DashboardPage() {
  const { session } = useSession();
  return session?.sees_all === false ? <AgentDashboard /> : <OfficeDashboard />;
}

export function useFilters() {
  const [params, setParams] = useSearchParams();
  const f: Record<string, string> = {};
  for (const k of FILTER_KEYS) {
    const v = params.get(k);
    if (v) f[k] = v;
  }
  const set = (k: string, v: string) => {
    const n = new URLSearchParams(params);
    if (v) n.set(k, v);
    else n.delete(k);
    if (k === 'branch_id') n.delete('center_id');
    setParams(n, { replace: true });
  };
  return { f, qs: new URLSearchParams(f).toString(), set, params, setParams };
}

/** The filter bar shared by the dashboard and the reports. Agents do not see branch, center or agent. */
export function FilterBar({ f, set, extra, admin }: { f: Record<string, string>; set: (k: string, v: string) => void; extra?: ReactNode; admin: boolean }) {
  const branches = useLoad(() => (admin ? api<List<Named>>('GET', '/branches?limit=200').then((r) => r.data) : Promise.resolve([] as Named[])), [admin]);
  const centers = useLoad(() => (admin ? api<List<Named>>('GET', `/centers?limit=200${f.branch_id ? `&branch_id=${f.branch_id}` : ''}`).then((r) => r.data) : Promise.resolve([] as Named[])), [admin, f.branch_id]);
  const agents = useLoad(() => (admin ? api<List<{ id: string; full_name: string }>>('GET', '/agents?limit=200').then((r) => r.data) : Promise.resolve([])), [admin]);
  return (
    <div className="mb-4 flex flex-wrap items-end gap-3" role="group" aria-label="Filters">
      <Field label="From"><Input type="date" value={f.from ?? ''} max={f.to} onChange={(e) => set('from', e.target.value)} /></Field>
      <Field label="To"><Input type="date" value={f.to ?? ''} min={f.from} onChange={(e) => set('to', e.target.value)} /></Field>
      {admin && (
        <>
          <Field label="Branch">
            <Select value={f.branch_id ?? ''} onChange={(e) => set('branch_id', e.target.value)}>
              <option value="">All branches</option>
              {branches.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </Select>
          </Field>
          <Field label="Center">
            <Select value={f.center_id ?? ''} onChange={(e) => set('center_id', e.target.value)}>
              <option value="">All centers</option>
              {centers.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </Field>
          <Field label="Field Executive">
            <Select value={f.agent_id ?? ''} onChange={(e) => set('agent_id', e.target.value)}>
              <option value="">All Field Executives</option>
              {agents.data?.map((a) => <option key={a.id} value={a.id}>{a.full_name}</option>)}
            </Select>
          </Field>
        </>
      )}
      <Field label="Loan type">
        <Select value={f.loan_type ?? ''} onChange={(e) => set('loan_type', e.target.value)}>
          <option value="">All types</option>
          <option value="group">Group</option>
          <option value="individual">Individual</option>
          <option value="business">Business</option>
        </Select>
      </Field>
      <Field label="Loan status">
        <Select value={f.loan_status ?? ''} onChange={(e) => set('loan_status', e.target.value)}>
          <option value="">All statuses</option>
          {['sanctioned', 'active', 'closed', 'written_off', 'cancelled'].map((s) => <option key={s} value={s}>{words(s)}</option>)}
        </Select>
      </Field>
      {extra}
    </div>
  );
}

function Kpi({ label, value, title, to, big, hint, delta }: { label: string; value: string; title?: string; to: string; big?: boolean; hint?: string; delta?: { pct: number; up: boolean } }) {
  return (
    <Link
      to={to}
      title={title}
      className={`nw-fade-in group block nw-card p-4 transition-all hover:-translate-y-0.5 hover:border-primary/40 hover:shadow-md focus-visible:ring-4 focus-visible:ring-primary/20 ${big ? 'min-h-28' : ''}`}
    >
      <div className="flex items-start justify-between gap-2">
        <span className="text-xs font-medium text-muted">{label}</span>
        {delta && (
          <span className={`nw-kpi-pill ${delta.up ? 'up' : 'down'}`}>
            <svg viewBox="0 0 10 10" width="8" height="8" aria-hidden><path d={delta.up ? 'M1 7l4-4 4 4' : 'M1 3l4 4 4-4'} stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" fill="none" /></svg>
            {Math.abs(delta.pct).toFixed(1)}%
          </span>
        )}
      </div>
      <div className={`mt-1.5 font-semibold tabular text-ink ${big ? 'text-[1.9rem] leading-none tracking-tight' : 'text-xl'}`}>{value}</div>
      {hint && <div className="mt-1 text-[11px] text-muted">{hint}</div>}
    </Link>
  );
}

const CHART_COLOURS = ['var(--color-chart-1)', 'var(--color-chart-2)', 'var(--color-chart-3)', 'var(--color-chart-4)', 'var(--color-chart-5)'];

const DAY = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/**
 * This week's collections, Monday to Sunday. The hatched capsule is what was scheduled for the
 * day, the solid one what was collected (net of reversals). Future days show the dues only.
 */
export function WeekChart({ week, today, caption }: { week: WeekDay[]; today: string; caption: string }) {
  const max = Math.max(1, ...week.flatMap((d) => [Number(d.due), Number(d.collected ?? 0)]));
  const total = (k: 'due' | 'collected') => addMoney(week.map((d) => d[k] ?? '0'));
  return (
    <figure className="relative">
      <div className="flex h-48 items-end justify-between gap-2 sm:gap-3" aria-hidden>
        {week.map((d, i) => {
          const due = (Number(d.due) / max) * 100;
          const got = (Number(d.collected ?? 0) / max) * 100;
          const isToday = d.date === today;
          return (
            <div key={d.date} className="flex h-full flex-1 flex-col items-center justify-end gap-2" title={`${fmtDate(d.date)}: due ${rupees(d.due)}${d.future ? '' : `, collected ${rupees(d.collected ?? '0')}`}`}>
              <div className="relative flex h-full w-full max-w-12 items-end justify-center">
                <div className="hatch absolute bottom-0 w-full rounded-full border border-line" style={{ height: `${Math.max(due, 6)}%` }} />
                {!d.future && got > 0 && <div className={cx('absolute bottom-0 w-full rounded-full', isToday ? 'bg-primary' : 'bg-primary/75')} style={{ height: `${Math.max(got, 6)}%` }} />}
              </div>
              <span className={cx('text-xs', isToday ? 'rounded-[var(--radius-control)] bg-primary-soft px-2 font-semibold text-primary' : 'text-muted')}>{DAY[i]}</span>
            </div>
          );
        })}
      </div>
      <figcaption className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-muted">
        <span className="flex items-center gap-1.5"><span className="size-3 rounded-full bg-primary" aria-hidden /> Collected {rupees(total('collected'))}</span>
        <span className="flex items-center gap-1.5"><span className="hatch size-3 rounded-full border border-line" aria-hidden /> Due {rupees(total('due'))}</span>
      </figcaption>
      {/* A table ignores the 1px width of sr-only, so its wrapper carries it. */}
      <div className="sr-only"><table>
        <caption>{caption}</caption>
        <thead><tr><th scope="col">Day</th><th scope="col">Due</th><th scope="col">Collected</th></tr></thead>
        <tbody>
          {week.map((d) => (
            <tr key={d.date}><th scope="row">{fmtDate(d.date)}</th><td>{rupees(d.due)}</td><td>{d.future ? 'not yet' : rupees(d.collected)}</td></tr>
          ))}
        </tbody>
      </table></div>
    </figure>
  );
}

/** Collected against due today, as a ring. Over 100 % (arrears paid) shows the real figure; the ring stops full. */
export function ProgressRing({ collected, due, label }: { collected: string; due: string; label: string }) {
  const d = Number(due);
  const pct = d > 0 ? (Number(collected) / d) * 100 : 0;
  const r = 52;
  const c = 2 * Math.PI * r;
  return (
    <div className="flex flex-col items-center" role="img" aria-label={`${label}: ${d > 0 ? `${Math.round(pct)} percent` : 'nothing due'}`}>
      <svg viewBox="0 0 128 128" className="size-36" aria-hidden>
        <circle cx="64" cy="64" r={r} fill="none" stroke="var(--color-primary-soft)" strokeWidth="14" />
        {pct > 0 && <circle cx="64" cy="64" r={r} fill="none" stroke="var(--color-primary)" strokeWidth="14" strokeLinecap="round" strokeDasharray={`${(Math.min(pct, 100) / 100) * c} ${c}`} transform="rotate(-90 64 64)" />}
        <text x="64" y="66" textAnchor="middle" dominantBaseline="middle" className="fill-ink text-[26px] font-semibold tabular">{d > 0 ? `${Math.round(pct)}%` : '—'}</text>
      </svg>
      <p className="mt-2 text-center text-sm text-muted">
        <b className="text-ink tabular">{rupees(collected)}</b> of <span className="tabular">{rupees(due)}</span>
      </p>
    </div>
  );
}

function CollectionGauge({ collected, target }: { collected: number; target: number }) {
  // With nothing due there is no share to show: 0% would read as "nobody paid" (F-14).
  if (target <= 0) {
    return <p className="flex h-48 items-center justify-center text-center text-lg font-semibold tabular">Nothing due today, {rupees(collected.toFixed(2))} collected</p>;
  }
  const pct = Math.min(100, (collected / target) * 100);
  const rounded = Math.round(pct);
  const data = [
    { name: 'done', value: pct, fill: 'var(--color-primary)' },
    { name: 'left', value: 100 - pct, fill: 'var(--color-line)' },
  ];
  return (
    <div className="relative h-48">
      <ResponsiveContainer width="100%" height="100%">
        <PieChart>
          <Pie data={data} cx="50%" cy="80%" startAngle={180} endAngle={0} innerRadius="80%" outerRadius="100%" dataKey="value" stroke="none" paddingAngle={1}>
            {data.map((d, i) => <Cell key={i} fill={d.fill} />)}
          </Pie>
        </PieChart>
      </ResponsiveContainer>
      <div className="pointer-events-none absolute inset-x-0 bottom-6 flex flex-col items-center gap-0.5">
        <span className="text-4xl font-bold tabular tracking-tight">{rounded}%</span>
        <span className="text-xs text-muted">{rupees(collected.toFixed(2))} of {rupees(target.toFixed(2))}</span>
      </div>
    </div>
  );
}

function Widget({ title, to, rows, columns, empty }: { title: string; to: string; rows: Row[]; columns: { key: string; label: string; align?: 'right'; render: (r: Row) => ReactNode }[]; empty: string }) {
  return (
    <Card className="p-4 md:p-5">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-base font-semibold">{title}</h2>
        <Link className="text-sm font-medium text-primary hover:underline" to={to}>View all ›</Link>
      </div>
      <DataTable rows={rows} rowKey={(r) => String(r.id ?? r.loan_id ?? r.agent_id ?? JSON.stringify(r))} columns={columns} empty={<EmptyState title={empty} />} />
    </Card>
  );
}

/** What each kind of waiting work is called and where it is done. The server decides which ones a role gets. */
const WAITING: Record<string, { label: string; to: string }> = {
  loans_to_approve: { label: 'Loans to approve', to: '/approval' },
  aadhaar_to_check: { label: 'Aadhaar cards to look at', to: '/verification?status=in_review' },
  checks_to_review: { label: 'Customer checks to review', to: '/verification/checks' },
  payments_to_confirm: { label: 'UPI and bank payments to confirm', to: '/collection' },
  reversals_to_decide: { label: 'Reversals to decide', to: '/collection' },
  expenses_to_approve: { label: 'Expenses to approve', to: '/expenses' },
  cgt_due: { label: 'CGT to hold today', to: '/sales/groups?stage=cgt_planned' },
  grt_due: { label: 'GRT to hold today', to: '/grt' },
  applications_returned: { label: 'Applications sent back to correct', to: '/sales?stage=sent_back' },
  applications_to_submit: { label: 'Applications not submitted yet', to: '/sales' },
  walk_ins_to_finish: { label: 'Walk-ins waiting for Aadhaar', to: '/verification' },
  walk_ins_to_register: { label: 'Aadhaar checked, ready to register', to: '/verification?status=verified' },
  customers_not_ready: { label: 'Customers not ready for a loan', to: '/customers?ready=no' },
  loans_to_pay: { label: 'Approved loans to pay', to: '/disbursement' },
  loans_due_today: { label: 'Loans due today', to: '/collection' },
  loans_overdue: { label: 'Overdue loans to follow up', to: '/collection?tab=overdue' },
};

/** A7 rule 6: the work waiting for this role comes first. */
function WaitingWork({ items }: { items: Widgets['waiting'] }) {
  return (
    <section aria-label="Waiting for you" className="mb-4">
      <h2 className="mb-2 text-base font-semibold">Waiting for you</h2>
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {items.map((w) => {
          const what = WAITING[w.key] ?? { label: words(w.key), to: '/' };
          return (
            <li key={w.key}>
              <Link to={what.to} className={cx('flex h-full min-h-16 items-center justify-between gap-3 nw-card p-4 hover:border-primary/40', w.count > 0 && 'border-primary/40')}>
                <span className={cx('text-sm', w.count > 0 ? 'font-semibold' : 'text-muted')}>{what.label}</span>
                <span className={cx('text-2xl font-semibold tabular', w.count > 0 ? 'text-primary' : 'text-muted')}>{w.count}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Admin, Branch Manager and Credit Manager: the same figures, each for their own scope. */
function OfficeDashboard() {
  const { session, can } = useSession();
  const { f, qs } = useFilters();
  const summary = useLoad(() => api<{ data: Summary }>('GET', `/dashboard/summary?${qs}`).then((r) => r.data), [qs]);
  const widgets = useLoad(() => api<{ data: Widgets }>('GET', `/dashboard/widgets?${qs}`).then((r) => r.data), [qs]);
  const s = summary.data;
  const rq = (code: string, extra: Record<string, string> = {}) => `/reports/${code}?${new URLSearchParams({ ...f, ...extra })}`;
  const today = s?.range.today ?? istToday();


  const greet = greeting(session?.full_name);

  return (
    <>
      <div className="mb-5 nw-fade-in">
        <p className="text-xs font-medium uppercase tracking-wider text-muted">{greet.tag}</p>
        <h1 className="text-3xl font-bold tracking-tight">{greet.line}</h1>
      </div>
      {widgets.data && <WaitingWork items={widgets.data.waiting} />}
      {summary.loading && !s ? <Skeleton rows={3} /> : summary.error ? <ErrorState error={summary.error} onRetry={summary.reload} /> : s && (
        <>
          {/* Top row: 4 hero KPIs */}
          <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Kpi big label="Due today" value={rupees(s.collection_target_today)} title={exact(s.collection_target_today)} to={rq('daily_collection', { from: today, to: today })} hint={Number(s.collection_target_today) === 0 ? 'Nothing is due today' : 'Scheduled dues on active loans'} />
            <Kpi big label="Collected today" value={rupees(s.collected_today)} title={exact(s.collected_today)} to={rq('daily_collection', { from: today, to: today })} hint={Number(s.collected_today) === 0 ? 'No payments yet today' : 'Net of reversals'} delta={Number(s.collection_target_today) > 0 ? { pct: (Number(s.collected_today) / Number(s.collection_target_today)) * 100, up: Number(s.collected_today) > 0 } : undefined} />
            <Kpi big label="Overdue" value={rupees(s.total_overdue)} title={exact(s.total_overdue)} to="/collection?tab=overdue" hint={Number(s.total_overdue) === 0 ? 'No unpaid instalments past due' : 'Unpaid instalments past due'} />
            <Kpi big label="Principal outstanding" value={rupees(s.principal_outstanding)} title={exact(s.principal_outstanding)} to={rq('active_loan')} hint={`At ${fmtDate(s.range.to)}`} />
          </div>

          {/* Second row: chart + gauge + operations tile */}
          <div className="mb-4 grid gap-3 lg:grid-cols-[1.4fr_1fr_1fr]">
            <Card>
              <div className="mb-3 flex items-baseline justify-between">
                <div>
                  <h2 className="text-base font-semibold">Weekly collection</h2>
                  <p className="text-xs text-muted">Due and collected, Monday to Sunday of this week</p>
                </div>
                <Link to={rq('daily_collection')} className="text-xs font-medium text-primary hover:underline">Reports →</Link>
              </div>
              <WeekChart week={s.week} today={today} caption="Due and collected each day this week" />
            </Card>
            <Card>
              <div className="mb-3 flex items-baseline justify-between">
                <h2 className="text-base font-semibold">Today's progress</h2>
                <Link to={rq('daily_collection', { from: today, to: today })} className="text-xs font-medium text-primary hover:underline">Open →</Link>
              </div>
              <CollectionGauge collected={Number(s.collected_today)} target={Number(s.collection_target_today)} />
            </Card>
            <section className="nw-card-dark p-5">
              <h2 className="text-sm font-medium text-white/70">Operations</h2>
              <p className="mt-1 text-4xl font-bold tabular tracking-tight">{s.total_active_loans}</p>
              <p className="text-xs text-white/60">Active loans · {counted(s.total_active_agents, 'Field Executive')} in the field</p>
              <div className="mt-4 grid gap-2 text-xs text-white/80">
                <div className="flex justify-between"><span>Pending approvals</span><span className="font-semibold">{s.pending_approvals}</span></div>
                <div className="flex justify-between"><span>Customers with a loan</span><span className="font-semibold">{s.total_active_customers}</span></div>
                <div className="flex justify-between"><span>Active groups</span><span className="font-semibold">{s.total_active_groups}</span></div>
              </div>
            </section>
          </div>
        </>
      )}
      {widgets.loading && !widgets.data ? <Skeleton rows={4} /> : widgets.error ? <ErrorState error={widgets.error} onRetry={widgets.reload} /> : widgets.data && (
        <div className="grid gap-4 2xl:grid-cols-2">
          <Widget title="Today's due collections" to="/collection?tab=collected" empty="Nothing is due today" rows={widgets.data.due_today} columns={[
            { key: 'b', label: 'Borrower', render: (r) => <>{r.borrower}<span className="block font-mono text-xs text-muted">{r.loan_no}</span></> },
            { key: 'g', label: 'Group', render: (r) => r.group ?? '—' },
            { key: 'd', label: 'Due', align: 'right', render: (r) => rupees(r.due) },
            { key: 'p', label: 'Paid', align: 'right', render: (r) => rupees(r.paid) },
          ]} />
          <Widget title="Today's successful collections" to={rq('daily_collection', { from: today, to: today })} empty="No payments posted today" rows={widgets.data.collected_today} columns={[
            { key: 'n', label: 'Payment', render: (r) => <Link className="text-primary underline" to={`/collection/payments/${r.id}`}>{r.payment_no}</Link> },
            { key: 'b', label: 'Borrower', render: (r) => r.borrower },
            { key: 'a', label: 'Amount', align: 'right', render: (r) => rupees(r.amount) },
            { key: 'm', label: 'Mode', render: (r) => words(r.mode) },
          ]} />
          <Widget title="Overdue accounts" to="/collection?tab=overdue" empty="No overdue loans" rows={widgets.data.overdue} columns={[
            { key: 'b', label: 'Borrower', render: (r) => <Link className="text-primary underline" to={`/collection?tab=overdue&followup=${r.loan_id}`}>{r.borrower}<span className="block font-mono text-xs text-muted">{r.loan_no}</span></Link> },
            { key: 'd', label: 'Days', align: 'right', render: (r) => r.days },
            { key: 'a', label: 'Overdue', align: 'right', render: (r) => rupees(r.amount) },
          ]} />
          <Widget title="Pending loan approvals" to={can('approval.decide') ? '/approval' : '/sales'} empty="No applications waiting for approval" rows={widgets.data.pending_approvals} columns={[
            { key: 'n', label: 'Application', render: (r) => <Link className="text-primary underline" to={can('approval.decide') ? `/approval/${r.id}` : `/sales/applications/${r.id}`}>{r.application_no}</Link> },
            { key: 't', label: 'Type', render: (r) => words(r.loan_type) },
            { key: 'a', label: 'Requested', align: 'right', render: (r) => rupees(r.amount) },
          ]} />
        </div>
      )}
    </>
  );
}

interface AgentDash {
  today: string;
  as_of: string;
  assigned_customers: number;
  assigned_groups: number;
  todays_sales: { count: number; requested: string };
  applications_submitted: { all_time: number; this_month: number };
  pending_applications: number;
  approved_loans_this_month: number;
  collection_target_today: string;
  collected_today: string;
  remaining_target: string;
  remaining_people: number;
  overdue: { loans: number; amount: string };
  month: { from: string; due: string; collected: string; applications: number };
  week: WeekDay[];
}
interface DueRow { loan_id: string; loan_no: string; customer: string; group_id: string | null; group: string | null; due_today: string; arrears: string; total_due: string; instalment_no: number }

/** §6.4: one column on a phone, the full page width with cards side by side on a computer. */
function AgentDashboard() {
  const { session } = useSession();
  const d = useLoad(() => api<{ data: AgentDash }>('GET', '/dashboard/agent').then((r) => r.data));
  const due = useLoad(() => api<List<DueRow>>('GET', '/collections/due?limit=100').then((r) => r.data));
  if (d.loading && !d.data) return <Skeleton rows={4} />;
  if (d.error) return <ErrorState error={d.error} onRetry={d.reload} />;
  const a = d.data!;
  const pct = Number(a.collection_target_today) > 0 ? Math.min(100, (Number(a.collected_today) / Number(a.collection_target_today)) * 100) : 0;
  const groups = new Map<string, { id: string | null; name: string; n: number; amount: string; arrears: string; loanId: string }>();
  for (const r of due.data ?? []) {
    const k = r.group_id ?? r.loan_id;
    const g = groups.get(k) ?? { id: r.group_id, name: r.group ?? r.customer, n: 0, amount: '0.00', arrears: '0.00', loanId: r.loan_id };
    g.n += 1;
    g.amount = addMoney([g.amount, r.due_today]);
    g.arrears = addMoney([g.arrears, r.arrears]);
    groups.set(k, g);
  }
  return (
    <div>
      <PageHeader title={"Dashboard"}>{fmtDate(a.today)}</PageHeader>
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
      <div className="space-y-4">
      <Card className="p-5">
        <div className="flex items-center gap-4">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-muted">Collected today</p>
            <p className="text-3xl font-semibold tracking-tight tabular" title={exact(a.collected_today)}>{rupees(a.collected_today)}</p>
            <p className="mt-1 text-sm text-muted">target <span className="tabular" title={exact(a.collection_target_today)}>{rupees(a.collection_target_today)}</span></p>
          </div>
          <div className="w-32 shrink-0 [&_svg]:size-28 [&_p]:hidden">
            <ProgressRing collected={a.collected_today} due={a.collection_target_today} label="Collected against today's target" />
          </div>
        </div>
        <div className="my-3 h-2.5 rounded-full bg-primary-soft" role="progressbar" aria-label="Collected against today's target" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
          <div className="h-2.5 rounded-full bg-primary" style={{ width: `${pct}%` }} />
        </div>
        <p className="text-sm">Remaining <b className="tabular">{rupees(a.remaining_target)}</b> from {counted(a.remaining_people, 'person', 'people')}</p>
        {Number(a.collection_target_today) === 0 && <p className="text-xs text-muted">Nothing is due today on loans you collect.</p>}
      </Card>
      <div className="grid grid-cols-2 gap-3">
        <Link to="/sales" className="flex min-h-14 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface text-base font-semibold shadow-card">+ New sale</Link>
        <Link to="/collection" className="flex min-h-14 items-center justify-center rounded-[var(--radius-control)] bg-primary text-base font-semibold text-white shadow-card">Collect</Link>
      </div>
      <Card className="p-5">
        <h2 className="mb-4 text-lg font-semibold">My collections this week</h2>
        <WeekChart week={a.week} today={a.today} caption="Due and collected each day this week, on loans you collect" />
      </Card>
      </div>
      <div className="space-y-4">
      <Card className="p-5">
        <h2 className="mb-2 text-lg font-semibold">Due today</h2>
        {due.loading && !due.data ? <Skeleton rows={2} /> : groups.size === 0 ? <p className="text-sm text-muted">No one is due today.</p> : (
          <ul className="divide-y divide-line">
            {[...groups.values()].map((g) => (
              <li key={g.id ?? g.loanId}>
                <Link className="flex min-h-11 items-center justify-between py-2" to={g.id ? `/collection?group_id=${g.id}` : `/collection?collect=${g.loanId}`}>
                  <span>{g.name}<span className="block text-xs text-muted">{g.id ? counted(g.n, 'member') : 'Individual'}{isMoneyAboveZero(g.arrears) && ` · arrears ${rupees(g.arrears)}`}</span></span>
                  <span className="tabular">{rupees(g.amount)} ›</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card className="p-0 md:p-0">
        <ul className="divide-y divide-line">
          <li><Link className="flex min-h-11 items-center justify-between px-3 py-2" to="/collection?tab=overdue"><span>Overdue ({a.overdue.loans})</span><span className="tabular">{rupees(a.overdue.amount)} ›</span></Link></li>
          <li><Link className="flex min-h-11 items-center justify-between px-3 py-2" to="/sales"><span>Pending applications ({a.pending_applications})</span><span>›</span></Link></li>
          <li className="px-3 py-2">
            <span className="font-semibold">This month</span>
            <dl className="mt-1 grid grid-cols-2 gap-1 text-sm">
              <dt className="text-muted">Collected / due</dt><dd className="text-right tabular">{rupees(a.month.collected)} / {rupees(a.month.due)}</dd>
              <dt className="text-muted">Applications</dt><dd className="text-right tabular">{a.month.applications} (all time {a.applications_submitted.all_time})</dd>
              <dt className="text-muted">Loans sanctioned</dt><dd className="text-right tabular">{a.approved_loans_this_month}</dd>
              <dt className="text-muted">Today's sales</dt><dd className="text-right tabular">{a.todays_sales.count} · {rupees(a.todays_sales.requested)}</dd>
              <dt className="text-muted">My customers · groups</dt><dd className="text-right tabular">{a.assigned_customers} · {a.assigned_groups}</dd>
            </dl>
          </li>
        </ul>
      </Card>
      </div>
      </div>
    </div>
  );
}
