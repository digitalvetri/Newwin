import { useEffect, useState, useSyncExternalStore } from 'react';
import { Button, Card, Dialog } from './ui';

/** New Win as an app on the phone (decision 0032): installing it, and opening papers when there are no browser tabs. */

/** Chrome's own question "Install app?", kept until somebody presses our button. */
interface InstallEvent extends Event { prompt: () => Promise<unknown>; userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> }

/** Opened from its icon, without the browser around it. */
const asApp = () => matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;
const touch = () => matchMedia('(pointer: coarse)').matches;
/** An iPad says it is a Mac, but a Mac has no touch screen. */
const isApple = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

function store<T>(value: T) {
  const ears = new Set<() => void>();
  return {
    get: () => value,
    set: (v: T) => { value = v; ears.forEach((f) => f()); },
    listen: (f: () => void) => { ears.add(f); return () => { ears.delete(f); }; },
  };
}
const install = store<InstallEvent | null>(null);
const installed = store(false);
const paper = store<{ url: string; name: string } | null>(null);
const useStore = <T,>(s: ReturnType<typeof store<T>>) => useSyncExternalStore(s.listen, s.get);

/** Called once, before the first page is drawn: Chrome asks early. */
export function startPhoneApp() {
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); install.set(e as InstallEvent); });
  window.addEventListener('appinstalled', () => { install.set(null); installed.set(true); });
  // Only for the "No internet" page. Without it everything else works the same.
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch((e: unknown) => console.warn('The "No internet" page is not ready on this device', e));
}

/** How this device can install the app: with a button, with Apple's two steps, from the menu of the browser, or not at all. */
function useWay(): 'button' | 'apple' | 'menu' | 'done' | null {
  const ask = useStore(install);
  const done = useStore(installed);
  if (asApp()) return null;
  if (done) return 'done';
  if (ask) return 'button';
  if (isApple()) return 'apple';
  return touch() ? 'menu' : null;
}

function InstallSteps({ way }: { way: 'button' | 'apple' | 'menu' | 'done' }) {
  if (way === 'done') return <p role="status" className="text-sm">Installed. Open NEWWIN from its icon on your phone.</p>;
  if (way === 'apple') return <ol className="list-decimal space-y-1 pl-5 text-sm"><li>Press <b>Share</b> in the browser.</li><li>Press <b>Add to Home Screen</b>.</li></ol>;
  if (way === 'menu') return <p className="text-sm">Open the menu of the browser and press <b>Install app</b> or <b>Add to Home screen</b>.</p>;
  return null;
}

const askInstall = async () => {
  const e = install.get();
  if (!e) return;
  // The question can be asked once; when it is refused, Chrome sends a new one later.
  install.set(null);
  await e.prompt();
};

/** On the Profile page. */
export function InstallCard() {
  const way = useWay();
  if (!way) return null;
  return (
    <Card className="mb-6">
      <h2 className="mb-2">Use NEWWIN like an app</h2>
      <p className="mb-3 text-sm text-muted">It opens from its own icon and fills the screen. It still needs the internet.</p>
      <InstallSteps way={way} />
      {way === 'button' && <Button variant="primary" onClick={() => void askInstall()}>Install app</Button>}
    </Card>
  );
}

/** Under the sign-in form, only on a phone or tablet. */
export function InstallLine() {
  const way = useWay();
  const [open, setOpen] = useState(false);
  if (!way || !touch()) return null;
  const link = 'mx-auto block min-h-11 px-3 text-sm text-cream underline';
  if (way === 'button') return <button type="button" className={link} onClick={() => void askInstall()}>Install app</button>;
  if (way === 'done' || open) return <div className="mt-3 text-cream"><InstallSteps way={way} /></div>;
  return <button type="button" className={link} onClick={() => setOpen(true)}>Install as an app</button>;
}

/** Where a paper is shown. In the browser it is the new tab, opened on the press itself or the browser blocks it. */
export interface Place { show: (url: string, name: string) => Window | null; close: () => void }

const inBox: Place = { show: (url, name) => { paper.set({ url, name }); return null; }, close: () => undefined };
/** On the phone, the app has no tabs: the paper comes in a box over the page, so there is always a way back. */
const needsBox = () => asApp() && touch();

/** Call this on the press, before any waiting. When the browser blocks the tab, the file is saved instead. */
export function openPlace(): Place {
  if (needsBox()) return inBox;
  const tab = window.open('about:blank', '_blank');
  return {
    show: (url, name) => { if (tab) tab.location.href = url; else saveFile(url, name); return tab; },
    close: () => tab?.close(),
  };
}

/** Saves a file to the device. */
export function saveFile(url: string, name: string) {
  if (needsBox()) { inBox.show(url, name); return; }
  download(url, name);
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function download(url: string, name: string) {
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
}

/** A phone opens a file by its ending, so one without gets it from what it is. */
const named = (name: string, type: string) => (/\.\w{2,4}$/.test(name) ? name : `${name}.${{ 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }[type] ?? 'bin'}`);

/** One paper that is ready: open or send it with the phone's own list (print, WhatsApp, Files), or save it. */
export function PaperBox() {
  const p = useStore(paper);
  const [file, setFile] = useState<File | null>(null);
  const [wrong, setWrong] = useState<string | null>(null);
  useEffect(() => {
    setFile(null);
    setWrong(null);
    if (!p) return undefined;
    let gone = false;
    // Read now: the phone opens its list only directly on a press.
    fetch(p.url).then((r) => r.blob()).then((b) => { if (!gone) setFile(new File([b], named(p.name, b.type), { type: b.type })); }, () => { if (!gone) setWrong('The file could not be read. Close this and try again.'); });
    return () => { gone = true; setTimeout(() => URL.revokeObjectURL(p.url), 60_000); };
  }, [p]);
  if (!p) return null;
  const sends = !!file && typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] });
  const send = async () => {
    setWrong(null);
    try { await navigator.share({ files: [file!] }); } catch (e) { if ((e as Error).name !== 'AbortError') setWrong('The phone could not open it. Press Save instead.'); }
  };
  return (
    <Dialog title="Your file is ready" onClose={() => paper.set(null)}>
      <p className="mb-4 break-all text-sm text-muted">{file?.name ?? p.name}</p>
      {file?.type.startsWith('image/') && <img src={p.url} alt={p.name} className="mx-auto mb-4 max-h-[55vh] rounded-card" />}
      <div className="flex flex-wrap gap-2">
        {sends && <Button variant="primary" onClick={() => void send()}>Open, print or send</Button>}
        <Button variant={sends ? 'secondary' : 'primary'} disabled={!file} onClick={() => download(p.url, file!.name)}>Save</Button>
      </div>
      {wrong && <p role="alert" className="mt-3 text-sm text-danger">{wrong}</p>}
    </Dialog>
  );
}

/** "Save the PDF" inside a box that is already open. */
export function SavePdf({ url, name }: { url: string; name: string }) {
  // A copy of its own, because the box below lets go of its file when it closes.
  const inApp = async () => inBox.show(URL.createObjectURL(await (await fetch(url)).blob()), name);
  return <a href={url} download={name} onClick={(e) => { if (needsBox()) { e.preventDefault(); void inApp(); } }} className="inline-flex min-h-11 items-center rounded-[var(--radius-control)] bg-primary px-5 text-sm font-semibold text-white">Save the PDF</a>;
}
