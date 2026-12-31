import { useEffect, useState, type ChangeEvent } from 'react';
import { afterScan, openFile, uploadFile } from '../api';
import { toApiError } from './loan-ui';
import { readPhoto } from './photo-crop';
import { cx, FormError } from './ui';

const LONGEST = 1600;

/** The whole picture, made small enough for a slow phone line. */
export async function small(file: File): Promise<Blob> {
  const img = await readPhoto(file);
  const k = Math.min(1, LONGEST / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * k);
  c.height = Math.round(img.height * k);
  const g = c.getContext('2d')!;
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(img, 0, 0, c.width, c.height);
  const blob = await new Promise<Blob | null>((ok) => c.toBlob(ok, 'image/jpeg', 0.85));
  if (!blob) throw new Error('The photo could not be made. Try another one.');
  return blob;
}

/** One photo of many people or of a place: taken here or chosen, shown whole. Taking it again replaces it (C-19). */
export function PhotoField({ id, title, fileId, onSaved, purpose, note }: { id?: string; title: string; fileId: string | null; onSaved?: (fileId: string) => Promise<unknown>; purpose: string; note?: string }) {
  const [shown, setShown] = useState<{ of: string; url: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ReturnType<typeof toApiError> | null>(null);
  const [unseen, setUnseen] = useState(false);
  useEffect(() => {
    if (!fileId || shown?.of === fileId) return;
    let gone = false;
    setUnseen(false);
    afterScan(() => openFile(fileId, purpose)).then((url) => { if (gone) URL.revokeObjectURL(url); else setShown({ of: fileId, url }); }, () => { if (!gone) setUnseen(true); });
    return () => { gone = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileId]);
  const pick = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    setBusy(true);
    setError(null);
    try {
      const blob = await small(f);
      const saved = await uploadFile(blob, 'photo.jpg', 'photo');
      setShown({ of: saved, url: URL.createObjectURL(blob) });
      await afterScan(() => onSaved!(saved));
    } catch (err) {
      setError(toApiError(err));
      if (!fileId) setShown(null);
    } finally {
      setBusy(false);
    }
  };
  const choice = cx('inline-flex min-h-11 cursor-pointer items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-5 text-sm font-semibold focus-within:outline-2 focus-within:outline-primary hover:border-primary hover:text-primary', busy && 'pointer-events-none opacity-60');
  const has = Boolean(fileId || shown);
  return (
    <div id={id} tabIndex={-1} className="outline-none">
      <p className="mb-1 text-sm font-medium">{title}</p>
      {has && (shown ? <img src={shown.url} alt={title} className="mb-2 max-h-56 rounded-card border border-line object-contain" /> : <p className="mb-2 text-sm text-muted">{unseen ? 'Photo saved. It cannot be shown here.' : 'Photo saved, opening it…'}</p>)}
      {!has && <p className="mb-2 text-sm text-muted">{note ?? 'No photo yet'}</p>}
      {onSaved && (
        <div className="flex flex-wrap gap-2">
          <label className={choice}>{busy ? 'Saving the photo…' : has ? 'Take it again' : 'Take photo'}<input type="file" accept="image/*" capture="environment" className="sr-only" disabled={busy} aria-label={`${title}: take a photo`} onChange={(e) => void pick(e)} /></label>
          <label className={choice}>Choose a file<input type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif" className="sr-only" disabled={busy} aria-label={`${title}: choose a file`} onChange={(e) => void pick(e)} /></label>
        </div>
      )}
      <FormError error={error} />
    </div>
  );
}
