import { SETTINGS } from '@newwin/contracts';
import { useRef, useState } from 'react';
import { api, ApiError, type List } from '../api';
import { Button, Card, DataTable, EmptyState, ErrorState, Field, fieldErrors, fmtDateTime, FormError, Input, PageHeader, Select, Skeleton, StatusBadge, UnconfirmedBadge, useLoad } from '../components/ui';
import { useSession } from '../session';
import { useSubmit } from './organization';

interface Setting { key: string; value: unknown; value_type: string; is_confirmed: boolean; question_ref: string | null; description: string | null }

const show = (v: unknown) => (v === null || v === undefined ? <span className="text-muted">Not set</span> : <span className="font-mono">{typeof v === 'string' ? v : JSON.stringify(v)}</span>);

export function SystemSettingsPage() {
  const list = useLoad(() => api<{ data: Setting[] }>('GET', '/settings').then((r) => r.data));
  const [editing, setEditing] = useState<Setting | null>(null);
  const unconfirmed = (list.data ?? []).filter((s) => !s.is_confirmed).length;
  const required = new Set(SETTINGS.filter((s) => s.requiredAtStartup).map((s) => s.key as string));
  return (
    <>
      <PageHeader title="System settings" crumbs={['Settings']}>
        Values waiting for a company answer are marked Unconfirmed. Production will not start while a setting marked "Needed to go live" is unconfirmed.
      </PageHeader>
      {!list.loading && !list.error && unconfirmed > 0 && <p className="mb-4 text-sm"><StatusBadge tone="amber" status={`${unconfirmed} unconfirmed`} /></p>}
      {editing && <SettingForm setting={editing} onDone={() => { setEditing(null); void list.reload(); }} />}
      {list.loading ? <Skeleton /> : list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : (
        <DataTable
          rows={list.data ?? []}
          rowKey={(s) => s.key}
          empty={<EmptyState title="No settings">Run the database seed.</EmptyState>}
          columns={[
            { key: 'key', label: 'Setting', render: (s) => (<div><p className="font-mono text-xs">{s.key}</p><p className="text-xs text-muted">{s.description}</p></div>) },
            { key: 'value', label: 'Value', render: (s) => show(s.value) },
            { key: 'state', label: 'State', render: (s) => (s.is_confirmed ? <StatusBadge status="confirmed" tone="green" /> : <UnconfirmedBadge questionRef={s.question_ref} />) },
            { key: 'live', label: 'Needed to go live', render: (s) => (required.has(s.key) ? 'Yes' : 'No') },
            { key: 'edit', label: '', render: (s) => <Button variant="ghost" onClick={() => setEditing(s)}>Change</Button> },
          ]}
        />
      )}
    </>
  );
}

function SettingForm({ setting, onDone }: { setting: Setting; onDone: () => void }) {
  const [raw, setRaw] = useState(setting.value === null ? '' : typeof setting.value === 'string' ? setting.value : JSON.stringify(setting.value));
  const [confirmed, setConfirmed] = useState(setting.is_confirmed);
  const [reason, setReason] = useState('');
  const s = useSubmit(async () => {
    let value: unknown = raw;
    if (setting.value_type !== 'string' && setting.value_type !== 'money') {
      try {
        value = raw.trim() === '' ? null : JSON.parse(raw);
      } catch {
        throw new ApiError({ code: 'validation_failed', title: 'Some details need attention', status: 422, errors: [{ field: 'value', message: 'Type a number, true or false, or a JSON value' }] });
      }
    }
    await api('PUT', `/settings/${setting.key}`, { value, is_confirmed: confirmed, reason });
  }, onDone);
  const fe = fieldErrors(s.error);
  return (
    <Card className="mb-6">
      <form onSubmit={s.submit} className="grid gap-4 md:grid-cols-2" noValidate>
        <div className="md:col-span-2">
          <p className="font-mono text-sm">{setting.key}</p>
          <p className="text-sm text-muted">{setting.description}</p>
        </div>
        <div className="md:col-span-2"><FormError error={s.error} /></div>
        <Field label={`Value (${setting.value_type})`} error={fe.value}><Input value={raw} onChange={(e) => setRaw(e.target.value)} /></Field>
        <Field label="Reason for the change" required error={fe.reason}><Input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <label className="flex items-center gap-2 text-sm md:col-span-2">
          <input type="checkbox" className="size-5" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
          The company has confirmed this value {setting.question_ref ? `(answer to ${setting.question_ref})` : ''}
        </label>
        <div className="flex gap-2 md:col-span-2">
          <Button variant="primary" type="submit" busy={s.busy}>Save {setting.key}</Button>
          <Button type="button" onClick={onDone}>Cancel</Button>
        </div>
      </form>
    </Card>
  );
}

interface UserRow { id: string; full_name: string; phone: string; email: string | null; status: string; mfa_enabled: boolean; last_login_at: string | null; roles: string[] }

export function UsersPage() {
  const list = useLoad(() => api<List<UserRow>>('GET', '/users?limit=200').then((r) => r.data));
  const roles = useLoad(() => api<{ data: { id: string; code: string; name: string; base_role: string }[] }>('GET', '/roles').then((r) => r.data));
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<UserRow | null>(null);
  const [invite, setInvite] = useState<string | null>(null);
  return (
    <>
      <PageHeader title="Users" crumbs={['Settings']} actions={!adding && !editing ? <Button variant="primary" onClick={() => setAdding(true)}>Invite admin user</Button> : undefined}>Field agents are added under Field Agents.</PageHeader>
      {invite && (
        <Card className="mb-6 border-warning/40">
          <p className="font-medium">Give this one-time invite code to the person directly. It is shown once.</p>
          <p className="mt-2 break-all font-mono text-sm">{invite}</p>
          <Button className="mt-3" onClick={() => setInvite(null)}>I have handed it over</Button>
        </Card>
      )}
      {adding && roles.data && <UserForm roles={roles.data.filter((r) => r.base_role === 'ADMIN')} onDone={(t) => { setAdding(false); if (t) setInvite(t); void list.reload(); }} />}
      {editing && <UserEditForm user={editing} onDone={() => { setEditing(null); void list.reload(); }} />}
      {list.loading ? <Skeleton /> : list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : (
        <DataTable
          rows={list.data ?? []}
          rowKey={(u) => u.id}
          empty={<EmptyState title="No users">Create the first admin with the create-admin command.</EmptyState>}
          columns={[
            { key: 'name', label: 'Name', render: (u) => u.full_name },
            { key: 'roles', label: 'Roles', render: (u) => u.roles.join(', ') },
            { key: 'mfa', label: 'Two-step', render: (u) => (u.mfa_enabled ? 'On' : u.roles.includes('ADMIN') ? <StatusBadge status="not set up" tone="amber" /> : 'Off') },
            { key: 'last', label: 'Last sign-in', render: (u) => fmtDateTime(u.last_login_at) },
            { key: 'status', label: 'Status', render: (u) => <StatusBadge status={u.status} /> },
            { key: 'edit', label: '', render: (u) => <Button variant="ghost" onClick={() => setEditing(u)}>Edit</Button> },
          ]}
        />
      )}
    </>
  );
}

function UserEditForm({ user, onDone }: { user: UserRow; onDone: () => void }) {
  const [f, setF] = useState({ full_name: user.full_name, email: user.email ?? '' });
  const s = useSubmit(
    () => api('PATCH', `/users/${user.id}`, {
      ...(f.full_name !== user.full_name ? { full_name: f.full_name } : {}),
      ...(f.email !== (user.email ?? '') ? { email: f.email === '' ? null : f.email } : {}),
    }),
    onDone,
  );
  const fe = fieldErrors(s.error);
  return (
    <Card className="mb-6">
      <form onSubmit={s.submit} className="grid gap-4 md:grid-cols-2" noValidate>
        <div className="md:col-span-2"><FormError error={s.error} /></div>
        <Field label="Full name" required error={fe.full_name}><Input value={f.full_name} onChange={(e) => setF({ ...f, full_name: e.target.value })} autoFocus /></Field>
        <Field label="Email" error={fe.email}><Input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
        <div className="flex gap-2 md:col-span-2">
          <Button variant="primary" type="submit" busy={s.busy}>Save</Button>
          <Button type="button" onClick={onDone}>Cancel</Button>
        </div>
      </form>
    </Card>
  );
}

function UserForm({ roles, onDone }: { roles: { id: string; code: string; name: string }[]; onDone: (token?: string) => void }) {
  const [f, setF] = useState({ full_name: '', phone: '', email: '', role: roles[0]?.id ?? '' });
  const token = useRef<string | undefined>(undefined);
  const s = useSubmit(async () => {
    const r = await api<{ data: { invite: { token?: string } } }>('POST', '/users', { full_name: f.full_name, phone: f.phone, ...(f.email ? { email: f.email } : {}), role_ids: [f.role] });
    token.current = r.data.invite.token;
  }, () => onDone(token.current));
  const fe = fieldErrors(s.error);
  return (
    <Card className="mb-6">
      <form onSubmit={s.submit} className="grid gap-4 md:grid-cols-2" noValidate>
        <div className="md:col-span-2"><FormError error={s.error} /></div>
        <Field label="Full name" required error={fe.full_name}><Input value={f.full_name} onChange={(e) => setF({ ...f, full_name: e.target.value })} /></Field>
        <Field label="Mobile number" required error={fe.phone}><Input inputMode="numeric" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
        <Field label="Email" error={fe.email}><Input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
        <Field label="Role" required error={fe.role_ids}>
          <Select value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>{roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</Select>
        </Field>
        <div className="flex gap-2 md:col-span-2">
          <Button variant="primary" type="submit" busy={s.busy}>Invite user</Button>
          <Button type="button" onClick={() => onDone()}>Cancel</Button>
        </div>
      </form>
    </Card>
  );
}

interface AuditRow { id: string; actor: string | null; action: string; entity_type: string; entity_id: string; reason: string | null; request_id: string | null; occurred_at: string }

export function AuditLogPage() {
  const [cursor, setCursor] = useState<string | null>(null);
  const page = useLoad(() => api<List<AuditRow>>('GET', `/audit-logs?limit=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`), [cursor]);
  return (
    <>
      <PageHeader title="Audit log" crumbs={['Settings']}>Every change, newest first. Rows cannot be edited or deleted.</PageHeader>
      {page.loading ? <Skeleton /> : page.error ? <ErrorState error={page.error} onRetry={page.reload} /> : (
        <>
          <DataTable
            rows={page.data?.data ?? []}
            rowKey={(r) => r.id}
            empty={<EmptyState title="No audit entries yet" />}
            columns={[
              { key: 'when', label: 'When', render: (r) => fmtDateTime(r.occurred_at) },
              { key: 'who', label: 'Who', render: (r) => r.actor ?? 'System' },
              { key: 'action', label: 'Action', render: (r) => <span className="font-mono text-xs">{r.action}</span> },
              { key: 'what', label: 'Record', render: (r) => `${r.entity_type} ${r.entity_id.slice(0, 8)}` },
              { key: 'reason', label: 'Reason', render: (r) => r.reason ?? '—' },
            ]}
          />
          <div className="mt-4 flex gap-2">
            {cursor && <Button onClick={() => setCursor(null)}>Newest</Button>}
            {page.data?.meta.next_cursor && <Button onClick={() => setCursor(page.data!.meta.next_cursor)}>Older</Button>}
          </div>
        </>
      )}
    </>
  );
}

interface SessionRow { id: string; created_at: string; last_seen_at: string; ip_address: string | null; device_label: string | null; current: boolean }

export function ProfilePage() {
  const { session } = useSession();
  const sessions = useLoad(() => api<{ data: SessionRow[] }>('GET', '/auth/sessions').then((r) => r.data));
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const [done, setDone] = useState(false);
  const pw = useSubmit(() => api('POST', '/auth/password/change', { current_password: cur, new_password: next }), () => { setCur(''); setNext(''); setDone(true); void sessions.reload(); });
  const fe = fieldErrors(pw.error);
  const [revokeError, setRevokeError] = useState<ApiError | null>(null);
  const revoke = async (id: string) => {
    setRevokeError(null);
    try {
      await api('DELETE', `/auth/sessions/${id}`);
    } catch (e) {
      setRevokeError(e as ApiError);
    }
    void sessions.reload();
  };
  return (
    <>
      <PageHeader title="Profile">{session?.full_name} · {session?.roles.join(', ')}</PageHeader>
      <Card className="mb-6">
        <h2 className="mb-4 text-base font-semibold">Change password</h2>
        <form onSubmit={pw.submit} className="grid gap-4 md:grid-cols-2" noValidate>
          <div className="md:col-span-2"><FormError error={pw.error} />{done && <p role="status" className="text-sm text-success">Password changed. Your other sessions were signed out.</p>}</div>
          <Field label="Current password" required error={fe.current_password}><Input type="password" autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} /></Field>
          <Field label="New password" required error={fe.new_password} hint="At least 12 characters"><Input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} /></Field>
          <div><Button variant="primary" type="submit" busy={pw.busy}>Change password</Button></div>
        </form>
      </Card>
      <h2 className="mb-3 text-base font-semibold">Where you are signed in</h2>
      <div className="mb-3"><FormError error={revokeError} /></div>
      {sessions.loading ? <Skeleton rows={2} /> : sessions.error ? <ErrorState error={sessions.error} onRetry={sessions.reload} /> : (
        <DataTable
          rows={sessions.data ?? []}
          rowKey={(s) => s.id}
          empty={<EmptyState title="No sessions" />}
          columns={[
            { key: 'dev', label: 'Device', render: (s) => (<span>{s.device_label ?? 'Browser'}{s.current && <span className="ml-2"><StatusBadge status="this device" tone="blue" /></span>}</span>) },
            { key: 'ip', label: 'IP', render: (s) => s.ip_address ?? '—' },
            { key: 'seen', label: 'Last active', render: (s) => fmtDateTime(s.last_seen_at) },
            { key: 'x', label: '', render: (s) => (s.current ? null : <Button variant="ghost" onClick={() => revoke(s.id)}>Sign out</Button>) },
          ]}
        />
      )}
    </>
  );
}

const AADHAAR_PROVIDERS = [
  { id: 'none', name: 'None — manual review only', url: '', docs: '' },
  { id: 'digilocker', name: 'DigiLocker (MeitY)', url: 'https://api.digitallocker.gov.in', docs: 'https://digitallocker.gov.in/' },
  { id: 'signzy', name: 'Signzy', url: 'https://preproduction.signzy.tech/api/v2', docs: 'https://docs.signzy.com/' },
  { id: 'hyperverge', name: 'HyperVerge', url: 'https://ind.idv.hyperverge.co/v1', docs: 'https://documentation.hyperverge.co/' },
  { id: 'idfy', name: 'IDfy', url: 'https://eve.idfy.com/v3/tasks', docs: 'https://developer.idfy.com/' },
  { id: 'karza', name: 'Karza', url: 'https://api.karza.in', docs: 'https://docs.karza.in/' },
  { id: 'surepass', name: 'SurePass', url: 'https://kyc-api.surepass.io/api/v1', docs: 'https://docs.surepass.io/' },
  { id: 'zoop', name: 'Zoop (Equifax)', url: 'https://live.zoop.one/api/v1', docs: 'https://docs.zoop.one/' },
  { id: 'cashfree', name: 'Cashfree Verification', url: 'https://api.cashfree.com/verification', docs: 'https://docs.cashfree.com/docs/verification-suite' },
  { id: 'uidai_offline', name: 'UIDAI offline eKYC (XML)', url: 'https://resident.uidai.gov.in', docs: 'https://uidai.gov.in/ecosystem/authentication-devices-documents/aadhaar-paperless-offline-e-kyc.html' },
  { id: 'custom', name: 'Custom — I will plug in my own', url: '', docs: '' },
] as const;

const CREDIT_BUREAU_PROVIDERS = [
  { id: 'none', name: 'None — labelled mock is used', url: '', docs: '' },
  { id: 'surepass_cibil', name: 'SurePass → CIBIL (TransUnion)', url: 'https://kyc-api.surepass.io', docs: 'https://docs.surepass.io/' },
  { id: 'surepass_experian', name: 'SurePass → Experian', url: 'https://kyc-api.surepass.io', docs: 'https://docs.surepass.io/' },
  { id: 'surepass_equifax', name: 'SurePass → Equifax', url: 'https://kyc-api.surepass.io', docs: 'https://docs.surepass.io/' },
  { id: 'custom', name: 'Custom — I will plug in my own', url: '', docs: '' },
] as const;

export function IntegrationsPage() {
  const list = useLoad(() => api<{ data: Setting[] }>('GET', '/settings').then((r) => r.data));
  const rows = (list.data ?? []).filter((s) => s.key.startsWith('integration_aadhaar_'));
  const get = (k: string) => rows.find((r) => r.key === k)?.value;
  const [reason, setReason] = useState('');
  const [f, setF] = useState<{ provider: string; base_url: string; api_key: string; api_secret: string; enabled: boolean } | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  const current = {
    provider: (get('integration_aadhaar_provider') as string) ?? 'none',
    base_url: (get('integration_aadhaar_base_url') as string) ?? '',
    api_key: (get('integration_aadhaar_api_key') as string) ?? '',
    api_secret: (get('integration_aadhaar_api_secret') as string) ?? '',
    enabled: Boolean(get('integration_aadhaar_enabled')),
  };
  const providerDef = AADHAAR_PROVIDERS.find((p) => p.id === (f?.provider ?? current.provider));

  const save = async () => {
    if (!f) return;
    if (!reason.trim()) { setError(new ApiError({ code: 'validation_failed', title: 'Give a reason', status: 422 })); return; }
    setBusy(true); setError(null); setDone(false);
    try {
      const put = async (key: string, value: unknown) => api('PUT', `/settings/${key}`, { value, is_confirmed: true, reason });
      if (f.provider !== current.provider) await put('integration_aadhaar_provider', f.provider);
      if (f.base_url !== current.base_url) await put('integration_aadhaar_base_url', f.base_url || null);
      if (f.api_key !== current.api_key) await put('integration_aadhaar_api_key', f.api_key || null);
      if (f.api_secret !== current.api_secret) await put('integration_aadhaar_api_secret', f.api_secret || null);
      if (f.enabled !== current.enabled) await put('integration_aadhaar_enabled', f.enabled);
      await list.reload();
      setDone(true);
      setF(null);
      setReason('');
    } catch (e) { setError(e instanceof ApiError ? e : new ApiError({ code: 'client', title: (e as Error).message, status: 0 })); }
    finally { setBusy(false); }
  };

  return (
    <>
      <PageHeader title="Integrations" crumbs={['Settings']}>
        External APIs this CRM can talk to. Add a provider's credentials here. Credentials are stored in plain text in the settings table — swap to an encrypted field before you connect a real provider.
      </PageHeader>
      <h2 className="mb-3 text-base font-semibold">Aadhaar verification</h2>
      <Card className="mb-6">
        {list.loading ? <Skeleton rows={3} /> : list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : (
          <>
            {!f ? (
              <div className="space-y-3">
                <dl className="grid gap-x-6 gap-y-2 text-sm md:grid-cols-[180px_1fr]">
                  <dt className="text-muted">Provider</dt><dd>{AADHAAR_PROVIDERS.find((p) => p.id === current.provider)?.name ?? current.provider}</dd>
                  <dt className="text-muted">Base URL</dt><dd className="font-mono text-xs break-all">{current.base_url || '—'}</dd>
                  <dt className="text-muted">API key</dt><dd>{current.api_key ? <span className="font-mono">{current.api_key.slice(0, 4)}•••••{current.api_key.slice(-2)}</span> : '—'}</dd>
                  <dt className="text-muted">API secret</dt><dd>{current.api_secret ? <span className="text-muted">set</span> : '—'}</dd>
                  <dt className="text-muted">Switched on</dt><dd>{current.enabled ? <StatusBadge status="on" tone="green" /> : <StatusBadge status="off" tone="grey" />}</dd>
                </dl>
                {done && <p className="text-sm text-success">Saved.</p>}
                <Button variant="primary" onClick={() => { setF(current); setDone(false); }}>{current.provider === 'none' ? 'Add Aadhaar API' : 'Edit'}</Button>
              </div>
            ) : (
              <form onSubmit={(e) => { e.preventDefault(); void save(); }} className="space-y-4" noValidate>
                <FormError error={error} />
                <Field label="Provider" required>
                  <Select value={f.provider} onChange={(e) => setF({ ...f, provider: e.target.value })}>
                    {AADHAAR_PROVIDERS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </Select>
                </Field>
                {providerDef && providerDef.docs && (
                  <p className="text-xs text-muted">Docs: <a href={providerDef.docs} target="_blank" rel="noreferrer" className="text-primary underline">{providerDef.docs}</a></p>
                )}
                <Field label="Base URL" hint={providerDef?.url ? `Default: ${providerDef.url}` : undefined}>
                  <Input value={f.base_url} onChange={(e) => setF({ ...f, base_url: e.target.value })} placeholder={providerDef?.url} />
                </Field>
                <Field label="API key / client id">
                  <Input value={f.api_key} onChange={(e) => setF({ ...f, api_key: e.target.value })} autoComplete="off" />
                </Field>
                <Field label="API secret / client secret">
                  <Input type="password" value={f.api_secret} onChange={(e) => setF({ ...f, api_secret: e.target.value })} autoComplete="new-password" />
                </Field>
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" className="size-5" checked={f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} />
                  Switch on for verification runs (otherwise manual review stays)
                </label>
                <Field label="Reason for change" required>
                  <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why this change — kept in the audit log" />
                </Field>
                <div className="flex gap-2">
                  <Button variant="primary" type="submit" busy={busy}>Save</Button>
                  <Button type="button" onClick={() => { setF(null); setReason(''); setError(null); }}>Cancel</Button>
                </div>
              </form>
            )}
          </>
        )}
      </Card>
      <CreditBureauIntegrationCard list={list} />
      <h2 className="mb-3 mt-6 text-base font-semibold">Other integrations</h2>
      <p className="text-sm text-muted">PAN, bank account verification, messaging and payment providers can be added here in future slices.</p>
    </>
  );
}

function CreditBureauIntegrationCard({ list }: { list: ReturnType<typeof useLoad<Setting[]>> }) {
  const rows = (list.data ?? []).filter((s) => s.key.startsWith('integration_credit_bureau_'));
  const get = (k: string) => rows.find((r) => r.key === k)?.value;
  const [reason, setReason] = useState('');
  const [f, setF] = useState<{ provider: string; base_url: string; api_key: string; enabled: boolean } | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  const current = {
    provider: (get('integration_credit_bureau_provider') as string) ?? 'none',
    base_url: (get('integration_credit_bureau_base_url') as string) ?? '',
    api_key: (get('integration_credit_bureau_api_key') as string) ?? '',
    enabled: Boolean(get('integration_credit_bureau_enabled')),
  };
  const providerDef = CREDIT_BUREAU_PROVIDERS.find((p) => p.id === (f?.provider ?? current.provider));

  const save = async () => {
    if (!f) return;
    if (!reason.trim()) { setError(new ApiError({ code: 'validation_failed', title: 'Give a reason', status: 422 })); return; }
    setBusy(true); setError(null); setDone(false);
    try {
      const put = async (key: string, value: unknown) => api('PUT', `/settings/${key}`, { value, is_confirmed: true, reason });
      if (f.provider !== current.provider) await put('integration_credit_bureau_provider', f.provider);
      if (f.base_url !== current.base_url) await put('integration_credit_bureau_base_url', f.base_url || null);
      if (f.api_key !== current.api_key) await put('integration_credit_bureau_api_key', f.api_key || null);
      if (f.enabled !== current.enabled) await put('integration_credit_bureau_enabled', f.enabled);
      await list.reload();
      setDone(true);
      setF(null);
      setReason('');
    } catch (e) { setError(e instanceof ApiError ? e : new ApiError({ code: 'client', title: (e as Error).message, status: 0 })); }
    finally { setBusy(false); }
  };

  return (
    <>
      <h2 className="mb-3 mt-6 text-base font-semibold">Credit bureau</h2>
      <Card className="mb-6">
        {!f ? (
          <div className="space-y-3">
            <dl className="grid gap-x-6 gap-y-2 text-sm md:grid-cols-[180px_1fr]">
              <dt className="text-muted">Provider</dt><dd>{CREDIT_BUREAU_PROVIDERS.find((p) => p.id === current.provider)?.name ?? current.provider}</dd>
              <dt className="text-muted">Base URL</dt><dd className="font-mono text-xs break-all">{current.base_url || '—'}</dd>
              <dt className="text-muted">API key</dt><dd>{current.api_key ? <span className="font-mono">{current.api_key.slice(0, 4)}•••••{current.api_key.slice(-2)}</span> : '—'}</dd>
              <dt className="text-muted">Switched on</dt><dd>{current.enabled ? <StatusBadge status="on" tone="green" /> : <StatusBadge status="off" tone="grey" />}</dd>
            </dl>
            {done && <p className="text-sm text-success">Saved.</p>}
            <Button variant="primary" onClick={() => { setF(current); setDone(false); }}>{current.provider === 'none' ? 'Add credit bureau API' : 'Edit'}</Button>
          </div>
        ) : (
          <form onSubmit={(e) => { e.preventDefault(); void save(); }} className="space-y-4" noValidate>
            <FormError error={error} />
            <Field label="Provider" required>
              <Select value={f.provider} onChange={(e) => setF({ ...f, provider: e.target.value })}>
                {CREDIT_BUREAU_PROVIDERS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
            </Field>
            {providerDef && providerDef.docs && (
              <p className="text-xs text-muted">Docs: <a href={providerDef.docs} target="_blank" rel="noreferrer" className="text-primary underline">{providerDef.docs}</a></p>
            )}
            <Field label="Base URL" hint={providerDef?.url ? `Default: ${providerDef.url}` : undefined}>
              <Input value={f.base_url} onChange={(e) => setF({ ...f, base_url: e.target.value })} placeholder={providerDef?.url} />
            </Field>
            <Field label="API key / bearer token">
              <Input type="password" value={f.api_key} onChange={(e) => setF({ ...f, api_key: e.target.value })} autoComplete="new-password" />
            </Field>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" className="size-5" checked={f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} />
              Switch on for bureau pulls (otherwise mock bureau runs)
            </label>
            <Field label="Reason for change" required>
              <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why this change — kept in the audit log" />
            </Field>
            <div className="flex gap-2">
              <Button variant="primary" type="submit" busy={busy}>Save</Button>
              <Button type="button" onClick={() => { setF(null); setReason(''); setError(null); }}>Cancel</Button>
            </div>
          </form>
        )}
      </Card>
    </>
  );
}

