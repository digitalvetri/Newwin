import { CustomerSavings } from '../components/savings';
import { counted, SECOND_ID_NAMES } from '@newwin/contracts';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router';
import { api, ApiError, type List } from '../api';
import { addressLine, FromAadhaar, StoredPhoto } from '../components/aadhaar-card';
import { loadCenters } from '../components/center-box';
import { CheckStatus } from '../components/check-status';
import { BankStatement, CreditCheck, IdCards, TryLoan } from '../components/checks';
import { CustomerForms } from '../components/customer-forms';
import {
  aadhaarAddressOf, AddressPart, CoBorrowerPart, DocumentRows, DocumentsPart, Facts, FamilyPart, GENDER, HOUSING, HousePin, loadProfile, MARITAL, missingNames, OWNERSHIP, PARTS, PersonalPart, Photos, presentOf,
  type PartKey, type PartProps, type Profile, type Readiness,
} from '../components/customer-parts';
import { rupees, toApiError } from '../components/loan-ui';
import { Mobile } from '../components/mobile';
import { Button, Card, cx, DataTable, Dialog, EmptyState, ErrorState, Field, fieldErrors, fmtDate, fmtDateTime, FormError, Input, PageHeader, Select, Skeleton, StatusBadge, useLoad, useSubmit } from '../components/ui';
import { ViewFile } from '../components/view-file';
import { useSession } from '../session';
import { loadOpenBranches } from './organization';

interface CustomerRow { id: string; customer_code: string; full_name: string; primary_mobile: string; branch: string; center: string | null; active_loans: number; status: string; photo_file_id: string | null; readiness: Readiness }

/** "Ready for loan", or how many things are missing and which (C-08). */
export function ReadyBadge({ r, names }: { r: Readiness; names?: boolean }) {
  if (r.is_ready) return <StatusBadge status="Ready for loan" tone="green" />;
  return <span className="inline-flex flex-wrap items-center gap-x-2"><StatusBadge status={`Not ready: ${counted(r.missing.length, 'thing')}`} tone="amber" />{names && <span className="text-xs text-muted">{missingNames(r)}</span>}</span>;
}

// ---------- List (C-06, C-07) ----------

const BRANCH_KEY = 'nw-customers-branch';

export function CustomersPage() {
  const { can, session } = useSession();
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  // The page remembers the last branch on this device.
  const branch = params.get('branch') ?? localStorage.getItem(BRANCH_KEY) ?? '';
  const center = params.get('center') ?? '';
  const ready = params.get('ready') ?? '';
  const [text, setText] = useState(q);
  useEffect(() => setText(q), [q]);
  const branches = useLoad(loadOpenBranches);
  const centers = useLoad(() => (branch ? loadCenters(branch) : Promise.resolve([])), [branch]);
  const known = !branch || !branches.data || branches.data.some((b) => b.id === branch);
  const query = new URLSearchParams({ limit: '50', ...(q ? { q } : {}), ...(branch && known ? { branch_id: branch } : {}), ...(center ? { center_id: center } : {}), ...(ready ? { ready } : {}) }).toString();
  const list = useLoad(() => api<List<CustomerRow>>('GET', `/customers?${query}`), [query]);
  const [more, setMore] = useState<{ query: string; rows: CustomerRow[]; next: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const extra = more?.query === query ? more : null;
  const next = extra ? extra.next : list.data?.meta.next_cursor ?? null;
  const rows = [...(list.data?.data ?? []), ...(extra?.rows ?? [])];
  const go = (change: Record<string, string>) => setParams((x) => { const n = new URLSearchParams(x); for (const [k, v] of Object.entries(change)) if (v) n.set(k, v); else n.delete(k); return n; });
  const loadMore = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api<List<CustomerRow>>('GET', `/customers?${query}&cursor=${encodeURIComponent(next!)}`);
      setMore({ query, rows: [...(extra?.rows ?? []), ...r.data], next: r.meta.next_cursor ?? null });
    } catch (e) {
      setError(toApiError(e));
    } finally {
      setBusy(false);
    }
  };
  const filtered = Boolean(q || (branch && known) || center || ready);
  return (
    <>
      <PageHeader title={session?.sees_all === false ? 'My customers' : 'Customers'} crumbs={['Customers']} actions={<><Link to="/customers/map"><Button>Customer map</Button></Link>{can('verification.initiate') && <Link to="/verification/new"><Button variant="primary">+ New walk-in</Button></Link>}</>} />
      <form className="mb-4 grid gap-3 sm:grid-cols-3 lg:grid-cols-[1fr_1fr_1fr_2fr]" onSubmit={(e) => { e.preventDefault(); go({ q: text.trim() }); }}>
        <Field label="Branch"><Select value={known ? branch : ''} onChange={(e) => { localStorage.setItem(BRANCH_KEY, e.target.value); go({ branch: e.target.value, center: '' }); }}><option value="">All branches</option>{branches.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select></Field>
        <Field label="Center"><Select value={center} disabled={!branch} onChange={(e) => go({ center: e.target.value })}><option value="">{branch ? 'All centers' : 'Choose a branch first'}</option>{centers.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
        <Field label="Ready for a loan"><Select value={ready} onChange={(e) => go({ ready: e.target.value })}><option value="">Everybody</option><option value="yes">Ready for loan</option><option value="no">Not ready</option></Select></Field>
        <div className="sm:col-span-3 lg:col-span-1"><Field label="Search"><span className="flex gap-2"><Input aria-label="Search by name, customer ID or mobile" placeholder="Name, ID or mobile" value={text} onChange={(e) => setText(e.target.value)} /><Button type="submit">Search</Button></span></Field></div>
      </form>
      {branches.error && <FormError error={branches.error} />}
      {list.loading && !list.data ? <Skeleton /> : list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : (
        <>
          <DataTable
            rows={rows}
            rowKey={(c) => c.id}
            empty={<EmptyState title={filtered ? 'No customer matches' : 'No customers yet'}>{filtered ? 'Change the branch or the search.' : 'A person becomes a customer after the Aadhaar check in Verification.'}</EmptyState>}
            columns={[
              { key: 'code', label: 'ID', render: (c) => <Link className="whitespace-nowrap text-base font-bold text-primary underline" to={`/customers/${c.id}`}>{c.customer_code}</Link> },
              { key: 'name', label: 'Name', render: (c) => <span className="font-medium">{c.full_name}</span> },
              { key: 'mobile', label: 'Mobile', render: (c) => <Mobile n={c.primary_mobile} /> },
              { key: 'branch', label: 'Branch', render: (c) => <>{c.branch}<span className="block text-xs text-muted">{c.center ?? 'No center yet'}</span></> },
              { key: 'loans', label: 'Active loans', align: 'right', render: (c) => c.active_loans },
              { key: 'ready', label: 'Loan', render: (c) => (c.status !== 'active' ? '—' : c.readiness.is_ready ? <ReadyBadge r={c.readiness} /> : <Link title={missingNames(c.readiness)} className="block text-primary underline" to={can('customer.write') ? `/customers/${c.id}/form` : `/customers/${c.id}`}><ReadyBadge r={c.readiness} /><span className="block text-xs text-muted">{c.readiness.parts_done.length} of {c.readiness.parts} parts done</span></Link>) },
              { key: 'status', label: 'Status', render: (c) => <StatusBadge status={c.status} /> },
            ]}
          />
          <FormError error={error} />
          {next && <div className="mt-4 text-center"><Button busy={busy} onClick={() => void loadMore()}>Show more</Button></div>}
        </>
      )}
    </>
  );
}

// ---------- Registration form: one form in five parts (C-08) ----------

const PART_FORM: Record<PartKey, (x: PartProps) => ReactNode> = { personal: PersonalPart, documents: DocumentsPart, address: AddressPart, family: FamilyPart, co_borrower: CoBorrowerPart };
/** Only an in-app path may be a return address: never another site. */
const safeBack = (v: string | null) => (v && v.startsWith('/') && !v.startsWith('//') ? v : null);
/** The part names of the page before (bookmarks, links in old messages). */
const OLD_PART: Record<string, PartKey> = { basics: 'personal', identity: 'documents', consent: 'personal', address: 'address', household: 'family', income: 'family', nominee: 'co_borrower' };

/** /register and /complete lead here with their part. */
export function OldFormAddress() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const n = new URLSearchParams();
  const asked = params.get('part') ?? params.get('step') ?? '';
  const part = OLD_PART[asked] ?? (PARTS.some((x) => x.key === asked) ? asked : null);
  if (part) n.set('part', part);
  if (params.get('back')) n.set('back', params.get('back')!);
  return <Navigate to={`/customers/${id}/form${n.size ? `?${n}` : ''}`} replace />;
}

/** On a phone the row of parts is wider than the screen: the open one is moved into it. */
const intoRow = (b: HTMLButtonElement | null) => { const row = b?.closest('ol'); if (b && row) row.scrollLeft = b.offsetLeft - row.offsetLeft - 16; };

export function CustomerFormPage() {
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const { can } = useSession();
  const load = useLoad(() => loadProfile(id!), [id]);
  const back = safeBack(params.get('back'));
  if (load.loading && !load.data) return <Skeleton />;
  if (load.error && !load.data) return <ErrorState error={load.error} onRetry={load.reload} />;
  const p = load.data!;
  if (p.access !== 'full') return <Navigate to={`/customers/${p.id}`} replace />;
  const asked = params.get('part');
  const part = PARTS.find((x) => x.key === asked)?.key ?? p.readiness.first_open ?? 'personal';
  const i = PARTS.findIndex((x) => x.key === part);
  const go = (key: PartKey, keep = false) => { setParams({ part: key, ...(back ? { back } : {}), ...(keep && params.get('registered') ? { registered: '1' } : {}) }); window.scrollTo({ top: 0 }); };
  const saved = async () => {
    // Sent here from a loan to put one thing right: nothing is missing any more, so back to the loan.
    if (back && (await loadProfile(id!)).readiness.is_ready) return navigate(back);
    await load.reload();
    const after = PARTS[i + 1];
    if (after) go(after.key);
    else { setParams({ part, done: '1', ...(back ? { back } : {}) }); window.scrollTo({ top: 0 }); }
  };
  const Form = PART_FORM[part];
  const finished = params.get('done') === '1';
  return (
    <>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          {params.get('registered') && <p role="status" className="mb-2 text-lg font-semibold text-success">Registered. Customer ID</p>}
          <h1 className="flex flex-wrap items-baseline gap-x-4 text-2xl font-bold md:text-[32px]"><span className={params.get('registered') ? 'text-4xl md:text-5xl' : undefined}>{p.customer_code}</span><span className="text-xl font-semibold md:text-2xl">{p.full_name}</span></h1>
        </div>
        <p className="text-sm font-medium">{p.readiness.parts_done.length} of {p.readiness.parts} parts done</p>
      </div>
      {finished || p.readiness.is_ready ? (
        <div role="status" className={cx('mb-4 flex flex-wrap items-center justify-between gap-3 rounded-card border p-4', p.readiness.is_ready ? 'border-success/50 bg-success/10' : 'border-warning/40 bg-warning/10')}>
          <div>{p.readiness.is_ready ? <p className="text-lg font-bold text-success">Ready for loan</p> : <><p className="font-semibold">Not ready: {counted(p.readiness.missing.length, 'thing')}</p><p className="text-sm">{missingNames(p.readiness)}</p></>}</div>
          <div className="flex flex-wrap gap-2">{back && <Button variant="primary" onClick={() => navigate(back)}>Back to the loan</Button>}{p.readiness.is_ready && !back && can('application.write') && <NewLoan p={p} />}{!p.readiness.is_ready && p.readiness.first_open && <Button onClick={() => go(p.readiness.first_open!)}>Open what is missing</Button>}<Link to={`/customers/${p.id}`}><Button>Customer page</Button></Link></div>
        </div>
      ) : null}
      <ol aria-label="Parts" className="mb-4 flex gap-1.5 overflow-x-auto">
        {PARTS.map((x, n) => {
          const done = p.readiness.parts_done.includes(x.key);
          return <li key={x.key} className="shrink-0"><button type="button" aria-current={x.key === part ? 'step' : undefined} ref={x.key === part ? intoRow : undefined} onClick={() => go(x.key)} className={cx('min-h-11 rounded-[var(--radius-control)] border px-4 text-sm font-medium', x.key === part ? 'border-primary bg-primary text-white' : done ? 'border-success/50 text-success' : 'border-line bg-surface text-ink')}>{n + 1} {x.label}{done && <span aria-label="done"> ✓</span>}</button></li>;
        })}
      </ol>
      <Card><h2 className="mb-4 font-semibold">{PARTS[i]!.label}</h2><Form key={`${part}:${p.version}`} p={p} onSaved={saved} onChanged={load.reload} onLater={() => navigate(back ?? `/customers/${p.id}`)} /></Card>
    </>
  );
}

// ---------- Customer page: the same five parts in the same order ----------

function CopyId({ code }: { code: string }) {
  const [done, setDone] = useState(false);
  return <Button className="min-h-9 px-3" aria-label={`Copy ${code}`} onClick={() => void navigator.clipboard.writeText(code).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); })}>{done ? 'Copied' : 'Copy'}</Button>;
}
const NewLoan = ({ p }: { p: Profile }) => <Link to={`/sales?customer=${p.id}`}><Button variant="primary">New loan</Button></Link>;

export function CustomerProfilePage() {
  const { id } = useParams();
  const { can } = useSession();
  const load = useLoad(() => loadProfile(id!), [id]);
  const whole = load.data?.access === 'full';
  const history = useLoad(() => (whole ? api<{ data: History }>('GET', `/customers/${id}/history`).then((r) => r.data) : Promise.resolve(null)), [id, whole]);
  if (load.loading && !load.data) return <Skeleton />;
  if (load.error && !load.data) return <ErrorState error={load.error} onRetry={load.reload} />;
  const p = load.data!;
  const running = history.data?.loans.find((l) => l.status === 'active');
  if (p.access === 'collection_only') {
    return <><PageHeader title={p.customer_code} crumbs={['Customers']}>{p.full_name} · {p.center_name ?? 'No center yet'}</PageHeader><Card className="space-y-3"><p><Mobile n={p.primary_mobile} /></p><p className="text-sm text-muted">You collect a loan of this customer, so only this is shown.</p></Card></>;
  }
  const income = p.income_assessments[0];
  const present = presentOf(p);
  const card = aadhaarAddressOf(p);
  const edit = can('customer.write');
  const b = p.co_borrower;
  const masked = (t: string) => p.identifiers.find((x) => x.type === t && x.current)?.masked;
  const aad = (k: string, v: ReactNode) => (v ? <>{v}{p.aadhaar_fields.includes(k) && <FromAadhaar />}</> : null);
  const nominee = p.nominees.find((n) => n.is_current);
  return (
    <>
      <nav aria-label="Breadcrumb" className="mb-1 text-xs text-muted"><Link to="/customers">Customers</Link> / {p.customer_code}</nav>
      <Card className="mb-4">
        <div className="flex flex-wrap items-start gap-4">
          {p.photo_file_id ? <StoredPhoto fileId={p.photo_file_id} purpose="Customer page" alt={`Photo of ${p.full_name}`} className="size-24 shrink-0 rounded-card object-cover" /> : <span className="grid size-24 shrink-0 place-items-center rounded-card bg-primary-soft text-xs text-muted">No photo</span>}
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-3"><h1 className="text-3xl font-bold md:text-4xl">{p.customer_code}</h1><CopyId code={p.customer_code} /><StatusBadge status={p.status} /></div>
            <p className="mt-1 text-lg font-semibold">{p.full_name}</p>
            <p className="flex flex-wrap items-center gap-x-4 text-sm"><Mobile n={p.primary_mobile} /><span className="text-muted">Branch {p.branch_name}, {p.center_name ? `Center ${p.center_name}` : 'no center yet'}</span></p>
          </div>
          <div className="flex flex-wrap gap-2 max-sm:w-full">
            {p.status === 'active' && can('application.write') && p.readiness.is_ready && <NewLoan p={p} />}
            {!p.readiness.is_ready && edit && p.status === 'active' && <Link to={`/customers/${p.id}/form`}><Button variant="primary">Finish the form</Button></Link>}
            {can('collection.record') && running && <Link to={`/collection?collect=${running.id}`}><Button>Collect</Button></Link>}
            {/^\d{10}$/.test(p.primary_mobile) && <a href={`tel:+91${p.primary_mobile}`} className="inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line px-5 text-sm font-semibold hover:border-primary hover:text-primary">Call</a>}
          </div>
        </div>
        {p.status === 'active' && <p className="mt-3 border-t border-line pt-3 text-sm"><ReadyBadge r={p.readiness} names /> {!p.readiness.is_ready && <span className="ml-1 text-muted">({p.readiness.parts_done.length} of {p.readiness.parts} parts done)</span>}</p>}
      </Card>

      <div className="space-y-4">
        <Part n={0} p={p} edit={edit}>
          <div className="flex flex-col gap-5 md:flex-row"><Photos p={p} onChanged={load.reload} /><div className="flex-1"><Facts rows={[
            ['Name', aad('full_name', p.full_name)], ['Name in Tamil', p.full_name_ta], ['Date of birth', aad('date_of_birth', `${fmtDate(p.date_of_birth)} (${p.age} years)`)], ['Gender', aad('gender', GENDER[p.gender ?? ''])], ['Aadhaar', masked('aadhaar') && <span className="font-mono">{masked('aadhaar')}</span>],
            ['Father’s name', aad('father_name', p.father_name)], ['Husband’s or wife’s name', aad('spouse_name', p.spouse_name)], ['Marital status', MARITAL[p.marital_status ?? '']], ['Occupation', p.occupation], ['Education', p.education],
            ['Mobile', <Mobile key="m" n={p.primary_mobile} />], ['Other mobiles', [p.alternate_mobile, ...p.extra_mobiles].some(Boolean) ? <span className="flex flex-wrap gap-x-4">{[p.alternate_mobile, ...p.extra_mobiles].filter(Boolean).map((m) => <Mobile key={m} n={m} />)}</span> : null], ['Email', p.email],
            ['Agreed to', p.consents.filter((c) => !c.withdrawn_at).map((c) => `${CONSENT[c.purpose] ?? c.purpose} (${fmtDate(c.granted_at)})`).join(', ')],
          ]} /></div></div>
        </Part>

        <Part n={1} p={p} edit={edit}>
          <p className="mb-3 flex flex-wrap items-center gap-2 text-sm">Aadhaar <CheckStatus shown={p.aadhaar_check.shown} />{p.aadhaar_check.why && <span className="text-muted">{p.aadhaar_check.why}</span>}</p>
          <DocumentRows p={p} onChanged={load.reload} add={false} />
          <h3 className="mb-1 mt-5 text-sm font-semibold">Forms to download</h3>
          <CustomerForms customerId={p.id} customerCode={p.customer_code} registered={p.readiness.parts_done.includes('address') && p.readiness.parts_done.includes('family')} />
        </Part>

        <Part n={2} p={p} edit={edit}>
          <Facts rows={[
            ['Aadhaar address', card && aad('address', addressLine(card))], ['Lives now at', present && (present.same_as_aadhaar ? 'Same as Aadhaar address' : addressLine(present))],
            ['Years there', present?.residence_years && counted(Number(present.residence_years), 'year')], ['House', OWNERSHIP[present?.ownership_status ?? '']],
          ]} />
          <h3 className="mb-2 mt-5 text-sm font-semibold">House on the map</h3><HousePin p={p} onChanged={load.reload} />
        </Part>

        <Part n={3} p={p} edit={edit}>
          {p.family.length > 0 && <div className="mb-4"><DataTable rows={p.family} rowKey={(m) => String(m.serial_no)} empty={null} columns={[{ key: 'n', label: 'Name', render: (m) => m.full_name }, { key: 'r', label: 'Relationship', render: (m) => m.relationship }, { key: 'a', label: 'Age', align: 'right', render: (m) => m.age ?? '—' }, { key: 'w', label: 'Works at', render: (m) => (m.is_earning ? m.work_place ?? 'Earns' : 'Does not earn') }, { key: 'i', label: 'Monthly income', align: 'right', render: (m) => (m.monthly_income ? rupees(m.monthly_income) : '—') }]} /></div>}
          <Facts rows={[
            ['Family', income && `${counted(income.family_size, 'person', 'people')}, ${income.earning_members} earning`], ['Area', income && (income.area_type === 'urban' ? 'Urban' : 'Rural')],
            ['Customer’s income', income?.customer_monthly_income && `${rupees(income.customer_monthly_income)} a month`], ['Household income', income && (income.household_monthly_income ? `${rupees(income.household_monthly_income)} a month, ${rupees(income.household_annual_income)} a year` : `${rupees(income.household_annual_income)} a year`)],
            ['Other income', income?.other_income_sources], ['Other loans', income && (income.existing_loans.length ? <ul>{income.existing_loans.map((l, i) => <li key={i}>{l.lender}: {l.loan_amount ?? l.outstanding ? `${rupees((l.loan_amount ?? l.outstanding)!)}, ` : ''}EMI {rupees(l.instalment)}</li>)}<li className="font-medium">Together {rupees(income.existing_monthly_obligations)} a month</li></ul> : 'None')],
            ['House type', HOUSING.filter(([k]) => p.housing?.[k]).map(([, l]) => l).join(', ')], ['Things owned', p.assets.map((a) => a.asset_type.replace(/_/g, ' ')).join(', ')], ['Asked on', income && fmtDate(income.assessed_at)],
          ]} />
        </Part>

        <Part n={4} p={p} edit={edit}>
          {b ? <Facts rows={[
            ['Name', b.full_name], ['Relationship', b.relationship], ['Age', counted(b.age_at_capture, 'year')], ['Phone', <Mobile key="p" n={b.phone} />],
            ['Photo ID', b.id_file_id ? <span className="inline-flex items-center">{SECOND_ID_NAMES[b.id_type as keyof typeof SECOND_ID_NAMES]}{can('document.view') && <ViewFile fileId={b.id_file_id} label="Co-borrower’s ID" purpose="Customer page" />}</span> : <span className="text-warning">Not given yet</span>],
            ['Signature', b.signature_file_id ? <span className="inline-flex items-center">Given{can('document.view') && <ViewFile fileId={b.signature_file_id} label="Co-borrower’s signature" purpose="Customer page" />}</span> : <span className="text-warning">Not given yet</span>],
            ['Nominee', b.is_nominee ? 'The co-borrower' : nominee ? `${nominee.full_name}, ${nominee.relationship}, ${nominee.age_at_capture}` : null],
          ]} /> : <><p className="text-sm text-muted">No co-borrower yet.</p>{nominee && <Facts rows={[['Nominee', `${nominee.full_name}, ${nominee.relationship}, ${nominee.age_at_capture}`]]} />}</>}
          {p.guarantors.length > 0 && <Facts rows={[['Guarantor, saved before', p.guarantors.map((g) => `${g.full_name}, ${g.relationship}`).join('; ')]]} />}
        </Part>

        {p.checks && (
          <Card>
            <h2 className="mb-4 font-semibold">Can they repay?</h2>
            <TryLoan base={`/customers/${p.id}`} r={p.checks.repayment} />
            <div className="mt-5 grid gap-6 xl:grid-cols-3 [&_h3]:mb-2 [&_h3]:text-sm [&_h3]:font-semibold">
              <div id="second-id"><h3>ID card</h3><IdCards key={params(p)} start={null} base={`/customers/${p.id}`} cards={p.checks.id_cards} types={p.id_types} onChanged={load.reload} /></div>
              <div><h3>PAN and credit</h3><CreditCheck base={`/customers/${p.id}`} credit={p.checks.credit} hasPan={Boolean(masked('pan'))} onAddPan={() => document.getElementById('second-id')?.scrollIntoView({ block: 'center' })} onChanged={load.reload} /></div>
              <div><h3>Bank statement</h3><BankStatement base={`/customers/${p.id}`} st={p.checks.statement} onChanged={load.reload} /></div>
            </div>
          </Card>
        )}

        <Card><h2 className="mb-3 font-semibold">Savings</h2><CustomerSavings customerId={p.id} name={p.full_name} /></Card>
        <Card><h2 className="mb-3 font-semibold">Loans and history</h2><HistoryList h={history} /></Card>
        {can('customer.branch') && <MoveBranch p={p} onChanged={load.reload} />}
        {edit && (p.status === 'active' || p.status === 'inactive') && <ActiveState p={p} onChanged={() => void load.reload()} />}
      </div>
    </>
  );
}
const params = (p: Profile) => `${p.id}:${p.checks?.id_cards.length}`;
const CONSENT: Record<string, string> = { loan_processing: 'loan processing', aadhaar_verification: 'Aadhaar check', pan_verification: 'PAN check', credit_bureau: 'credit check', location_capture: 'place of the house', communications: 'messages', demographics: 'personal questions', third_party_sharing: 'sharing' };

function Part({ n, p, edit, children }: { n: number; p: Profile; edit: boolean; children: ReactNode }) {
  const x = PARTS[n]!;
  const done = p.readiness.parts_done.includes(x.key);
  return (
    <Card>
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="flex flex-wrap items-center gap-2 font-semibold">{n + 1} {x.label} {done ? <span className="text-sm font-normal text-success">✓ done</span> : <span className="text-sm font-normal text-warning">not finished</span>}</h2>
        {edit && <Link to={`/customers/${p.id}/form?part=${x.key}`} aria-label={`Edit ${x.label}`} className="inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line px-4 text-sm font-semibold text-primary hover:bg-primary-soft">Edit</Link>}
      </div>
      {children}
    </Card>
  );
}

/** Admin only (C-07). The ID, loans and savings stay the same. */
function MoveBranch({ p, onChanged }: { p: Profile; onChanged: () => Promise<unknown> }) {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ branch: '', center: '', reason: '' });
  const branches = useLoad(() => (open ? loadOpenBranches() : Promise.resolve([])), [open]);
  const centers = useLoad(() => (f.branch ? loadCenters(f.branch) : Promise.resolve([])), [f.branch]);
  const s = useSubmit(() => api('POST', `/customers/${p.id}/branch`, { branch_id: f.branch, center_id: f.center || null, reason: f.reason }), () => { setOpen(false); setF({ branch: '', center: '', reason: '' }); void onChanged(); });
  const fe = fieldErrors(s.error);
  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="font-semibold">Branch</h2><p className="text-sm text-muted">{p.branch_name}, {p.center_name ?? 'no center yet'}</p></div><Button onClick={() => setOpen(true)}>Move to another branch</Button></div>
      {open && (
        <Dialog title={`Move ${p.customer_code}`} onClose={() => setOpen(false)}>
          <form className="space-y-4" onSubmit={(e: FormEvent) => void s.submit(e)} noValidate>
            <p className="text-sm">The customer ID, loans and savings stay the same. What was collected before stays with {p.branch_name}.</p>
            <Field label="New branch" required error={fe.branch_id}><Select value={f.branch} onChange={(e) => setF({ ...f, branch: e.target.value, center: '' })}><option value="">Choose</option>{branches.data?.filter((b) => b.id !== p.branch_id).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select></Field>
            <Field label="Center, optional" error={fe.center_id}><Select value={f.center} disabled={!f.branch} onChange={(e) => setF({ ...f, center: e.target.value })}><option value="">No center yet</option>{centers.data?.filter((c) => c.status === 'active').map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
            <Field label="Why?" required error={fe.reason}><Input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
            <FormError error={s.error} />
            <div className="flex gap-2"><Button type="submit" variant="primary" busy={s.busy} disabled={!f.branch}>Move</Button><Button onClick={() => setOpen(false)}>Cancel</Button></div>
          </form>
        </Dialog>
      )}
    </Card>
  );
}

/** F-20: last on the page and asked twice, so it cannot be pressed by mistake. The server refuses it while there is a loan. */
function ActiveState({ p, onChanged }: { p: Profile; onChanged: () => void }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const set = async (status: 'active' | 'inactive') => {
    setBusy(true);
    setError(null);
    try {
      await api('PATCH', `/customers/${p.id}`, { version: p.version, status });
      setAsking(false);
      onChanged();
    } catch (e) {
      setError(toApiError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card>
      <h2 className="mb-2 font-semibold">{p.status === 'active' ? 'Deactivate' : 'This customer is not active'}</h2>
      <FormError error={error} />
      {p.status === 'inactive' ? <Button busy={busy} onClick={() => void set('active')}>Activate again</Button> : asking ? (
        <div role="group" aria-label="Confirm" className="rounded-card border border-danger/40 bg-danger/5 p-3">
          <p className="text-sm">Deactivate {p.full_name} ({p.customer_code})? No new loan can start for them. Nothing is deleted, and you can activate them again.</p>
          <div className="mt-3 flex flex-col gap-2 md:flex-row"><Button onClick={() => setAsking(false)}>Cancel</Button><Button variant="danger" busy={busy} onClick={() => void set('inactive')}>Yes, deactivate</Button></div>
        </div>
      ) : <Button onClick={() => setAsking(true)}>Deactivate customer</Button>}
    </Card>
  );
}

interface History { applications: { id: string; application_no: string; status: string; created_at?: string }[]; loans: { id: string; loan_no: string; status: string; sanctioned_amount: string; days_late: number | null }[]; audit: { id: string; action: string; occurred_at: string; actor: string | null }[] }
function HistoryList({ h }: { h: ReturnType<typeof useLoad<History | null>> }) {
  const { can } = useSession();
  if (h.error) return <ErrorState error={h.error} onRetry={h.reload} />;
  if (!h.data) return <Skeleton rows={3} />;
  const { applications, loans, audit } = h.data;
  const row = (key: string, to: string | null, no: string, text: ReactNode, status: string) => <li key={key} className="flex min-h-11 flex-wrap items-center gap-x-4">{to ? <Link className="font-mono text-primary underline" to={to}>{no}</Link> : <span className="font-mono">{no}</span>}{text}<StatusBadge status={status} /></li>;
  return (
    <div className="text-sm">
      {!loans.length && !applications.length && <p className="text-muted">No loan yet.</p>}
      {loans.length > 0 && <ul className="mb-3">{loans.map((l) => row(l.id, can('loan.read') ? `/disbursement/loans/${l.id}` : null, l.loan_no, <><span className="tabular">{rupees(l.sanctioned_amount)}</span>{!!l.days_late && <span className="font-medium text-danger">{counted(l.days_late, 'day')} late</span>}</>, l.status))}</ul>}
      {applications.length > 0 && <><h3 className="text-sm font-semibold">Applications</h3><ul>{applications.map((a) => row(a.id, can('application.read') ? `/sales/applications/${a.id}` : null, a.application_no, null, a.status))}</ul></>}
      {audit.length > 0 && <details className="mt-2"><summary className="min-h-11 cursor-pointer py-3 font-medium text-primary">Who did what</summary><ul className="space-y-1">{audit.map((a) => <li key={a.id}>{fmtDateTime(a.occurred_at)} · {a.action.replace(/[._]/g, ' ')} · {a.actor ?? 'the app'}</li>)}</ul></details>}
    </div>
  );
}
