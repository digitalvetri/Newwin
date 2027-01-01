import { TICKS, withNeeded } from '@newwin/contracts';
import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, useParams, useSearchParams } from 'react-router';
import { afterScan, api, ApiError, type List } from '../api';
import { istToday } from '../components/loan-ui';
import { PhotoPicker } from '../components/photo-crop';
import { Avatar, Button, Card, cx, DataTable, Dialog, EmptyState, ErrorState, Field, fieldErrors, fmtDate, fmtDateTime, FormError, Input, PageHeader, Select, Skeleton, StatusBadge, useLoad, useSubmit } from '../components/ui';
import { useSession } from '../session';

interface Role { id: string; code: string; name: string; sees_all: boolean; fixed: boolean; people: number; ticks: string[] }
interface Cover { id: string; role: string; from_date: string; to_date: string; reason: string }
interface UserRow { id: string; staff_code: string; full_name: string; phone: string; email: string | null; status: string; photo_file_id: string | null; last_login_at: string | null; role_id: string; role: string; role_name: string; covers: Cover[] }
export interface Details { address: string | null; date_of_birth: string | null; joining_date: string | null; emergency_contact_name: string | null; emergency_contact_phone: string | null }
interface UserPage extends UserRow, Details { created_at: string; given: { assignments: number; collections: number; drafts: number } }

const phone = (p: string) => `${p.slice(0, 5)} ${p.slice(5)}`;
const loadRoles = () => api<{ data: Role[] }>('GET', '/roles').then((r) => r.data);
const STATUS: Record<string, string> = { active: 'Active', invited: 'Not signed in yet', locked: 'Locked', deactivated: 'Stopped' };

export function TeamTabs() {
  return (
    <nav aria-label="Users and Roles" className="mb-4 flex gap-1 border-b border-line">
      {[['Users', '/settings/users'], ['Roles', '/settings/roles']].map(([l, to]) => <NavLink key={to} to={to!} end className={({ isActive }) => cx('-mb-px flex min-h-11 items-center border-b-2 px-4 text-sm', isActive ? 'border-primary font-semibold text-primary' : 'border-transparent text-muted hover:text-ink')}>{l}</NavLink>)}
    </nav>
  );
}

/** The one-time code of a new user or a reset, shown once when messages are not sent (C-12). */
function CodeCard({ code, name, onDone }: { code: string | null; name: string; onDone: () => void }) {
  if (!code) return <Card className="mb-6 border-gold"><p role="status">The one-time code was sent to the mobile of {name}. They choose their own password with it.</p><Button className="mt-3" onClick={onDone}>OK</Button></Card>;
  return (
    <Card className="mb-6 border-gold">
      <p className="font-semibold">Give this one-time code to {name} yourself. It is shown only once.</p>
      <p className="mt-2 break-all rounded-[var(--radius-control)] bg-bg p-3 font-mono text-sm">{code}</p>
      <p className="mt-2 text-sm text-muted">On the sign-in page they press &ldquo;Forgot password or have a code?&rdquo; and choose their own password.</p>
      <Button className="mt-3" onClick={onDone}>I have given it</Button>
    </Card>
  );
}

export function UsersPage() {
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(params.get('q') ?? '');
  const f = { role_id: params.get('role') ?? '', status: params.get('status') ?? 'active', q: params.get('q') ?? '' };
  const set = (k: string, v: string) => setParams((p) => { const n = new URLSearchParams(p); if (v) n.set(k, v); else n.delete(k); return n; }, { replace: true });
  const roles = useLoad(loadRoles);
  const list = useLoad(() => api<List<UserRow>>('GET', `/users?${new URLSearchParams({ limit: '200', ...Object.fromEntries(Object.entries(f).filter(([, v]) => v && v !== 'all')) })}`), [f.role_id, f.status, f.q]);
  const [adding, setAdding] = useState(false);
  const [code, setCode] = useState<{ code: string | null; name: string } | null>(null);
  useEffect(() => { const t = setTimeout(() => { if (q.trim() !== f.q) set('q', q.trim()); }, 300); return () => clearTimeout(t); });
  return (
    <>
      <PageHeader title="Users" crumbs={['Settings', 'Users and Roles']} actions={<Button variant="primary" onClick={() => setAdding(true)}>+ New user</Button>} />
      <TeamTabs />
      {code && <CodeCard {...code} onDone={() => setCode(null)} />}
      <div role="group" aria-label="Filters" className="mb-4 grid gap-3 sm:grid-cols-[200px_200px_1fr]">
        <Field label="Role"><Select value={f.role_id} onChange={(e) => set('role', e.target.value)}><option value="">All</option>{roles.data?.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</Select></Field>
        <Field label="Status"><Select value={f.status} onChange={(e) => set('status', e.target.value)}><option value="all">All</option>{Object.entries(STATUS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select></Field>
        <Field label="Search"><Input type="search" placeholder="Name, mobile or staff code" value={q} onChange={(e) => setQ(e.target.value)} /></Field>
      </div>
      {list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : !list.data ? <Skeleton /> : (
        <DataTable
          rows={list.data.data}
          rowKey={(u) => u.id}
          empty={<EmptyState title="Nobody matches">Change the role, the status or the search.</EmptyState>}
          columns={[
            { key: 'name', label: 'Name', render: (u) => <Link to={`/settings/users/${u.id}`} className="flex items-center gap-3 font-medium hover:text-primary"><Avatar id={u.id} name={u.full_name} photo={u.photo_file_id} size={36} />{u.full_name}</Link> },
            { key: 'code', label: 'Staff code', render: (u) => u.staff_code },
            { key: 'phone', label: 'Mobile', render: (u) => <span className="tabular whitespace-nowrap">{phone(u.phone)}</span> },
            { key: 'role', label: 'Role', render: (u) => <>{u.role_name}{u.covers.map((c) => <span key={c.id} className="block text-xs text-warning">{c.role}, {fmtDate(c.from_date)} to {fmtDate(c.to_date)}</span>)}</> },
            { key: 'last', label: 'Last sign-in', render: (u) => fmtDateTime(u.last_login_at) },
            { key: 'edit', label: '', render: (u) => <Link to={`/settings/users/${u.id}`} aria-label={`Edit ${u.full_name}`} className="inline-flex min-h-11 items-center font-semibold text-primary">Edit</Link> },
            { key: 'status', label: 'Status', render: (u) => <StatusBadge status={STATUS[u.status] ?? u.status} tone={u.status === 'active' ? 'green' : u.status === 'locked' ? 'red' : 'grey'} /> },
          ]}
        />
      )}
      {adding && roles.data && <NewUser roles={roles.data} onClose={() => setAdding(false)} onMade={(c, name) => { setAdding(false); setCode({ code: c ?? null, name }); if (f.status !== 'all') set('status', 'all'); void list.reload(); }} />}
      {adding && roles.error && <ErrorState error={roles.error} onRetry={roles.reload} />}
    </>
  );
}

function NewUser({ roles, onClose, onMade }: { roles: Role[]; onClose: () => void; onMade: (code: string | undefined, name: string) => void }) {
  const [f, setF] = useState({ full_name: '', phone: '', role: '' });
  const code = useRef<string | undefined>(undefined);
  const s = useSubmit(async () => {
    const r = await api<{ data: { invite: { token?: string } } }>('POST', '/users', { full_name: f.full_name, phone: f.phone.replace(/\s/g, ''), role_ids: f.role ? [f.role] : [] });
    code.current = r.data.invite.token;
  }, () => onMade(code.current, f.full_name));
  const fe = fieldErrors(s.error);
  return (
    <Dialog title="New user" onClose={onClose}>
      <form onSubmit={s.submit} className="grid gap-4" noValidate>
        <FormError error={s.error} />
        <Field label="Name" required error={fe.full_name}><Input value={f.full_name} onChange={(e) => setF({ ...f, full_name: e.target.value })} /></Field>
        <Field label="Phone number" required error={fe.phone} hint="They sign in with this number"><Input inputMode="numeric" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
        <Field label="Role" required error={fe.role_ids}><Select value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}><option value="">Choose</option>{roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</Select></Field>
        <div className="flex gap-2"><Button variant="primary" type="submit" busy={s.busy}>Add user</Button><Button onClick={onClose}>Cancel</Button></div>
      </form>
    </Dialog>
  );
}

const nil = (v: string) => (v.trim() === '' ? null : v.trim());
/** The details of a person as form values, and only the changed ones to send. */
export const detailsForm = (u: Details & { full_name: string; email: string | null }) => ({ full_name: u.full_name, email: u.email ?? '', address: u.address ?? '', date_of_birth: u.date_of_birth ?? '', emergency_contact_name: u.emergency_contact_name ?? '', emergency_contact_phone: u.emergency_contact_phone ?? '' });
export const changedOf = <T extends Record<string, string>>(before: T, now: T) => Object.fromEntries(Object.entries(now).filter(([k, v]) => v !== before[k]).map(([k, v]) => [k, nil(v)]));
export function DetailFields<T extends ReturnType<typeof detailsForm>>({ f, set, errors }: { f: T; set: (v: Partial<T>) => void; errors: Record<string, string> }) {
  const on = (k: string) => (e: { target: { value: string } }) => set({ [k]: e.target.value } as Partial<T>);
  return (
    <>
      <Field label="Name" required error={errors.full_name}><Input value={f.full_name} autoComplete="name" onChange={on('full_name')} /></Field>
      <Field label="Email" error={errors.email}><Input type="email" autoComplete="email" value={f.email} onChange={on('email')} /></Field>
      <Field label="Address" error={errors.address}><Input value={f.address} autoComplete="street-address" onChange={on('address')} /></Field>
      <Field label="Date of birth" error={errors.date_of_birth}><Input type="date" max={istToday()} value={f.date_of_birth} onChange={on('date_of_birth')} /></Field>
      <Field label="Emergency contact name" error={errors.emergency_contact_name}><Input value={f.emergency_contact_name} onChange={on('emergency_contact_name')} /></Field>
      <Field label="Emergency contact phone" error={errors.emergency_contact_phone}><Input inputMode="numeric" value={f.emergency_contact_phone} onChange={on('emergency_contact_phone')} /></Field>
    </>
  );
}
export const NotFilled = () => <span className="text-muted">Not filled in yet</span>;

export function UserDetailPage() {
  const { id = '' } = useParams();
  const { session, refresh, can } = useSession();
  const user = useLoad(() => api<{ data: UserPage }>('GET', `/users/${id}`).then((r) => r.data), [id]);
  const roles = useLoad(loadRoles);
  const [editing, setEditing] = useState(false);
  const [box, setBox] = useState<'code' | 'stop' | 'cover' | null>(null);
  const [code, setCode] = useState<{ code: string | null } | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const failed = user.error ?? roles.error;
  const u = user.data;
  if (failed) return <ErrorState error={failed} onRetry={() => { void user.reload(); void roles.reload(); }} />;
  if (!u || !roles.data) return <Skeleton />;
  const self = u.id === session?.user_id;
  const reload = async () => { await user.reload(); if (self) await refresh(); };
  const photo = async (photo_file_id: string | null) => { await afterScan(() => api('PATCH', `/users/${u.id}`, { photo_file_id })); await reload(); };
  const newCode = async () => {
    setError(null);
    try {
      const r = await api<{ data: { invite: { delivered: boolean; token?: string } } }>('POST', `/users/${u.id}/login-code`, {});
      setCode({ code: r.data.invite.token ?? null });
      await user.reload();
    } catch (e) { setError(e as ApiError); }
  };
  const rows: [string, React.ReactNode][] = [
    ['Mobile (their login)', phone(u.phone)], ['Email', u.email], ['Address', u.address], ['Date of birth', u.date_of_birth && fmtDate(u.date_of_birth)], ['Joining date', u.joining_date && fmtDate(u.joining_date)],
    ['Emergency contact', u.emergency_contact_name || u.emergency_contact_phone ? [u.emergency_contact_name, u.emergency_contact_phone].filter(Boolean).join(', ') : null], ['Last sign-in', u.last_login_at ? fmtDateTime(u.last_login_at) : 'Never'],
  ];
  return (
    <>
      <PageHeader title={u.full_name} crumbs={['Settings', 'Users']} actions={!editing && <><Link to="/settings/users"><Button>Back</Button></Link>{can('salary.manage') && roles.data.find((r) => r.id === u.role_id)?.code !== 'ADMIN' && <Link to={`/salary?person=${u.id}`}><Button>Salary</Button></Link>}<Button variant="primary" onClick={() => setEditing(true)}>Edit</Button></>} />
      {code && <CodeCard code={code.code} name={u.full_name} onDone={() => setCode(null)} />}
      <div className="mb-4"><FormError error={error} /></div>
      <Card className="mb-6">
        <div className="mb-6 flex flex-wrap items-center gap-4">
          <Avatar id={u.id} name={u.full_name} photo={u.photo_file_id} size={80} />
          <div className="mr-auto"><p className="font-semibold">{u.role_name}</p><p className="text-sm text-muted">{u.staff_code}</p><StatusBadge status={STATUS[u.status] ?? u.status} tone={u.status === 'active' ? 'green' : u.status === 'locked' ? 'red' : 'grey'} /></div>
          <PhotoPicker onSaved={photo} />
          {u.photo_file_id && <Button variant="ghost" onClick={() => void photo(null).catch((e) => setError(e as ApiError))}>Remove photo</Button>}
        </div>
        {editing ? <EditUser user={u} roles={roles.data} self={self} onDone={() => { setEditing(false); void reload(); }} onCancel={() => setEditing(false)} /> : (
          <dl className="grid gap-x-6 gap-y-3 text-sm md:grid-cols-[200px_1fr]">{rows.map(([k, v]) => <div key={k} className="contents"><dt className="text-muted">{k}</dt><dd>{v || <NotFilled />}</dd></div>)}</dl>
        )}
      </Card>
      {!self && !editing && (
        <Card>
          <h2 className="mb-3">Login</h2>
          {u.covers.map((c) => <CoverLine key={c.id} user={u} cover={c} onDone={() => void user.reload()} />)}
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => (u.status === 'active' || u.status === 'locked' ? setBox('code') : void newCode())}>{u.status === 'deactivated' ? 'Start login again' : 'New login code'}</Button>
            {u.status !== 'deactivated' && <Button onClick={() => setBox('cover')}>Temporary role</Button>}
            {u.status !== 'deactivated' && <Button variant="danger" onClick={() => setBox('stop')}>Stop login</Button>}
          </div>
          <p className="mt-3 text-sm text-muted">A user is never deleted. Their past work keeps their name.</p>
        </Card>
      )}
      {box === 'code' && (
        <Dialog title={`New login code for ${u.full_name}?`} onClose={() => setBox(null)}>
          <p className="mb-4 text-sm">Their password stops working and they are signed out everywhere at once. They choose a new password with the code.</p>
          <div className="flex gap-2"><Button variant="primary" onClick={() => { setBox(null); void newCode(); }}>Make the code</Button><Button onClick={() => setBox(null)}>Cancel</Button></div>
        </Dialog>
      )}
      {box === 'stop' && <StopLogin user={u} onClose={() => setBox(null)} onDone={() => { setBox(null); void user.reload(); }} />}
      {box === 'cover' && <CoverForm user={u} roles={roles.data} onClose={() => setBox(null)} onDone={() => { setBox(null); void user.reload(); }} />}
    </>
  );
}

function EditUser({ user, roles, self, onDone, onCancel }: { user: UserPage; roles: Role[]; self: boolean; onDone: () => void; onCancel: () => void }) {
  const start = { ...detailsForm(user), phone: user.phone, joining_date: user.joining_date ?? '' };
  const [f, setF] = useState(start);
  const [role, setRole] = useState(user.role_id);
  const s = useSubmit(async () => {
    const body = { ...changedOf(start, f), ...(role !== user.role_id ? { role_ids: [role] } : {}) };
    if (Object.keys(body).length) await api('PATCH', `/users/${user.id}`, body);
  }, onDone);
  const fe = fieldErrors(s.error);
  return (
    <form onSubmit={s.submit} className="grid gap-4 md:grid-cols-2" noValidate>
      <div className="md:col-span-2"><FormError error={s.error} /></div>
      <DetailFields f={f} set={(v) => setF({ ...f, ...v })} errors={fe} />
      <Field label="Mobile" required error={fe.phone} hint="They sign in with this number"><Input inputMode="numeric" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
      <Field label="Joining date" error={fe.joining_date}><Input type="date" value={f.joining_date} onChange={(e) => setF({ ...f, joining_date: e.target.value })} /></Field>
      <Field label="Role" required error={fe.role_ids} hint={self ? 'Another Admin changes your role' : undefined}><Select value={role} disabled={self} onChange={(e) => setRole(e.target.value)}>{roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</Select></Field>
      <div className="flex gap-2 md:col-span-2"><Button variant="primary" type="submit" busy={s.busy}>Save</Button><Button onClick={onCancel}>Cancel</Button></div>
    </form>
  );
}

function StopLogin({ user, onClose, onDone }: { user: UserPage; onClose: () => void; onDone: () => void }) {
  const { assignments, collections, drafts } = user.given;
  const work = assignments + collections + drafts > 0;
  const people = useLoad(() => (work ? api<List<{ id: string; full_name: string }>>('GET', '/agents?status=active&limit=200').then((r) => r.data.filter((p) => p.id !== user.id)) : Promise.resolve([])));
  const [f, setF] = useState({ reason: '', take_over_id: '' });
  const s = useSubmit(() => api('POST', `/users/${user.id}/deactivate`, { reason: f.reason, ...(f.take_over_id ? { take_over_id: f.take_over_id } : {}) }), onDone);
  const fe = fieldErrors(s.error);
  return (
    <Dialog title={`Stop the login of ${user.full_name}?`} onClose={onClose}>
      <form onSubmit={s.submit} className="grid gap-4" noValidate>
        <FormError error={s.error ?? people.error} />
        <p className="text-sm">They are signed out everywhere at once and cannot sign in again until you give them a new login code.</p>
        {work && (
          <Field label="Who takes over?" required error={fe.take_over_id} hint={`${user.full_name} still has: centers, groups and customers ${assignments}, loans to collect ${collections}`}>
            <Select value={f.take_over_id} onChange={(e) => setF({ ...f, take_over_id: e.target.value })}><option value="">Choose</option>{people.data?.map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}</Select>
          </Field>
        )}
        <Field label="Reason" required error={fe.reason}><Input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
        <div className="flex gap-2"><Button variant="danger" type="submit" busy={s.busy}>Stop login</Button><Button onClick={onClose}>Cancel</Button></div>
      </form>
    </Dialog>
  );
}

/** While someone is on leave, another person takes the role between two dates. */
function CoverForm({ user, roles, onClose, onDone }: { user: UserPage; roles: Role[]; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ role: '', from: istToday(), to: '', reason: '' });
  const s = useSubmit(() => api('POST', `/users/${user.id}/covers`, { role_id: f.role, from_date: f.from, to_date: f.to, reason: f.reason }), onDone);
  const fe = fieldErrors(s.error);
  return (
    <Dialog title={`Temporary role for ${user.full_name}`} onClose={onClose}>
      <form onSubmit={s.submit} className="grid gap-4" noValidate>
        <p className="text-sm text-muted">Use this while someone is on leave. Between these dates {user.full_name} works in this role instead of their own.</p>
        <FormError error={s.error} />
        <Field label="Role" required error={fe.role_id}><Select value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}><option value="">Choose</option>{roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</Select></Field>
        <div className="grid grid-cols-2 gap-4">
          <Field label="First day" required error={fe.from_date}><Input type="date" value={f.from} min={istToday()} onChange={(e) => setF({ ...f, from: e.target.value })} /></Field>
          <Field label="Last day" required error={fe.to_date}><Input type="date" value={f.to} min={f.from} onChange={(e) => setF({ ...f, to: e.target.value })} /></Field>
        </div>
        <Field label="Reason" required error={fe.reason}><Input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
        <div className="flex gap-2"><Button variant="primary" type="submit" busy={s.busy}>Give this role</Button><Button onClick={onClose}>Cancel</Button></div>
      </form>
    </Dialog>
  );
}

function CoverLine({ user, cover, onDone }: { user: UserRow; cover: Cover; onDone: () => void }) {
  const [ending, setEnding] = useState(false);
  const [reason, setReason] = useState('');
  const s = useSubmit(() => api('POST', `/users/${user.id}/covers/${cover.id}/end`, { reason }), onDone);
  return (
    <div className="mb-4 rounded-card border border-line p-3 text-sm">
      <p className="font-medium">{cover.role}: {fmtDate(cover.from_date)} to {fmtDate(cover.to_date)}</p>
      <p className="text-muted">{cover.reason}</p>
      {ending ? (
        <form onSubmit={s.submit} className="mt-2 flex flex-wrap items-end gap-2" noValidate>
          <Field label="Why end it now?" required error={fieldErrors(s.error).reason}><Input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          <Button variant="danger" type="submit" busy={s.busy}>End now</Button><Button onClick={() => setEnding(false)}>Keep it</Button>
          <FormError error={s.error} />
        </form>
      ) : <Button className="mt-2" onClick={() => setEnding(true)}>End this temporary role</Button>}
    </div>
  );
}

// ---------- Roles ----------

const PAGES = [...new Set(TICKS.map((t) => t.page))];

export function RolesPage() {
  const roles = useLoad(loadRoles);
  const [open, setOpen] = useState<Role | 'new' | null>(null);
  const may = (r: Role) => (r.fixed ? 'Everything' : PAGES.filter((p) => TICKS.some((t) => t.page === p && r.ticks.includes(t.key))).join(', '));
  return (
    <>
      <PageHeader title="Roles" crumbs={['Settings', 'Users and Roles']} actions={<Button variant="primary" onClick={() => setOpen('new')}>+ New role</Button>} />
      <TeamTabs />
      {roles.error ? <ErrorState error={roles.error} onRetry={roles.reload} /> : !roles.data ? <Skeleton rows={4} /> : (
        <DataTable
          rows={roles.data} rowKey={(r) => r.id} empty={null}
          columns={[
            { key: 'name', label: 'Role', render: (r) => <span className="font-medium">{r.name}</span> },
            { key: 'may', label: 'May open', render: may },
            { key: 'sees', label: 'Customers', render: (r) => (r.sees_all ? 'All customers' : 'Only those given to them') },
            { key: 'people', label: 'People', align: 'right', render: (r) => r.people },
            { key: 'edit', label: '', render: (r) => (r.fixed ? <span className="text-muted">Fixed</span> : <Button variant="ghost" aria-label={`Edit ${r.name}`} onClick={() => setOpen(r)}>Edit</Button>) },
          ]}
        />
      )}
      {open && roles.data && <RoleForm role={open === 'new' ? null : open} roles={roles.data} onClose={() => setOpen(null)} onDone={() => { setOpen(null); void roles.reload(); }} />}
    </>
  );
}

function RoleForm({ role, roles, onClose, onDone }: { role: Role | null; roles: Role[]; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState(role?.name ?? '');
  const [ticks, setTicks] = useState<string[]>(role?.ticks ?? []);
  const [seesAll, setSeesAll] = useState(role?.sees_all ?? true);
  const [removing, setRemoving] = useState(false);
  const body = { name, ticks, sees_all: seesAll };
  const s = useSubmit(() => (role ? api('PATCH', `/roles/${role.id}`, body) : api('POST', '/roles', body)), onDone);
  const remove = useSubmit(() => api('DELETE', `/roles/${role!.id}`), onDone);
  const fe = fieldErrors(s.error);
  /** A tick brings what it needs; taking one away takes away what needs it. */
  const flip = (key: string, on: boolean) => setTicks(on ? withNeeded([...ticks, key]) : ticks.filter((k) => k !== key && !withNeeded([k]).includes(key)));
  const box = (key: string, label: string, text?: string) => <label key={key} className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" className="size-5 accent-primary" checked={ticks.includes(key)} onChange={(e) => flip(key, e.target.checked)} aria-label={label} />{text}</label>;
  return (
    <Dialog wide title={role ? `Edit ${role.name}` : 'New role'} onClose={onClose}>
      <form onSubmit={s.submit} className="grid gap-4" noValidate>
        <FormError error={s.error ?? remove.error} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Role name" required error={fe.name}><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
          {!role && <Field label="Start from"><Select defaultValue="" onChange={(e) => { const r = roles.find((x) => x.id === e.target.value); setTicks(r?.ticks ?? []); if (r) setSeesAll(r.sees_all); }}><option value="">Nothing ticked</option>{roles.filter((r) => !r.fixed).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</Select></Field>}
        </div>
        <fieldset className="flex flex-wrap gap-x-6">
          <legend className="mb-1 text-sm font-medium"><span data-label={fe.sees_all}>Which customers?</span></legend>
          {([[true, 'Sees all customers'], [false, 'Only the customers given to them']] as const).map(([v, l]) => <label key={l} className="flex min-h-11 items-center gap-2 text-sm"><input type="radio" name="sees" className="size-5 accent-primary" checked={seesAll === v} onChange={() => setSeesAll(v)} />{l}</label>)}
        </fieldset>
        {fe.sees_all && <p role="alert" className="text-sm text-danger">{fe.sees_all}</p>}
        {fe.ticks && <p role="alert" data-label={fe.ticks} data-name="Pages" className="text-sm text-danger">{fe.ticks}</p>}
        <div className="overflow-x-auto rounded-card border border-line">
          <table className="block w-full text-left text-sm sm:table">
            <thead className="block border-b border-line bg-bg text-xs text-muted sm:table-header-group"><tr className="grid grid-cols-[1fr_3rem_5rem] sm:table-row"><th scope="col" className="px-4 py-2 font-medium">Page</th><th scope="col" className="px-2 py-2 font-medium">See</th><th scope="col" className="px-2 py-2 font-medium">Add or edit</th><th scope="col" className="hidden px-2 py-2 font-medium sm:table-cell">Special</th></tr></thead>
            <tbody className="block sm:table-row-group">{PAGES.map((p) => {
              const own = TICKS.filter((t) => t.page === p);
              const at = (kind: string) => own.find((t) => t.kind === kind);
              const [seeT, editT] = [at('see'), at('edit')];
              return <tr key={p} className="grid grid-cols-[1fr_3rem_5rem] items-center border-b border-line last:border-0 sm:table-row"><th scope="row" className="px-4 py-1 font-medium">{p}</th><td className="px-2">{seeT && box(seeT.key, `${p}: see`)}</td><td className="px-2">{editT && box(editT.key, `${p}: add or edit`)}</td><td className="col-span-3 px-4 sm:px-2"><div className="flex flex-wrap gap-x-4">{own.filter((t) => t.kind === 'special').map((t) => box(t.key, `${p}: ${t.label}`, t.label))}</div></td></tr>;
            })}</tbody>
          </table>
        </div>
        <p className="text-sm text-muted">Settings, Users and Roles always stay with the Admin. Nobody approves a loan or a reversal they entered themselves.</p>
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" type="submit" busy={s.busy}>{role ? 'Save' : 'Add role'}</Button><Button onClick={onClose}>Cancel</Button>
          {role && (removing ? <Button variant="danger" className="sm:ml-auto" busy={remove.busy} onClick={(e) => void remove.submit(e)}>Yes, remove {role.name}</Button> : <Button variant="ghost" className="sm:ml-auto" onClick={() => setRemoving(true)}>Remove role</Button>)}
        </div>
      </form>
    </Dialog>
  );
}
