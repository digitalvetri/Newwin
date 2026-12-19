import { useRef, useState } from 'react';
import { api, type List } from '../api';
import { Button, Card, DataTable, EmptyState, ErrorState, Field, fieldErrors, FormError, Input, PageHeader, Select, Skeleton, StatusBadge, useLoad } from '../components/ui';
import { loadBranches, useSubmit, type Center } from './organization';

interface Agent { id: string; agent_code: string; full_name: string; phone: string; branch_id: string; status: string; open_assignments: number; active_customers: number }
interface Assignment { id: string; center_id: string | null; group_id: string | null; customer_id: string | null; effective_from: string; reason: string | null }

const maskPhone = (p: string) => `${p.slice(0, 2)}xxxxxx${p.slice(-2)}`;
const loadAgents = () => api<List<Agent>>('GET', '/agents?limit=200').then((r) => r.data);

export function AgentsPage() {
  const agents = useLoad(loadAgents);
  const branches = useLoad(loadBranches);
  const [adding, setAdding] = useState(false);
  const [invite, setInvite] = useState<string | null>(null);
  const [deactivating, setDeactivating] = useState<Agent | null>(null);
  const [editing, setEditing] = useState<Agent | null>(null);
  const branchName = (id: string) => branches.data?.find((b) => b.id === id)?.code ?? '—';
  const busy = adding || deactivating || editing;

  return (
    <>
      <PageHeader title="Field agents" crumbs={['Settings', 'Users & agents']} actions={!busy ? <Button variant="primary" onClick={() => setAdding(true)}>Add agent</Button> : undefined} />
      {invite && (
        <Card className="mb-6 border-warning/40">
          <p className="font-medium">Messages are not set up, so give this one-time invite code to the agent in person.</p>
          <p className="mt-2 break-all font-mono text-sm">{invite}</p>
          <p className="mt-1 text-xs text-muted">It is shown once and expires in 72 hours. The agent opens "Forgot password or have an invite code?" on the sign-in page.</p>
          <Button className="mt-3" onClick={() => setInvite(null)}>I have handed it over</Button>
        </Card>
      )}
      {adding && branches.data && <AgentForm branches={branches.data} onDone={(token) => { setAdding(false); if (token) setInvite(token); void agents.reload(); }} />}
      {editing && branches.data && <AgentEditForm agent={editing} branches={branches.data} onDone={() => { setEditing(null); void agents.reload(); }} />}
      {deactivating && <DeactivateForm agent={deactivating} onDone={() => { setDeactivating(null); void agents.reload(); }} />}
      {agents.loading ? <Skeleton /> : agents.error ? <ErrorState error={agents.error} onRetry={agents.reload} /> : (
        <DataTable
          rows={agents.data ?? []}
          rowKey={(a) => a.id}
          empty={<EmptyState title="No field agents yet">Add an agent, then assign centers to them under Assignments.</EmptyState>}
          columns={[
            { key: 'code', label: 'Code', render: (a) => <span className="font-mono">{a.agent_code}</span> },
            { key: 'name', label: 'Name', render: (a) => a.full_name },
            { key: 'phone', label: 'Mobile', render: (a) => <span className="tabular">{maskPhone(a.phone)}</span> },
            { key: 'branch', label: 'Branch', render: (a) => branchName(a.branch_id) },
            { key: 'assign', label: 'Assignments', align: 'right', render: (a) => a.open_assignments },
            { key: 'cust', label: 'Customers', align: 'right', render: (a) => a.active_customers },
            { key: 'status', label: 'Status', render: (a) => <StatusBadge status={a.status} /> },
            { key: 'edit', label: '', render: (a) => (a.status !== 'deactivated' ? <Button variant="ghost" onClick={() => setEditing(a)}>Edit</Button> : null) },
            { key: 'act', label: '', render: (a) => (a.status !== 'deactivated' ? <Button variant="ghost" onClick={() => setDeactivating(a)}>Deactivate</Button> : null) },
          ]}
        />
      )}
    </>
  );
}

function AgentEditForm({ agent, branches, onDone }: { agent: Agent; branches: { id: string; code: string; name: string }[]; onDone: () => void }) {
  const [f, setF] = useState({ full_name: agent.full_name, branch_id: agent.branch_id });
  const s = useSubmit(
    () => api('PATCH', `/agents/${agent.id}`, {
      ...(f.full_name !== agent.full_name ? { full_name: f.full_name } : {}),
      ...(f.branch_id !== agent.branch_id ? { branch_id: f.branch_id } : {}),
    }),
    onDone,
  );
  const fe = fieldErrors(s.error);
  return (
    <Card className="mb-6">
      <form onSubmit={s.submit} className="grid gap-4 md:grid-cols-2" noValidate>
        <div className="md:col-span-2"><FormError error={s.error} /></div>
        <Field label="Full name" required error={fe.full_name}><Input value={f.full_name} onChange={(e) => setF({ ...f, full_name: e.target.value })} autoFocus /></Field>
        <Field label="Branch" required error={fe.branch_id}>
          <Select value={f.branch_id} onChange={(e) => setF({ ...f, branch_id: e.target.value })}>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.code} · {b.name}</option>)}
          </Select>
        </Field>
        <div className="flex gap-2 md:col-span-2">
          <Button variant="primary" type="submit" busy={s.busy}>Save</Button>
          <Button type="button" onClick={onDone}>Cancel</Button>
        </div>
      </form>
    </Card>
  );
}

function AgentForm({ branches, onDone }: { branches: { id: string; code: string; name: string }[]; onDone: (inviteToken?: string) => void }) {
  const [f, setF] = useState({ full_name: '', phone: '', agent_code: '', branch_id: branches[0]?.id ?? '' });
  // A ref, not state: onDone runs in the same tick as the request finishes.
  const token = useRef<string | undefined>(undefined);
  const s = useSubmit(async () => {
    const r = await api<{ data: { invite: { delivered: boolean; token?: string } } }>('POST', '/agents', { ...f, agent_code: f.agent_code.trim().toUpperCase() });
    token.current = r.data.invite.token;
  }, () => onDone(token.current));
  const fe = fieldErrors(s.error);
  return (
    <Card className="mb-6">
      <form onSubmit={s.submit} className="grid gap-4 md:grid-cols-2" noValidate>
        <div className="md:col-span-2"><FormError error={s.error} /></div>
        <Field label="Full name" required error={fe.full_name}><Input value={f.full_name} onChange={(e) => setF({ ...f, full_name: e.target.value })} /></Field>
        <Field label="Mobile number" required error={fe.phone} hint="10 digits"><Input inputMode="numeric" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
        <Field label="Agent code" required error={fe.agent_code}><Input value={f.agent_code} onChange={(e) => setF({ ...f, agent_code: e.target.value })} /></Field>
        <Field label="Branch" required error={fe.branch_id}>
          <Select value={f.branch_id} onChange={(e) => setF({ ...f, branch_id: e.target.value })}>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.code} · {b.name}</option>)}
          </Select>
        </Field>
        <div className="flex gap-2 md:col-span-2">
          <Button variant="primary" type="submit" busy={s.busy}>Add agent and send invite</Button>
          <Button type="button" onClick={() => onDone()}>Cancel</Button>
        </div>
      </form>
    </Card>
  );
}

function DeactivateForm({ agent, onDone }: { agent: Agent; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [force, setForce] = useState(false);
  const s = useSubmit(() => api('POST', `/agents/${agent.id}/deactivate`, { reason, force_block: force }), onDone);
  return (
    <Card className="mb-6 border-danger/40">
      <form onSubmit={s.submit} className="space-y-4" noValidate>
        <p className="font-medium">Deactivate {agent.full_name} ({agent.agent_code})?</p>
        <p className="text-sm text-muted">They are signed out at once. Their open assignments must be moved first, unless you block them now and move the work afterwards.</p>
        <FormError error={s.error} />
        <Field label="Reason" required error={fieldErrors(s.error).reason}><Input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-5" checked={force} onChange={(e) => setForce(e.target.checked)} /> Block now even with open work (admins are told)</label>
        <div className="flex gap-2">
          <Button variant="danger" type="submit" busy={s.busy}>Deactivate {agent.agent_code}</Button>
          <Button type="button" onClick={onDone}>Cancel</Button>
        </div>
      </form>
    </Card>
  );
}

export function AssignmentsPage() {
  const agents = useLoad(loadAgents);
  const centers = useLoad(() => api<List<Center>>('GET', '/centers?limit=200').then((r) => r.data));
  const [agentId, setAgentId] = useState('');
  const current = agentId || agents.data?.[0]?.id || '';
  const list = useLoad(() => (current ? api<List<Assignment>>('GET', `/assignments?agent_id=${current}&limit=200`).then((r) => r.data) : Promise.resolve([])), [current]);
  const [centerId, setCenterId] = useState('');
  const [reason, setReason] = useState('');
  const s = useSubmit(() => api('POST', '/assignments', { agent_id: current, targets: [{ type: 'center', id: centerId }], reason }), () => { setReason(''); void list.reload(); });
  const centerName = (id: string | null) => (id ? (centers.data?.find((c) => c.id === id)?.name ?? id) : null);

  if (agents.loading) return <Skeleton />;
  if (agents.error) return <ErrorState error={agents.error} onRetry={agents.reload} />;
  return (
    <>
      <PageHeader title="Agent assignments" crumbs={['Settings']}>Who looks after which center. Group and customer assignments arrive with the screens for groups and customers.</PageHeader>
      {(agents.data ?? []).length === 0 ? <EmptyState title="No agents to assign">Add a field agent first.</EmptyState> : (
        <>
          <Card className="mb-6">
            <form onSubmit={s.submit} className="grid items-end gap-4 md:grid-cols-4" noValidate>
              <div className="md:col-span-4"><FormError error={s.error} /></div>
              <Field label="Agent" required>
                <Select value={current} onChange={(e) => setAgentId(e.target.value)}>
                  {agents.data?.map((a) => <option key={a.id} value={a.id}>{a.agent_code} · {a.full_name}</option>)}
                </Select>
              </Field>
              <Field label="Center" required error={fieldErrors(s.error).targets}>
                <Select value={centerId} onChange={(e) => setCenterId(e.target.value)}>
                  <option value="">Choose a center</option>
                  {centers.data?.map((c) => <option key={c.id} value={c.id}>{c.code} · {c.name}</option>)}
                </Select>
              </Field>
              <Field label="Reason" required error={fieldErrors(s.error).reason}><Input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
              <Button variant="primary" type="submit" busy={s.busy} disabled={!centerId}>Assign center</Button>
            </form>
          </Card>
          {list.loading ? <Skeleton rows={3} /> : list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : (
            <DataTable
              rows={list.data ?? []}
              rowKey={(a) => a.id}
              empty={<EmptyState title="Nothing assigned to this agent">Choose a center above to assign it.</EmptyState>}
              columns={[
                { key: 'what', label: 'Assigned', render: (a) => (a.center_id ? `Center · ${centerName(a.center_id)}` : a.group_id ? 'Group' : 'Customer') },
                { key: 'from', label: 'Since', render: (a) => new Date(a.effective_from).toLocaleDateString('en-IN') },
                { key: 'reason', label: 'Reason', render: (a) => a.reason ?? '—' },
              ]}
            />
          )}
        </>
      )}
    </>
  );
}
