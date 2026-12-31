import { counted, typedMoney } from '@newwin/contracts';
import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { api, ApiError, type List } from '../api';
import { rupees, toApiError } from '../components/loan-ui';
import { Mobile } from '../components/mobile';
import { fmtDate, Button, Card, DataTable, EmptyState, ErrorState, Field, fieldErrors, fmtDateTime, FormError, Input, PageHeader, Select, Skeleton, StatusBadge, useLoad } from '../components/ui';
import { useSession } from '../session';

interface OverdueRow { primary_mobile: string; loan_id: string; loan_no: string; loan_type: string; customer: string; customer_code: string; group: string | null; branch: string; center: string | null; pin_code: string | null; place: string | null; agent: string | null; due_date: string; days_overdue: number; unpaid_instalments: number; overdue_amount: string; paid_amount: string; due_amount: string; outstanding: string; band: string; last_outcome: string | null; last_contacted_at: string | null; promised_date: string | null; hardship: boolean }
interface BandTotal { band: string; loans: number; amount: string }
interface Summary { data: BandTotal[]; groups: { key: string | null; name: string; loans: number; amount: string; outstanding: string; bands: BandTotal[] }[]; group_by: string | null; note: string }

const GROUP_BY = [
  { v: '', l: 'No split' },
  { v: 'agent', l: 'Field Executive' },
  { v: 'branch', l: 'Branch' },
  { v: 'center', l: 'Center' },
  { v: 'location', l: 'Location (PIN)' },
] as const;
const OUTCOMES = [
  { v: 'promise_to_pay', l: 'Promised to pay' },
  { v: 'paid', l: 'Paid' },
  { v: 'not_available', l: 'Not available' },
  { v: 'hardship', l: 'Hardship' },
  { v: 'dispute', l: 'Dispute' },
  { v: 'other', l: 'Other' },
] as const;
const CHANNELS = [
  { v: 'visit', l: 'Visit' },
  { v: 'phone', l: 'Phone' },
  { v: 'meeting', l: 'Group meeting' },
  { v: 'sms', l: 'SMS' },
  { v: 'whatsapp', l: 'WhatsApp' },
] as const;
const label = (list: readonly { v: string; l: string }[], v: string | null) => list.find((x) => x.v === v)?.l ?? v ?? '—';

export function OverduePage() {
  const { session } = useSession();
  const ownOnly = session?.sees_all === false;
  const [params, setParams] = useSearchParams();
  const band = params.get('band') ?? '';
  const groupBy = params.get('group_by') ?? '';
  const pin = params.get('pin') ?? '';
  const hardship = params.get('hardship') === 'true';
  const set = (k: string, v: string) => {
    const n = new URLSearchParams(params);
    if (v) n.set(k, v);
    else n.delete(k);
    setParams(n);
  };
  const summary = useLoad(() => api<Summary>('GET', `/overdue/summary${groupBy ? `?group_by=${groupBy}` : ''}`), [groupBy]);
  const qs = new URLSearchParams({ limit: '100' });
  if (band) qs.set('band', band);
  if (/^\d{6}$/.test(pin)) qs.set('pin_code', pin);
  if (hardship) qs.set('hardship', 'true');
  const list = useLoad(() => api<List<OverdueRow>>('GET', `/overdue?${qs}`), [qs.toString()]);
  return (
    <>
      <PageHeader title={ownOnly ? 'Overdue' : 'Overdue management'} crumbs={['Overdue']}>
        Loans with an instalment unpaid after its due date. {summary.data?.note}.
      </PageHeader>
      {summary.loading && !summary.data ? <Skeleton rows={2} /> : summary.error ? <ErrorState error={summary.error} onRetry={summary.reload} /> : (
        <>
          <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-5">
            {summary.data!.data.map((b) => (
              <button key={b.band} onClick={() => set('band', band === b.band ? '' : b.band)} aria-pressed={band === b.band} className={`rounded-card border p-3 text-left ${band === b.band ? 'border-primary bg-primary/10' : 'border-line bg-surface'}`}>
                <span className="block text-xs text-muted">{b.band} days</span>
                <span className="block text-lg font-semibold tabular">{b.loans}</span>
                <span className="block text-sm tabular">{rupees(b.amount)}</span>
              </button>
            ))}
          </div>
          {!ownOnly && (
            <div className="mb-3 max-w-56">
              <Field label="Split by">
                <Select value={groupBy} onChange={(e) => set('group_by', e.target.value)}>{GROUP_BY.map((o) => <option key={o.v} value={o.v}>{o.l}</option>)}</Select>
              </Field>
            </div>
          )}
          {groupBy && (
            <div className="mb-4">
              <DataTable
                rows={summary.data!.groups}
                rowKey={(g) => g.key ?? g.name}
                empty={<EmptyState title="No overdue loans" />}
                columns={[
                  { key: 'name', label: label(GROUP_BY, groupBy), render: (g) => g.name },
                  ...summary.data!.data.map((b, i) => ({ key: b.band, label: b.band, align: 'right' as const, render: (g: Summary['groups'][number]) => (g.bands[i]!.loans ? `${g.bands[i]!.loans} · ${rupees(g.bands[i]!.amount)}` : '—') })),
                  { key: 'amt', label: 'Overdue', align: 'right', render: (g) => rupees(g.amount) },
                  { key: 'out', label: 'Left to pay, to the end', align: 'right', render: (g) => rupees(g.outstanding) },
                ]}
              />
            </div>
          )}
        </>
      )}
      <div className="mb-2 flex flex-wrap items-end gap-3">
        <Field label="PIN code"><Input inputMode="numeric" maxLength={6} value={pin} onChange={(e) => set('pin', e.target.value.replace(/\D/g, ''))} /></Field>
        <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={hardship} onChange={(e) => set('hardship', e.target.checked ? 'true' : '')} /> Hardship only</label>
        {band && <Button variant="ghost" onClick={() => set('band', '')}>Clear band {band}</Button>}
      </div>
      {list.loading && !list.data ? <Skeleton /> : list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : (
        <DataTable
          rows={list.data?.data ?? []}
          rowKey={(r) => r.loan_id}
          empty={<EmptyState title="No overdue loans">Nothing matches these filters.</EmptyState>}
          columns={[
            { key: 'who', label: 'Borrower', render: (r) => <Link className="text-primary underline" to={`/overdue/loans/${r.loan_id}`}>{r.customer}<span className="block font-mono text-xs text-muted">{r.loan_no}</span></Link> },
            { key: 'mobile', label: 'Mobile', render: (r) => <Mobile n={r.primary_mobile} /> },
            { key: 'where', label: 'Group / place', render: (r) => <>{r.group ?? '—'}<span className="block text-xs text-muted">{[r.place, r.pin_code].filter(Boolean).join(' ')}</span></> },
            { key: 'days', label: 'Days', align: 'right', render: (r) => <><span className="tabular font-semibold">{r.days_overdue}</span><span className="block text-xs text-muted">since {fmtDate(r.due_date)}</span></> },
            { key: 'amt', label: 'Overdue', align: 'right', render: (r) => <><span className="tabular">{rupees(r.overdue_amount)}</span><span className="block text-xs text-muted">{counted(r.unpaid_instalments, 'instalment')}</span></> },
            { key: 'out', label: 'Left to pay, to the end', align: 'right', render: (r) => rupees(r.outstanding) },
            ...(ownOnly ? [] : [{ key: 'agent', label: 'Field Executive', render: (r: OverdueRow) => r.agent ?? '—' }]),
            { key: 'last', label: 'Last follow-up', render: (r) => (r.last_outcome ? <>{label(OUTCOMES, r.last_outcome)}{r.promised_date && ` (${fmtDate(r.promised_date)})`}<span className="block text-xs text-muted">{fmtDateTime(r.last_contacted_at)}</span></> : <span className="text-muted">None</span>) },
            { key: 'band', label: 'Band', render: (r) => <StatusBadge status={r.band} tone={r.hardship ? 'red' : 'amber'} /> },
          ]}
        />
      )}
    </>
  );
}

interface Followup { id: string; channel: string; outcome: string; contacted_at: string; promised_amount: string | null; promised_date: string | null; next_followup_at: string | null; notes: string | null; outside_hours_reason: string | null; recorded_by: string }
interface LoanInfo { id: string; loan_no: string; full_name: string; customer_code: string; group_name: string | null; balances: { principal_outstanding: string } }

/** Now as a datetime-local value in IST. */
const nowIstLocal = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 16);

export function FollowupPage() {
  const { id } = useParams();
  const { can } = useSession();
  const loan = useLoad(() => api<{ data: LoanInfo }>('GET', `/loans/${id}`).then((r) => r.data), [id]);
  const hist = useLoad(() => api<List<Followup>>('GET', `/loans/${id}/followups?limit=100`), [id]);
  const blank = { channel: 'visit', outcome: 'not_available', at: nowIstLocal(), promised_amount: '', promised_date: '', next: '', notes: '', reason: '' };
  const [f, setF] = useState(blank);
  const [needReason, setNeedReason] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [saved, setSaved] = useState<{ warnings: string[] } | null>(null);
  if (loan.loading && !loan.data) return <Skeleton />;
  if (loan.error) return <ErrorState error={loan.error} onRetry={loan.reload} />;
  const l = loan.data!;
  const errs = fieldErrors(error);
  const save = async () => {
    setError(null);
    setSaved(null);
    setBusy(true);
    try {
      const r = await api<{ data: { id: string; outside_hours: boolean; warnings: string[] } }>('POST', '/followups', {
        loan_id: l.id,
        channel: f.channel,
        contacted_at: `${f.at}:00+05:30`,
        outcome: f.outcome,
        ...(f.promised_amount ? { promised_amount: typedMoney(f.promised_amount) } : {}),
        ...(f.promised_date ? { promised_date: f.promised_date } : {}),
        ...(f.next ? { next_followup_at: `${f.next}:00+05:30` } : {}),
        ...(f.notes ? { notes: f.notes } : {}),
        ...(f.reason ? { outside_hours_reason: f.reason } : {}),
      });
      setSaved({ warnings: r.data.warnings });
      setF({ ...blank, at: nowIstLocal() });
      setNeedReason(false);
      await hist.reload();
    } catch (e) {
      const err = toApiError(e);
      if (err.problem.code === 'outside_contact_hours') setNeedReason(true);
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <PageHeader title={`Follow-up: ${l.full_name}`} crumbs={['Overdue', l.loan_no]}>
        <span className="font-mono">{l.loan_no}</span>{l.group_name ? ` · ${l.group_name}` : ''} · principal outstanding {rupees(l.balances.principal_outstanding)} ·{' '}
        {can('collection.record') && <Link className="text-primary underline" to={`/collection/loans/${l.id}`}>Collect a payment</Link>}
      </PageHeader>
      <div className="grid gap-4 md:grid-cols-2">
        {can('followup.write') && (
          <Card>
            <h2 className="mb-2 font-semibold">Record a contact</h2>
            <p className="mb-2 text-sm text-muted">Be polite; contact the borrower only, within contact hours. Never threaten or shame.</p>
            <div className="grid gap-3">
              <Field label="How"><Select value={f.channel} onChange={(e) => setF({ ...f, channel: e.target.value })}>{CHANNELS.map((o) => <option key={o.v} value={o.v}>{o.l}</option>)}</Select></Field>
              <Field label="When (IST)" required error={errs.contacted_at}><Input type="datetime-local" value={f.at} onChange={(e) => setF({ ...f, at: e.target.value })} /></Field>
              <Field label="Outcome" required><Select value={f.outcome} onChange={(e) => setF({ ...f, outcome: e.target.value })}>{OUTCOMES.map((o) => <option key={o.v} value={o.v}>{o.l}</option>)}</Select></Field>
              {f.outcome === 'promise_to_pay' && (
                <>
                  <Field label="Promised date" required error={errs.promised_date}><Input type="date" value={f.promised_date} onChange={(e) => setF({ ...f, promised_date: e.target.value })} /></Field>
                  <Field label="Promised amount" error={errs.promised_amount}><Input inputMode="decimal" value={f.promised_amount} onChange={(e) => setF({ ...f, promised_amount: e.target.value })} /></Field>
                </>
              )}
              <Field label="Next follow-up (IST)"><Input type="datetime-local" value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} /></Field>
              <Field label="Notes" error={errs.notes}><Input value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
              {needReason && (
                <Field label="Why contact outside hours?" required hint="Admins are told about every contact outside hours." error={errs.outside_hours_reason}>
                  <Input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} />
                </Field>
              )}
              <FormError error={error} />
              {saved && (
                <div role="status" className="text-sm">
                  <p className="font-semibold text-success">Contact recorded.</p>
                  {saved.warnings.map((w) => <p key={w} className="text-warning">{w}</p>)}
                </div>
              )}
              <Button variant="primary" busy={busy} onClick={save}>Save contact</Button>
            </div>
          </Card>
        )}
        <Card>
          <h2 className="mb-2 font-semibold">History</h2>
          {hist.loading && !hist.data ? <Skeleton rows={3} /> : hist.error ? <ErrorState error={hist.error} onRetry={hist.reload} /> : (hist.data?.data.length ?? 0) === 0 ? (
            <p className="text-sm text-muted">No contact recorded yet.</p>
          ) : (
            <ol className="space-y-2 text-sm">
              {hist.data!.data.map((x) => (
                <li key={x.id} className="rounded-card border border-line p-2">
                  <p className="font-medium">{label(OUTCOMES, x.outcome)} · {label(CHANNELS, x.channel)}</p>
                  <p className="text-muted">{fmtDateTime(x.contacted_at)} by {x.recorded_by}</p>
                  {x.promised_date && <p>Promised {x.promised_amount ? rupees(x.promised_amount) : ''} by {fmtDate(x.promised_date)}</p>}
                  {x.notes && <p>{x.notes}</p>}
                  {x.outside_hours_reason && <p className="text-warning">Outside hours: {x.outside_hours_reason}</p>}
                </li>
              ))}
            </ol>
          )}
        </Card>
      </div>
    </>
  );
}
