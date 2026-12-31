import { useEffect, useState } from 'react';

const PREFIX = 'nw-draft:';

/**
 * What was typed but not saved yet, kept in this browser tab only: a phone may close the page while
 * its camera is open (C-08, "nothing already typed is lost"). Removed on saving and on signing out.
 */
export function useDraft<T extends object>(key: string, start: T): { f: T; set: (change: Partial<T>) => void; done: () => void; kept: boolean; reset: () => void } {
  const name = PREFIX + key;
  const [kept, setKept] = useState(() => sessionStorage.getItem(name) !== null);
  const [f, setF] = useState<T>(() => {
    try {
      const saved = sessionStorage.getItem(name);
      return saved ? { ...start, ...(JSON.parse(saved) as Partial<T>) } : start;
    } catch {
      return start; // Damaged text in the browser: the saved record is still right.
    }
  });
  const [changed, setChanged] = useState(false);
  useEffect(() => {
    if (changed) sessionStorage.setItem(name, JSON.stringify(f));
  }, [name, f, changed]);
  return {
    f,
    kept,
    set: (change) => { setChanged(true); setF((x) => ({ ...x, ...change })); },
    done: () => { sessionStorage.removeItem(name); setChanged(false); setKept(false); },
    reset: () => { sessionStorage.removeItem(name); setChanged(false); setKept(false); setF(start); },
  };
}

export const clearDrafts = () => {
  for (const k of Object.keys(sessionStorage)) if (k.startsWith(PREFIX)) sessionStorage.removeItem(k);
};
