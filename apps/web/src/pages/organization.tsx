import { useState, type FormEvent } from 'react';
import { api, ApiError, type List } from '../api';
import { Button, Card, DataTable, EmptyState, ErrorState, Field, fieldErrors, FormError, Input, PageHeader, Select, Skeleton, StatusBadge, UnconfirmedBadge, useLoad } from '../components/ui';
import { useSession } from '../session';

export interface Branch { id: string; organization_id: string; code: string; name: string; city: string; district: string | null; status: string }
export interface Center { id: string; branch_id: string; code: string; name: string; meeting_place: string | null; meeting_weekday: number | null; meeting_time: string | null; status: string }
const WEEKDAYS = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

export const loadBranches = () => api<List<Branch>>('GET', '/branches?limit=200').then((r) => r.data);

export function BranchesPage() {
  const { can } = useSession();
  const branches = useLoad(loadBranches);
  const centers = useLoad(() => api<List<Center>>('GET', '/centers?limit=200').then((r) => r.data));
  const orgs = useLoad(() => (can('settings.manage') ? api<{ data: { id: string }[] }>('GET', '/organizations').then((r) => r.data) : Promise.resolve([])));
  const [adding, setAdding] = useState<'branch' | 'center' | null>(null);
  const [editingBranch, setEditingBranch] = useState<Branch | null>(null);
  const [editingCenter, setEditingCenter] = useState<Center | null>(null);
  const manage = can('branch.manage');
  const branchName = (id: string) => branches.data?.find((b) => b.id === id)?.name ?? '—';
  const busy = adding || editingBranch || editingCenter;

  return (
    <>
      <PageHeader title="Branches and centers" crumbs={['Settings']} actions={manage && !busy ? <Button variant="primary" onClick={() => setAdding('branch')}>Add branch</Button> : undefined} />
      {adding === 'branch' && <BranchForm orgId={orgs.data?.[0]?.id} onDone={() => { setAdding(null); void branches.reload(); }} />}
      {adding === 'center' && branches.data && <CenterForm branches={branches.data} onDone={() => { setAdding(null); void centers.reload(); }} />}
      {editingBranch && <BranchEditForm branch={editingBranch} onDone={() => { setEditingBranch(null); void branches.reload(); }} />}
      {editingCenter && branches.data && <CenterEditForm center={editingCenter} branches={branches.data} onDone={() => { setEditingCenter(null); void centers.reload(); }} />}

      <h2 className="mb-3 mt-2 text-base font-semibold">Branches</h2>
      {branches.loading ? <Skeleton rows={3} /> : branches.error ? <ErrorState error={branches.error} onRetry={branches.reload} /> : (
        <DataTable
          rows={branches.data ?? []}
          rowKey={(b) => b.id}
          empty={<EmptyState title="No branches yet">Add the first branch to start adding centers and agents.</EmptyState>}
          columns={[
            { key: 'code', label: 'Code', render: (b) => <span className="font-mono">{b.code}</span> },
            { key: 'name', label: 'Name', render: (b) => b.name },
            { key: 'city', label: 'City', render: (b) => b.city },
            { key: 'status', label: 'Status', render: (b) => <StatusBadge status={b.status} /> },
            ...(manage ? [
              { key: 'edit', label: '', render: (b: Branch) => <Button variant="ghost" onClick={() => setEditingBranch(b)}>Edit</Button> },
              { key: 'deact', label: '', render: (b: Branch) => b.status === 'active' ? (
                <Button variant="danger" onClick={async () => {
                  if (!confirm(`Deactivate branch "${b.name}"? It will hide from new assignments but existing data stays.`)) return;
                  try { await api('PATCH', `/branches/${b.id}`, { status: 'inactive' }); void branches.reload(); }
                  catch (e) { alert((e as Error).message); }
                }}>Deactivate</Button>
              ) : (
                <Button variant="ghost" onClick={async () => {
                  try { await api('PATCH', `/branches/${b.id}`, { status: 'active' }); void branches.reload(); }
                  catch (e) { alert((e as Error).message); }
                }}>Reactivate</Button>
              ) },
            ] : []),
          ]}
        />
      )}

      <div className="mb-3 mt-8 flex items-center justify-between">
        <h2 className="text-base font-semibold">Centers</h2>
        {manage && !busy && <Button onClick={() => setAdding('center')}>Add center</Button>}
      </div>
      {centers.loading ? <Skeleton rows={3} /> : centers.error ? <ErrorState error={centers.error} onRetry={centers.reload} /> : (
        <DataTable
          rows={centers.data ?? []}
          rowKey={(c) => c.id}
          empty={<EmptyState title="No centers yet">Centers are the meeting places where groups gather. Add one under a branch.</EmptyState>}
          columns={[
            { key: 'code', label: 'Code', render: (c) => <span className="font-mono">{c.code}</span> },
            { key: 'name', label: 'Name', render: (c) => c.name },
            { key: 'branch', label: 'Branch', render: (c) => branchName(c.branch_id) },
            { key: 'meet', label: 'Meets', render: (c) => (c.meeting_weekday ? `${WEEKDAYS[c.meeting_weekday]}${c.meeting_time ? ` ${c.meeting_time.slice(0, 5)}` : ''}` : '—') },
            { key: 'status', label: 'Status', render: (c) => <StatusBadge status={c.status} /> },
            ...(manage ? [
              { key: 'edit', label: '', render: (c: Center) => <Button variant="ghost" onClick={() => setEditingCenter(c)}>Edit</Button> },
              { key: 'deact', label: '', render: (c: Center) => c.status === 'active' ? (
                <Button variant="danger" onClick={async () => {
                  if (!confirm(`Deactivate center "${c.name}"?`)) return;
                  try { await api('PATCH', `/centers/${c.id}`, { status: 'inactive' }); void centers.reload(); }
                  catch (e) { alert((e as Error).message); }
                }}>Deactivate</Button>
              ) : (
                <Button variant="ghost" onClick={async () => {
                  try { await api('PATCH', `/centers/${c.id}`, { status: 'active' }); void centers.reload(); }
                  catch (e) { alert((e as Error).message); }
                }}>Reactivate</Button>
              ) },
            ] : []),
          ]}
        />
      )}
    </>
  );
}

export function useSubmit(send: () => Promise<unknown>, onDone: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await send();
      onDone();
    } catch (err) {
      setError(err as ApiError);
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, submit };
}

function BranchForm({ orgId, onDone }: { orgId?: string; onDone: () => void }) {
  const [f, setF] = useState({ code: '', name: '', city: '', district: '' });
  const s = useSubmit(() => api('POST', '/branches', { organization_id: orgId, code: f.code.trim().toUpperCase(), name: f.name, city: f.city, ...(f.district ? { district: f.district } : {}) }), onDone);
  const fe = fieldErrors(s.error);
  return (
    <Card className="mb-6">
      <form onSubmit={s.submit} className="grid gap-4 md:grid-cols-2" noValidate>
        <div className="md:col-span-2"><FormError error={s.error} /></div>
        <Field label="Branch code" required error={fe.code} hint="For example BR-03"><Input value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} /></Field>
        <Field label="Name" required error={fe.name}><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="City" required error={fe.city}><Input value={f.city} onChange={(e) => setF({ ...f, city: e.target.value })} /></Field>
        <Field label="District" error={fe.district}><Input value={f.district} onChange={(e) => setF({ ...f, district: e.target.value })} /></Field>
        <div className="flex gap-2 md:col-span-2">
          <Button variant="primary" type="submit" busy={s.busy}>Add branch</Button>
          <Button type="button" onClick={onDone}>Cancel</Button>
        </div>
      </form>
    </Card>
  );
}

function BranchEditForm({ branch, onDone }: { branch: Branch; onDone: () => void }) {
  const [f, setF] = useState({ name: branch.name, city: branch.city, district: branch.district ?? '' });
  const s = useSubmit(
    () => api('PATCH', `/branches/${branch.id}`, {
      ...(f.name !== branch.name ? { name: f.name } : {}),
      ...(f.city !== branch.city ? { city: f.city } : {}),
      ...(f.district !== (branch.district ?? '') ? { district: f.district === '' ? null : f.district } : {}),
    }),
    onDone,
  );
  const fe = fieldErrors(s.error);
  return (
    <Card className="mb-6">
      <form onSubmit={s.submit} className="grid gap-4 md:grid-cols-2" noValidate>
        <div className="md:col-span-2"><FormError error={s.error} /></div>
        <Field label="Name" required error={fe.name}><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus /></Field>
        <Field label="City" required error={fe.city}><Input value={f.city} onChange={(e) => setF({ ...f, city: e.target.value })} /></Field>
        <Field label="District" error={fe.district}><Input value={f.district} onChange={(e) => setF({ ...f, district: e.target.value })} /></Field>
        <div className="flex gap-2 md:col-span-2">
          <Button variant="primary" type="submit" busy={s.busy}>Save</Button>
          <Button type="button" onClick={onDone}>Cancel</Button>
        </div>
      </form>
    </Card>
  );
}

function CenterEditForm({ center, branches, onDone }: { center: Center; branches: Branch[]; onDone: () => void }) {
  const [f, setF] = useState({ name: center.name, meeting_place: center.meeting_place ?? '', meeting_weekday: center.meeting_weekday ? String(center.meeting_weekday) : '', meeting_time: center.meeting_time ? center.meeting_time.slice(0, 5) : '' });
  const branchName = branches.find((b) => b.id === center.branch_id)?.name ?? center.branch_id;
  const s = useSubmit(
    () => api('PATCH', `/centers/${center.id}`, {
      ...(f.name !== center.name ? { name: f.name } : {}),
      ...(f.meeting_place !== (center.meeting_place ?? '') ? { meeting_place: f.meeting_place === '' ? null : f.meeting_place } : {}),
      ...(f.meeting_weekday !== (center.meeting_weekday ? String(center.meeting_weekday) : '') ? { meeting_weekday: f.meeting_weekday === '' ? null : Number(f.meeting_weekday) } : {}),
      ...(f.meeting_time !== (center.meeting_time ? center.meeting_time.slice(0, 5) : '') ? { meeting_time: f.meeting_time === '' ? null : f.meeting_time } : {}),
    }),
    onDone,
  );
  const fe = fieldErrors(s.error);
  return (
    <Card className="mb-6">
      <form onSubmit={s.submit} className="grid gap-4 md:grid-cols-2" noValidate>
        <div className="md:col-span-2"><FormError error={s.error} /></div>
        <Field label="Branch"><Input value={branchName} disabled /></Field>
        <Field label="Name" required error={fe.name}><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus /></Field>
        <Field label="Meeting place" error={fe.meeting_place}><Input value={f.meeting_place} onChange={(e) => setF({ ...f, meeting_place: e.target.value })} /></Field>
        <Field label="Meeting day" error={fe.meeting_weekday}>
          <Select value={f.meeting_weekday} onChange={(e) => setF({ ...f, meeting_weekday: e.target.value })}>
            <option value="">Not set</option>
            {WEEKDAYS.slice(1).map((d, i) => <option key={d} value={i + 1}>{d}</option>)}
          </Select>
        </Field>
        <Field label="Meeting time" error={fe.meeting_time}><Input type="time" value={f.meeting_time} onChange={(e) => setF({ ...f, meeting_time: e.target.value })} /></Field>
        <div className="flex gap-2 md:col-span-2">
          <Button variant="primary" type="submit" busy={s.busy}>Save</Button>
          <Button type="button" onClick={onDone}>Cancel</Button>
        </div>
      </form>
    </Card>
  );
}

function CenterForm({ branches, onDone }: { branches: Branch[]; onDone: () => void }) {
  const [f, setF] = useState({ branch_id: branches[0]?.id ?? '', code: '', name: '', meeting_place: '', meeting_weekday: '', meeting_time: '' });
  const s = useSubmit(
    () =>
      api('POST', '/centers', {
        branch_id: f.branch_id,
        code: f.code.trim().toUpperCase(),
        name: f.name,
        ...(f.meeting_place ? { meeting_place: f.meeting_place } : {}),
        ...(f.meeting_weekday ? { meeting_weekday: Number(f.meeting_weekday) } : {}),
        ...(f.meeting_time ? { meeting_time: f.meeting_time } : {}),
      }),
    onDone,
  );
  const fe = fieldErrors(s.error);
  return (
    <Card className="mb-6">
      <form onSubmit={s.submit} className="grid gap-4 md:grid-cols-2" noValidate>
        <div className="md:col-span-2"><FormError error={s.error} /></div>
        <Field label="Branch" required error={fe.branch_id}>
          <Select value={f.branch_id} onChange={(e) => setF({ ...f, branch_id: e.target.value })}>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.code} · {b.name}</option>)}
          </Select>
        </Field>
        <Field label="Center code" required error={fe.code}><Input value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} /></Field>
        <Field label="Name" required error={fe.name}><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Meeting place" error={fe.meeting_place}><Input value={f.meeting_place} onChange={(e) => setF({ ...f, meeting_place: e.target.value })} /></Field>
        <Field label="Meeting day" error={fe.meeting_weekday}>
          <Select value={f.meeting_weekday} onChange={(e) => setF({ ...f, meeting_weekday: e.target.value })}>
            <option value="">Not set</option>
            {WEEKDAYS.slice(1).map((d, i) => <option key={d} value={i + 1}>{d}</option>)}
          </Select>
        </Field>
        <Field label="Meeting time" error={fe.meeting_time}><Input type="time" value={f.meeting_time} onChange={(e) => setF({ ...f, meeting_time: e.target.value })} /></Field>
        <div className="flex gap-2 md:col-span-2">
          <Button variant="primary" type="submit" busy={s.busy}>Add center</Button>
          <Button type="button" onClick={onDone}>Cancel</Button>
        </div>
      </form>
    </Card>
  );
}

interface Org { id: string; legal_name: string; display_name: string; entity_type: string; is_lender: boolean | null; rbi_registration_no: string | null; tn_mle_registration_no: string | null }

export function OrganizationPage() {
  const orgs = useLoad(() => api<{ data: Org[] }>('GET', '/organizations').then((r) => r.data));
  const o = orgs.data?.[0];
  return (
    <>
      <PageHeader title="Organization" crumbs={['Settings']}>Legal details come from the company. Until they are confirmed the CRM treats them as unconfirmed (Q-01, Q-03).</PageHeader>
      {orgs.loading ? <Skeleton rows={4} /> : orgs.error ? <ErrorState error={orgs.error} onRetry={orgs.reload} /> : !o ? <EmptyState title="No organization row">Run the database seed.</EmptyState> : (
        <Card>
          <dl className="grid gap-x-6 gap-y-3 text-sm md:grid-cols-[200px_1fr]">
            <dt className="text-muted">Display name</dt><dd>{o.display_name}</dd>
            <dt className="text-muted">Legal name</dt><dd>{o.legal_name === 'TBD' ? <UnconfirmedBadge questionRef="Q-01" /> : o.legal_name}</dd>
            <dt className="text-muted">Entity type</dt><dd>{o.entity_type === 'unconfirmed' ? <UnconfirmedBadge questionRef="Q-03" /> : o.entity_type}</dd>
            <dt className="text-muted">RBI registration</dt><dd>{o.rbi_registration_no ?? '—'}</dd>
            <dt className="text-muted">TN money-lending registration</dt><dd>{o.tn_mle_registration_no ?? '—'}</dd>
          </dl>
        </Card>
      )}
    </>
  );
}

export function HolidaysPage() {
  const [year, setYear] = useState(new Date().getFullYear() + (new Date().getMonth() === 11 ? 1 : 0));
  const list = useLoad(() => api<{ data: { id: string; holiday_date: string; name: string }[] }>('GET', `/holidays/${year}`).then((r) => r.data), [year]);
  const [date, setDate] = useState('');
  const [name, setName] = useState('');
  const s = useSubmit(
    () => api('PUT', `/holidays/${year}`, { branch_id: null, dates: [...(list.data ?? []).map((d) => ({ date: d.holiday_date, name: d.name })), { date, name }] }),
    () => { setDate(''); setName(''); void list.reload(); },
  );
  return (
    <>
      <PageHeader title="Holidays" crumbs={['Settings']}>Company-wide holidays for {year}. Changes apply to schedules made after the change.</PageHeader>
      <div className="mb-4 flex items-center gap-2">
        <Button onClick={() => setYear(year - 1)} aria-label="Previous year">‹</Button>
        <span className="min-w-16 text-center font-semibold tabular">{year}</span>
        <Button onClick={() => setYear(year + 1)} aria-label="Next year">›</Button>
      </div>
      <Card className="mb-6">
        <form onSubmit={s.submit} className="grid items-end gap-4 md:grid-cols-[1fr_2fr_auto]" noValidate>
          <div className="md:col-span-3"><FormError error={s.error} /></div>
          <Field label="Date" required><Input type="date" min={`${year}-01-01`} max={`${year}-12-31`} value={date} onChange={(e) => setDate(e.target.value)} /></Field>
          <Field label="Name" required><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <Button variant="primary" type="submit" busy={s.busy}>Add holiday</Button>
        </form>
      </Card>
      {list.loading ? <Skeleton rows={3} /> : list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : (
        <DataTable
          rows={list.data ?? []}
          rowKey={(d) => d.id}
          empty={<EmptyState title={`No holidays for ${year}`}>Add the dates the company confirms for this year.</EmptyState>}
          columns={[
            { key: 'date', label: 'Date', render: (d) => new Date(`${d.holiday_date}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' }) },
            { key: 'name', label: 'Name', render: (d) => d.name },
          ]}
        />
      )}
    </>
  );
}
