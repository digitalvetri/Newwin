import { useEffect, useState } from 'react';
import { api, ApiError } from '../api';
import { useSession } from '../session';
import { FormError, fmtTime, useLoad } from './ui';

interface Mine { date: string; now: string; check_in_at: string | null; check_out_at: string | null }
type Place = { latitude: number; longitude: number; accuracy_m: number };

/** The place at this moment, or null when the phone does not give it. Asked only on this press. */
export const whereAmI = (wait = 10_000): Promise<Place | null> =>
  new Promise((ok) => {
    if (!('geolocation' in navigator)) return ok(null);
    navigator.geolocation.getCurrentPosition(
      (p) => ok({ latitude: p.coords.latitude, longitude: p.coords.longitude, accuracy_m: Math.min(100_000, Math.round(p.coords.accuracy * 10) / 10) }),
      () => ok(null),
      { enableHighAccuracy: true, timeout: wait, maximumAge: 0 },
    );
  });

const span = (ms: number) => { const m = Math.max(0, Math.floor(ms / 60_000)); return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`; };
/** Parts of the day in India time. */
const greeting = (now: Date) => { const h = Number(fmtTime(now.toISOString()).slice(0, 2)); return h < 12 ? 'Good morning' : h < 16 ? 'Good afternoon' : 'Good evening'; };
const dayName = (now: Date) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short' }).format(now);

/** The bar on the first page of everyone but the Admin (C-13, C-31). It never stops other work. */
export function CheckInBar() {
  const { session, can } = useSession();
  const show = !!session && session.base_role !== 'ADMIN' && can('attendance.check');
  const mine = useLoad(() => (show ? api<{ data: Mine }>('GET', '/attendance/me').then((r) => r.data) : Promise.resolve(null)), [show]);
  const [skew, setSkew] = useState(0);
  const [, tick] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [noPlace, setNoPlace] = useState(false);
  useEffect(() => { if (mine.data) setSkew(new Date(mine.data.now).getTime() - Date.now()); }, [mine.data]);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 20_000); return () => clearInterval(t); }, []);
  if (!show || !session) return null;
  const m = mine.data;
  const now = new Date(Date.now() + skew);
  const press = async (what: 'check-in' | 'check-out') => {
    setBusy(true);
    setError(null);
    try {
      const place = await whereAmI();
      setNoPlace(!place);
      await api('POST', `/attendance/${what}`, { place });
    } catch (e) {
      setError(e as ApiError);
    } finally {
      setBusy(false);
      await mine.reload();
    }
  };
  const button = 'min-h-12 w-full shrink-0 rounded-[var(--radius-control)] bg-gold px-8 text-sm font-bold text-cherry transition-[filter] duration-150 hover:brightness-105 focus-visible:outline-white disabled:opacity-70 sm:w-auto';
  return (
    <section aria-label="Check in and check out" className="nw-cherry relative mb-6 overflow-hidden rounded-card border border-gold p-5 text-white">
      <div aria-hidden className="nw-kolam" />
      <div className="relative flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-lg font-semibold">{greeting(now)}, {session.full_name}</p>
          <p className="text-sm text-cream" role="status">
            {mine.error ? 'Your times could not be read.' : !m ? 'Reading your times…' : !m.check_in_at ? `${dayName(now)}. Not checked in yet` : !m.check_out_at ? <>Working since <strong>{fmtTime(m.check_in_at)}</strong> · {span(now.getTime() - new Date(m.check_in_at).getTime())}</> : <>Today <strong>{span(new Date(m.check_out_at).getTime() - new Date(m.check_in_at).getTime())}</strong> · {fmtTime(m.check_in_at)} to {fmtTime(m.check_out_at)}</>}
          </p>
          {noPlace && m?.check_in_at && <p className="text-xs text-cream">No location was saved: this phone did not give it.</p>}
        </div>
        {mine.error ? <button type="button" className={button} onClick={() => void mine.reload()}>Try again</button>
          : m && !m.check_in_at ? <button type="button" className={button} disabled={busy} aria-busy={busy} onClick={() => void press('check-in')}>{busy ? 'Checking in…' : 'Check in'}</button>
          : m && !m.check_out_at ? <button type="button" className={button} disabled={busy} aria-busy={busy} onClick={() => void press('check-out')}>{busy ? 'Checking out…' : 'Check out'}</button> : null}
      </div>
      {m && !m.check_out_at && <p className="relative mt-3 text-xs text-cream">Your location is saved only when you press this button. The app does not follow you during the day.</p>}
      {error && <div className="relative mt-3 rounded-card bg-surface"><FormError error={error} /></div>}
    </section>
  );
}
