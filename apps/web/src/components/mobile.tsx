import { useState } from 'react';

/** 90000 00098. A number the server masked (90xxxxxx98) stays as it is. */
export const spaced = (m: string) => (/^\d{10}$/.test(m) ? `${m.slice(0, 5)} ${m.slice(5)}` : m);
const onPhone = () => window.matchMedia('(pointer: coarse)').matches;

/** A mobile number that calls on a phone and copies on a laptop (C-07). */
export function Mobile({ n, className }: { n: string | null | undefined; className?: string }) {
  const [copied, setCopied] = useState(false);
  if (!n) return <>—</>;
  if (!/^\d{10}$/.test(n)) return <span className="tabular whitespace-nowrap">{n}</span>;
  return (
    <a
      href={`tel:+91${n}`}
      title={onPhone() ? 'Call' : 'Copy'}
      className={`tabular inline-flex min-h-11 items-center whitespace-nowrap hover:text-primary hover:underline md:min-h-0 ${className ?? ''}`}
      onClick={(e) => {
        if (onPhone() || !navigator.clipboard) return;
        e.preventDefault();
        void navigator.clipboard.writeText(n).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); });
      }}
    >
      {spaced(n)}
      <span role="status" className="ml-1 text-xs text-success">{copied ? 'Copied' : ''}</span>
    </a>
  );
}
