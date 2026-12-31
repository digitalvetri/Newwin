import { useState, type FormEvent, type ReactNode } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router';
import { api, ApiError } from '../api';
import { Button, Field, fieldErrors, FormError, Input } from '../components/ui';
import { useSession } from '../session';

function AuthCard({ title, children, sub }: { title: string; sub?: ReactNode; children: ReactNode }) {
  return (
    <div className="grid min-h-dvh place-items-center px-4 py-10">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex flex-col items-center gap-2"><img src="/logo-dark-gold.svg" alt="" width={96} height={96} className="size-24" /><p className="text-center"><span className="block text-2xl font-bold tracking-[0.06em] text-primary">NEWWIN</span><span className="block text-sm text-muted">Microfinance</span></p></div>
        <div className="rounded-card border border-line bg-surface shadow-card p-6">
          <h1 className="text-[22px] font-semibold">{title}</h1>
          {sub && <p className="mt-1 text-sm text-muted">{sub}</p>}
          <div className="mt-5">{children}</div>
        </div>
      </div>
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
    <AuthCard title="Sign in">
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
          Forgot password or have an invite code?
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
