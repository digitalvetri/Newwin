import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { api, ApiError } from '../api';
import { Button, Card, ErrorState, Field, FormError, Input, PageHeader, Select, Skeleton, StatusBadge, useLoad } from '../components/ui';

interface Setting { key: string; value: unknown; is_confirmed: boolean; is_set?: boolean }
const K = { aadhaar: 'integration_aadhaar_qr_enabled', on: 'integration_credit_bureau_enabled', provider: 'integration_credit_bureau_provider', url: 'integration_credit_bureau_base_url', key: 'integration_credit_bureau_api_key' } as const;

/** Settings → Integrations (decision 0022): the Aadhaar check and the credit score provider. */
export function IntegrationsPage() {
  const list = useLoad(() => api<{ data: Setting[] }>('GET', '/settings').then((r) => Object.fromEntries(r.data.map((s) => [s.key, s])) as Record<string, Setting>));
  if (list.loading && !list.data) return <Skeleton />;
  if (list.error) return <ErrorState error={list.error} onRetry={list.reload} />;
  return (
    <>
      <PageHeader title="Integrations" crumbs={['Settings']}>The checks used when a person is verified.</PageHeader>
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
        <AadhaarCheck s={list.data!} onSaved={list.reload} />
        <CreditProvider s={list.data!} onSaved={list.reload} />
      </div>
    </>
  );
}

function useSaveSettings(s: Record<string, Setting>, onSaved: () => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [saved, setSaved] = useState(false);
  const save = async (changes: [string, unknown][]) => {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      for (const [key, value] of changes) await api('PUT', `/settings/${key}`, { value, is_confirmed: s[key]?.is_confirmed ?? false, reason: 'Changed in Settings → Integrations' });
      setSaved(true);
      return true;
    } catch (e) {
      setError(e instanceof ApiError ? e : new ApiError({ code: 'client', title: (e as Error).message, status: 0 }));
      return false;
    } finally {
      // Read back after a failure too: an earlier change in the list may have been saved.
      await onSaved();
      setBusy(false);
    }
  };
  return { busy, error, saved, save };
}

function AadhaarCheck({ s, onSaved }: { s: Record<string, Setting>; onSaved: () => Promise<void> }) {
  const on = s[K.aadhaar]?.value === true;
  const x = useSaveSettings(s, onSaved);
  return (
    <Card>
      <div className="mb-3 flex items-center justify-between gap-3"><h2 className="text-lg font-semibold">Aadhaar</h2><StatusBadge status={on ? 'On' : 'Off'} tone={on ? 'green' : 'grey'} /></div>
      <p className="font-medium">Built-in QR check</p>
      <p className="mt-1 text-sm text-muted">Reads the secure QR on the card and checks UIDAI’s digital signature on New Win’s own server. No API key and no charge. With the photo confirmed, the person is verified at once. When it is off, an admin checks every Aadhaar.</p>
      <p className="mt-3 text-sm text-muted">A paid Aadhaar API (OTP check) is not connected. It can be added once New Win chooses a provider and has an agreement with it.</p>
      <div className="mt-4 space-y-3">
        <FormError error={x.error} />
        <Button busy={x.busy} onClick={() => void x.save([[K.aadhaar, !on]])}>{on ? 'Switch off' : 'Switch on'}</Button>
      </div>
    </Card>
  );
}

function CreditProvider({ s, onSaved }: { s: Record<string, Setting>; onSaved: () => Promise<void> }) {
  const on = s[K.on]?.value === true;
  const hasKey = s[K.key]?.is_set === true;
  const [provider, setProvider] = useState(String(s[K.provider]?.value ?? 'none'));
  const [url, setUrl] = useState(String(s[K.url]?.value ?? ''));
  const [key, setKey] = useState('');
  const x = useSaveSettings(s, onSaved);
  const ready = hasKey && s[K.provider]?.value !== 'none' && Boolean(s[K.url]?.value);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const changes: [string, unknown][] = [];
    if (provider !== s[K.provider]?.value) changes.push([K.provider, provider]);
    if (url.trim() !== s[K.url]?.value) changes.push([K.url, url.trim()]);
    if (key.trim()) changes.push([K.key, key.trim()]);
    if (await x.save(changes)) setKey('');
  };
  return (
    <Card>
      <div className="mb-3 flex items-center justify-between gap-3"><h2 className="text-lg font-semibold">Credit score</h2><StatusBadge status={on ? 'On' : 'Off'} tone={on ? 'green' : 'grey'} /></div>
      <p className="text-sm text-muted">Needs an account and API key from the provider, who charges for each score. Optional: customers can be registered without it.</p>
      <form onSubmit={(e) => void submit(e)} noValidate className="mt-4 space-y-4">
        <Field label="Provider">
          <Select value={provider} onChange={(e) => setProvider(e.target.value)}>
            <option value="none">None</option><option value="surepass_cibil">SurePass – CIBIL</option><option value="surepass_experian">SurePass – Experian</option><option value="surepass_equifax">SurePass – Equifax</option>
          </Select>
        </Field>
        <Field label="API key" hint={hasKey ? 'A key is saved, encrypted. Type a new one only to replace it.' : 'Stored encrypted and never shown again after saving.'}>
          <Input type="password" autoComplete="new-password" placeholder={hasKey ? '••••••••••••' : ''} value={key} onChange={(e) => setKey(e.target.value)} />
        </Field>
        <Field label="Provider web address" hint="Must start with https://"><Input value={url} onChange={(e) => setUrl(e.target.value)} /></Field>
        <FormError error={x.error} />
        {x.saved && <p role="status" className="text-sm text-success">Saved.</p>}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="primary" busy={x.busy}>Save</Button>
          <Button type="button" busy={x.busy} disabled={!on && !ready} onClick={() => void x.save([[K.on, !on]])}>{on ? 'Switch off' : 'Switch on'}</Button>
        </div>
        {!on && !ready && <p className="text-sm text-muted">Save a provider, its web address and a key before switching it on.</p>}
      </form>
      <p className="mt-4 text-sm text-muted">Scores are pulled on the <Link to="/verification" className="text-primary underline">Verification</Link> page after the person agrees.</p>
    </Card>
  );
}
