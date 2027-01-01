import { counted, isMoneyAboveZero, typedMoney } from '@newwin/contracts';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError, type List, uuid } from '../api';
import { useSession } from '../session';
import { rupees } from './loan-ui';
import { Button, cx, Dialog, ErrorState, Field, fieldErrors, fmtDate, fmtDateTime, FormError, Input, Select, Skeleton, useKey, useLoad, useSubmit } from './ui';

/** C-28: the small boxes over the Collection list. Each one is about one person's loan. */
export interface Person { loan_id: string; customer: string; customer_code: string }

const istNow = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 16);
const iso = (local: string) => `${local}:00+05:30`;

interface Quote { payments: number; taken_today: { amount: string; at: string; by: string } | null; due: string; ahead: { count: number; amount: string }; full: string; loan: string; savings: string; still_due: string; savings_total: string; savings_after: string; coming: { instalment_no: number; due_date: string; amount: string }[]; pending_confirmation: string }
export interface Saved { payment_id: string; payment_no: string; status: string; receipt_no: string | null; split: { loan: string; savings: string; savings_total: string }; person: string; amount: string }

const WAYS = [['cash', 'Cash'], ['upi', 'UPI'], ['bank_transfer', 'Bank']] as const;

export function CollectBox({ who, onClose, onSaved }: { who: Person; onClose: () => void; onSaved: (s: Saved) => void }) {
  const [next, setNext] = useState(0);
  // null: nobody typed yet, so the box holds what is due.
  const [typed, setTyped] = useState<string | null>(null);
  const [asked, setAsked] = useState<string | null>(null);
  const [way, setWay] = useState('cash');
  const [reference, setReference] = useState('');
  const [more, setMore] = useState(false);
  const [paidBy, setPaidBy] = useState('');
  const [at, setAt] = useState('');
  const [note, setNote] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setAsked(typed !== null && isMoneyAboveZero(typed) ? typedMoney(typed) : null), 200);
    return () => clearTimeout(t);
  }, [typed]);
  const q = useLoad(() => api<{ data: Quote }>('GET', `/collections/quote/${who.loan_id}?next_payments=${next}${asked ? `&amount=${asked}` : ''}${at ? `&date=${at.slice(0, 10)}` : ''}`).then((r) => r.data), [who.loan_id, next, asked, at.slice(0, 10)]);
  const sent = useRef({ body: '', key: '', client: '', at: '' });
  // The number of payments when the box was opened. It moves on only after the person was told of a new one.
  const before = useRef<{ n: number; told: boolean } | null>(null);
  useEffect(() => { if (q.data && (!before.current || before.current.told)) before.current = { n: q.data.payments, told: false }; }, [q.data]);
  const amount = typed ?? (q.data && Number(q.data.full) > 0 ? q.data.full : '');
  const s = useSubmit(async () => {
    const what = { loan_id: who.loan_id, amount: typedMoney(amount), payment_mode: way, ...(way !== 'cash' ? { transaction_reference: reference.trim() } : {}), ...(paidBy.trim() ? { paid_by_name: paidBy.trim() } : {}), ...(note.trim() ? { remarks: note.trim() } : {}), ...(next ? { next_payments: next } : {}), payments_before: before.current!.n };
    const text = JSON.stringify([what, at]);
    // The same press sent again (slow line, double press) is recognised and saved once.
    if (sent.current.body !== text) sent.current = { body: text, key: uuid(), client: uuid(), at: at ? iso(at) : new Date().toISOString() };
    const r = await api<{ data: Omit<Saved, 'person' | 'amount'> }>('POST', '/collections', { ...what, client_uuid: sent.current.client, collected_at: sent.current.at }, { 'Idempotency-Key': sent.current.key });
    onSaved({ ...r.data, person: who.customer, amount: what.amount });
  }, () => undefined, (e) => {
    if (e.problem.code === 'loan_changed') before.current!.told = true;
    void q.reload();
  });
  const fe = fieldErrors(s.error);
  const x = q.data;
  const gap = x?.coming.length ? (Date.parse(x.coming[1]?.due_date ?? x.coming[0]!.due_date) - (x.coming[1] ? Date.parse(x.coming[0]!.due_date) : Date.now())) / 86_400_000 : 0;
  const nextName = gap <= 8 ? 'Next week too' : 'Next payment too';
  return (
    <Dialog title={`Collect from ${who.customer}`} onClose={onClose}>
      {q.error && !x ? <ErrorState error={q.error} onRetry={q.reload} /> : !x ? <Skeleton rows={4} /> : (
        <form className="space-y-4" onSubmit={s.submit}>
          <Field label="Amount" required error={fe.amount ?? (typed?.trim() && !isMoneyAboveZero(typed) ? 'Type an amount above zero, such as 500' : undefined)}><Input inputMode="decimal" autoComplete="off" className="tabular !h-14 !text-2xl font-semibold" value={amount} onFocus={(e) => e.target.select()} onChange={(e) => setTyped(e.target.value)} /></Field>
          <div role="radiogroup" aria-label="How" className="grid grid-cols-3 gap-2">
            {WAYS.map(([k, t]) => <button key={k} type="button" role="radio" aria-checked={way === k} onClick={() => setWay(k)} className={cx('min-h-12 rounded-[var(--radius-control)] border text-sm font-semibold', way === k ? 'border-primary bg-primary text-white' : 'border-line bg-surface')}>{t}</button>)}
          </div>
          {way !== 'cash' && <Field label="Reference number" required error={fe.transaction_reference} hint="It is counted when the money is seen on the bank statement."><Input autoComplete="off" value={reference} onChange={(e) => setReference(e.target.value)} /></Field>}
          {x.taken_today && <p className="text-sm text-warning"><span className="tabular">{rupees(x.taken_today.amount)}</span> was already entered today at {x.taken_today.at} by {x.taken_today.by}.</p>}
          {Number(x.pending_confirmation) > 0 && <p className="text-sm text-warning"><span className="tabular">{rupees(x.pending_confirmation)}</span> of this person still waits to be checked.</p>}
          <dl aria-live="polite" className={cx('grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 rounded-card bg-primary-soft p-3 text-sm', q.loading && 'opacity-60')}>
            <dt>To the loan{Number(x.still_due) > 0 && <span className="block text-xs text-warning">{rupees(x.still_due)} still due</span>}</dt><dd className="tabular text-right font-semibold">{rupees(x.loan)}</dd>
            <dt>To savings<span className="block text-xs text-muted">Savings total {rupees(x.savings_after)}</span></dt><dd className="tabular text-right font-semibold">{rupees(x.savings)}</dd>
          </dl>
          {x.coming.length > 0 && (
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <label className="inline-flex min-h-11 items-center gap-2"><input type="checkbox" className="size-5 accent-primary" checked={next > 0} onChange={(e) => { setNext(e.target.checked ? 1 : 0); setTyped(null); }} />{nextName}</label>
              {next > 0 && <><Select aria-label="How many payments ahead" className="!w-20" value={next} onChange={(e) => { setNext(Number(e.target.value)); setTyped(null); }}>{x.coming.map((c, i) => <option key={c.instalment_no} value={i + 1}>{i + 1}</option>)}</Select><span className="text-muted">{counted(x.ahead.count, 'payment')}, <span className="tabular">{rupees(x.ahead.amount)}</span>, up to {fmtDate(x.coming[next - 1]?.due_date)}</span></>}
            </div>
          )}
          {more ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Paid by, if another person" error={fe.paid_by_name}><Input value={paidBy} onChange={(e) => setPaidBy(e.target.value)} /></Field>
              <Field label="Taken at another time" error={fe.collected_at}><Input type="datetime-local" max={istNow()} value={at} onChange={(e) => setAt(e.target.value)} /></Field>
              <Field label="Note" error={fe.remarks}><Input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
            </div>
          ) : <button type="button" className="min-h-11 text-sm text-primary underline" onClick={() => setMore(true)}>Paid by another person, or earlier?</button>}
          <FormError error={s.error} />
          <Button type="submit" variant="primary" className="!min-h-12 w-full" busy={s.busy} disabled={!isMoneyAboveZero(amount)}>Save{isMoneyAboveZero(amount) && ` ${rupees(typedMoney(amount))}`}</Button>
        </form>
      )}
    </Dialog>
  );
}

const REASONS = [['not_available', 'Not at home'], ['promise_to_pay', 'Promised to pay later'], ['hardship', 'Has no money now'], ['dispute', 'Does not agree with the amount'], ['other', 'Another reason']] as const;
export const reasonName = (v: string | null | undefined) => REASONS.find(([k]) => k === v)?.[1] ?? (v === 'paid' ? 'Paid' : v ?? '');

/** The server asks for a reason only when it is outside the contact hours. */
const outside = (e: ApiError | null) => e?.problem.code === 'outside_contact_hours';

export function NotPaidBox({ who, onClose, onDone }: { who: Person; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [date, setDate] = useState('');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [late, setLate] = useState('');
  const [needs, setNeeds] = useState(false);
  const key = useKey();
  const s = useSubmit(() => {
    const body = { loan_id: who.loan_id, reason, ...(date ? { promised_date: date } : {}), ...(amount.trim() ? { promised_amount: typedMoney(amount) } : {}), ...(note.trim() ? { notes: note.trim() } : {}), ...(late.trim() ? { outside_hours_reason: late.trim() } : {}) };
    return api('POST', '/collections/not-paid', body, key.of(body));
  }, onDone);
  useEffect(() => { if (outside(s.error)) setNeeds(true); }, [s.error]);
  const fe = fieldErrors(s.error);
  return (
    <Dialog title={`${who.customer} did not pay`} onClose={onClose}>
      <form className="space-y-4" onSubmit={s.submit}>
        <Field label="Why?" required error={fe.reason}><Select value={reason} onChange={(e) => setReason(e.target.value)}><option value="">Choose</option>{REASONS.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</Select></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Promised date" required={reason === 'promise_to_pay'} error={fe.promised_date}><Input type="date" min={istNow().slice(0, 10)} value={date} onChange={(e) => setDate(e.target.value)} /></Field>
          <Field label="Promised amount" error={fe.promised_amount}><Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
        </div>
        <Field label="Note" error={fe.notes}><Input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        {needs && <Field label="Why outside the contact hours?" required error={fe.outside_hours_reason}><Input value={late} onChange={(e) => setLate(e.target.value)} /></Field>}
        <FormError error={s.error} />
        <Button type="submit" variant="primary" busy={s.busy} disabled={!reason || (reason === 'promise_to_pay' && !date)}>Save</Button>
      </form>
    </Dialog>
  );
}

interface Followup { id: string; channel: string; contacted_at: string; outcome: string; promised_amount: string | null; promised_date: string | null; next_followup_at: string | null; notes: string | null; outside_hours_reason: string | null; recorded_by: string }
const CHANNELS: Record<string, string> = { phone: 'Call', visit: 'Visit', whatsapp: 'WhatsApp message', sms: 'SMS', meeting: 'At the meeting' };

/** Add a follow-up, and all of them with date and name. */
export function FollowupBox({ who, onClose, onDone }: { who: Person; onClose: () => void; onDone: () => void }) {
  const { can } = useSession();
  const h = useLoad(() => api<List<Followup>>('GET', `/loans/${who.loan_id}/followups?limit=100`), [who.loan_id]);
  const blank = { channel: 'phone', outcome: '', at: '', date: '', amount: '', next: '', notes: '', late: '' };
  const [f, setF] = useState(blank);
  const [needs, setNeeds] = useState(false);
  const [saved, setSaved] = useState<string[] | null>(null);
  const set = (x: Partial<typeof blank>) => { setSaved(null); setF({ ...f, ...x }); };
  const key = useKey();
  // "Now" is the first press, also when it has to be sent again.
  const pressed = useRef({ form: '', at: '' });
  const s = useSubmit(async () => {
    const form = JSON.stringify(f);
    if (pressed.current.form !== form) pressed.current = { form, at: new Date().toISOString() };
    // A date typed for a promise goes only with a promise.
    const promised = f.outcome === 'promise_to_pay' && f.date;
    const body = {
      loan_id: who.loan_id, channel: f.channel, outcome: f.outcome, contacted_at: f.at ? iso(f.at) : pressed.current.at,
      ...(promised ? { promised_date: f.date } : {}), ...(promised && f.amount.trim() ? { promised_amount: typedMoney(f.amount) } : {}), ...(f.next ? { next_followup_at: iso(`${f.next}T09:00`) } : {}), ...(f.notes.trim() ? { notes: f.notes.trim() } : {}), ...(f.late.trim() ? { outside_hours_reason: f.late.trim() } : {}),
    };
    const r = await api<{ data: { warnings: string[] } }>('POST', '/followups', body, key.of(body));
    key.done();
    pressed.current = { form: '', at: '' };
    setSaved(r.data.warnings);
    setF(blank);
    setNeeds(false);
    await h.reload();
  }, onDone);
  useEffect(() => { if (outside(s.error)) setNeeds(true); }, [s.error]);
  const fe = fieldErrors(s.error);
  return (
    <Dialog wide title={`Follow-up: ${who.customer}`} onClose={onClose}>
      <div className="grid gap-6 md:grid-cols-2">
        {can('followup.write') && (
          <form className="space-y-3" onSubmit={s.submit}>
            <Field label="How" required><Select value={f.channel} onChange={(e) => set({ channel: e.target.value })}>{Object.entries(CHANNELS).map(([k, t]) => <option key={k} value={k}>{t}</option>)}</Select></Field>
            <Field label="Result" required error={fe.outcome}><Select value={f.outcome} onChange={(e) => set({ outcome: e.target.value })}><option value="">Choose</option>{REASONS.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</Select></Field>
            {f.outcome === 'promise_to_pay' && <div className="grid grid-cols-2 gap-3"><Field label="Promised date" required error={fe.promised_date}><Input type="date" min={istNow().slice(0, 10)} value={f.date} onChange={(e) => set({ date: e.target.value })} /></Field><Field label="Amount" error={fe.promised_amount}><Input inputMode="decimal" value={f.amount} onChange={(e) => set({ amount: e.target.value })} /></Field></div>}
            <Field label="What was said" error={fe.notes}><Input value={f.notes} onChange={(e) => set({ notes: e.target.value })} /></Field>
            <div className="grid grid-cols-2 gap-3"><Field label="Next date" error={fe.next_followup_at}><Input type="date" min={istNow().slice(0, 10)} value={f.next} onChange={(e) => set({ next: e.target.value })} /></Field><Field label="At another time" error={fe.contacted_at}><Input type="datetime-local" max={istNow()} value={f.at} onChange={(e) => set({ at: e.target.value })} /></Field></div>
            {needs && <Field label="Why outside the contact hours?" required error={fe.outside_hours_reason}><Input value={f.late} onChange={(e) => set({ late: e.target.value })} /></Field>}
            <FormError error={s.error} />
            {saved && <div role="status" className="text-sm"><p className="font-semibold text-success">Saved</p>{saved.map((w) => <p key={w} className="text-warning">{w}</p>)}</div>}
            <Button type="submit" variant="primary" busy={s.busy} disabled={!f.outcome || (f.outcome === 'promise_to_pay' && !f.date)}>Save follow-up</Button>
          </form>
        )}
        <div>
          <h3 className="mb-2 text-sm font-semibold">All follow-ups</h3>
          {h.error ? <ErrorState error={h.error} onRetry={h.reload} /> : !h.data ? <Skeleton rows={3} /> : h.data.data.length === 0 ? <p className="text-sm text-muted">None yet</p> : (
            <ol className="divide-y divide-line text-sm">
              {h.data.data.map((x) => (
                <li key={x.id} className="py-2 first:pt-0">
                  <p className="font-medium">{reasonName(x.outcome)}</p>
                  <p className="text-muted">{CHANNELS[x.channel] ?? x.channel}, {fmtDateTime(x.contacted_at)}, {x.recorded_by}</p>
                  {x.promised_date && <p>Promised {x.promised_amount ? `${rupees(x.promised_amount)} ` : ''}by {fmtDate(x.promised_date)}</p>}
                  {x.notes && <p>{x.notes}</p>}
                  {x.next_followup_at && <p className="text-muted">Next: {fmtDate(x.next_followup_at)}</p>}
                  {x.outside_hours_reason && <p className="text-warning">Outside the contact hours: {x.outside_hours_reason}</p>}
                </li>
              ))}
            </ol>
          )}
        </div>
      </div>
    </Dialog>
  );
}

/** "Wrong entry" on a payment. */
export function WrongEntryBox({ paymentId, title, onClose, onDone }: { paymentId: string; title: string; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const s = useSubmit(() => api('POST', `/collections/${paymentId}/reversal-requests`, { reason: reason.trim() }), onDone);
  return (
    <Dialog title={title} onClose={onClose}>
      <form className="space-y-4" onSubmit={s.submit}>
        <p className="text-sm">The Admin checks it. If it is cancelled, it stays with a line through it, and you enter the right payment.</p>
        <Field label="What is wrong?" required error={fieldErrors(s.error).reason}><Input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <FormError error={s.error} />
        <Button type="submit" variant="primary" busy={s.busy} disabled={!reason.trim()}>Send to the Admin</Button>
      </form>
    </Dialog>
  );
}
