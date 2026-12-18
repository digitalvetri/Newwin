import { useEffect, useState } from 'react';
import { api, ApiError, previewPdf, uploadFile, type List } from '../api';
import { Button, Card, DataTable, EmptyState, ErrorState, Field, FormError, Input, PageHeader, Skeleton, StatusBadge, useLoad } from '../components/ui';
import { fmtDateTime } from '../components/ui';

interface TemplateRow {
  id: string;
  code: string;
  version: number;
  name: string;
  language: 'ta' | 'en' | 'ta_en';
  status: 'draft' | 'active' | 'retired';
  created_at: string;
  approved_at: string | null;
  pending_text: boolean;
  dummy_layout: boolean;
  test_only: boolean;
}

const UNDERTAKING = 'TAMIL_UNDERTAKING';
const TONE = { draft: 'blue', active: 'green', retired: 'grey' } as const;

/** Why a version cannot be activated, in words (§28.7). null when it can. */
function blocker(t: TemplateRow): string | null {
  if (t.test_only) return 'Rendering check for testing only. It is never activated.';
  if (t.status !== 'draft') return `Version ${t.version} is ${t.status}. Only a draft can be activated.`;
  if (t.pending_text) return 'Contains PENDING text. Load a version with the confirmed wording first.';
  return null;
}

/**
 * Document templates (§23.4, §27.26). Read-only list, sandboxed preview and activation.
 * No editor in Slice 4: new versions are loaded by script.
 */
export function TemplatesPage() {
  const list = useLoad(() => api<List<TemplateRow>>('GET', '/templates?limit=100').then((r) => r.data), []);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const rows = list.data ?? [];
  const selected = rows.find((r) => r.id === selectedId) ?? null;

  return (
    <>
      <PageHeader title="Document templates" crumbs={['Settings']}>
        Templates are loaded by script as drafts. Preview a draft with DUMMY data, then activate it. Activating retires the version in use.
      </PageHeader>
      {list.loading ? <Skeleton rows={6} /> : list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
          <DataTable
            rows={rows}
            rowKey={(r) => r.id}
            empty={<EmptyState title="No templates loaded">Run the template loader (pnpm templates:load) to add the drafts.</EmptyState>}
            columns={[
              {
                key: 'code',
                label: 'Template',
                render: (r) => (
                  <button type="button" className="text-left font-medium text-primary underline-offset-2 hover:underline" aria-pressed={r.id === selectedId} onClick={() => setSelectedId(r.id)}>
                    {r.code}
                    <span className="block text-xs font-normal text-muted">{r.name}</span>
                  </button>
                ),
              },
              { key: 'version', label: 'Ver', render: (r) => <span className="tabular">{r.version}</span>, align: 'right' },
              {
                key: 'status',
                label: 'Status',
                render: (r) => (
                  <span className="flex flex-wrap gap-1">
                    <StatusBadge status={r.status} tone={TONE[r.status]} />
                    {r.pending_text && <StatusBadge status="PENDING text" tone="amber" />}
                    {r.dummy_layout && <StatusBadge status="DUMMY layout" tone="amber" />}
                    {r.test_only && <StatusBadge status="Test only" tone="grey" />}
                  </span>
                ),
              },
            ]}
          />
          <div>{selected ? <Preview key={selected.id} t={selected} rows={rows} onChanged={list.reload} /> : <EmptyState title="Choose a template">Its DUMMY preview opens here.</EmptyState>}</div>
        </div>
      )}
    </>
  );
}

function Preview({ t, rows, onChanged }: { t: TemplateRow; rows: TemplateRow[]; onChanged: () => void }) {
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [pdfBusy, setPdfBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [scan, setScan] = useState<File | null>(null);
  const [confirmedBy, setConfirmedBy] = useState('');
  useEffect(() => () => { if (pdfUrl) URL.revokeObjectURL(pdfUrl); }, [pdfUrl]);

  const current = rows.find((r) => r.code === t.code && r.status === 'active');
  const why = blocker(t);
  const needsConfirmation = t.code === UNDERTAKING;

  const makePdf = async () => {
    setPdfBusy(true);
    setError(null);
    try {
      setPdfUrl(await previewPdf(t.id));
    } catch (e) {
      setError(e as ApiError);
    } finally {
      setPdfBusy(false);
    }
  };

  const activate = async () => {
    setBusy(true);
    setError(null);
    try {
      const body: Record<string, string> = {};
      if (needsConfirmation) {
        if (!scan || !confirmedBy.trim()) throw new ApiError({ code: 'confirmation_required', title: 'Attach the scan of the original and name the person who confirmed the text.', status: 422 });
        body.source_file_id = await uploadFile(scan, scan.name, 'signed_document');
        body.legal_text_confirmed_by = confirmedBy.trim();
      }
      await api('POST', `/templates/${t.id}/activate`, body);
      setConfirming(false);
      onChanged();
    } catch (e) {
      setError(e as ApiError);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold">{t.code} · version {t.version}</h2>
          <p className="text-xs text-muted">Loaded {fmtDateTime(t.created_at)}{t.approved_at ? ` · activated ${fmtDateTime(t.approved_at)}` : ''}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {pdfUrl ? <a className="inline-flex h-10 items-center rounded-[8px] border border-line px-3 text-sm font-medium" href={pdfUrl} download={`${t.code}-v${t.version}-DUMMY-preview.pdf`}>Save PDF preview</a> : <Button busy={pdfBusy} onClick={() => void makePdf()}>Make PDF preview</Button>}
        </div>
      </div>
      <FormError error={error} />
      <iframe
        title={`DUMMY preview of ${t.code} version ${t.version}`}
        src={`/api/v1/templates/${t.id}/preview-frame`}
        sandbox=""
        className="h-[70vh] w-full rounded-[8px] border border-line bg-white"
      />
      <div className="mt-4 border-t border-line pt-4">
        {why ? (
          <p className="text-sm text-muted" role="status">{why}</p>
        ) : !confirming ? (
          <Button variant="primary" onClick={() => setConfirming(true)}>Activate version {t.version}</Button>
        ) : (
          <div className="grid gap-3">
            <p className="text-sm">
              {current ? `Version ${current.version} is in use now. Activating version ${t.version} retires it. New documents use version ${t.version}; documents already made keep their version.` : `No version of ${t.code} is in use. New documents will use version ${t.version}.`}
              {t.dummy_layout && ' This is a DUMMY layout: production refuses it.'}
            </p>
            {needsConfirmation && (
              <>
                <Field label="Scan of the original undertaking" required hint="The image the transcription was checked against (§14.3).">
                  <Input type="file" accept="image/png,image/jpeg" onChange={(e) => setScan(e.target.files?.[0] ?? null)} />
                </Field>
                <Field label="Confirmed by" required hint="The company's authorised signatory who confirmed the text in writing.">
                  <Input value={confirmedBy} onChange={(e) => setConfirmedBy(e.target.value)} />
                </Field>
              </>
            )}
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" busy={busy} onClick={() => void activate()}>Activate version {t.version}{current ? ` and retire version ${current.version}` : ''}</Button>
              <Button variant="ghost" onClick={() => setConfirming(false)}>Cancel</Button>
            </div>
          </div>
        )}
      </div>
    </Card>
  );
}
