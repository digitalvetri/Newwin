import { useSearchParams } from 'react-router';
import { Link } from 'react-router';
import type { ReactNode } from 'react';
import { api, type List } from '../api';
import { istToday, rupees } from '../components/loan-ui';
import { Icon } from '../components/icons';
import { Button, Card, cx, DataTable, EmptyState, ErrorState, Field, fmtDateTime, Input, PageHeader, Select, Skeleton, StatusBadge, useLoad } from '../components/ui';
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
  return session?.base_role === 'FIELD_AGENT' ? <AgentDashboard /> : <AdminDashboard />;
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
          <Field label="Field agent">
            <Select value={f.agent_id ?? ''} onChange={(e) => set('agent_id', e.target.value)}>
              <option value="">All agents</option>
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

function Kpi({ label, value, title, to, big, hint, featured }: { label: string; value: string; title?: string; to: string; big?: boolean; hint?: string; featured?: boolean }) {
  return (
    <Link
      to={to}
      title={title}
      className={cx(
        'group flex flex-col rounded-card border p-4 shadow-card transition-colors focus-visible:outline-2 md:p-5',
        featured ? 'border-primary bg-primary text-white hover:bg-[#0c5753]' : 'border-line bg-surface hover:border-primary',
        big && 'min-h-36',
      )}
    >
      <span className="flex items-start justify-between gap-2">
        <span className={cx('text-sm font-medium', featured ? 'text-white/85' : 'text-muted')}>{label}</span>
        {big && (
          <span className={cx('grid size-8 shrink-0 place-items-center rounded-full border', featured ? 'border-white/40 bg-white/10' : 'border-line group-hover:border-primary group-hover:text-primary')} aria-hidden>
            <Icon name="arrow" className="size-4" />
          </span>
        )}
      </span>
      <span data-value className={cx('mt-auto block font-semibold tracking-tight tabular', big ? 'pt-3 text-2xl md:text-3xl' : 'text-xl')}>{value}</span>
      {hint && <span className={cx('mt-1 block text-xs', featured ? 'text-white/80' : 'text-muted')}>{hint}</span>}
    </Link>
  );
}

const DAY = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/**
 * This week's collections, Monday to Sunday. The hatched capsule is what was scheduled for the
 * day, the solid one what was collected (net of reversals). Future days show the dues only.
 * A table with the same figures sits behind it for screen readers.
 */
export function WeekChart({ week, today, caption }: { week: WeekDay[]; today: string; caption: string }) {
  const max = Math.max(1, ...week.flatMap((d) => [Number(d.due), Number(d.collected ?? 0)]));
  const total = (k: 'due' | 'collected') => week.reduce((a, d) => a + Number(d[k] ?? 0), 0);
  return (
    <figure>
      <div className="flex h-48 items-end justify-between gap-2 sm:gap-3" aria-hidden>
        {week.map((d, i) => {
          const due = (Number(d.due) / max) * 100;
          const got = (Number(d.collected ?? 0) / max) * 100;
          const isToday = d.date === today;
          return (
            <div key={d.date} className="flex h-full flex-1 flex-col items-center justify-end gap-2" title={`${d.date}: due ${rupees(d.due)}${d.future ? '' : `, collected ${rupees(d.collected ?? '0')}`}`}>
              <div className="relative flex h-full w-full max-w-12 items-end justify-center">
                <div className="hatch absolute bottom-0 w-full rounded-full border border-line" style={{ height: `${Math.max(due, 6)}%` }} />
                {!d.future && got > 0 && <div className={cx('absolute bottom-0 w-full rounded-full', isToday ? 'bg-primary' : 'bg-primary/75')} style={{ height: `${Math.max(got, 6)}%` }} />}
              </div>
              <span className={cx('text-xs', isToday ? 'rounded-full bg-primary-soft px-2 font-semibold text-primary' : 'text-muted')}>{DAY[i]}</span>
            </div>
          );
        })}
      </div>
      <figcaption className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-muted">
        <span className="flex items-center gap-1.5"><span className="size-3 rounded-full bg-primary" aria-hidden /> Collected {rupees(total('collected'))}</span>
        <span className="flex items-center gap-1.5"><span className="hatch size-3 rounded-full border border-line" aria-hidden /> Due {rupees(total('due'))}</span>
      </figcaption>
      <table className="sr-only">
        <caption>{caption}</caption>
        <thead><tr><th scope="col">Day</th><th scope="col">Due</th><th scope="col">Collected</th></tr></thead>
        <tbody>
          {week.map((d) => (
            <tr key={d.date}><th scope="row">{d.date}</th><td>₹{d.due}</td><td>{d.future ? 'not yet' : `₹${d.collected}`}</td></tr>
          ))}
        </tbody>
      </table>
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

function initials(name: string) {
  return name.split(/\s+/).filter((w) => /^[A-Za-z]/.test(w) && w !== 'DUMMY').slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';
}

interface Run { id: string; run_date: string; loans_checked: number; finding_count: number; finished_at: string }

/** Latest nightly reconciliation (§33.3), for admins who can open the runs. */
function ReconciliationTile() {
  const runs = useLoad(() => api<List<Run>>('GET', '/reconciliation/runs?limit=1').then((r) => r.data));
  const run = runs.data?.[0];
  return (
    <Link to="/disbursement/reconciliation" className="flex min-h-full flex-col justify-between rounded-card bg-ink p-5 text-white shadow-card hover:bg-[#24302e]">
      <span className="text-sm font-medium text-white/75">Reconciliation</span>
      {runs.loading && !runs.data ? (
        <span className="text-sm text-white/75">Loading…</span>
      ) : runs.error ? (
        <span className="text-sm">Could not load: {runs.error.problem.title}</span>
      ) : !run ? (
        <span className="text-sm text-white/85">No run yet. The worker runs it every night.</span>
      ) : (
        <span>
          <span className="flex items-center gap-2 text-2xl font-semibold">
            {run.finding_count === 0 ? <Icon name="check" className="size-6" /> : <span aria-hidden>!</span>}
            {run.finding_count === 0 ? 'Clean' : `${run.finding_count} finding${run.finding_count === 1 ? '' : 's'}`}
          </span>
          <span className="mt-1 block text-xs text-white/75">{run.loans_checked} {run.loans_checked === 1 ? 'loan' : 'loans'} checked · {run.run_date}</span>
        </span>
      )}
      <span className="text-xs text-white/75">Open runs ›</span>
    </Link>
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

function AdminDashboard() {
  const { f, qs, set } = useFilters();
  const summary = useLoad(() => api<{ data: Summary }>('GET', `/dashboard/summary?${qs}`).then((r) => r.data), [qs]);
  const widgets = useLoad(() => api<{ data: Widgets }>('GET', `/dashboard/widgets?${qs}`).then((r) => r.data), [qs]);
  const s = summary.data;
  const rq = (code: string, extra: Record<string, string> = {}) => `/reports/${code}?${new URLSearchParams({ ...f, ...extra })}`;
  const today = s?.range.today ?? istToday();
  const { can } = useSession();
  const range = s ? (s.range.from === s.range.to ? s.range.from : `${s.range.from} to ${s.range.to}`) : '';
  return (
    <>
      <PageHeader
        title="Dashboard"
        crumbs={['Dashboard']}
        actions={can('report.run') ? <Link to={rq('daily_collection', { from: today, to: today })}><Button variant="primary">Today's collection report</Button></Link> : undefined}
      >
        {s ? <>Collections, dues and approvals in one place · figures for {range}; &ldquo;today&rdquo; is {today} (IST) · updated {fmtDateTime(s.as_of)}</> : 'Live figures from the database.'}
      </PageHeader>
      <Card className="mb-5 p-4 pb-0 md:p-4 md:pb-0">
        <FilterBar f={f} set={set} admin />
      </Card>
      {summary.loading && !s ? <Skeleton rows={3} /> : summary.error ? <ErrorState error={summary.error} onRetry={summary.reload} /> : s && (
        <>
          <div className="mb-5 grid grid-cols-2 gap-3 md:gap-4 lg:grid-cols-4">
            <Kpi big featured label="Due today (target)" value={rupees(s.collection_target_today)} title={exact(s.collection_target_today)} to={rq('daily_collection', { from: today, to: today })} hint={Number(s.collection_target_today) === 0 ? 'Nothing is due today' : 'Scheduled dues on active loans; arrears not mixed in'} />
            <Kpi big label="Collected today" value={rupees(s.collected_today)} title={exact(s.collected_today)} to={rq('daily_collection', { from: today, to: today })} hint={Number(s.collected_today) === 0 ? 'No payments yet today: open Collection' : 'Net of reversals'} />
            <Kpi big label="Overdue" value={rupees(s.total_overdue)} title={exact(s.total_overdue)} to="/overdue" hint={Number(s.total_overdue) === 0 ? 'No unpaid instalments past due' : 'Unpaid instalments due before today'} />
            <Kpi big label="Principal outstanding" value={rupees(s.principal_outstanding)} title={exact(s.principal_outstanding)} to={rq('active_loan')} hint={Number(s.principal_outstanding) === 0 ? 'No loans disbursed yet' : `At ${s.range.to}`} />
          </div>
          <div className="mb-5 grid gap-4 lg:grid-cols-4">
            <Card className="p-5 lg:col-span-2">
              <div className="mb-4 flex items-baseline justify-between gap-2">
                <h2 className="text-lg font-semibold">Collections this week</h2>
                <span className="text-xs text-muted">{s.week[0]?.date} to {s.week[6]?.date}</span>
              </div>
              <WeekChart week={s.week} today={today} caption="Due and collected each day this week" />
            </Card>
            <Card className="flex flex-col p-5">
              <h2 className="text-lg font-semibold">Approvals waiting</h2>
              <p className="mt-2 text-3xl font-semibold tabular">{s.pending_approvals}</p>
              <ul className="mt-3 flex-1 space-y-2 text-sm">
                {(widgets.data?.pending_approvals ?? []).slice(0, 3).map((r) => (
                  <li key={String(r.id)} className="flex items-center justify-between gap-2">
                    <Link className="font-mono text-primary hover:underline" to={`/approval/${r.id}`}>{r.application_no}</Link>
                    <span className="tabular text-muted">{rupees(r.amount)}</span>
                  </li>
                ))}
                {widgets.data && widgets.data.pending_approvals.length === 0 && <li className="text-muted">Nothing waiting</li>}
              </ul>
              <Link to="/approval" className="mt-4"><Button className="w-full">Review approvals</Button></Link>
            </Card>
            <Card className="flex flex-col p-5">
              <h2 className="text-lg font-semibold">Pending verification</h2>
              <p className="mt-2 text-3xl font-semibold tabular">{s.pending_verification}</p>
              <ul className="mt-3 flex-1 space-y-2 text-sm">
                {(widgets.data?.pending_verifications ?? []).slice(0, 3).map((r) => (
                  <li key={String(r.id)} className="flex items-center justify-between gap-2">
                    <Link className="truncate text-primary hover:underline" to={`/verification/${r.id}`}>{r.customer}</Link>
                    <StatusBadge status={String(r.status)} />
                  </li>
                ))}
                {widgets.data && widgets.data.pending_verifications.length === 0 && <li className="text-muted">No checks waiting</li>}
              </ul>
              <Link to="/verification" className="mt-4"><Button className="w-full">Open queue</Button></Link>
            </Card>
          </div>
          <div className="mb-5 grid gap-4 lg:grid-cols-4">
            <Card className="p-5 lg:col-span-2">
              <div className="mb-3 flex items-center justify-between">
                <h2 className="text-lg font-semibold">Agents today</h2>
                <Link className="text-sm font-medium text-primary hover:underline" to="/agents">All agents ›</Link>
              </div>
              {!widgets.data ? <Skeleton rows={2} /> : widgets.data.agent_ranking.length === 0 ? <p className="text-sm text-muted">No active agents</p> : (
                <ul className="divide-y divide-line">
                  {widgets.data.agent_ranking.slice(0, 5).map((r) => (
                    <li key={String(r.agent_id ?? r.agent)} className="flex items-center gap-3 py-2.5">
                      <span className="grid size-10 shrink-0 place-items-center rounded-full bg-primary-soft text-sm font-semibold text-primary" aria-hidden>{initials(String(r.agent))}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{r.agent}</span>
                        <span className="block text-xs text-muted tabular">{rupees(r.collected)} of {rupees(r.due)}</span>
                      </span>
                      <span className="rounded-full bg-primary-soft px-2.5 py-0.5 text-xs font-semibold text-primary tabular">{r.efficiency_pct === null ? 'nothing due' : `${r.efficiency_pct}% collected`}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
            <Card className="flex flex-col items-center justify-center p-5">
              <h2 className="mb-3 self-start text-lg font-semibold">Today's progress</h2>
              <ProgressRing collected={s.collected_today} due={s.collection_target_today} label="Collected against due today" />
            </Card>
            {can('disbursement.authorise') ? <ReconciliationTile /> : (
              <Card className="p-5">
                <h2 className="text-lg font-semibold">Active loans</h2>
                <p className="mt-2 text-3xl font-semibold tabular">{s.total_active_loans}</p>
              </Card>
            )}
          </div>
          <h2 className="mb-3 text-lg font-semibold">More figures</h2>
          <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-5">
            <Kpi label="Disbursed in range" value={rupees(s.total_disbursed)} title={exact(s.total_disbursed)} to={rq('disbursement')} />
            <Kpi label="Interest outstanding" value={rupees(s.interest_outstanding)} title={`${exact(s.interest_outstanding)}; already due ₹${s.interest_outstanding_due}`} to={rq('active_loan')} />
            <Kpi label="Customers" value={String(s.total_customers)} to="/customers" hint={s.total_customers === 0 ? 'Register the first customer' : undefined} />
            <Kpi label="Active customers" value={String(s.total_active_customers)} to="/customers" />
            <Kpi label="Active groups" value={String(s.total_active_groups)} to="/sales/groups" />
            <Kpi label="Active loans" value={String(s.total_active_loans)} to="/disbursement/loans" />
            <Kpi label="Applications in range" value={String(s.total_applications)} to={rq('sales')} />
            <Kpi label="Pending verification" value={String(s.pending_verification)} to="/verification" />
            <Kpi label="Pending approvals" value={String(s.pending_approvals)} to="/approval" />
            <Kpi label="Loans sanctioned in range" value={String(s.approved_loans)} to="/disbursement/loans" />
            <Kpi label="Active field agents" value={String(s.total_active_agents)} to="/agents" />
          </div>
        </>
      )}
      {widgets.loading && !widgets.data ? <Skeleton rows={4} /> : widgets.error ? <ErrorState error={widgets.error} onRetry={widgets.reload} /> : widgets.data && (
        <div className="grid gap-4 2xl:grid-cols-2">
          <Widget title="Today's due collections" to="/collection/payments" empty="Nothing is due today" rows={widgets.data.due_today} columns={[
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
          <Widget title="Overdue accounts" to="/overdue" empty="No overdue loans" rows={widgets.data.overdue} columns={[
            { key: 'b', label: 'Borrower', render: (r) => <Link className="text-primary underline" to={`/overdue/loans/${r.loan_id}`}>{r.borrower}<span className="block font-mono text-xs text-muted">{r.loan_no}</span></Link> },
            { key: 'd', label: 'Days', align: 'right', render: (r) => r.days },
            { key: 'a', label: 'Overdue', align: 'right', render: (r) => rupees(r.amount) },
          ]} />
          <Widget title="Pending verifications" to="/verification" empty="No checks waiting" rows={widgets.data.pending_verifications} columns={[
            { key: 'c', label: 'Customer', render: (r) => <Link className="text-primary underline" to={`/verification/${r.id}`}>{r.customer}</Link> },
            { key: 't', label: 'Check', render: (r) => words(r.type) },
            { key: 's', label: 'Status', render: (r) => <StatusBadge status={String(r.status)} /> },
          ]} />
          <Widget title="Pending loan approvals" to="/approval" empty="No applications waiting for approval" rows={widgets.data.pending_approvals} columns={[
            { key: 'n', label: 'Application', render: (r) => <Link className="text-primary underline" to={`/approval/${r.id}`}>{r.application_no}</Link> },
            { key: 't', label: 'Type', render: (r) => words(r.loan_type) },
            { key: 'a', label: 'Requested', align: 'right', render: (r) => rupees(r.amount) },
          ]} />
          <Widget title="Recent applications" to={rq('sales')} empty="No applications yet: start one from Sales" rows={widgets.data.recent_applications} columns={[
            { key: 'n', label: 'Application', render: (r) => <Link className="text-primary underline" to={`/sales/applications/${r.id}`}>{r.application_no}</Link> },
            { key: 'g', label: 'Agent', render: (r) => r.agent },
            { key: 'a', label: 'Requested', align: 'right', render: (r) => rupees(r.amount) },
            { key: 's', label: 'Status', render: (r) => <StatusBadge status={String(r.status)} /> },
          ]} />
          <Widget title="Recent disbursements" to={rq('disbursement')} empty="No disbursements yet" rows={widgets.data.recent_disbursements} columns={[
            { key: 'n', label: 'Disbursement', render: (r) => <Link className="text-primary underline" to={`/disbursement/${r.id}`}>{r.disbursement_no}</Link> },
            { key: 'b', label: 'Borrower', render: (r) => r.borrower },
            { key: 'a', label: 'Principal', align: 'right', render: (r) => rupees(r.amount) },
            { key: 's', label: 'Status', render: (r) => <StatusBadge status={String(r.status)} /> },
          ]} />
          <Widget title="Recent transactions" to={rq('financial_summary')} empty="No ledger entries yet" rows={widgets.data.recent_transactions} columns={[
            { key: 'd', label: 'Date', render: (r) => r.value_date },
            { key: 'l', label: 'Loan', render: (r) => <Link className="text-primary underline" to={`/disbursement/loans/${r.loan_id}`}>{r.loan_no}</Link> },
            { key: 'e', label: 'Entry', render: (r) => `${words(r.entry_type)} · ${r.component}` },
            { key: 'a', label: 'Debit / credit', align: 'right', render: (r) => (Number(r.debit) ? `Dr ${rupees(r.debit)}` : `Cr ${rupees(r.credit)}`) },
          ]} />
          <Widget title="Agent ranking" to="/agents" empty="No active agents" rows={widgets.data.agent_ranking} columns={[
            { key: 'g', label: 'Agent', render: (r) => r.agent },
            { key: 'e', label: 'Collected / due', align: 'right', render: (r) => <>{r.efficiency_pct === null ? '—' : `${r.efficiency_pct}%`}<span className="block text-xs text-muted">{rupees(r.collected)} of {rupees(r.due)}</span></> },
            { key: 'q', label: 'Returned · reversals · complaints', align: 'right', render: (r) => `${r.returned_for_correction} · ${r.reversals} · ${r.complaints ?? '—'}` },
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

/** §6.4, built for a 360 px phone. */
function AgentDashboard() {
  const { session } = useSession();
  const d = useLoad(() => api<{ data: AgentDash }>('GET', '/dashboard/agent').then((r) => r.data));
  const due = useLoad(() => api<List<DueRow>>('GET', '/collections/due?limit=100').then((r) => r.data));
  if (d.loading && !d.data) return <Skeleton rows={4} />;
  if (d.error) return <ErrorState error={d.error} onRetry={d.reload} />;
  const a = d.data!;
  const pct = Number(a.collection_target_today) > 0 ? Math.min(100, (Number(a.collected_today) / Number(a.collection_target_today)) * 100) : 0;
  const groups = new Map<string, { id: string | null; name: string; n: number; amount: number; arrears: number; loanId: string }>();
  for (const r of due.data ?? []) {
    const k = r.group_id ?? r.loan_id;
    const g = groups.get(k) ?? { id: r.group_id, name: r.group ?? r.customer, n: 0, amount: 0, arrears: 0, loanId: r.loan_id };
    g.n += 1;
    g.amount += Number(r.due_today);
    g.arrears += Number(r.arrears);
    groups.set(k, g);
  }
  return (
    <div className="mx-auto max-w-md">
      <PageHeader title={`Hello, ${session?.full_name ?? 'agent'}`} crumbs={['My dashboard']}>Today is {a.today}.</PageHeader>
      <Card className="mb-4 p-5">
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
        <p className="text-sm">Remaining <b className="tabular">{rupees(a.remaining_target)}</b> from {a.remaining_people} {a.remaining_people === 1 ? 'person' : 'people'}</p>
        {Number(a.collection_target_today) === 0 && <p className="text-xs text-muted">Nothing is due today on loans you collect.</p>}
      </Card>
      <div className="mb-4 grid grid-cols-2 gap-3">
        <Link to="/sales" className="flex min-h-14 items-center justify-center rounded-full border border-line bg-surface text-base font-semibold shadow-card">+ New sale</Link>
        <Link to="/collection/today" className="flex min-h-14 items-center justify-center rounded-full bg-primary text-base font-semibold text-white shadow-card">Collect</Link>
      </div>
      <Card className="mb-4 p-5">
        <h2 className="mb-4 text-lg font-semibold">My collections this week</h2>
        <WeekChart week={a.week} today={a.today} caption="Due and collected each day this week, on loans you collect" />
      </Card>
      <Card className="mb-4 p-5">
        <h2 className="mb-2 text-lg font-semibold">Due today</h2>
        {due.loading && !due.data ? <Skeleton rows={2} /> : groups.size === 0 ? <p className="text-sm text-muted">No one is due today.</p> : (
          <ul className="divide-y divide-line">
            {[...groups.values()].map((g) => (
              <li key={g.id ?? g.loanId}>
                <Link className="flex min-h-11 items-center justify-between py-2" to={g.id ? `/collection/groups/${g.id}` : `/collection/loans/${g.loanId}`}>
                  <span>{g.name}<span className="block text-xs text-muted">{g.id ? `${g.n} members` : 'Individual'}{g.arrears > 0 && ` · arrears ${rupees(g.arrears)}`}</span></span>
                  <span className="tabular">{rupees(g.amount)} ›</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card className="mb-4 p-0 md:p-0">
        <ul className="divide-y divide-line">
          <li><Link className="flex min-h-11 items-center justify-between px-3 py-2" to="/overdue"><span>Overdue ({a.overdue.loans})</span><span className="tabular">{rupees(a.overdue.amount)} ›</span></Link></li>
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
  );
}
