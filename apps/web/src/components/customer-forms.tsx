import { useState, type ReactNode } from 'react';
import { api, openDownload, openFile } from '../api';
import { rupees, useSensitive } from './loan-ui';
import { Button, ErrorState, FormError, Skeleton, StatusBadge, useLoad } from './ui';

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

function FormRow({ title, note, label, name, load }: { title: string; note?: ReactNode; label: string; name: string; load?: () => Promise<string> }) {
  const act = useSensitive();
  const [done, setDone] = useState(false);
  return (
    <div className="py-2">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <p className="text-sm font-medium">{title}</p>
          {note && <p className="text-sm text-muted">{note}</p>}
        </div>
        {load && (
          <Button aria-label={`Download ${label}`} busy={act.busy} onClick={() => { setDone(false); void act.run(async () => { save(await load(), name); setDone(true); }); }}>Download</Button>
        )}
      </div>
      {done && <p role="status" className="text-sm text-success">Saved as {name}</p>}
      <FormError error={act.error} />
      {act.prompt}
    </div>
  );
}

const APPLICATION = 'Income generation application';
/** Paid out, so a schedule exists for the loan card to print. */
const PAID = ['active', 'closed', 'written_off'];

/**
 * Decision 0021: the company's two documents, on the customer's own page, for every loan. The
 * application page shows the same downloads (F-07), for the loan of that application only.
 */
export function CustomerForms({ customerId, customerCode, registered, applicationId }: { customerId: string; customerCode: string; registered: boolean; applicationId?: string }) {
  const h = useLoad(() => api<{ data: { loans: LoanRow[] } }>('GET', `/customers/${customerId}/history`).then((r) => r.data.loans), [customerId]);
  if (h.loading) return <Skeleton rows={2} />;
  if (h.error) return <ErrorState error={h.error} onRetry={h.reload} />;
  const loans = applicationId ? h.data!.filter((l) => l.application_id === applicationId) : h.data!;
  if (!loans.length) {
    return (
      <FormRow
        title={APPLICATION}
        label="the income generation application"
        name={`application-${customerCode}.pdf`}
        note={registered ? 'Customer details only. The loan amount is added once there is a loan.' : 'Available after registration is complete.'}
        load={registered ? () => openDownload(`/api/v1/customers/${customerId}/documents/application-form.pdf`) : undefined}
      />
    );
  }
  return (
    <ul className="divide-y divide-line">
      {loans.map((l) => (
        <li key={l.id} className="py-3 first:pt-0 last:pb-0">
          <p className="text-sm"><span className="font-mono">{l.loan_no}</span> · <span className="tabular">{rupees(l.sanctioned_amount)}</span> <StatusBadge status={l.status} tone={l.status === 'active' ? 'green' : 'grey'} /></p>
          <FormRow title={APPLICATION} label={`the income generation application for ${l.loan_no}`} name={`application-${l.loan_no}.pdf`} load={async () => openFile(await readyForm(l.id, 'INCOME_GEN_APPLICATION'), 'Download the application form')} />
          {PAID.includes(l.status) ? (
            <FormRow title="Loan card" label={`the loan card for ${l.loan_no}`} name={`loan-card-${l.loan_no}.pdf`} load={() => openDownload(`/api/v1/loans/${l.id}/documents/loan-card.pdf`)} />
          ) : (
            <FormRow title="Loan card" label="" name="" note={l.status === 'cancelled' ? 'None: this loan was cancelled.' : 'Available after payment.'} />
          )}
        </li>
      ))}
    </ul>
  );
}
