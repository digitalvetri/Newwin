import { counted } from '@newwin/contracts';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { afterScan, api, openFile, type List, uuid } from '../api';
import { StoredPhoto } from '../components/aadhaar-card';
import { loadCenters } from '../components/center-box';
import { ApplicationForms, readyForm } from '../components/customer-forms';
import { rupees, Tabs, toApiError } from '../components/loan-ui';
import { PhotoField } from '../components/photo-field';
import { Button, Card, DataTable, Dialog, EmptyState, ErrorState, Field, fieldErrors, fmtDate, FormError, Input, PageHeader, Select, Skeleton, StatusBadge, useLoad, useSubmit } from '../components/ui';
import { useSession } from '../session';
import { loadOpenBranches } from './organization';

/** C-27: Disbursement. The Admin approves, the Branch Credit Manager gives the money and presses once. */

type Tab = 'to_pay' | 'paid' | 'problem';
type Way = 'cash' | 'bank_transfer' | 'upi';
export const WAYS: Record<string, string> = { cash: 'Cash', bank_transfer: 'Bank', upi: 'UPI', other: 'Other' };
const PAPERS: Record<string, string> = { INCOME_GEN_APPLICATION: 'Page 1', TAMIL_LOAN_FORM: 'Page 2' };
const KIND: Record<string, string> = { group: 'Group loan', individual: 'Individual loan', business: 'Business loan' };
/** 11:20 am, or 28 Dec 2026, 11:20 am on another day. */
export const clock = (v: string) => {
  const at = new Date(v);
  const day = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const t = at.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true });
  return day(at) === day(new Date()) ? t : `${fmtDate(v)}, ${t}`;
};

interface DeskRow { application_id: string; application_no: string; loan_type: string; group_id: string | null; group_code: string | null; group_name: string | null; center: string | null; branch: string; customer: string | null; customer_code: string | null; members: number; amount: string; loans: number; paid: number; approved_at: string; paid_at: string | null; waiting: boolean }

export function DisbursementsPage() {
  const { can } = useSession();
  const [params, setParams] = useSearchParams();
  const asked = params.get('tab');
  const tab: Tab = asked === 'paid' || asked === 'problem' ? asked : 'to_pay';
  const [q, setQ] = useState('');
  const [branch, setBranch] = useState(params.get('branch_id') ?? '');
  const [center, setCenter] = useState('');
  const branches = useLoad(loadOpenBranches);
  const centers = useLoad(() => loadCenters(branch || undefined), [branch]);
  const query = new URLSearchParams({ tab, limit: '100', ...(q.trim() ? { q: q.trim() } : {}), ...(branch ? { branch_id: branch } : {}), ...(center ? { center_id: center } : {}) });
  const l = useLoad(() => api<List<DeskRow> & { counts: { to_pay: number; problem: number } }>('GET', `/disbursements/desk?${query}`), [query.toString()]);
  const n = l.data?.counts;
  const tabs = [
    { key: 'to_pay' as const, label: n ? `To pay ${n.to_pay}` : 'To pay' },
    { key: 'paid' as const, label: 'Paid' },
    { key: 'problem' as const, label: n?.problem ? `Problem ${n.problem}` : 'Problem' },
  ];
  return (
    <>
      <PageHeader title="Disbursement" crumbs={['Disbursement']} actions={<Link className="inline-flex min-h-11 items-center text-sm text-primary underline" to="/disbursement/loans">All loans</Link>} />
      {can('disbursement.authorise') && <RequestsToAnswer onDone={l.reload} />}
      <Tabs label="Disbursement" tabs={tabs} value={tab} onChange={(t) => setParams({ tab: t })} />
      <div className="mb-4 grid gap-2 sm:grid-cols-3">
        <Input aria-label="Search" placeholder="Name, group, ID or mobile" value={q} onChange={(e) => setQ(e.target.value)} />
        <Select aria-label="Branch" value={branch} onChange={(e) => { setBranch(e.target.value); setCenter(''); }}><option value="">All branches</option>{branches.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>
        <Select aria-label="Center" value={center} onChange={(e) => setCenter(e.target.value)}><option value="">All centers</option>{centers.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
      </div>
      {l.error ? <ErrorState error={l.error} onRetry={l.reload} /> : !l.data ? <Skeleton /> : (
        <DataTable
          rows={l.data.data}
          rowKey={(r) => r.application_id}
          empty={<EmptyState title={q || branch || center ? 'Nothing found' : tab === 'to_pay' ? 'Nobody waits for money' : tab === 'paid' ? 'Nothing paid yet' : 'No transfer has failed'}>{tab === 'to_pay' ? 'A loan comes here by itself when the Admin approves it.' : tab === 'paid' ? 'Loans show here after "Money given".' : 'A bank or UPI transfer that did not go through shows here.'}</EmptyState>}
          columns={[
            { key: 'who', label: 'Group or person', render: (r) => <Link className="font-medium text-primary underline" to={`/disbursement/applications/${r.application_id}`}>{r.group_name ?? r.customer}<span className="block font-mono text-xs font-normal text-muted">{r.group_code ?? r.customer_code}</span></Link> },
            { key: 'center', label: 'Center', render: (r) => <>{r.center ?? '—'}<span className="block text-xs text-muted">{r.branch}</span></> },
            { key: 'kind', label: 'Loan', render: (r) => (r.group_id ? counted(r.members, 'member') : KIND[r.loan_type] ?? r.loan_type) },
            { key: 'amt', label: 'Amount', align: 'right', render: (r) => rupees(r.amount) },
            { key: 'when', label: tab === 'paid' ? 'Paid' : 'Approved', render: (r) => <>{fmtDate(tab === 'paid' ? r.paid_at : r.approved_at)}{r.loans > 1 && r.paid > 0 && <span className="block text-xs text-muted">Paid {r.paid} of {r.loans}</span>}{r.waiting && <span className="block"><StatusBadge status="With the Admin" tone="amber" /></span>}</> },
            { key: 'open', label: '', render: (r) => <Link className="inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line px-4 text-sm font-semibold" to={`/disbursement/applications/${r.application_id}`} aria-label={`Open ${r.group_name ?? r.customer}`}>Open</Link> },
          ]}
        />
      )}
    </>
  );
}

// ---------- What the Admin answers ----------

export interface LoanRequest { id: string; kind: 'wrong_payout' | 'send_back'; reason: string; requested_at: string; requested_by: string; loan_id: string; loan_no: string; application_id: string; amount: string; customer: string; customer_code: string; group_code: string | null; disbursement_no: string | null; payment_method: string | null; reference: string | null; mine: boolean }

function RequestsToAnswer({ onDone }: { onDone: () => Promise<unknown> }) {
  const l = useLoad(() => api<List<LoanRequest>>('GET', '/disbursements/requests?limit=100'));
  if (l.error) return <ErrorState error={l.error} onRetry={l.reload} />;
  if (!l.data?.data.length) return null;
  return (
    <Card className="mb-4">
      <h2 className="mb-2">To check, {l.data.data.length}</h2>
      <ul className="divide-y divide-line">{l.data.data.map((r) => <RequestRow key={r.id} r={r} onDone={async () => { await Promise.all([l.reload(), onDone()]); }} />)}</ul>
    </Card>
  );
}

function RequestRow({ r, onDone }: { r: LoanRequest; onDone: () => Promise<unknown> }) {
  const [note, setNote] = useState('');
  const wrong = r.kind === 'wrong_payout';
  const [which, setWhich] = useState<'approved' | 'rejected'>('rejected');
  const s = useSubmit(() => api('POST', `/disbursements/requests/${r.id}/decide`, { decision: which, ...(note.trim() ? { note: note.trim() } : {}) }), () => void onDone(), () => void onDone());
  return (
    <li className="py-3 first:pt-0 last:pb-0">
      <form onSubmit={s.submit} aria-label={`${wrong ? 'Wrong entry' : 'Sent back'}: ${r.customer}`}>
        <p className="text-sm font-semibold">{wrong ? 'Wrong entry to check' : 'Loan sent back'}: <Link className="text-primary underline" to={`/disbursement/applications/${r.application_id}`}>{r.customer}</Link>, <span className="tabular">{rupees(r.amount)}</span></p>
        <p className="text-sm">{r.reason}</p>
        <p className="text-sm text-muted">{r.requested_by}, {clock(r.requested_at)}{wrong && r.payment_method && `. Paid by ${WAYS[r.payment_method]}${r.reference ? `, ${r.reference}` : ''}`}</p>
        {r.mine ? <p className="text-sm text-warning">You asked for this, so another person must answer.</p> : (
          <div className="mt-2 flex flex-wrap items-end gap-2">
            <div className="min-w-48 grow sm:max-w-xs"><Field label="Note"><Input maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /></Field></div>
            <Button type="submit" variant="danger" busy={s.busy && which === 'approved'} disabled={s.busy} onClick={() => setWhich('approved')}>{wrong ? 'Cancel this payout' : 'Cancel the loan'}</Button>
            <Button type="submit" busy={s.busy && which === 'rejected'} disabled={s.busy} onClick={() => setWhich('rejected')}>{wrong ? 'Keep it' : 'Keep the loan'}</Button>
          </div>
        )}
        <FormError error={s.error} />
      </form>
    </li>
  );
}

// ---------- One group, or one borrower ----------

interface Payout { id: string; disbursement_no: string; status: string; payment_method: Way; amount: string; charges: { type: string; name: string; amount: string }[]; charges_mode: string | null; reference: string | null; upi_id: string | null; admin_reason: string | null; bank_name: string | null; account_last4: string | null; given_at: string | null; photo_file_id: string | null; given_by: string | null; failure_reason: string | null; failed_at: string | null }
interface Member {
  loan_id: string; loan_no: string; loan_status: string; customer_id: string; full_name: string; customer_code: string; photo_file_id: string | null; amount: string; charges: string; terms_missing: boolean; unsigned: string[];
  payout: Payout | null; cancelled: Payout[]; request: { id: string; kind: string; reason: string; requested_at: string; requested_by: string } | null; can_report_wrong: boolean;
}
interface Application { application_id: string; application_no: string; loan_type: string; group: { id: string; code: string; name: string; center: string; grt_done: boolean } | null; approved_by: { full_name: string; at: string | null } | null; pay_blocked: string | null; needs_admin_reason: boolean; members: Member[] }

export function PayoutPage() {
  const { id = '' } = useParams();
  const x = useLoad(() => api<{ data: Application }>('GET', `/disbursements/applications/${id}`).then((r) => r.data), [id]);
  if (x.error) return <ErrorState error={x.error} onRetry={x.reload} />;
  if (!x.data) return <Skeleton />;
  const a = x.data;
  const alive = a.members.filter((m) => m.loan_status !== 'cancelled');
  const paid = alive.filter((m) => m.payout?.status === 'successful').length;
  return (
    <>
      <PageHeader title={a.group?.name ?? a.members[0]!.full_name} crumbs={['Disbursement', a.group?.code ?? a.members[0]!.customer_code]}>
        {a.group ? `${a.group.code}, ${a.group.center}` : KIND[a.loan_type]}. {alive.length === 0 ? 'Cancelled' : `Paid ${paid} of ${alive.length}`}.{a.approved_by && ` Approved by ${a.approved_by.full_name}${a.approved_by.at ? `, ${fmtDate(a.approved_by.at)}` : ''}.`}
      </PageHeader>
      {a.group && !a.group.grt_done && <p role="alert" className="mb-3 text-sm text-warning">The GRT of this group is not done yet, so nobody can be paid.</p>}
      <ul className="grid gap-3">{a.members.map((m) => <MemberRow key={m.loan_id} m={m} a={a} onChanged={x.reload} />)}</ul>
    </>
  );
}

type Box = 'pay' | 'papers' | 'wrong' | 'back' | null;

function MemberRow({ m, a, onChanged }: { m: Member; a: Application; onChanged: () => Promise<unknown> }) {
  const { can } = useSession();
  const [way, setWay] = useState<Way>(m.payout?.status === 'failed' ? m.payout.payment_method : 'cash');
  const [box, setBox] = useState<Box>(null);
  const waits = m.loan_status === 'sanctioned';
  const failed = waits && m.payout?.status === 'failed';
  const done = m.payout?.status === 'successful' ? m.payout : null;
  const pays = can('disbursement.prepare');
  const close = () => setBox(null);
  const after = async () => { close(); await onChanged(); };
  return (
    <li aria-label={m.full_name}>
      <Card>
        <div className="grid gap-3 lg:grid-cols-[minmax(13rem,1.3fr)_repeat(2,minmax(6rem,.6fr))_minmax(8rem,.8fr)_minmax(15rem,1.4fr)] lg:items-center">
          <div className="flex items-center gap-3">
            {m.photo_file_id ? <StoredPhoto fileId={m.photo_file_id} purpose="Giving the money" alt="" className="size-12 rounded-full object-cover" /> : <span aria-hidden className="size-12 rounded-full bg-primary-soft" />}
            <span><Link className="font-semibold text-primary underline" to={`/customers/${m.customer_id}`}>{m.full_name}</Link><span className="block font-mono text-xs text-muted">{m.customer_code}</span></span>
          </div>
          <Fact name="Loan"><Link className="tabular font-semibold underline" to={`/disbursement/loans/${m.loan_id}`}>{rupees(m.amount)}</Link></Fact>
          <Fact name="Charges"><span className="tabular">{rupees(m.charges)}</span></Fact>
          <Fact name="Signed papers">
            {!waits ? 'Yes' : m.unsigned.length === 0 ? 'Yes' : <><span className="text-warning">{m.unsigned.map((c) => PAPERS[c] ?? c).join(', ')} missing</span>{can('document.upload') && <Button className="mt-1" aria-label={`Upload the signed papers of ${m.full_name}`} onClick={() => setBox('papers')}>Upload</Button>}</>}
          </Fact>
          <div className="text-sm">
            {done ? (
              <>
                <p className="font-semibold text-success">Paid {clock(done.given_at!)}</p>
                <p>{WAYS[done.payment_method]}{done.reference && <span className="font-mono"> {done.reference}</span>}</p>
                <p className="text-muted">{done.given_by}{done.admin_reason && `, because: ${done.admin_reason}`}</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <Receipt loanId={m.loan_id} who={m.full_name} />
                  {pays && m.can_report_wrong && <Button variant="ghost" onClick={() => setBox('wrong')}>Wrong entry</Button>}
                </div>
              </>
            ) : m.loan_status === 'cancelled' ? <StatusBadge status="Loan cancelled" tone="grey" /> : m.request ? null : m.terms_missing ? <p className="text-warning">This loan has no approved terms, so it cannot be paid.</p> : !pays ? <p className="text-muted">The Branch Credit Manager gives the money.</p> : a.pay_blocked ? <p className="text-warning">{a.pay_blocked}.</p> : (
              <div className="flex flex-wrap items-center gap-2">
                <Select aria-label={`How ${m.full_name} is paid`} className="!w-28" value={way} onChange={(e) => setWay(e.target.value as Way)}><option value="cash">Cash</option><option value="bank_transfer">Bank</option><option value="upi">UPI</option></Select>
                <Button variant="primary" disabled={m.unsigned.length > 0 || a.group?.grt_done === false} onClick={() => setBox('pay')}>{failed ? 'Try again' : 'Give money'}</Button>
                <Button variant="ghost" onClick={() => setBox('back')}>Send back</Button>
              </div>
            )}
            {failed && !m.request && <p className="mt-1 text-danger">Did not go through: {m.payout!.failure_reason}</p>}
            {m.request && <p className="mt-1 text-warning">{m.request.kind === 'wrong_payout' ? 'Wrong entry' : 'Sent back'}, waits for the Admin: {m.request.reason}</p>}
          </div>
        </div>
        {m.cancelled.length > 0 && <ul className="mt-3 border-t border-line pt-3 text-sm text-muted">{m.cancelled.map((c) => <li key={c.id}><s>{WAYS[c.payment_method]} {rupees(c.amount)}{c.reference && `, ${c.reference}`}{c.given_at && `, ${clock(c.given_at)}`}</s> cancelled as a wrong entry</li>)}</ul>}
      </Card>
      {box === 'pay' && <GiveMoney m={m} way={way} adminReason={a.needs_admin_reason} onClose={close} onDone={after} />}
      {box === 'papers' && <Dialog wide title={`Signed papers of ${m.full_name}`} onClose={() => { close(); void onChanged(); }}><ApplicationForms applicationId={a.application_id} customerId={m.customer_id} /></Dialog>}
      {(box === 'wrong' || box === 'back') && <Ask kind={box === 'wrong' ? 'wrong_payout' : 'send_back'} m={m} onClose={close} onDone={after} />}
    </li>
  );
}

const Fact = ({ name, children }: { name: string; children: ReactNode }) => (
  <div className="flex items-start justify-between gap-4 text-sm lg:block"><span className="text-muted lg:text-xs">{name}</span><div className="text-right lg:text-left">{children}</div></div>
);

/** The payout receipt, on its own tab. */
export function Receipt({ loanId, who }: { loanId: string; who: string }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const open = async () => {
    const tab = window.open('about:blank', '_blank');
    setBusy(true);
    setErr(null);
    try {
      const url = await openFile(await readyForm(loanId, 'DISBURSEMENT_ACK'), 'Payout receipt');
      if (tab) tab.location.href = url;
      else window.location.assign(url);
    } catch (e) {
      tab?.close();
      setErr(toApiError(e).message);
    } finally {
      setBusy(false);
    }
  };
  return <><Button busy={busy} aria-label={`Payout receipt of ${who}`} onClick={() => void open()}>Receipt</Button>{err && <span role="alert" className="text-danger">{err}</span>}</>;
}

function Ask({ kind, m, onClose, onDone }: { kind: 'wrong_payout' | 'send_back'; m: Member; onClose: () => void; onDone: () => Promise<unknown> }) {
  const [reason, setReason] = useState('');
  const s = useSubmit(() => api('POST', '/disbursements/requests', { kind, loan_id: m.loan_id, reason: reason.trim() }), () => void onDone());
  const wrong = kind === 'wrong_payout';
  return (
    <Dialog title={wrong ? `Wrong entry: ${m.full_name}` : `Send back: ${m.full_name}`} onClose={onClose}>
      <form onSubmit={s.submit} className="space-y-4">
        <p className="text-sm">{wrong ? 'The Admin checks it. If it is cancelled, this loan comes back to "To pay" and the old entry stays with a line through it.' : 'The Admin decides whether this loan is cancelled.'}</p>
        <Field label={wrong ? 'What is wrong?' : 'Why?'} required error={fieldErrors(s.error).reason}><Input maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <FormError error={s.error} />
        <Button type="submit" variant="primary" busy={s.busy} disabled={!reason.trim()}>Send to the Admin</Button>
      </form>
    </Dialog>
  );
}

// ---------- The one box ----------

interface Ready { amount: string; charges: { type: string; name: string; amount: string }[]; charges_total: string; first_due_date: string; instalment: string; payments: number; borrower: { full_name: string; customer_code: string; photo_file_id: string | null }; bank_accounts: { id: string; account_holder_name: string; bank_name: string; account_last4: string; ifsc: string }[] }
const NEW = 'new';
const istNow = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 16);

function GiveMoney({ m, way, adminReason, onClose, onDone }: { m: Member; way: Way; adminReason: boolean; onClose: () => void; onDone: () => Promise<unknown> }) {
  const r = useLoad(() => api<{ data: Ready }>('GET', `/disbursements/readiness?loan_id=${m.loan_id}`).then((x) => x.data), [m.loan_id]);
  return (
    <Dialog title="Give money" onClose={onClose}>
      {r.error ? <ErrorState error={r.error} onRetry={r.reload} /> : !r.data ? <Skeleton rows={4} /> : <GiveForm m={m} way={way} r={r.data} adminReason={adminReason} onDone={onDone} />}
    </Dialog>
  );
}

function GiveForm({ m, way, r, adminReason, onDone }: { m: Member; way: Way; r: Ready; adminReason: boolean; onDone: () => Promise<unknown> }) {
  const [account, setAccount] = useState(r.bank_accounts[0]?.id ?? NEW);
  const [bank, setBank] = useState({ holder: r.borrower.full_name, number: '', ifsc: '', bank_name: '' });
  const [upi, setUpi] = useState(m.payout?.upi_id ?? '');
  const [reference, setReference] = useState('');
  const [photo, setPhoto] = useState<string | null>(null);
  const [charges, setCharges] = useState('');
  const [admin, setAdmin] = useState('');
  const [given, setGiven] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [why, setWhy] = useState('');
  const due = useLoad(() => (given && given.slice(0, 10) !== istNow().slice(0, 10) ? api<{ data: { first_due_date: string } }>('GET', `/loans/${m.loan_id}/first-due?given_on=${given.slice(0, 10)}`).then((x) => x.data.first_due_date) : Promise.resolve(r.first_due_date)), [given?.slice(0, 10)]);
  // The same press sent twice carries the same key, so the server pays once. Another content is another press.
  const sent = useRef({ body: '', key: '' });
  const s = useSubmit(async () => {
    const body = {
      loan_id: m.loan_id,
      payment_method: way,
      ...(way === 'bank_transfer' ? (account === NEW ? { bank: { ...bank, ifsc: bank.ifsc.trim().toUpperCase() } } : { bank_account_id: account }) : {}),
      ...(way === 'upi' ? { upi_id: upi.trim() } : {}),
      ...(admin.trim() ? { admin_reason: admin.trim() } : {}),
      ...(given ? { given_at: `${given}:00+05:30` } : {}),
      ...(failed ? { reason: why.trim() } : { ...(way !== 'cash' ? { reference: reference.trim() } : {}), ...(photo ? { photo_file_id: photo } : {}), ...(charges ? { charges_mode: charges } : {}) }),
    };
    const text = JSON.stringify([failed, body]);
    if (sent.current.body !== text) sent.current = { body: text, key: uuid() };
    await afterScan(() => api('POST', failed ? '/disbursements/failed' : '/disbursements', body, { 'Idempotency-Key': sent.current.key }));
  }, () => void onDone());
  const fe = fieldErrors(s.error);
  const { setError } = s;
  useEffect(() => setError(null), [failed, setError]);
  return (
    <form className="space-y-4" onSubmit={(e: FormEvent) => void s.submit(e)}>
      <div className="flex items-center gap-4">
        {r.borrower.photo_file_id ? <StoredPhoto fileId={r.borrower.photo_file_id} purpose="Giving the money" alt={`Photo of ${r.borrower.full_name}`} className="size-24 rounded-card object-cover" /> : <span className="grid size-24 place-items-center rounded-card bg-primary-soft text-xs text-muted">No photo</span>}
        <div><p className="text-lg font-semibold">{r.borrower.full_name}</p><p className="font-mono text-sm text-muted">{r.borrower.customer_code}</p><p className="tabular mt-1 text-2xl font-semibold">{rupees(r.amount)}</p><p className="text-sm">{WAYS[way]}</p></div>
      </div>
      <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
        {r.charges.length === 0 ? <><dt className="text-muted">Charges</dt><dd className="tabular text-right">{rupees('0.00')}</dd></> : r.charges.map((c) => <div key={c.type} className="contents"><dt className="text-muted">{c.name}</dt><dd className="tabular text-right">{rupees(c.amount)}</dd></div>)}
        <dt className="text-muted">First due date</dt><dd className="text-right font-medium">{due.data ? fmtDate(due.data) : due.error ? 'not known' : '…'}</dd>
        <dt className="text-muted">Instalment</dt><dd className="tabular text-right font-medium">{rupees(r.instalment)} × {r.payments}</dd>
      </dl>
      {way === 'bank_transfer' && (
        <>
          {r.bank_accounts.length > 0 && <Field label="Bank account" required error={fe.bank_account_id}><Select value={account} onChange={(e) => setAccount(e.target.value)}>{r.bank_accounts.map((b) => <option key={b.id} value={b.id}>{b.bank_name} ending {b.account_last4}, {b.account_holder_name}</option>)}<option value={NEW}>Another account</option></Select></Field>}
          {account === NEW && (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Name on the account" required error={fe['bank.holder']}><Input value={bank.holder} maxLength={150} onChange={(e) => setBank({ ...bank, holder: e.target.value })} /></Field>
              <Field label="Account number" required error={fe['bank.number'] ?? fe.bank}><Input inputMode="numeric" autoComplete="off" maxLength={18} value={bank.number} onChange={(e) => setBank({ ...bank, number: e.target.value.replace(/\D/g, '') })} /></Field>
              <Field label="IFSC" required error={fe['bank.ifsc']}><Input autoComplete="off" maxLength={11} className="uppercase" value={bank.ifsc} onChange={(e) => setBank({ ...bank, ifsc: e.target.value })} /></Field>
              <Field label="Bank" required error={fe['bank.bank_name']}><Input maxLength={120} value={bank.bank_name} onChange={(e) => setBank({ ...bank, bank_name: e.target.value })} /></Field>
            </div>
          )}
        </>
      )}
      {way === 'upi' && <Field label="UPI ID" required error={fe.upi_id}><Input autoComplete="off" autoCapitalize="none" placeholder="name@bank" value={upi} onChange={(e) => setUpi(e.target.value)} /></Field>}
      {!failed && way !== 'cash' && <Field label="Reference number of the transfer" required error={fe.reference}><Input autoComplete="off" maxLength={64} value={reference} onChange={(e) => setReference(e.target.value)} /></Field>}
      {!failed && r.charges.length > 0 && <Field label={`${rupees(r.charges_total)} of charges received by`} required error={fe.charges_mode}><Select value={charges} onChange={(e) => setCharges(e.target.value)}><option value="">Choose</option><option value="cash">Cash</option><option value="upi">UPI</option></Select></Field>}
      {!failed && way === 'cash' && <PhotoField title="Photo with the money (optional)" fileId={photo} purpose="Payout photo" onSaved={async (id) => setPhoto(id)} />}
      {adminReason && <Field label="Why is the Branch Credit Manager not paying?" required error={fe.admin_reason}><Input maxLength={500} value={admin} onChange={(e) => setAdmin(e.target.value)} /></Field>}
      {given !== null ? <Field label="Given on" error={fe.given_at}><Input type="datetime-local" max={istNow()} value={given} onChange={(e) => setGiven(e.target.value || null)} /></Field> : <button type="button" className="min-h-11 text-sm text-primary underline" onClick={() => setGiven(istNow())}>Given earlier?</button>}
      {failed && <Field label="Why did it not go through?" required error={fe.reason}><Input autoFocus maxLength={500} value={why} onChange={(e) => setWhy(e.target.value)} /></Field>}
      <FormError error={s.error} />
      {failed ? (
        <div className="flex flex-wrap gap-2"><Button type="submit" variant="danger" busy={s.busy} disabled={!why.trim()}>Save: did not go through</Button><Button variant="ghost" onClick={() => setFailed(false)}>Back</Button></div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" variant="primary" className="grow" busy={s.busy}>Money given</Button>
          {way !== 'cash' && <Button variant="ghost" onClick={() => setFailed(true)}>Did not go through</Button>}
        </div>
      )}
    </form>
  );
}
