import { useEffect, useState } from 'react';
import { api } from '../api';
import { useSession } from '../session';
import type { Work } from './work-panel';

/** All that waits for this person: the same numbers as on the tabs of Work to do, added up. */
export const waitingIn = (w: Work) => Object.values(w.tabs).reduce((n, t) => n + (t?.count ?? 0), 0) + w.other.reduce((n, x) => n + x.count, 0);

const FRESH = 120_000; // the bell asks again after two minutes, not on every page
const PATIENCE = 3_000; // counting all the work is heavy: the page itself comes first
type Count = { user: string; at: number; n: number };
const KEPT = 'nw-waiting'; // only a number and whose it is; gone when the tab is closed
/** Kept over a reload of the page. A browser that keeps nothing only means the bell asks again. */
const kept = (): Count | null => { try { return JSON.parse(sessionStorage.getItem(KEPT) ?? 'null') as Count | null; } catch { return null; } };
let last: Count | null = kept();
const listeners = new Set<() => void>();
/** The dashboard has just read the work: the bell takes its number and does not ask again. */
export function tellBell(user: string, n: number) {
  last = { user, at: Date.now(), n };
  try { sessionStorage.setItem(KEPT, JSON.stringify(last)); } catch { /* not kept: the bell asks again */ }
  listeners.forEach((f) => f());
}

/** How much work waits, for the bell. 'failed' is shown as such, never as nothing (rule 8). */
export function useWaiting(pathname: string): number | 'failed' | null {
  const { session, can } = useSession();
  const user = session?.user_id ?? '';
  const may = can('dashboard.view');
  const [, draw] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const f = () => { setFailed(false); draw((x) => x + 1); };
    listeners.add(f);
    return () => { listeners.delete(f); };
  }, []);
  useEffect(() => {
    if (!user || !may || pathname === '/' || (last?.user === user && Date.now() - last.at < FRESH)) return;
    let gone = false;
    const wait = setTimeout(() => {
      api<{ data: Work }>('GET', '/dashboard/work').then((r) => { if (!gone) tellBell(user, waitingIn(r.data)); }, () => { if (!gone) setFailed(true); });
    }, PATIENCE);
    return () => { gone = true; clearTimeout(wait); };
  }, [user, may, pathname]);
  if (failed) return 'failed';
  return last?.user === user ? last.n : null;
}
