import { counted, REPORT_NEEDS, REPORT_CODES, REPORT_TITLES, RECONCILED_REPORTS, type ReportCode } from '@newwin/contracts';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { api, ApiError, openDownload } from '../api';
import { rupees, toApiError } from '../components/loan-ui';
import { fmtDate, Button, Card, DataTable, EmptyState, ErrorState, Field, FormError, Input, PageHeader, Select, Skeleton, useLoad } from '../components/ui';
import { useSession } from '../session';
import { FilterBar, useFilters } from './dashboard';

interface Column { key: string; label: string; type: 'text' | 'money' | 'date' | 'int' | 'datetime' }
interface Reconciliation {
  opening_principal: string;
  disbursed: string;
  disbursement_reversals: string;
  principal_collected: string;
  principal_reversed: string;
  waived: string;
  written_off: string;
  closing_principal: string;
  ledger_closing_principal: string;
  difference: string;
  matches: boolean;
}
interface Report {
  code: ReportCode;
  title: string;
  as_of: string;
  range: { from: string; to: string };
  columns: Column[];
  rows: Record<string, string | number | null>[];
  row_count: number;
  totals: Record<string, string | number>;
  total_labels: Record<string, string>;
  reconciliation: Reconciliation | null;
  notes: string[];
}
interface Job { id: string; status: 'queued' | 'ready' | 'failed'; download_url?: string; error?: string; final: boolean }

const DESCRIPTIONS: Record<ReportCode, string> = {
  daily_collection: 'Every payment and reversal in the range, with the dues of the end date.',
  active_loan: 'Each loan with what was paid and what is outstanding at the end date.',
  disbursement: 'Disbursements and their reversals in the range.',
  overdue: 'Loans with an instalment unpaid after its due date, as of today, by ageing band.',
  sales: 'Applications created in the range and what became of them.',
  financial_summary: 'Opening, additions, reductions and closing per component, from the ledger.',
  expenses: 'Money spent, by date, branch, category, person and mode. Opens the Expenses page, which has its own filters and export.',
};

export function ReportsPage() {
  const { code } = useParams();
  return code ? <ReportPage code={code} /> : <ReportList />;
}

/** The reports of the pages a person may open; the money of the whole company needs all customers. */
const allowed = (can: (...p: string[]) => boolean, seesAll: boolean) => REPORT_CODES.filter((c) => can(REPORT_NEEDS[c]) && (seesAll || c !== 'financial_summary'));

function ReportList() {
  const { can, session } = useSession();
  const ownOnly = session?.sees_all === false;
  return (
    <>
      <PageHeader title="Reports" crumbs={['Reports']}>Run a report on screen, then export it as PDF or Excel. Reports marked &ldquo;checked&rdquo; rebuild principal and compare it with the ledger.</PageHeader>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {allowed(can, !ownOnly).map((c) => (
          <Link key={c} to={c === 'expenses' ? '/expenses' : `/reports/${c}`} className="block rounded-card border border-line bg-surface shadow-card p-3 hover:border-primary">
            <span className="block font-semibold">{REPORT_TITLES[c]}</span>
            <span className="block text-sm text-muted">{DESCRIPTIONS[c]}</span>
            {RECONCILED_REPORTS.includes(c) && <span className="mt-1 inline-block rounded bg-primary/10 px-2 text-xs text-primary">checked against the ledger</span>}
          </Link>
        ))}
      </div>
    </>
  );
}

const cell = (c: Column, v: string | number | null | undefined) => {
  if (v === null || v === undefined || v === '') return '—';
  if (c.type === 'money') return <span className="tabular" title={`₹${v}`}>{rupees(v)}</span>;
  if (c.type === 'int') return <span className="tabular">{v}</span>;
  return String(v).replace(/_/g, ' ');
};

function ReportPage({ code }: { code: string }) {
  const { session } = useSession();
  const ownOnly = session?.sees_all === false;
  const { f, qs, set, params } = useFilters();
  const extra: Record<string, string> = {};
  for (const k of ['group_id', 'payment_mode', 'payment_status', 'pin_code']) {
    const v = params.get(k);
    if (v) extra[k] = v;
  }
  const all = new URLSearchParams({ ...f, ...extra }).toString();
  const r = useLoad(() => api<{ data: Report }>('GET', `/reports/${code}?${all}`).then((x) => x.data), [code, all]);
  const title = REPORT_TITLES[code as ReportCode] ?? 'Report';
  return (
    <>
      <PageHeader title={title} crumbs={['Reports', title]} actions={<Link className="text-sm text-primary underline" to="/reports">All reports</Link>}>
        {DESCRIPTIONS[code as ReportCode]}
      </PageHeader>
      <FilterBar
        f={f}
        set={set}
        admin={!ownOnly}
        extra={
          <>
            {code === 'daily_collection' && (
              <>
                <Field label="Mode">
                  <Select value={extra.payment_mode ?? ''} onChange={(e) => set('payment_mode', e.target.value)}>
                    <option value="">All modes</option>
                    {['cash', 'upi', 'bank_transfer', 'other'].map((m) => <option key={m} value={m}>{m.replace('_', ' ')}</option>)}
                  </Select>
                </Field>
                <Field label="Payment status">
                  <Select value={extra.payment_status ?? ''} onChange={(e) => set('payment_status', e.target.value)}>
                    <option value="">All</option>
                    {['posted', 'pending_confirmation', 'reversed'].map((m) => <option key={m} value={m}>{m.replace('_', ' ')}</option>)}
                  </Select>
                </Field>
              </>
            )}
            <Field label="PIN code"><Input inputMode="numeric" maxLength={6} value={extra.pin_code ?? ''} onChange={(e) => { const v = e.target.value.replace(/\D/g, ''); if (v.length === 0 || v.length === 6) set('pin_code', v); }} /></Field>
          </>
        }
      />
      {r.loading && !r.data ? <Skeleton /> : r.error ? <ErrorState error={r.error} onRetry={r.reload} /> : r.data && <ReportBody report={r.data} filters={{ ...f, ...extra }} />}
    </>
  );
}

function ReportBody({ report, filters }: { report: Report; filters: Record<string, string> }) {
  const rc = report.reconciliation;
  return (
    <>
      {rc && !rc.matches && (
        <div role="alert" className="mb-3 rounded-card border-2 border-danger bg-danger/10 p-3 text-danger">
          <b>Does not reconcile.</b> The principal rebuilt from disbursements and payments differs from the ledger by <b className="tabular">₹{rc.difference}</b>. A final export is refused until the records are corrected; a draft export is marked DRAFT.
        </div>
      )}
      <p className="mb-2 text-sm text-muted">{fmtDate(report.range.from)} to {fmtDate(report.range.to)} · {counted(report.row_count, 'row')}{report.rows.length < report.row_count ? `, the first ${report.rows.length} shown; exports hold every row` : ''}</p>
      <div className="mb-3 grid gap-3 lg:grid-cols-[1fr_20rem]">
        <Card className="p-3">
          <h2 className="mb-2 font-semibold">Totals</h2>
          <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
            {Object.entries(report.total_labels).map(([k, label]) => (
              <div key={k} className="contents">
                <dt>{label}</dt>
                <dd className="text-right font-semibold tabular" title={typeof report.totals[k] === 'string' ? `₹${report.totals[k]}` : undefined}>{typeof report.totals[k] === 'number' ? report.totals[k] : rupees(report.totals[k])}</dd>
              </div>
            ))}
          </dl>
        </Card>
        <Exports report={report} filters={filters} />
      </div>
      {rc && (
        <Card className={`mb-3 p-3 ${rc.matches ? '' : 'border-2 border-danger'}`}>
          <h2 className="mb-2 font-semibold">Principal check</h2>
          <dl className="grid max-w-lg grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm tabular">
            <dt>Opening principal</dt><dd className="text-right">{rupees(rc.opening_principal)}</dd>
            <dt>+ Disbursed</dt><dd className="text-right">{rupees(rc.disbursed)}</dd>
            <dt>− Disbursement reversals</dt><dd className="text-right">{rupees(rc.disbursement_reversals)}</dd>
            <dt>− Principal collected</dt><dd className="text-right">{rupees(rc.principal_collected)}</dd>
            <dt>+ Principal reversed</dt><dd className="text-right">{rupees(rc.principal_reversed)}</dd>
            <dt>− Waived · − Written off</dt><dd className="text-right">{rupees(rc.waived)} · {rupees(rc.written_off)}</dd>
            <dt className="font-semibold">= Closing principal</dt><dd className="text-right font-semibold">{rupees(rc.closing_principal)}</dd>
            <dt>Ledger balance at {fmtDate(report.range.to)}</dt><dd className="text-right">{rupees(rc.ledger_closing_principal)}</dd>
            <dt className="font-semibold">Difference</dt>
            <dd className={`text-right font-semibold ${rc.matches ? 'text-success' : 'text-danger'}`}>₹{rc.difference} {rc.matches ? 'reconciles' : 'does not reconcile'}</dd>
          </dl>
        </Card>
      )}
      <DataTable
        rows={report.rows}
        rowKey={(x) => report.columns.map((c) => x[c.key]).join('|')}
        empty={<EmptyState title="Nothing in this range">Widen the dates or clear a filter.</EmptyState>}
        columns={report.columns.map((c) => ({ key: c.key, label: c.label, align: c.type === 'money' || c.type === 'int' ? ('right' as const) : undefined, render: (x: Report['rows'][number]) => cell(c, x[c.key]) }))}
      />
      {report.notes.map((n) => <p key={n} className="mt-2 text-xs text-muted">{n}</p>)}
    </>
  );
}

/** §22.4: exports are built after the request; the page asks for the result until it is ready. */
export function Exports({ report, filters }: { report: Pick<Report, 'code' | 'range' | 'reconciliation'>; filters: Record<string, string> }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const broken = report.reconciliation && !report.reconciliation.matches;
  const run = async (format: 'pdf' | 'xlsx', final: boolean) => {
    const key = `${format}-${final}`;
    setBusy(key);
    setError(null);
    setStatus('Preparing the file…');
    try {
      const q = await api<{ data: { job_id: string } }>('POST', `/reports/${report.code}/export`, { format, final, filters });
      let job: Job;
      for (let i = 0; ; i++) {
        job = (await api<{ data: Job }>('GET', `/jobs/${q.data.job_id}`)).data;
        if (job.status !== 'queued') break;
        if (i === 20) setStatus('The PDF service is slow or down; the file will be made when it is back. You can leave this page and check later.');
        if (i > 200) throw new ApiError({ code: 'export_pending', title: 'The export is still waiting. Try again later.', status: 0 });
        await new Promise((ok) => setTimeout(ok, 1500));
      }
      if (job.status === 'failed') throw new ApiError({ code: 'export_failed', title: `The export failed: ${job.error}`, status: 0 });
      const url = await openDownload(job.download_url!);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${report.code}_${report.range.from}_${report.range.to}${final ? '' : '_DRAFT'}.${format}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setStatus(`Downloaded ${a.download}.`);
    } catch (e) {
      setError(toApiError(e));
      setStatus(null);
    } finally {
      setBusy(null);
    }
  };
  return (
    <Card className="p-3">
      <h2 className="mb-2 font-semibold">Export</h2>
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" busy={busy === 'pdf-true'} disabled={!!busy || !!broken} onClick={() => run('pdf', true)}>PDF</Button>
        <Button busy={busy === 'xlsx-true'} disabled={!!busy || !!broken} onClick={() => run('xlsx', true)}>Excel</Button>
      </div>
      {broken && (
        <div className="mt-2 flex flex-wrap gap-2">
          <Button variant="ghost" busy={busy === 'pdf-false'} disabled={!!busy} onClick={() => run('pdf', false)}>Draft PDF</Button>
          <Button variant="ghost" busy={busy === 'xlsx-false'} disabled={!!busy} onClick={() => run('xlsx', false)}>Draft Excel</Button>
        </div>
      )}
      <p className="mt-2 text-xs text-muted">{broken ? 'Final exports are blocked while the report does not reconcile.' : report.code === 'expenses' && !filters.expense_status ? 'Only counted entries are exported. Choose a status to export others.' : 'Every row is exported, with the filters and who made it.'}</p>
      {status && <p className="mt-1 text-sm" role="status">{status}</p>}
      <FormError error={error} />
    </Card>
  );
}
