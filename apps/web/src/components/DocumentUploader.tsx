import { useEffect, useImperativeHandle, useRef, useState, type PointerEvent, type Ref } from 'react';
import { ApiError, uploadFile } from '../api';
import { Button, FormError } from './ui';

type Rect = { x: number; y: number; w: number; h: number };
const MAX_SIDE = 1600;

/** Lets the form around it finish a chosen but not uploaded picture (F-10). */
export interface UploaderHandle {
  /** `none`: nothing chosen, or already uploaded. `mask`: the black box is not drawn yet. `failed`: the reason is shown. */
  finish: () => Promise<'none' | 'uploaded' | 'mask' | 'failed'>;
}

/**
 * Photo or document upload with a masking tool (§8.3): the agent drags black boxes over the first
 * eight Aadhaar digits before anything leaves the phone. The server checks again with OCR and
 * refuses an unmasked image (unmasked_aadhaar), so this tool is a help, not the control.
 */
export function DocumentUploader({
  label,
  classification,
  mask,
  onUploaded,
  ref,
}: {
  ref?: Ref<UploaderHandle>;
  label: string;
  classification: 'identity' | 'photo' | 'signed_document';
  mask: boolean;
  onUploaded: (fileId: string) => Promise<void> | void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [boxes, setBoxes] = useState<Rect[]>([]);
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);
  const [preview, setPreview] = useState<Rect | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [done, setDone] = useState(false);

  useEffect(() => {
    const c = canvas.current;
    if (!c || !img) return;
    const ctx = c.getContext('2d')!;
    ctx.drawImage(img, 0, 0, c.width, c.height);
    ctx.fillStyle = '#000';
    for (const b of [...boxes, ...(preview ? [preview] : [])]) ctx.fillRect(b.x, b.y, b.w, b.h);
  }, [img, boxes, preview]);

  const pick = (file: File | undefined) => {
    setError(null);
    setDone(false);
    setBoxes([]);
    if (!file) return;
    if (!['image/jpeg', 'image/png'].includes(file.type)) {
      setError(new ApiError({ code: 'unsupported_type', title: 'Use a JPEG or PNG photo', status: 415 }));
      return;
    }
    const url = URL.createObjectURL(file);
    const i = new Image();
    i.onload = () => {
      const scale = Math.min(1, MAX_SIDE / Math.max(i.width, i.height));
      const c = canvas.current!;
      c.width = Math.round(i.width * scale);
      c.height = Math.round(i.height * scale);
      setImg(i);
      URL.revokeObjectURL(url);
    };
    i.onerror = () => setError(new ApiError({ code: 'file_unusable', title: 'This image cannot be read. Take the photo again.', status: 422 }));
    i.src = url;
  };

  const point = (e: PointerEvent<HTMLCanvasElement>) => {
    const c = canvas.current!;
    const r = c.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * c.width, y: ((e.clientY - r.top) / r.height) * c.height };
  };
  const rectFrom = (a: { x: number; y: number }, b: { x: number; y: number }): Rect => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) });

  const send = async (): Promise<boolean> => {
    if (!canvas.current) return false;
    setBusy(true);
    setError(null);
    try {
      // Re-drawn on a canvas, so the upload never carries the camera's EXIF data either.
      const blob = await new Promise<Blob>((res, rej) => canvas.current!.toBlob((b) => (b ? res(b) : rej(new Error('The image could not be prepared'))), 'image/jpeg', 0.9));
      const id = await uploadFile(blob, `${label}.jpg`, classification);
      await onUploaded(id);
      setDone(true);
      return true;
    } catch (e) {
      setError(e instanceof ApiError ? e : new ApiError({ code: 'client', title: (e as Error).message, status: 0 }));
      return false;
    } finally {
      setBusy(false);
    }
  };
  useImperativeHandle(ref, () => ({
    finish: async () => {
      if (!img || done) return 'none';
      if (mask && boxes.length === 0) return 'mask';
      return (await send()) ? 'uploaded' : 'failed';
    },
  }));

  return (
    <div className="rounded-card border border-line p-3">
      <p className="mb-2 text-sm font-medium">{label}</p>
      <input
        type="file"
        accept="image/jpeg,image/png"
        capture="environment"
        aria-label={`Choose ${label}`}
        className="block w-full text-sm file:mr-3 file:min-h-11 file:rounded-card file:border file:border-line file:bg-surface file:px-3"
        onChange={(e) => pick(e.target.files?.[0])}
      />
      <canvas
        ref={canvas}
        className={img ? 'mt-3 w-full touch-none rounded-card border border-line' : 'hidden'}
        onPointerDown={(e) => mask && setDrag(point(e))}
        onPointerMove={(e) => drag && setPreview(rectFrom(drag, point(e)))}
        onPointerUp={(e) => {
          if (drag) setBoxes((b) => [...b, rectFrom(drag, point(e))]);
          setDrag(null);
          setPreview(null);
        }}
      />
      {img && mask && (
        <p className="mt-2 text-xs text-muted">
          Drag over the first eight Aadhaar digits to black them out. Only the last four may show. {boxes.length > 0 && <button type="button" className="text-primary underline" onClick={() => setBoxes([])}>Clear boxes</button>}
        </p>
      )}
      <div className="mt-3"><FormError error={error} /></div>
      {img && !done && (
        <Button variant="primary" className="mt-2 w-full md:w-auto" busy={busy} disabled={mask && boxes.length === 0} onClick={() => void send()}>
          {mask ? 'Upload masked image' : 'Upload'}
        </Button>
      )}
      {done && <p className="mt-2 text-sm text-success">Uploaded. The virus check runs in the background.</p>}
    </div>
  );
}
