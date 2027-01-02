import { useState } from 'react';
import { afterScan, api, ApiError } from '../api';
import { InstallCard } from '../components/phone-app';
import { PhotoPicker } from '../components/photo-crop';
import { Avatar, Button, Card, DataTable, Dialog, EmptyState, ErrorState, Field, fieldErrors, fmtDate, fmtDateTime, FormError, Input, PageHeader, Skeleton, StatusBadge, useLoad, useSubmit } from '../components/ui';
import { useSession } from '../session';
import { OwnPaySlips } from './salary';
import { changedOf, DetailFields, detailsForm, NotFilled, type Details } from './users';

interface Me extends Details { id: string; full_name: string; staff_code: string; phone: string; email: string | null; role_name: string; photo_file_id: string | null }
/** "Chrome on Windows" from what the browser says about itself. */
const deviceName = (ua: string | null) => {
  const has = (list: [string, string][]) => list.find(([k]) => ua?.includes(k))?.[1];
  const browser = has([['Edg/', 'Edge'], ['OPR/', 'Opera'], ['SamsungBrowser', 'Samsung Internet'], ['Firefox', 'Firefox'], ['Chrome', 'Chrome'], ['Safari', 'Safari']]) ?? 'Browser';
  const on = has([['iPhone', 'iPhone'], ['iPad', 'iPad'], ['Android', 'Android'], ['Windows', 'Windows'], ['Mac OS', 'Mac'], ['Linux', 'Linux']]);
  return on ? `${browser} on ${on}` : browser;
};
interface SessionRow { id: string; last_seen_at: string; ip_address: string | null; device_label: string | null; current: boolean }

/** Each person keeps their own details up to date (C-16). */
export function ProfilePage() {
  const { refresh, session } = useSession();
  const me = useLoad(() => api<{ data: Me }>('GET', '/users/me').then((r) => r.data));
  const [editing, setEditing] = useState(false);
  const [password, setPassword] = useState(false);
  const [said, setSaid] = useState('');
  const [error, setError] = useState<ApiError | null>(null);
  const u = me.data;
  if (me.error) return <ErrorState error={me.error} onRetry={me.reload} />;
  if (!u) return <Skeleton />;
  const reload = async () => { await me.reload(); await refresh(); };
  const photo = async (photo_file_id: string | null) => { await afterScan(() => api('PATCH', '/users/me', { photo_file_id })); await reload(); };
  const rows: [string, React.ReactNode][] = [
    ['Mobile (your login)', <>{u.phone.slice(0, 5)} {u.phone.slice(5)}<span className="block text-xs text-muted">Only the Admin can change it, under Settings, Users.</span></>], ['Email', u.email], ['Address', u.address], ['Date of birth', u.date_of_birth && fmtDate(u.date_of_birth)],
    ['Emergency contact', u.emergency_contact_name || u.emergency_contact_phone ? [u.emergency_contact_name, u.emergency_contact_phone].filter(Boolean).join(', ') : null], ['Joining date', u.joining_date && fmtDate(u.joining_date)],
  ];
  return (
    <>
      <PageHeader title="My profile" actions={!editing && <Button variant="primary" onClick={() => { setSaid(''); setEditing(true); }}>Edit</Button>} />
      {said && <p role="status" className="mb-4 text-sm font-medium text-success">{said}</p>}
      <Card className="mb-6">
        <div className="mb-6 flex flex-wrap items-center gap-4">
          <Avatar id={u.id} name={u.full_name} photo={u.photo_file_id} size={88} />
          <div className="mr-auto"><p className="text-lg font-semibold">{u.full_name}</p><p className="text-sm text-muted">{session?.role_name ?? u.role_name}, {u.staff_code}{session?.cover_until && `, until ${fmtDate(session.cover_until)}`}</p></div>
          <PhotoPicker onSaved={photo} />
          {u.photo_file_id && <Button variant="ghost" onClick={() => { setError(null); void photo(null).catch((e) => setError(e as ApiError)); }}>Remove photo</Button>}
        </div>
        <FormError error={error} />
        {editing ? <EditMe me={u} onCancel={() => setEditing(false)} onDone={() => { setEditing(false); setSaid('Saved.'); void reload(); }} /> : (
          <dl className="grid gap-x-6 gap-y-3 text-sm md:grid-cols-[200px_1fr]">{rows.map(([k, v]) => <div key={k} className="contents"><dt className="text-muted">{k}</dt><dd>{v || <NotFilled />}</dd></div>)}</dl>
        )}
      </Card>
      <InstallCard />
      <OwnPaySlips />
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3"><h2>Where you are signed in</h2><Button onClick={() => { setSaid(''); setPassword(true); }}>Change password</Button></div>
      <Devices />
      {password && <PasswordBox onClose={() => setPassword(false)} onDone={() => { setPassword(false); setSaid('Password changed. Your other devices were signed out.'); }} />}
    </>
  );
}

function EditMe({ me, onDone, onCancel }: { me: Me; onDone: () => void; onCancel: () => void }) {
  const start = detailsForm(me);
  const [f, setF] = useState(start);
  const s = useSubmit(async () => { const body = changedOf(start, f); if (Object.keys(body).length) await api('PATCH', '/users/me', body); }, onDone);
  return (
    <form onSubmit={s.submit} className="grid gap-4 md:grid-cols-2" noValidate>
      <div className="md:col-span-2"><FormError error={s.error} /></div>
      <DetailFields f={f} set={(v) => setF({ ...f, ...v })} errors={fieldErrors(s.error)} />
      <div className="flex gap-2 md:col-span-2"><Button variant="primary" type="submit" busy={s.busy}>Save</Button><Button onClick={onCancel}>Cancel</Button></div>
    </form>
  );
}

function PasswordBox({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const s = useSubmit(() => api('POST', '/auth/password/change', { current_password: cur, new_password: next }), onDone);
  const fe = fieldErrors(s.error);
  return (
    <Dialog title="Change password" onClose={onClose}>
      <form onSubmit={s.submit} className="grid gap-4" noValidate>
        <FormError error={s.error} />
        <Field label="Current password" required error={fe.current_password}><Input type="password" autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} /></Field>
        <Field label="New password" required error={fe.new_password} hint="At least 12 characters. A short sentence is easy to remember."><Input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} /></Field>
        <p className="text-sm text-muted">Your other devices are signed out.</p>
        <div className="flex gap-2"><Button variant="primary" type="submit" busy={s.busy}>Change password</Button><Button onClick={onClose}>Cancel</Button></div>
      </form>
    </Dialog>
  );
}

function Devices() {
  const list = useLoad(() => api<{ data: SessionRow[] }>('GET', '/auth/sessions').then((r) => r.data));
  const [error, setError] = useState<ApiError | null>(null);
  const out = async (id: string) => {
    setError(null);
    try { await api('DELETE', `/auth/sessions/${id}`); } catch (e) { setError(e as ApiError); }
    await list.reload();
  };
  if (list.error) return <ErrorState error={list.error} onRetry={list.reload} />;
  if (!list.data) return <Skeleton rows={2} />;
  return (
    <>
      <FormError error={error} />
      <DataTable
        rows={list.data} rowKey={(s) => s.id} empty={<EmptyState title="No other device" />}
        columns={[
          { key: 'dev', label: 'Device', render: (s) => <>{deviceName(s.device_label)} {s.current && <StatusBadge status="this device" tone="green" />}</> },
          { key: 'ip', label: 'Address', render: (s) => s.ip_address ?? '—' },
          { key: 'seen', label: 'Last used', render: (s) => fmtDateTime(s.last_seen_at) },
          { key: 'x', label: '', render: (s) => (s.current ? null : <Button variant="ghost" onClick={() => void out(s.id)}>Sign out</Button>) },
        ]}
      />
    </>
  );
}
