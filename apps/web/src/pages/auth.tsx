import { lazy, Suspense, useState, type FormEvent, type ReactNode } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router';
import { api, ApiError } from '../api';
import { Button, Field, fieldErrors, FormError, Input } from '../components/ui';
import { useSession } from '../session';

/** Loaded after the form, which works without it. Until then the same tree stands still. */
const SwayTree = lazy(() => import('../components/sway-tree'));
const TREE = 'size-28 shrink-0 md:size-[min(62vh,34vw,30rem)]';

function AuthCard({ title, children, sub }: { title: string; sub?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col md:grid md:grid-cols-[1.35fr_1fr]">
      <div className="nw-cherry relative shrink-0 overflow-hidden border-b border-gold md:border-b-0 md:border-r [@media(max-height:460px)_and_(max-width:767px)]:hidden">
        <div aria-hidden className="nw-kolam" />
        <img src="/art-lamp.svg" alt="" width={480} height={330} loading="lazy" className="absolute -bottom-3 right-6 hidden w-44 lg:block [@media(max-height:760px)]:hidden" />
        <div className="relative flex items-center justify-center gap-5 px-6 py-3 md:h-full md:flex-col md:gap-8">
          <Suspense fallback={<img src="/logo-gold.svg" alt="" className={TREE} />}><SwayTree className={TREE} /></Suspense>
          <p className="md:text-center">
            <span className="block text-2xl font-bold tracking-[0.08em] text-gold md:text-3xl">NEWWIN</span>
            <span className="block text-base text-white">Microfinance</span>
            <span className="mt-1 block text-sm text-cream md:mt-3">Create your own path</span>
          </p>
        </div>
      </div>
      <main className="relative grid flex-1 content-start justify-items-center bg-bg px-4 py-6 md:content-center md:px-10">
        <div aria-hidden className="nw-waves" />
        <div className="nw-card relative w-full max-w-md p-6 md:p-9">
          <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
          {sub && <p className="mt-1 text-sm text-muted">{sub}</p>}
          <div className="mt-6">{children}</div>
        </div>
      </main>
    </div>
  );
}

export function LoginPage() {
  const { session, refresh } = useSession();
  const navigate = useNavigate();
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  if (session) return <Navigate to="/" replace />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('POST', '/auth/login', { identifier, password });
      setPassword('');
      await refresh();
      navigate('/', { replace: true });
    } catch (err) {
      setError(err as ApiError);
    } finally {
      setBusy(false);
    }
  };

  const fe = fieldErrors(error);
  return (
    <AuthCard title="Welcome">
      <form onSubmit={submit} className="space-y-4" noValidate>
        <FormError error={error} />
        <Field label="Mobile number or email" required error={fe.identifier}>
          <Input autoFocus autoComplete="username" value={identifier} onChange={(e) => setIdentifier(e.target.value)} />
        </Field>
        <Field label="Password" required error={fe.password}>
          <Input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <Button variant="primary" busy={busy} className="w-full" type="submit">
          Sign in
        </Button>
        <a href="/reset-password" className="block text-center text-sm text-primary underline">
          Forgot password?
        </a>
      </form>
    </AuthCard>
  );
}

export function ResetPasswordPage() {
  const [params] = useSearchParams();
  const [mode, setMode] = useState<'request' | 'reset'>(params.get('token') ? 'reset' : 'request');
  const [identifier, setIdentifier] = useState('');
  const [token, setToken] = useState(params.get('token') ?? '');
  const [password, setPassword] = useState('');
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const fe = fieldErrors(error);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === 'request') {
        await api('POST', '/auth/password/reset-request', { identifier });
        setDone('If that account exists, a reset code has been sent. If messages are not set up yet, ask an admin for help.');
      } else {
        await api('POST', '/auth/password/reset', { token: token.trim(), new_password: password });
        setDone('Your password is set. Sign in with it now.');
      }
    } catch (err) {
      setError(err as ApiError);
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <AuthCard title="Done" sub={done}>
        <a href="/login" className="block text-center text-sm text-primary underline">
          Go to sign in
        </a>
      </AuthCard>
    );
  }
  return (
    <AuthCard title={mode === 'request' ? 'Reset your password' : 'Set your password'} sub={mode === 'reset' ? 'Paste the one-time code from your invite or reset message.' : undefined}>
      <form onSubmit={submit} className="space-y-4" noValidate>
        <FormError error={error} />
        {mode === 'request' ? (
          <Field label="Mobile number or email" required error={fe.identifier}>
            <Input value={identifier} onChange={(e) => setIdentifier(e.target.value)} autoComplete="username" />
          </Field>
        ) : (
          <>
            <Field label="One-time code" required error={fe.token}>
              <Input value={token} onChange={(e) => setToken(e.target.value)} autoComplete="one-time-code" />
            </Field>
            <Field label="New password" required error={fe.new_password} hint="At least 12 characters. A short sentence is easy to remember.">
              <Input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
            </Field>
          </>
        )}
        <Button variant="primary" busy={busy} className="w-full" type="submit">
          {mode === 'request' ? 'Send reset code' : 'Set password'}
        </Button>
        <button type="button" className="w-full text-sm text-primary underline" onClick={() => { setMode(mode === 'request' ? 'reset' : 'request'); setError(null); }}>
          {mode === 'request' ? 'I already have a code' : 'I need a new code'}
        </button>
      </form>
    </AuthCard>
  );
}
