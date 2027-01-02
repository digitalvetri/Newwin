import { payments, payWay } from '@newwin/contracts';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { api, openFile, type List } from '../api';
import { DummyLabel, istToday, rupees, Tabs, toApiError } from '../components/loan-ui';
import { Card, DataTable, EmptyState, ErrorState, fmtDate, fmtDateTime, Input, PageHeader, Select, Skeleton, StatusBadge, useLoad } from '../components/ui';
import { openPlace } from '../components/phone-app';
import { useSession } from '../session';
import { ApplicationForms, LoanCard } from '../components/customer-forms';
import { WAYS } from './payouts';

const LOAN_TONE: Record<string, 'grey' | 'blue' | 'green' | 'amber' | 'red'> = { sanctioned: 'blue', active: 'green', closed: 'grey', cancelled: 'grey', written_off: 'red' };
const LOAN_WORD: Record<string, string> = { sanctioned: 'Approved, to pay', active: 'Running', closed: 'Closed', cancelled: 'Cancelled', written_off: 'Written off' };
const LoanStatus = ({ status }: { status: string }) => <StatusBadge status={LOAN_WORD[status] ?? status} tone={LOAN_TONE[status]} />;

export function EvidenceLink({ fileId, label = 'Open evidence', purpose = 'Disbursement evidence' }: { fileId: string; label?: string; purpose?: string }) {
  const [err, setErr] = useState<string | null>(null);
  return (
    <p>
      <button className="text-primary underline" onClick={async () => { const place = openPlace(); try { place.show(await openFile(fileId, purpose), label); } catch (e) { place.close(); setErr(toApiError(e).problem.title); } }}>{label}</button>
      {err && <span className="ml-2 text-danger">{err}</span>}
    </p>
  );
}

// ---------- Loans (§27.19, §27.21) ----------

interface LoanRow { id: string; loan_no: string; loan_type: string; status: string; sanctioned_amount: string; disbursed_amount: string | null; sanctioned_at: string; activated_at: string | null; customer_id: string; customer_code: string; full_name: string; group_name: string | null; principal_outstanding: string; interest_due_unpaid: string; disbursement_status: string | null }

export function LoansPage() {
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const l = useLoad(() => api<List<LoanRow>>('GET', `/loans?limit=100${status ? `&status=${status}` : ''}${q ? `&q=${encodeURIComponent(q)}` : ''}`), [status, q]);
  return (
    <>
      <PageHeader title="Loans" crumbs={['Loans']} />
      <div className="mb-3 grid gap-2 md:grid-cols-[1fr_200px]">
        <Input placeholder="Search loan number, name or customer code" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search loans" />
        <Select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Loan status">
          <option value="">All statuses</option>
          {Object.entries(LOAN_WORD).map(([k, w]) => <option key={k} value={k}>{w}</option>)}
        </Select>
      </div>
      {l.loading ? <Skeleton /> : l.error ? <ErrorState error={l.error} onRetry={l.reload} /> : (
        <DataTable
          rows={l.data?.data ?? []}
          rowKey={(r) => r.id}
          empty={<EmptyState title="No loans">A loan shows here when the Admin approves it.</EmptyState>}
          columns={[
            { key: 'no', label: 'Loan', render: (r) => <Link className="font-mono text-primary underline" to={`/disbursement/loans/${r.id}`}>{r.loan_no}</Link> },
            { key: 'who', label: 'Borrower', render: (r) => <>{r.full_name} <span className="font-mono text-xs text-muted">{r.customer_code}</span></> },
            { key: 'group', label: 'Group', render: (r) => r.group_name ?? '—' },
            { key: 'amt', label: 'Loan amount', align: 'right', render: (r) => rupees(r.sanctioned_amount) },
            { key: 'out', label: 'Principal outstanding', align: 'right', render: (r) => rupees(r.principal_outstanding) },
            { key: 'status', label: 'Status', render: (r) => <LoanStatus status={r.status} /> },
          ]}
        />
      )}
    </>
  );
}

/** The terms frozen when the loan was approved. A loan without them opens and says so (F-01). */
interface Terms { policy_code: string; policy_version: number; method: string; annual_rate_pct: string; periods_per_year: number; tenure_weeks: number; processing_fee: string; document_charge: string; effective_annual_rate_pct: string; rounding_unit: string; rounding_mode: string; holiday_rule: string; prepayment_rule: unknown }
type LoanTerms = ({ terms_missing: false } & Terms) | ({ terms_missing: true } & { [K in keyof Terms]: null });

export type LoanDetail = LoanTerms & {
  id: string; loan_no: string; loan_type: string; status: string; sanctioned_amount: string; disbursed_amount: string | null; sanctioned_at: string; activated_at: string | null; application_id: string; application_no: string; product_name: string;
  customer_id: string; customer_code: string; full_name: string; group_name: string | null; is_dummy_policy: boolean;
  balances: { principal_outstanding: string; interest_due_unpaid: string; fees_due_unpaid: string; penalty_due_unpaid: string; advance_held: string };
  next_due: { instalment_no: number; due_date: string; amount: string } | null;
  closure: { closure_type: string; closed_at: string; certificate: { id: string; document_no: string; status: string; file_id: string | null; error_message: string | null } | null; reason: string | null } | null;
};

const LOAN_TABS = [
  { key: 'schedule', label: 'Payments' },
  { key: 'ledger', label: 'Ledger' },
  { key: 'documents', label: 'Forms' },
  { key: 'disbursement', label: 'Payout' },
] as const;
type LoanTab = (typeof LOAN_TABS)[number]['key'];

export function LoanDetailPage() {
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const { can } = useSession();
  const l = useLoad(() => api<{ data: LoanDetail }>('GET', `/loans/${id}`).then((r) => r.data), [id]);
  if (l.loading && !l.data) return <Skeleton />;
  if (l.error) return <ErrorState error={l.error} onRetry={l.reload} />;
  const x = l.data!;
  // An approved loan that is not paid yet has only one thing to do: pay it.
  const tab = (params.get('tab') as LoanTab | null) ?? (x.status === 'sanctioned' && can('disbursement.read') ? 'disbursement' : 'schedule');
  return (
    <>
      <PageHeader title={`Loan ${x.loan_no}`} crumbs={['Loans', x.loan_no]} actions={<a className="min-h-11 rounded-[8px] bg-primary px-4 py-2 text-sm font-medium text-white" href={`/api/v1/loans/${x.id}/documents/loan-card.pdf`} target="_blank" rel="noreferrer">Download loan card</a>}>
        <LoanStatus status={x.status} /> · <Link className="text-primary underline" to={`/customers/${x.customer_id}`}>{x.full_name}</Link> <span className="font-mono text-xs">{x.customer_code}</span>{x.group_name && ` · ${x.group_name}`} · {x.product_name} · application {x.application_no}
      </PageHeader>
      <div className="mb-4 grid gap-3 md:grid-cols-4">
        <Stat label="Loan amount" value={rupees(x.sanctioned_amount)} />
        <Stat label="Principal outstanding" value={rupees(x.balances.principal_outstanding)} />
        <Stat label="Interest due, unpaid" value={rupees(x.balances.interest_due_unpaid)} />
        <Stat label={x.next_due && x.next_due.due_date < istToday() ? 'Late, oldest unpaid' : 'Next due'} value={x.next_due ? `${rupees(x.next_due.amount)} on ${fmtDate(x.next_due.due_date)}` : '—'} />
      </div>
      {x.closure && <ClosureCard c={x.closure} onReload={l.reload} />}
      {x.terms_missing ? (
        <Card className="mb-4 border-warning/40">
          <p role="alert" className="font-semibold text-warning">This loan has no approved terms</p>
          <p className="mt-1 text-sm">The interest rate and number of payments were never approved for it, so it cannot be paid and has no schedule. An admin must approve a new application for this customer.</p>
        </Card>
      ) : (
        <Card className="mb-4">
          <p className="text-sm">
{Number(x.annual_rate_pct)}% a year, {x.method}. {payments(x.tenure_weeks, payWay(x.periods_per_year))}. Processing charge {rupees(x.processing_fee)}, document charge {rupees(x.document_charge)}. Yearly cost {Number(x.effective_annual_rate_pct).toFixed(2)}%. {x.is_dummy_policy && <DummyLabel />}
          </p>
          <p className="mt-1 text-xs text-muted">These terms were fixed when the loan was approved ({x.policy_code} version {x.policy_version}). They never change.</p>
        </Card>
      )}
      <Tabs label="Loan sections" tabs={LOAN_TABS.filter((t) => t.key !== 'disbursement' || can('disbursement.read'))} value={tab} onChange={(t) => setParams({ tab: t })} />
      {tab === 'schedule' && (x.status === 'sanctioned' || x.status === 'cancelled' ? <EmptyState title="Not paid yet">The payments are listed here after the money is given.</EmptyState> : <LoanCard loanId={x.id} />)}
      {tab === 'ledger' && <LedgerTab loanId={x.id} />}
      {tab === 'documents' && <Card><ApplicationForms applicationId={x.application_id} customerId={x.customer_id} /></Card>}
      {tab === 'disbursement' && <PayoutTab loan={x} />}
    </>
  );
}

/** §18.7: a closed loan shows how it closed, the zero balance, and its no-dues certificate. */
function ClosureCard({ c, onReload }: { c: NonNullable<LoanDetail['closure']>; onReload: () => void }) {
  const cert = c.certificate;
  // A queued certificate renders in the background; look again shortly.
  useEffect(() => {
    if (cert?.status !== 'queued') return;
    const t = setTimeout(onReload, 2000);
    return () => clearTimeout(t);
  }, [cert?.status]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Card className="mb-4">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <StatusBadge status={`Closed · ${c.closure_type}`} tone="green" />
        <span>Closed on {fmtDateTime(c.closed_at)}</span>
        <span>Balance <span className="tabular font-semibold">{rupees('0.00')}</span></span>
        {cert?.status === 'ready' && cert.file_id && <EvidenceLink fileId={cert.file_id} label="No-dues certificate" purpose="No-dues certificate" />}
        {cert && cert.status !== 'ready' && <span className="text-muted">No-dues certificate {cert.document_no}: {cert.status}{cert.error_message ? ` (${cert.error_message})` : ''}</span>}
        {!cert && c.reason && <span role="alert" className="text-warning">{c.reason}</span>}
      </div>
    </Card>
  );
}

const Stat = ({ label, value }: { label: string; value: string }) => (
  <div className="rounded-card border border-line bg-surface shadow-card p-3">
    <p className="text-xs text-muted">{label}</p>
    <p className="tabular text-lg font-semibold">{value}</p>
  </div>
);

interface LedgerRow { id: string; entry_type: string; component: string; debit: string; credit: string; value_date: string; narration: string; posted_at: string; posted_by: string; principal_balance: string }
function LedgerTab({ loanId }: { loanId: string }) {
  const l = useLoad(() => api<List<LedgerRow>>('GET', `/loans/${loanId}/ledger?limit=100`), [loanId]);
  if (l.loading) return <Skeleton />;
  if (l.error) return <ErrorState error={l.error} onRetry={l.reload} />;
  return (
    <DataTable
      rows={l.data?.data ?? []}
      rowKey={(r) => r.id}
      empty={<EmptyState title="No entries">Nothing is posted until money moves: the first entry is the payout.</EmptyState>}
      columns={[
        { key: 'date', label: 'Value date', render: (r) => fmtDate(r.value_date) },
        { key: 'type', label: 'Entry', render: (r) => <span className="capitalize">{r.entry_type.replace(/_/g, ' ')} · {r.component}</span> },
        { key: 'dr', label: 'Debit', align: 'right', render: (r) => (Number(r.debit) ? rupees(r.debit) : '') },
        { key: 'cr', label: 'Credit', align: 'right', render: (r) => (Number(r.credit) ? rupees(r.credit) : '') },
        { key: 'bal', label: 'Principal balance', align: 'right', render: (r) => rupees(r.principal_balance) },
        { key: 'n', label: 'Narration', render: (r) => <>{r.narration}<span className="block text-xs text-muted">{r.posted_by} · {fmtDateTime(r.posted_at)}</span></> },
      ]}
    />
  );
}

interface PayoutRow { id: string; disbursement_no: string; status: string; net_amount: string; payment_method: string; reference: string | null; disbursed_on: string | null; given_by?: string | null }
const PAYOUT: Record<string, { text: string; tone: 'grey' | 'green' | 'amber' | 'red' }> = { pending: { text: 'To pay', tone: 'amber' }, processing: { text: 'To pay', tone: 'amber' }, successful: { text: 'Paid', tone: 'green' }, failed: { text: 'Did not go through', tone: 'red' }, reversed: { text: 'Cancelled', tone: 'grey' } };

/** Every payout of this loan; cancelled ones stay with a line through them. */
function PayoutTab({ loan }: { loan: LoanDetail }) {
  const list = useLoad(() => api<List<PayoutRow>>('GET', `/disbursements?loan_id=${loan.id}&limit=50`), [loan.id]);
  if (list.error) return <ErrorState error={list.error} onRetry={list.reload} />;
  if (!list.data) return <Skeleton rows={2} />;
  const cut = (r: PayoutRow, v: ReactNode) => (r.status === 'reversed' ? <s className="text-muted">{v}</s> : v);
  return (
    <>
      <DataTable
        rows={list.data.data}
        rowKey={(r) => r.id}
        empty={loan.terms_missing ? <EmptyState title="This loan cannot be paid">It has no approved terms.</EmptyState> : <EmptyState title="Not paid yet">{loan.status === 'sanctioned' ? 'The Branch Credit Manager gives the money.' : 'No money was given on this loan.'}</EmptyState>}
        columns={[
          { key: 'no', label: 'Payout', render: (r) => cut(r, <span className="font-mono">{r.disbursement_no}</span>) },
          { key: 'net', label: 'Amount', align: 'right', render: (r) => cut(r, rupees(r.net_amount)) },
          { key: 'how', label: 'How', render: (r) => cut(r, <>{WAYS[r.payment_method] ?? r.payment_method}{r.reference && <span className="block font-mono text-xs">{r.reference}</span>}</>) },
          { key: 'by', label: 'Given by', render: (r) => r.given_by ?? '—' },
          { key: 'on', label: 'Paid on', render: (r) => fmtDate(r.disbursed_on) },
          { key: 'status', label: 'Status', render: (r) => <StatusBadge status={PAYOUT[r.status]?.text ?? r.status} tone={PAYOUT[r.status]?.tone} /> },
        ]}
      />
      <Link className="mt-3 inline-flex min-h-11 items-center text-sm text-primary underline" to={`/disbursement/applications/${loan.application_id}`}>Open in Disbursement</Link>
    </>
  );
}
