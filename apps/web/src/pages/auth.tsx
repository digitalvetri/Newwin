import { useEffect, useRef, useState, type FormEvent, type InputHTMLAttributes, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router';
import { api, ApiError } from '../api';
import type { GoldTree } from '../components/gold-tree';
import { InstallLine } from '../components/phone-app';
import { TreeScene } from '../components/tree-scene';
import { Button, fieldErrors, FormError } from '../components/ui';
import { useSession } from '../session';

const lessMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const greeting = () => { const h = new Date().getHours(); return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; };

const ICONS = {
  person: <><circle cx="12" cy="8" r="4" /><path d="M4.5 20.5a7.5 7.5 0 0 1 15 0" /></>,
  lock: <><rect x="5" y="11" width="14" height="9.5" rx="2.5" /><path d="M8 11V7.5a4 4 0 0 1 8 0V11M12 15v2" /></>,
  key: <><circle cx="8" cy="15.5" r="4" /><path d="m11 12.5 8.5-8.5M16 7.5l3 3" /></>,
  eye: <><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" /><circle cx="12" cy="12" r="3" /></>,
  closed: <><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" /><circle cx="12" cy="12" r="3" /><path d="m4 3.5 16 17" /></>,
  tick: <path d="m5 12.5 4.5 4.5L19 7.5" />,
};
const Icon = ({ of, className = 'size-5' }: { of: keyof typeof ICONS; className?: string }) => (
  <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>{ICONS[of]}</svg>
);

/** A tall box with its name inside, on the dark glass. A password can be shown, and says when Caps Lock is on. */
function GoldField({ label, icon, error, hint, type, ...rest }: { label: string; icon: keyof typeof ICONS; error?: string; hint?: string } & InputHTMLAttributes<HTMLInputElement>) {
  const [shown, setShown] = useState(false);
  const [caps, setCaps] = useState(false);
  const secret = type === 'password';
  const look = (e: KeyboardEvent) => setCaps(e.getModifierState('CapsLock'));
  return (
    <div>
      <div className="relative">
        <label className="nw-field" data-wrong={error ? '' : undefined}>
          <Icon of={icon} className="pointer-events-none absolute left-4 top-1/2 size-5 -translate-y-1/2 text-gold" />
          <span className="pointer-events-none absolute left-12 top-2 whitespace-nowrap text-xs text-cream"><span data-label={error}>{label}</span> <span aria-hidden>*</span></span>
          {/* A number, a code or a shown password: the phone may not correct it, nor the browser send it to a spelling service. */}
          <input autoCapitalize="none" autoCorrect="off" spellCheck={false} {...rest} required type={secret && shown ? 'text' : type} aria-invalid={error ? true : undefined} className={secret ? 'pr-14' : 'pr-4'} {...(secret ? { onKeyDown: look, onKeyUp: look, onBlur: () => setCaps(false) } : {})} />
        </label>
        {secret && (
          <button type="button" aria-label={shown ? 'Hide password' : 'Show password'} onClick={() => setShown(!shown)} className="absolute right-1.5 top-1/2 grid size-11 -translate-y-1/2 place-items-center rounded-xl text-cream hover:text-gold">
            <Icon of={shown ? 'closed' : 'eye'} />
          </button>
        )}
      </div>
      {hint && !error && <p className="mt-1.5 text-xs text-muted">{hint}</p>}
      {error && <p className="mt-1.5 text-xs text-danger" role="alert">{error}</p>}
      {secret && <p aria-live="polite" className="text-xs font-medium text-gold">{caps && <span className="mt-1.5 block">Caps Lock is on</span>}</p>}
    </div>
  );
}

/** The dark room with the gold tree, and the form on a card of glass. */
function AuthCard({ title, hello, children, sub, error, tree }: { title: string; hello?: string; sub?: ReactNode; children: ReactNode; error?: ApiError | null; tree?: RefObject<GoldTree | null> }) {
  const card = useRef<HTMLDivElement>(null);
  // A wrong password: the card shakes its head.
  useEffect(() => {
    if (error && !lessMotion()) card.current?.animate([0, -8, 7, -5, 3, 0].map((x) => ({ translate: `${x}px 0` })), { duration: 420, easing: 'ease-out' });
  }, [error]);
  // With a mouse the glass leans a little towards it.
  useEffect(() => {
    const lean = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse' || lessMotion()) return;
      card.current?.style.setProperty('--lean-y', `${((e.clientX / window.innerWidth) * 2 - 1) * 1.6}deg`);
      card.current?.style.setProperty('--lean-x', `${(1 - (e.clientY / window.innerHeight) * 2) * 1.2}deg`);
    };
    window.addEventListener('pointermove', lean, { passive: true });
    return () => window.removeEventListener('pointermove', lean);
  }, []);
  return (
    <TreeScene tree={tree}>
      <main className="relative grid flex-1 content-start justify-items-center px-4 pb-5 md:content-center md:py-6 md:pl-0 lg:px-8">
        <div ref={card} className="nw-glass w-full max-w-md">
          {hello && <p className="text-sm text-cream">{hello}</p>}
          <h1 className="text-3xl font-semibold tracking-tight text-white">{title}</h1>
          <div aria-hidden className="mt-2 h-[3px] w-14 rounded-full bg-gold" />
          {sub && <p className="mt-3 text-sm text-muted">{sub}</p>}
          <div className="mt-5">{children}</div>
        </div>
      </main>
    </TreeScene>
  );
}

export function LoginPage() {
  const { session, refresh } = useSession();
  const navigate = useNavigate();
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [welcome, setWelcome] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const tree = useRef<GoldTree>(null);

  if (session) return <Navigate to="/" replace />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('POST', '/auth/login', { identifier, password });
      setPassword('');
      setWelcome(true);
      // The gust is seen for a moment; without the gold tree nobody waits.
      if (tree.current && !lessMotion()) { tree.current.gust(); await new Promise((go) => setTimeout(go, 650)); }
      await refresh();
      navigate('/', { replace: true });
    } catch (err) {
      setWelcome(false);
      setError(err as ApiError);
    } finally {
      setBusy(false);
    }
  };

  const fe = fieldErrors(error);
  return (
    <AuthCard title="Welcome" hello={greeting()} error={error} tree={tree}>
      <form onSubmit={submit} className="space-y-4" noValidate>
        <FormError error={error} />
        <GoldField label="Mobile number or email" icon="person" error={fe.identifier} autoFocus autoComplete="username" value={identifier} onChange={(e) => setIdentifier(e.target.value)} />
        <GoldField label="Password" icon="lock" error={fe.password} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        <Button busy={busy && !welcome} disabled={welcome} className="nw-gold" type="submit">
          {welcome ? <><Icon of="tick" className="nw-tick size-6" /> Welcome</> : busy ? 'Signing in' : 'Sign in'}
        </Button>
        <a href="/reset-password" className="block text-center text-sm text-primary underline">
          Forgot password?
        </a>
      </form>
      <InstallLine />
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
    <AuthCard title={mode === 'request' ? 'Reset your password' : 'Set your password'} sub={mode === 'reset' ? 'Paste the one-time code from your invite or reset message.' : undefined} error={error}>
      <form onSubmit={submit} className="space-y-4" noValidate>
        <FormError error={error} />
        {mode === 'request' ? (
          <GoldField label="Mobile number or email" icon="person" error={fe.identifier} value={identifier} onChange={(e) => setIdentifier(e.target.value)} autoComplete="username" />
        ) : (
          <>
            <GoldField label="One-time code" icon="key" error={fe.token} value={token} onChange={(e) => setToken(e.target.value)} autoComplete="one-time-code" />
            <GoldField label="New password" icon="lock" error={fe.new_password} hint="At least 12 characters. A short sentence is easy to remember." type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </>
        )}
        <Button busy={busy} className="nw-gold" type="submit">
          {mode === 'request' ? 'Send reset code' : 'Set password'}
        </Button>
        <button type="button" className="w-full text-sm text-primary underline" onClick={() => { setMode(mode === 'request' ? 'reset' : 'request'); setError(null); }}>
          {mode === 'request' ? 'I already have a code' : 'I need a new code'}
        </button>
      </form>
    </AuthCard>
  );
}
