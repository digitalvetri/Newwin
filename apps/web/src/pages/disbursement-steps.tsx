import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api } from '../api';
import { rupees, useSensitive } from '../components/loan-ui';
import { Button, Card, cx, ErrorState, Field, fieldErrors, FormError, Input, Select, Skeleton, StatusBadge, useLoad } from '../components/ui';
import { useSession } from '../session';
import { Authorise, EvidenceLink, RecordResult, Retry, SignedCopy, WhoAuthorises, type DisbDetail, type GenDoc, type LoanDetail } from './disbursement';

/**
 * Decision 0018: paying an approved loan, one step at a time. Only the current step is open and it
 * says what is missing. The server's rules are unchanged; this screen only explains them.
 */

interface RequiredDoc { code: string; signed: boolean; template_active: boolean; draft: { id: string; version: number; name: string } | null }
interface Readiness {
  sanctioned_amount: string; fee_deducted: string; net_amount: string; policy: string; documents: RequiredDoc[];
  separate_people: boolean; sanctioned_by: string | null; sanctioned_by_name: string | null; authorisers: string[];
  bank_accounts: { id: string; bank_name: string; account_last4: string; ifsc: string; is_primary: boolean }[];
}

const DOC_NAME: Record<string, string> = { INCOME_GEN_APPLICATION: 'application form' };
const docName = (code: string) => DOC_NAME[code] ?? code.replace(/_/g, ' ').toLowerCase();

export function GuidedDisbursement({ loan, currentId, onChanged }: { loan: LoanDetail; currentId: string | null; onChanged: () => Promise<void> }) {
  const { session } = useSession();
  const me = session?.user_id;
  const r = useLoad(() => api<{ data: Readiness }>('GET', `/disbursements/readiness?loan_id=${loan.id}`).then((x) => x.data), [loan.id]);
  const d = useLoad(() => (currentId ? api<{ data: DisbDetail }>('GET', `/disbursements/${currentId}`).then((x) => x.data) : Promise.resolve(null)), [currentId]);
  const loaded = !!r.data && (!currentId || !!d.data);
  const signed = !!r.data?.documents.every((doc) => doc.signed);
  const pay = currentId ? d.data : null;
  const now = !loaded ? null : pay ? (pay.status === 'processing' ? 4 : 3) : signed ? 2 : 1;
  // Finishing a step brings the next one into view; opening the page does not move it.
  const seen = useRef<number | null>(null);
  useEffect(() => {
    if (now === null) return;
    if (seen.current !== null && seen.current !== now) document.querySelector('li[aria-current="step"]')?.scrollIntoView({ block: 'center' });
    seen.current = now;
  }, [now]);
  const error = r.error ?? d.error;
  if (error) return <ErrorState error={error} onRetry={async () => { await r.reload(); await d.reload(); }} />;
  if (!r.data || now === null) return <Skeleton rows={4} />;
  const x = r.data;
  const refresh = async () => { await d.reload(); await onChanged(); };
  return (
    <>
      <h2 className="mb-3 text-lg font-semibold">Give the money to {loan.full_name}: {rupees(pay?.net_amount ?? x.net_amount)}</h2>
      <ol className="space-y-3">
        <Step n={1} now={now} title="Signed form" done={x.documents.length ? 'Signed copy uploaded' : 'No signed form is required'}>
          {x.documents.map((doc) => <FormStep key={doc.code} doc={doc} loan={loan} onChanged={r.reload} />)}
        </Step>
        <Step n={2} now={now} title="Prepare the payment" done={pay && `${pay.disbursement_no} · ${rupees(pay.net_amount)} by ${pay.payment_method?.replace('_', ' ')} to ${pay.beneficiary_name} · prepared by ${pay.prepared_by_name}`} later="Choose how you will pay. No money moves yet.">
          <PrepareStep loan={loan} x={x} me={me} onDone={onChanged} />
        </Step>
        <Step n={3} now={now} title="Authorise" done={pay && `Authorised by ${pay.authorised_by_name}`} later={x.separate_people ? <>A different admin confirms the amount. {x.authorisers.length === 0 && me === x.sanctioned_by && <WhoAuthorises names={[]} />}</> : 'An admin confirms the amount.'}>
          {pay?.status === 'failed' ? (
            <>
              <p className="mb-2 text-sm text-danger">The last payment failed: {pay.attempts.at(-1)?.failure_reason ?? 'no reason recorded'}</p>
              <Retry d={pay} onDone={refresh} bare />
            </>
          ) : pay && <Authorise d={pay} me={me} onDone={refresh} bare />}
        </Step>
        <Step n={4} now={now} title="Pay and record it" later="Pay the borrower, then enter the receipt, the proof and the first due date.">
          {pay && (
            <>
              <p className="mb-3 text-sm">Pay {pay.beneficiary_name} <strong>{rupees(pay.net_amount)}</strong> now, outside this app. Then record it here. The loan becomes active and the weekly schedule is made.</p>
              <RecordResult d={pay} onDone={refresh} bare />
            </>
          )}
        </Step>
      </ol>
    </>
  );
}

function Step({ n, now, title, done, later, children }: { n: number; now: number; title: string; done?: ReactNode; later?: ReactNode; children: ReactNode }) {
  const state = n < now ? 'done' : n === now ? 'now' : 'later';
  return (
    <li aria-current={state === 'now' ? 'step' : undefined}>
      <Card className={cx(state === 'now' && 'border-primary')}>
        <div className="flex items-start gap-3">
          <span aria-hidden className={cx('flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-semibold', state === 'done' ? 'bg-success text-white' : state === 'now' ? 'bg-primary text-white' : 'border border-line text-muted')}>{state === 'done' ? '✓' : n}</span>
          <div className="min-w-0 flex-1">
            <div className="flex min-h-8 flex-wrap items-center gap-2">
              <h3 className={cx('font-semibold', state === 'later' && 'text-muted')}>{title}</h3>
              {state !== 'later' && <StatusBadge status={state === 'done' ? 'done' : 'do this now'} tone={state === 'done' ? 'green' : 'amber'} />}
            </div>
            {state === 'done' && <p className="text-sm text-muted">{done}</p>}
            {state === 'later' && <div className="text-sm text-muted">{later}</div>}
            {state === 'now' && <div className="mt-2">{children}</div>}
          </div>
        </div>
      </Card>
    </li>
  );
}

function FormStep({ doc, loan, onChanged }: { doc: RequiredDoc; loan: LoanDetail; onChanged: () => Promise<void> }) {
  const { can } = useSession();
  const docs = useLoad(() => api<{ data: GenDoc[] }>('GET', `/documents/generated?loan_id=${loan.id}`).then((x) => x.data.filter((g) => g.template_code === doc.code && !g.voided_at)), [loan.id, doc.code]);
  const act = useSensitive();
  const [signing, setSigning] = useState(false);
  // Newest first. A ready form wins over a newer failed try.
  const form = docs.data?.find((g) => g.status === 'ready') ?? docs.data?.[0];
  const status = form?.status;
  useEffect(() => {
    if (status !== 'queued') return;
    const t = setTimeout(() => void docs.reload(), 2000);
    return () => clearTimeout(t);
  }, [docs.data, status]); // eslint-disable-line react-hooks/exhaustive-deps
  const name = docName(doc.code);
  if (doc.signed) return <p className="text-sm">✓ The signed {name} is uploaded.</p>;
  if (docs.error) return <ErrorState error={docs.error} onRetry={docs.reload} />;
  if (!docs.data) return <Skeleton rows={1} />;
  if (!doc.template_active && status !== 'ready') return <SwitchOn doc={doc} name={name} onDone={onChanged} />;
  return (
    <div className="text-sm">
      {status === 'ready' && form ? (
        <>
          <ol className="mb-3 list-decimal space-y-1 pl-5">
            <li>{form.file_id && <EvidenceLink fileId={form.file_id} label={`Open the ${name} and print it`} purpose="Print the form for signing" />}</li>
            <li>Get {loan.full_name} to sign it.</li>
            <li>Take a clear photo or scan of the signed page and upload it.</li>
          </ol>
          {!signing && can('document.upload') && <Button variant="primary" onClick={() => setSigning(true)}>Upload signed copy</Button>}
          {signing && <SignedCopy doc={form} signerName={loan.full_name} onCancel={() => setSigning(false)} onDone={async () => { setSigning(false); await onChanged(); }} />}
        </>
      ) : status === 'queued' ? (
        <p role="status">Making the {name}…</p>
      ) : (
        <>
          <p className="mb-3">{loan.full_name} must sign the {name} before the money is given.</p>
          {status === 'failed' && <p className="mb-2 text-danger">The form could not be made: {form?.error_message ?? 'no reason recorded'}</p>}
          {can('generated_document.create') ? (
            <Button variant="primary" busy={act.busy} onClick={() => void act.run(async () => { await api('POST', '/documents/generate', { template_code: doc.code, loan_id: loan.id }); await docs.reload(); })}>{status === 'failed' ? 'Try again' : `Make the ${name}`}</Button>
          ) : <p className="text-warning">You cannot make this form. Ask an admin.</p>}
        </>
      )}
      <FormError error={act.error} />
    </div>
  );
}

/** The form starts as a draft. An admin reads it and switches it on once, for every loan. */
function SwitchOn({ doc, name, onDone }: { doc: RequiredDoc; name: string; onDone: () => Promise<void> }) {
  const { can } = useSession();
  const [seen, setSeen] = useState(false);
  const act = useSensitive();
  if (!doc.draft) return <p className="text-sm text-danger">No {name} is loaded in the app, so it cannot be signed. Load the templates first.</p>;
  if (!can('template.manage')) return <p className="text-sm text-warning">The {name} is not switched on yet. Ask an admin who manages forms.</p>;
  return (
    <div className="text-sm">
      <p>The {name} is not switched on yet. Check it once; after that it is used for every loan.</p>
      <p className="mt-2"><a className="text-primary underline" href={`/api/v1/templates/${doc.draft.id}/preview-frame`} target="_blank" rel="noreferrer">View the form with sample data</a> <span className="text-muted">(version {doc.draft.version})</span></p>
      <label className="mt-2 flex min-h-11 items-center gap-2">
        <input type="checkbox" checked={seen} onChange={(e) => setSeen(e.target.checked)} />
        I have read every page and this is the form my company uses.
      </label>
      <FormError error={act.error} />
      {act.prompt}
      <Button className="mt-2" variant="primary" busy={act.busy} disabled={!seen} onClick={() => void act.run(async () => { await api('POST', `/templates/${doc.draft!.id}/activate`, {}); await onDone(); })}>Switch on this form</Button>
    </div>
  );
}

function PrepareStep({ loan, x, me, onDone }: { loan: LoanDetail; x: Readiness; me?: string; onDone: () => Promise<void> }) {
  const [method, setMethod] = useState('cash');
  const [beneficiary, setBeneficiary] = useState(loan.full_name);
  const [bank, setBank] = useState(x.bank_accounts[0]?.id ?? '');
  const act = useSensitive();
  const fe = fieldErrors(act.error);
  const transfer = method === 'bank_transfer';
  const nobody = x.separate_people && x.authorisers.length === 0;
  return (
    <>
      <dl className="mb-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-muted">Approved</dt><dd className="tabular">{rupees(x.sanctioned_amount)}</dd>
        <dt className="text-muted">Fee deducted</dt><dd className="tabular">{rupees(x.fee_deducted)} <span className="text-muted">(from the approved rate {x.policy})</span></dd>
        <dt className="text-muted">You pay</dt><dd className="tabular font-semibold">{rupees(x.net_amount)}</dd>
      </dl>
      {nobody && me !== x.sanctioned_by && x.sanctioned_by_name ? (
        <p className="mb-3 text-sm text-warning">If you prepare this, nobody is left to authorise it. Ask {x.sanctioned_by_name} to prepare it, then you authorise.</p>
      ) : nobody && <div className="mb-3 text-sm"><p>You can prepare this now, but a different admin must authorise it next.</p><WhoAuthorises names={[]} /></div>}
      <div className="grid gap-3 md:grid-cols-2">
        <Field label="How will you pay?" required error={fe.payment_method}><Select value={method} onChange={(e) => setMethod(e.target.value)}><option value="cash">Cash</option><option value="bank_transfer">Bank transfer</option><option value="upi">UPI</option><option value="other">Other</option></Select></Field>
        <Field label="Pay to" required error={fe.beneficiary_name}><Input value={beneficiary} onChange={(e) => setBeneficiary(e.target.value)} /></Field>
        {transfer && x.bank_accounts.length > 0 && <Field label="Bank account" required error={fe.bank_account_id}><Select value={bank} onChange={(e) => setBank(e.target.value)}>{x.bank_accounts.map((b) => <option key={b.id} value={b.id}>{b.bank_name} ····{b.account_last4} · {b.ifsc}</option>)}</Select></Field>}
      </div>
      {transfer && x.bank_accounts.length === 0 && <p className="mt-2 text-sm text-warning">{loan.full_name} has no bank account saved. Add it on the customer’s page, or choose another way to pay.</p>}
      <FormError error={act.error} />
      {act.prompt}
      <Button
        className="mt-3"
        variant="primary"
        busy={act.busy}
        disabled={!beneficiary.trim() || (transfer && !bank)}
        onClick={() =>
          void act.run(async () => {
            const deductions = Number(x.fee_deducted) > 0 ? [{ type: 'processing_fee', amount: x.fee_deducted }] : [];
            await api('POST', '/disbursements', { loan_id: loan.id, net_amount: x.net_amount, deductions, payment_method: method, bank_account_id: transfer ? bank : null, beneficiary_name: beneficiary });
            await onDone();
          })
        }
      >
        Prepare
      </Button>
    </>
  );
}
