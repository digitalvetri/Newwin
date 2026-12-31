import { useRef, useState } from 'react';
import { Link } from 'react-router';
import { api, type List, uuid } from '../api';
import { useSession } from '../session';
import { rupees } from './loan-ui';
import { Button, Card, DataTable, Dialog, EmptyState, ErrorState, Field, fieldErrors, fmtDate, FormError, Input, Select, Skeleton, StatusBadge, useLoad, useSubmit } from './ui';

/** C-02: savings are the borrower's own money, given back in full when the loan is closed. */

interface Return { id: string | null; status: 'requested' | 'approved' | null; loan_id: string; loan_no: string; closed_at: string | null; customer_id: string; customer: string; customer_code: string; group_code: string | null; amount: string; requested_by: string | null; refused_why: string | null }

/** Closed loans that still hold savings, with the next step on each. Nothing is shown when there are none. */
export function SavingsToReturn() {
  const l = useLoad(() => api<List<Return>>('GET', '/savings/returns?limit=100'));
  if (l.error) return <ErrorState error={l.error} onRetry={l.reload} />;
  if (!l.data?.data.length) return null;
  return (
    <Card className="mt-6">
      <h2 className="mb-2">Savings to give back, {l.data.meta.total ?? l.data.data.length}</h2>
      <ul className="divide-y divide-line">
        {l.data.data.map((r) => (
          <li key={r.loan_id} aria-label={r.customer} className="grid gap-2 py-3 text-sm first:pt-0 last:pb-0 sm:grid-cols-[1fr_auto_auto] sm:items-center sm:gap-6">
            <span><Link className="font-semibold text-primary underline" to={`/customers/${r.customer_id}`}>{r.customer}</Link> <span className="font-mono text-xs text-muted">{r.customer_code}</span><span className="block text-muted">{r.loan_no}, closed {fmtDate(r.closed_at)}</span>{r.refused_why && <span className="block text-warning">Not approved: {r.refused_why}</span>}</span>
            <span className="tabular text-lg font-semibold">{rupees(r.amount)}</span>
            <ReturnStep r={r} onDone={l.reload} />
          </li>
        ))}
      </ul>
    </Card>
  );
}

export function ReturnStep({ r, onDone }: { r: Pick<Return, 'id' | 'status' | 'loan_id' | 'amount'> & { customer: string }; onDone: () => Promise<unknown> }) {
  const { can, session } = useSession();
  const [open, setOpen] = useState<'pay' | 'no' | null>(null);
  const office = can('disbursement.prepare') && session?.base_role !== 'ADMIN';
  const ask = useSubmit(() => api('POST', '/savings/returns', { loan_id: r.loan_id }), () => void onDone(), () => void onDone());
  const yes = useSubmit(() => api('POST', `/savings/returns/${r.id}/decide`, { decision: 'approved' }), () => void onDone(), () => void onDone());
  const done = async () => { setOpen(null); await onDone(); };
  return (
    <span className="flex flex-wrap items-center gap-2">
      {!r.status && (office ? <Button busy={ask.busy} onClick={(e) => void ask.submit(e)}>Ask to give back</Button> : <span className="text-muted">The Branch Credit Manager asks first</span>)}
      {r.status === 'requested' && (can('disbursement.authorise') ? <><Button variant="primary" busy={yes.busy} onClick={(e) => void yes.submit(e)}>Approve</Button><Button onClick={() => setOpen('no')}>Do not approve</Button></> : <StatusBadge status="With the Admin" tone="amber" />)}
      {r.status === 'approved' && (office ? <Button variant="primary" onClick={() => setOpen('pay')}>Give back</Button> : <StatusBadge status="Approved, to give back" tone="green" />)}
      <FormError error={ask.error ?? yes.error} />
      {open === 'no' && <No r={r} onClose={() => setOpen(null)} onDone={done} />}
      {open === 'pay' && <Pay r={r} onClose={() => setOpen(null)} onDone={done} />}
    </span>
  );
}

type Step = { r: Pick<Return, 'id' | 'amount'> & { customer: string }; onClose: () => void; onDone: () => Promise<unknown> };

function No({ r, onClose, onDone }: Step) {
  const [note, setNote] = useState('');
  const s = useSubmit(() => api('POST', `/savings/returns/${r.id}/decide`, { decision: 'rejected', note: note.trim() }), () => void onDone());
  return (
    <Dialog title={`Savings of ${r.customer}`} onClose={onClose}>
      <form className="space-y-4" onSubmit={s.submit}>
        <Field label="Why not?" required error={fieldErrors(s.error).note}><Input maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        <FormError error={s.error} />
        <Button type="submit" variant="danger" busy={s.busy} disabled={!note.trim()}>Do not approve</Button>
      </form>
    </Dialog>
  );
}

function Pay({ r, onClose, onDone }: Step) {
  const [way, setWay] = useState('cash');
  const [reference, setReference] = useState('');
  const sent = useRef({ body: '', key: '' });
  const s = useSubmit(() => {
    const body = { payment_mode: way, ...(way !== 'cash' ? { reference: reference.trim() } : {}) };
    const text = JSON.stringify(body);
    if (sent.current.body !== text) sent.current = { body: text, key: uuid() };
    return api('POST', `/savings/returns/${r.id}/pay`, body, { 'Idempotency-Key': sent.current.key });
  }, () => void onDone());
  return (
    <Dialog title={`Give back the savings of ${r.customer}`} onClose={onClose}>
      <form className="space-y-4" onSubmit={s.submit}>
        <p className="tabular text-2xl font-semibold">{rupees(r.amount)}</p>
        <Field label="How" required><Select value={way} onChange={(e) => setWay(e.target.value)}><option value="cash">Cash</option><option value="upi">UPI</option><option value="bank_transfer">Bank</option></Select></Field>
        {way !== 'cash' && <Field label="Reference number of the transfer" required error={fieldErrors(s.error).reference}><Input maxLength={64} value={reference} onChange={(e) => setReference(e.target.value)} /></Field>}
        <FormError error={s.error} />
        <Button type="submit" variant="primary" busy={s.busy} disabled={way !== 'cash' && !reference.trim()}>Money given back</Button>
      </form>
    </Dialog>
  );
}

interface Entry { id: string; loan_no: string; entry_type: string; debit: string; credit: string; value_date: string; by_name: string; payment_no: string | null; receipt_no: string | null; balance: string }
interface Saved { collected: string; returned: string; balance: string; loans: { loan_id: string; loan_no: string; loan_status: string; collected: string; returned: string; balance: string; return: { id: string; status: string; amount: string; decision_note: string | null } | null }[]; entries: Entry[] }
const ENTRY: Record<string, string> = { collected: 'Saved', collected_reversal: 'Wrong entry cancelled', returned: 'Given back', returned_reversal: 'Giving back cancelled' };

/** The balance and every entry, on the customer's page. */
export function CustomerSavings({ customerId, name }: { customerId: string; name: string }) {
  const x = useLoad(() => api<{ data: Saved }>('GET', `/savings/customers/${customerId}`).then((r) => r.data), [customerId]);
  if (x.error) return <ErrorState error={x.error} onRetry={x.reload} />;
  if (!x.data) return <Skeleton rows={2} />;
  const s = x.data;
  return (
    <>
      <dl className="mb-4 flex flex-wrap gap-x-8 gap-y-2 text-sm">
        {([['Savings balance', s.balance], ['Saved so far', s.collected], ['Given back', s.returned]] as const).map(([t, v]) => <div key={t}><dt className="text-muted">{t}</dt><dd className="tabular text-lg font-semibold">{rupees(v)}</dd></div>)}
      </dl>
      {s.loans.filter((l) => l.loan_status === 'closed' && Number(l.balance) > 0).map((l) => {
        const open = l.return && ['requested', 'approved'].includes(l.return.status) ? l.return : null;
        return <div key={l.loan_id} className="mb-3 flex flex-wrap items-center gap-3 text-sm"><span>{l.loan_no} is closed, <span className="tabular font-semibold">{rupees(l.balance)}</span> to give back{l.return?.status === 'rejected' && l.return.decision_note && <span className="block text-warning">Not approved: {l.return.decision_note}</span>}</span><ReturnStep r={{ id: open?.id ?? null, status: (open?.status ?? null) as Return['status'], loan_id: l.loan_id, amount: l.balance, customer: name }} onDone={x.reload} /></div>;
      })}
      <DataTable
        rows={s.entries}
        rowKey={(e) => e.id}
        empty={<EmptyState title="No savings yet">Whatever is paid above the loan amount due is saved here.</EmptyState>}
        columns={[
          { key: 'd', label: 'Date', render: (e) => fmtDate(e.value_date) },
          { key: 't', label: 'Entry', render: (e) => <>{ENTRY[e.entry_type] ?? e.entry_type}<span className="block text-xs text-muted">{e.loan_no}{e.receipt_no && `, ${e.receipt_no}`}</span></> },
          { key: 'i', label: 'In', align: 'right', render: (e) => (Number(e.credit) ? rupees(e.credit) : '') },
          { key: 'o', label: 'Out', align: 'right', render: (e) => (Number(e.debit) ? rupees(e.debit) : '') },
          { key: 'b', label: 'Balance', align: 'right', render: (e) => rupees(e.balance) },
          { key: 'w', label: 'By', render: (e) => e.by_name },
        ]}
      />
    </>
  );
}
