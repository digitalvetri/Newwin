import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { api, openFile, type List } from '../api';
import { addDays, DummyLabel, FilePick, istToday, rupees, Tabs, toApiError, useSensitive } from '../components/loan-ui';
import { Button, Card, DataTable, EmptyState, ErrorState, Field, fieldErrors, fmtDateTime, FormError, Input, PageHeader, Select, Skeleton, StatusBadge, useLoad } from '../components/ui';
import { useSession } from '../session';

const DISB_TONE: Record<string, 'grey' | 'blue' | 'green' | 'amber' | 'red'> = { pending: 'amber', processing: 'blue', successful: 'green', failed: 'red', reversed: 'grey' };
const LOAN_TONE: Record<string, 'grey' | 'blue' | 'green' | 'amber' | 'red'> = { sanctioned: 'blue', active: 'green', closed: 'grey', cancelled: 'grey', written_off: 'red' };
export const DisbStatus = ({ status }: { status: string }) => <StatusBadge status={status} tone={DISB_TONE[status]} />;
const LoanStatus = ({ status }: { status: string }) => <StatusBadge status={status} tone={LOAN_TONE[status]} />;

// ---------- Disbursements (§17, §27.20) ----------

interface DisbRow { id: string; disbursement_no?: string; status: string; loan_id: string; loan_no: string; full_name: string; customer_code?: string; group_name?: string | null; net_amount?: string; approved_amount?: string; payment_method?: string; disbursed_on: string | null; created_at?: string; attempts?: number; last_failure_reason?: string | null }

const TABS = [
  { key: 'ready', label: 'Ready to prepare' },
  { key: 'pending', label: 'Pending' },
  { key: 'processing', label: 'Processing' },
  { key: 'successful', label: 'Successful' },
  { key: 'failed', label: 'Failed' },
] as const;
type Tab = (typeof TABS)[number]['key'];

export function DisbursementsPage() {
  const { session } = useSession();
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') as Tab | null) ?? 'ready';
  if (session?.base_role === 'FIELD_AGENT') return <LoansPage />;
  return (
    <>
      <PageHeader title="Disbursements" crumbs={['Disbursement']} actions={<Link className="text-sm text-primary underline" to="/disbursement/reconciliation">Reconciliation</Link>}>
        Prepare → authorise (another admin) → record the bank’s answer with the UTR and evidence.
      </PageHeader>
      <Tabs label="Disbursement status" tabs={TABS} value={tab} onChange={(t) => setParams({ tab: t })} />
      {tab === 'ready' ? <ReadyLoans /> : <DisbList status={tab} />}
    </>
  );
}

function ReadyLoans() {
  const l = useLoad(() => api<List<LoanRow>>('GET', '/loans?status=sanctioned&limit=100'), []);
  if (l.loading) return <Skeleton />;
  if (l.error) return <ErrorState error={l.error} onRetry={l.reload} />;
  const rows = (l.data?.data ?? []).filter((r) => !r.disbursement_status || ['failed', 'reversed'].includes(r.disbursement_status));
  return (
    <DataTable
      rows={rows}
      rowKey={(r) => r.id}
      empty={<EmptyState title="Nothing to prepare">Sanctioned loans without a payment instruction appear here.</EmptyState>}
      columns={[
        { key: 'no', label: 'Loan', render: (r) => <Link className="font-mono text-primary underline" to={`/disbursement/loans/${r.id}?tab=disbursement`}>{r.loan_no}</Link> },
        { key: 'who', label: 'Borrower', render: (r) => <>{r.full_name} <span className="font-mono text-xs text-muted">{r.customer_code}</span></> },
        { key: 'group', label: 'Group', render: (r) => r.group_name ?? '—' },
        { key: 'amt', label: 'Sanctioned', align: 'right', render: (r) => rupees(r.sanctioned_amount) },
        { key: 'when', label: 'Sanctioned on', render: (r) => fmtDateTime(r.sanctioned_at) },
      ]}
    />
  );
}

function DisbList({ status }: { status: string }) {
  const l = useLoad(() => api<List<DisbRow>>('GET', `/disbursements?status=${status}&limit=100`), [status]);
  if (l.loading) return <Skeleton />;
  if (l.error) return <ErrorState error={l.error} onRetry={l.reload} />;
  return (
    <DataTable
      rows={l.data?.data ?? []}
      rowKey={(r) => r.id}
      empty={<EmptyState title="None">No disbursement has this status.</EmptyState>}
      columns={[
        { key: 'no', label: 'Instruction', render: (r) => <Link className="font-mono text-primary underline" to={`/disbursement/${r.id}`}>{r.disbursement_no}</Link> },
        { key: 'loan', label: 'Loan', render: (r) => <Link className="font-mono text-primary underline" to={`/disbursement/loans/${r.loan_id}`}>{r.loan_no}</Link> },
        { key: 'who', label: 'Borrower', render: (r) => r.full_name },
        { key: 'net', label: 'Net amount', align: 'right', render: (r) => rupees(r.net_amount) },
        { key: 'method', label: 'Method', render: (r) => r.payment_method?.replace('_', ' ') },
        { key: 'attempts', label: 'Attempts', align: 'right', render: (r) => r.attempts },
        { key: 'status', label: 'Status', render: (r) => <><DisbStatus status={r.status} />{r.last_failure_reason && r.status === 'failed' && <span className="block text-xs text-danger">{r.last_failure_reason}</span>}</> },
      ]}
    />
  );
}

interface Attempt { id: string; attempt_no: number; amount: string; result: string; transaction_reference: string | null; evidence_file_id: string | null; failure_reason: string | null; occurred_at: string; recorded_at: string; recorded_by: string }
interface DisbDetail extends Omit<DisbRow, "attempts"> {
  deductions: { type: string; amount: string }[]; beneficiary_name: string; prepared_by: string; prepared_by_name: string; authorised_by: string | null; authorised_by_name: string | null;
  sanctioned_by: string | null; bank_name: string | null; account_last4: string | null; ifsc: string | null; attempts: Attempt[];
}

export function DisbursementDetailPage() {
  const { id } = useParams();
  const { session } = useSession();
  const d = useLoad(() => api<{ data: DisbDetail }>('GET', `/disbursements/${id}`).then((r) => r.data), [id]);
  if (d.loading && !d.data) return <Skeleton />;
  if (d.error) return <ErrorState error={d.error} onRetry={d.reload} />;
  const x = d.data!;
  if (session?.base_role === 'FIELD_AGENT') {
    return (
      <>
        <PageHeader title={`Disbursement for ${x.loan_no}`} crumbs={['Loans', x.loan_no]} />
        <Card><p className="text-sm">{x.full_name}: <DisbStatus status={x.status} />{x.disbursed_on && ` on ${x.disbursed_on}`}</p></Card>
      </>
    );
  }
  const me = session?.user_id;
  return (
    <>
      <PageHeader title={`Disbursement ${x.disbursement_no}`} crumbs={['Disbursement', x.disbursement_no ?? '']}>
        <DisbStatus status={x.status} /> · loan <Link className="font-mono text-primary underline" to={`/disbursement/loans/${x.loan_id}`}>{x.loan_no}</Link> · {x.full_name}
      </PageHeader>
      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <h2 className="mb-2 font-semibold">Instruction</h2>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-muted">Sanctioned</dt><dd className="tabular">{rupees(x.approved_amount)}</dd>
            <dt className="text-muted">Deductions</dt><dd className="tabular">{x.deductions.length ? x.deductions.map((z) => `${z.type.replace('_', ' ')} ${rupees(z.amount)}`).join(', ') : 'None'}</dd>
            <dt className="text-muted">Net to pay</dt><dd className="tabular font-semibold">{rupees(x.net_amount)}</dd>
            <dt className="text-muted">Method</dt><dd className="capitalize">{x.payment_method?.replace('_', ' ')}{x.bank_name && ` · ${x.bank_name} ····${x.account_last4} · ${x.ifsc}`}</dd>
            <dt className="text-muted">Beneficiary</dt><dd>{x.beneficiary_name}</dd>
            <dt className="text-muted">Prepared by</dt><dd>{x.prepared_by_name}</dd>
            <dt className="text-muted">Authorised by</dt><dd>{x.authorised_by_name ?? '—'}</dd>
            <dt className="text-muted">Paid on</dt><dd>{x.disbursed_on ?? '—'}</dd>
          </dl>
        </Card>
        <Card>
          <h2 className="mb-2 font-semibold">Attempts</h2>
          {x.attempts.length === 0 ? <p className="text-sm text-muted">No attempt recorded yet.</p> : (
            <ol className="space-y-2 text-sm">
              {x.attempts.map((a) => (
                <li key={a.id} className="rounded-card border border-line p-2">
                  <p className="font-medium">#{a.attempt_no} · <DisbStatus status={a.result} /> · {rupees(a.amount)}</p>
                  <p className="text-muted">{fmtDateTime(a.occurred_at)} · recorded by {a.recorded_by}{a.transaction_reference ? ` · UTR ${a.transaction_reference}` : ''}</p>
                  {a.failure_reason && <p className="text-danger">{a.failure_reason}</p>}
                  {a.evidence_file_id && <EvidenceLink fileId={a.evidence_file_id} />}
                </li>
              ))}
            </ol>
          )}
        </Card>
      </div>
      <div className="mt-4">
        {x.status === 'pending' && <Authorise d={x} me={me} onDone={d.reload} />}
        {x.status === 'processing' && <RecordResult d={x} onDone={d.reload} />}
        {x.status === 'failed' && <Retry d={x} onDone={d.reload} />}
        {x.status === 'successful' && <Reverse d={x} onDone={d.reload} />}
      </div>
    </>
  );
}

export function EvidenceLink({ fileId, label = 'Open evidence', purpose = 'Disbursement evidence' }: { fileId: string; label?: string; purpose?: string }) {
  const [err, setErr] = useState<string | null>(null);
  return (
    <p>
      <button className="text-primary underline" onClick={async () => { try { window.open(await openFile(fileId, purpose), '_blank'); } catch (e) { setErr(toApiError(e).problem.title); } }}>{label}</button>
      {err && <span className="ml-2 text-danger">{err}</span>}
    </p>
  );
}

function Authorise({ d, me, onDone }: { d: DisbDetail; me?: string; onDone: () => Promise<void> }) {
  const [amount, setAmount] = useState('');
  const act = useSensitive();
  const samePerson = me && (me === d.prepared_by || me === d.sanctioned_by);
  return (
    <Card>
      <h2 className="mb-2 font-semibold">Authorise the payment</h2>
      {samePerson && <p className="mb-2 text-sm text-warning">You prepared this instruction or sanctioned the loan. Another admin must authorise it (Q-64).</p>}
      <Field label={`Type the net amount ${rupees(d.net_amount)} to confirm`} required error={fieldErrors(act.error).confirm_amount}>
        <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
      </Field>
      <FormError error={act.error} />
      {act.prompt}
      <Button className="mt-3" variant="primary" busy={act.busy} disabled={!amount} onClick={() => void act.run(async () => { await api('POST', `/disbursements/${d.id}/authorise`, { confirm_amount: Number(amount).toFixed(2) }); await onDone(); })}>Authorise</Button>
    </Card>
  );
}

function RecordResult({ d, onDone }: { d: DisbDetail; onDone: () => Promise<void> }) {
  const [result, setResult] = useState<'successful' | 'failed'>('successful');
  const [utr, setUtr] = useState('');
  const [evidence, setEvidence] = useState<string | undefined>();
  const [reason, setReason] = useState('');
  const [occurred, setOccurred] = useState(() => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 16));
  const [firstDue, setFirstDue] = useState(addDays(istToday(), 7));
  // One key per form: a retry after a lost answer is recognised and never posts twice (§27.1).
  const [key, setKey] = useState(() => crypto.randomUUID());
  const act = useSensitive();
  const fe = fieldErrors(act.error);
  useEffect(() => setKey(crypto.randomUUID()), [result, utr, evidence, reason, occurred, firstDue]);
  const at = `${occurred}:00+05:30`;
  return (
    <Card>
      <h2 className="mb-2 font-semibold">Record the bank’s answer</h2>
      <div className="grid gap-3 md:grid-cols-2">
        <Field label="Result" required><Select value={result} onChange={(e) => setResult(e.target.value as 'successful' | 'failed')}><option value="successful">Successful</option><option value="failed">Failed</option></Select></Field>
        <Field label="When (IST)" required error={fe.occurred_at}><Input type="datetime-local" value={occurred} onChange={(e) => setOccurred(e.target.value)} /></Field>
        {result === 'successful' ? (
          <>
            <Field label="UTR or receipt number" required error={fe.transaction_reference}><Input value={utr} onChange={(e) => setUtr(e.target.value)} /></Field>
            <Field label="First due date" required error={fe.first_due_date} hint="The schedule is built from this date (Q-27)"><Input type="date" value={firstDue} onChange={(e) => setFirstDue(e.target.value)} /></Field>
            <div className="md:col-span-2"><FilePick label="Evidence: bank confirmation or receipt" classification="financial" accept="application/pdf,image/jpeg,image/png" onUploaded={(id) => setEvidence(id)} hint="No evidence, no success (§17.3)" /></div>
          </>
        ) : (
          <div className="md:col-span-2"><Field label="Failure reason" required error={fe.failure_reason}><Input value={reason} onChange={(e) => setReason(e.target.value)} /></Field></div>
        )}
      </div>
      <FormError error={act.error} />
      <Button
        className="mt-3"
        variant="primary"
        busy={act.busy}
        onClick={() =>
          void act.run(async () => {
            const body = result === 'successful' ? { result, transaction_reference: utr, evidence_file_id: evidence, occurred_at: at, first_due_date: firstDue } : { result, failure_reason: reason, occurred_at: at };
            await api('POST', `/disbursements/${d.id}/result`, body, { 'Idempotency-Key': key });
            await onDone();
          })
        }
      >
        Record {result}
      </Button>
    </Card>
  );
}

function Retry({ d, onDone }: { d: DisbDetail; onDone: () => Promise<void> }) {
  const [reason, setReason] = useState('');
  const act = useSensitive();
  return (
    <Card>
      <h2 className="mb-2 font-semibold">Retry as the next attempt</h2>
      <p className="mb-2 text-sm text-muted">The instruction goes back to pending and needs a fresh authorisation.</p>
      <Field label="What changed" required><Input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      <FormError error={act.error} />
      <Button className="mt-3" variant="primary" busy={act.busy} disabled={!reason.trim()} onClick={() => void act.run(async () => { await api('POST', `/disbursements/${d.id}/retry`, { reason }); await onDone(); })}>Retry</Button>
    </Card>
  );
}

function Reverse({ d, onDone }: { d: DisbDetail; onDone: () => Promise<void> }) {
  const [reason, setReason] = useState('');
  const [evidence, setEvidence] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const act = useSensitive();
  if (!open) return <Button variant="danger" onClick={() => setOpen(true)}>Reverse this disbursement…</Button>;
  return (
    <Card>
      <h2 className="mb-2 font-semibold">Reverse the disbursement</h2>
      <p className="mb-2 text-sm text-muted">Allowed only before any repayment. The principal is credited back and the loan is cancelled.</p>
      <Field label="Reason" required><Input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      <div className="mt-3"><FilePick label="Evidence of the return" classification="financial" accept="application/pdf,image/jpeg,image/png" onUploaded={(id) => setEvidence(id)} /></div>
      <FormError error={act.error} />
      {act.prompt}
      <Button className="mt-3" variant="danger" busy={act.busy} disabled={!reason.trim() || !evidence} onClick={() => void act.run(async () => { await api('POST', `/disbursements/${d.id}/reverse`, { reason, evidence_file_id: evidence }); await onDone(); })}>Reverse</Button>
    </Card>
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
          {['sanctioned', 'active', 'closed', 'cancelled', 'written_off'].map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}
        </Select>
      </div>
      {l.loading ? <Skeleton /> : l.error ? <ErrorState error={l.error} onRetry={l.reload} /> : (
        <DataTable
          rows={l.data?.data ?? []}
          rowKey={(r) => r.id}
          empty={<EmptyState title="No loans">Loans appear once an application is sanctioned.</EmptyState>}
          columns={[
            { key: 'no', label: 'Loan', render: (r) => <Link className="font-mono text-primary underline" to={`/disbursement/loans/${r.id}`}>{r.loan_no}</Link> },
            { key: 'who', label: 'Borrower', render: (r) => <>{r.full_name} <span className="font-mono text-xs text-muted">{r.customer_code}</span></> },
            { key: 'group', label: 'Group', render: (r) => r.group_name ?? '—' },
            { key: 'amt', label: 'Sanctioned', align: 'right', render: (r) => rupees(r.sanctioned_amount) },
            { key: 'out', label: 'Principal outstanding', align: 'right', render: (r) => rupees(r.principal_outstanding) },
            { key: 'status', label: 'Status', render: (r) => <><LoanStatus status={r.status} />{r.disbursement_status && <> <DisbStatus status={r.disbursement_status} /></>}</> },
          ]}
        />
      )}
    </>
  );
}

interface LoanDetail {
  id: string; loan_no: string; loan_type: string; status: string; sanctioned_amount: string; disbursed_amount: string | null; sanctioned_at: string; activated_at: string | null; application_id: string; application_no: string; product_name: string;
  customer_id: string; customer_code: string; full_name: string; group_name: string | null; policy_code: string; policy_version: number; is_dummy_policy: boolean; method: string; annual_rate_pct: string; periods_per_year: number; tenure_weeks: number;
  processing_fee: string; effective_annual_rate_pct: string; rounding_unit: string; rounding_mode: string; holiday_rule: string; prepayment_rule: unknown;
  balances: { principal_outstanding: string; interest_due_unpaid: string; fees_due_unpaid: string; penalty_due_unpaid: string; advance_held: string };
  next_due: { instalment_no: number; due_date: string; amount: string } | null;
  closure: { closure_type: string; closed_at: string; certificate: { id: string; document_no: string; status: string; file_id: string | null; error_message: string | null } | null; reason: string | null } | null;
}

const LOAN_TABS = [
  { key: 'schedule', label: 'Schedule' },
  { key: 'ledger', label: 'Ledger' },
  { key: 'documents', label: 'Documents' },
  { key: 'disbursement', label: 'Disbursement' },
] as const;
type LoanTab = (typeof LOAN_TABS)[number]['key'];

export function LoanDetailPage() {
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') as LoanTab | null) ?? 'schedule';
  const l = useLoad(() => api<{ data: LoanDetail }>('GET', `/loans/${id}`).then((r) => r.data), [id]);
  if (l.loading && !l.data) return <Skeleton />;
  if (l.error) return <ErrorState error={l.error} onRetry={l.reload} />;
  const x = l.data!;
  return (
    <>
      <PageHeader title={`Loan ${x.loan_no}`} crumbs={['Loans', x.loan_no]} actions={<a className="min-h-11 rounded-[8px] bg-primary px-4 py-2 text-sm font-medium text-white" href={`/api/v1/loans/${x.id}/documents/loan-card.pdf`} target="_blank" rel="noreferrer">Download loan card</a>}>
        <LoanStatus status={x.status} /> · <Link className="text-primary underline" to={`/customers/${x.customer_id}`}>{x.full_name}</Link> <span className="font-mono text-xs">{x.customer_code}</span>{x.group_name && ` · ${x.group_name}`} · {x.product_name} · application {x.application_no}
      </PageHeader>
      <div className="mb-4 grid gap-3 md:grid-cols-4">
        <Stat label="Sanctioned" value={rupees(x.sanctioned_amount)} />
        <Stat label="Principal outstanding" value={rupees(x.balances.principal_outstanding)} />
        <Stat label="Interest due, unpaid" value={rupees(x.balances.interest_due_unpaid)} />
        <Stat label="Next due" value={x.next_due ? `${rupees(x.next_due.amount)} on ${x.next_due.due_date}` : '—'} />
      </div>
      {x.closure && <ClosureCard c={x.closure} onReload={l.reload} />}
      <Card className="mb-4">
        <p className="text-sm">
          Terms frozen at sanction: {x.policy_code} v{x.policy_version} {x.is_dummy_policy && <DummyLabel />} · {x.method} {Number(x.annual_rate_pct)}% a year · {x.periods_per_year} periods · {x.tenure_weeks} weeks · fee {rupees(x.processing_fee)} · effective {Number(x.effective_annual_rate_pct).toFixed(2)}% a year · instalments rounded to {rupees(x.rounding_unit)} {x.rounding_mode.replace('_', ' ')} · {x.holiday_rule.replace(/_/g, ' ')}
        </p>
        {!x.prepayment_rule && <p className="mt-1 text-xs text-muted">Early closure: rule not set (Q-35); no quote is given until it is.</p>}
      </Card>
      <Tabs label="Loan sections" tabs={LOAN_TABS} value={tab} onChange={(t) => setParams({ tab: t })} />
      {tab === 'schedule' && <ScheduleTab loanId={x.id} />}
      {tab === 'ledger' && <LedgerTab loanId={x.id} />}
      {tab === 'documents' && <DocumentsTab loanId={x.id} />}
      {tab === 'disbursement' && <DisbursementTab loan={x} onChanged={l.reload} />}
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

interface Instalment { id: string; instalment_no: number; due_date: string; principal_due: string; interest_due: string; total_due: string; paid: string; principal_left: string; status: string }
const INST_TONE: Record<string, 'grey' | 'blue' | 'green' | 'amber' | 'red'> = { paid: 'green', partly_paid: 'amber', overdue: 'red', due: 'amber', upcoming: 'grey' };

function ScheduleTab({ loanId }: { loanId: string }) {
  const s = useLoad(() => api<{ data: { schedule: { version_no: number; principal_total: string; interest_total: string; engine_version: string } | null; instalments: Instalment[]; note?: string } }>('GET', `/loans/${loanId}/schedule`).then((r) => r.data), [loanId]);
  if (s.loading) return <Skeleton />;
  if (s.error) return <ErrorState error={s.error} onRetry={s.reload} />;
  if (!s.data!.schedule) return <EmptyState title="No schedule yet">{s.data!.note}</EmptyState>;
  const h = s.data!.schedule;
  return (
    <>
      <p className="mb-2 text-sm text-muted">Version {h.version_no} · principal {rupees(h.principal_total)} · interest {rupees(h.interest_total)} · {h.engine_version}</p>
      <DataTable
        rows={s.data!.instalments}
        rowKey={(r) => r.id}
        empty={null}
        columns={[
          { key: 'no', label: 'Week', align: 'right', render: (r) => r.instalment_no },
          { key: 'due', label: 'Due date', render: (r) => r.due_date },
          { key: 'p', label: 'Principal', align: 'right', render: (r) => rupees(r.principal_due) },
          { key: 'i', label: 'Interest', align: 'right', render: (r) => rupees(r.interest_due) },
          { key: 't', label: 'Instalment', align: 'right', render: (r) => rupees(r.total_due) },
          { key: 'paid', label: 'Paid', align: 'right', render: (r) => rupees(r.paid) },
          { key: 'left', label: 'Principal left', align: 'right', render: (r) => rupees(r.principal_left) },
          { key: 'st', label: 'Status', render: (r) => <StatusBadge status={r.status} tone={INST_TONE[r.status]} /> },
        ]}
      />
    </>
  );
}

interface LedgerRow { id: string; entry_type: string; component: string; debit: string; credit: string; value_date: string; narration: string; posted_at: string; posted_by: string; principal_balance: string; reverses_entry_id: string | null }

function LedgerTab({ loanId }: { loanId: string }) {
  const l = useLoad(() => api<List<LedgerRow>>('GET', `/loans/${loanId}/ledger?limit=100`), [loanId]);
  if (l.loading) return <Skeleton />;
  if (l.error) return <ErrorState error={l.error} onRetry={l.reload} />;
  return (
    <DataTable
      rows={l.data?.data ?? []}
      rowKey={(r) => r.id}
      empty={<EmptyState title="No entries">Nothing is posted until money moves: principal stays ₹0.00 until a disbursement succeeds.</EmptyState>}
      columns={[
        { key: 'date', label: 'Value date', render: (r) => r.value_date },
        { key: 'type', label: 'Entry', render: (r) => <span className="capitalize">{r.entry_type.replace(/_/g, ' ')} · {r.component}</span> },
        { key: 'dr', label: 'Debit', align: 'right', render: (r) => (Number(r.debit) ? rupees(r.debit) : '') },
        { key: 'cr', label: 'Credit', align: 'right', render: (r) => (Number(r.credit) ? rupees(r.credit) : '') },
        { key: 'bal', label: 'Principal balance', align: 'right', render: (r) => rupees(r.principal_balance) },
        { key: 'n', label: 'Narration', render: (r) => <>{r.narration}<span className="block text-xs text-muted">{r.posted_by} · {fmtDateTime(r.posted_at)}</span></> },
      ]}
    />
  );
}

interface GenDoc { id: string; document_no: string; status: string; error_message: string | null; voided_at: string | null; void_reason: string | null; file_id: string | null; generated_at: string; template_code: string; template_version: number; signed_copies: { id: string; signer_role: string; signer_name: string; signature_method: string; file_id: string; signed_on: string }[] }

function DocumentsTab({ loanId }: { loanId: string }) {
  const { can } = useSession();
  const docs = useLoad(() => api<{ data: GenDoc[] }>('GET', `/documents/generated?loan_id=${loanId}`).then((r) => r.data), [loanId]);
  const act = useSensitive();
  const [signing, setSigning] = useState<GenDoc | null>(null);
  // A queued document renders in the background; look again shortly.
  useEffect(() => {
    if (!docs.data?.some((d) => d.status === 'queued')) return;
    const t = setTimeout(() => void docs.reload(), 2000);
    return () => clearTimeout(t);
  }, [docs.data]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      {can('generated_document.create') && (
        <div className="mb-3 flex flex-wrap gap-2">
          {['INCOME_GEN_APPLICATION', 'TERMS_STATEMENT', 'SANCTION_LETTER', 'DISBURSEMENT_ACK'].map((c) => (
            <Button key={c} busy={act.busy} onClick={() => void act.run(async () => { await api('POST', '/documents/generate', { template_code: c, loan_id: loanId }); await docs.reload(); })}>Generate {c.replace(/_/g, ' ').toLowerCase()}</Button>
          ))}
        </div>
      )}
      <FormError error={act.error} />
      {docs.loading ? <Skeleton /> : docs.error ? <ErrorState error={docs.error} onRetry={docs.reload} /> : (
        <DataTable
          rows={docs.data ?? []}
          rowKey={(r) => r.id}
          empty={<EmptyState title="No documents">Generate the application form and terms statement, print them, and upload the signed copies before disbursement.</EmptyState>}
          columns={[
            { key: 'doc', label: 'Document', render: (r) => <>{r.template_code.replace(/_/g, ' ').toLowerCase()} v{r.template_version} <span className="font-mono text-xs text-muted">{r.document_no}</span></> },
            { key: 'status', label: 'Status', render: (r) => (r.voided_at ? <><StatusBadge status="void" tone="red" /><span className="block text-xs text-muted">{r.void_reason}</span></> : <><StatusBadge status={r.status} tone={r.status === 'ready' ? 'green' : r.status === 'failed' ? 'red' : 'blue'} />{r.error_message && <span className="block text-xs text-danger">{r.error_message}</span>}</>) },
            { key: 'when', label: 'Generated', render: (r) => fmtDateTime(r.generated_at) },
            { key: 'signed', label: 'Signed copies', render: (r) => (r.signed_copies.length ? r.signed_copies.map((s) => `${s.signer_role.replace('_', ' ')} (${s.signature_method.replace('_', ' ')}, ${s.signed_on})`).join('; ') : '—') },
            { key: 'act', label: '', render: (r) => (r.status === 'ready' ? <span className="flex gap-2">{r.file_id && <EvidenceLink fileId={r.file_id} />}<Button onClick={() => setSigning(r)}>Upload signed copy</Button></span> : null) },
          ]}
        />
      )}
      {signing && <SignedCopy doc={signing} onDone={async () => { setSigning(null); await docs.reload(); }} onCancel={() => setSigning(null)} />}
    </>
  );
}

function SignedCopy({ doc, onDone, onCancel }: { doc: GenDoc; onDone: () => Promise<void>; onCancel: () => void }) {
  const [fileId, setFileId] = useState<string | null>(null);
  const [role, setRole] = useState('borrower');
  const [name, setName] = useState('');
  const [method, setMethod] = useState('ink');
  const [on, setOn] = useState(istToday());
  const act = useSensitive();
  const fe = fieldErrors(act.error);
  return (
    <Card className="mt-4">
      <h2 className="mb-2 font-semibold">Signed copy of {doc.document_no}</h2>
      <div className="grid gap-3 md:grid-cols-2">
        <FilePick label="Scan or photo of the signed page" classification="signed_document" accept="image/jpeg,image/png" onUploaded={(id) => setFileId(id)} />
        <Field label="Signer" required error={fe.signer_role}><Select value={role} onChange={(e) => setRole(e.target.value)}>{['borrower', 'group_leader', 'contact_officer', 'guarantor', 'admin'].map((r) => <option key={r} value={r}>{r.replace('_', ' ')}</option>)}</Select></Field>
        <Field label="Signer’s name" required error={fe.signer_name}><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Signed with" required><Select value={method} onChange={(e) => setMethod(e.target.value)}><option value="ink">Ink signature</option><option value="thumb_impression">Thumb impression</option></Select></Field>
        <Field label="Signed on" required error={fe.signed_on}><Input type="date" value={on} onChange={(e) => setOn(e.target.value)} /></Field>
      </div>
      <FormError error={act.error} />
      <div className="mt-3 flex gap-2">
        <Button variant="primary" busy={act.busy} disabled={!fileId || !name.trim()} onClick={() => void act.run(async () => { await api('POST', `/documents/generated/${doc.id}/signed-copies`, { signer_role: role, signer_name: name, signature_method: method, file_id: fileId, signed_on: on }); await onDone(); })}>Save signed copy</Button>
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </Card>
  );
}

function DisbursementTab({ loan, onChanged }: { loan: LoanDetail; onChanged: () => Promise<void> }) {
  const { can } = useSession();
  const list = useLoad(() => api<List<DisbRow>>('GET', `/disbursements?loan_id=${loan.id}&limit=20`), [loan.id]);
  const [net, setNet] = useState(loan.sanctioned_amount);
  const [fee, setFee] = useState('0.00');
  const [method, setMethod] = useState('cash');
  const [beneficiary, setBeneficiary] = useState(loan.full_name);
  const [bank, setBank] = useState('');
  const act = useSensitive();
  const fe = fieldErrors(act.error);
  const live = list.data?.data.some((d) => ['pending', 'processing', 'successful'].includes(d.status));
  return (
    <>
      {list.loading ? <Skeleton rows={2} /> : list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : (
        <DataTable
          rows={list.data?.data ?? []}
          rowKey={(r) => r.id}
          empty={<EmptyState title="No payment instruction">{loan.status === 'sanctioned' ? 'Prepare one below once the signed documents are uploaded.' : 'None.'}</EmptyState>}
          columns={[
            { key: 'no', label: 'Instruction', render: (r) => (r.disbursement_no ? <Link className="font-mono text-primary underline" to={`/disbursement/${r.id}`}>{r.disbursement_no}</Link> : <Link className="text-primary underline" to={`/disbursement/${r.id}`}>Open</Link>) },
            { key: 'net', label: 'Net', align: 'right', render: (r) => (r.net_amount ? rupees(r.net_amount) : '—') },
            { key: 'status', label: 'Status', render: (r) => <DisbStatus status={r.status} /> },
            { key: 'on', label: 'Paid on', render: (r) => r.disbursed_on ?? '—' },
          ]}
        />
      )}
      {loan.status === 'sanctioned' && !live && can('disbursement.prepare') && (
        <Card className="mt-4">
          <h2 className="mb-2 font-semibold">Prepare the payment instruction</h2>
          <p className="mb-3 text-sm text-muted">Net amount plus deductions must equal the sanctioned {rupees(loan.sanctioned_amount)}. A fee is deducted only when the policy says so.</p>
          <div className="grid gap-3 md:grid-cols-2">
            <Field label="Net amount to pay (₹)" required error={fe.net_amount}><Input inputMode="decimal" value={net} onChange={(e) => setNet(e.target.value)} /></Field>
            <Field label="Processing fee deducted (₹)" error={fe.deductions}><Input inputMode="decimal" value={fee} onChange={(e) => setFee(e.target.value)} /></Field>
            <Field label="Method" required error={fe.payment_method}><Select value={method} onChange={(e) => setMethod(e.target.value)}><option value="cash">Cash</option><option value="bank_transfer">Bank transfer</option><option value="upi">UPI</option><option value="other">Other</option></Select></Field>
            <Field label="Beneficiary name" required error={fe.beneficiary_name}><Input value={beneficiary} onChange={(e) => setBeneficiary(e.target.value)} /></Field>
            {method === 'bank_transfer' && <Field label="Borrower bank account ID" required error={fe.bank_account_id} hint="From the customer’s bank details"><Input value={bank} onChange={(e) => setBank(e.target.value)} /></Field>}
          </div>
          <FormError error={act.error} />
          <Button
            className="mt-3"
            variant="primary"
            busy={act.busy}
            onClick={() =>
              void act.run(async () => {
                const deductions = Number(fee) > 0 ? [{ type: 'processing_fee', amount: Number(fee).toFixed(2) }] : [];
                await api('POST', '/disbursements', { loan_id: loan.id, net_amount: Number(net).toFixed(2), deductions, payment_method: method, bank_account_id: method === 'bank_transfer' ? bank : null, beneficiary_name: beneficiary });
                await list.reload();
                await onChanged();
              })
            }
          >
            Prepare
          </Button>
        </Card>
      )}
    </>
  );
}

// ---------- Reconciliation (§33.3, decision 0004) ----------

interface Run { id: string; run_date: string; checks: string[]; loans_checked: number; finding_count: number; started_at: string; finished_at: string; triggered_by: string }
interface RunDetail extends Run { findings: { id: string; check_code: string; loan_id: string | null; loan_no: string | null; detail: string; expected: string | null; actual: string | null }[] }

export function ReconciliationPage() {
  const runs = useLoad(() => api<List<Run>>('GET', '/reconciliation/runs?limit=60'), []);
  const [open, setOpen] = useState<string | null>(null);
  return (
    <>
      <PageHeader title="Reconciliation" crumbs={['Disbursement', 'Reconciliation']}>
        Nightly at 01:00 IST: ledger principal against disbursed less paid (§33.3 check 1), instalment paid amounts against allocations (2), and each active loan with one successful disbursement and one current schedule (5).
      </PageHeader>
      {runs.loading ? <Skeleton /> : runs.error ? <ErrorState error={runs.error} onRetry={runs.reload} /> : (
        <DataTable
          rows={runs.data?.data ?? []}
          rowKey={(r) => r.id}
          empty={<EmptyState title="No runs yet">The first run is stored after 01:00 IST, or run it now with the worker’s job:run command.</EmptyState>}
          columns={[
            { key: 'date', label: 'Date', render: (r) => r.run_date },
            { key: 'by', label: 'Run', render: (r) => <span className="capitalize">{r.triggered_by}</span> },
            { key: 'loans', label: 'Loans checked', align: 'right', render: (r) => r.loans_checked },
            { key: 'f', label: 'Result', render: (r) => (r.finding_count === 0 ? <StatusBadge status="clean" tone="green" /> : <StatusBadge status={`${r.finding_count} differences`} tone="red" />) },
            { key: 'when', label: 'Finished', render: (r) => fmtDateTime(r.finished_at) },
            { key: 'act', label: '', render: (r) => (r.finding_count ? <Button onClick={() => setOpen(r.id)}>Show</Button> : null) },
          ]}
        />
      )}
      {open && <Findings runId={open} />}
    </>
  );
}

function Findings({ runId }: { runId: string }) {
  const r = useLoad(() => api<{ data: RunDetail }>('GET', `/reconciliation/runs/${runId}`).then((x) => x.data), [runId]);
  if (r.loading) return <Skeleton rows={2} />;
  if (r.error) return <ErrorState error={r.error} onRetry={r.reload} />;
  return (
    <Card className="mt-4">
      <h2 className="mb-2 font-semibold">Differences on {r.data!.run_date}</h2>
      <ul className="space-y-2 text-sm">
        {r.data!.findings.map((f) => (
          <li key={f.id} className="rounded-card border border-danger/30 p-2">
            <p className="font-medium">{f.check_code.replace(/_/g, ' ')}{f.loan_id && <> · <Link className="font-mono text-primary underline" to={`/disbursement/loans/${f.loan_id}?tab=ledger`}>{f.loan_no}</Link></>}</p>
            <p>{f.detail}</p>
            <p className="text-muted">Expected {f.expected ?? '—'} · found {f.actual ?? '—'}</p>
          </li>
        ))}
      </ul>
    </Card>
  );
}
