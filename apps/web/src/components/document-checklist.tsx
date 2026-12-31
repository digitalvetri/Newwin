import { useEffect, useState, type ChangeEvent } from 'react';
import { api, ApiError, openFile, uploadFile, type List } from '../api';
import type { Profile } from '../pages/customers';
import { useSession } from '../session';
import { DocumentUploader } from './DocumentUploader';
import { Button, cx, ErrorState, fmtDateTime, FormError, Skeleton, useLoad } from './ui';

interface Row { id: string; document_type: string; version: number; file_id: string; mime_type: string; uploaded_at: string; scan_status: string }
const WANTED: { type: string; label: string; optional?: boolean }[] = [
  { type: 'aadhaar_front', label: 'Aadhaar front' },
  { type: 'aadhaar_back', label: 'Aadhaar back' },
  { type: 'pan', label: 'PAN card' },
  { type: 'voter_id_front', label: 'Voter ID front', optional: true },
  { type: 'voter_id_back', label: 'Voter ID back', optional: true },
];

/** Which documents the customer has given, and which are missing (decision 0022). */
export function DocumentChecklist({ p, onChanged }: { p: Profile; onChanged: () => Promise<void> | void }) {
  const { can } = useSession();
  const docs = useLoad(() => api<List<Row>>('GET', `/customers/${p.id}/documents`), [p.id]);
  const [shown, setShown] = useState<{ url: string; label: string; pdf: boolean } | null>(null);
  const [masking, setMasking] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  useEffect(() => () => { if (shown) URL.revokeObjectURL(shown.url); }, [shown]);
  const rows = docs.data?.data ?? [];
  // The virus check takes a few seconds; look again so "Checking" does not stay on screen.
  const pending = rows.some((d) => d.scan_status === 'pending');
  const { reload } = docs;
  useEffect(() => {
    if (!pending) return;
    const t = setInterval(() => void reload(), 4000);
    return () => clearInterval(t);
  }, [pending, reload]);
  if (!can('document.view')) return <p className="text-sm text-muted">You cannot open documents.</p>;
  if (docs.loading && !docs.data) return <Skeleton rows={3} />;
  if (docs.error) return <ErrorState error={docs.error} onRetry={docs.reload} />;

  const run = async (key: string, work: () => Promise<unknown>) => {
    setBusy(key);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(e instanceof ApiError ? e : new ApiError({ code: 'client', title: (e as Error).message, status: 0 }));
    } finally {
      setBusy(null);
    }
  };
  const attach = async (document_type: string, file_id: string) => {
    await api('POST', `/customers/${p.id}/documents`, { document_type, file_id });
    await docs.reload();
    await onChanged();
  };
  const pick = (type: string) => (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) void run(type, async () => attach(type, await uploadFile(file, file.name, 'identity')));
  };
  const view = (label: string, fileId: string, pdf: boolean) => void run(fileId, async () => setShown({ url: await openFile(fileId, 'Customer profile review'), label, pdf }));
  const others = rows.filter((d) => !WANTED.some((w) => w.type === d.document_type));
  const given = WANTED.filter((w) => !w.optional && rows.some((d) => d.document_type === w.type)).length;
  const needed = WANTED.filter((w) => !w.optional).length;

  return (
    <>
      <p className={cx('mb-2 text-sm font-medium', given === needed ? 'text-success' : 'text-warning')}>{given} of {needed} documents submitted</p>
      <FormError error={error} />
      <ul className="divide-y divide-line">
        <li className="flex min-h-14 flex-wrap items-center justify-between gap-2 py-2 text-sm">
          <span className="font-medium">Photo</span>
          <span className="flex items-center gap-3">{p.photo_file_id ? <><span className="text-success">✓ Submitted</span><Button variant="ghost" aria-label="View Photo" busy={busy === p.photo_file_id} onClick={() => view('Photo', p.photo_file_id!, false)}>View</Button></> : <span className="text-danger">✗ Missing</span>}</span>
        </li>
        {[...WANTED, ...others.map((d) => ({ type: d.document_type, label: d.document_type.replace(/_/g, ' '), optional: true }))].map((w) => {
          const d = rows.find((x) => x.document_type === w.type);
          const aadhaar = w.type.startsWith('aadhaar');
          return (
            <li key={w.type} className="py-2 text-sm">
              <div className="flex min-h-11 flex-wrap items-center justify-between gap-2">
                <span><span className="font-medium">{w.label}</span>{d && <span className="block text-xs text-muted">{fmtDateTime(d.uploaded_at)}{aadhaar && ' · number masked'}</span>}</span>
                <span className="flex items-center gap-3">
                  {d ? (
                    <>
                      {d.scan_status === 'infected' ? <span className="text-danger">✗ Rejected by the virus check</span> : <span className="text-success">✓ Submitted</span>}
                      {d.scan_status === 'pending' ? <span className="text-muted">Checking…</span> : d.scan_status !== 'infected' && <Button variant="ghost" aria-label={`View ${w.label}`} busy={busy === d.file_id} onClick={() => view(w.label, d.file_id, d.mime_type === 'application/pdf')}>View</Button>}
                    </>
                  ) : <span className={w.optional ? 'text-muted' : 'text-danger'}>{w.optional ? '– Optional' : '✗ Missing'}</span>}
                  {(!d || d.scan_status === 'infected') && can('customer.write') && can('document.upload') && (aadhaar ? (
                    <Button aria-label={`Upload ${w.label}`} onClick={() => setMasking(masking === w.type ? null : w.type)}>Upload</Button>
                  ) : (
                    <label className={cx('inline-flex min-h-11 cursor-pointer items-center rounded-[var(--radius-control)] border border-line px-5 font-semibold focus-within:ring-2 focus-within:ring-primary/40 hover:text-primary', busy === w.type && 'opacity-60')}>
                      {busy === w.type ? 'Uploading…' : 'Upload'}
                      <input type="file" className="sr-only" aria-label={`Upload ${w.label}`} disabled={busy !== null} accept="image/jpeg,image/png,application/pdf" onChange={pick(w.type)} />
                    </label>
                  ))}
                </span>
              </div>
              {masking === w.type && <DocumentUploader label={w.label} classification="identity" mask onUploaded={async (id) => { await attach(w.type, id); setMasking(null); }} />}
            </li>
          );
        })}
      </ul>
      {shown && (
        <div className="mt-4">
          <p className="mb-2 text-sm font-medium">{shown.label}</p>
          {shown.pdf ? <a href={shown.url} download={`${p.customer_code} ${shown.label}.pdf`} className="text-sm text-primary underline">Download {shown.label}</a> : <img src={shown.url} alt={shown.label} className="max-h-[70vh] rounded-card border border-line" />}
          <Button className="mt-2 block" onClick={() => setShown(null)}>Close</Button>
        </div>
      )}
    </>
  );
}
