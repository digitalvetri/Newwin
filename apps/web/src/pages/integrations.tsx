import { counted, typedMoney } from '@newwin/contracts';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { api, ApiError } from '../api';
import { istToday, rupees } from '../components/loan-ui';
import { Button, Card, DataTable, EmptyState, ErrorState, Field, fieldErrors, fmtDateTime, fmtMonth, FormError, Input, PageHeader, Select, Skeleton, StatusBadge, useLoad } from '../components/ui';

interface Setting { key: string; value: unknown; is_confirmed: boolean; is_set?: boolean }
const K = { aadhaar: 'integration_aadhaar_qr_enabled', on: 'integration_credit_bureau_enabled', provider: 'integration_credit_bureau_provider', price: 'integration_credit_bureau_price', reply: 'integration_aadhaar_uidai_reply', ovse: 'aadhaar_ovse_registration', url: 'integration_credit_bureau_base_url', key: 'integration_credit_bureau_api_key' } as const;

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
      <PaidChecks />
    </>
  );
}

interface Month { rows: { person: string; kind: string; provider: string; is_mock: boolean; price: string | null; status: string; charged: boolean | null; message: string | null; requested_at: string; requested_by_name: string; customer_id: string | null; walk_in_id: string | null }[]; spent: string; not_known: number }

/** Every paid check of a month: who asked, for whom, and what it cost (C-05). */
function PaidChecks() {
  const now = istToday().slice(0, 7);
  const [month, setMonth] = useState(now);
  const list = useLoad(() => api<{ data: Month }>('GET', `/paid-checks?month=${month}`).then((r) => r.data), [month]);
  const m = list.data;
  return (
    <Card className="mt-4">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <div><h2 className="font-semibold">Paid checks</h2>{m && <p className="text-sm">{counted(m.rows.length, 'check')} in {fmtMonth(month)}, <b className="tabular">{rupees(m.spent)}</b> charged{m.not_known > 0 ? `, and ${counted(m.not_known, 'check')} where the provider did not say` : ''}.</p>}</div>
        <Field label="Month"><Input type="month" max={now} value={month} onChange={(e) => setMonth(e.target.value || now)} /></Field>
      </div>
      {list.loading && !m ? <Skeleton rows={2} /> : list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : (
        <DataTable rows={m!.rows.map((r, i) => ({ ...r, key: String(i) }))} rowKey={(r) => r.key} empty={<EmptyState title="No paid check this month" />} columns={[
          { key: 'at', label: 'When', render: (r) => fmtDateTime(r.requested_at) },
          { key: 'who', label: 'For', render: (r) => <Link className="text-primary underline" to={r.customer_id ? `/customers/${r.customer_id}` : `/verification/${r.walk_in_id}`}>{r.person}</Link> },
          { key: 'by', label: 'Asked by', render: (r) => r.requested_by_name },
          { key: 'provider', label: 'Provider', render: (r) => <>{r.provider} {r.is_mock && <span className="rounded bg-danger px-2 py-0.5 text-xs font-bold text-white">MOCK</span>}</> },
          { key: 'price', label: 'Price', align: 'right', render: (r) => (r.charged === false ? 'Not charged' : r.charged === null ? 'Not known' : r.price ? rupees(r.price) : 'No price set') },
          { key: 'status', label: 'Status', render: (r) => <StatusBadge status={r.status} tone={r.status === 'done' ? 'green' : r.status === 'failed' ? 'red' : 'grey'} /> },
        ]} />
      )}
    </Card>
  );
}

function useSaveSettings(s: Record<string, Setting>, onSaved: () => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [saved, setSaved] = useState(false);
  const [words, setWords] = useState<Record<string, string>>({});
  const save = async (changes: [string, unknown][]) => {
    setBusy(true);
    setError(null);
    setSaved(false);
    const found: Record<string, string> = {};
    try {
      let first: ApiError | null = null;
      for (const [key, value] of changes) {
        // Each box is its own setting: one that is refused says so, and the others are still saved.
        try { await api('PUT', `/settings/${key}`, { value, is_confirmed: s[key]?.is_confirmed ?? false, reason: 'Changed in Settings → Integrations' }); } catch (e) {
          if (!(e instanceof ApiError) || e.problem.status !== 422) throw e;
          found[key] = fieldErrors(e).value ?? e.message;
          first ??= e;
        }
      }
      if (first) throw first;
      setSaved(true);
      return true;
    } catch (e) {
      setError(e instanceof ApiError ? e : new ApiError({ code: 'client', title: (e as Error).message, status: 0 }));
      return false;
    } finally {
      setWords(found);
      // Read back after a failure too: an earlier change in the list may have been saved.
      await onSaved();
      setBusy(false);
    }
  };
  const wrong = (key: string) => words[key];
  return { busy, error, saved, save, wrong };
}

function AadhaarCheck({ s, onSaved }: { s: Record<string, Setting>; onSaved: () => Promise<void> }) {
  const on = s[K.aadhaar]?.value === true;
  const [reply, setReply] = useState(String(s[K.reply]?.value ?? ''));
  const [ovse, setOvse] = useState(String(s[K.ovse]?.value ?? ''));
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
      <form className="mt-5 space-y-4 border-t border-line pt-4" onSubmit={(e) => { e.preventDefault(); void x.save([...(reply.trim() ? [[K.reply, reply.trim()] as [string, unknown]] : []), ...(ovse.trim() ? [[K.ovse, ovse.trim()] as [string, unknown]] : [])]); }}>
        <Field label="UIDAI’s answer" error={x.wrong(K.reply)} hint="May New Win also save the details read from the QR without registering? Write what UIDAI said and when."><Input value={reply} onChange={(e) => setReply(e.target.value)} /></Field>
        <Field label="OVSE registration number (optional)" error={x.wrong(K.ovse)} hint="Only if New Win has one. The check works without it."><Input value={ovse} onChange={(e) => setOvse(e.target.value)} /></Field>
        {x.saved && <p role="status" className="text-sm text-success">Saved.</p>}
        <Button type="submit" busy={x.busy} disabled={!reply.trim() && !ovse.trim()}>Save</Button>
      </form>
    </Card>
  );
}

function CreditProvider({ s, onSaved }: { s: Record<string, Setting>; onSaved: () => Promise<void> }) {
  const on = s[K.on]?.value === true;
  const hasKey = s[K.key]?.is_set === true;
  const [provider, setProvider] = useState(String(s[K.provider]?.value ?? 'none'));
  const [url, setUrl] = useState(String(s[K.url]?.value ?? ''));
  const [key, setKey] = useState('');
  const [price, setPrice] = useState(String(s[K.price]?.value ?? ''));
  const x = useSaveSettings(s, onSaved);
  const ready = hasKey && s[K.provider]?.value !== 'crif_highmark' && s[K.provider]?.value !== 'none' && Boolean(s[K.url]?.value);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const changes: [string, unknown][] = [];
    if (provider !== s[K.provider]?.value) changes.push([K.provider, provider]);
    if (url.trim() !== s[K.url]?.value) changes.push([K.url, url.trim()]);
    if (typedMoney(price) !== s[K.price]?.value) changes.push([K.price, typedMoney(price)]);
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
            <option value="none">None</option><option value="surepass_cibil">SurePass – CIBIL</option><option value="surepass_experian">SurePass – Experian</option><option value="surepass_equifax">SurePass – Equifax</option><option value="crif_highmark">CRIF High Mark (not connected yet)</option>
          </Select>
        </Field>
        <Field label="API key" error={x.wrong(K.key)} hint={hasKey ? 'A key is saved, encrypted. Type a new one only to replace it.' : 'Stored encrypted and never shown again after saving.'}>
          <Input type="password" autoComplete="new-password" placeholder={hasKey ? '••••••••••••' : ''} value={key} onChange={(e) => setKey(e.target.value)} />
        </Field>
        <Field label="Provider web address" error={x.wrong(K.url)} hint="Must start with https://"><Input value={url} onChange={(e) => setUrl(e.target.value)} /></Field>
        <Field label="Price of one check (₹)" error={x.wrong(K.price)} hint={s[K.price]?.is_confirmed ? undefined : 'Shown on the button before anybody pays. ₹98 is an estimate until you type the provider’s price.'}><Input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} /></Field>
        {provider === 'crif_highmark' && <p role="status" className="rounded-card bg-warning/10 p-3 text-sm">CRIF High Mark can be chosen now. It can be switched on after CRIF gives its technical papers and a test account.</p>}
        <FormError error={x.error} />
        {x.saved && <p role="status" className="text-sm text-success">Saved.</p>}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="primary" busy={x.busy}>Save</Button>
          <Button type="button" busy={x.busy} disabled={!on && !ready} onClick={() => void x.save([[K.on, !on]])}>{on ? 'Switch off' : 'Switch on'}</Button>
        </div>
        {!on && !ready && <p className="text-sm text-muted">Save a provider, its web address and a key before switching it on.</p>}
      </form>
      <p className="mt-4 text-sm text-muted">Checks run in <Link to="/verification" className="text-primary underline">Verification</Link> or on the customer page, only after the person agrees and somebody presses Yes to the price.</p>
    </Card>
  );
}
