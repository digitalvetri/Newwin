import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { api, ApiError, openFile, type List } from '../api';
import { agentShown, CheckStatus } from '../components/check-status';
import { Button, Card, DataTable, EmptyState, ErrorState, Field, fieldErrors, fmtDateTime, FormError, Input, last4Of, intoRow, PageHeader, Skeleton, useLoad } from '../components/ui';
import { useSession } from '../session';

// §27.17. An agent's rows carry id, customer, type and status only; the admin's carry the rest.
interface Row { id: string; customer_id: string; verification_type: string; status: string; shown?: string; customer_name?: string; customer_code?: string; created_at?: string; is_mock?: boolean }
interface Detail {
  id: string; customer_id: string; verification_type: string; status: string; shown: string; aadhaar_masked: string | null; review_remarks: string | null; reviewed_at: string | null;
  customer: { customer_code: string; full_name: string; date_of_birth: string };
  document: { id: string; document_type: string; file_id: string; version: number; is_current: boolean } | null;
  consent: { purpose: string; granted_at: string; withdrawn_at: string | null } | null;
  attempts: { id: string; attempt_no: number; provider: string; is_mock: boolean; outcome: string; name_match_score: string | null; result_summary: Record<string, unknown>; error_code: string | null; completed_at: string; initiated_by: string; by_me: boolean }[];
}


/** §8.7: a mock result is labelled wherever it is shown. */
const MockLabel = () => <span className="rounded bg-danger px-2 py-0.5 text-xs font-bold text-white">MOCK – NOT A REAL CHECK</span>;
const TABS = ['manual_review', 'failed', 'processing', 'verified', 'rejected', 'all'] as const;
const TAB_LABEL: Record<string, string> = { manual_review: 'Waiting for the Admin', verified: 'Accepted' };
const toApiError = (e: unknown) => (e instanceof ApiError ? e : new ApiError({ code: 'client', title: (e as Error).message, status: 0 }));

export function VerificationPage() {
  const { session } = useSession();
  const ownOnly = session?.sees_all === false;
  const [params, setParams] = useSearchParams();
  const tab = (params.get('status') as (typeof TABS)[number] | null) ?? (ownOnly ? 'all' : 'manual_review');
  const list = useLoad(() => api<List<Row>>('GET', `/verifications?limit=100${tab !== 'all' ? `&status=${tab}` : ''}`), [tab]);
  return (
    <>
      <PageHeader title={ownOnly ? 'My checks' : 'Customer checks'} crumbs={['Verification', 'Checks']} />
      <div role="tablist" aria-label="Check status" className="nw-tabs mb-4 overflow-x-auto">
        {TABS.map((t) => (
          <button key={t} role="tab" aria-selected={t === tab} ref={t === tab ? intoRow : undefined} onClick={() => setParams({ status: t })} className="nw-tab capitalize">
            {TAB_LABEL[t] ?? t}
          </button>
        ))}
      </div>
      {list.loading ? <Skeleton /> : list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : (
        <DataTable
          rows={list.data?.data ?? []}
          rowKey={(r) => r.id}
          empty={<EmptyState title="Nothing here">No checks with this status.</EmptyState>}
          columns={[
            { key: 'customer', label: 'Customer', render: (r) => (ownOnly ? <Link className="text-primary underline" to={`/customers/${r.customer_id}`}>Open customer</Link> : <Link className="text-primary underline" to={`/verification/checks/${r.id}`}>{r.customer_name} <span className="font-mono text-xs">{r.customer_code}</span></Link>) },
            { key: 'type', label: 'Check', render: (r) => <span className="uppercase">{r.verification_type.replace('_', ' ')}</span> },
            { key: 'status', label: 'Status', render: (r) => <><CheckStatus shown={r.shown ?? agentShown(r.status)} /> {r.is_mock && <MockLabel />}</> },
            ...(ownOnly ? [] : [{ key: 'created', label: 'Started', render: (r: Row) => fmtDateTime(r.created_at) }]),
          ]}
        />
      )}
    </>
  );
}

/** Admin review (§8.6): the document on the left, the decision with remarks on the right. */
export function VerificationDetailPage() {
  const { id } = useParams();
  const { can } = useSession();
  const d = useLoad(() => api<{ data: Detail | Row }>('GET', `/verifications/${id}`).then((r) => r.data), [id]);
  const [url, setUrl] = useState<string | null>(null);
  const [docError, setDocError] = useState<ApiError | null>(null);
  const [remarks, setRemarks] = useState('');
  const [last4, setLast4] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const full = d.data && 'attempts' in d.data ? d.data : null;
  const fileId = full?.document?.file_id;
  useEffect(() => {
    if (!fileId) return;
    let made: string | null = null;
    openFile(fileId, 'Verification review').then((u) => { made = u; setUrl(u); }, (e) => setDocError(toApiError(e)));
    return () => { if (made) URL.revokeObjectURL(made); };
  }, [fileId]);
  const act = async (path: string, body: unknown) => {
    setBusy(true);
    setError(null);
    try {
      await api('POST', `/verifications/${id}/${path}`, body);
      await d.reload();
    } catch (e) {
      setError(toApiError(e));
    } finally {
      setBusy(false);
    }
  };
  if (d.loading && !d.data) return <Skeleton />;
  if (d.error) return <ErrorState error={d.error} onRetry={d.reload} />;
  if (!full) {
    // An agent receives the status only (§27.17).
    const r = d.data!;
    return (
      <>
        <PageHeader title={`${r.verification_type.replace('_', ' ').toUpperCase()} check`} crumbs={['Verification', 'Checks']}>
          <CheckStatus shown={r.shown ?? agentShown(r.status)} />
        </PageHeader>
        <Link className="text-primary underline" to={`/customers/${r.customer_id}`}>Open customer</Link>
      </>
    );
  }
  const v = full;
  const mock = v.attempts.some((a) => a.is_mock);
  const fe = fieldErrors(error);
  return (
    <>
      <PageHeader title={`${v.verification_type.replace('_', ' ').toUpperCase()} check`} crumbs={['Verification', v.customer.customer_code]}>
        <CheckStatus shown={v.shown} /> {mock && <MockLabel />} · {v.customer.full_name} · born {v.customer.date_of_birth}
      </PageHeader>
      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <h2 className="mb-2 font-semibold">Document</h2>
          {!v.document ? <p className="text-sm text-muted">This check uses no document.</p> : docError ? <ErrorState error={docError} /> : url ? (
            <img src={url} alt={`${v.document.document_type.replace(/_/g, ' ')}, version ${v.document.version}`} className="w-full rounded-card border border-line" />
          ) : <Skeleton rows={3} />}
          <p className="mt-2 text-sm"><Link className="text-primary underline" to={`/customers/${v.customer_id}`}>Open the customer</Link> to see every document, such as the other side of the card.</p>
          {v.document && !v.document.is_current && <p className="mt-2 text-sm text-warning">A newer version of this document exists.</p>}
        </Card>
        <Card>
          <h2 className="mb-2 font-semibold">Attempts</h2>
          <ol className="mb-4 space-y-2 text-sm">
            {v.attempts.map((a) => (
              <li key={a.id} className="rounded-card border border-line p-2">
                <p>#{a.attempt_no} · {a.provider} · <span className="capitalize">{a.outcome.replace('_', ' ')}</span> {a.is_mock && <MockLabel />}</p>
                <p className="text-muted">{fmtDateTime(a.completed_at)} · {a.initiated_by}{a.name_match_score ? ` · name match ${a.name_match_score}%` : ''}{a.error_code ? ` · ${a.error_code}` : ''}</p>
              </li>
            ))}
            {v.attempts.length === 0 && <li className="text-muted">No attempts yet.</li>}
          </ol>
          <p className="mb-2 text-sm text-muted">Consent: {v.consent ? `${v.consent.purpose.replace(/_/g, ' ')}, ${fmtDateTime(v.consent.granted_at)}${v.consent.withdrawn_at ? ' (withdrawn)' : ''}` : 'none'}</p>
          {v.review_remarks && <p className="mb-2 text-sm">Remarks: {v.review_remarks}</p>}
          {v.status === 'manual_review' && can('verification.review') && v.attempts.at(-1)?.by_me && <p role="status" className="text-sm">You started this check, so another Admin must decide it.</p>}
          {v.status === 'manual_review' && can('verification.review') && !v.attempts.at(-1)?.by_me && (
            <form onSubmit={(e) => e.preventDefault()} className="space-y-3">
              {v.verification_type === 'aadhaar' && (
                <Field label="Last four digits on the card" required={!v.aadhaar_masked} error={fe.aadhaar_last4} hint={v.aadhaar_masked ? `Saved: ${v.aadhaar_masked}. Type them only if that is wrong.` : 'Never type the full number.'}>
                  <Input inputMode="numeric" autoComplete="off" value={last4} onChange={(e) => setLast4(last4Of(e.target.value))} />
                </Field>
              )}
              <Field label="Remarks" required error={fe.remarks} hint="Never type a full Aadhaar number.">
                <Input value={remarks} onChange={(e) => setRemarks(e.target.value)} />
              </Field>
              <FormError error={error} />
              <div className="flex flex-col gap-2 md:flex-row">
                <Button variant="primary" busy={busy} onClick={() => void act('review', { decision: 'verified', remarks, ...(last4 ? { aadhaar_last4: last4 } : {}) })}>Accept</Button>
                <Button variant="danger" busy={busy} onClick={() => void act('review', { decision: 'rejected', remarks })}>Reject</Button>
              </div>
            </form>
          )}
          {['failed', 'expired'].includes(v.status) && can('verification.initiate') && (
            <><FormError error={error} /><Button busy={busy} onClick={() => void act('retry', {})}>Retry check</Button></>
          )}
        </Card>
      </div>
    </>
  );
}
