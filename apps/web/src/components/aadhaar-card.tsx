import { useEffect, useState, type ReactNode } from 'react';
import { afterScan, openFile } from '../api';
import { cx, fmtDate, StatusBadge } from './ui';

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

export type Address = Partial<Record<'door_number' | 'street' | 'area' | 'landmark' | 'village' | 'city' | 'district' | 'state' | 'pin_code', string | null>>;
export const addressLine = (a: Address | null | undefined) => (a ? [a.door_number, a.street, a.area, a.landmark, a.village !== a.city ? a.village : null, a.city, a.district !== a.city ? a.district : null, a.state, a.pin_code].filter(Boolean).join(', ') : '');
/** Completed years on today's date in India. */
export const ageOf = (dob: string) => {
  const t = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  return Number(t.slice(0, 4)) - Number(dob.slice(0, 4)) - (t.slice(5) < dob.slice(5) ? 1 : 0);
};
export const DummyQr = () => <span className="rounded bg-danger px-2 py-0.5 text-xs font-bold text-white">NOT CHECKED: DUMMY TEST SIGNATURE</span>;
export const FromAadhaar = () => <span className="ml-2 whitespace-nowrap rounded bg-gold/20 px-1.5 py-0.5 text-xs text-gold-dark">from Aadhaar</span>;

export interface CardPerson { full_name: string; aadhaar_masked: string | null; date_of_birth: string | null; gender: string | null; father_name?: string | null; spouse_name?: string | null; address: Address | null }
/** Who the Aadhaar says this is. `signed`: the fields UIDAI signed in the QR. */
export function AadhaarCard({ p, photo, signed, madeOn, isTest }: { p: CardPerson; photo: ReactNode; signed: string[]; madeOn?: string | null; isTest?: boolean }) {
  const row = (k: string, v: ReactNode, field: string) => <><dt className="text-muted">{k}</dt><dd className="min-w-0">{v || '—'}{v && signed.includes(field) && <FromAadhaar />}</dd></>;
  const genuine = signed.length > 0;
  return (
    <div className={cx('rounded-card border p-4', isTest ? 'border-danger/40 bg-danger/5' : genuine ? 'border-success/40 bg-success/5' : 'border-line')}>
      {genuine && <p className="mb-3">{isTest ? <DummyQr /> : <StatusBadge status="Genuine UIDAI QR" tone="green" />}</p>}
      <div className="flex flex-col gap-4 sm:flex-row">
        <div className="w-28 shrink-0 [&>*]:aspect-[4/5] [&>*]:w-28 [&>*]:rounded-card [&>*]:object-cover">{photo}</div>
        <dl className="grid min-w-0 flex-1 grid-cols-[auto_1fr] content-start gap-x-4 gap-y-1.5 text-sm">
          {row('Name', <span className="font-semibold">{p.full_name}</span>, 'full_name')}
          {row('Date of birth', p.date_of_birth && <>{fmtDate(p.date_of_birth)} ({ageOf(p.date_of_birth)} years)</>, 'date_of_birth')}
          {row('Gender', p.gender && <span className="capitalize">{p.gender}</span>, 'gender')}
          {p.father_name && row('Father', p.father_name, 'father_name')}
          {p.spouse_name && row('Husband or wife', p.spouse_name, 'spouse_name')}
          {row('Address', addressLine(p.address), 'address')}
          <dt className="text-muted">Aadhaar</dt><dd className="whitespace-nowrap font-mono">{p.aadhaar_masked ? p.aadhaar_masked.replace(/(.{4})(?=.)/g, '$1 ') : 'Not read yet'}</dd>
          {madeOn && <><dt className="text-muted">QR made on</dt><dd>{fmtDate(madeOn)}</dd></>}
        </dl>
      </div>
    </div>
  );
}
export const NoPhoto = () => <span className="flex items-center justify-center bg-primary-soft p-1 text-center text-xs text-muted">No photo from the QR</span>;

const FLOW = ['Aadhaar', 'Can they repay?', 'Register'] as const;
/** Where the person is: Aadhaar, the checks that can be left out, then registration. */
export function FlowSteps({ at, onGo }: { at: 1 | 2 | 3; onGo?: (n: 1 | 2 | 3) => void }) {
  return (
    <ol aria-label="Steps" className="mb-5 flex items-center gap-2 overflow-x-auto text-sm">
      {FLOW.map((s, i) => {
        const n = (i + 1) as 1 | 2 | 3;
        const inside = <><span className={cx('grid size-7 shrink-0 place-items-center rounded-full text-xs font-semibold', at >= n ? 'bg-primary text-white' : 'border border-line text-muted')}>{at > n ? '✓' : n}</span><span className={cx('whitespace-nowrap', at === n ? 'font-semibold' : 'text-muted max-sm:sr-only')}>{s}</span></>;
        return (
          <li key={s} aria-current={at === n ? 'step' : undefined} className="flex items-center gap-2">
            {i > 0 && <span aria-hidden className="h-px w-5 bg-line md:w-12" />}
            {onGo ? <button type="button" className="flex min-h-11 items-center gap-2 hover:text-primary" onClick={() => onGo(n)}>{inside}</button> : <span className="flex min-h-11 items-center gap-2">{inside}</span>}
          </li>
        );
      })}
    </ol>
  );
}
