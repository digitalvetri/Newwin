import { ENTITY_TYPES, type CompanyField, type EntityType } from '@newwin/contracts';
import { counted } from '@newwin/contracts';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { afterScan, api, ApiError, openFile, uploadFile, type List } from '../api';
import { Button, Card, cx, DataTable, Dialog, EmptyState, ErrorState, Field, fieldErrors, fmtDate, FormError, Input, PageHeader, Select, Skeleton, StatusBadge, useLoad, useSubmit } from '../components/ui';
import { openPlace } from '../components/phone-app';
import { WEEKDAYS } from '../components/center-box';
import { NotFilled } from './users';

export interface Branch { id: string; code: string; name: string; city: string | null; district: string | null; address: string | null; phone: string | null; status: string; centers?: number; customers?: number }

export const loadBranches = () => api<List<Branch>>('GET', '/branches?limit=200').then((r) => r.data);
export const loadOpenBranches = () => api<List<Branch>>('GET', '/branches?status=active&limit=200').then((r) => r.data);
const state = (s: string) => <StatusBadge status={s === 'active' ? 'Active' : 'Closed'} tone={s === 'active' ? 'green' : 'grey'} />;

// ---------- Branches (C-09) ----------

export function BranchesPage() {
  const branches = useLoad(loadBranches);
  const [open, setOpen] = useState<Branch | 'new' | null>(null);
  return (
    <>
      <PageHeader title="Branches" crumbs={['Settings']} actions={<Button variant="primary" onClick={() => setOpen('new')}>+ New branch</Button>} />
      {branches.error ? <ErrorState error={branches.error} onRetry={branches.reload} /> : !branches.data ? <Skeleton rows={4} /> : (
        <DataTable
          rows={branches.data} rowKey={(b) => b.id}
          empty={<EmptyState title="No branches yet" action={<Button variant="primary" onClick={() => setOpen('new')}>+ New branch</Button>}>Add the first branch. Customers are registered in a branch.</EmptyState>}
          columns={[
            { key: 'name', label: 'Branch', render: (b) => <Link className="font-medium text-primary hover:underline" to={`/settings/branches/${b.id}`}>{b.name}</Link> },
            { key: 'code', label: 'Code', render: (b) => b.code },
            { key: 'centers', label: 'Centers', align: 'right', render: (b) => b.centers ?? 0 },
            { key: 'customers', label: 'Customers', align: 'right', render: (b) => b.customers ?? 0 },
            { key: 'edit', label: '', render: (b) => <Button variant="ghost" aria-label={`Edit ${b.name}`} onClick={() => setOpen(b)}>Edit</Button> },
            { key: 'status', label: 'Status', render: (b) => state(b.status) },
          ]}
        />
      )}
      {open && <BranchForm branch={open === 'new' ? null : open} onClose={() => setOpen(null)} onDone={() => { setOpen(null); void branches.reload(); }} />}
    </>
  );
}

function BranchForm({ branch, onClose, onDone }: { branch: Branch | null; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ name: branch?.name ?? '', code: branch?.code ?? '', address: branch?.address ?? '', phone: branch?.phone ?? '', city: branch?.city ?? '', district: branch?.district ?? '' });
  const [closing, setClosing] = useState(false);
  const nil = (v: string) => (v.trim() === '' ? null : v);
  const s = useSubmit(() => { const b = { name: f.name, code: f.code, address: nil(f.address), phone: nil(f.phone), city: nil(f.city), district: nil(f.district) }; return branch ? api('PATCH', `/branches/${branch.id}`, b) : api('POST', '/branches', b); }, onDone);
  const turn = useSubmit(() => api('PATCH', `/branches/${branch!.id}`, { status: branch!.status === 'active' ? 'inactive' : 'active' }), onDone);
  const fe = fieldErrors(s.error);
  const on = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <Dialog title={branch ? `Edit ${branch.name}` : 'New branch'} onClose={onClose}>
      <form onSubmit={s.submit} className="grid gap-4 sm:grid-cols-2" noValidate>
        <div className="sm:col-span-2"><FormError error={s.error ?? turn.error} /></div>
        <Field label="Branch name" required error={fe.name}><Input value={f.name} onChange={on('name')} /></Field>
        <Field label="Short code" required error={fe.code} hint="For example CBE"><Input value={f.code} className="uppercase" onChange={on('code')} /></Field>
        <div className="sm:col-span-2"><Field label="Address" error={fe.address}><Input value={f.address} onChange={on('address')} /></Field></div>
        <Field label="City" error={fe.city}><Input value={f.city} onChange={on('city')} /></Field>
        <Field label="District" error={fe.district}><Input value={f.district} onChange={on('district')} /></Field>
        <Field label="Phone" error={fe.phone}><Input inputMode="numeric" value={f.phone} onChange={on('phone')} /></Field>
        {closing && <p className="text-sm sm:col-span-2">{f.name} leaves the lists for new work. Its old records and reports stay.</p>}
        <div className="flex flex-wrap gap-2 sm:col-span-2">
          <Button variant="primary" type="submit" busy={s.busy}>{branch ? 'Save' : 'Add branch'}</Button><Button onClick={onClose}>Cancel</Button>
          {branch && (branch.status !== 'active' ? <Button className="sm:ml-auto" busy={turn.busy} onClick={(e) => void turn.submit(e)}>Open again</Button> : closing ? <Button variant="danger" className="sm:ml-auto" busy={turn.busy} onClick={(e) => void turn.submit(e)}>Yes, close it</Button> : <Button variant="ghost" className="sm:ml-auto" onClick={() => setClosing(true)}>Close branch</Button>)}
        </div>
      </form>
    </Dialog>
  );
}

interface BranchCenter { id: string; code: string; name: string; meeting_weekday: number | null; meeting_time: string | null; status: string; customers: number; center_leader: string | null; executives: { full_name: string }[]; groups: { id: string; group_code: string; name: string; status: string; leader: string | null; members: { customer_id: string; customer_code: string; full_name: string }[] }[] }

export function BranchPage() {
  const { id = '' } = useParams();
  const branch = useLoad(() => api<{ data: Branch }>('GET', `/branches/${id}`).then((r) => r.data), [id]);
  const centers = useLoad(() => api<{ data: BranchCenter[] }>('GET', `/branches/${id}/centers`).then((r) => r.data), [id]);
  const failed = branch.error ?? centers.error;
  if (failed) return <ErrorState error={failed} onRetry={() => { void branch.reload(); void centers.reload(); }} />;
  const b = branch.data;
  if (!b || !centers.data) return <Skeleton />;
  return (
    <>
      <PageHeader title={b.name} crumbs={['Settings', 'Branches']} actions={<Link to="/settings/branches"><Button>Back</Button></Link>}>{[b.code, b.address, b.phone].filter(Boolean).join(' · ')}</PageHeader>
      <h2 className="mb-3">Centers</h2>
      {centers.data.length === 0 ? <EmptyState title="No centers in this branch yet">Centers are made in Sales and appear here at once.</EmptyState> : (
        <div className="grid gap-4">
          {centers.data.map((c) => (
            <Card key={c.id}>
              <div className="flex flex-wrap items-center justify-between gap-2"><h3>{c.name} <span className="text-sm font-normal text-muted">{c.code}</span></h3>{state(c.status)}</div>
              <p className="mt-1 text-sm text-muted">{[c.meeting_weekday ? `${WEEKDAYS[c.meeting_weekday]}${c.meeting_time ? ` ${c.meeting_time.slice(0, 5)}` : ''}` : 'No meeting day', `Center leader: ${c.center_leader ?? 'not chosen yet'}`, `Field Executive: ${c.executives.map((e) => e.full_name).join(', ') || 'not chosen yet'}`, `${c.customers} ${c.customers === 1 ? 'customer' : 'customers'}`].join(' · ')}</p>
              {c.groups.map((g) => (
                <details key={g.id} className="mt-3 rounded-[var(--radius-control)] border border-line px-4 py-2">
                  <summary className="min-h-8 cursor-pointer text-sm font-medium leading-8">{g.name} <span className="text-muted">{g.group_code} · {counted(g.members.length, 'member')} · Leader: {g.leader ?? 'not chosen yet'}</span></summary>
                  <ul className="mt-1 grid gap-1 pb-2 text-sm sm:grid-cols-2">{g.members.map((m) => <li key={m.customer_id}><Link className="text-primary hover:underline" to={`/customers/${m.customer_id}`}>{m.full_name}</Link> <span className="text-muted">{m.customer_code}</span></li>)}</ul>
                </details>
              ))}
              {c.groups.length === 0 && <p className="mt-3 text-sm text-muted">No groups yet.</p>}
            </Card>
          ))}
        </div>
      )}
    </>
  );
}

// ---------- Company details (C-10) ----------

type Company = Record<CompanyField, string | null> & { display_name: string; reminders: { name: string; valid_until: string; days_left: number }[] };
type Kind = 'text' | 'date' | 'type' | 'file' | 'picture' | 'long';
const SECTIONS: { title: string; fields: [CompanyField, string, Kind?, boolean?][] }[] = [
  { title: 'Company', fields: [['display_name', 'Display name', 'text', true], ['legal_name', 'Legal name', 'text', true], ['entity_type', 'Entity type', 'type', true], ['registration_no', 'CIN or registration number'], ['registered_on', 'Date of registration', 'date']] },
  { title: 'Licences', fields: [['rbi_registration_no', 'RBI registration number'], ['rbi_registered_on', 'RBI registration date', 'date'], ['rbi_file_id', 'RBI certificate', 'file'], ['tn_mle_registration_no', 'TN money-lending licence number'], ['tn_mle_registered_on', 'TN licence date', 'date'], ['tn_mle_valid_until', 'TN licence valid till', 'date'], ['tn_mle_file_id', 'TN licence file', 'file'], ['other_licence_name', 'Other licence'], ['other_licence_no', 'Other licence number'], ['other_licence_valid_until', 'Other licence valid till', 'date'], ['other_licence_file_id', 'Other licence file', 'file']] },
  { title: 'Contact', fields: [['registered_address', 'Registered address', 'long', true], ['office_address', 'Office address', 'long'], ['phone', 'Phone', 'text', true], ['whatsapp', 'WhatsApp'], ['email', 'Email'], ['website', 'Website']] },
  { title: 'Complaints', fields: [['grievance_name', 'Grievance officer', 'text', true], ['grievance_phone', 'Grievance phone', 'text', true], ['grievance_email', 'Grievance email']] },
  { title: 'Tax', fields: [['gst_no', 'GST number'], ['pan_no', 'Company PAN']] },
  { title: 'On receipts', fields: [['logo_file_id', 'Logo', 'picture'], ['receipt_note', 'Line at the bottom of receipts', 'long'], ['payment_qr_file_id', 'Payment QR', 'picture']] },
];
const ALL = SECTIONS.flatMap((s) => s.fields);

/** A stored picture or paper of the company. */
function StoredFile({ id, picture, label }: { id: string; picture: boolean; label: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  useEffect(() => {
    if (!picture) return;
    let made: string | null = null;
    let gone = false;
    setUrl(null);
    afterScan(() => openFile(id, 'Company details')).then((u) => { made = u; if (gone) URL.revokeObjectURL(u); else setUrl(u); }, (e: ApiError) => { if (!gone) setError(e); });
    return () => { gone = true; if (made) URL.revokeObjectURL(made); };
  }, [id, picture]);
  const open = async () => { const place = openPlace(); try { place.show(await openFile(id, 'Company details'), label); } catch (e) { place.close(); setError(e as ApiError); } };
  if (error) return <span className="text-sm text-danger">{error.message}</span>;
  if (picture) return url ? <img src={url} alt={label} className="max-h-28 max-w-40 rounded border border-line bg-surface object-contain p-1" /> : <span className="text-sm text-muted">Opening…</span>;
  return <button type="button" onClick={() => void open()} className="min-h-11 font-medium text-primary underline">Open the file</button>;
}

function FileField({ label, picture, value, onChange, error }: { label: string; picture: boolean; value: string | null; onChange: (id: string | null) => void; error?: string }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<ApiError | null>(null);
  const pick = async (f: File | undefined) => {
    if (!f) return;
    setBusy(true);
    setFailed(null);
    try { onChange(await uploadFile(f, f.name, 'general')); } catch (e) { setFailed(e as ApiError); } finally { setBusy(false); }
  };
  return (
    <div className="text-sm">
      <p className="mb-1 font-medium">{label}</p>
      {value && <StoredFile id={value} picture={picture} label={label} />}
      <div className="mt-1 flex flex-wrap items-center gap-2">
        <label className="inline-flex min-h-11 cursor-pointer items-center rounded-[var(--radius-control)] border border-line px-4 font-semibold focus-within:outline-2 focus-within:outline-primary hover:border-primary">{busy ? 'Uploading…' : value ? 'Change' : 'Choose a file'}<input type="file" className="sr-only" disabled={busy} accept={picture ? 'image/jpeg,image/png' : 'application/pdf,image/jpeg,image/png'} onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ''; }} aria-label={label} /></label>
        {value && <Button variant="ghost" onClick={() => onChange(null)}>Remove</Button>}
      </div>
      {(failed || error) && <p role="alert" data-label={error} data-name={label} className="mt-1 text-xs text-danger">{failed?.message ?? error}</p>}
    </div>
  );
}

export function CompanyPage() {
  const c = useLoad(() => api<{ data: Company }>('GET', '/company').then((r) => r.data));
  const [editing, setEditing] = useState(false);
  if (c.error) return <ErrorState error={c.error} onRetry={c.reload} />;
  const d = c.data;
  if (!d) return <Skeleton />;
  const shown = (k: CompanyField, label: string, kind?: Kind): ReactNode => {
    const v = d[k];
    if (!v) return <NotFilled />;
    if (kind === 'date') return fmtDate(v);
    if (kind === 'type') return ENTITY_TYPES[v as EntityType];
    if (kind === 'file' || kind === 'picture') return <StoredFile id={v} picture={kind === 'picture'} label={label} />;
    return <span className="whitespace-pre-line break-words">{v}</span>;
  };
  return (
    <>
      <PageHeader title="Company details" crumbs={['Settings']} actions={!editing && <Button variant="primary" onClick={() => setEditing(true)}>Edit</Button>}>These details are printed on receipts, forms, statements and reports. Papers already made keep what they were printed with.</PageHeader>
      {d.reminders.map((r) => <p key={r.name} role="status" className={cx('mb-4 rounded-card border p-3 text-sm font-medium', r.days_left <= 7 ? 'border-danger/40 text-danger' : 'border-warning/40 text-warning')}>{r.name}: {r.days_left < 0 ? `ended on ${fmtDate(r.valid_until)}` : `valid till ${fmtDate(r.valid_until)}, ${r.days_left} ${r.days_left === 1 ? 'day' : 'days'} left`}. Renew it and change the date here.</p>)}
      {editing ? <CompanyForm c={d} onCancel={() => setEditing(false)} onDone={() => { setEditing(false); void c.reload(); }} /> : (
        <div className="grid gap-4">{SECTIONS.map((s) => <Card key={s.title}><h2 className="mb-3">{s.title}</h2><dl className="grid gap-x-6 gap-y-3 text-sm md:grid-cols-[260px_1fr]">{s.fields.map(([k, l, kind]) => <div key={k} className="contents"><dt className="text-muted">{l}</dt><dd>{shown(k, l, kind)}</dd></div>)}</dl></Card>)}</div>
      )}
    </>
  );
}

function CompanyForm({ c, onCancel, onDone }: { c: Company; onCancel: () => void; onDone: () => void }) {
  const [f, setF] = useState<Record<string, string | null>>(() => Object.fromEntries(ALL.map(([k]) => [k, c[k] ?? null])));
  const s = useSubmit(() => afterScan(() => api('PUT', '/company', { ...Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v === '' ? null : v])), ...Object.fromEntries(ALL.filter((x) => x[3]).map(([k]) => [k, f[k] ?? ''])) })), onDone);
  const fe = fieldErrors(s.error);
  useEffect(() => { if (s.error) window.scrollTo({ top: 0 }); }, [s.error]);
  return (
    <form onSubmit={s.submit} className="grid gap-4" noValidate>
      <FormError error={s.error} />
      {SECTIONS.map((sec) => (
        <Card key={sec.title}>
          <h2 className="mb-3">{sec.title}</h2>
          <div className="grid gap-4 md:grid-cols-2">
            {sec.fields.map(([k, label, kind = 'text', required]) => {
              const set = (v: string | null) => setF((x) => ({ ...x, [k]: v }));
              if (kind === 'file' || kind === 'picture') return <FileField key={k} label={label} picture={kind === 'picture'} value={f[k] ?? null} onChange={set} error={fe[k]} />;
              return (
                <Field key={k} label={label} required={required} error={fe[k]}>
                  {kind === 'type' ? <Select value={f[k] ?? ''} onChange={(e) => set(e.target.value)}><option value="">Choose</option>{Object.entries(ENTITY_TYPES).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select> : <Input type={kind === 'date' ? 'date' : 'text'} value={f[k] ?? ''} onChange={(e) => set(e.target.value)} />}
                </Field>
              );
            })}
          </div>
        </Card>
      ))}
      <div className="sticky bottom-[calc(3.5rem+var(--safe-bottom))] flex gap-2 border-t border-line bg-bg py-3 md:bottom-0"><Button variant="primary" type="submit" busy={s.busy}>Save</Button><Button onClick={onCancel}>Cancel</Button></div>
    </form>
  );
}
