import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import type { BaseRole } from '@newwin/contracts';
import { api, ApiError, setCsrf, setUnauthenticatedHandler } from './api';
import { clearDrafts } from './components/draft';

export interface SessionInfo {
  user_id: string;
  full_name: string;
  roles: string[];
  base_role: BaseRole;
  /** What the role is called; the Admin can rename it. */
  role_name: string;
  /** False: only the customers given to this person. */
  sees_all: boolean;
  photo_file_id: string | null;
  /** Last day of a temporary role, when the current role is one. */
  cover_until: string | null;
  permissions: string[];
  agent_id: string | null;
  expires_at: string;
  csrf_token: string;
  environment: 'development' | 'test' | 'staging' | 'production';
}

interface Ctx {
  session: SessionInfo | null;
  loading: boolean;
  error: ApiError | null;
  refresh: () => Promise<void>;
  signOut: () => Promise<void>;
  can: (...anyOf: string[]) => boolean;
}

const SessionContext = createContext<Ctx | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ApiError | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const r = await api<{ data: SessionInfo }>('GET', '/auth/session');
      setCsrf(r.data.csrf_token);
      setSession(r.data);
      setError(null);
    } catch (e) {
      setSession(null);
      setCsrf(null);
      // 401 just means "not signed in"; anything else is shown to the user.
      setError(e instanceof ApiError && e.status === 401 ? null : (e as ApiError));
    } finally {
      setLoading(false);
    }
  }, []);

  const signOut = useCallback(async () => {
    try {
      await api('POST', '/auth/logout', {});
    } finally {
      clearDrafts();
      setCsrf(null);
      setSession(null);
    }
  }, []);

  useEffect(() => {
    setUnauthenticatedHandler(() => {
      setCsrf(null);
      setSession(null);
    });
    void refresh();
  }, [refresh]);

  const can = useCallback((...anyOf: string[]) => !!session && (anyOf.length === 0 || anyOf.some((p) => session.permissions.includes(p))), [session]);

  return <SessionContext.Provider value={{ session, loading, error, refresh, signOut, can }}>{children}</SessionContext.Provider>;
}

export function useSession(): Ctx {
  const c = useContext(SessionContext);
  if (!c) throw new Error('useSession outside SessionProvider');
  return c;
}
