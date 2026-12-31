import { BRANCH_ROLES, ROLE_NAMES, SETTINGS, type BaseRole } from '@newwin/contracts';
import { useRef, useState } from 'react';
import { api, ApiError, type List } from '../api';
import { Button, Card, DataTable, EmptyState, ErrorState, Field, fieldErrors, fmtDateTime, FormError, Input, PageHeader, Select, Skeleton, StatusBadge, UnconfirmedBadge, useLoad } from '../components/ui';
import { istToday } from '../components/loan-ui';
import { useSession } from '../session';
import { useSubmit } from './organization';

interface Setting { key: string; is_secret?: boolean; is_set?: boolean; value: unknown; value_type: string; is_confirmed: boolean; question_ref: string | null; description: string | null }

const show = (v: unknown) => (v === null || v === undefined ? <span className="text-muted">Not set</span> : <span className="break-all font-mono">{typeof v === 'string' ? v : JSON.stringify(v)}</span>);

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
            { key: 'key', label: 'Setting', render: (s) => (<div><p className="break-all font-mono text-xs">{s.key}</p><p className="text-xs text-muted">{s.description}</p></div>) },
            { key: 'value', label: 'Value', render: (s) => (s.is_secret ? <span className="text-muted">{s.is_set ? 'Saved (hidden)' : 'Not set'}</span> : show(s.value)) },
            { key: 'state', label: 'State', render: (s) => (s.is_confirmed ? <StatusBadge status="confirmed" tone="green" /> : <UnconfirmedBadge questionRef={s.question_ref} />) },
            { key: 'live', label: 'Needed to go live', render: (s) => (required.has(s.key) ? 'Yes' : 'No') },
            { key: 'edit', label: '', render: (s) => <Button aria-label={`Change ${s.key}`} onClick={() => { setEditing(s); window.scrollTo({ top: 0 }); }}>Change</Button> },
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
        <Field label={`Value (${setting.value_type})`} error={fe.value}><Input type={setting.is_secret ? 'password' : 'text'} autoComplete={setting.is_secret ? 'new-password' : 'off'} value={raw} onChange={(e) => setRaw(e.target.value)} /></Field>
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

interface RoleRow { id: string; code: string; name: string; base_role: BaseRole }
interface CoverRow { id: string; role: string; branch: string | null; from_date: string; to_date: string; reason: string }
interface UserRow { id: string; full_name: string; phone: string; email: string | null; status: string; last_login_at: string | null; roles: string[]; role_names: string[]; branch_id: string | null; branch_name: string | null; covers: CoverRow[] }
interface BranchRow { id: string; name: string }

const day = (d: string) => d.split('-').reverse().join('-');
const isBranchRole = (r?: RoleRow) => !!r && BRANCH_ROLES.includes(r.base_role);

export function UsersPage() {
  const list = useLoad(() => api<List<UserRow>>('GET', '/users?limit=200').then((r) => r.data.filter((u) => !u.roles.includes('FIELD_AGENT'))));
  const roles = useLoad(() => api<{ data: RoleRow[] }>('GET', '/roles').then((r) => r.data.filter((x) => x.base_role !== 'FIELD_AGENT')));
  const branches = useLoad(() => api<List<BranchRow>>('GET', '/branches?limit=200').then((r) => r.data));
  const [open, setOpen] = useState<{ what: 'add' } | { what: 'edit' | 'cover'; user: UserRow } | null>(null);
  const [invite, setInvite] = useState<string | null>(null);
  const failed = list.error ?? roles.error ?? branches.error;
  const reload = async () => { await list.reload(); if (roles.error) await roles.reload(); if (branches.error) await branches.reload(); };
  const close = () => { setOpen(null); void list.reload(); };
  return (
    <>
      <PageHeader title="Office users" crumbs={['Settings', 'Users & agents']} actions={!open ? <Button variant="primary" onClick={() => setOpen({ what: 'add' })}>Invite a user</Button> : undefined}>
        Each person has one role. A {ROLE_NAMES.BRANCH_MANAGER} and a {ROLE_NAMES.CREDIT_MANAGER} see only their own branch. Field agents are added in the Field agents tab.
      </PageHeader>
      {invite && (
        <Card className="mb-6 border-warning/40">
          <p className="font-medium">Give this one-time invite code to the person directly. It is shown once.</p>
          <p className="mt-2 break-all font-mono text-sm">{invite}</p>
          <Button className="mt-3" onClick={() => setInvite(null)}>I have handed it over</Button>
        </Card>
      )}
      {failed ? <ErrorState error={failed} onRetry={() => void reload()} /> : !list.data || !roles.data || !branches.data ? <Skeleton /> : (
        <>
          {open?.what === 'add' && <UserForm roles={roles.data} branches={branches.data} onDone={(t) => { if (t) setInvite(t); close(); }} />}
          {open?.what === 'edit' && <UserEditForm user={open.user} roles={roles.data} branches={branches.data} onDone={close} />}
          {open?.what === 'cover' && <CoverForm user={open.user} roles={roles.data} branches={branches.data} onDone={close} />}
          <DataTable
            rows={list.data}
            rowKey={(u) => u.id}
            empty={<EmptyState title="No users">Create the first admin with the create-admin command.</EmptyState>}
            columns={[
              { key: 'name', label: 'Name', render: (u) => u.full_name },
              { key: 'role', label: 'Role', render: (u) => (<>{u.role_names.join(', ')}{u.covers.map((c) => <span key={c.id} className="block text-xs text-warning">{c.role}{c.branch && `, ${c.branch}`}, {day(c.from_date)} to {day(c.to_date)}</span>)}</>) },
              { key: 'branch', label: 'Branch', render: (u) => u.branch_name ?? 'All branches' },
              { key: 'last', label: 'Last sign-in', render: (u) => fmtDateTime(u.last_login_at) },
              { key: 'status', label: 'Status', render: (u) => <StatusBadge status={u.status} /> },
              { key: 'edit', label: '', render: (u) => <span className="flex gap-2"><Button variant="ghost" onClick={() => setOpen({ what: 'edit', user: u })}>Edit</Button><Button variant="ghost" onClick={() => setOpen({ what: 'cover', user: u })}>Temporary role</Button></span> },
            ]}
          />
        </>
      )}
    </>
  );
}

/** The role, and the one branch that a Branch Manager or Credit Manager belongs to. */
function RoleFields({ roles, branches, role, branch, errors, set }: { roles: RoleRow[]; branches: BranchRow[]; role: string; branch: string; errors: Record<string, string>; set: (v: { role?: string; branch?: string }) => void }) {
  return (
    <>
      <Field label="Role" required error={errors.role_ids ?? errors.role_id}>
        <Select value={role} onChange={(e) => set({ role: e.target.value })}>
          <option value="">Choose…</option>
          {roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </Select>
      </Field>
      {isBranchRole(roles.find((r) => r.id === role)) && (
        <Field label="Branch" required error={errors.branch_id}>
          <Select value={branch} onChange={(e) => set({ branch: e.target.value })}>
            <option value="">Choose…</option>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        </Field>
      )}
    </>
  );
}

function UserEditForm({ user, roles, branches, onDone }: { user: UserRow; roles: RoleRow[]; branches: BranchRow[]; onDone: () => void }) {
  const { session } = useSession();
  const roleNow = roles.find((r) => user.roles.includes(r.code))?.id ?? '';
  const [f, setF] = useState({ full_name: user.full_name, email: user.email ?? '', role: roleNow, branch: user.branch_id ?? '' });
  const branchRole = isBranchRole(roles.find((r) => r.id === f.role));
  const s = useSubmit(
    () => api('PATCH', `/users/${user.id}`, {
      ...(f.full_name !== user.full_name ? { full_name: f.full_name } : {}),
      ...(f.email !== (user.email ?? '') ? { email: f.email === '' ? null : f.email } : {}),
      ...(f.role !== roleNow ? { role_ids: [f.role] } : {}),
      ...(branchRole && (f.role !== roleNow || f.branch !== (user.branch_id ?? '')) ? { branch_id: f.branch || null } : {}),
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
        {user.id === session?.user_id
          ? <p className="text-sm text-muted md:col-span-2">You cannot change your own role. Another admin does that.</p>
          : <RoleFields roles={roles} branches={branches} role={f.role} branch={f.branch} errors={fe} set={(v) => setF({ ...f, ...v })} />}
        <div className="flex gap-2 md:col-span-2">
          <Button variant="primary" type="submit" busy={s.busy}>Save</Button>
          <Button type="button" onClick={onDone}>Cancel</Button>
        </div>
      </form>
    </Card>
  );
}

function UserForm({ roles, branches, onDone }: { roles: RoleRow[]; branches: BranchRow[]; onDone: (token?: string) => void }) {
  const [f, setF] = useState({ full_name: '', phone: '', email: '', role: '', branch: '' });
  const branchRole = isBranchRole(roles.find((r) => r.id === f.role));
  const token = useRef<string | undefined>(undefined);
  const s = useSubmit(async () => {
    const r = await api<{ data: { invite: { token?: string } } }>('POST', '/users', { full_name: f.full_name, phone: f.phone, ...(f.email ? { email: f.email } : {}), role_ids: f.role ? [f.role] : [], ...(branchRole ? { branch_id: f.branch || null } : {}) });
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
        <RoleFields roles={roles} branches={branches} role={f.role} branch={f.branch} errors={fe} set={(v) => setF({ ...f, ...v })} />
        <div className="flex gap-2 md:col-span-2">
          <Button variant="primary" type="submit" busy={s.busy}>Invite user</Button>
          <Button type="button" onClick={() => onDone()}>Cancel</Button>
        </div>
      </form>
    </Card>
  );
}

/** A7 rule 5: while someone is on leave, another person takes the role between two dates. */
function CoverForm({ user, roles, branches, onDone }: { user: UserRow; roles: RoleRow[]; branches: BranchRow[]; onDone: () => void }) {
  const [f, setF] = useState({ role: '', branch: '', from: istToday(), to: '', reason: '' });
  const branchRole = isBranchRole(roles.find((r) => r.id === f.role));
  const add = useSubmit(() => api('POST', `/users/${user.id}/covers`, { role_id: f.role, ...(branchRole ? { branch_id: f.branch || null } : {}), from_date: f.from, to_date: f.to, reason: f.reason }), onDone);
  const fe = fieldErrors(add.error);
  return (
    <Card className="mb-6">
      <h2 className="mb-1 text-lg font-semibold">Temporary role for {user.full_name}</h2>
      <p className="mb-4 text-sm text-muted">Use this while someone is on leave. Between these dates {user.full_name} works in the temporary role instead of their own. They still cannot do two of the three steps on one loan: applying, approving and paying.</p>
      {user.covers.map((c) => <CoverLine key={c.id} user={user} cover={c} onDone={onDone} />)}
      <form onSubmit={add.submit} className="grid gap-4 md:grid-cols-2" noValidate>
        <div className="md:col-span-2"><FormError error={add.error} /></div>
        <RoleFields roles={roles} branches={branches} role={f.role} branch={f.branch} errors={fe} set={(v) => setF({ ...f, ...v })} />
        <Field label="First day" required error={fe.from_date}><Input type="date" value={f.from} min={istToday()} onChange={(e) => setF({ ...f, from: e.target.value })} /></Field>
        <Field label="Last day" required error={fe.to_date}><Input type="date" value={f.to} min={f.from} onChange={(e) => setF({ ...f, to: e.target.value })} /></Field>
        <Field label="Reason" required error={fe.reason}><Input value={f.reason} placeholder="For example: covering leave" onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
        <div className="flex gap-2 md:col-span-2">
          <Button variant="primary" type="submit" busy={add.busy}>Give this role</Button>
          <Button type="button" onClick={onDone}>Cancel</Button>
        </div>
      </form>
    </Card>
  );
}

function CoverLine({ user, cover, onDone }: { user: UserRow; cover: CoverRow; onDone: () => void }) {
  const [ending, setEnding] = useState(false);
  const [reason, setReason] = useState('');
  const s = useSubmit(() => api('POST', `/users/${user.id}/covers/${cover.id}/end`, { reason }), onDone);
  return (
    <div className="mb-4 rounded-card border border-line p-3 text-sm">
      <p className="font-medium">{cover.role}{cover.branch && `, ${cover.branch}`}: {day(cover.from_date)} to {day(cover.to_date)}</p>
      <p className="text-muted">{cover.reason}</p>
      {ending ? (
        <form onSubmit={s.submit} className="mt-2 flex flex-wrap items-end gap-2" noValidate>
          <Field label="Why end it now?" required error={fieldErrors(s.error).reason}><Input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          <Button variant="danger" type="submit" busy={s.busy}>End now</Button>
          <Button type="button" onClick={() => setEnding(false)}>Keep it</Button>
          <FormError error={s.error} />
        </form>
      ) : <Button className="mt-2" variant="ghost" onClick={() => setEnding(true)}>End this temporary role</Button>}
    </div>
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
      <PageHeader title="Profile">{session?.full_name} · {session && ROLE_NAMES[session.base_role]}{session?.cover_until && `, until ${day(session.cover_until)}`}</PageHeader>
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

