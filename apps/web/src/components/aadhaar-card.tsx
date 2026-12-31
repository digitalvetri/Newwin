import { useEffect, useState, type ReactNode } from 'react';
import { afterScan, openFile } from '../api';
import { StatusBadge } from './ui';

/** Shows a stored private image once its virus check is done. */
export function StoredPhoto({ fileId, purpose, alt, className }: { fileId: string; purpose: string; alt: string; className?: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    let made: string | null = null;
    afterScan(() => openFile(fileId, purpose)).then(
      (u) => { if (live) { made = u; setUrl(u); } else URL.revokeObjectURL(u); },
      (e) => { if (live) setError((e as Error).message); },
    );
    return () => { live = false; if (made) URL.revokeObjectURL(made); };
  }, [fileId, purpose]);
  if (url) return <img src={url} alt={alt} className={className} />;
  return <span className={`${className ?? ''} flex items-center justify-center bg-primary-soft p-1 text-center text-xs text-muted`}>{error ?? 'Checking photo…'}</span>;
}

const date = (v: string | null | undefined) => (v ? new Date(`${v.slice(0, 10)}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');

/** What a genuine Aadhaar QR says about the person (decision 0022). */
export function AadhaarCard({ photo, name, masked, dob, gender, relative, address, madeOn, isTest }: { photo: ReactNode; name: string; masked: string | null; dob: string | null; gender: string | null; relative?: string | null; address: string; madeOn: string | null; isTest: boolean }) {
  return (
    <div className={`rounded-card border p-4 ${isTest ? 'border-danger/40 bg-danger/5' : 'border-success/40 bg-success/5'}`}>
      <div className="flex flex-col gap-4 sm:flex-row">
        <div className="w-28 shrink-0 [&>*]:aspect-[4/5] [&>*]:w-28 [&>*]:rounded-card [&>*]:object-cover">{photo}</div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-lg font-semibold">{name}</p>
            {!isTest && <StatusBadge status="Genuine UIDAI QR" tone="green" />}
            {isTest && <span className="rounded bg-danger px-2 py-0.5 text-xs font-bold text-white">NOT CHECKED: DUMMY TEST SIGNATURE</span>}
          </div>
          <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-muted">Aadhaar</dt><dd className="font-mono">{masked ? masked.replace(/(.{4})(?=.)/g, '$1 ') : '—'}</dd>
            <dt className="text-muted">Date of birth</dt><dd>{date(dob)}</dd>
            <dt className="text-muted">Gender</dt><dd className="capitalize">{gender ?? '—'}</dd>
            {relative && <><dt className="text-muted">Relative</dt><dd>{relative}</dd></>}
            <dt className="text-muted">Address</dt><dd>{address || '—'}</dd>
            <dt className="text-muted">QR made on</dt><dd>{date(madeOn)}</dd>
          </dl>
        </div>
      </div>
    </div>
  );
}

/** Where the person is in the one flow: Aadhaar, then PAN and credit, then register. */
export function FlowSteps({ at }: { at: 1 | 2 | 3 }) {
  return (
    <ol aria-label="Steps" className="mb-4 flex flex-wrap items-center gap-2 text-sm">
      {['Aadhaar', 'PAN and credit', 'Register'].map((s, i) => (
        <li key={s} aria-current={at === i + 1 ? 'step' : undefined} className="flex items-center gap-2">
          {i > 0 && <span aria-hidden className="h-px w-6 bg-line md:w-12" />}
          <span className={`flex size-7 items-center justify-center rounded-full text-xs font-semibold ${at >= i + 1 ? 'bg-primary text-white' : 'border border-line text-muted'}`}>{at > i + 1 ? '✓' : i + 1}</span>
          <span className={at === i + 1 ? 'font-semibold' : 'text-muted'}>{s}</span>
        </li>
      ))}
    </ol>
  );
}
