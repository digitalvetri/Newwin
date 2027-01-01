import { cardStatusText, counted, type ApplicationFormsView, type CardRow, type KeptForm, type LoanCardView, type MemberForms } from '@newwin/contracts';
import { useEffect, useState, type ReactNode } from 'react';
import { afterScan, api, openDownload, openFile, uploadFile } from '../api';
import { useSession } from '../session';
import { istToday, rupees, useSensitive } from './loan-ui';
import { Button, cx, ErrorState, Field, FormError, Input, Select, Skeleton, StatusBadge, useLoad } from './ui';

interface SavedForm { id: string; template_code: string; status: string; file_id: string | null; error_message: string | null; voided_at: string | null }
interface LoanRow { id: string; loan_no: string; status: string; sanctioned_amount: string; application_id: string }

/** The newest ready copy of a loan's form, made now if there is none. Returns its file id. */
export async function readyForm(loanId: string, code: string): Promise<string> {
  const find = async () => (await api<{ data: SavedForm[] }>('GET', `/documents/generated?loan_id=${loanId}`)).data.filter((g) => g.template_code === code && !g.voided_at);
  const saved = (await find()).find((g) => g.status === 'ready' && g.file_id);
  if (saved) return saved.file_id!;
  const made = (await api<{ data: { id: string | null; reason?: string } }>('POST', '/documents/generate', { template_code: code, loan_id: loanId })).data;
  if (!made.id) throw new Error(made.reason ?? 'The form could not be made.');
  for (let i = 0; i < 20; i++) {
    await new Promise((ok) => setTimeout(ok, 1000));
    const g = (await find()).find((y) => y.id === made.id);
    if (g?.status === 'failed') throw new Error(`The form could not be made: ${g.error_message ?? 'no reason recorded'}`);
    if (g?.status === 'ready' && g.file_id) return g.file_id;
  }
  throw new Error('The form is taking longer than usual. Try again in a minute.');
}

/** Saves a blob to the computer. No new tab, so the browser does not block it. */
function save(url: string, name: string) {
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/**
 * Opens a PDF in a new tab and, for Print, starts the printing. The tab is opened on the click itself,
 * before any waiting, or the browser blocks it as a pop-up; when it is blocked anyway the file is saved instead.
 */
async function show(url: string, name: string, print: boolean) {
  const tab = window.open('about:blank', '_blank');
  let file: string;
  try {
    file = await openDownload(url);
  } catch (e) {
    tab?.close();
    throw e;
  }
  if (!tab) return save(file, name);
  tab.location.href = file;
  // The browser's own PDF page has the print button too, for a browser that ignores this.
  if (print) setTimeout(() => { try { tab.focus(); tab.print(); } catch { /* a PDF page another program draws cannot be printed from here */ } }, 1200);
}

/** View, Print and, where asked, Download of one PDF. */
export function PdfButtons({ url, name, label, download = false }: { url: string; name: string; label: string; download?: boolean }) {
  const act = useSensitive();
  return (
    <>
      <span className="flex flex-wrap gap-2">
        <Button aria-label={`View ${label}`} busy={act.busy} onClick={() => void act.run(() => show(url, name, false))}>View</Button>
        <Button aria-label={`Print ${label}`} busy={act.busy} onClick={() => void act.run(() => show(url, name, true))}>Print</Button>
        {download && <Button aria-label={`Download ${label}`} busy={act.busy} onClick={() => void act.run(async () => save(await openDownload(url), name))}>Download</Button>}
      </span>
      <FormError error={act.error} />
      {act.prompt}
    </>
  );
}

const STATUS: Record<KeptForm['status'], { text: string; tone: 'green' | 'amber' | 'grey' | 'red' }> = {
  ready: { text: 'ready', tone: 'green' },
  making: { text: 'being made', tone: 'amber' },
  failed: { text: 'not made', tone: 'red' },
  after_approval: { text: 'after approval', tone: 'grey' },
  missing: { text: 'not made yet', tone: 'amber' },
};

function SignedUpload({ form, signer, onDone, onCancel }: { form: KeptForm; signer: string; onDone: () => Promise<void>; onCancel: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [method, setMethod] = useState('ink');
  const [on, setOn] = useState(istToday());
  const act = useSensitive();
  return (
    <div className="mt-2 rounded-card border border-line p-3">
      <div className="grid gap-3 md:grid-cols-3">
        <Field label="Photo or PDF of the signed page" required><Input type="file" accept="image/jpeg,image/png,application/pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></Field>
        <Field label="Signed with" required><Select value={method} onChange={(e) => setMethod(e.target.value)}><option value="ink">Signature</option><option value="thumb_impression">Thumb impression</option></Select></Field>
        <Field label="Signed on" required><Input type="date" max={istToday()} value={on} onChange={(e) => setOn(e.target.value)} /></Field>
      </div>
      <FormError error={act.error} />
      <div className="mt-3 flex gap-2">
        <Button
          variant="primary"
          busy={act.busy}
          disabled={!file || !on}
          onClick={() => void act.run(async () => {
            const id = await uploadFile(file!, file!.name, 'signed_document');
            await afterScan(() => api('POST', `/documents/generated/${form.id}/signed-copies`, { signer_role: 'borrower', signer_name: signer, signature_method: method, file_id: id, signed_on: on }));
            await onDone();
          })}
        >
          Save signed copy
        </Button>
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
      {act.prompt}
    </div>
  );
}

function SignedCopy({ form, who, onChanged }: { form: KeptForm; who: string; onChanged: () => Promise<void> }) {
  const { can } = useSession();
  const [open, setOpen] = useState(false);
  const act = useSensitive();
  if (!form.needs_signature || form.status !== 'ready') return null;
  const signed = form.signed;
  return (
    <div className="mt-1 text-sm">
      <span className="flex flex-wrap items-center gap-2">
        <span className="text-muted">Signed copy</span>
        {signed ? (
          <>
            <StatusBadge status="uploaded" tone="green" />
            <Button variant="ghost" busy={act.busy} aria-label={`Open the signed ${form.name} of ${who}`} onClick={() => void act.run(async () => save(await openFile(signed.file_id, 'Open the signed copy'), `signed-${form.document_no}`))}>Open</Button>
          </>
        ) : <span className="text-warning">not uploaded</span>}
        {can('document.upload') && !open && <Button variant={signed ? 'ghost' : 'secondary'} aria-label={`Upload the signed ${form.name} of ${who}`} onClick={() => setOpen(true)}>{signed ? 'Upload another' : 'Upload'}</Button>}
      </span>
      <FormError error={act.error} />
      {act.prompt}
      {open && <SignedUpload form={form} signer={who} onCancel={() => setOpen(false)} onDone={async () => { setOpen(false); await onChanged(); }} />}
    </div>
  );
}

function PaperRow({ form, who, onChanged }: { form: KeptForm; who: string; onChanged: () => Promise<void> }) {
  const s = STATUS[form.status];
  const url = (id: string) => `/api/v1/documents/generated/${id}/paper.pdf`;
  return (
    <li className="py-2">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <span className="flex flex-wrap items-center gap-2 text-sm">
          <span className="font-medium">{form.name}</span>
          <StatusBadge status={s.text} tone={s.tone} />
          {form.document_no && <span className="font-mono text-xs text-muted">{form.document_no}</span>}
        </span>
        {form.status === 'ready' && form.id && <PdfButtons url={url(form.id)} name={`${form.document_no}.pdf`} label={`the ${form.name} of ${who}`} />}
      </div>
      {form.sample && <p className="text-sm text-warning">Sample, not for signing: New Win’s Tamil wording is for weekly group loans only.</p>}
      {form.status === 'failed' && <p className="text-sm text-danger">The form could not be made: {form.error ?? 'no reason recorded'}</p>}
      <SignedCopy form={form} who={who} onChanged={onChanged} />
      {form.earlier.length > 0 && (
        <details className="mt-1 text-sm">
          <summary className="cursor-pointer text-muted">Earlier papers ({form.earlier.length})</summary>
          <ul className="mt-1 space-y-1">
            {form.earlier.map((e) => (
              <li key={e.id} className="flex flex-wrap items-center gap-2"><span className="font-mono text-xs">{e.document_no}</span>{e.signed && <StatusBadge status="signed" tone="grey" />}<PdfButtons url={url(e.id)} name={`${e.document_no}.pdf`} label={`the earlier ${form.name} ${e.document_no}`} /></li>
            ))}
          </ul>
        </details>
      )}
    </li>
  );
}

const dateIN = (iso: string) => iso.split('-').reverse().join('-');
const PAID_OUT = ['active', 'closed', 'written_off'];

function MemberSet({ m, applicationId, onChanged }: { m: MemberForms; applicationId: string; onChanged: () => Promise<void> }) {
  const [card, setCard] = useState(false);
  const paid = m.loan !== null && PAID_OUT.includes(m.loan.status);
  return (
    <li className="py-3 first:pt-0 last:pb-0">
      <p className="text-sm font-semibold">{m.full_name} <span className="font-mono font-normal text-muted">{m.customer_code}</span></p>
      <ul className="divide-y divide-line">
        {m.forms.map((f) => <PaperRow key={f.code} form={f} who={m.full_name} onChanged={onChanged} />)}
        <li className="py-2">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
            <span className="flex flex-wrap items-center gap-2 text-sm"><span className="font-medium">Loan card</span><StatusBadge status="ready" tone="green" />{!paid && <span className="text-muted">dates are final after payout</span>}</span>
            <span className="flex flex-wrap items-start gap-2">
              {paid && <Button aria-expanded={card} onClick={() => setCard(!card)}>{card ? 'Hide' : 'Show'} the payments</Button>}
              <PdfButtons url={`/api/v1/applications/${applicationId}/members/${m.member_id}/loan-card.pdf`} name={`loan-card-${m.loan?.loan_no ?? m.customer_code}.pdf`} label={`the loan card of ${m.full_name}`} />
            </span>
          </div>
          {card && paid && <div className="mt-3"><LoanCard loanId={m.loan!.id} /></div>}
        </li>
      </ul>
    </li>
  );
}

/** C-24: every form of an application, made by itself, for each member and the group. */
export function ApplicationForms({ applicationId, customerId }: { applicationId: string; /** Only this person's papers, for their own page. */ customerId?: string }) {
  const { can } = useSession();
  const x = useLoad(() => api<{ data: ApplicationFormsView }>('GET', `/applications/${applicationId}/forms`).then((r) => r.data), [applicationId]);
  const act = useSensitive();
  const all = x.data ? [...x.data.members.flatMap((m) => m.forms), ...(x.data.group_form ? [x.data.group_form] : [])] : [];
  const making = all.some((f) => f.status === 'making');
  const missing = all.some((f) => f.status === 'missing' || f.status === 'failed');
  useEffect(() => {
    if (!making) return;
    const t = setTimeout(() => void x.reload(), 2000);
    return () => clearTimeout(t);
  }, [x.data, making]); // eslint-disable-line react-hooks/exhaustive-deps
  if (x.error) return <ErrorState error={x.error} onRetry={x.reload} />;
  if (!x.data) return <Skeleton rows={3} />;
  const v = x.data;
  const members = customerId ? v.members.filter((m) => m.customer_id === customerId) : v.members;
  const url = `/api/v1/applications/${applicationId}/forms/all.pdf`;
  const name = `forms-${v.application_no}.pdf`;
  return (
    <div>
      {!customerId && (
        <div className="mb-3 flex flex-wrap gap-2">
          <Button variant="primary" busy={act.busy} onClick={() => void act.run(() => show(url, name, true))}>Print all</Button>
          <Button busy={act.busy} onClick={() => void act.run(async () => save(await openDownload(url), name))}>Download all</Button>
        </div>
      )}
      {missing && can('generated_document.create') && (
        <p className="mb-3 text-sm">Some forms are not made. <Button busy={act.busy} onClick={() => void act.run(async () => { await api('POST', `/applications/${applicationId}/forms`, {}); await x.reload(); })}>Make them now</Button></p>
      )}
      <FormError error={act.error} />
      {act.prompt}
      <ul className="divide-y divide-line">
        {members.map((m) => <MemberSet key={m.member_id} m={m} applicationId={applicationId} onChanged={x.reload} />)}
        {!customerId && v.group_form && (
          <li className="pt-3">
            <p className="text-sm font-semibold">{v.group!.name} <span className="font-mono font-normal text-muted">{v.group!.group_code}</span></p>
            <ul><PaperRow form={v.group_form} who={v.group!.name} onChanged={x.reload} /></ul>
          </li>
        )}
      </ul>
    </div>
  );
}

const TONE: Record<CardRow['status'], string> = { planned: 'text-muted', upcoming: 'text-muted', next: 'font-semibold text-primary', paid: 'text-success', part_paid: 'font-semibold text-warning', overdue: 'font-semibold text-danger' };

/** C-26: the loan card on the screen. It looks like the paper, and fills itself from the payments. */
export function LoanCard({ loanId }: { loanId: string }) {
  const x = useLoad(() => api<{ data: LoanCardView }>('GET', `/loans/${loanId}/card`).then((r) => r.data), [loanId]);
  if (x.error) return <ErrorState error={x.error} onRetry={x.reload} />;
  if (!x.data) return <Skeleton rows={4} />;
  const c = x.data;
  const th = 'border border-ink/40 px-2 py-1 font-semibold';
  const td = 'border border-ink/30 px-2 py-1';
  return (
    <section aria-label={`Loan card ${c.loan_no ?? ''}`}>
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <dl className="flex flex-wrap gap-6 text-sm">
          <div><dt className="text-muted">Paid so far</dt><dd className="tabular text-lg font-semibold">{rupees(c.paid_so_far)}</dd></div>
          <div><dt className="text-muted">Still to pay</dt><dd className="tabular text-lg font-semibold">{rupees(c.still_to_pay)}</dd></div>
          {c.days_late > 0 && <div><dt className="text-muted">Late</dt><dd className="text-lg font-semibold text-danger">{counted(c.days_late, 'day')} late</dd></div>}
        </dl>
        <PdfButtons url={`/api/v1/loans/${loanId}/documents/loan-card.pdf`} name={`loan-card-${c.loan_no ?? c.customer.customer_code}.pdf`} label="the loan card" download />
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[56rem] border-collapse bg-white text-center text-sm text-ink">
          <caption className="border border-b-0 border-ink/40 px-2 py-1 text-left"><strong>{c.customer.full_name}</strong> <span className="font-mono">{c.customer.customer_code}</span> · {c.loan_no} · {rupees(c.amount)} · {c.emi_mode}</caption>
          <thead><tr>{['No', 'Loan amount', 'Principal', 'Interest', 'Total EMI', 'Collection date', 'Day', 'Collected by', 'Status'].map((t) => <th key={t} scope="col" className={th}>{t}</th>)}</tr></thead>
          <tbody>
            {c.rows.map((r) => (
              <tr key={r.no}>
                <td className={td}>{r.no}</td>
                {[r.before, r.principal, r.interest, r.total].map((v, i) => <td key={i} className={cx(td, 'tabular text-right')}>{rupees(v)}</td>)}
                <td className={cx(td, !r.paid_on && 'text-muted')}>{r.paid_on ? dateIN(r.paid_on) : r.due_date ? dateIN(r.due_date) : ''}</td>
                <td className={cx(td, !r.paid_on && 'text-muted')}>{r.day}</td>
                <td className={td}>{r.collected_by}</td>
                <td className={cx(td, 'whitespace-nowrap', TONE[r.status])}>{cardStatusText(r)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** The same forms on the customer's own page, for each of their loans; before the first loan, the application with their details. */
export function CustomerForms({ customerId, customerCode, registered, applicationId }: { customerId: string; customerCode: string; registered: boolean; applicationId?: string }) {
  const h = useLoad(() => api<{ data: { loans: LoanRow[] } }>('GET', `/customers/${customerId}/history`).then((r) => r.data.loans), [customerId]);
  if (applicationId) return <ApplicationForms applicationId={applicationId} customerId={customerId} />;
  if (h.loading) return <Skeleton rows={2} />;
  if (h.error) return <ErrorState error={h.error} onRetry={h.reload} />;
  const loans = h.data!;
  if (!loans.length) {
    return registered ? (
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <Note title="Loan application">Customer details only. The loan amount is added once there is a loan.</Note>
        <PdfButtons url={`/api/v1/customers/${customerId}/documents/application-form.pdf`} name={`application-${customerCode}.pdf`} label="the loan application" download />
      </div>
    ) : <Note title="Loan application">Available after registration is complete.</Note>;
  }
  return (
    <ul className="divide-y divide-line">
      {[...new Map(loans.map((l) => [l.application_id, l])).values()].map((l) => (
        <li key={l.application_id} className="py-3 first:pt-0 last:pb-0">
          <p className="mb-2 text-sm"><span className="font-mono">{l.loan_no}</span> · <span className="tabular">{rupees(l.sanctioned_amount)}</span> <StatusBadge status={l.status} tone={l.status === 'active' ? 'green' : 'grey'} /></p>
          <ApplicationForms applicationId={l.application_id} customerId={customerId} />
        </li>
      ))}
    </ul>
  );
}

function Note({ title, children }: { title: string; children: ReactNode }) {
  return <div className="min-w-0"><p className="text-sm font-medium">{title}</p><p className="text-sm text-muted">{children}</p></div>;
}
