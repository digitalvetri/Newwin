import { useEffect, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { api, ApiError, openFile, type List } from '../api';
import { Button, Card, cx, DataTable, EmptyState, ErrorState, Field, fieldErrors, fmtDateTime, FormError, Input, PageHeader, Skeleton, StatusBadge, useLoad } from '../components/ui';
import { useSession } from '../session';

// §27.17. An agent's rows carry id, customer, type and status only; the admin's carry the rest.
interface Row { id: string; customer_id: string; verification_type: string; status: string; customer_name?: string; customer_code?: string; created_at?: string; is_mock?: boolean }
interface Detail {
  id: string; customer_id: string; verification_type: string; status: string; review_remarks: string | null; reviewed_at: string | null;
  customer: { customer_code: string; full_name: string; date_of_birth: string };
  document: { id: string; document_type: string; file_id: string; version: number; is_current: boolean } | null;
  consent: { purpose: string; granted_at: string; withdrawn_at: string | null } | null;
  attempts: { id: string; attempt_no: number; provider: string; is_mock: boolean; outcome: string; name_match_score: string | null; result_summary: Record<string, unknown>; error_code: string | null; completed_at: string; initiated_by: string }[];
}

const TONE: Record<string, 'grey' | 'blue' | 'green' | 'amber' | 'red'> = { verified: 'green', manual_review: 'amber', failed: 'red', rejected: 'red', processing: 'blue', pending: 'blue', expired: 'grey', not_submitted: 'grey' };
export const CheckStatus = ({ status }: { status: string }) => <StatusBadge status={status} tone={TONE[status]} />;
/** §8.7: a mock result is labelled wherever it is shown. */
const MockLabel = () => <span className="rounded bg-danger px-2 py-0.5 text-xs font-bold text-white">MOCK – NOT A REAL CHECK</span>;
const TABS = ['manual_review', 'failed', 'processing', 'verified', 'rejected', 'all'] as const;
const toApiError = (e: unknown) => (e instanceof ApiError ? e : new ApiError({ code: 'client', title: (e as Error).message, status: 0 }));

export function VerificationPage() {
  const { session } = useSession();
  const isAgent = session?.base_role === 'FIELD_AGENT';
  const [params, setParams] = useSearchParams();
  const tab = (params.get('status') as (typeof TABS)[number] | null) ?? (isAgent ? 'all' : 'manual_review');
  const list = useLoad(() => api<List<Row>>('GET', `/verifications?limit=100${tab !== 'all' ? `&status=${tab}` : ''}`), [tab]);
  return (
    <>
      <PageHeader title={isAgent ? 'My verifications' : 'Verification'} crumbs={['Verification']} />
      <div role="tablist" aria-label="Check status" className="mb-3 flex gap-1 overflow-x-auto">
        {TABS.map((t) => (
          <button key={t} role="tab" aria-selected={t === tab} onClick={() => setParams({ status: t })} className={cx('min-h-11 shrink-0 rounded-full border px-3 text-sm capitalize', t === tab ? 'border-primary bg-primary text-white' : 'border-line')}>
            {t.replace('_', ' ')}
          </button>
        ))}
      </div>
      {list.loading ? <Skeleton /> : list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : (
        <DataTable
          rows={list.data?.data ?? []}
          rowKey={(r) => r.id}
          empty={<EmptyState title="Nothing here">No checks with this status.</EmptyState>}
          columns={[
            { key: 'customer', label: 'Customer', render: (r) => (isAgent ? <Link className="text-primary underline" to={`/customers/${r.customer_id}`}>Open customer</Link> : <Link className="text-primary underline" to={`/verification/${r.id}`}>{r.customer_name} <span className="font-mono text-xs">{r.customer_code}</span></Link>) },
            { key: 'type', label: 'Check', render: (r) => <span className="uppercase">{r.verification_type.replace('_', ' ')}</span> },
            { key: 'status', label: 'Status', render: (r) => <><CheckStatus status={r.status} /> {r.is_mock && <MockLabel />}</> },
            ...(isAgent ? [] : [{ key: 'created', label: 'Started', render: (r: Row) => fmtDateTime(r.created_at) }]),
          ]}
        />
      )}
    </>
  );
}

interface CustomerShort {
  id: string; version: number; full_name: string; full_name_ta: string | null; date_of_birth: string;
  gender: string | null; marital_status: string | null; father_name: string | null;
}

/** Admin review (§8.6): the document on the left, the decision with remarks on the right. */
export function VerificationDetailPage() {
  const { id } = useParams();
  const { can } = useSession();
  const d = useLoad(() => api<{ data: Detail }>('GET', `/verifications/${id}`).then((r) => r.data), [id]);
  const [url, setUrl] = useState<string | null>(null);
  const [docError, setDocError] = useState<ApiError | null>(null);
  const [remarks, setRemarks] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [cust, setCust] = useState<CustomerShort | null>(null);
  const [auto, setAuto] = useState({ full_name: '', full_name_ta: '', date_of_birth: '', gender: '', marital_status: '', father_name: '' });
  const fileId = d.data?.document?.file_id;
  const isAadhaar = d.data?.verification_type === 'aadhaar';
  useEffect(() => {
    if (!fileId) return;
    let made: string | null = null;
    openFile(fileId, 'Verification review').then((u) => { made = u; setUrl(u); }, (e) => setDocError(toApiError(e)));
    return () => { if (made) URL.revokeObjectURL(made); };
  }, [fileId]);
  useEffect(() => {
    if (!isAadhaar || !d.data) return;
    api<{ data: CustomerShort }>('GET', `/customers/${d.data.customer_id}`)
      .then((r) => {
        setCust(r.data);
        setAuto({
          full_name: r.data.full_name,
          full_name_ta: r.data.full_name_ta ?? '',
          date_of_birth: r.data.date_of_birth,
          gender: r.data.gender ?? '',
          marital_status: r.data.marital_status ?? '',
          father_name: r.data.father_name ?? '',
        });
      })
      .catch(() => {});
  }, [isAadhaar, d.data?.customer_id]);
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
  const verify = async () => {
    setBusy(true); setError(null);
    try {
      if (isAadhaar && cust) {
        const patch: Record<string, unknown> = { version: cust.version };
        if (auto.full_name && auto.full_name !== cust.full_name) patch.full_name = auto.full_name;
        if (auto.full_name_ta !== (cust.full_name_ta ?? '')) patch.full_name_ta = auto.full_name_ta || null;
        if (auto.date_of_birth && auto.date_of_birth !== cust.date_of_birth) patch.date_of_birth = auto.date_of_birth;
        if (auto.gender && auto.gender !== (cust.gender ?? '')) patch.gender = auto.gender;
        if (auto.marital_status && auto.marital_status !== (cust.marital_status ?? '')) patch.marital_status = auto.marital_status;
        if (auto.father_name !== (cust.father_name ?? '')) patch.father_name = auto.father_name || null;
        if (Object.keys(patch).length > 1) {
          await api('PATCH', `/customers/${cust.id}`, patch);
        }
      }
      await api('POST', `/verifications/${id}/review`, { decision: 'verified', remarks });
      await d.reload();
    } catch (e) { setError(toApiError(e)); } finally { setBusy(false); }
  };
  if (d.loading && !d.data) return <Skeleton />;
  if (d.error) return <ErrorState error={d.error} onRetry={d.reload} />;
  const v = d.data!;
  const mock = v.attempts.some((a) => a.is_mock);
  const fe = fieldErrors(error);
  return (
    <>
      <PageHeader title={`${v.verification_type.replace('_', ' ').toUpperCase()} check`} crumbs={['Verification', v.customer.customer_code]}>
        <CheckStatus status={v.status} /> {mock && <MockLabel />} · {v.customer.full_name} · born {v.customer.date_of_birth}
      </PageHeader>
      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <h2 className="mb-2 font-semibold">Document</h2>
          {!v.document ? <p className="text-sm text-muted">This check uses no document.</p> : docError ? <ErrorState error={docError} /> : url ? (
            v.document.document_type.includes('aadhaar') || v.document.document_type === 'pan' || v.document.document_type.includes('voter') ? (
              <img src={url} alt={`${v.document.document_type.replace(/_/g, ' ')}, version ${v.document.version}`} className="w-full rounded-[8px] border border-line" onError={() => setUrl(null)} />
            ) : null
          ) : <Skeleton rows={3} />}
          {url && v.document && (
            <p className="mt-2 text-xs"><a className="text-primary underline" href={url} target="_blank" rel="noreferrer">Open in new tab (works for PDF)</a></p>
          )}
          {v.document && !v.document.is_current && <p className="mt-2 text-sm text-warning">A newer version of this document exists.</p>}
        </Card>
        <Card>
          <h2 className="mb-2 font-semibold">Attempts</h2>
          <ol className="mb-4 space-y-2 text-sm">
            {v.attempts.map((a) => (
              <li key={a.id} className="rounded-[8px] border border-line p-2">
                <p>#{a.attempt_no} · {a.provider} · <span className="capitalize">{a.outcome.replace('_', ' ')}</span> {a.is_mock && <MockLabel />}</p>
                <p className="text-muted">{fmtDateTime(a.completed_at)} · {a.initiated_by}{a.name_match_score ? ` · name match ${a.name_match_score}%` : ''}{a.error_code ? ` · ${a.error_code}` : ''}</p>
              </li>
            ))}
            {v.attempts.length === 0 && <li className="text-muted">No attempts yet.</li>}
          </ol>
          <p className="mb-2 text-sm text-muted">Consent: {v.consent ? `${v.consent.purpose.replace(/_/g, ' ')}, ${fmtDateTime(v.consent.granted_at)}${v.consent.withdrawn_at ? ' (withdrawn)' : ''}` : 'none'}</p>
          {v.review_remarks && <p className="mb-2 text-sm">Remarks: {v.review_remarks}</p>}
          {v.status === 'manual_review' && can('verification.review') && (
            <form onSubmit={(e) => e.preventDefault()} className="space-y-3">
              {isAadhaar && cust && (
                <div className="space-y-3 rounded-[8px] border border-line p-3">
                  <p className="text-sm font-semibold">Capture these from the Aadhaar before verifying</p>
                  <div className="grid gap-3 md:grid-cols-2">
                    <Field label="Full name (English)" required error={fe.full_name}>
                      <Input value={auto.full_name} onChange={(e) => setAuto({ ...auto, full_name: e.target.value })} />
                    </Field>
                    <Field label="Full name (Tamil)" error={fe.full_name_ta}>
                      <Input value={auto.full_name_ta} onChange={(e) => setAuto({ ...auto, full_name_ta: e.target.value })} />
                    </Field>
                    <Field label="Date of birth" required error={fe.date_of_birth}>
                      <Input type="date" value={auto.date_of_birth} onChange={(e) => setAuto({ ...auto, date_of_birth: e.target.value })} />
                    </Field>
                    <Field label="Gender" required error={fe.gender}>
                      <select value={auto.gender} onChange={(e) => setAuto({ ...auto, gender: e.target.value })} className="block min-h-11 w-full rounded-[8px] border border-line bg-surface px-3 text-sm">
                        <option value="">Choose…</option>
                        <option value="female">Female</option>
                        <option value="male">Male</option>
                        <option value="other">Other</option>
                      </select>
                    </Field>
                    <Field label="Father / guardian name" error={fe.father_name}>
                      <Input value={auto.father_name} onChange={(e) => setAuto({ ...auto, father_name: e.target.value })} />
                    </Field>
                    <Field label="Marital status" error={fe.marital_status}>
                      <select value={auto.marital_status} onChange={(e) => setAuto({ ...auto, marital_status: e.target.value })} className="block min-h-11 w-full rounded-[8px] border border-line bg-surface px-3 text-sm">
                        <option value="">Choose…</option>
                        <option value="single">Single</option>
                        <option value="married">Married</option>
                        <option value="widowed">Widowed</option>
                        <option value="divorced">Divorced</option>
                      </select>
                    </Field>
                  </div>
                </div>
              )}
              <Field label="Remarks" required error={fe.remarks} hint="Never type a full Aadhaar number.">
                <Input value={remarks} onChange={(e) => setRemarks(e.target.value)} />
              </Field>
              <FormError error={error} />
              <div className="flex flex-col gap-2 md:flex-row">
                <Button variant="primary" busy={busy} onClick={() => void (isAadhaar ? verify() : act('review', { decision: 'verified', remarks }))}>Verify{isAadhaar ? ' and save details' : ''}</Button>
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
