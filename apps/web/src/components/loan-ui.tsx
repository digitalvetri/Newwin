import { useState, type ReactNode } from 'react';
import { api, ApiError, uploadFile } from '../api';
import { Button, cx, Field, FormError, Input } from './ui';

/** Display only (no arithmetic): a negative amount shows as -₹1,500.50, not ₹-1,500.50. */
export const rupees = (v: string | number | null | undefined) => {
  if (v === null || v === undefined) return '—';
  const n = Number(v);
  return `${n < 0 ? '-' : ''}₹${Math.abs(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};
export const toApiError = (e: unknown) => (e instanceof ApiError ? e : new ApiError({ code: 'client', title: (e as Error).message, status: 0 }));

/** DUMMY policies and documents are labelled wherever they appear (rule 6). */
export const DummyLabel = ({ children = 'DUMMY – NOT COMPANY POLICY' }: { children?: ReactNode }) => <span className="rounded bg-warning px-2 py-0.5 text-xs font-bold text-white">{children}</span>;

export function Tabs<T extends string>({ tabs, value, onChange, label }: { tabs: readonly { key: T; label: string }[]; value: T; onChange: (t: T) => void; label: string }) {
  return (
    <div role="tablist" aria-label={label} className="mb-3 flex gap-1 overflow-x-auto">
      {tabs.map((t) => (
        <button key={t.key} role="tab" aria-selected={t.key === value} onClick={() => onChange(t.key)} className={cx('min-h-11 shrink-0 rounded-full border px-3 text-sm', t.key === value ? 'border-primary bg-primary text-white' : 'border-line')}>
          {t.label}
        </button>
      ))}
    </div>
  );
}

/**
 * Runs a sensitive action; when the server answers 403 reauth_required it asks for the password,
 * confirms it with POST /auth/reauth and runs the action again (§27.10, within 5 minutes).
 */
export function useSensitive() {
  const [pending, setPending] = useState<(() => Promise<void>) | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (action: () => Promise<void>) => {
    setError(null);
    setBusy(true);
    try {
      await action();
    } catch (e) {
      const err = toApiError(e);
      if (err.problem.code === 'reauth_required') setPending(() => action);
      else setError(err);
    } finally {
      setBusy(false);
    }
  };
  const prompt = pending ? (
    <ReauthForm
      onCancel={() => setPending(null)}
      onConfirmed={async () => {
        const again = pending;
        setPending(null);
        await run(again);
      }}
    />
  ) : null;
  return { run, busy, error, setError, prompt };
}

function ReauthForm({ onConfirmed, onCancel }: { onConfirmed: () => Promise<void>; onCancel: () => void }) {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  return (
    <form
      className="mt-3 space-y-3 rounded-card border border-warning/40 bg-warning/5 p-3"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        try {
          await api('POST', '/auth/reauth', { password: value });
          await onConfirmed();
        } catch (err) {
          setError(toApiError(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <p className="text-sm font-medium">Confirm it is you: this action needs your password from the last 5 minutes.</p>
      <Field label="Password" required>
        <Input type="password" autoComplete="current-password" value={value} onChange={(e) => setValue(e.target.value)} autoFocus />
      </Field>
      <FormError error={error} />
      <div className="flex gap-2">
        <Button type="submit" variant="primary" busy={busy} disabled={!value}>Confirm and continue</Button>
        <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

/** A plain file picker that uploads privately and reports the file ID. */
export function FilePick({ label, classification, accept, onUploaded, hint, optional }: { label: string; classification: 'financial' | 'signed_document'; accept: string; onUploaded: (id: string, name: string) => void; hint?: string; optional?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [name, setName] = useState<string | null>(null);
  return (
    <div>
      <Field label={label} required={!optional} hint={hint}>
        <input
          type="file"
          accept={accept}
          className="block min-h-11 w-full cursor-pointer text-sm file:mr-3 file:min-h-11 file:cursor-pointer file:rounded-full file:border file:border-solid file:border-primary file:bg-surface file:px-5 file:text-sm file:font-semibold file:text-primary"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            setBusy(true);
            setError(null);
            try {
              const id = await uploadFile(f, f.name, classification);
              setName(f.name);
              onUploaded(id, f.name);
            } catch (err) {
              setError(toApiError(err));
            } finally {
              setBusy(false);
            }
          }}
        />
      </Field>
      {busy && <p className="text-xs text-muted">Uploading…</p>}
      {name && !busy && <p className="text-xs text-success">Uploaded {name}. Saving waits a few seconds for its virus check.</p>}
      <FormError error={error} />
    </div>
  );
}

/** One large button that uploads a photo at once. On a phone it offers the camera. */
export function PhotoButton({ label, classification, onUploaded }: { label: string; classification: 'financial' | 'signed_document'; onUploaded: (id: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [name, setName] = useState<string | null>(null);
  return (
    <div>
      <label className={cx('flex min-h-14 w-full cursor-pointer items-center justify-center rounded-card border-2 border-dashed px-4 text-center font-semibold focus-within:ring-2 focus-within:ring-primary', name && !busy ? 'border-success text-success' : 'border-primary text-primary', busy && 'pointer-events-none opacity-60')}>
        <input
          type="file"
          accept="image/jpeg,image/png,application/pdf"
          className="sr-only"
          disabled={busy}
          onChange={async (e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (!f) return;
            setBusy(true);
            setError(null);
            try {
              const id = await uploadFile(f, f.name, classification);
              setName(f.name);
              onUploaded(id);
            } catch (err) {
              setError(toApiError(err));
            } finally {
              setBusy(false);
            }
          }}
        />
        <span aria-live="polite">{busy ? 'Uploading…' : name ? `✓ ${name} added. Tap to replace` : label}</span>
      </label>
      <FormError error={error} />
    </div>
  );
}

export const istToday = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
export const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
