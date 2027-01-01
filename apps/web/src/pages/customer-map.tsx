import { counted } from '@newwin/contracts';
import { useState } from 'react';
import { Link } from 'react-router';
import { api, type List } from '../api';
import { directions, loadCenters } from '../components/center-box';
import { LocalMap } from '../components/local-map';
import { rupees } from '../components/loan-ui';
import { Mobile } from '../components/mobile';
import { Button, Card, EmptyState, ErrorState, Field, PageHeader, Select, Skeleton, useLoad } from '../components/ui';
import { useSession } from '../session';
import { loadOpenBranches } from './organization';

interface Pin { id: string; customer_code: string; full_name: string; primary_mobile: string; latitude: string; longitude: string; branch: string; center: string | null; amount_due: string; state: State }
const STATES = { overdue: ['Overdue', 'var(--color-danger)'], not_paid: ['Not paid today', 'var(--color-gold-dark)'], paid: ['Paid today', 'var(--color-success)'], nothing_due: ['Nothing due today', 'var(--color-muted)'] } as const;
type State = keyof typeof STATES;

/** All pinned houses on one map (C-08). It is drawn here, so no name, amount or ID goes to a map service. */
export function CustomerMapPage() {
  const { session, can } = useSession();
  const all = session?.sees_all !== false;
  const [f, setF] = useState({ branch_id: '', center_id: '', agent_id: '', state: '' });
  const [chosen, setChosen] = useState<string | null>(null);
  const branches = useLoad(loadOpenBranches);
  const centers = useLoad(() => loadCenters(f.branch_id || undefined), [f.branch_id]);
  const agents = useLoad(() => (all ? api<List<{ id: string; full_name: string }>>('GET', '/agents?status=active&limit=200').then((r) => r.data) : Promise.resolve([])), [all]);
  const query = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
  const list = useLoad(() => api<{ data: Pin[] }>('GET', `/customers/map${query ? `?${query}` : ''}`).then((r) => r.data), [query]);
  const pins = list.data ?? [];
  const spots = f.state || f.agent_id ? [] : (centers.data ?? []).filter((x) => x.latitude && x.status === 'active' && (!f.center_id || x.id === f.center_id));
  const c = pins.find((x) => x.id === chosen) ?? null;
  const spot = spots.find((x) => x.id === chosen) ?? null;
  const set = (change: Partial<typeof f>) => { setChosen(null); setF({ ...f, ...change }); };
  return (
    <>
      <PageHeader title="Customer map" crumbs={['Customers', 'Map']} actions={<Link to="/customers"><Button>Customer list</Button></Link>}>{list.data ? counted(pins.length, 'pinned house') : ''}</PageHeader>
      <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Branch"><Select value={f.branch_id} onChange={(e) => set({ branch_id: e.target.value, center_id: '' })}><option value="">All branches</option>{branches.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select></Field>
        <Field label="Center"><Select value={f.center_id} disabled={!f.branch_id} onChange={(e) => set({ center_id: e.target.value })}><option value="">{f.branch_id ? 'All centers' : 'Choose a branch first'}</option>{centers.data?.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select></Field>
        {all && <Field label="Field Executive"><Select value={f.agent_id} onChange={(e) => set({ agent_id: e.target.value })}><option value="">All</option>{agents.data?.map((x) => <option key={x.id} value={x.id}>{x.full_name}</option>)}</Select></Field>}
        <Field label="Payment"><Select value={f.state} onChange={(e) => set({ state: e.target.value })}><option value="">All</option>{Object.entries(STATES).map(([k, [t]]) => <option key={k} value={k}>{t}</option>)}</Select></Field>
      </div>
      {list.loading && !list.data ? <Skeleton /> : list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : !pins.length && !spots.length ? <EmptyState title="No pinned house here">Pin a house on the customer page, under Address.</EmptyState> : (
        <Card>
          <ul className="mb-3 flex flex-wrap gap-x-5 gap-y-1 text-sm" aria-label="Colours">{Object.entries(STATES).map(([k, [t, fill]]) => <li key={k} className="flex items-center gap-2"><svg viewBox="0 0 12 12" className="size-3" aria-hidden><circle cx="6" cy="6" r="6" fill={fill} /></svg>{t} ({pins.filter((p) => p.state === k).length})</li>)}<li className="flex items-center gap-2"><svg viewBox="0 0 12 12" className="size-3" aria-hidden><rect width="12" height="12" fill="var(--color-ink)" /></svg>Center ({spots.length})</li></ul>
          <LocalMap height={460} chosen={chosen} onPin={setChosen} pins={[...pins.map((p) => ({ id: p.id, latitude: Number(p.latitude), longitude: Number(p.longitude), fill: STATES[p.state][1], label: `${p.full_name}, ${p.customer_code}, ${STATES[p.state][0]}` })), ...spots.map((x) => ({ id: x.id, latitude: Number(x.latitude), longitude: Number(x.longitude), fill: 'var(--color-ink)', shape: 'square' as const, label: `Center ${x.name}` }))]}>
            {spot && <div className="flex flex-wrap items-center justify-between gap-3" role="status"><div><p className="font-semibold">{spot.name}, center</p><p className="text-sm">{spot.branch_name}, {counted(spot.groups, 'group')}, {counted(spot.members, 'member')}</p></div><a className="inline-flex min-h-11 items-center font-semibold text-primary underline" href={directions(spot.latitude!, spot.longitude!)} target="_blank" rel="noreferrer">Directions</a></div>}
            {c ? (
              <div className="flex flex-wrap items-center justify-between gap-3" role="status">
                <div><p className="font-semibold">{c.full_name} {can('customer.read') && <Link className="ml-1 text-primary underline" to={`/customers/${c.id}`}>{c.customer_code}</Link>}</p><p className="flex flex-wrap items-center gap-x-4 text-sm"><Mobile n={c.primary_mobile} /><span>{STATES[c.state][0]}</span><span className="tabular">Due {rupees(c.amount_due)}</span><span className="text-muted">{c.branch}{c.center ? `, ${c.center}` : ''}</span></p></div>
                <div className="flex gap-2">{/^\d{10}$/.test(c.primary_mobile) && <a className="inline-flex min-h-11 items-center rounded-[var(--radius-control)] bg-primary px-5 text-sm font-semibold text-white" href={`tel:+91${c.primary_mobile}`}>Call</a>}<a className="inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line px-5 text-sm font-semibold" target="_blank" rel="noreferrer" href={directions(c.latitude, c.longitude)}>Directions</a></div>
              </div>
) : spot ? null : <p className="text-sm text-muted">Press a pin to see the customer. A number means several houses close together.</p>}
          </LocalMap>
        </Card>
      )}
    </>
  );
}
