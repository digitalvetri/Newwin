import { useEffect, useState } from 'react';
import { ApiError, afterScan, openFile } from '../api';
import { Button, Dialog, FormError } from './ui';

/** Opens one private file over the page. Every opening is on record at the server. */
export function ViewFile({ fileId, label, purpose, pdf, name }: { fileId: string; label: string; purpose: string; pdf?: boolean; name?: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  const open = async () => {
    setBusy(true);
    setError(null);
    try {
      setUrl(await afterScan(() => openFile(fileId, purpose)));
    } catch (e) {
      setError(e instanceof ApiError ? e : new ApiError({ code: 'client', title: (e as Error).message, status: 0 }));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button variant="ghost" className="px-3" busy={busy} aria-label={`View ${label}`} onClick={() => void open()}>View</Button>
      {(url || error) && (
        <Dialog title={label} wide onClose={() => { setUrl(null); setError(null); }}>
          <FormError error={error} />
          {url && (pdf ? <a href={url} download={name ?? `${label}.pdf`} className="inline-flex min-h-11 items-center rounded-[var(--radius-control)] bg-primary px-5 text-sm font-semibold text-white">Save the PDF</a> : <img src={url} alt={label} className="mx-auto max-h-[70vh] rounded-card" />)}
        </Dialog>
      )}
    </>
  );
}
