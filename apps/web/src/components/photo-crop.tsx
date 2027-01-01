import { useEffect, useRef, useState, type ChangeEvent, type PointerEvent } from 'react';
import { ApiError, uploadFile } from '../api';
import { Button, Dialog, FormError, useSubmit } from './ui';

const SIDE = 280;
const OUT = 512;
const MAX = 10 * 1024 * 1024;
const fail = (title: string) => new ApiError({ code: 'client', title, status: 0 });

export async function readPhoto(file: File): Promise<ImageBitmap> {
  if (file.size > MAX) throw fail('This photo is over 10 MB. Choose a smaller one.');
  try {
    return await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw fail('This phone or browser cannot open that kind of photo. Use a JPG or PNG, or take the photo here.');
  }
}

/** Take or choose a photo, move and zoom it inside a round frame, and save it small (C-16). */
export function PhotoPicker({ onSaved, label = 'Change photo' }: { onSaved: (fileId: string) => Promise<unknown>; label?: string }) {
  const [img, setImg] = useState<ImageBitmap | null>(null);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const pick = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    setError(null);
    try {
      setImg(await readPhoto(f));
      setAsking(false);
    } catch (err) {
      setError(err as ApiError);
    }
  };
  const choice = 'flex min-h-12 cursor-pointer items-center justify-center rounded-[var(--radius-control)] border border-line text-sm font-semibold focus-within:outline-2 focus-within:outline-primary hover:border-primary hover:text-primary';
  return (
    <>
      <Button onClick={() => { setError(null); setAsking(true); }}>{label}</Button>
      {asking && (
        <Dialog title="Photo" onClose={() => setAsking(false)}>
          <div className="grid gap-3">
            <FormError error={error} />
            <label className={choice}>Take a photo<input type="file" accept="image/*" capture="user" className="sr-only" onChange={(e) => void pick(e)} /></label>
            <label className={choice}>Choose a file<input type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif" className="sr-only" onChange={(e) => void pick(e)} /></label>
            <p className="text-center text-xs text-muted">Up to 10 MB. The app makes it small by itself.</p>
          </div>
        </Dialog>
      )}
      {img && <Crop img={img} onClose={() => setImg(null)} onSaved={onSaved} />}
    </>
  );
}

function Crop({ img, onClose, onSaved }: { img: ImageBitmap; onClose: () => void; onSaved: (fileId: string) => Promise<unknown> }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const base = SIDE / Math.min(img.width, img.height);
  const [zoom, setZoom] = useState(1);
  const [at, setAt] = useState({ x: 0, y: 0 });
  const drag = useRef<{ x: number; y: number } | null>(null);
  const clamp = (p: { x: number; y: number }, z: number) => {
    const [mx, my] = [(img.width * base * z - SIDE) / 2, (img.height * base * z - SIDE) / 2];
    return { x: Math.min(mx, Math.max(-mx, p.x)), y: Math.min(my, Math.max(-my, p.y)) };
  };
  const paint = (c: HTMLCanvasElement, side: number) => {
    const g = c.getContext('2d')!;
    const k = side / SIDE;
    const [w, h] = [img.width * base * zoom * k, img.height * base * zoom * k];
    g.fillStyle = '#fff';
    g.fillRect(0, 0, side, side);
    g.imageSmoothingQuality = 'high';
    g.drawImage(img, side / 2 - w / 2 + at.x * k, side / 2 - h / 2 + at.y * k, w, h);
  };
  useEffect(() => { if (canvas.current) paint(canvas.current, SIDE * 2); });
  const save = useSubmit(async () => {
    const c = document.createElement('canvas');
    c.width = c.height = OUT;
    paint(c, OUT);
    const blob = await new Promise<Blob | null>((ok) => c.toBlob(ok, 'image/jpeg', 0.86));
    if (!blob) throw fail('The photo could not be made. Try another one.');
    await onSaved(await uploadFile(blob, 'photo.jpg', 'photo'));
  }, onClose);
  const move = (dx: number, dy: number) => setAt((p) => clamp({ x: p.x + dx, y: p.y + dy }, zoom));
  return (
    <Dialog title="Move and zoom" onClose={onClose}>
      <form onSubmit={save.submit} className="flex flex-col items-center gap-4">
        <FormError error={save.error} />
        <canvas
          ref={canvas} width={SIDE * 2} height={SIDE * 2} style={{ width: SIDE, height: SIDE }}
          tabIndex={0} role="img" aria-label="Photo. Move it with the arrow keys"
          className="cursor-grab touch-none rounded-full border border-line active:cursor-grabbing"
          onPointerDown={(e: PointerEvent<HTMLCanvasElement>) => { e.currentTarget.setPointerCapture(e.pointerId); drag.current = { x: e.clientX, y: e.clientY }; }}
          onPointerMove={(e) => { if (!drag.current) return; move(e.clientX - drag.current.x, e.clientY - drag.current.y); drag.current = { x: e.clientX, y: e.clientY }; }}
          onPointerUp={() => { drag.current = null; }}
          onKeyDown={(e) => { const d = { ArrowLeft: [-8, 0], ArrowRight: [8, 0], ArrowUp: [0, -8], ArrowDown: [0, 8] }[e.key]; if (d) { e.preventDefault(); move(d[0]!, d[1]!); } }}
        />
        <label className="flex w-full max-w-72 items-center gap-3 text-sm">Zoom<input type="range" min={1} max={4} step={0.05} value={zoom} onChange={(e) => { const z = Number(e.target.value); setZoom(z); setAt((p) => clamp(p, z)); }} className="flex-1 accent-primary" /></label>
        <div className="flex gap-2"><Button variant="primary" type="submit" busy={save.busy}>Save photo</Button><Button onClick={onClose}>Cancel</Button></div>
      </form>
    </Dialog>
  );
}
