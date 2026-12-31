import { addMoney, counted, typedMoney } from '@newwin/contracts';
import { CHECK_NAME, CONSENT_FOR, neededConsents, requiredChecks } from './loan-checks';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, useNavigate, useParams, useSearchParams } from 'react-router';
import { api, ApiError, uploadFile, type FieldError, type List } from '../api';
import { rupees } from '../components/loan-ui';
import { Button, Card, cx, DataTable, EmptyState, ErrorState, Field, fieldErrors, fmtDateTime, FormError, Input, PageHeader, Select, Skeleton, StatusBadge, useLoad } from '../components/ui';
import { useSession } from '../session';
import { CheckStatus } from '../components/check-status';
import { CustomerForms } from '../components/customer-forms';
import { EvidenceLink } from './disbursement';
import { CenterBox, CenterSelect, loadCenters, meets, type Center } from '../components/center-box';
import { loadOpenBranches } from './organization';

// ---------- Types (§27.12, §27.15, §27.16) ----------
interface Product { id: string; code: string; name: string; loan_type: 'group' | 'individual' | 'business'; is_active: boolean; required_verifications: string[]; default_interest_policy_id: string | null; options: Record<string, { amount: string[]; tenure_weeks: number[] }> }
interface GroupRow { id: string; group_code: string; name: string; status: string; members: number; center_name?: string; photo_file_id: string | null }
interface GroupMember { id: string; customer_id: string; customer_code: string; full_name: string; is_leader: boolean; active: boolean; joined_on: string }
interface GroupDetail { id: string; group_code: string; name: string; status: string; version: number; center_name: string; branch_name: string; main_location: string; photo_file_id: string | null; members: GroupMember[]; leader: { group_member_id: string } | null; applications: { id: string; application_no: string; status: string }[] }
interface MemberState { application_member_id: string; customer_id: string; customer_code: string; full_name: string; requested_amount: string; member_application_no: string; cycle_type: string; missing: string[]; checks: { type: string; status: string; shown: string }[] }
interface AppDetail {
  id: string; application_no: string; loan_type: 'group' | 'individual'; product_id: string; status: string; version: number; requested_total: string; tenure_weeks: number; purpose: string | null;
  product_name: string; group_id: string | null; group_name: string | null; agent_name: string | null; submitted_at: string | null; created_at: string;
  members: MemberState[]; allocated: string; difference: string; missing: (FieldError & { member_id?: string })[]; warnings: { code: string; message: string }[];
  correction: { reason: string | null; requested_at: string | null; items: { id: string; field: string; application_member_id: string | null; resolved_at: string | null }[] };
  editable: { all: boolean; application: string[]; members: Record<string, string[]> };
  options: { amounts: string[]; tenure_weeks: number[] };
}
interface AppRow { id: string; application_no: string; loan_type: string; requested_total: string; status: string; updated_at: string; group_name: string | null; first_borrower: string | null; members: number; product_name: string }

const toApiError = (e: unknown) => (e instanceof ApiError ? e : new ApiError({ code: 'client', title: (e as Error).message, status: 0 }));
const loadApp = (id: string) => api<{ data: AppDetail }>('GET', `/applications/${id}`).then((r) => r.data);
const loadProducts = () => api<List<Product>>('GET', '/products').then((r) => r.data);
/** "100000" or "100000.5" → "100000.00" / "100000.50", as text (no floating point, rule 2). */
const today = () => new Date().toISOString().slice(0, 10);

const STATUS_TONE: Record<string, 'grey' | 'blue' | 'green' | 'amber' | 'red'> = {
  draft: 'grey', submitted: 'blue', verification_pending: 'blue', verification_completed: 'blue', under_review: 'amber', correction_required: 'red', approved: 'green', rejected: 'red',
};
export const AppStatus = ({ status }: { status: string }) => <StatusBadge status={status === 'correction_required' ? 'returned' : status} tone={STATUS_TONE[status]} />;

/** Whether a field may be changed: anything on a draft; on a returned application only flagged items (§15.4). */
function canEdit(app: AppDetail | null, field: string, memberId?: string) {
  if (!app) return true;
  if (app.status === 'draft') return true;
  if (app.status !== 'correction_required') return false;
  if (memberId) return Boolean(app.editable.members[memberId]?.includes(field)) || app.editable.application.includes('members');
  return app.editable.application.includes(field);
}
const flagged = (app: AppDetail | null, field: string, memberId?: string) => app?.status === 'correction_required' && canEdit(app, field, memberId);

function Locked({ app, field, memberId, children }: { app: AppDetail | null; field: string; memberId?: string; children: ReactNode }) {
  const isFlagged = flagged(app, field, memberId);
  const locked = app?.status === 'correction_required' && !isFlagged;
  return (
    <div className={cx(isFlagged && 'rounded-card border-2 border-warning p-2', locked && 'opacity-70')} data-flagged={isFlagged || undefined}>
      {isFlagged && <p className="mb-1 text-xs font-medium text-warning">Flagged for correction</p>}
      {locked && <p className="mb-1 text-xs text-muted">Locked: not flagged for correction</p>}
      {children}
    </div>
  );
}

// ---------- Sales home (§28.6) ----------
const TABS: { key: string; label: string; status?: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'draft', label: 'Drafts', status: 'draft' },
  { key: 'returned', label: 'Returned', status: 'correction_required' },
  { key: 'pending', label: 'Verification', status: 'verification_pending' },
  { key: 'ready', label: 'Ready for review', status: 'verification_completed' },
  { key: 'review', label: 'Under review', status: 'under_review' },
];

export function SalesPage() {
  const { can, session } = useSession();
  const [params, setParams] = useSearchParams();
  const tab = TABS.find((t) => t.key === params.get('tab')) ?? TABS[0]!;
  const list = useLoad(() => api<List<AppRow>>('GET', `/applications?limit=50${tab.status ? `&status=${tab.status}` : ''}`), [tab.key]);
  const ownOnly = session?.sees_all === false;
  return (
    <>
      <PageHeader title={ownOnly ? 'My sales' : 'Sales'} crumbs={['Sales']} />
      <SalesTabs />
      {can('application.write') && (
        <div className="mb-6 grid gap-3 md:grid-cols-3">
          <StartCard to="/sales/new/group" title="Group loan" text="5 steps: group, loan, members, checks, submit" />
          <StartCard to="/sales/new/individual" title="Individual loan" text="3 steps: borrower, loan, check and submit" />
          <div className="rounded-card border border-dashed border-line bg-surface p-4 text-muted" aria-disabled="true">
            <p className="font-semibold">Business loan</p>
            <p className="text-sm">Coming later</p>
          </div>
        </div>
      )}
      <div role="tablist" aria-label="Application status" className="mb-3 flex gap-1 overflow-x-auto">
        {TABS.map((t) => (
          <button key={t.key} role="tab" aria-selected={t.key === tab.key} onClick={() => setParams({ tab: t.key })} className={cx('min-h-11 shrink-0 rounded-[var(--radius-control)] border px-3 text-sm', t.key === tab.key ? 'border-primary bg-primary text-white' : 'border-line')}>
            {t.label}
          </button>
        ))}
      </div>
      {list.loading ? <Skeleton /> : list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : (
        <DataTable
          rows={list.data?.data ?? []}
          rowKey={(a) => a.id}
          empty={<EmptyState title="No applications here">Start a group or individual loan above.</EmptyState>}
          columns={[
            { key: 'no', label: 'Application', render: (a) => <Link className="font-mono text-primary underline" to={`/sales/applications/${a.id}`}>{a.application_no}</Link> },
            { key: 'who', label: 'Group or borrower', render: (a) => a.group_name ?? a.first_borrower ?? '—' },
            { key: 'type', label: 'Type', render: (a) => <span className="capitalize">{a.loan_type}</span> },
            { key: 'amount', label: 'Amount', align: 'right', render: (a) => rupees(a.requested_total) },
            { key: 'members', label: 'Borrowers', align: 'right', render: (a) => a.members },
            { key: 'status', label: 'Status', render: (a) => <AppStatus status={a.status} /> },
            { key: 'updated', label: 'Updated', render: (a) => fmtDateTime(a.updated_at) },
          ]}
        />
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
            { key: 'groups', label: 'Groups', align: 'right', render: (c) => c.groups },
            { key: 'customers', label: 'Customers', align: 'right', render: (c) => c.customers },
            { key: 'pin', label: 'Location', render: (c) => (c.latitude ? 'Pinned' : <span className="text-muted">Not pinned</span>) },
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

function StartCard({ to, title, text }: { to: string; title: string; text: string }) {
  return (
    <Link to={to} className="block rounded-card border border-line bg-surface shadow-card p-4 hover:border-primary">
      <p className="font-semibold text-primary">{title}</p>
      <p className="text-sm text-muted">{text}</p>
    </Link>
  );
}

// ---------- Wizard frame ----------
type Step = { key: string; label: string };
const GROUP_STEPS: Step[] = [
  { key: 'group', label: 'Group' },
  { key: 'loan', label: 'Loan' },
  { key: 'members', label: 'Members' },
  { key: 'check', label: 'Checks' },
  { key: 'submit', label: 'Submit' },
];
const INDIVIDUAL_STEPS: Step[] = [
  { key: 'borrower', label: 'Borrower' },
  { key: 'loan', label: 'Loan' },
  { key: 'review', label: 'Review and submit' },
];
/** Links and saved places from the 6-step wizard still open the right step. */
const OLD_INDIVIDUAL_STEP: Record<string, string> = { profile: 'borrower', nominee: 'review', check: 'review', submit: 'review' };
const stepStore = (id: string) => `nw.sales.step.${id}`;

function Stepper({ steps, current, enabled, onGo }: { steps: Step[]; current: string; enabled: (k: string) => boolean; onGo: (k: string) => void }) {
  useEffect(() => {
    document.querySelector('[aria-current="step"]')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [current]);
  const idx = steps.findIndex((s) => s.key === current);
  return (
    <>
      <ol aria-label="Steps" className="mb-2 flex gap-1 overflow-x-auto text-xs">
        {steps.map((s, i) => (
          <li key={s.key} className="shrink-0">
            <button type="button" disabled={!enabled(s.key)} aria-current={s.key === current ? 'step' : undefined} onClick={() => onGo(s.key)} className={cx('min-h-11 rounded-[var(--radius-control)] border px-3', s.key === current ? 'border-primary bg-primary text-white' : i < idx ? 'border-success text-success' : 'border-line text-muted')}>
              {i + 1}. {s.label}
            </button>
          </li>
        ))}
      </ol>
      <p className="mb-2 text-sm text-muted">Step {idx + 1} of {steps.length}</p>
    </>
  );
}

/** Autosave status line: every save is shown; a failure stays on screen (rule 8). */
function SaveState({ state, error }: { state: 'idle' | 'saving' | 'saved'; error: ApiError | null }) {
  if (error) return <FormError error={error} />;
  return <p className="text-xs text-muted" aria-live="polite">{state === 'saving' ? 'Saving…' : state === 'saved' ? 'All changes saved' : ''}</p>;
}

function CorrectionBanner({ app }: { app: AppDetail }) {
  if (app.status !== 'correction_required') return null;
  return (
    <div role="alert" className="mb-4 rounded-card border border-warning bg-warning/10 p-3 text-sm">
      <p className="font-semibold">Returned for correction</p>
      <p>{app.correction.reason}</p>
      <p className="mt-1 text-muted">Only the flagged items can be changed. Everything else is locked.</p>
    </div>
  );
}

/** Keeps the application, its version and save state together; reloads on a version conflict. */
function useApplication(id: string | undefined) {
  const [app, setApp] = useState<AppDetail | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [saveError, setSaveError] = useState<ApiError | null>(null);
  const [state, setState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const reload = async () => {
    if (!id) return null;
    try {
      const a = await loadApp(id);
      setApp(a);
      return a;
    } catch (e) {
      setError(toApiError(e));
      return null;
    }
  };
  useEffect(() => {
    setApp(null);
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  const save = async (work: (version: number) => Promise<unknown>) => {
    if (!app) return false;
    setState('saving');
    setSaveError(null);
    try {
      await work(app.version);
      await reload();
      setState('saved');
      return true;
    } catch (e) {
      const err = toApiError(e);
      if (err.problem.code === 'version_conflict') {
        await reload();
        setSaveError(new ApiError({ ...err.problem, title: 'This application changed on another screen. The latest version is shown; check it and save again.' }));
      } else setSaveError(err);
      setState('idle');
      return false;
    }
  };
  /** An edit is waiting for its save: say so at once, so nobody leaves thinking it is saved. */
  const markPending = () => setState('saving');
  return { app, setApp, error, setError, reload, save, markPending, saveState: state, saveError };
}

// ---------- Application page: wizard for drafts and returned ones, summary otherwise ----------
export function ApplicationPage() {
  const { id } = useParams();
  const { can } = useSession();
  const a = useApplication(id);
  if (a.error) return <ErrorState error={a.error} onRetry={() => { a.setError(null); void a.reload(); }} />;
  if (!a.app) return <Skeleton />;
  const editable = can('application.write') && (a.app.status === 'draft' || a.app.status === 'correction_required');
  if (!editable) return <ApplicationView app={a.app} onChanged={a.reload} />;
  return a.app.loan_type === 'group' ? <GroupWizard ctl={a} /> : <IndividualWizard ctl={a} />;
}

type Ctl = ReturnType<typeof useApplication>;

function resumeStep(app: AppDetail, steps: Step[]): string {
  const stored = localStorage.getItem(stepStore(app.id));
  if (stored && steps.some((s) => s.key === stored)) return stored;
  if (app.loan_type === 'individual') return 'review';
  if (!app.members.length) return 'members';
  return app.missing.length ? 'check' : 'submit';
}

// ---------- Group wizard (§10.3): 5 steps ----------
export function GroupWizard({ ctl }: { ctl?: Ctl }) {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const app = ctl?.app ?? null;
  const groupId = app?.group_id ?? params.get('group');
  const step = params.get('step') ?? (app ? resumeStep(app, GROUP_STEPS) : groupId ? 'loan' : 'group');
  const go = (s: string) => {
    if (app) localStorage.setItem(stepStore(app.id), s);
    setParams((p) => { p.set('step', s); return p; });
  };
  useEffect(() => {
    if (app) localStorage.setItem(stepStore(app.id), step);
  }, [app, step]);
  const enabled = (k: string) => (app ? true : k === 'group' || (k === 'loan' && Boolean(groupId)));
  return (
    <>
      <PageHeader title={app ? `Group loan ${app.application_no}` : 'New group loan'} crumbs={['Sales', 'Group loan']}>
        {app && <><AppStatus status={app.status} /> · {app.group_name}</>}
      </PageHeader>
      {app && <CorrectionBanner app={app} />}
      <Stepper steps={GROUP_STEPS} current={step} enabled={enabled} onGo={go} />
      <Card>
        {step === 'group' && <GroupStep groupId={groupId} app={app} onChosen={(g) => setParams(g ? { group: g, step: 'group' } : {})} onNext={() => go('loan')} />}
        {step === 'loan' && <LoanStep ctl={ctl} loanType="group" groupId={groupId} onCreated={(newId) => navigate(`/sales/applications/${newId}?step=members`)} onNext={() => go('members')} />}
        {step === 'members' && ctl && app && <MembersStep ctl={ctl} onNext={() => go('check')} />}
        {step === 'check' && ctl && app && <CheckStep ctl={ctl} onGo={go} onNext={() => go('submit')} steps="group" />}
        {step === 'submit' && ctl && app && <SubmitStep ctl={ctl} onGo={go} />}
      </Card>
      <div className="mt-4">
        <Button onClick={() => navigate('/sales')}>Save and close</Button>
      </div>
    </>
  );
}

function GroupStep({ groupId, app, onChosen, onNext }: { groupId: string | null; app: AppDetail | null; onChosen: (id: string) => void; onNext: () => void }) {
  const groups = useLoad(() => api<List<GroupRow>>('GET', '/groups?limit=100').then((r) => r.data.filter((g) => g.status !== 'dissolved')));
  const [creating, setCreating] = useState(false);
  if (groupId) {
    return (
      <>
        <GroupPanel groupId={groupId} />
        <div className="mt-4 flex flex-col gap-2 md:flex-row">
          <Button variant="primary" onClick={onNext}>Continue</Button>
          {!app && <Button onClick={() => onChosen('')}>Choose another group</Button>}
        </div>
      </>
    );
  }
  if (groups.loading) return <Skeleton />;
  if (groups.error) return <ErrorState error={groups.error} onRetry={groups.reload} />;
  return (
    <>
      <h2 className="mb-3 text-lg font-semibold">Choose the group</h2>
      {creating ? <NewGroupForm onCreated={onChosen} onCancel={() => setCreating(false)} /> : (
        <>
          <ul className="mb-4 space-y-2">
            {(groups.data ?? []).map((g) => (
              <li key={g.id}>
                <button type="button" onClick={() => onChosen(g.id)} className="flex min-h-11 w-full items-center justify-between rounded-card border border-line px-3 py-2 text-left hover:border-primary">
                  <span><span className="font-medium">{g.name}</span> <span className="font-mono text-xs text-muted">{g.group_code}</span></span>
                  <span className="text-sm text-muted">{counted(g.members, 'member')}</span>
                </button>
              </li>
            ))}
          </ul>
          {(groups.data ?? []).length === 0 && <EmptyState title="No groups yet">Create the group first.</EmptyState>}
          <Button onClick={() => setCreating(true)}>New group</Button>
        </>
      )}
    </>
  );
}

function NewGroupForm({ onCreated, onCancel }: { onCreated: (id: string) => void; onCancel?: () => void }) {
  const branches = useLoad(loadOpenBranches);
  const [f, setF] = useState({ name: '', branch_id: '', center_id: '', main_location: '', formed_on: today() });
  const branch = branches.data?.find((b) => b.id === f.branch_id) ?? null;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const fe = fieldErrors(error);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ data: { id: string } }>('POST', '/groups', f);
      onCreated(r.data.id);
    } catch (e) {
      setError(toApiError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <Field label="Group name" required error={fe.name}><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
      <Field label="Branch" required error={fe.branch_id ?? branches.error?.message}>
        <Select value={f.branch_id} onChange={(e) => setF({ ...f, branch_id: e.target.value, center_id: '' })}>
          <option value="">Choose</option>
          {branches.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </Select>
      </Field>
      <CenterSelect branch={branch} value={f.center_id} required error={fe.center_id} onChange={(center_id) => setF((x) => ({ ...x, center_id }))} />
      <Field label="Main location" required error={fe.main_location}><Input value={f.main_location} onChange={(e) => setF({ ...f, main_location: e.target.value })} /></Field>
      <Field label="Formed on" required error={fe.formed_on}><Input type="date" value={f.formed_on} max={today()} onChange={(e) => setF({ ...f, formed_on: e.target.value })} /></Field>
      <FormError error={error} />
      <div className="flex flex-col gap-2 md:flex-row">
        <Button variant="primary" type="submit" busy={busy}>Create group</Button>
        {onCancel && <Button onClick={onCancel}>Cancel</Button>}
      </div>
    </form>
  );
}

/** Members, leader and photo of one group (§10.1). Used in step 1 and on the group page. */
export function GroupPanel({ groupId }: { groupId: string }) {
  const { can } = useSession();
  const g = useLoad(() => api<{ data: GroupDetail }>('GET', `/groups/${groupId}`).then((r) => r.data), [groupId]);
  const [error, setError] = useState<ApiError | null>(null);
  const [warnings, setWarnings] = useState<{ code: string; message: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const write = can('group.write');
  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      await g.reload();
    } catch (e) {
      setError(toApiError(e));
    } finally {
      setBusy(false);
    }
  };
  if (g.loading && !g.data) return <Skeleton />;
  if (g.error) return <ErrorState error={g.error} onRetry={g.reload} />;
  const d = g.data!;
  const active = d.members.filter((m) => m.active);
  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold">{d.name}</h2>
        <p className="text-sm text-muted"><span className="font-mono">{d.group_code}</span> · {d.center_name} · {d.main_location}</p>
      </div>
      <div>
        <p className="mb-1 text-sm font-medium">Group photograph</p>
        {d.photo_file_id ? <p className="text-sm text-success">Photo saved ✓</p> : <p className="text-sm text-danger">No group photo yet</p>}
        {write && (
          <label className="mt-2 inline-flex min-h-11 cursor-pointer items-center rounded-card border border-line px-4 text-sm">
            {d.photo_file_id ? 'Replace photo' : 'Add group photo'}
            <input
              type="file"
              accept="image/jpeg,image/png"
              capture="environment"
              className="sr-only"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void run(async () => {
                  const fileId = await uploadFile(file, file.name, 'photo');
                  await api('PATCH', `/groups/${groupId}`, { version: d.version, photo_file_id: fileId });
                });
              }}
            />
          </label>
        )}
      </div>
      <div>
        <p className="mb-2 text-sm font-medium">Members ({active.length}) and leader</p>
        <ul className="space-y-2">
          {active.map((m) => (
            <li key={m.id} className="flex items-center justify-between gap-2 rounded-card border border-line p-2">
              <span>
                <span className="font-medium">{m.full_name}</span> <span className="font-mono text-xs text-muted">{m.customer_code}</span>
                {m.is_leader && <StatusBadge status="leader" tone="green" />}
              </span>
              {write && !m.is_leader && <Button variant="ghost" disabled={busy} onClick={() => void run(() => api('PUT', `/groups/${groupId}/leader`, { group_member_id: m.id }))}>Make leader</Button>}
            </li>
          ))}
        </ul>
        {active.length > 0 && !d.leader && <p className="mt-2 text-sm text-danger">Choose the group leader.</p>}
      </div>
      {write && <AddMember onAdd={(customerId) => run(async () => {
        const r = await api<{ warnings?: { code: string; message: string }[] }>('POST', `/groups/${groupId}/members`, { customer_id: customerId, joined_on: today() });
        setWarnings(r.warnings ?? []);
      })} busy={busy} exclude={active.map((m) => m.customer_id)} />}
      {warnings.map((w) => <p key={w.code} role="status" className="rounded-card bg-warning/10 p-2 text-sm text-warning">{w.message}</p>)}
      <FormError error={error} />
    </div>
  );
}

function AddMember({ onAdd, busy, exclude }: { onAdd: (customerId: string) => Promise<void>; busy: boolean; exclude: string[] }) {
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<{ id: string; customer_code: string; full_name: string }[] | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const search = async () => {
    setError(null);
    try {
      setRows((await api<List<{ id: string; customer_code: string; full_name: string }>>('GET', `/customers?limit=10&q=${encodeURIComponent(q.trim())}`)).data);
    } catch (e) {
      setError(toApiError(e));
    }
  };
  return (
    <div>
      <p className="mb-1 text-sm font-medium">Add a member</p>
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void search(); }}>
        <Input aria-label="Find customer" placeholder="Name, customer ID or mobile" value={q} onChange={(e) => setQ(e.target.value)} />
        <Button type="submit">Find</Button>
      </form>
      <FormError error={error} />
      {rows && (
        <ul className="mt-2 space-y-1">
          {rows.length === 0 && <li className="text-sm text-muted">No customer matches. <Link className="text-primary underline" to="/customers/new">Register a customer</Link></li>}
          {rows.filter((r) => !exclude.includes(r.id)).map((r) => (
            <li key={r.id} className="flex items-center justify-between gap-2">
              <span className="text-sm">{r.full_name} <span className="font-mono text-xs text-muted">{r.customer_code}</span></span>
              <Button variant="ghost" busy={busy} onClick={() => void onAdd(r.id).then(() => setRows(null))}>Add</Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Amount, duration and purpose. Creates the application on a new wizard; autosaves after that. */
function LoanStep({ ctl, loanType, groupId, customerId, onCreated, onNext }: { ctl?: Ctl; loanType: 'group' | 'individual'; groupId?: string | null; customerId?: string | null; onCreated: (id: string) => void; onNext: () => void }) {
  const app = ctl?.app ?? null;
  const products = useLoad(loadProducts);
  const product = products.data?.find((p) => p.loan_type === loanType && p.is_active);
  const opts = app?.options ?? { amounts: product?.options.crm_requested?.amount ?? [], tenure_weeks: product?.options.crm_requested?.tenure_weeks ?? [] };
  const [f, setF] = useState({ requested_total: app?.requested_total ?? '', tenure_weeks: app ? String(app.tenure_weeks) : '', purpose: app?.purpose ?? '' });
  // Decision 0009 and A7: the Branch Manager may name the field agent who looks after the loan, filled in when one answers for the borrower. A borrower without an agent is served by the office.
  const { session } = useSession();
  const chooseAgent = session?.sees_all !== false && !app;
  const targetId = loanType === 'group' ? groupId : customerId;
  const target = loanType === 'group' ? `group_id=${groupId}` : `customer_id=${customerId}`;
  const agents = useLoad(
    () => (chooseAgent ? api<List<{ id: string; full_name: string; status: string }>>('GET', '/agents?status=active&limit=200').then((r) => r.data) : Promise.resolve([])),
    [chooseAgent],
  );
  const responsible = useLoad(
    () => (chooseAgent && targetId ? api<{ data: { id: string; full_name: string } | null }>('GET', `/applications/responsible-agent?${target}`).then((r) => r.data) : Promise.resolve(null)),
    [chooseAgent, target],
  );
  const [agentId, setAgentId] = useState('');
  useEffect(() => {
    if (responsible.data) setAgentId((cur) => cur || responsible.data!.id);
  }, [responsible.data]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const fe = fieldErrors(error ?? ctl?.saveError ?? null);

  const autosave = (field: 'requested_total' | 'tenure_weeks' | 'purpose', value: string) => {
    if (!app || !ctl || !value) return;
    const current = field === 'tenure_weeks' ? String(app.tenure_weeks) : (app[field] ?? '');
    if (current === (field === 'requested_total' ? typedMoney(value) : value)) return;
    void ctl.save((version) => api('PATCH', `/applications/${app.id}`, { version, [field]: field === 'tenure_weeks' ? Number(value) : field === 'requested_total' ? typedMoney(value) : value }));
  };
  const create = async () => {
    if (!product) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ data: { id: string } }>('POST', '/applications', {
        product_id: product.id,
        ...(loanType === 'group' ? { group_id: groupId } : { customer_id: customerId }),
        requested_total: typedMoney(f.requested_total),
        tenure_weeks: Number(f.tenure_weeks),
        purpose: f.purpose,
        ...(chooseAgent && agentId ? { agent_id: agentId } : {}),
      });
      onCreated(r.data.id);
    } catch (e) {
      setError(toApiError(e));
    } finally {
      setBusy(false);
    }
  };
  if (products.loading || agents.loading || responsible.loading) return <Skeleton />;
  if (products.error) return <ErrorState error={products.error} onRetry={products.reload} />;
  if (agents.error) return <ErrorState error={agents.error} onRetry={agents.reload} />;
  if (responsible.error) return <ErrorState error={responsible.error} onRetry={responsible.reload} />;
  if (!product && !app) return <EmptyState title="No active product">No {loanType} loan product is active yet. An admin must confirm its terms first.</EmptyState>;
  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (app) onNext(); else void create(); }}>
      <p className="text-sm text-muted">{app?.product_name ?? product?.name}</p>
      {chooseAgent && (
        <Field label="Field Executive" error={fe.agent_id} hint={responsible.data ? `Filled in: ${responsible.data.full_name} serves this ${loanType === 'group' ? 'group' : 'borrower'}` : 'Optional. Leave it empty when the office looks after this loan.'}>
          <Select value={agentId} onChange={(e) => setAgentId(e.target.value)}>
            <option value="">No Field Executive</option>
            {(agents.data ?? []).map((a) => <option key={a.id} value={a.id}>{a.full_name}</option>)}
          </Select>
        </Field>
      )}
      {app && session?.sees_all !== false && (
        <p className="text-sm"><span className="text-muted">Field Executive</span> <span className="font-medium">{app.agent_name ?? 'None, the office looks after it'}</span></p>
      )}
      <Locked app={app} field="requested_total">
        <Field label={loanType === 'group' ? 'Group total amount' : 'Loan amount'} required error={fe.requested_total}>
          {loanType === 'group' ? (
            <Input inputMode="decimal" value={f.requested_total} disabled={!canEdit(app, 'requested_total')} onChange={(e) => setF({ ...f, requested_total: e.target.value })} onBlur={(e) => autosave('requested_total', e.target.value)} />
          ) : (
            <Select value={f.requested_total} disabled={!canEdit(app, 'requested_total')} onChange={(e) => { setF({ ...f, requested_total: e.target.value }); autosave('requested_total', e.target.value); }}>
              <option value="">Choose…</option>
              {opts.amounts.map((a) => <option key={a} value={a}>{rupees(a)}</option>)}
            </Select>
          )}
        </Field>
      </Locked>
      <Locked app={app} field="tenure_weeks">
        <Field label="Duration" required error={fe.tenure_weeks}>
          <Select value={f.tenure_weeks} disabled={!canEdit(app, 'tenure_weeks')} onChange={(e) => { setF({ ...f, tenure_weeks: e.target.value }); autosave('tenure_weeks', e.target.value); }}>
            <option value="">Choose…</option>
            {opts.tenure_weeks.map((t) => <option key={t} value={t}>{counted(Number(t), 'week')}</option>)}
          </Select>
        </Field>
      </Locked>
      {loanType === 'individual' && <WeeklyEstimate policyId={(app ? products.data?.find((x) => x.id === app.product_id) : product)?.default_interest_policy_id ?? null} amount={f.requested_total} weeks={f.tenure_weeks} />}
      <Locked app={app} field="purpose">
        <Field label="Purpose" required error={fe.purpose}>
          <Input value={f.purpose} disabled={!canEdit(app, 'purpose')} onChange={(e) => setF({ ...f, purpose: e.target.value })} onBlur={(e) => autosave('purpose', e.target.value)} />
        </Field>
      </Locked>
      <FormError error={error} />
      {ctl && <SaveState state={ctl.saveState} error={ctl.saveError} />}
      <Button variant="primary" type="submit" busy={busy} className="w-full md:w-auto">{app ? 'Continue' : 'Save and continue'}</Button>
    </form>
  );
}

/** Per-member amounts with a running total and difference (§10.3 "Amounts"). Saves after each change. */
function MembersStep({ ctl, onNext }: { ctl: Ctl; onNext: () => void }) {
  const app = ctl.app!;
  const group = useLoad(() => api<{ data: GroupDetail }>('GET', `/groups/${app.group_id}`).then((r) => r.data), [app.group_id]);
  const initial = useMemo(() => Object.fromEntries(app.members.map((m) => [m.customer_id, m.requested_amount])), [app.members]);
  const [amounts, setAmounts] = useState<Record<string, string>>(initial);
  const [included, setIncluded] = useState<Set<string>>(new Set(app.members.map((m) => m.customer_id)));
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => {
    // Every active member must be on a group application (§15.3 check 8), so a draft lists them all.
    if (group.data && app.status === 'draft') setIncluded((cur) => new Set([...cur, ...group.data!.members.filter((m) => m.active).map((m) => m.customer_id)]));
  }, [group.data, app.status]);

  const schedule = (nextAmounts: Record<string, string>, nextIncluded: Set<string>) => {
    window.clearTimeout(timer.current);
    ctl.markPending();
    timer.current = window.setTimeout(() => {
      const members = [...nextIncluded].filter((c) => nextAmounts[c]).map((c) => ({ customer_id: c, requested_amount: nextAmounts[c]! }));
      void ctl.save(() => api('PUT', `/applications/${app.id}/members`, { members }));
    }, 500);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);

  if (group.loading && !group.data) return <Skeleton />;
  if (group.error) return <ErrorState error={group.error} onRetry={group.reload} />;
  const active = group.data!.members.filter((m) => m.active);
  const allocated = addMoney([...included].map((c) => amounts[c] ?? '0'));
  const diff = Number(app.requested_total) - Number(allocated);
  const membership = canEdit(app, 'members');
  return (
    <div className="space-y-3">
      <div className={cx('sticky top-0 z-10 rounded-card border p-3 text-sm', diff === 0 ? 'border-success bg-success/10' : 'border-warning bg-warning/10')} aria-live="polite">
        <p>Allocated <strong className="tabular">{rupees(allocated)}</strong> of <strong className="tabular">{rupees(app.requested_total)}</strong></p>
        <p className="font-medium">{diff === 0 ? 'Amounts match the group total' : `${rupees(Math.abs(diff))} ${diff > 0 ? 'short' : 'over'}`}</p>
      </div>
      <ul className="space-y-2">
        {active.map((m) => {
          const state = app.members.find((x) => x.customer_id === m.customer_id);
          const on = included.has(m.customer_id);
          const amountEditable = state ? canEdit(app, 'requested_amount', state.application_member_id) : membership;
          return (
            <li key={m.id} className="rounded-card border border-line p-3" data-testid={`member-${m.customer_code}`}>
              <div className="flex items-start justify-between gap-2">
                <label className="flex items-center gap-2">
                  <input type="checkbox" className="size-5" checked={on} disabled={!membership} onChange={(e) => {
                    const next = new Set(included);
                    if (e.target.checked) next.add(m.customer_id); else next.delete(m.customer_id);
                    setIncluded(next);
                    schedule(amounts, next);
                  }} />
                  <span>
                    <span className="font-medium">{m.full_name}</span>
                    {m.is_leader && <> <StatusBadge status="leader" tone="green" /></>}
                    <span className="block font-mono text-xs text-muted">{state?.member_application_no ?? m.customer_code}</span>
                  </span>
                </label>
              </div>
              {on && (
                <Locked app={app} field="requested_amount" memberId={state?.application_member_id}>
                  <Field label={`Amount for ${m.full_name}`}>
                    <Select aria-label={`Amount for ${m.full_name}`} value={amounts[m.customer_id] ?? ''} disabled={!amountEditable} onChange={(e) => {
                      const next = { ...amounts, [m.customer_id]: e.target.value };
                      setAmounts(next);
                      schedule(next, included);
                    }}>
                      <option value="">Choose…</option>
                      {app.options.amounts.map((a) => <option key={a} value={a}>{rupees(a)}</option>)}
                    </Select>
                  </Field>
                </Locked>
              )}
              {state && state.missing.length > 0 && <p className="mt-1 text-xs text-danger">Missing: {state.missing.join(', ')}</p>}
              {state && state.missing.length === 0 && <p className="mt-1 text-xs text-success">Complete ✓</p>}
            </li>
          );
        })}
      </ul>
      <SaveState state={ctl.saveState} error={ctl.saveError} />
      <Button variant="primary" className="w-full md:w-auto" onClick={onNext}>Continue</Button>
    </div>
  );
}

const DOC_FOR: Record<string, string> = { aadhaar: 'aadhaar_front', voter_id: 'voter_id_front' };

/** §15.3 problems listed together, each linked to where it is fixed; checks can be started here. */
function CheckStep({ ctl, onGo, onNext, steps }: { ctl: Ctl; onGo: (s: string) => void; onNext?: () => void; steps: 'group' | 'individual' }) {
  const app = ctl.app!;
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [consentFor, setConsentFor] = useState<string | null>(null);
  const member = (id?: string) => app.members.find((m) => m.application_member_id === id);
  const fixLink = (e: FieldError & { member_id?: string }): ReactNode => {
    const m = member(e.member_id);
    if (e.field === 'requested_amount' || e.field === 'requested_total' || e.field === 'members') return <button className="text-primary underline" onClick={() => onGo(steps === 'group' ? 'members' : 'loan')}>Fix</button>;
    if (e.field === 'leader' || e.field.startsWith('group')) return <button className="text-primary underline" onClick={() => onGo('group')}>Fix</button>;
    if (e.field === 'tenure_weeks') return <button className="text-primary underline" onClick={() => onGo('loan')}>Fix</button>;
    if (m && e.field === 'income') return <Link className="shrink-0 text-primary underline" to={`${completeLink(m.customer_id)}&part=income`}>Fix</Link>;
    if (m) return <Link className="shrink-0 text-primary underline" to={completeLink(m.customer_id)}>Fix</Link>;
    return null;
  };
  const startCheck = async (m: MemberState, type: string) => {
    setBusy(`${m.customer_id}:${type}`);
    setError(null);
    setConsentFor(m.customer_id);
    try {
      const profile = (await api<{ data: { consents: { id: string; purpose: string; withdrawn_at: string | null }[]; documents: { id: string; document_type: string }[] } }>('GET', `/customers/${m.customer_id}`)).data;
      const consent = profile.consents.find((c) => c.purpose === CONSENT_FOR[type] && !c.withdrawn_at);
      const doc = DOC_FOR[type] ? profile.documents.find((d) => d.document_type === DOC_FOR[type]) : undefined;
      // No consent: the server answers 422 consent_required, shown below.
      await api('POST', '/verifications', { customer_id: m.customer_id, verification_type: type, consent_id: consent?.id ?? '00000000-0000-4000-8000-000000000000', ...(doc ? { subject_document_id: doc.id } : {}) });
      await ctl.reload();
    } catch (e) {
      setError(toApiError(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="space-y-4">
      <h2 className="text-lg font-semibold">Before submitting</h2>
      {app.missing.length === 0 ? <p className="rounded-card bg-success/10 p-3 text-success">Everything needed is in place.</p> : (
        <ul className="space-y-2" aria-label="Problems to fix">
          {app.missing.map((e, i) => (
            <li key={i} className="flex items-start justify-between gap-2 rounded-card border border-danger/40 p-2 text-sm">
              <span>{e.message}</span>
              {fixLink(e)}
            </li>
          ))}
        </ul>
      )}
      {app.warnings.map((w) => <p key={w.code} className="rounded-card bg-warning/10 p-2 text-sm text-warning">{w.message}</p>)}
      <div>
        <h3 className="mb-2 font-medium">Checks</h3>
        <ul className="space-y-2">
          {app.members.flatMap((m) => m.checks.map((c) => (
            <li key={`${m.customer_id}-${c.type}`} className="flex items-center justify-between gap-2 text-sm">
              <span>{m.full_name} · <span className="uppercase">{c.type.replace('_', ' ')}</span></span>
              <span className="flex items-center gap-2">
                <CheckStatus shown={c.shown} />
                {(['not_submitted', 'pending', 'failed', 'expired'].includes(c.status) || (c.type === 'aadhaar' && c.status === 'rejected')) && <Button variant="ghost" busy={busy === `${m.customer_id}:${c.type}`} onClick={() => void startCheck(m, c.type)}>Start check</Button>}
              </span>
            </li>
          )))}
        </ul>
      </div>
      <FormError error={error} />
      {error?.problem.code === 'consent_required' && consentFor && <p className="text-sm"><Link className="text-primary underline" to={completeLink(consentFor)}>Record the consent on the customer’s page</Link>, then start the check again.</p>}
      {onNext && <Button variant="primary" className="w-full md:w-auto" onClick={onNext}>Continue</Button>}
    </div>
  );
}

/** Last step: the numbers each borrower gets, and the submission (§10.3, decision 3). */
function SubmitStep({ ctl, onGo }: { ctl: Ctl; onGo: (s: string) => void }) {
  const app = ctl.app!;
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await api('POST', `/applications/${app.id}/submit`, { version: app.version });
      localStorage.removeItem(stepStore(app.id));
      navigate(`/sales/applications/${app.id}?submitted=1`);
      await ctl.reload();
    } catch (e) {
      setError(toApiError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-4">
      <h2 className="text-lg font-semibold">{app.status === 'correction_required' ? 'Resubmit' : 'Submit'} {app.application_no}</h2>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-muted">Amount</dt><dd className="tabular">{rupees(app.requested_total)}</dd>
        <dt className="text-muted">Duration</dt><dd>{counted(app.tenure_weeks, 'week')}</dd>
        <dt className="text-muted">Purpose</dt><dd>{app.purpose}</dd>
      </dl>
      <table className="w-full text-left text-sm">
        <thead className="text-xs text-muted"><tr><th className="py-1">Borrower number</th><th>Name</th><th className="text-right">Amount</th></tr></thead>
        <tbody>
          {app.members.map((m) => (
            <tr key={m.application_member_id} className="border-t border-line">
              <td className="py-2 font-mono text-xs">{m.member_application_no}</td>
              <td>{m.full_name}</td>
              <td className="text-right tabular">{rupees(m.requested_amount)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="rounded-card bg-info/10 p-2 text-sm text-info">The application form is saved for each borrower when you submit, if the form is switched on. You can download it from this application and from the customer’s page at any time. The loan card comes after payment.</p>
      {app.missing.length > 0 && <p className="text-sm text-danger">{counted(app.missing.length, 'problem')} {app.missing.length === 1 ? 'remains' : 'remain'}. <button className="underline" onClick={() => { onGo(app.loan_type === 'individual' ? 'review' : 'check'); window.scrollTo({ top: 0, behavior: 'smooth' }); }}>See the list</button></p>}
      <FormError error={error} />
      <Button variant="primary" busy={busy} className="w-full md:w-auto" onClick={() => void submit()}>{app.status === 'correction_required' ? 'Resubmit application' : 'Submit application'}</Button>
    </div>
  );
}

// ---------- Individual wizard: 3 steps ----------
/** The one-page customer screen, with a way back to where the agent was. */
const completeLink = (customerId: string) => `/customers/${customerId}/complete?back=${encodeURIComponent(window.location.pathname + window.location.search)}`;

export function IndividualWizard({ ctl }: { ctl?: Ctl }) {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const app = ctl?.app ?? null;
  const customerId = app?.members[0]?.customer_id ?? params.get('customer');
  const asked = params.get('step');
  const step = (asked && (OLD_INDIVIDUAL_STEP[asked] ?? asked)) ?? (app ? resumeStep(app, INDIVIDUAL_STEPS) : customerId ? 'loan' : 'borrower');
  const go = (s: string) => setParams((p) => { p.set('step', s); return p; });
  useEffect(() => {
    if (app) localStorage.setItem(stepStore(app.id), step);
  }, [app, step]);
  const enabled = (k: string) => (app ? true : k === 'borrower' || (Boolean(customerId) && k === 'loan'));
  return (
    <>
      <PageHeader title={app ? `Individual loan ${app.application_no}` : 'New individual loan'} crumbs={['Sales', 'Individual loan']}>
        {app && <><AppStatus status={app.status} /> · {app.members[0]?.full_name}</>}
      </PageHeader>
      {app && <CorrectionBanner app={app} />}
      <Stepper steps={INDIVIDUAL_STEPS} current={step} enabled={enabled} onGo={go} />
      <Card>
        {step === 'borrower' && <BorrowerStep chosen={customerId} locked={Boolean(app)} onChosen={(c) => setParams({ customer: c, step: 'borrower' })} onNext={() => go('loan')} />}
        {step === 'loan' && <LoanStep ctl={ctl} loanType="individual" customerId={customerId} onCreated={(newId) => navigate(`/sales/applications/${newId}?step=review`)} onNext={() => go('review')} />}
        {step === 'review' && ctl && app && <ReviewStep ctl={ctl} onGo={go} />}
      </Card>
      <div className="mt-4"><Button onClick={() => navigate('/sales')}>Save and close</Button></div>
    </>
  );
}

/** What each unfinished part of a profile means, in the agent's words. */
const READINESS_WORDS: Record<string, string> = {
  personal: 'Gender, marital status and occupation',
  consent: 'Loan processing consent',
  address: 'Years at the address, and own or rented',
  identity: 'Photo and Aadhaar',
  household: 'Household and income',
  nominee: 'Nominee',
};
interface Readiness { aadhaar_check: { enough: boolean; why: string | null }; id: string; full_name: string; customer_code: string; documents: { document_type: string }[]; consents: { purpose: string; withdrawn_at: string | null }[]; readiness: { steps: { step: string; done: boolean }[] } }

function BorrowerStep({ chosen, locked, onChosen, onNext }: { chosen: string | null; locked: boolean; onChosen: (id: string) => void; onNext: () => void }) {
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const list = useLoad(() => api<List<{ id: string; customer_code: string; full_name: string; status: string }>>('GET', `/customers?limit=20${search ? `&q=${encodeURIComponent(search)}` : ''}`), [search]);
  if (locked) return <p className="text-sm">The borrower is fixed once the application exists.</p>;
  return (
    <>
      <h2 className="mb-3 text-lg font-semibold">Choose the borrower</h2>
      {chosen && <BorrowerReadiness key={chosen} customerId={chosen} onNext={onNext} />}
      <form className="mb-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); setSearch(q.trim()); }}>
        <Input aria-label="Find customer" placeholder="Name, customer ID or mobile" value={q} onChange={(e) => setQ(e.target.value)} />
        <Button type="submit">Find</Button>
      </form>
      {list.loading ? <Skeleton /> : list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : (
        <ul className="space-y-2">
          {(list.data?.data ?? []).filter((c) => c.status === 'active').map((c) => (
            <li key={c.id}>
              <button type="button" onClick={() => onChosen(c.id)} aria-pressed={chosen === c.id} className={cx('flex min-h-11 w-full items-center justify-between rounded-card border px-3 text-left', chosen === c.id ? 'border-primary bg-primary-soft' : 'border-line')}>
                <span>{c.full_name}</span><span className="font-mono text-xs text-muted">{c.customer_code}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** The chosen borrower: ready, or what is still missing, in plain words, with the way to finish it. */
function BorrowerReadiness({ customerId, onNext }: { customerId: string; onNext: () => void }) {
  const p = useLoad(() => api<{ data: Readiness }>('GET', `/customers/${customerId}`).then((r) => r.data), [customerId]);
  const products = useLoad(loadProducts);
  if (p.loading || products.loading) return <Skeleton rows={2} />;
  if (p.error) return <ErrorState error={p.error} onRetry={p.reload} />;
  if (products.error) return <ErrorState error={products.error} onRetry={products.reload} />;
  const d = p.data!;
  const checks = requiredChecks(products.data ?? [], 'individual');
  const missing = d.readiness.steps.filter((s) => !s.done && READINESS_WORDS[s.step]).map((s) => READINESS_WORDS[s.step]!);
  if (!d.aadhaar_check.enough) missing.push(`Aadhaar: ${d.aadhaar_check.why}`);
  if (checks.includes('pan') && !d.documents.some((x) => x.document_type === 'pan')) missing.push('PAN card (this loan checks the PAN)');
  for (const n of neededConsents(checks)) {
    if (!d.consents.some((c) => c.purpose === n.purpose && !c.withdrawn_at)) missing.push(`Consent for the ${CHECK_NAME[n.check] ?? n.check} check`);
  }
  return (
    <div className={cx('mb-4 rounded-card border p-3', missing.length ? 'border-warning bg-warning/10' : 'border-success bg-success/10')} aria-live="polite">
      <p className="font-semibold">{d.full_name} <span className="font-mono text-xs text-muted">{d.customer_code}</span></p>
      {missing.length ? (
        <>
          <p className="mt-1 text-sm">⚠ {counted(missing.length, 'thing')} to finish before the loan can be submitted:</p>
          <ul className="mt-1 list-disc pl-5 text-sm">{missing.map((m) => <li key={m}>{m}</li>)}</ul>
          <div className="mt-3 flex flex-col gap-2 md:flex-row">
            <Link to={completeLink(customerId)}><Button variant="primary" className="w-full md:w-auto">Finish profile</Button></Link>
            <Button onClick={onNext}>Fill in the loan first</Button>
          </div>
        </>
      ) : (
        <>
          <p className="mt-1 text-sm text-success">✓ Profile complete</p>
          <Button variant="primary" className="mt-3 w-full md:w-auto" onClick={onNext}>Continue</Button>
        </>
      )}
    </div>
  );
}

interface Preview { policy: { code: string; is_dummy: boolean }; regular_instalment: string; total_payable: string; interest_total: string; processing_fee: string }

/** The weekly amount from the approved rate, worked out by the server's finance engine. Nothing is saved. */
function WeeklyEstimate({ policyId, amount, weeks }: { policyId: string | null; amount: string; weeks: string }) {
  const firstDue = new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10);
  const ready = Boolean(policyId && amount && weeks);
  const est = useLoad(
    () => (ready ? api<{ data: Preview }>('POST', '/policies/preview', { policy_id: policyId, principal: typedMoney(amount), tenure_weeks: Number(weeks), first_due_date: firstDue }).then((r) => r.data) : Promise.resolve(null)),
    [policyId, amount, weeks],
  );
  if (!policyId) return <p className="rounded-card bg-warning/10 p-2 text-sm text-warning">No approved interest rate is set for this product, so the weekly amount cannot be shown.</p>;
  if (!ready) return null;
  const working = <p className="text-sm text-muted">Working out the weekly amount…</p>;
  if (est.loading) return working;
  if (est.error) return <p role="alert" className="rounded-card bg-warning/10 p-2 text-sm text-warning">Weekly amount not available: {est.error.problem.status === 404 ? 'the interest rate is not approved yet.' : est.error.message}</p>;
  // Right after the amount or duration changes, the earlier (empty) result is still held until the new one arrives.
  if (!est.data) return working;
  const e = est.data;
  return (
    <div className="rounded-card border border-primary/30 bg-primary-soft p-3 text-sm" aria-live="polite">
      <p>Weekly payment about <strong className="tabular text-base">{rupees(e.regular_instalment)}</strong> for {counted(Number(weeks), 'week')}</p>
      <p className="text-muted">Total to repay {rupees(e.total_payable)} (interest {rupees(e.interest_total)}) · processing fee {rupees(e.processing_fee)}</p>
      <p className="text-xs text-muted">From the approved rate {e.policy.code}{e.policy.is_dummy ? ' (DUMMY, for testing only)' : ''}. The exact schedule is fixed when the money goes out.</p>
    </div>
  );
}

/** Step 3: the loan, the nominee, anything still missing, the checks, and the submit button together. */
function ReviewStep({ ctl, onGo }: { ctl: Ctl; onGo: (s: string) => void }) {
  const app = ctl.app!;
  const m = app.members[0];
  const p = useLoad(() => api<{ data: { nominees: { id: string; full_name: string; relationship: string; is_current: boolean }[]; guarantors: { id: string; full_name: string; relationship: string }[] } }>('GET', `/customers/${m!.customer_id}`).then((r) => r.data), [m?.customer_id]);
  if (!m) return <EmptyState title="No borrower">Go back to step 1.</EmptyState>;
  if (p.loading) return <Skeleton />;
  if (p.error) return <ErrorState error={p.error} onRetry={p.reload} />;
  const nominee = p.data!.nominees.find((n) => n.is_current);
  return (
    <div className="space-y-6">
      <section className="space-y-1 text-sm">
        <p><span className="text-muted">Nominee</span> {nominee ? <span className="font-medium">{nominee.full_name} ({nominee.relationship})</span> : <span className="text-danger">none yet</span>} <Link className="ml-2 text-primary underline" to={completeLink(m.customer_id)}>{nominee ? 'Change' : 'Add'}</Link></p>
        {p.data!.guarantors.length > 0 && <p><span className="text-muted">Guarantor</span> {p.data!.guarantors.map((g) => `${g.full_name} (${g.relationship})`).join(', ')}</p>}
      </section>
      <CheckStep ctl={ctl} onGo={onGo} steps="individual" />
      <div className="border-t border-line pt-4"><SubmitStep ctl={ctl} onGo={onGo} /></div>
    </div>
  );
}

// ---------- Summary, history and the admin review actions (§15.4, decision 0003) ----------
const ITEM_LABEL: Record<string, string> = {
  requested_total: 'Total amount', tenure_weeks: 'Duration', purpose: 'Purpose', proposed_first_due_date: 'First due date', members: 'Member list',
  requested_amount: 'Amount', nominee: 'Nominee', guarantor: 'Guarantor', income: 'Income', address: 'Address', documents: 'Documents', photo: 'Photo', personal: 'Personal details',
};

function ApplicationView({ app, onChanged }: { app: AppDetail; onChanged: () => Promise<unknown> }) {
  const { can } = useSession();
  const [params] = useSearchParams();
  const history = useLoad(() => api<List<{ action: string; to_status: string | null; reason: string | null; acted_at: string; actor: string }>>('GET', `/applications/${app.id}/history`), [app.id, app.status]);
  return (
    <>
      <PageHeader title={app.application_no} crumbs={['Sales', 'Application']}>
        <AppStatus status={app.status} /> · {app.product_name} · {app.group_name ?? app.members[0]?.full_name}
      </PageHeader>
      {params.get('submitted') && <p role="status" className="mb-4 rounded-card bg-success/10 p-3 text-success">Submitted. Each borrower's number is listed below.</p>}
      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-muted">Amount</dt><dd className="tabular">{rupees(app.requested_total)}</dd>
            <dt className="text-muted">Duration</dt><dd>{counted(app.tenure_weeks, 'week')}</dd>
            <dt className="text-muted">Purpose</dt><dd>{app.purpose}</dd>
            <dt className="text-muted">Field Executive</dt><dd>{app.agent_name ?? 'None'}</dd>
            <dt className="text-muted">Submitted</dt><dd>{fmtDateTime(app.submitted_at)}</dd>
          </dl>
          <table className="mt-4 w-full text-left text-sm">
            <tbody>
              {app.members.map((m) => (
                <tr key={m.application_member_id} className="border-t border-line">
                  <td className="py-2 font-mono text-xs">{m.member_application_no}</td>
                  <td>{m.full_name}</td>
                  <td className="text-right tabular">{rupees(m.requested_amount)}</td>
                  <td className="pl-2">{m.checks.map((c) => <CheckStatus key={c.type} name={c.type === 'pan' ? 'PAN' : c.type.replace(/_/g, ' ')} shown={c.shown} />)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
        <Card>
          <h2 className="mb-2 font-semibold">History</h2>
          {history.loading ? <Skeleton rows={3} /> : history.error ? <ErrorState error={history.error} onRetry={history.reload} /> : (
            <ol className="space-y-2 text-sm">
              {(history.data?.data ?? []).map((h, i) => (
                <li key={i}><span className="font-medium capitalize">{h.action.replace(/_/g, ' ')}</span> · {h.actor} · {fmtDateTime(h.acted_at)}{h.reason && <span className="block text-muted">{h.reason}</span>}</li>
              ))}
            </ol>
          )}
        </Card>
      </div>
      <ApplicationForms app={app} corrections={(history.data?.data ?? []).filter((h) => h.action === 'correction_requested').map((h) => h.acted_at)} />
      {can('approval.decide') && <ReviewActions app={app} onChanged={onChanged} />}
    </>
  );
}

interface FormDoc { id: string; document_no: string; status: string; error_message: string | null; file_id: string | null; loan_id: string | null; application_member_id: string | null; generated_at: string; template_code: string }

/**
 * E5 (§33.4): the application form as submitted, one PDF per borrower and submission (v1, v2…).
 * Earlier versions stay; a version followed by a return says so.
 */
function ApplicationForms({ app, corrections }: { app: AppDetail; corrections: string[] }) {
  const docs = useLoad(() => api<{ data: FormDoc[] }>('GET', `/documents/generated?application_id=${app.id}`).then((r) => r.data), [app.id, app.status]);
  useEffect(() => {
    if (!docs.data?.some((d) => d.status === 'queued')) return;
    const t = setTimeout(() => void docs.reload(), 2000);
    return () => clearTimeout(t);
  }, [docs.data]); // eslint-disable-line react-hooks/exhaustive-deps
  if (app.status === 'draft' && !docs.data?.length) return null;
  const forms = (docs.data ?? []).filter((d) => d.template_code === 'INCOME_GEN_APPLICATION' && !d.loan_id).sort((a, b) => a.generated_at.localeCompare(b.generated_at));
  const rows = app.members.flatMap((m) => {
    const mine = forms.filter((f) => f.application_member_id === m.application_member_id);
    return mine.map((f, i) => {
      const next = mine[i + 1];
      const returned = next ? corrections.find((c) => c > f.generated_at && c < next.generated_at) : undefined;
      return { ...f, member: m, version: i + 1, returned };
    });
  });
  return (
    <Card className="mt-4">
      <h2 className="font-semibold">Forms to download</h2>
      <p className="mb-2 text-sm text-muted">The same forms are on the customer’s own page.</p>
      {app.members.map((m) => (
        <section key={m.application_member_id} aria-label={m.full_name} className="border-t border-line py-2">
          {app.members.length > 1 && <h3 className="text-sm font-semibold">{m.full_name}</h3>}
          <CustomerForms customerId={m.customer_id} customerCode={m.customer_code} registered applicationId={app.id} />
        </section>
      ))}
      <h3 className="mb-2 mt-4 text-sm font-semibold">Copies saved at submission</h3>
      {docs.loading ? <Skeleton rows={2} /> : docs.error ? <ErrorState error={docs.error} onRetry={docs.reload} /> : (
        <DataTable
          rows={rows}
          rowKey={(r) => r.id}
          empty={<EmptyState title="No copy was saved">A copy is saved for each borrower at submission when the application form is switched on. It was not switched on then. The download above still works.</EmptyState>}
          columns={[
            { key: 'm', label: 'Borrower', render: (r) => <>{r.member.full_name} <span className="font-mono text-xs text-muted">{r.member.member_application_no}</span></> },
            { key: 'v', label: 'Version', render: (r) => <>v{r.version}{r.returned && <span className="block text-xs text-muted">Returned for correction {fmtDateTime(r.returned)}</span>}</> },
            { key: 'd', label: 'Made', render: (r) => <>{fmtDateTime(r.generated_at)} <span className="font-mono text-xs text-muted">{r.document_no}</span></> },
            { key: 'o', label: '', render: (r) => (r.status === 'ready' && r.file_id ? <EvidenceLink fileId={r.file_id} label="Open" purpose="Application form" /> : <><StatusBadge status={r.status} tone={r.status === 'failed' ? 'red' : 'blue'} />{r.error_message && <span className="block text-xs text-danger">{r.error_message}</span>}</>) },
          ]}
        />
      )}
    </Card>
  );
}

function ReviewActions({ app, onChanged }: { app: AppDetail; onChanged: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [reason, setReason] = useState('');
  const [items, setItems] = useState<{ field: string; member_id?: string }[]>([]);
  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      await onChanged();
    } catch (e) {
      setError(toApiError(e));
    } finally {
      setBusy(false);
    }
  };
  const toggle = (field: string, member_id?: string) => {
    const key = (i: { field: string; member_id?: string }) => `${i.field}:${i.member_id ?? ''}`;
    const has = items.some((i) => key(i) === `${field}:${member_id ?? ''}`);
    setItems(has ? items.filter((i) => key(i) !== `${field}:${member_id ?? ''}`) : [...items, { field, member_id }]);
  };
  if (app.status === 'verification_completed') {
    return <Card className="mt-4"><FormError error={error} /><Button variant="primary" busy={busy} onClick={() => void run(() => api('POST', `/applications/${app.id}/start-review`, { version: app.version }))}>Start review</Button></Card>;
  }
  if (app.status !== 'under_review') return null;
  return (
    <Card className="mt-4">
      <h2 className="mb-2 font-semibold">Return for correction</h2>
      <p className="mb-2 text-sm text-muted">Tick only what must be changed.</p>
      <fieldset className="mb-3">
        <legend className="text-sm font-medium">Application</legend>
        {['requested_total', 'tenure_weeks', 'purpose', 'members'].map((f) => (
          <label key={f} className="mr-4 inline-flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" onChange={() => toggle(f)} /> {ITEM_LABEL[f]}</label>
        ))}
      </fieldset>
      {app.members.map((m) => (
        <fieldset key={m.application_member_id} className="mb-3">
          <legend className="text-sm font-medium">{m.full_name}</legend>
          {['requested_amount', 'nominee', 'income', 'address', 'documents', 'photo', 'personal'].map((f) => (
            <label key={f} className="mr-4 inline-flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" aria-label={`${m.full_name} ${ITEM_LABEL[f]}`} onChange={() => toggle(f, m.application_member_id)} /> {ITEM_LABEL[f]}</label>
          ))}
        </fieldset>
      ))}
      <Field label="Reason the staff member will see" required><Input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      <FormError error={error} />
      <Button className="mt-3" variant="danger" busy={busy} onClick={() => void run(() => api('POST', `/applications/${app.id}/request-correction`, { reason, items, version: app.version }))}>Return for correction</Button>
    </Card>
  );
}

// ---------- Groups ----------
export function GroupsPage() {
  const { can } = useSession();
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);
  const list = useLoad(() => api<List<GroupRow>>('GET', '/groups?limit=100'));
  return (
    <>
      <PageHeader title="Groups" crumbs={['Sales', 'Groups']} actions={can('group.write') ? <Button variant="primary" onClick={() => setCreating(true)}>New group</Button> : undefined} />
      <SalesTabs />
      {creating && <Card className="mb-4"><NewGroupForm onCreated={(id) => navigate(`/sales/groups/${id}`)} onCancel={() => setCreating(false)} /></Card>}
      {list.loading ? <Skeleton /> : list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : (
        <DataTable
          rows={list.data?.data ?? []}
          rowKey={(g) => g.id}
          empty={<EmptyState title="No groups yet" />}
          columns={[
            { key: 'code', label: 'Group', render: (g) => <Link className="text-primary underline" to={`/sales/groups/${g.id}`}>{g.name}</Link> },
            { key: 'gc', label: 'Code', render: (g) => <span className="font-mono">{g.group_code}</span> },
            { key: 'members', label: 'Members', align: 'right', render: (g) => g.members },
            { key: 'status', label: 'Status', render: (g) => <StatusBadge status={g.status} /> },
          ]}
        />
      )}
    </>
  );
}

export function GroupPage() {
  const { can } = useSession();
  const { id } = useParams();
  return (
    <>
      <PageHeader title="Group" crumbs={['Sales', 'Groups']} actions={can('application.write') ? <Link to={`/sales/new/group?group=${id}&step=loan`}><Button variant="primary">New loan for this group</Button></Link> : undefined} />
      <Card><GroupPanel groupId={id!} /></Card>
    </>
  );
}
