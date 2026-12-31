import { counted, DAILY_EMAIL_REPORTS, RECONCILED_REPORTS, REPORT_CODES, REPORT_GROUPS, REPORTS, reportAllowed, rupees, type ReportCode, type ReportResult, type ReportRow } from '@newwin/contracts';
import { useEffect, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { api, ApiError, openDownload } from '../api';
import { toApiError } from '../components/loan-ui';
import { ReportChart } from '../components/report-chart';
import { periodDates, ReportFilters } from '../components/report-filters';
import { ReportTable, type Sort } from '../components/report-table';
import { Button, Card, cx, EmptyState, ErrorState, Field, fmtDate, FormError, Input, PageHeader, Skeleton, useLoad } from '../components/ui';
import { useSession } from '../session';

interface Job { id: string; status: 'queued' | 'ready' | 'failed'; download_url?: string; error?: string; final: boolean }

export function ReportsPage() {
  const { code } = useParams();
  const { can, session } = useSession();
  if (!code) return <ReportList />;
  if (!Object.hasOwn(REPORTS, code)) return <EmptyState title="There is no such report" action={<Link className="text-primary underline" to="/reports">All reports</Link>} />;
  const c = code as ReportCode;
  if (!reportAllowed(c, { has: can, seesAll: session?.sees_all !== false })) return <EmptyState title="You do not have access to this report" action={<Link className="text-primary underline" to="/reports">All reports</Link>} />;
  return <ReportPage key={c} code={c} />;
}

/** What a person used last and which columns they hid, on this device only. A browser that refuses to keep it just forgets. */
interface Kept { last: ReportCode[]; hidden: Partial<Record<ReportCode, string[]>> }
const keptKey = (user: string | undefined) => `newwin.reports.${user ?? ''}`;
function readKept(user: string | undefined): Kept {
  try {
    const k = JSON.parse(localStorage.getItem(keptKey(user)) ?? '{}') as Partial<Kept>;
    return { last: (Array.isArray(k.last) ? k.last : []).filter((c) => Object.hasOwn(REPORTS, c)), hidden: k.hidden && typeof k.hidden === 'object' ? k.hidden : {} };
  } catch {
    return { last: [], hidden: {} };
  }
}
function keep(user: string | undefined, change: (k: Kept) => Kept) {
  try {
    localStorage.setItem(keptKey(user), JSON.stringify(change(readKept(user))));
  } catch {
    // Not kept: the page works the same without it.
  }
}

function ReportList() {
  const { can, session } = useSession();
  const [q, setQ] = useState('');
  const mine = REPORT_CODES.filter((c) => reportAllowed(c, { has: can, seesAll: session?.sees_all !== false }));
  const words = q.trim().toLowerCase().split(/\s+/);
  const found = mine.filter((c) => words.every((w) => `${REPORTS[c].title} ${REPORTS[c].about} ${REPORTS[c].group}`.toLowerCase().includes(w)));
  const last = readKept(session?.user_id).last.filter((c) => mine.includes(c)).slice(0, 3);
  const cards = (title: string, codes: readonly ReportCode[]) => codes.length > 0 && (
    <section key={title} aria-label={title} className="mb-6">
      <h2 className="mb-2 text-base font-semibold">{title}</h2>
      <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {codes.map((c) => (
          <li key={c}>
            <Link to={c === 'expenses' ? '/expenses' : `/reports/${c}`} className="block h-full rounded-card border border-line bg-surface p-4 shadow-card transition-colors hover:border-primary">
              <span className="block font-semibold text-primary">{REPORTS[c].title}</span>
              <span className="mt-1 block text-sm text-muted">{REPORTS[c].about}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
  return (
    <>
      <PageHeader title="Reports">Choose a report. Each one can be downloaded as PDF or Excel.</PageHeader>
      <div className="mb-6 max-w-md"><Field label="Search a report"><Input type="search" value={q} placeholder="Such as savings or late" onChange={(e) => setQ(e.target.value)} /></Field></div>
      {!q.trim() && cards('Used last', last)}
      {found.length === 0 ? <EmptyState title="No report found">Try another word.</EmptyState> : REPORT_GROUPS.map((g) => cards(g, found.filter((c) => REPORTS[c].group === g)))}
    </>
  );
}

const PART = 100;
/** Filters that only a link from another page sets. */
const FROM_LINK = ['loan_status', 'payment_status', 'pin_code'];

function ReportPage({ code }: { code: ReportCode }) {
  const { session } = useSession();
  const user = session?.user_id;
  const info = REPORTS[code];
  const [params, setParams] = useSearchParams();
  // A link with only one date means that one day.
  const day = params.get('from') ?? params.get('to');
  const f: Record<string, string> = info.period ? (day ? { from: day, to: day } : periodDates(info.period)) : {};
  for (const k of [...(info.period ? ['from', 'to'] : []), ...info.filters, ...FROM_LINK]) {
    const v = params.get(k);
    if (v) f[k] = v;
  }
  const set = (change: Record<string, string>) => {
    const next = new URLSearchParams(info.period ? { from: f.from!, to: f.to! } : {});
    for (const [k, v] of [...params, ...Object.entries(change)]) { if (v) next.set(k, v); else next.delete(k); }
    setParams(next, { replace: true });
  };
  const chosen = Object.keys(f).filter((k) => k !== 'from' && k !== 'to').length;

  const [sort, setSort] = useState<Sort | null>(null);
  const qs = new URLSearchParams({ ...f, ...(sort ? { sort: sort.key, dir: sort.dir } : {}), limit: String(PART) }).toString();
  const r = useLoad(() => api<{ data: ReportResult }>('GET', `/reports/${code}?${qs}`).then((x) => ({ qs, report: x.data })), [code, qs]);
  // The rows after the first part. They belong to one question; another filter or order starts again.
  const [next, setNext] = useState<{ qs: string; rows: ReportRow[]; busy: boolean; error: ApiError | null }>({ qs: '', rows: [], busy: false, error: null });
  const now = useRef(qs);
  useEffect(() => { now.current = qs; }, [qs]);
  const added = r.data && next.qs === r.data.qs ? next : { qs, rows: [], busy: false, error: null };
  const rows = r.data ? [...r.data.report.rows, ...added.rows] : [];
  const more = async () => {
    setNext({ ...added, qs, busy: true, error: null });
    try {
      const x = await api<{ data: ReportResult }>('GET', `/reports/${code}?${qs}&offset=${rows.length}`);
      if (now.current === qs) setNext({ qs, rows: [...added.rows, ...x.data.rows], busy: false, error: null });
    } catch (e) {
      if (now.current === qs) setNext({ ...added, qs, busy: false, error: toApiError(e) });
    }
  };

  const [hidden, setHidden] = useState<string[]>(() => readKept(user).hidden[code] ?? []);
  const hide = (keys: string[]) => { setHidden(keys); keep(user, (k) => ({ ...k, hidden: { ...k.hidden, [code]: keys } })); };
  useEffect(() => keep(user, (k) => ({ ...k, last: [code, ...k.last.filter((c) => c !== code)].slice(0, 6) })), [user, code]);

  const report = r.data?.report;
  const shown = report?.columns.filter((c) => !hidden.includes(c.key)) ?? [];
  return (
    <>
      <PageHeader title={info.title} crumbs={['Reports', info.group]} actions={<Link className="inline-flex min-h-11 items-center text-sm text-primary underline" to="/reports">All reports</Link>}>{info.about}</PageHeader>
      <ReportFilters code={code} f={f} set={set} />
      {r.error ? <ErrorState error={r.error} onRetry={() => void r.reload()} /> : !report ? <Skeleton rows={8} /> : (
        <>
          <Broken report={report} />
          <p className="mb-3 text-sm text-muted">
            {info.period ? (report.range.from === report.range.to ? fmtDate(report.range.from) : `${fmtDate(report.range.from)} to ${fmtDate(report.range.to)}`) : `As of today, ${fmtDate(report.as_of)}`} · {counted(report.row_count, 'row')}
            {FROM_LINK.some((k) => f[k]) && <> · {report.filter_words.filter(([k]) => ['Loan status', 'Payment status', 'PIN code'].includes(k)).map(([k, v]) => `${k}: ${v}`).join(', ')}</>}
            {chosen > 0 && <button type="button" className="ml-2 min-h-11 text-primary underline" onClick={() => setParams(new URLSearchParams(info.period ? { from: f.from!, to: f.to! } : {}), { replace: true })}>Clear the filters</button>}
          </p>
          <ul aria-label="Main figures" className={cx('mb-4 grid grid-cols-2 gap-2 lg:gap-3', { 1: 'lg:grid-cols-1', 2: 'lg:grid-cols-2', 3: 'lg:grid-cols-3', 5: 'lg:grid-cols-5' }[report.figures.length] ?? 'lg:grid-cols-4')}>
            {report.figures.map((x, i) => (
              <li key={x.label} className={cx('rounded-card border border-line bg-surface p-3 shadow-card md:p-4', i === report.figures.length - 1 && i % 2 === 0 && 'col-span-2 lg:col-span-1')}>
                <span className="block text-sm text-muted">{x.label}</span>
                <span className="tabular mt-1 block text-xl font-semibold xl:text-2xl">{x.type === 'money' ? rupees(x.value) : x.value}</span>
              </li>
            ))}
          </ul>
          {report.chart && report.row_count > 0 && <ReportChart chart={report.chart} />}
          {report.row_count > 0 && <div className="mb-3"><Exports report={report} filters={f} /></div>}
          {report.row_count === 0 ? (
            <EmptyState title="Nothing to show">{info.period ? 'Choose other dates' : 'There is nothing in this report today'}{chosen > 0 ? ', or clear a filter.' : '.'}</EmptyState>
          ) : (
            <>
              <ColumnPicker report={report} hidden={hidden} onChange={hide} />
              <ReportTable
                report={report}
                columns={shown}
                rows={rows}
                sort={sort}
                onSort={setSort}
                busy={r.loading}
                more={rows.length < report.row_count && (
                  <div className="mt-3 flex flex-wrap items-center gap-3 text-sm text-muted">
                    <Button busy={added.busy} disabled={r.loading} onClick={() => void more()}>Show more</Button>
                    <span>{rows.length} of {report.row_count} shown. The total is of all {report.row_count}.</span>
                    <FormError error={added.error} />
                  </div>
                )}
              />
            </>
          )}
          {report.notes.map((n) => <p key={n} className="mt-3 text-sm text-muted">{n}</p>)}
          <div className="mt-6 grid items-start gap-4 lg:grid-cols-2">
            {DAILY_EMAIL_REPORTS.includes(code) && session?.base_role === 'ADMIN' && <DailyEmail />}
            {Object.keys(report.total_labels).length > 0 && <Totals report={report} />}
            {RECONCILED_REPORTS.includes(code) && <PrincipalCheck report={report} />}
          </div>
        </>
      )}
    </>
  );
}

function ColumnPicker({ report, hidden, onChange }: { report: ReportResult; hidden: string[]; onChange: (keys: string[]) => void }) {
  const left = report.columns.filter((c) => !hidden.includes(c.key)).length;
  return (
    <details className="mb-3 rounded-card border border-line bg-surface shadow-card">
      <summary className="flex min-h-11 cursor-pointer items-center px-4 text-sm font-semibold">Columns{left < report.columns.length && <span className="ml-1 font-normal text-muted">({report.columns.length - left} hidden)</span>}</summary>
      <div className="flex flex-wrap gap-x-5 border-t border-line px-4 py-2">
        {report.columns.map((c) => {
          const on = !hidden.includes(c.key);
          return (
            <label key={c.key} className="flex min-h-11 items-center gap-2 text-sm">
              <input type="checkbox" className="size-5 accent-[var(--color-primary)]" checked={on} disabled={on && left === 1} onChange={() => onChange(on ? [...hidden, c.key] : hidden.filter((k) => k !== c.key))} />
              {c.label}
            </label>
          );
        })}
        {left < report.columns.length && <Button variant="ghost" onClick={() => onChange([])}>Show all</Button>}
      </div>
    </details>
  );
}

/** C-30: "Send every day" stays off until email sending is set up. Nothing is sent from here. */
function DailyEmail() {
  return (
    <Card>
      <div className="flex items-center justify-between gap-4">
        <h2 id="daily-email" className="text-base font-semibold">Send every day</h2>
        <button type="button" role="switch" aria-checked={false} aria-labelledby="daily-email" aria-describedby="daily-email-why" disabled className="flex h-11 w-16 cursor-not-allowed items-center rounded-full border border-line bg-line/60 px-1"><span className="size-8 rounded-full bg-surface shadow-card" /></button>
      </div>
      <p id="daily-email-why" className="mt-2 text-sm text-muted">This will send the report to the Admin&rsquo;s email each day. It is off and cannot be switched on yet, because email sending is not set up.</p>
    </Card>
  );
}

function Totals({ report }: { report: ReportResult }) {
  return (
    <Card>
      <h2 className="mb-3 text-base font-semibold">Totals</h2>
      <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
        {Object.entries(report.total_labels).map(([k, label]) => (
          <div key={k} className="contents"><dt>{label}</dt><dd className="tabular text-right font-semibold">{typeof report.totals[k] === 'number' ? report.totals[k] : rupees(report.totals[k])}</dd></div>
        ))}
      </dl>
    </Card>
  );
}

function Broken({ report: { reconciliation: rc } }: { report: ReportResult }) {
  if (!rc || rc.matches) return null;
  return (
    <div role="alert" className="mb-4 rounded-card border-2 border-danger bg-danger/10 p-4 text-danger">
      <b>The principal does not match.</b> The principal worked out from payouts and payments differs from the loan accounts by <b className="tabular">{rupees(rc.difference)}</b>. Until the records are corrected only a draft can be downloaded.
    </div>
  );
}

function PrincipalCheck({ report: { reconciliation: rc, range } }: { report: ReportResult }) {
  if (!rc) return null;
  const lines: [string, string][] = [
    ['Principal at the start', rc.opening_principal], ['Loans given (added)', rc.disbursed], ['Loans taken back (less)', rc.disbursement_reversals], ['Principal collected (less)', rc.principal_collected],
    ['Principal of wrong entries (added)', rc.principal_reversed], ['Principal waived (less)', rc.waived], ['Principal written off (less)', rc.written_off], ['Principal at the end', rc.closing_principal], [`Principal in the loan accounts on ${fmtDate(range.to)}`, rc.ledger_closing_principal],
  ];
  return (
    <Card className={rc.matches ? '' : 'border-2 border-danger'}>
      <h2 className="mb-3 text-base font-semibold">Principal check</h2>
      <dl className="tabular grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
        {lines.map(([k, v]) => <div key={k} className="contents"><dt>{k}</dt><dd className="text-right">{rupees(v)}</dd></div>)}
        <dt className="font-semibold">Difference</dt>
        <dd className={cx('text-right font-semibold', rc.matches ? 'text-success' : 'text-danger')}>{rupees(rc.difference)}, {rc.matches ? 'it matches' : 'it does not match'}</dd>
      </dl>
    </Card>
  );
}

/** §22.4: files are made after the request; the page asks for the result until it is ready. */
export function Exports({ report, filters }: { report: Pick<ReportResult, 'code' | 'range' | 'reconciliation'>; filters: Record<string, string> }) {
  const { can } = useSession();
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
        if (i === 20) setStatus('This takes longer than usual. The file is made as soon as possible.');
        if (i > 200) throw new ApiError({ code: 'export_pending', title: 'The file is not ready yet. Try again later.', status: 0 });
        await new Promise((ok) => setTimeout(ok, 1500));
      }
      if (job.status === 'failed') throw new ApiError({ code: 'export_failed', title: `The file could not be made: ${job.error}`, status: 0 });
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
  if (!can('report.export')) return null;
  return (
    <Card>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-2 text-base font-semibold">Download</h2>
        <Button variant="primary" busy={busy === 'pdf-true'} disabled={!!busy || !!broken} onClick={() => run('pdf', true)}>PDF</Button>
        <Button busy={busy === 'xlsx-true'} disabled={!!busy || !!broken} onClick={() => run('xlsx', true)}>Excel</Button>
      </div>
      {broken && (
        <div className="mt-2 flex flex-wrap gap-2">
          <Button variant="ghost" busy={busy === 'pdf-false'} disabled={!!busy} onClick={() => run('pdf', false)}>Draft PDF</Button>
          <Button variant="ghost" busy={busy === 'xlsx-false'} disabled={!!busy} onClick={() => run('xlsx', false)}>Draft Excel</Button>
        </div>
      )}
      <p className="mt-2 text-xs text-muted">{broken ? 'Only a draft can be downloaded until the records are corrected.' : report.code === 'expenses' && !filters.expense_status ? 'Only counted entries are in the file. Choose a status to get the others.' : 'Every row is in the file, with the filters and who made it.'}</p>
      {status && <p className="mt-1 text-sm" role="status">{status}</p>}
      <FormError error={error} />
    </Card>
  );
}
