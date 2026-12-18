import QRCode from 'qrcode';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router';
import { api, ApiError } from '../api';
import { Button, Field, fieldErrors, FormError, Input } from '../components/ui';
import { useSession } from '../session';

function AuthCard({ title, children, sub }: { title: string; sub?: ReactNode; children: ReactNode }) {
  return (
    <div className="grid min-h-dvh place-items-center px-4 py-10">
      <div className="w-full max-w-sm">
        <p className="mb-6 text-center text-lg font-bold text-primary">New Win CRM</p>
        <div className="rounded-card border border-line bg-surface shadow-card p-6">
          <h1 className="text-[22px] font-semibold">{title}</h1>
          {sub && <p className="mt-1 text-sm text-muted">{sub}</p>}
          <div className="mt-5">{children}</div>
        </div>
      </div>
    </div>
  );
}

type LoginResult = { data: { mfa_required: true; challenge_id: string } | { mfa_required: false; mfa_setup_required: boolean } };

export function LoginPage() {
  const { session, refresh } = useSession();
  const navigate = useNavigate();
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [challenge, setChallenge] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [useRecovery, setUseRecovery] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  if (session && !challenge) return <Navigate to={session.mfa_setup_required ? '/mfa-setup' : '/'} replace />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (!challenge) {
        const r = await api<LoginResult>('POST', '/auth/login', { identifier, password });
        setPassword('');
        if (r.data.mfa_required) {
          setChallenge(r.data.challenge_id);
          return;
        }
        await refresh();
        navigate(r.data.mfa_setup_required ? '/mfa-setup' : '/', { replace: true });
      } else {
        await api('POST', '/auth/mfa/verify', useRecovery ? { challenge_id: challenge, recovery_code: code.trim().toUpperCase() } : { challenge_id: challenge, code: code.trim() });
        setChallenge(null);
        await refresh();
        navigate('/', { replace: true });
      }
    } catch (err) {
      const e2 = err as ApiError;
      if (e2.problem?.code === 'challenge_expired') {
        setChallenge(null);
        setCode('');
      }
      setError(e2);
    } finally {
      setBusy(false);
    }
  };

  const fe = fieldErrors(error);
  if (challenge) {
    return (
      <AuthCard title="Enter your code" sub={useRecovery ? 'Type one of the recovery codes you saved. Each works once.' : 'Open your authenticator app and type the 6-digit code for New Win CRM.'}>
        <form onSubmit={submit} className="space-y-4" noValidate>
          <FormError error={error} />
          <Field label={useRecovery ? 'Recovery code' : '6-digit code'} required error={fe.code ?? fe.recovery_code}>
            <Input autoFocus inputMode={useRecovery ? 'text' : 'numeric'} autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} maxLength={useRecovery ? 11 : 6} />
          </Field>
          <Button variant="primary" busy={busy} className="w-full" type="submit">
            Verify and sign in
          </Button>
          <button type="button" className="w-full text-sm text-primary underline" onClick={() => { setUseRecovery(!useRecovery); setCode(''); }}>
            {useRecovery ? 'Use the authenticator code instead' : 'Use a recovery code instead'}
          </button>
        </form>
      </AuthCard>
    );
  }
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

export function MfaSetupPage() {
  const { session, loading, refresh, signOut } = useSession();
  const navigate = useNavigate();
  const [secret, setSecret] = useState<{ secret: string; otpauth_url: string } | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);

  useEffect(() => {
    if (!secret) return;
    // The QR is drawn in the browser; the secret never goes to a third party.
    QRCode.toDataURL(secret.otpauth_url, { margin: 1, width: 200 }).then(setQr, (e: Error) => setError(new ApiError({ code: 'qr', title: `Could not draw the QR code: ${e.message}. Type the key by hand instead.`, status: 0 })));
  }, [secret]);

  if (loading) return null;
  if (!session) return <Navigate to="/login" replace />;
  if (!session.mfa_setup_required && !codes) return <Navigate to="/" replace />;

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      setSecret((await api<{ data: { secret: string; otpauth_url: string } }>('POST', '/auth/mfa/setup', {})).data);
    } catch (e) {
      setError(e as ApiError);
    } finally {
      setBusy(false);
    }
  };
  const confirm = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setCodes((await api<{ data: { recovery_codes: string[] } }>('POST', '/auth/mfa/setup', { code: code.trim() })).data.recovery_codes);
    } catch (err) {
      setError(err as ApiError);
    } finally {
      setBusy(false);
    }
  };

  if (codes) {
    return (
      <AuthCard title="Save your recovery codes" sub="Each code signs you in once if you lose your phone. They are shown only now. Write them down or print this page and keep it locked away.">
        <ol className="grid grid-cols-2 gap-2 rounded-card bg-bg p-3 font-mono text-sm tabular">
          {codes.map((c) => (
            <li key={c}>{c}</li>
          ))}
        </ol>
        <Button variant="primary" className="mt-5 w-full" onClick={async () => { await refresh(); navigate('/', { replace: true }); }}>
          I have saved them, continue
        </Button>
      </AuthCard>
    );
  }

  return (
    <AuthCard title="Set up two-step sign-in" sub="Admins must use an authenticator app (for example Google Authenticator or Microsoft Authenticator) before using the CRM.">
      <div className="space-y-4">
        <FormError error={error} />
        {!secret ? (
          <Button variant="primary" busy={busy} className="w-full" onClick={start}>
            Show my setup code
          </Button>
        ) : (
          <form onSubmit={confirm} className="space-y-4" noValidate>
            <p className="text-sm">1. Scan this code with the app.</p>
            <div className="grid place-items-center">{qr ? <img src={qr} alt="QR code for the authenticator app" width={200} height={200} /> : <div className="size-[200px] animate-pulse rounded bg-line" />}</div>
            <p className="text-xs text-muted">
              Cannot scan? Type this key: <span className="break-all font-mono text-ink">{secret.secret}</span>
            </p>
            <Field label="2. Type the 6-digit code the app shows" required error={fieldErrors(error).code}>
              <Input inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value)} />
            </Field>
            <Button variant="primary" busy={busy} className="w-full" type="submit">
              Turn on two-step sign-in
            </Button>
          </form>
        )}
        <button type="button" className="w-full text-sm text-muted underline" onClick={async () => { await signOut(); navigate('/login'); }}>
          Sign out
        </button>
      </div>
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
