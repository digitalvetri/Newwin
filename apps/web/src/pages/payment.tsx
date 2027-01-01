import { counted } from '@newwin/contracts';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { api, openReceipt } from '../api';
import { rupees, toApiError, useSensitive } from '../components/loan-ui';
import { Button, Card, ErrorState, Field, fmtDate, fmtDateTime, FormError, Input, PageHeader, Skeleton, StatusBadge, useLoad } from '../components/ui';
import { useSession } from '../session';

export const HOW: Record<string, string> = { cash: 'Cash', upi: 'UPI', bank_transfer: 'Bank', other: 'Other' };

/** One payment and its receipt. Opened from Collection, the loan card and the reports. */

const PAY: Record<string, { text: string; tone: 'grey' | 'blue' | 'green' | 'amber' | 'red' }> = {
  posted: { text: 'Counted', tone: 'green' }, pending_confirmation: { text: 'To be checked', tone: 'amber' }, rejected: { text: 'Not received', tone: 'grey' }, reversed: { text: 'Cancelled', tone: 'red' },
  requested: { text: 'With the Admin', tone: 'amber' }, approved: { text: 'Cancelled', tone: 'red' }, kept: { text: 'Kept', tone: 'grey' },
};
export const PayStatus = ({ status }: { status: string }) => <StatusBadge status={PAY[status]?.text ?? status} tone={PAY[status]?.tone} />;

interface BalanceAfter { principal: string; interest_due: string; fees_and_penalties: string; total: string }
interface Split { loan: string; savings: string; savings_total: string }
/** C-02: loan, savings and savings total on their own lines. */
export function SplitLines({ s }: { s: Split }) {
  return (
    <dl className="mt-3 grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 border-t border-line pt-3 text-sm">
      {([['To the loan', s.loan], ['To savings', s.savings], ['Savings total', s.savings_total]] as const).map(([t, v]) => <div key={t} className="contents"><dt className="text-muted">{t}</dt><dd className="tabular text-right font-semibold">{rupees(v)}</dd></div>)}
    </dl>
  );
}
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

/** Print and, where the phone can share a file, Send. The first print is the original; later ones are marked by the button used. */
export function ReceiptButtons({ receiptNo, voided, name = true }: { receiptNo: string; voided?: boolean; name?: boolean }) {
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const { can } = useSession();
  const act = async (what: 'print' | 'copy' | 'send') => {
    // The tab opens on the press itself, before any waiting, or the browser blocks it.
    const tab = what === 'send' ? null : window.open('about:blank', '_blank');
    setErr(null);
    setBusy(what);
    try {
      const url = await openReceipt(receiptNo, what === 'copy');
      if (what === 'send') await navigator.share({ title: `Receipt ${receiptNo}`, files: [new File([await (await fetch(url)).blob()], `${receiptNo}.pdf`, { type: 'application/pdf' })] });
      else if (tab) tab.location.href = url;
      else window.location.assign(url);
    } catch (e) {
      tab?.close();
      if ((e as Error).name !== 'AbortError') { const x = toApiError(e); setErr(x.problem.detail ?? x.problem.title); }
    } finally {
      setBusy(null);
    }
  };
  const sends = typeof navigator.canShare === 'function' && navigator.canShare({ files: [new File([''], 'receipt.pdf', { type: 'application/pdf' })] });
  return (
    <div>
      {name && <p className="text-sm">Receipt <Link className="font-mono text-primary underline" to={`/collection/receipts/${receiptNo}`}>{receiptNo}</Link>{voided && <span className="ml-2 font-bold text-danger">CANCELLED</span>}</p>}
      {can('collection.record') && <div className="mt-1 flex flex-wrap gap-2">
        <Button busy={busy === 'print'} onClick={() => void act('print')}>{voided ? 'Print, marked VOID' : 'Print receipt'}</Button>
        {!voided && sends && <Button busy={busy === 'send'} onClick={() => void act('send')}>Send</Button>}
        {!voided && name && <Button variant="ghost" busy={busy === 'copy'} onClick={() => void act('copy')}>Print a copy</Button>}
      </div>}
      {err && <p className="mt-1 text-sm text-danger" role="alert">{err}</p>}
    </div>
  );
}

interface PaymentRow { id: string; payment_no: string; amount: string; payment_mode: string; transaction_reference: string | null; status: string; collected_at: string; value_date: string; loan_id: string; loan_no: string; customer: string; customer_code: string; group: string | null; collected_by_name: string; collected_by: string; receipt_no: string | null; voided_at: string | null; open_reversal_id: string | null; /** Why this user may not confirm it; null when they may, or when nothing waits. */ cannot_confirm: string | null; same_reference: { count: number; total: string } | null }
interface PaymentDetail extends PaymentRow {
  split: Split; allocations: { instalment_no: number | null; component: string; amount: string }[];
  principal_outstanding: string;
  paid_by_name: string | null; remarks: string | null;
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
  const act = useSensitive(() => void p.reload());
  if (p.loading && !p.data) return <Skeleton />;
  if (p.error) return <ErrorState error={p.error} onRetry={p.reload} />;
  const x = p.data!;
  const open = x.reversals.find((r) => r.status === 'requested');
  const mineOpen = open && x.reversals.length > 0 && open.requested_by === session?.full_name;
  return (
    <>
      <PageHeader title={`Payment ${x.payment_no}`} crumbs={['Collection', x.payment_no]}>
        <PayStatus status={x.status} /> · {x.customer} · <span className="font-mono">{x.loan_no}</span>
      </PageHeader>
      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-muted">Amount</dt><dd className="tabular font-semibold">{rupees(x.amount)}</dd>
            <dt className="text-muted">How</dt><dd>{HOW[x.payment_mode] ?? x.payment_mode}{x.transaction_reference && <> · <span className="font-mono">{x.transaction_reference}</span></>}</dd>
            {x.same_reference && x.same_reference.count > 1 && (<><dt className="text-muted">Same reference</dt><dd className="text-warning">{counted(x.same_reference.count, 'payment')} share it, total {rupees(x.same_reference.total)}. Check the statement shows that total.</dd></>)}
            <dt className="text-muted">Taken</dt><dd>{fmtDateTime(x.collected_at)} by {x.collected_by_name}</dd>
            {x.paid_by_name && (<><dt className="text-muted">Paid by</dt><dd>{x.paid_by_name}</dd></>)}
            <dt className="text-muted">Date</dt><dd>{fmtDate(x.value_date)}</dd>
            {x.remarks && (<><dt className="text-muted">Note</dt><dd>{x.remarks}</dd></>)}
            <dt className="text-muted">Principal outstanding now</dt><dd className="tabular">{rupees(x.principal_outstanding)}</dd>
            {x.confirmation && (<><dt className="text-muted">{x.confirmation.decision === 'posted' ? 'Money received, checked by' : 'Not received, checked by'}</dt><dd>{x.confirmation.decided_by}, {fmtDateTime(x.confirmation.decided_at)}{x.confirmation.remarks ? ` – ${x.confirmation.remarks}` : ''}</dd></>)}
          </dl>
          {x.allocations.length > 0 && (
            <ul className="mt-2 text-sm">{x.allocations.map((a, i) => <li key={i}>Instalment {a.instalment_no} {a.component}: <span className="tabular">{rupees(a.amount)}</span></li>)}</ul>
          )}
          {x.status === 'posted' && <SplitLines s={x.split} />}
          {x.receipt_no && <ReceiptButtons receiptNo={x.receipt_no} voided={!!x.voided_at} />}
        </Card>
        <Card>
          {x.status === 'pending_confirmation' && x.cannot_confirm && (
            <p className="mb-4 text-sm text-warning">To be checked on the bank statement. {x.cannot_confirm}.</p>
          )}
          {x.status === 'pending_confirmation' && can('collection.confirm') && !x.cannot_confirm && (
            <div className="mb-4">
              <h2 className="mb-2 font-semibold">Is the money on the bank statement?</h2>
              <Field label="Remarks"><Input value={remarks} onChange={(e) => setRemarks(e.target.value)} /></Field>
              <div className="mt-2 flex gap-2">
                <Button variant="primary" busy={act.busy} onClick={() => act.run(async () => { await api('POST', `/collections/${x.id}/confirm`, { decision: 'posted', ...(remarks ? { remarks } : {}) }); await p.reload(); })}>Money received</Button>
                <Button variant="danger" busy={act.busy} onClick={() => act.run(async () => { await api('POST', `/collections/${x.id}/confirm`, { decision: 'rejected', ...(remarks ? { remarks } : {}) }); await p.reload(); })}>Not received</Button>
              </div>
            </div>
          )}
          <h2 className="mb-2 font-semibold">Wrong entry</h2>
          {x.reversals.length === 0 && <p className="text-sm text-muted">None.</p>}
          <ol className="space-y-2 text-sm">
            {x.reversals.map((r) => (
              <li key={r.id} className="rounded-card border border-line p-2">
                <p><PayStatus status={r.status === 'rejected' ? 'kept' : r.status} /> {r.reason}</p>
                <p className="text-muted">Asked by {r.requested_by}, {fmtDateTime(r.requested_at)}{r.decided_by && ` · answered by ${r.decided_by}`}{r.decision_remarks ? ` – ${r.decision_remarks}` : ''}</p>
                {r.status === 'requested' && can('reversal.decide') && (
                  mineOpen ? <p className="text-warning">You asked for this, so another person must answer.</p> : (
                    <div className="mt-2 flex gap-2">
                      <Button variant="danger" busy={act.busy} onClick={() => act.run(async () => { await api('POST', `/reversal-requests/${r.id}/decide`, { decision: 'approved' }); await p.reload(); })}>Cancel this payment</Button>
                      <Button busy={act.busy} onClick={() => act.run(async () => { await api('POST', `/reversal-requests/${r.id}/decide`, { decision: 'rejected' }); await p.reload(); })}>Keep it</Button>
                    </div>
                  )
                )}
              </li>
            ))}
          </ol>
          {x.status === 'posted' && !open && can('reversal.request') && (
            <div className="mt-3">
              <Field label="What is wrong?" required hint="The Admin checks it. If it is cancelled, it stays here with a line through it; then enter the right payment as a new one."><Input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
              <Button className="mt-2" disabled={!reason.trim()} busy={act.busy} onClick={() => act.run(async () => { await api('POST', `/collections/${x.id}/reversal-requests`, { reason }); setReason(''); await p.reload(); })}>Send to the Admin</Button>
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

interface ReceiptDetail { receipt_no: string; issued_at: string; amount: string; balance_after: BalanceAfter; voided_at: string | null; void_reason: string | null; payment_id: string; payment_no: string; payment_mode: string; transaction_reference: string | null; payment_status: string; loan_no: string; customer: string; customer_code: string; group: string | null; collected_by: string; value_date: string; document_status: string | null; split: Split; allocations: { instalment_no: number | null; component: string; amount: string }[] }

export function ReceiptPage() {
  const { no } = useParams();
  const r = useLoad(() => api<{ data: ReceiptDetail }>('GET', `/receipts/${encodeURIComponent(no ?? '')}`).then((x) => x.data), [no]);
  if (r.loading && !r.data) return <Skeleton />;
  if (r.error) return <ErrorState error={r.error} onRetry={r.reload} />;
  const x = r.data!;
  return (
    <>
      <PageHeader title={`Receipt ${x.receipt_no}`} crumbs={['Collection', 'Receipt']}>
        {x.voided_at ? <span className="font-bold text-danger">Cancelled: {x.void_reason}</span> : <PayStatus status={x.payment_status} />}
      </PageHeader>
      <Card>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="text-muted">Borrower</dt><dd>{x.customer} <span className="font-mono text-xs">{x.customer_code}</span></dd>
          <dt className="text-muted">Loan</dt><dd className="font-mono">{x.loan_no}{x.group ? ` · ${x.group}` : ''}</dd>
          <dt className="text-muted">Amount</dt><dd className="tabular font-semibold">{rupees(x.amount)}</dd>
          <dt className="text-muted">How</dt><dd>{HOW[x.payment_mode] ?? x.payment_mode}{x.transaction_reference ? ` · ${x.transaction_reference}` : ''}</dd>
          <dt className="text-muted">Date</dt><dd>{fmtDate(x.value_date)}</dd>
          <dt className="text-muted">Taken by</dt><dd>{x.collected_by}</dd>
                  </dl>
        <ul className="mt-2 text-sm">{x.allocations.map((a, i) => <li key={i}>Instalment {a.instalment_no} {a.component}: <span className="tabular">{rupees(a.amount)}</span></li>)}</ul>
        <SplitLines s={x.split} />
        <BalanceLines b={x.balance_after} />
        <ReceiptButtons receiptNo={x.receipt_no} voided={!!x.voided_at} />
        <Link className="mt-3 inline-block text-sm text-primary underline" to={`/collection/payments/${x.payment_id}`}>Payment {x.payment_no}</Link>
      </Card>
    </>
  );
}
