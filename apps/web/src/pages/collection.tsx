import { addMoney, counted, isMoneyAboveZero, parseMoney, typedMoney } from '@newwin/contracts';
import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { api, ApiError, openReceipt, type List } from '../api';
import { Mobile } from '../components/mobile';
import { istToday, rupees, Tabs, toApiError, useSensitive } from '../components/loan-ui';
import { fmtDate, Button, Card, cx, DataTable, EmptyState, ErrorState, Field, fieldErrors, fmtDateTime, FormError, Input, PageHeader, Select, Skeleton, StatusBadge, useLoad } from '../components/ui';
import { useSession } from '../session';
import { Directions, Leader } from './sales';

/** A v4 UUID even where crypto.randomUUID is missing (plain-http LAN address). */
export function uuid(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

type Lead = { customer_id: string; full_name: string; mobile: string } | null;
const PAY_TONE: Record<string, 'grey' | 'blue' | 'green' | 'amber' | 'red'> = { posted: 'green', pending_confirmation: 'amber', rejected: 'grey', reversed: 'red', requested: 'amber', approved: 'green' };
export const PayStatus = ({ status }: { status: string }) => <StatusBadge status={status.replace('_', ' ')} tone={PAY_TONE[status]} />;
const MEMBER_TONE: Record<string, 'grey' | 'blue' | 'green' | 'amber' | 'red'> = { paid: 'green', partially_paid: 'amber', due_today: 'blue', overdue: 'red', nothing_due: 'grey' };
const MODES = [
  { v: 'cash', l: 'Cash' },
  { v: 'upi', l: 'UPI' },
  { v: 'bank_transfer', l: 'Bank transfer' },
] as const;
const UNPAID = [
  { v: 'not_available', l: 'Not available' },
  { v: 'promise_to_pay', l: 'Promised to pay' },
  { v: 'hardship', l: 'Hardship' },
  { v: 'dispute', l: 'Dispute' },
  { v: 'other', l: 'Other' },
] as const;
/** Now as a local datetime-local value in IST. */
const nowIstLocal = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 16);
const istToIso = (local: string) => `${local}:00+05:30`;

/** Typed as nothing owed ("0", "0.00"), as opposed to something that cannot be read, which must not be dropped. */
const isZero = (typed: string) => parseMoney(typed) === '0.00';

// ---------- Collection home: one page, role-aware (§15.2) ----------

export function CollectionPage() {
  const { session } = useSession();
  if (session?.sees_all === false) return <AgentCollectionHome />;
  return <OfficeCollectionHome />;
}

/** The totals add up the rows on the page, so a longer list must say so. */
const MoreThanShown = () => <p role="status" className="mb-3 rounded-card border border-warning/40 bg-warning/10 p-3 text-sm">Only the first rows are listed and added up here. The dashboard shows the full totals.</p>;

function AgentCollectionHome() {
  const [date, setDate] = useState(istToday());
  const due = useLoad(() => api<List<DueRow>>('GET', `/collections/due?date=${date}&limit=100`), [date]);
  const mine = useLoad(() => api<List<PaymentRow>>('GET', `/collections?limit=100&from=${date}`), [date]);
  const rows = due.data?.data ?? [];
  const groups = new Map<string, { id: string; name: string; rows: DueRow[] }>();
  for (const r of rows.filter((x) => x.group_id)) {
    const g = groups.get(r.group_id!) ?? { id: r.group_id!, name: r.group ?? '', rows: [] };
    g.rows.push(r);
    groups.set(r.group_id!, g);
  }
  const singles = rows.filter((x) => !x.group_id);
  const expected = addMoney(rows.map((r) => r.total_due));
  const collected = addMoney((mine.data?.data ?? []).filter((p) => p.status === 'posted').map((p) => p.amount));
  return (
    <>
      <PageHeader title="Collection" crumbs={['Collection']} />
      <Card className="mb-4">
        <div className="flex flex-wrap items-center gap-4">
          <Field label="Date">
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value || istToday())} />
          </Field>
          <div className="grid min-w-64 flex-1 grid-cols-3 gap-4 text-sm">
            <div><p className="text-muted">Loans due</p><p className="text-lg font-semibold tabular">{rows.length}</p></div>
            <div><p className="text-muted">Expected</p><p className="text-lg font-semibold tabular">{rupees(expected)}</p></div>
            <div><p className="text-muted">Collected today</p><p className="text-lg font-semibold tabular text-success">{rupees(collected)}</p></div>
          </div>
        </div>
      </Card>

      <h2 className="mb-2 text-base font-semibold">Due today</h2>
      {(due.data?.meta.next_cursor || mine.data?.meta.next_cursor) && <MoreThanShown />}
      {due.loading && !due.data ? <Skeleton rows={3} /> : due.error ? <ErrorState error={due.error} onRetry={due.reload} /> : rows.length === 0 ? (
        <EmptyState title="Nothing due">No assigned loan has an instalment due on or before this date.</EmptyState>
      ) : (
        <div className="mb-6 space-y-2">
          {[...groups.values()].map((g) => {
            const gdue = addMoney(g.rows.map((r) => r.total_due));
            return (
              <Card key={g.id} className="py-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <p className="font-semibold">{g.name}</p>
                    <p className="text-sm text-muted">{counted(g.rows.length, 'member')} · <span className="tabular">{rupees(gdue)}</span></p>
                    {g.rows[0]!.group_leader && <p className="text-sm">Group leader: <Leader name={g.rows[0]!.group_leader.full_name} mobile={g.rows[0]!.group_leader.mobile} /></p>}
                  </div>
                  <Link className="inline-flex min-h-11 items-center rounded-[8px] bg-primary px-4 text-sm font-medium text-white" to={`/collection/groups/${g.id}?date=${date}`}>
                    Open sheet
                  </Link>
                </div>
              </Card>
            );
          })}
          {singles.map((r) => (
            <Card key={r.loan_id} className="py-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <p className="font-semibold">{r.customer} <Mobile n={r.primary_mobile} className="ml-2 text-sm font-normal" /></p>
                  <p className="text-sm text-muted">
                    <span className="font-mono">{r.loan_no}</span> · due <span className="tabular">{rupees(r.due_today)}</span>
                    {Number(r.arrears) > 0 && <span className="text-danger"> + arrears {rupees(r.arrears)}</span>}
                  </p>
                </div>
                <Link className="inline-flex min-h-11 items-center rounded-[8px] bg-primary px-4 text-sm font-medium text-white" to={`/collection/loans/${r.loan_id}`}>
                  Collect
                </Link>
              </div>
            </Card>
          ))}
        </div>
      )}

      <h2 className="mb-2 text-base font-semibold">My recent payments</h2>
      {mine.loading && !mine.data ? <Skeleton rows={3} /> : mine.error ? <ErrorState error={mine.error} onRetry={mine.reload} /> : (
        <DataTable
          rows={(mine.data?.data ?? []).slice(0, 15)}
          rowKey={(r) => r.id}
          empty={<EmptyState title="No payments yet today">Payments you record appear here.</EmptyState>}
          columns={[
            { key: 'no', label: 'Payment', render: (r) => <Link className="font-mono text-primary underline" to={`/collection/payments/${r.id}`}>{r.payment_no}</Link> },
            { key: 'who', label: 'Borrower', render: (r) => <>{r.customer} <span className="block font-mono text-xs text-muted">{r.loan_no}</span></> },
            { key: 'amt', label: 'Amount', align: 'right', render: (r) => rupees(r.amount) },
            { key: 'status', label: 'Status', render: (r) => <PayStatus status={r.status} /> },
            { key: 'when', label: 'When', render: (r) => fmtDateTime(r.collected_at) },
          ]}
        />
      )}
    </>
  );
}

function OfficeCollectionHome() {
  const { can } = useSession();
  const [from, setFrom] = useState(istToday());
  const pending = useLoad(() => api<List<PaymentRow>>('GET', '/collections?limit=50&status=pending_confirmation'));
  const payments = useLoad(() => api<List<PaymentRow>>('GET', `/collections?limit=100&from=${from}`), [from]);
  const reversals = useLoad(() => api<List<ReversalRow>>('GET', '/reversal-requests?limit=50&status=requested'));
  const posted = (payments.data?.data ?? []).filter((p) => p.status === 'posted');
  const collectedToday = addMoney(posted.filter((p) => p.value_date === istToday()).map((p) => p.amount));
  const nPending = pending.data?.data.length ?? 0;
  const nReversals = reversals.data?.data.length ?? 0;
  return (
    <>
      <PageHeader title="Collection" crumbs={['Collection']} actions={can('collection.record') ? <Link className="text-sm text-primary underline" to="/collection/today">Who is due</Link> : undefined}>
        Each payment is one member’s money. Cash posts at once; UPI and bank transfers post when another person confirms them against the statement.
      </PageHeader>
      <Card className="mb-4">
        <div className="grid grid-cols-2 gap-4 text-sm md:grid-cols-4">
          <div><p className="text-muted">Collected today</p><p className="text-lg font-semibold tabular text-success">{rupees(collectedToday)}</p></div>
          <div><p className="text-muted">Payments today</p><p className="text-lg font-semibold tabular">{posted.filter((p) => p.value_date === istToday()).length}</p></div>
          <div><p className="text-muted">Needs confirmation</p><p className={cx('text-xl font-semibold tabular', nPending > 0 && 'text-warning')}>{nPending}</p></div>
          <div><p className="text-muted">Reversal requests</p><p className={cx('text-xl font-semibold tabular', nReversals > 0 && 'text-warning')}>{nReversals}</p></div>
        </div>
      </Card>
      {(payments.data?.meta.next_cursor || pending.data?.meta.next_cursor) && <MoreThanShown />}

      {nPending > 0 && (
        <>
          <h2 className="mb-2 text-base font-semibold">Needs confirmation ({nPending})</h2>
          <div className="mb-6">
            <DataTable
              rows={pending.data?.data ?? []}
              rowKey={(r) => r.id}
              empty={<EmptyState title="Nothing waiting">All non-cash payments are confirmed.</EmptyState>}
              columns={[
                { key: 'no', label: 'Payment', render: (r) => <Link className="font-mono text-primary underline" to={`/collection/payments/${r.id}`}>{r.payment_no}</Link> },
                { key: 'who', label: 'Borrower', render: (r) => <>{r.customer} <span className="block font-mono text-xs text-muted">{r.loan_no}</span></> },
                { key: 'amt', label: 'Amount', align: 'right', render: (r) => rupees(r.amount) },
                { key: 'mode', label: 'Mode', render: (r) => <>{r.payment_mode.replace('_', ' ')}{r.transaction_reference && <span className="block font-mono text-xs text-muted">{r.transaction_reference}</span>}</> },
                { key: 'by', label: 'Collected by', render: (r) => r.collected_by_name },
                { key: 'go', label: '', render: (r) => <Link className="text-primary underline" to={`/collection/payments/${r.id}`}>{can('collection.confirm') && !r.cannot_confirm ? 'Confirm' : 'Open'}</Link> },
              ]}
            />
          </div>
        </>
      )}

      {nReversals > 0 && (
        <>
          <h2 className="mb-2 text-base font-semibold">Reversal requests ({nReversals})</h2>
          <div className="mb-6">
            <DataTable
              rows={reversals.data?.data ?? []}
              rowKey={(r) => r.id}
              empty={<EmptyState title="No reversal requests" />}
              columns={[
                { key: 'pay', label: 'Payment', render: (r) => <Link className="font-mono text-primary underline" to={`/collection/payments/${r.payment_id}`}>{r.payment_no}</Link> },
                { key: 'who', label: 'Borrower', render: (r) => <>{r.customer} <span className="block font-mono text-xs text-muted">{r.loan_no}</span></> },
                { key: 'amt', label: 'Amount', align: 'right', render: (r) => rupees(r.amount) },
                { key: 'reason', label: 'Reason', render: (r) => r.reason },
                { key: 'asked', label: 'Asked by', render: (r) => <>{r.requested_by}<span className="block text-xs text-muted">{fmtDateTime(r.requested_at)}</span></> },
              ]}
            />
          </div>
        </>
      )}

      <h2 className="mb-2 flex items-end gap-3 text-base font-semibold">
        All payments
        <span className="ml-auto max-w-48"><Field label="From date"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field></span>
      </h2>
      {payments.loading && !payments.data ? <Skeleton /> : payments.error ? <ErrorState error={payments.error} onRetry={payments.reload} /> : (
        <DataTable
          rows={payments.data?.data ?? []}
          rowKey={(r) => r.id}
          empty={<EmptyState title="No payments">No payment matches.</EmptyState>}
          columns={[
            { key: 'no', label: 'Payment', render: (r) => <Link className="font-mono text-primary underline" to={`/collection/payments/${r.id}`}>{r.payment_no}</Link> },
            { key: 'who', label: 'Borrower', render: (r) => <>{r.customer} <span className="block font-mono text-xs text-muted">{r.loan_no}</span></> },
            { key: 'amt', label: 'Amount', align: 'right', render: (r) => rupees(r.amount) },
            { key: 'mode', label: 'Mode', render: (r) => r.payment_mode.replace('_', ' ') },
            { key: 'date', label: 'Date', render: (r) => fmtDate(r.value_date) },
            { key: 'by', label: 'By', render: (r) => r.collected_by_name },
            { key: 'status', label: 'Status', render: (r) => <PayStatus status={r.status} /> },
          ]}
        />
      )}
    </>
  );
}

interface DueRow { primary_mobile: string; loan_id: string; loan_no: string; loan_type: string; customer: string; customer_code: string; group_id: string | null; group: string | null; group_leader: Lead; due_today: string; arrears: string; total_due: string; pending_confirmation: string; instalment_no: number; oldest_due_date: string }

export function TodayPage() {
  const [date, setDate] = useState(istToday());
  const l = useLoad(() => api<List<DueRow>>('GET', `/collections/due?date=${date}&limit=100`), [date]);
  const rows = l.data?.data ?? [];
  const groups = new Map<string, { id: string; name: string; rows: DueRow[] }>();
  for (const r of rows.filter((x) => x.group_id)) {
    const g = groups.get(r.group_id!) ?? { id: r.group_id!, name: r.group ?? '', rows: [] };
    g.rows.push(r);
    groups.set(r.group_id!, g);
  }
  const singles = rows.filter((x) => !x.group_id);
  const total = addMoney(rows.map((r) => r.total_due));
  return (
    <>
      <PageHeader title="Today’s collection" crumbs={['Collection']}>
        Who is due on the day, with arrears. Group sheets are for your screen only; do not show or share them.
      </PageHeader>
      <div className="mb-3 flex items-end gap-2">
        <Field label="Date">
          <Input type="date" value={date} onChange={(e) => setDate(e.target.value || istToday())} />
        </Field>
        <p className="pb-3 text-sm text-muted">
          {counted(rows.length, 'loan')} · <span className="tabular font-semibold text-ink">{rupees(total)}</span> due
        </p>
      </div>
      {l.data?.meta.next_cursor && <MoreThanShown />}
      {l.loading && !l.data ? <Skeleton /> : l.error ? <ErrorState error={l.error} onRetry={l.reload} /> : rows.length === 0 ? (
        <EmptyState title="Nothing due">No assigned loan has an instalment due on or before this date.</EmptyState>
      ) : (
        <div className="space-y-3">
          {[...groups.values()].map((g) => {
            const due = addMoney(g.rows.map((r) => r.total_due));
            return (
              <Card key={g.id}>
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <p className="font-semibold">{g.name}</p>
                    <p className="text-sm text-muted">{counted(g.rows.length, 'member')} · <span className="tabular">{rupees(due)}</span></p>
                    {g.rows[0]!.group_leader && <p className="text-sm">Group leader: <Leader name={g.rows[0]!.group_leader.full_name} mobile={g.rows[0]!.group_leader.mobile} /></p>}
                  </div>
                  <Link className="inline-flex min-h-11 items-center rounded-card bg-primary px-4 text-sm font-medium text-white" to={`/collection/groups/${g.id}?date=${date}`}>
                    Open sheet
                  </Link>
                </div>
              </Card>
            );
          })}
          {singles.map((r) => (
            <Card key={r.loan_id}>
              <div className="flex items-center justify-between gap-2">
                <div>
                  <p className="font-semibold">{r.customer}</p>
                  <p className="text-sm text-muted">
                    <span className="font-mono">{r.loan_no}</span> · {r.loan_type} · due <span className="tabular">{rupees(r.due_today)}</span>
                    {Number(r.arrears) > 0 && <span className="text-danger"> + arrears {rupees(r.arrears)}</span>}
                  </p>
                </div>
                <Link className="inline-flex min-h-11 items-center rounded-card bg-primary px-4 text-sm font-medium text-white" to={`/collection/loans/${r.loan_id}`}>
                  Collect
                </Link>
              </div>
            </Card>
          ))}
        </div>
      )}
    </>
  );
}

// ---------- Group sheet (§19.3) ----------

interface SheetMember { primary_mobile: string; loan_id: string; loan_no: string; customer_code: string; name: string; payment_no: number | null; due: string; principal_due: string; interest_due: string; arrears: string; paid: string; pending_confirmation: string; remaining: string; outstanding: string; status: string }
interface Sheet {
  group_id: string; group_code: string; name: string; branch: string; center: string; leader: Lead; center_leader: Lead; meeting: { place: string | null; latitude: string | null; longitude: string | null } | null; agent: string | null; date: string; payment_no: number | null; payments: number | null;
  total_members: number; total_sanctioned: string; total_disbursed: string; principal_due: string; interest_due: string; total_due: string; collected: string; short: string; outstanding: string; paid_through_leader_allowed: boolean; members: SheetMember[];
}
interface Line { amount: string; mode: string; reference: string; reason: string; promised: string; leader: boolean }
interface GroupResult { posted: number; pending_confirmation: number; failed: number; results: { loan_id: string; status: string; receipt_no?: string | null; payment_no?: string; code?: string; detail?: string }[]; unpaid: { loan_id: string; status: string; code?: string; detail?: string }[] }

export function GroupSheetPage() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const date = params.get('date') ?? istToday();
  const s = useLoad(() => api<{ data: Sheet }>('GET', `/collections/groups/${id}/sheet?date=${date}`).then((r) => r.data), [id, date]);
  const [lines, setLines] = useState<Record<string, Line>>({});
  const [counted, setCounted] = useState('');
  const [batch] = useState(uuid);
  const [clientIds] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [result, setResult] = useState<GroupResult | null>(null);
  if (s.loading && !s.data) return <Skeleton />;
  if (s.error) return <ErrorState error={s.error} onRetry={s.reload} />;
  const x = s.data!;
  const open = x.members.filter((m) => Number(m.remaining) > 0 && m.status !== 'paid');
  const line = (m: SheetMember): Line => lines[m.loan_id] ?? { amount: '', mode: 'cash', reference: '', reason: 'not_available', promised: '', leader: false };
  const set = (m: SheetMember, patch: Partial<Line>) => setLines((p) => ({ ...p, [m.loan_id]: { ...line(m), ...patch } }));
  const entered = addMoney(open.map((m) => line(m).amount));
  const markAll = () => setLines(Object.fromEntries(open.map((m) => [m.loan_id, { ...line(m), amount: m.remaining }])));
  const save = async () => {
    setError(null);
    setBusy(true);
    try {
      const paying = open.filter((m) => line(m).amount.trim() && !isZero(line(m).amount));
      const body = {
        batch_id: batch,
        group_id: x.group_id,
        collected_at: new Date().toISOString(),
        confirmed_total: typedMoney(counted),
        lines: paying.map((m) => {
          const l = line(m);
          clientIds[m.loan_id] ??= uuid();
          return { client_uuid: clientIds[m.loan_id], loan_id: m.loan_id, amount: typedMoney(l.amount), payment_mode: l.mode, ...(l.mode !== 'cash' ? { transaction_reference: l.reference } : {}), paid_through_leader: l.leader };
        }),
        unpaid: open.filter((m) => !line(m).amount.trim() || isZero(line(m).amount)).map((m) => ({ loan_id: m.loan_id, reason: line(m).reason, ...(line(m).reason === 'promise_to_pay' ? { promised_date: line(m).promised } : {}) })),
      };
      const r = await api<{ data: GroupResult }>('POST', '/collections/group', body);
      setResult(r.data);
      setLines({});
      setCounted('');
      await s.reload();
    } catch (e) {
      setError(toApiError(e));
    } finally {
      setBusy(false);
    }
  };
  const name = (loanId: string) => x.members.find((m) => m.loan_id === loanId)?.name ?? loanId;
  return (
    <>
      <PageHeader title={x.name} crumbs={['Collection', 'Group sheet']}>
        <span className="font-mono">{x.group_code}</span> · {x.center} · payment {x.payment_no ?? 0}{x.payments ? ` of ${x.payments}` : ''} · {fmtDate(x.date)}
      </PageHeader>
      <Card className="mb-3">
        <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
          <dt className="text-muted">Group leader</dt><dd>{x.leader ? <Leader name={x.leader.full_name} mobile={x.leader.mobile} /> : '—'}</dd>
          {x.meeting?.latitude && <><dt className="text-muted">Meeting place</dt><dd>{x.meeting.place} <Directions lat={x.meeting.latitude} lng={x.meeting.longitude!} /></dd></>}
          <dt className="text-muted">Center leader</dt><dd>{x.center_leader ? <Leader name={x.center_leader.full_name} mobile={x.center_leader.mobile} /> : '—'}</dd>
          <dt className="text-muted">Field Executive</dt><dd>{x.agent ?? '—'}</dd>
          <dt className="text-muted">Members</dt><dd>{x.total_members}</dd>
          <dt className="text-muted">Due today</dt><dd className="tabular font-semibold">{rupees(x.total_due)}</dd>
          <dt className="text-muted">Principal · interest</dt><dd className="tabular">{rupees(x.principal_due)} · {rupees(x.interest_due)}</dd>
          <dt className="text-muted">Collected</dt><dd className="tabular">{rupees(x.collected)}</dd>
          <dt className="text-muted">Short</dt><dd className={cx('tabular', Number(x.short) > 0 && 'text-danger')}>{rupees(x.short)}</dd>
          <dt className="text-muted">Left to pay, to the end</dt><dd className="tabular">{rupees(x.outstanding)}</dd>
        </dl>
      </Card>
      {result && (
        <Card className="mb-3">
          <h2 className="font-semibold" role="status">
            Saved: {result.posted} posted{result.pending_confirmation ? `, ${result.pending_confirmation} waiting confirmation` : ''}{result.failed ? `, ${result.failed} failed` : ''}
          </h2>
          <ul className="mt-2 space-y-1 text-sm">
            {result.results.map((r) => (
              <li key={r.loan_id} className={cx(r.status === 'failed' && 'text-danger')}>
                {name(r.loan_id)}: {r.status === 'failed' ? `${r.code} – ${r.detail}` : r.receipt_no ? <Link className="font-mono text-primary underline" to={`/collection/receipts/${r.receipt_no}`}>{r.receipt_no}</Link> : r.status.replace('_', ' ')}
              </li>
            ))}
            {result.unpaid.map((u) => (
              <li key={u.loan_id} className={cx(u.status === 'failed' && 'text-danger')}>
                {name(u.loan_id)}: no payment, {u.status === 'failed' ? `${u.code} – ${u.detail}` : 'reason recorded'}
              </li>
            ))}
          </ul>
        </Card>
      )}
      <div className="space-y-2">
        {x.members.map((m) => {
          const l = line(m);
          const editable = open.includes(m);
          return (
            <Card key={m.loan_id}>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="font-semibold">{m.name} <Mobile n={m.primary_mobile} className="ml-2 text-sm font-normal" /></p>
                  <p className="text-xs text-muted"><span className="font-mono">{m.loan_no}</span> · due <span className="tabular">{rupees(m.due)}</span>{Number(m.arrears) > 0 && <> incl. arrears <span className="tabular">{rupees(m.arrears)}</span></>}</p>
                </div>
                <StatusBadge status={m.status.replace('_', ' ')} tone={MEMBER_TONE[m.status]} />
              </div>
              {Number(m.paid) > 0 && <p className="mt-1 text-sm">Paid today <span className="tabular">{rupees(m.paid)}</span>{Number(m.pending_confirmation) > 0 && <span className="text-warning"> ({rupees(m.pending_confirmation)} waiting confirmation)</span>}</p>}
              {editable && (
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <Field label={`Amount for ${m.name}`}>
                    <Input inputMode="decimal" placeholder="0.00" value={l.amount} onChange={(e) => set(m, { amount: e.target.value })} aria-label={`Amount ${m.name}`} />
                  </Field>
                  <Field label="Mode">
                    <Select value={l.mode} onChange={(e) => set(m, { mode: e.target.value })} aria-label={`Mode ${m.name}`}>
                      {MODES.map((o) => <option key={o.v} value={o.v}>{o.l}</option>)}
                    </Select>
                  </Field>
                  {l.mode !== 'cash' && isMoneyAboveZero(l.amount) && (
                    <div className="col-span-2">
                      <Field label="UTR or reference" required><Input value={l.reference} onChange={(e) => set(m, { reference: e.target.value })} /></Field>
                    </div>
                  )}
                  {l.amount.trim() && !parseMoney(l.amount) && <p role="alert" className="col-span-2 text-sm text-danger">Enter an amount such as 1500 or 1,500.00</p>}
                  {(!l.amount.trim() || isZero(l.amount)) && (
                    <div className="col-span-2">
                      <Field label="Why no payment?">
                        <Select value={l.reason} onChange={(e) => set(m, { reason: e.target.value })} aria-label={`Reason ${m.name}`}>
                          {UNPAID.map((o) => <option key={o.v} value={o.v}>{o.l}</option>)}
                        </Select>
                      </Field>
                      {l.reason === 'promise_to_pay' && <Field label="Promised date" required><Input type="date" value={l.promised} onChange={(e) => set(m, { promised: e.target.value })} /></Field>}
                    </div>
                  )}
                  {x.paid_through_leader_allowed && isMoneyAboveZero(l.amount) && (
                    <label className="col-span-2 flex items-center gap-2 text-sm"><input type="checkbox" checked={l.leader} onChange={(e) => set(m, { leader: e.target.checked })} /> Brought by the group leader</label>
                  )}
                </div>
              )}
            </Card>
          );
        })}
      </div>
      {open.length > 0 && (
        <Card className="sticky bottom-16 mt-3 md:bottom-2">
          <div className="flex flex-wrap items-end gap-2">
            <Button type="button" onClick={markAll}>Mark all as paid</Button>
            <p className="text-sm">Entered <span className="tabular font-semibold">{rupees(entered)}</span></p>
          </div>
          <Field label="Counted cash and transfers, total" required hint="Count the money and type the total; it must match the lines." error={fieldErrors(error).confirmed_total}>
            <Input inputMode="decimal" value={counted} onChange={(e) => setCounted(e.target.value)} aria-label="Counted total" />
          </Field>
          <FormError error={error} />
          <Button variant="primary" className="w-full" busy={busy} disabled={!parseMoney(counted)} onClick={save}>Save sheet</Button>
        </Card>
      )}
    </>
  );
}

// ---------- Single payment (§19.4) ----------

/** The loan's balance right after a payment, in the same words on every screen (F-03). */
interface BalanceAfter { principal: string; interest_due: string; fees_and_penalties: string; total: string }
function BalanceLines({ b }: { b: BalanceAfter }) {
  return (
    <section className="mt-3 border-t border-line pt-2 text-sm">
      <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
        <dt className="text-muted">Principal outstanding</dt><dd className="text-right tabular">{rupees(b.principal)}</dd>
        <dt className="text-muted">Interest due, unpaid</dt><dd className="text-right tabular">{rupees(b.interest_due)}</dd>
        {Number(b.fees_and_penalties) !== 0 && (<><dt className="text-muted">Fees and penalties, unpaid</dt><dd className="text-right tabular">{rupees(b.fees_and_penalties)}</dd></>)}
        <dt className="font-semibold">Total balance after this payment</dt><dd className="text-right font-semibold tabular">{rupees(b.total)}</dd>
      </dl>
      <p className="mt-1 text-xs text-muted">Interest of payments that are not due yet is not in this total.</p>
    </section>
  );
}

interface LoanInfo { id: string; loan_no: string; loan_type: string; full_name: string; customer_code: string; group_name: string | null; status: string; balances: { principal_outstanding: string; interest_due_unpaid: string }; next_due: { instalment_no: number; due_date: string; amount: string } | null }
interface PaymentResult { payment_id: string; payment_no: string; status: string; value_date: string; receipt_no: string | null; allocations: { instalment_no: number | null; component: string; amount: string }[]; principal_outstanding: string; balance_after: BalanceAfter | null; replayed: boolean }

export function CollectPage() {
  const { id } = useParams();
  const loan = useLoad(() => api<{ data: LoanInfo }>('GET', `/loans/${id}`).then((r) => r.data), [id]);
  const dues = useLoad(() => api<List<DueRow>>('GET', `/collections/due?loan_id=${id}`).then((r) => r.data[0] ?? null), [id]);
  const [form, setForm] = useState({ amount: '', mode: 'cash', reference: '', paid_by: '', at: nowIstLocal(), remarks: '' });
  const [key] = useState(uuid);
  const [client] = useState(uuid);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [done, setDone] = useState<PaymentResult | null>(null);
  if (loan.loading && !loan.data) return <Skeleton />;
  if (loan.error && !loan.data) return <ErrorState error={loan.error} onRetry={loan.reload} />;
  if (dues.error && !done) return <ErrorState error={dues.error} onRetry={dues.reload} />;
  const l = loan.data!;
  // No row means nothing is due on this loan today.
  const dueNow = dues.loading && !dues.data ? null : (dues.data ?? { due_today: '0.00', arrears: '0.00' });
  const errs = fieldErrors(error);
  const submit = async () => {
    setError(null);
    setBusy(true);
    try {
      const r = await api<{ data: PaymentResult }>(
        'POST',
        '/collections',
        { client_uuid: client, loan_id: l.id, amount: typedMoney(form.amount), payment_mode: form.mode, collected_at: istToIso(form.at), ...(form.mode !== 'cash' ? { transaction_reference: form.reference } : {}), ...(form.paid_by ? { paid_by_name: form.paid_by } : {}), ...(form.remarks ? { remarks: form.remarks } : {}) },
        { 'Idempotency-Key': key },
      );
      setDone(r.data);
      // The card above must show the loan as it is now, not as it was before the payment.
      await Promise.all([loan.reload(), dues.reload()]);
    } catch (e) {
      setError(toApiError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <PageHeader title={`Collect from ${l.full_name}`} crumbs={['Collection', l.loan_no]}>
        <span className="font-mono">{l.loan_no}</span> · {l.loan_type}{l.group_name ? ` · ${l.group_name}` : ''}
      </PageHeader>
      <Card className="mb-3">
        <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
          <dt className="text-muted">Due today</dt><dd className="tabular font-semibold">{dueNow ? rupees(dueNow.due_today) : '—'}</dd>
          <dt className="text-muted">Arrears</dt><dd className={cx('tabular', Number(dueNow?.arrears ?? 0) > 0 && 'text-danger')}>{dueNow ? rupees(dueNow.arrears) : '—'}</dd>
          <dt className="text-muted">Next instalment</dt><dd>{l.next_due ? `#${l.next_due.instalment_no} on ${fmtDate(l.next_due.due_date)}` : '—'}</dd>
          <dt className="text-muted">Principal outstanding</dt><dd className="tabular">{rupees(l.balances.principal_outstanding)}</dd>
          {dues.data && Number(dues.data.pending_confirmation) > 0 && (<><dt className="text-muted">Waiting confirmation</dt><dd className="tabular text-warning">{rupees(dues.data.pending_confirmation)}</dd></>)}
        </dl>
        {done && (loan.error || dues.error) && <p role="alert" className="mt-2 text-sm text-warning">These figures are from before the payment and could not be refreshed: {(loan.error ?? dues.error)!.message}</p>}
      </Card>
      {done ? (
        <Card>
          <h2 className="text-lg font-semibold" role="status">{done.status === 'posted' ? 'Payment posted' : 'Saved, waiting for the transfer to be confirmed'}</h2>
          <p className="text-sm text-muted">{done.payment_no} · business date {fmtDate(done.value_date)}{done.replayed ? ' · already saved earlier' : ''}</p>
          {done.receipt_no && <ReceiptButtons receiptNo={done.receipt_no} />}
          {done.allocations.length > 0 && (
            <ul className="mt-2 text-sm">
              {done.allocations.map((a, i) => <li key={i}>Instalment {a.instalment_no} {a.component}: <span className="tabular">{rupees(a.amount)}</span></li>)}
            </ul>
          )}
          {done.balance_after ? <BalanceLines b={done.balance_after} /> : <p className="mt-2 text-sm text-muted">The balance changes only when the transfer is confirmed.</p>}
          <Link className="mt-3 inline-block text-primary underline" to="/collection">Back to today’s list</Link>
        </Card>
      ) : (
        <Card>
          <div className="grid gap-3">
            <Field label="Amount received" required error={errs.amount}>
              <Input inputMode="decimal" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} />
            </Field>
            <Field label="Mode" required>
              <Select value={form.mode} onChange={(e) => setForm({ ...form, mode: e.target.value })}>{MODES.map((o) => <option key={o.v} value={o.v}>{o.l}</option>)}</Select>
            </Field>
            {form.mode !== 'cash' && (
              <Field label="UTR or reference" required error={errs.transaction_reference} hint="It is posted after the money is seen on the bank statement. A screenshot alone is not proof.">
                <Input value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} />
              </Field>
            )}
            <Field label="Collected at (IST)" required error={errs.collected_at}>
              <Input type="datetime-local" value={form.at} onChange={(e) => setForm({ ...form, at: e.target.value })} />
            </Field>
            <Field label="Paid by (if not the borrower)"><Input value={form.paid_by} onChange={(e) => setForm({ ...form, paid_by: e.target.value })} /></Field>
            <Field label="Remarks"><Input value={form.remarks} onChange={(e) => setForm({ ...form, remarks: e.target.value })} /></Field>
            <FormError error={error} />
            <Button variant="primary" busy={busy} disabled={!isMoneyAboveZero(form.amount)} onClick={submit}>Save payment</Button>
          </div>
        </Card>
      )}
    </>
  );
}

function ReceiptButtons({ receiptNo, voided }: { receiptNo: string; voided?: boolean }) {
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const { can } = useSession();
  const open = async (duplicate: boolean) => {
    setErr(null);
    setBusy(duplicate ? 'dup' : 'orig');
    try {
      window.open(await openReceipt(receiptNo, duplicate), '_blank');
    } catch (e) {
      const x = toApiError(e);
      setErr(x.problem.detail ?? x.problem.title);
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="mt-2">
      <p className="text-sm">Receipt <Link className="font-mono text-primary underline" to={`/collection/receipts/${receiptNo}`}>{receiptNo}</Link>{voided && <span className="ml-2 font-bold text-danger">VOID</span>}</p>
      {/* A7: whoever records collections prints the receipts. */}
      {can('collection.record') && <div className="mt-1 flex flex-wrap gap-2">
        <Button busy={busy === 'orig'} onClick={() => open(false)}>{voided ? 'Print (VOID)' : 'Print receipt'}</Button>
        {!voided && <Button variant="ghost" busy={busy === 'dup'} onClick={() => open(true)}>Reprint (DUPLICATE)</Button>}
      </div>}
      {err && <p className="mt-1 text-sm text-danger" role="alert">{err}</p>}
    </div>
  );
}

// ---------- Payments, confirmation and reversal requests (admin) ----------

interface PaymentRow { id: string; payment_no: string; amount: string; payment_mode: string; transaction_reference: string | null; status: string; collected_at: string; value_date: string; loan_id: string; loan_no: string; customer: string; customer_code: string; group: string | null; collected_by_name: string; collected_by: string; receipt_no: string | null; voided_at: string | null; open_reversal_id: string | null; /** Why this user may not confirm it; null when they may, or when nothing waits. */ cannot_confirm: string | null; same_reference: { count: number; total: string } | null }
interface ReversalRow { id: string; status: string; reason: string; requested_at: string; requested_by_id: string; requested_by: string; decided_by: string | null; decided_at: string | null; payment_id: string; payment_no: string; amount: string; loan_no: string; customer: string; payment_status: string }

const PAY_TABS = [
  { key: 'all', label: 'All' },
  { key: 'pending', label: 'Waiting confirmation' },
  { key: 'reversals', label: 'Reversal requests' },
] as const;

export function PaymentsPage() {
  const { session, can } = useSession();
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') as (typeof PAY_TABS)[number]['key'] | null) ?? 'all';
  const ownOnly = session?.sees_all === false;
  return (
    <>
      <PageHeader title="Payments" crumbs={['Collection']} actions={!ownOnly && can('collection.record') ? <Link className="text-sm text-primary underline" to="/collection/today">Who is due</Link> : undefined}>
        Each payment is one member’s money. Cash posts at once; UPI and bank transfers post when they are confirmed against the statement.
      </PageHeader>
      <Tabs label="Payments" tabs={PAY_TABS} value={tab} onChange={(t) => setParams({ tab: t })} />
      {tab === 'reversals' ? <ReversalList /> : <PaymentList status={tab === 'pending' ? 'pending_confirmation' : undefined} />}
    </>
  );
}

function PaymentList({ status }: { status?: string }) {
  const [from, setFrom] = useState('');
  const l = useLoad(() => api<List<PaymentRow>>('GET', `/collections?limit=100${status ? `&status=${status}` : ''}${from ? `&from=${from}` : ''}`), [status, from]);
  return (
    <>
      <div className="mb-2 max-w-48"><Field label="From date"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field></div>
      {l.loading && !l.data ? <Skeleton /> : l.error ? <ErrorState error={l.error} onRetry={l.reload} /> : (
        <DataTable
          rows={l.data?.data ?? []}
          rowKey={(r) => r.id}
          empty={<EmptyState title="No payments">{status ? 'Nothing is waiting for confirmation.' : 'No payment matches.'}</EmptyState>}
          columns={[
            { key: 'no', label: 'Payment', render: (r) => <Link className="font-mono text-primary underline" to={`/collection/payments/${r.id}`}>{r.payment_no}</Link> },
            { key: 'who', label: 'Borrower', render: (r) => <>{r.customer} <span className="block font-mono text-xs text-muted">{r.loan_no}</span></> },
            { key: 'amt', label: 'Amount', align: 'right', render: (r) => rupees(r.amount) },
            { key: 'mode', label: 'Mode', render: (r) => <>{r.payment_mode.replace('_', ' ')}{r.transaction_reference && <span className="block font-mono text-xs text-muted">{r.transaction_reference}{r.same_reference && r.same_reference.count > 1 ? ` · ${counted(r.same_reference.count, 'payment')}, ${rupees(r.same_reference.total)}` : ''}</span>}</> },
            { key: 'date', label: 'Business date', render: (r) => fmtDate(r.value_date) },
            { key: 'by', label: 'Collected by', render: (r) => r.collected_by_name },
            { key: 'receipt', label: 'Receipt', render: (r) => (r.receipt_no ? <Link className="font-mono text-xs text-primary underline" to={`/collection/receipts/${r.receipt_no}`}>{r.receipt_no}</Link> : '—') },
            { key: 'status', label: 'Status', render: (r) => <><PayStatus status={r.status} />{r.open_reversal_id && <span className="block text-xs text-warning">reversal asked</span>}</> },
          ]}
        />
      )}
    </>
  );
}

function ReversalList() {
  const l = useLoad(() => api<List<ReversalRow>>('GET', '/reversal-requests?limit=100'), []);
  if (l.loading && !l.data) return <Skeleton />;
  if (l.error) return <ErrorState error={l.error} onRetry={l.reload} />;
  return (
    <DataTable
      rows={l.data?.data ?? []}
      rowKey={(r) => r.id}
      empty={<EmptyState title="No reversal requests">A request to correct a payment appears here for the Admin to decide.</EmptyState>}
      columns={[
        { key: 'pay', label: 'Payment', render: (r) => <Link className="font-mono text-primary underline" to={`/collection/payments/${r.payment_id}`}>{r.payment_no}</Link> },
        { key: 'who', label: 'Borrower', render: (r) => <>{r.customer} <span className="block font-mono text-xs text-muted">{r.loan_no}</span></> },
        { key: 'amt', label: 'Amount', align: 'right', render: (r) => rupees(r.amount) },
        { key: 'reason', label: 'Reason', render: (r) => r.reason },
        { key: 'asked', label: 'Asked by', render: (r) => <>{r.requested_by}<span className="block text-xs text-muted">{fmtDateTime(r.requested_at)}</span></> },
        { key: 'status', label: 'Status', render: (r) => <><PayStatus status={r.status} />{r.decided_by && <span className="block text-xs text-muted">by {r.decided_by}</span>}</> },
      ]}
    />
  );
}

interface PaymentDetail extends PaymentRow {
  allocations: { instalment_no: number | null; component: string; amount: string }[];
  principal_outstanding: string;
  balance_after: BalanceAfter | null;
  reversals: { id: string; status: string; reason: string; requested_at: string; requested_by: string; decided_at: string | null; decided_by: string | null; decision_remarks: string | null }[];
  confirmation: { decision: string; remarks: string | null; decided_at: string; decided_by: string } | null;
}

export function PaymentDetailPage() {
  const { id } = useParams();
  const { session, can } = useSession();
  const p = useLoad(() => api<{ data: PaymentDetail }>('GET', `/collections/${id}`).then((r) => r.data), [id]);
  const [remarks, setRemarks] = useState('');
  const [reason, setReason] = useState('');
  const act = useSensitive();
  if (p.loading && !p.data) return <Skeleton />;
  if (p.error) return <ErrorState error={p.error} onRetry={p.reload} />;
  const x = p.data!;
  const open = x.reversals.find((r) => r.status === 'requested');
  const mineOpen = open && x.reversals.length > 0 && open.requested_by === session?.full_name;
  return (
    <>
      <PageHeader title={`Payment ${x.payment_no}`} crumbs={['Collection', 'Payments', x.payment_no]}>
        <PayStatus status={x.status} /> · {x.customer} · <span className="font-mono">{x.loan_no}</span>
      </PageHeader>
      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-muted">Amount</dt><dd className="tabular font-semibold">{rupees(x.amount)}</dd>
            <dt className="text-muted">Mode</dt><dd>{x.payment_mode.replace('_', ' ')}{x.transaction_reference && <> · <span className="font-mono">{x.transaction_reference}</span></>}</dd>
            {x.same_reference && x.same_reference.count > 1 && (<><dt className="text-muted">Same reference</dt><dd className="text-warning">{counted(x.same_reference.count, 'payment')} share it, total {rupees(x.same_reference.total)}. Check the statement shows that total.</dd></>)}
            <dt className="text-muted">Collected</dt><dd>{fmtDateTime(x.collected_at)} by {x.collected_by_name}</dd>
            <dt className="text-muted">Business date</dt><dd>{fmtDate(x.value_date)}</dd>
            <dt className="text-muted">Principal outstanding now</dt><dd className="tabular">{rupees(x.principal_outstanding)}</dd>
            {x.confirmation && (<><dt className="text-muted">{x.confirmation.decision === 'posted' ? 'Confirmed' : 'Rejected'}</dt><dd>{x.confirmation.decided_by}, {fmtDateTime(x.confirmation.decided_at)}{x.confirmation.remarks ? ` – ${x.confirmation.remarks}` : ''}</dd></>)}
          </dl>
          {x.allocations.length > 0 && (
            <ul className="mt-2 text-sm">{x.allocations.map((a, i) => <li key={i}>Instalment {a.instalment_no} {a.component}: <span className="tabular">{rupees(a.amount)}</span></li>)}</ul>
          )}
          {x.receipt_no && <ReceiptButtons receiptNo={x.receipt_no} voided={!!x.voided_at} />}
        </Card>
        <Card>
          {x.status === 'pending_confirmation' && x.cannot_confirm && (
            <p className="mb-4 text-sm text-warning">Waiting for confirmation against the bank statement. {x.cannot_confirm}.</p>
          )}
          {x.status === 'pending_confirmation' && can('collection.confirm') && !x.cannot_confirm && (
            <div className="mb-4">
              <h2 className="mb-2 font-semibold">Confirm against the bank statement</h2>
              <Field label="Remarks"><Input value={remarks} onChange={(e) => setRemarks(e.target.value)} /></Field>
              <div className="mt-2 flex gap-2">
                <Button variant="primary" busy={act.busy} onClick={() => act.run(async () => { await api('POST', `/collections/${x.id}/confirm`, { decision: 'posted', ...(remarks ? { remarks } : {}) }); await p.reload(); })}>Money received: post</Button>
                <Button variant="danger" busy={act.busy} onClick={() => act.run(async () => { await api('POST', `/collections/${x.id}/confirm`, { decision: 'rejected', ...(remarks ? { remarks } : {}) }); await p.reload(); })}>Not received: reject</Button>
              </div>
            </div>
          )}
          <h2 className="mb-2 font-semibold">Corrections</h2>
          {x.reversals.length === 0 && <p className="text-sm text-muted">None asked.</p>}
          <ol className="space-y-2 text-sm">
            {x.reversals.map((r) => (
              <li key={r.id} className="rounded-card border border-line p-2">
                <p><PayStatus status={r.status} /> {r.reason}</p>
                <p className="text-muted">Asked by {r.requested_by}, {fmtDateTime(r.requested_at)}{r.decided_by && ` · decided by ${r.decided_by}`}{r.decision_remarks ? ` – ${r.decision_remarks}` : ''}</p>
                {r.status === 'requested' && can('reversal.decide') && (
                  mineOpen ? <p className="text-warning">You asked for this reversal. Another person must decide it.</p> : (
                    <div className="mt-2 flex gap-2">
                      <Button variant="danger" busy={act.busy} onClick={() => act.run(async () => { await api('POST', `/reversal-requests/${r.id}/decide`, { decision: 'approved' }); await p.reload(); })}>Approve reversal</Button>
                      <Button busy={act.busy} onClick={() => act.run(async () => { await api('POST', `/reversal-requests/${r.id}/decide`, { decision: 'rejected' }); await p.reload(); })}>Reject</Button>
                    </div>
                  )
                )}
              </li>
            ))}
          </ol>
          {x.status === 'posted' && !open && can('reversal.request') && (
            <div className="mt-3">
              <Field label="Reason for a reversal" required hint="The payment stays on record; on approval equal and opposite entries are written and the receipt is voided. Enter the correct payment as a new one."><Input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
              <Button className="mt-2" disabled={!reason.trim()} busy={act.busy} onClick={() => act.run(async () => { await api('POST', `/collections/${x.id}/reversal-requests`, { reason }); setReason(''); await p.reload(); })}>Ask for a reversal</Button>
            </div>
          )}
          <FormError error={act.error} />
          {act.prompt}
        </Card>
      </div>
    </>
  );
}

// ---------- Receipt (§23.6) ----------

interface ReceiptDetail { receipt_no: string; issued_at: string; amount: string; balance_after: BalanceAfter; voided_at: string | null; void_reason: string | null; payment_id: string; payment_no: string; payment_mode: string; transaction_reference: string | null; payment_status: string; loan_no: string; customer: string; customer_code: string; group: string | null; collected_by: string; value_date: string; document_status: string | null; allocations: { instalment_no: number | null; component: string; amount: string }[] }

export function ReceiptPage() {
  const { no } = useParams();
  const r = useLoad(() => api<{ data: ReceiptDetail }>('GET', `/receipts/${encodeURIComponent(no ?? '')}`).then((x) => x.data), [no]);
  if (r.loading && !r.data) return <Skeleton />;
  if (r.error) return <ErrorState error={r.error} onRetry={r.reload} />;
  const x = r.data!;
  return (
    <>
      <PageHeader title={`Receipt ${x.receipt_no}`} crumbs={['Collection', 'Receipt']}>
        {x.voided_at ? <span className="font-bold text-danger">VOID – {x.void_reason}</span> : <PayStatus status={x.payment_status} />}
      </PageHeader>
      <Card>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="text-muted">Borrower</dt><dd>{x.customer} <span className="font-mono text-xs">{x.customer_code}</span></dd>
          <dt className="text-muted">Loan</dt><dd className="font-mono">{x.loan_no}{x.group ? ` · ${x.group}` : ''}</dd>
          <dt className="text-muted">Amount</dt><dd className="tabular font-semibold">{rupees(x.amount)}</dd>
          <dt className="text-muted">Mode</dt><dd>{x.payment_mode.replace('_', ' ')}{x.transaction_reference ? ` · ${x.transaction_reference}` : ''}</dd>
          <dt className="text-muted">Business date</dt><dd>{fmtDate(x.value_date)}</dd>
          <dt className="text-muted">Collected by</dt><dd>{x.collected_by}</dd>
          <dt className="text-muted">PDF</dt><dd>{x.document_status ?? 'not generated'}</dd>
        </dl>
        <ul className="mt-2 text-sm">{x.allocations.map((a, i) => <li key={i}>Instalment {a.instalment_no} {a.component}: <span className="tabular">{rupees(a.amount)}</span></li>)}</ul>
        <BalanceLines b={x.balance_after} />
        <ReceiptButtons receiptNo={x.receipt_no} voided={!!x.voided_at} />
        <Link className="mt-3 inline-block text-sm text-primary underline" to={`/collection/payments/${x.payment_id}`}>Payment {x.payment_no}</Link>
      </Card>
    </>
  );
}
