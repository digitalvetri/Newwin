import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api, openFile } from '../api';
import { readyForm } from '../components/customer-forms';
import { StoredPhoto } from '../components/aadhaar-card';
import { rupees, useSensitive } from '../components/loan-ui';
import { Button, Card, cx, ErrorState, Field, fieldErrors, fmtDateTime, FormError, Input, Select, Skeleton, StatusBadge, useLoad } from '../components/ui';
import { useSession } from '../session';
import { EvidenceLink, PayBlocked, RecordResult, Retry, SignedCopy, WaitingForCredit, type Approver, type DisbDetail, type GenDoc, type LoanDetail } from './disbursement';

/**
 * Decisions 0018 to 0020 and A7: the Branch Credit Manager pays an approved loan in two steps,
 * check it and record it. The Admin sees the same page without the buttons. Only the current step
 * is open and it says what is missing. The server enforces every rule.
 */

interface RequiredDoc { code: string; signed: boolean; template_active: boolean; draft: { id: string; version: number; name: string } | null }
interface Readiness {
  sanctioned_amount: string; fee_deducted: string; net_amount: string; policy: string; documents: RequiredDoc[];
  paper_form_accepted: boolean; pay_blocked: string | null; approved_by: Approver | null;
  borrower: { full_name: string; customer_code: string; photo_file_id: string | null };
  bank_accounts: { id: string; bank_name: string; account_last4: string; ifsc: string; is_primary: boolean }[];
}

const DOC_NAME: Record<string, string> = { INCOME_GEN_APPLICATION: 'application form' };
const docName = (code: string) => DOC_NAME[code] ?? code.replace(/_/g, ' ').toLowerCase();

export function GuidedDisbursement({ loan, currentId, onChanged }: { loan: LoanDetail; currentId: string | null; onChanged: () => Promise<void> }) {
  const { can } = useSession();
  const pays = can('disbursement.prepare');
  const r = useLoad(() => api<{ data: Readiness }>('GET', `/disbursements/readiness?loan_id=${loan.id}`).then((x) => x.data), [loan.id]);
  const d = useLoad(() => (currentId ? api<{ data: DisbDetail }>('GET', `/disbursements/${currentId}`).then((x) => x.data) : Promise.resolve(null)), [currentId]);
  const loaded = !!r.data && (!currentId || !!d.data);
  const pay = currentId ? d.data : null;
  const now = !loaded ? null : pay && pay.status !== 'failed' ? 2 : 1;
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
      <h2 className="mb-3 text-lg font-semibold">Give {rupees(pay?.net_amount ?? x.net_amount)} to {loan.full_name}</h2>
      <WhoIsPaid x={x} />
      <ol className="space-y-3">
        <Step n={1} now={now} title="Check the borrower and the amount" done={pay && `${rupees(pay.net_amount)} by ${pay.payment_method?.replace('_', ' ')} · checked by ${pay.prepared_by_name}`}>
          {x.pay_blocked && pays ? <PayBlocked why={x.pay_blocked} /> : !pays ? <WaitingForCredit /> : !pay ? <PrepareStep loan={loan} x={x} onChanged={r.reload} onDone={onChanged} /> : (
            <>
              <p className="mb-2 text-sm text-danger">The last payment failed: {pay.attempts.at(-1)?.failure_reason ?? 'no reason recorded'}</p>
              <Retry d={pay} onDone={refresh} bare />
            </>
          )}
        </Step>
        <Step n={2} now={now} title="Record it" later="Give the money, then press one button.">
          {pay && (pays ? <RecordResult d={pay} onDone={refresh} bare /> : <WaitingForCredit />)}
        </Step>
      </ol>
    </>
  );
}

/** A7 rule 3: before paying, see the borrower's photo, the approved amount and who approved it. */
function WhoIsPaid({ x }: { x: Readiness }) {
  return (
    <Card className="mb-3">
      <div className="flex flex-wrap items-center gap-4">
        {x.borrower.photo_file_id
          ? <StoredPhoto fileId={x.borrower.photo_file_id} purpose="Check the borrower before giving the money" alt={`Photo of ${x.borrower.full_name}`} className="h-28 w-28 rounded-card object-cover" />
          : <p className="flex h-28 w-28 items-center justify-center rounded-card border border-line p-2 text-center text-xs text-warning">No photo saved</p>}
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="text-muted">Borrower</dt><dd className="font-semibold">{x.borrower.full_name} <span className="font-mono text-xs text-muted">{x.borrower.customer_code}</span></dd>
          <dt className="text-muted">Approved amount</dt><dd className="tabular font-semibold">{rupees(x.sanctioned_amount)}</dd>
          <dt className="text-muted">Approved by</dt><dd>{x.approved_by ? <>{x.approved_by.full_name}{x.approved_by.at && <span className="text-muted">, {fmtDateTime(x.approved_by.at)}</span>}</> : '—'}</dd>
        </dl>
      </div>
    </Card>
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
          ) : <p className="text-warning">You cannot make this form. Ask the Admin.</p>}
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

/** Opens the borrower's form for printing, making it first if needed. */
function PrintForm({ doc, loan, onChanged }: { doc: RequiredDoc; loan: LoanDetail; onChanged: () => Promise<void> }) {
  const act = useSensitive();
  const [setup, setSetup] = useState(false);
  const [blocked, setBlocked] = useState<string | null>(null); // the browser refused the new tab
  const print = () => {
    // Opened on the click itself, before any waiting, or the browser blocks it as a pop-up.
    const tab = window.open('about:blank', '_blank');
    void act.run(async () => {
      try {
        const url = await openFile(await readyForm(loan.id, doc.code), 'Print the form for signing');
        if (tab) tab.location.href = url;
        else setBlocked(url);
      } catch (e) {
        tab?.close();
        throw e;
      }
    });
  };
  if (setup && !doc.template_active) return <div className="rounded-card border border-line p-3"><SwitchOn doc={doc} name={docName(doc.code)} onDone={onChanged} /></div>;
  return (
    <div>
      {blocked
        ? <a className="inline-flex min-h-11 items-center font-semibold text-primary underline" href={blocked} target="_blank" rel="noreferrer">The {docName(doc.code)} is ready: open and print</a>
        : <Button busy={act.busy} onClick={() => (doc.template_active ? print() : setSetup(true))}>Print the {docName(doc.code)}</Button>}
      <FormError error={act.error} />
    </div>
  );
}

const METHODS = [['cash', 'Cash'], ['upi', 'UPI'], ['bank_transfer', 'Bank'], ['other', 'Other']] as const;

function PrepareStep({ loan, x, onChanged, onDone }: { loan: LoanDetail; x: Readiness; onChanged: () => Promise<void>; onDone: () => Promise<void> }) {
  const [ticked, setTicked] = useState(false);
  const [method, setMethod] = useState<(typeof METHODS)[number][0]>('cash');
  const [beneficiary, setBeneficiary] = useState(loan.full_name);
  const [change, setChange] = useState(false);
  const [bank, setBank] = useState(x.bank_accounts[0]?.id ?? '');
  const act = useSensitive();
  const fe = fieldErrors(act.error);
  const transfer = method === 'bank_transfer';
  const unsigned = x.documents.filter((doc) => !doc.signed);
  // With paper not accepted (setting), the signed copy is uploaded first, as before.
  if (unsigned.length && !x.paper_form_accepted) return <>{unsigned.map((doc) => <FormStep key={doc.code} doc={doc} loan={loan} onChanged={onChanged} />)}</>;
  return (
    <div className="space-y-4">
      {unsigned.length > 0 ? (
        <div className="space-y-2">
          <label className="flex min-h-11 items-center gap-3 font-medium">
            <input type="checkbox" className="h-5 w-5 shrink-0" checked={ticked} onChange={(e) => setTicked(e.target.checked)} />
            {loan.full_name} has signed the paper {unsigned.map((doc) => docName(doc.code)).join(' and ')}, and I have kept it.
          </label>
          <div className="flex flex-wrap gap-2">{unsigned.map((doc) => <PrintForm key={doc.code} doc={doc} loan={loan} onChanged={onChanged} />)}</div>
        </div>
      ) : x.documents.length > 0 && <p className="text-sm text-success">✓ The signed form is uploaded.</p>}
      <fieldset>
        <legend className="mb-1 text-sm font-medium">Pay by</legend>
        <div className="flex flex-wrap gap-2">
          {METHODS.map(([key, label]) => (
            <label key={key} className={cx('flex min-h-11 cursor-pointer items-center rounded-[var(--radius-control)] border px-5 text-sm font-semibold focus-within:ring-2 focus-within:ring-primary', method === key ? 'border-primary bg-primary text-white' : 'border-line')}>
              <input type="radio" name="pay-by" className="sr-only" checked={method === key} onChange={() => setMethod(key)} />
              {label}
            </label>
          ))}
        </div>
      </fieldset>
      {transfer && (x.bank_accounts.length > 0 ? (
        <Field label="Bank account" required error={fe.bank_account_id}><Select value={bank} onChange={(e) => setBank(e.target.value)}>{x.bank_accounts.map((b) => <option key={b.id} value={b.id}>{b.bank_name} ····{b.account_last4} · {b.ifsc}</option>)}</Select></Field>
      ) : <p className="text-sm text-warning">{loan.full_name} has no bank account saved. Add it on the customer’s page, or choose another way to pay.</p>)}
      {change || fe.beneficiary_name ? (
        <Field label="Pay to" required error={fe.beneficiary_name}><Input value={beneficiary} onChange={(e) => setBeneficiary(e.target.value)} /></Field>
      ) : (
        <p className="text-sm">Pay <strong>{rupees(x.net_amount)}</strong> to {beneficiary}{Number(x.fee_deducted) > 0 && <> ({rupees(x.sanctioned_amount)} less {rupees(x.fee_deducted)} fee from rate {x.policy})</>} · <button type="button" className="min-h-11 text-primary underline" onClick={() => setChange(true)}>Change</button></p>
      )}
      <FormError error={act.error} />
      {act.prompt}
      <Button
        variant="primary"
        busy={act.busy}
        disabled={(unsigned.length > 0 && !ticked) || !beneficiary.trim() || (transfer && !bank)}
        onClick={() =>
          void act.run(async () => {
            const deductions = Number(x.fee_deducted) > 0 ? [{ type: 'processing_fee', amount: x.fee_deducted }] : [];
            await api('POST', '/disbursements', { loan_id: loan.id, net_amount: x.net_amount, deductions, payment_method: method, bank_account_id: transfer ? bank : null, beneficiary_name: beneficiary, ...(unsigned.length ? { form_signed_on_paper: ticked } : {}) });
            await onDone();
          })
        }
      >
        Continue
      </Button>
    </div>
  );
}
