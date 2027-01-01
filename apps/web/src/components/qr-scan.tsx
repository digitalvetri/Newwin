import { useEffect, useRef, useState } from 'react';
import wasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';
import { Button, Dialog } from './ui';

type Reader = typeof import('zxing-wasm/reader');
let reader: Promise<Reader> | null = null;
/** The reader and its program come from this server only. Loaded when the camera is opened. */
const load = () => (reader ??= import('zxing-wasm/reader').then((m) => {
  m.prepareZXingModule({ overrides: { locateFile: () => wasmUrl } });
  return m;
}));

/** The secure QR is one long number; the old one starts with UIDAI's XML. The server decides what it is worth. */
const isAadhaar = (t: string) => /^\d{100,}$/.test(t.trim()) || t.includes('PrintLetterBarcodeData');
const why = (e: unknown) => {
  const name = (e as Error).name;
  if (name === 'NotAllowedError') return 'The camera is blocked for this app. Allow it in the browser, then try again.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No camera was found on this device.';
  if (name === 'NotReadableError') return 'Another app is using the camera. Close it and try again.';
  return `The camera did not start: ${(e as Error).message}`;
};

/** Camera scan of the Aadhaar QR (C-04): it finds the QR by itself, nobody takes a picture. */
export function QrScan({ onFound, onClose, onUpload }: { onFound: (text: string) => void; onClose: () => void; onUpload: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [other, setOther] = useState(false);
  const [ready, setReady] = useState(false);
  const [slow, setSlow] = useState(false);
  const [torch, setTorch] = useState<{ track: MediaStreamTrack; on: boolean } | null>(null);
  const [turn, setTurn] = useState(0);
  const found = useRef(onFound);
  useEffect(() => { found.current = onFound; });
  useEffect(() => {
    let live = true;
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setTimeout>;
    const late = setTimeout(() => setSlow(true), 15_000);
    setError(null);
    (async () => {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('this browser cannot use the camera here');
      stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } });
      if (!live) return stream.getTracks().forEach((t) => t.stop());
      const v = video.current!;
      v.srcObject = stream;
      await v.play();
      const track = stream.getVideoTracks()[0]!;
      if ((track.getCapabilities?.() as { torch?: boolean } | undefined)?.torch) setTorch({ track, on: false });
      const m = await load();
      if (!live) return;
      setReady(true);
      const canvas = document.createElement('canvas');
      const g = canvas.getContext('2d', { willReadFrequently: true })!;
      const look = async () => {
        if (!live) return;
        if (v.videoWidth) {
          canvas.width = v.videoWidth;
          canvas.height = v.videoHeight;
          g.drawImage(v, 0, 0);
          const hits = await m.readBarcodes(g.getImageData(0, 0, canvas.width, canvas.height), { formats: ['QRCode'], tryHarder: true, maxNumberOfSymbols: 2 });
          const qr = hits.find((h) => h.isValid && isAadhaar(h.text));
          if (qr && live) return found.current(qr.text.trim());
          setOther(hits.some((h) => h.isValid));
        }
        timer = setTimeout(() => void look().catch(fail), 80);
      };
      await look();
    })().catch(fail);
    function fail(e: unknown) { if (live) setError(why(e)); }
    return () => { live = false; clearTimeout(timer); clearTimeout(late); stream?.getTracks().forEach((t) => t.stop()); };
  }, [turn]);
  const light = () => {
    if (!torch) return;
    const on = !torch.on;
    torch.track.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] }).then(() => setTorch({ ...torch, on }), () => setTorch(null));
  };
  return (
    <Dialog title="Scan the Aadhaar QR" onClose={onClose}>
      {error ? (
        <>
          <p role="alert" className="rounded-card border border-danger/30 bg-danger/5 p-3 text-sm text-danger">{error}</p>
          <div className="mt-4 flex flex-wrap gap-2"><Button variant="primary" onClick={() => setTurn(turn + 1)}>Try again</Button><Button onClick={onUpload}>Upload a photo instead</Button></div>
        </>
      ) : (
        <>
          <div className="relative overflow-hidden rounded-card bg-ink">
            <video ref={video} muted playsInline aria-label="Camera" className="aspect-square w-full object-cover" />
            <div aria-hidden className="pointer-events-none absolute inset-[12%] rounded-card border-4 border-gold" />
          </div>
          <p role="status" className="mt-3 text-center text-sm">
            {!ready ? 'Starting the camera…' : other ? 'This QR is not from an Aadhaar. Show the large QR of the card or letter.' : 'Hold the large QR inside the frame. It is read by itself.'}
          </p>
          {slow && <p className="mt-1 text-center text-sm text-muted">Not found yet? Come closer, keep the card flat and turn it away from bright light.</p>}
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            {torch && <Button onClick={light}>{torch.on ? 'Light off' : 'Light on'}</Button>}
            <Button onClick={onUpload}>Upload a photo instead</Button>
          </div>
        </>
      )}
    </Dialog>
  );
}
