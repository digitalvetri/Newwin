import { counted, howLong, payWay, PRODUCT_TYPES, rupees, STAGES, type ProductType, type Stage } from '@newwin/contracts';
import { ApplicationForms } from '../components/customer-forms';
import { useState, type ReactNode } from 'react';
import { Link, Navigate, NavLink, useParams, useSearchParams } from 'react-router';
import { api, type ApiError, type List } from '../api';
import { CenterBox, directions, loadCenters, meets, type Center } from '../components/center-box';
import { CheckStatus } from '../components/check-status';
import { istToday, toApiError } from '../components/loan-ui';
import { Mobile } from '../components/mobile';
import { PhotoField } from '../components/photo-field';
import { Button, Card, cx, DataTable, Dialog, EmptyState, ErrorState, Field, fieldErrors, fmtDate, fmtDateTime, FormError, Input, PageHeader, Select, sentence, Skeleton, StatusBadge, useLoad, useSubmit } from '../components/ui';
import { useSession } from '../session';
import { loadOpenBranches } from './organization';
import { loadUnfinished, UnfinishedList } from './sale-form';

const TONE: Record<Stage, 'grey' | 'blue' | 'green' | 'amber' | 'red'> = { unfinished: 'grey', sent_back: 'red', cgt_planned: 'blue', grt: 'blue', checks: 'amber', approval: 'amber', payout: 'amber', running: 'green', rejected: 'red', closed: 'grey' };
export const StageBadge = ({ stage }: { stage: Stage }) => <StatusBadge status={STAGES[stage]} tone={TONE[stage]} />;
export const Leader = ({ name, mobile }: { name: string; mobile: string }) => <span className="inline-flex flex-wrap items-center gap-x-2"><span>{name}</span><Mobile n={mobile} className="text-sm text-primary" /></span>;
export const Directions = ({ lat, lng, label = 'Directions' }: { lat: string | number; lng: string | number; label?: string }) => <a className="inline-flex min-h-11 items-center font-medium text-primary underline md:min-h-0" href={directions(lat, lng)} target="_blank" rel="noreferrer">{label}</a>;

// ---------- Sales ----------

interface AppRow { id: string; application_no: string; loan_type: ProductType; requested_total: string; stage: Stage; who_acts: string; updated_at: string; group_name: string | null; group_code: string | null; first_borrower: string | null; members: number; product_name: string }
/** The words of the old tabs, in links from before. */
const OLD_TAB: Record<string, Stage> = { returned: 'sent_back', pending: 'checks', ready: 'approval', review: 'approval' };

export function SalesPage() {
  const { can, session } = useSession();
  const [params, setParams] = useSearchParams();
  const asked = params.get('stage') ?? OLD_TAB[params.get('tab') ?? ''] ?? '';
  const stage = asked in STAGES ? asked : '';
  const q = params.get('q') ?? '';
  // From the customer page: the loan is for this person, only its kind is still to be chosen.
  const customer = params.get('customer');
  const [text, setText] = useState(q);
  const list = useLoad(() => api<List<AppRow>>('GET', `/applications?limit=100${stage ? `&stage=${stage}` : ''}${q ? `&q=${encodeURIComponent(q)}` : ''}`), [stage, q]);
  const open = useLoad(loadUnfinished);
  const set = (k: string, v: string) => { const n = new URLSearchParams(params); n.delete('tab'); if (v) n.set(k, v); else n.delete(k); setParams(n, { replace: true }); };
  return (
    <>
      <PageHeader title={session?.sees_all === false ? 'My sales' : 'Sales'} crumbs={['Sales']} />
      <SalesTabs />
      {can('application.write') && (
        <section aria-label="New loan" className="mb-6 grid gap-3 sm:grid-cols-3">
          <h2 className="sm:col-span-3">{customer ? 'Which loan is it?' : 'New loan'}</h2>
          {([['group', 'Five people or more, one center'], ['individual', 'One person'], ['business', 'One person with a business']] as const).map(([k, t]) => (
            <Link key={k} to={`/sales/new/${k}${customer ? `?customer=${customer}` : ''}`} className="nw-card flex min-h-20 flex-col justify-center p-4 hover:border-primary"><span className="font-semibold text-primary">{PRODUCT_TYPES[k]}</span><span className="text-sm text-muted">{t}</span></Link>
          ))}
        </section>
      )}
      {open.error && <ErrorState error={open.error} onRetry={open.reload} />}
      {(open.data?.length ?? 0) > 0 && <section className="mb-6"><h2 className="mb-3">Not finished</h2><UnfinishedList rows={open.data!} /></section>}
      <h2 className="mb-3">Submitted</h2>
      <form role="search" className="mb-4 grid gap-3 sm:grid-cols-[1fr_16rem_auto] sm:items-end" onSubmit={(e) => { e.preventDefault(); set('q', text.trim()); }}>
        <Field label="Find"><Input type="search" placeholder="Application, group or name" value={text} onChange={(e) => setText(e.target.value)} /></Field>
        <Field label="Where it is now"><Select value={stage} onChange={(e) => set('stage', e.target.value)}><option value="">All</option>{Object.entries(STAGES).filter(([k]) => k !== 'unfinished').map(([k, t]) => <option key={k} value={k}>{t}</option>)}</Select></Field>
        <Button type="submit">Find</Button>
      </form>
      {list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : !list.data ? <Skeleton /> : (
        <>
          <DataTable
            rows={list.data.data} rowKey={(a) => a.id}
            empty={<EmptyState title="No applications here">{stage || q ? 'Nothing matches. Change the search.' : 'A submitted loan shows here until it is closed.'}</EmptyState>}
            columns={[
              { key: 'no', label: 'Application', render: (a) => <Link className="whitespace-nowrap text-primary underline" to={`/sales/applications/${a.id}`}>{a.application_no}</Link> },
              { key: 'who', label: 'Group or borrower', render: (a) => <span className="font-medium">{a.group_name ?? a.first_borrower ?? '—'}{a.group_code && <span className="block text-xs font-normal text-muted">{a.group_code}, {counted(a.members, 'member')}</span>}</span> },
              { key: 'type', label: 'Loan', render: (a) => PRODUCT_TYPES[a.loan_type] },
              { key: 'amount', label: 'Amount', align: 'right', render: (a) => rupees(a.requested_total) },
              { key: 'next', label: 'Who acts now', render: (a) => a.who_acts },
              { key: 'updated', label: 'Changed', render: (a) => <span className="whitespace-nowrap">{fmtDateTime(a.updated_at)}</span> },
              { key: 'status', label: 'Status', render: (a) => <StageBadge stage={a.stage} /> },
            ]}
          />
          {(list.data.meta.total ?? 0) > list.data.data.length && <p className="mt-2 text-sm text-muted">The newest {list.data.data.length} of {list.data.meta.total}. Search to find an older one.</p>}
        </>
      )}
    </>
  );
}

export function SalesTabs() {
  return (
    <nav aria-label="Sales pages" className="mb-4 flex gap-1 overflow-x-auto border-b border-line">
      {[['Loans', '/sales'], ['Groups', '/sales/groups'], ['Centers', '/sales/centers']].map(([l, to]) => <NavLink key={to} to={to!} end className={({ isActive }) => cx('-mb-px flex min-h-11 shrink-0 items-center border-b-2 px-4 text-sm', isActive ? 'border-primary font-semibold text-primary' : 'border-transparent text-muted hover:text-ink')}>{l}</NavLink>)}
    </nav>
  );
}

/** See, edit and close centers; they are made here or in the middle of a sale (C-09). */
export function CentersPage() {
  const { can } = useSession();
  const [params, setParams] = useSearchParams();
  const at = params.get('branch') ?? '';
  const branches = useLoad(loadOpenBranches);
  const centers = useLoad(() => loadCenters(at), [at]);
  const [open, setOpen] = useState<Center | 'new' | null>(null);
  const branch = branches.data?.find((b) => b.id === at) ?? null;
  const edit = can('center.manage');
  const failed = branches.error ?? centers.error;
  return (
    <>
      <PageHeader title="Centers" crumbs={['Sales']} actions={edit && <Button variant="primary" disabled={!branch} title={branch ? undefined : 'Choose the branch first'} onClick={() => setOpen('new')}>+ New center</Button>} />
      <SalesTabs />
      <div className="mb-4 max-w-xs">
        <Field label="Branch" hint={edit && !branch ? 'Choose a branch to add a center to it' : undefined}>
          <Select value={at} onChange={(e) => setParams(e.target.value ? { branch: e.target.value } : {}, { replace: true })}><option value="">All branches</option>{branches.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>
        </Field>
      </div>
      {failed ? <ErrorState error={failed} onRetry={() => { void branches.reload(); void centers.reload(); }} /> : !centers.data ? <Skeleton /> : (
        <DataTable
          rows={centers.data} rowKey={(c) => c.id}
          empty={<EmptyState title="No centers yet">Choose the branch and press + New center. A center is the place where groups meet.</EmptyState>}
          columns={[
            { key: 'name', label: 'Center', render: (c) => <span className="font-medium">{c.name}<span className="block text-xs font-normal text-muted">{c.code}</span></span> },
            { key: 'branch', label: 'Branch', render: (c) => c.branch_name },
            { key: 'meets', label: 'Meets', render: meets },
            { key: 'who', label: 'Executive', render: (c) => c.executives.map((e) => e.full_name).join(', ') || 'Not chosen yet' },
            { key: 'groups', label: 'Groups', render: (c) => <Link className="text-primary underline" to={`/sales/groups?center=${c.id}`}><span className="whitespace-nowrap">{counted(c.groups, 'group')},</span> <span className="whitespace-nowrap">{counted(c.members, 'member')}</span></Link> },
            { key: 'leader', label: 'Center leader', render: (c) => (c.center_leader && !c.center_leader.gone ? <Leader name={c.center_leader.full_name} mobile={c.center_leader.mobile} /> : <span className={c.members ? 'text-warning' : 'text-muted'}>{c.members ? 'Choose a new leader' : 'None yet'}</span>) },
            { key: 'pin', label: 'Location', render: (c) => (c.latitude ? <Directions lat={c.latitude} lng={c.longitude!} /> : <span className="text-muted">Location not pinned</span>) },
            ...(edit ? [{ key: 'edit', label: '', render: (c: Center) => <Button variant="ghost" aria-label={`Edit ${c.name}`} onClick={() => setOpen(c)}>Edit</Button> }] : []),
            { key: 'status', label: 'Status', render: (c) => <StatusBadge status={c.status === 'active' ? 'Active' : 'Closed'} tone={c.status === 'active' ? 'green' : 'grey'} /> },
          ]}
        />
      )}
      {open === 'new' && branch && <CenterBox branch={branch} onClose={() => setOpen(null)} onSaved={() => { setOpen(null); void centers.reload(); }} />}
      {open && open !== 'new' && <CenterBox center={open} branch={{ id: open.branch_id, name: open.branch_name }} onClose={() => setOpen(null)} onSaved={() => { setOpen(null); void centers.reload(); }} />}
    </>
  );
}

// ---------- One application ----------

interface MemberState { application_member_id: string; customer_id: string; customer_code: string; full_name: string; requested_amount: string; tenure_weeks: number; purpose: string; member_application_no: string; checks: { type: string; status: string; shown: string }[] }
interface AppDetail {
  id: string; application_no: string; loan_type: ProductType; status: string; stage: Stage; who_acts: string; sale_id: string | null; sale_status: string | null; requested_total: string; tenure_weeks: number; periods_per_year: number | null;
  product_name: string; branch_name: string; center_name: string | null; group_id: string | null; group_name: string | null; group_code: string | null; group_photo_file_id: string | null; business_name: string | null;
  cgt_on: string | null; cgt_name: string | null; grt_on: string | null; grt_done_at: string | null; before_grt: boolean | null; agent_name: string | null; created_by_name: string | null; submitted_at: string | null;
  members: MemberState[]; missing: { field: string; message: string }[]; warnings: { code: string; message: string }[]; correction: { reason: string | null };
}

/** One still being typed opens the form; a sent one shows where it is and who acts (C-25). */
export function ApplicationPage() {
  const { id = '' } = useParams();
  const { can } = useSession();
  const a = useLoad(() => api<{ data: AppDetail }>('GET', `/applications/${id}`).then((r) => r.data), [id]);
  const history = useLoad(() => api<List<{ action: string; reason: string | null; acted_at: string; actor: string }>>('GET', `/applications/${id}/history`), [id]);
  if (a.error) return <ErrorState error={a.error} onRetry={a.reload} />;
  if (!a.data) return <Skeleton />;
  const d = a.data;
  if (d.status === 'draft' && d.sale_id) return <Navigate to={`/sales/forms/${d.sale_id}`} replace />;
  const way = payWay(d.periods_per_year);
  return (
    <>
      <PageHeader title={d.application_no} crumbs={['Sales', 'Application']} actions={can('approval.read') && d.stage === 'approval' && <Link to={`/approval/${d.id}`}><Button variant="primary">Open in Loan Approval</Button></Link>}>
        <span className="flex flex-wrap items-center gap-2"><StageBadge stage={d.stage} /><span>{d.who_acts}</span></span>
      </PageHeader>
      {d.stage === 'sent_back' && (
        <div role="alert" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-card border border-warning bg-warning/10 p-4">
          <p><span className="font-semibold">Sent back:</span> {d.correction.reason}</p>
          {d.sale_id && can('application.write') && <Link to={`/sales/forms/${d.sale_id}`}><Button variant="primary">Correct it</Button></Link>}
        </div>
      )}
      {d.stage === 'checks' && d.missing.length > 0 && <Card className="mb-4"><h2 className="mb-2">Not finished yet</h2><ul className="list-disc pl-5 text-sm">{d.missing.map((m, i) => <li key={i}>{sentence(m.message)}</li>)}</ul></Card>}
      <div className="grid gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(15rem,1fr)]">
        <Card>
          <Facts rows={[
            ['Product', d.product_name], ['Total', rupees(d.requested_total)], ['Duration', howLong(d.tenure_weeks, way)], ['Branch', d.branch_name],
            d.group_id && ['Group', <Link key="g" className="text-primary underline" to={`/sales/groups/${d.group_id}`}>{d.group_name} ({d.group_code})</Link>], d.center_name && ['Center', d.center_name], d.business_name && ['Business', d.business_name],
            ['Field Executive', d.agent_name ?? 'None'], ['Submitted', fmtDateTime(d.submitted_at)],
          ]} />
          <div className="mt-5">
            <DataTable rows={d.members} rowKey={(m) => m.application_member_id} empty={null} columns={[
              { key: 'no', label: 'Number', render: (m) => <span className="whitespace-nowrap text-xs">{m.member_application_no}</span> },
              { key: 'who', label: 'Borrower', render: (m) => <Link className="font-medium text-primary underline" to={`/customers/${m.customer_id}`}>{m.full_name}</Link> },
              { key: 'amount', label: 'Amount', align: 'right', render: (m) => rupees(m.requested_amount) },
              { key: 'long', label: 'Duration', render: (m) => howLong(m.tenure_weeks, way) },
              { key: 'purpose', label: 'Purpose', render: (m) => m.purpose },
              { key: 'checks', label: 'Checks', render: (m) => <span className="flex flex-wrap gap-1">{m.checks.map((c) => <CheckStatus key={c.type} name={c.type === 'pan' ? 'PAN' : sentence(c.type)} shown={c.shown} />)}</span> },
            ]} />
          </div>
        </Card>
        <Card>
          <h2 className="mb-2">History</h2>
          {history.error ? <ErrorState error={history.error} onRetry={history.reload} /> : !history.data ? <Skeleton rows={3} /> : (
            <ol className="space-y-2 text-sm">{history.data.data.map((h, i) => <li key={i}><span className="font-medium">{sentence(h.action)}</span>, {h.actor}, {fmtDateTime(h.acted_at)}{h.reason && <span className="block text-muted">{h.reason}</span>}</li>)}</ol>
          )}
        </Card>
      </div>
      <Card className="mt-4"><h2 className="mb-3">Forms</h2><ApplicationForms applicationId={d.id} /></Card>
    </>
  );
}

type Fact = [string, ReactNode] | null | undefined | false | '' | 0;
export const Facts = ({ rows }: { rows: Fact[] }) => <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2 lg:grid-cols-3">{rows.filter((r): r is [string, ReactNode] => Array.isArray(r)).map(([k, v]) => <div key={k}><dt className="text-muted">{k}</dt><dd className="font-medium [overflow-wrap:anywhere]">{v}</dd></div>)}</dl>;

// ---------- Sending back, from Loan Approval (§15.4) ----------

const ITEMS: Record<string, string> = { requested_amount: 'Amount', tenure_weeks: 'Number of payments', purpose: 'Purpose', co_borrower: 'Co-borrower', nominee: 'Nominee', income: 'Family and income', address: 'Address', documents: 'Documents', photo: 'Photo', personal: 'Personal details' };

export function SendBack({ app, onDone }: { app: { id: string; version: number; loan_type: string; members: { application_member_id: string; full_name: string }[] }; onDone: () => Promise<unknown> }) {
  const [items, setItems] = useState<string[]>([]);
  const [reason, setReason] = useState('');
  const s = useSubmit(() => api('POST', `/applications/${app.id}/request-correction`, { reason, version: app.version, items: items.map((k) => { const [field, member] = k.split(':'); return { field, ...(member ? { member_id: member } : {}) }; }) }), () => void onDone());
  const tick = (k: string, label: string, name?: string) => <label key={k} className="mr-4 inline-flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" className="size-5 accent-primary" aria-label={name ? `${name}: ${label}` : label} checked={items.includes(k)} onChange={() => setItems((x) => (x.includes(k) ? x.filter((y) => y !== k) : [...x, k]))} />{label}</label>;
  return (
    <Card className="mb-4">
      <form onSubmit={s.submit}>
        <h2>Send back</h2>
        <p className="mb-3 text-sm text-muted">Tick what must be put right. Only that can be changed.</p>
        {app.loan_type === 'group' && tick('members', 'Who is in the group')}
        {app.members.map((m) => <fieldset key={m.application_member_id} className="border-t border-line py-2"><legend className="float-left w-full pt-2 text-sm font-medium">{m.full_name}</legend>{Object.entries(ITEMS).map(([f, l]) => tick(`${f}:${m.application_member_id}`, l, m.full_name))}</fieldset>)}
        <div className="my-3"><Field label="What must be put right" required error={fieldErrors(s.error).reason} hint="Never type a full Aadhaar number."><Input maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></Field></div>
        <FormError error={s.error} />
        <Button type="submit" busy={s.busy} disabled={!items.length || !reason.trim()}>Send back</Button>
      </form>
    </Card>
  );
}

// ---------- Groups ----------

interface GroupRow { id: string; group_code: string; name: string; stage: Stage; formed_on: string; members: number; center_name: string; leader_name: string | null; cgt_on: string | null; grt_on: string | null }

export function GroupsPage() {
  const [params, setParams] = useSearchParams();
  const center = params.get('center') ?? '';
  const stage = params.get('stage') ?? '';
  const [text, setText] = useState(params.get('q') ?? '');
  const query = new URLSearchParams([...params].filter(([k, v]) => v && ['q', 'stage'].includes(k)));
  if (center) query.set('center_id', center);
  const list = useLoad(() => api<List<GroupRow>>('GET', `/groups?limit=100&${query}`), [query.toString()]);
  const centers = useLoad(() => loadCenters());
  const set = (k: string, v: string) => { const n = new URLSearchParams(params); if (v) n.set(k, v); else n.delete(k); setParams(n, { replace: true }); };
  return (
    <>
      <PageHeader title="Groups" crumbs={['Sales', 'Groups']} />
      <SalesTabs />
      <form role="search" className="mb-4 grid gap-3 sm:grid-cols-[1fr_14rem_14rem_auto] sm:items-end" onSubmit={(e) => { e.preventDefault(); set('q', text.trim()); }}>
        <Field label="Find"><Input type="search" placeholder="Group name or ID" value={text} onChange={(e) => setText(e.target.value)} /></Field>
        <Field label="Center"><Select value={center} onChange={(e) => set('center', e.target.value)}><option value="">All</option>{centers.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
        <Field label="Where it is now"><Select value={stage} onChange={(e) => set('stage', e.target.value)}><option value="">All</option>{Object.entries(STAGES).filter(([k]) => k !== 'unfinished').map(([k, t]) => <option key={k} value={k}>{t}</option>)}</Select></Field>
        <Button type="submit">Find</Button>
      </form>
      {list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : !list.data ? <Skeleton /> : (
        <DataTable
          rows={list.data.data} rowKey={(g) => g.id}
          empty={<EmptyState title="No groups here">A group shows here after "Submit application" in a group loan.</EmptyState>}
          columns={[
            { key: 'code', label: 'Group', render: (g) => <Link className="font-medium text-primary underline" to={`/sales/groups/${g.id}`}>{g.name}<span className="block text-xs font-normal text-muted">{g.group_code}</span></Link> },
            { key: 'center', label: 'Center', render: (g) => g.center_name },
            { key: 'members', label: 'Members', align: 'right', render: (g) => g.members },
            { key: 'leader', label: 'Group leader', render: (g) => g.leader_name ?? '—' },
            { key: 'made', label: 'Group created date', render: (g) => fmtDate(g.formed_on) },
            { key: 'cgt', label: 'CGT', render: (g) => fmtDate(g.cgt_on) },
            { key: 'grt', label: 'GRT', render: (g) => fmtDate(g.grt_on) },
            { key: 'status', label: 'Status', render: (g) => <StageBadge stage={g.stage} /> },
          ]}
        />
      )}
    </>
  );
}

interface Who { customer_id: string; full_name: string; primary_mobile: string }
interface GroupDetail {
  id: string; group_code: string; name: string; version: number; stage: Stage; who_acts: string; formed_on: string; branch_name: string; center_name: string; center_code: string; photo_file_id: string | null; before_grt: boolean; application_id: string | null;
  cgt_on: string | null; cgt_time: string | null; cgt_name: string | null; cgt_by: string | null; cgt_done_at: string | null; cgt_done_by_name: string | null; grt_on: string | null; grt_time: string | null; goes_name: string | null; grt_done_at: string | null; grt_done_by_name: string | null;
  agent: { full_name: string } | null; leader: Who | null; center_leader: Who | null; choose_leader: boolean; choose_center_leader: boolean;
  members: { id: string; customer_id: string; customer_code: string; full_name: string; primary_mobile: string; is_leader: boolean; is_center_leader: boolean; active: boolean; live: boolean; loan_id: string | null; loan_no: string | null; loan_status: string | null }[];
  applications: { id: string; application_no: string; stage: Stage; requested_total: string }[];
  meeting: { place: string | null; latitude: string | null; longitude: string | null; no_pin_reason: string | null };
}
const at = (day: string | null, time: string | null) => (day ? `${fmtDate(day)}${time ? `, ${time.slice(0, 5)}` : ''}` : '—');

export function GroupPage() {
  const { can } = useSession();
  const { id = '' } = useParams();
  const g = useLoad(() => api<{ data: GroupDetail }>('GET', `/groups/${id}`).then((r) => r.data), [id]);
  const [box, setBox] = useState<'cgt' | 'edit' | null>(null);
  const [ask, setAsk] = useState<{ customer_id: string; full_name: string } | null>(null);
  const done = useSubmit(() => api('POST', `/groups/${id}/cgt-done`), () => void g.reload());
  const [failed, setFailed] = useState<ApiError | null>(null);
  if (g.error) return <ErrorState error={g.error} onRetry={g.reload} />;
  if (!g.data) return <Skeleton />;
  const d = g.data;
  const write = can('group.write');
  const active = d.members.filter((m) => m.active);
  const lead = async (which: 'leader' | 'center-leader', customer_id: string) => {
    setAsk(null);
    setFailed(null);
    try { await api('PUT', `/groups/${id}/${which}`, { customer_id }); } catch (e) { setFailed(toApiError(e)); }
    await g.reload();
  };
  const over = d.stage === 'closed' || d.stage === 'rejected';
  return (
    <>
      <PageHeader title={d.name} crumbs={['Sales', 'Groups', d.group_code]} actions={write && <Button onClick={() => setBox('edit')}>Edit name and date</Button>}>
        <span className="flex flex-wrap items-center gap-2"><StageBadge stage={d.stage} /><span>{d.who_acts}</span></span>
      </PageHeader>
      <div className="mb-4 empty:hidden"><FormError error={done.error ?? failed} /></div>
      {d.stage === 'cgt_planned' && (
        <Card className="mb-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div><h2>CGT, {at(d.cgt_on, d.cgt_time)}</h2><p className="text-sm text-muted">Held by {d.cgt_name}. After it, the group goes to GRT by itself.</p></div>
            {(write || can('grt.write')) && <div className="flex flex-wrap gap-2">{write && <Button onClick={() => setBox('cgt')}>Change</Button>}{can('grt.write') && <Button variant="primary" busy={done.busy} onClick={(e) => void done.submit(e)}>CGT done</Button>}</div>}
          </div>
        </Card>
      )}
      <div className="grid gap-4 xl:grid-cols-[2fr_1fr]">
        <div className="grid content-start gap-4">
          <Card>
            <Facts rows={[
              ['Group ID', d.group_code], ['Branch', d.branch_name], ['Center', `${d.center_name} (${d.center_code})`], ['Group created date', fmtDate(d.formed_on)], ['Field Executive', d.agent?.full_name ?? 'None'],
              ['Group leader', d.leader && !d.choose_leader ? <Leader key="l" name={d.leader.full_name} mobile={d.leader.primary_mobile} /> : <span key="l" className={over ? undefined : 'text-warning'}>{over ? d.leader?.full_name ?? '—' : 'Choose a new leader'}</span>],
              ['Center leader', d.center_leader && !d.choose_center_leader ? <Leader key="c" name={d.center_leader.full_name} mobile={d.center_leader.primary_mobile} /> : <span key="c" className={over ? undefined : 'text-warning'}>{over ? d.center_leader?.full_name ?? '—' : 'Choose a new leader'}</span>],
              ...(d.before_grt ? [['CGT and GRT', 'Before GRT started'] as [string, ReactNode]] : [
                ['CGT', <>{at(d.cgt_on, d.cgt_time)}{d.cgt_done_at ? <span className="block text-xs font-normal text-success">Done, {d.cgt_name}</span> : <span className="block text-xs font-normal text-muted">{d.cgt_name}</span>}</>] as [string, ReactNode],
                ['GRT', d.grt_on ? <>{at(d.grt_on, d.grt_time)}{d.grt_done_at ? <span className="block text-xs font-normal text-success">Done, {d.grt_done_by_name}</span> : can('grt.read') ? <Link className="block text-xs text-primary underline" to={`/grt/${d.id}`}>Open the GRT</Link> : null}</> : 'The day after the CGT'] as [string, ReactNode],
              ]),
              ['Meeting place', d.meeting.latitude ? <>{d.meeting.place} <Directions lat={d.meeting.latitude} lng={d.meeting.longitude!} /></> : d.meeting.place ? `${d.meeting.place}, not pinned` : 'Chosen at the GRT'],
            ]} />
          </Card>
          <Card>
            <h2 className="mb-3">Members ({active.length})</h2>
            <DataTable rows={active} rowKey={(m) => m.id} empty={<EmptyState title="No members" />} columns={[
              { key: 'who', label: 'Member', render: (m) => <span className="font-medium"><Link className="text-primary underline" to={`/customers/${m.customer_id}`}>{m.full_name}</Link><span className="block text-xs font-normal text-muted">{m.customer_code}</span></span> },
              { key: 'mobile', label: 'Mobile', render: (m) => <Mobile n={m.primary_mobile} /> },
              { key: 'loan', label: 'Loan', render: (m) => (m.loan_id ? can('disbursement.read') ? <Link className="whitespace-nowrap text-primary underline" to={`/disbursement/loans/${m.loan_id}`}>{m.loan_no}</Link> : m.loan_no : '—') },
              { key: 'lead', label: 'Leader', render: (m) => (
                <span className="flex flex-wrap gap-2">
                  {m.is_leader ? <StatusBadge status="Group leader" tone="blue" /> : write && m.live && <Button className="min-h-9! px-3! text-xs!" aria-label={`Make ${m.full_name} the group leader`} onClick={() => void lead('leader', m.customer_id)}>Make leader</Button>}
                  {m.is_center_leader ? <StatusBadge status="Center leader" tone="blue" /> : write && m.live && <Button className="min-h-9! px-3! text-xs!" aria-label={`Make ${m.full_name} the center leader`} onClick={() => (d.center_leader && !d.choose_center_leader ? setAsk(m) : void lead('center-leader', m.customer_id))}>Make center leader</Button>}
                </span>
              ) },
            ]} />
          </Card>
        </div>
        <div className="grid content-start gap-4">
          <Card><PhotoField title="Group photo" purpose="Group page" fileId={d.photo_file_id} note="Not taken yet. It is needed before the GRT is done." onSaved={write && !['payout', 'running', 'closed'].includes(d.stage) ? async (photo_file_id) => { await api('PATCH', `/groups/${id}`, { version: d.version, photo_file_id }); await g.reload(); } : undefined} /></Card>
          <Card><h2 className="mb-2">Applications</h2><ul className="space-y-2 text-sm">{d.applications.map((a) => <li key={a.id} className="flex flex-wrap items-center justify-between gap-2"><Link className="text-primary underline" to={`/sales/applications/${a.id}`}>{a.application_no}</Link><span className="tabular">{rupees(a.requested_total)}</span><StageBadge stage={a.stage} /></li>)}</ul></Card>
        </div>
      </div>
      {box === 'cgt' && <CgtBox g={d} onClose={() => setBox(null)} onSaved={() => { setBox(null); void g.reload(); }} />}
      {box === 'edit' && <GroupBox g={d} onClose={() => setBox(null)} onSaved={() => { setBox(null); void g.reload(); }} />}
      {ask && (
        <Dialog title="Change the center leader" onClose={() => setAsk(null)}>
          <p className="mb-4">Change the center leader from {d.center_leader!.full_name} to {ask.full_name}?</p>
          <div className="flex flex-wrap gap-2"><Button variant="primary" onClick={() => void lead('center-leader', ask.customer_id)}>Change</Button><Button onClick={() => setAsk(null)}>Keep {d.center_leader!.full_name}</Button></div>
        </Dialog>
      )}
    </>
  );
}

function CgtBox({ g, onClose, onSaved }: { g: GroupDetail; onClose: () => void; onSaved: () => void }) {
  const people = useLoad(() => api<List<{ id: string; full_name: string }>>('GET', '/agents?status=active&limit=200').then((r) => r.data));
  const [f, setF] = useState({ name: g.cgt_name ?? '', date: g.cgt_on ?? '', time: g.cgt_time?.slice(0, 5) ?? '' });
  const s = useSubmit(() => { const same = (people.data ?? []).filter((p) => p.full_name === f.name); return api('PUT', `/groups/${g.id}/cgt`, { ...f, user_id: same.length === 1 ? same[0]!.id : null }); }, onSaved);
  const fe = fieldErrors(s.error);
  return (
    <Dialog title="Change the CGT" onClose={onClose}>
      <form onSubmit={s.submit} className="grid gap-4" noValidate>
        <FormError error={s.error} />
        <Field label="CGT name" required error={fe.name}><Input list="cgt-people" autoComplete="off" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <datalist id="cgt-people">{people.data?.map((p) => <option key={p.id} value={p.full_name} />)}</datalist>
        <Field label="CGT date" required error={fe.date}><Input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
        <Field label="CGT time" required error={fe.time}><Input type="time" value={f.time} onChange={(e) => setF({ ...f, time: e.target.value })} /></Field>
        <div className="flex gap-2"><Button variant="primary" type="submit" busy={s.busy}>Save</Button><Button onClick={onClose}>Cancel</Button></div>
      </form>
    </Dialog>
  );
}

function GroupBox({ g, onClose, onSaved }: { g: GroupDetail; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ name: g.name, formed_on: g.formed_on });
  const s = useSubmit(() => api('PATCH', `/groups/${g.id}`, { version: g.version, ...(f.name !== g.name ? { name: f.name } : {}), ...(f.formed_on !== g.formed_on ? { formed_on: f.formed_on } : {}) }), onSaved);
  const fe = fieldErrors(s.error);
  return (
    <Dialog title="Edit the group" onClose={onClose}>
      <form onSubmit={s.submit} className="grid gap-4" noValidate>
        <FormError error={s.error} />
        <Field label="Group name" required error={fe.name}><Input maxLength={100} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Group created date" required error={fe.formed_on}><Input type="date" max={istToday()} value={f.formed_on} onChange={(e) => setF({ ...f, formed_on: e.target.value })} /></Field>
        <div className="flex gap-2"><Button variant="primary" type="submit" busy={s.busy}>Save</Button><Button onClick={onClose}>Cancel</Button></div>
      </form>
    </Dialog>
  );
}
