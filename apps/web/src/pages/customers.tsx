import { addMoney, counted, typedMoney } from '@newwin/contracts';
import { rupees } from '../components/loan-ui';
import { CHECK_NAME, neededConsents, requiredChecks } from './loan-checks';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { api, ApiError, openFile, uploadFile, type List } from '../api';
import { CheckStatus } from '../components/check-status';
import { CustomerForms } from '../components/customer-forms';
import { CreditScore, type CreditOverview } from '../components/credit-report';
import { DocumentChecklist } from '../components/document-checklist';
import { QuickRegistration } from '../components/quick-registration';
import { DocumentUploader, type UploaderHandle } from '../components/DocumentUploader';
import { Button, Card, cx, DataTable, EmptyState, ErrorState, Field, fieldErrors, fmtDateTime, FormError, Input, PageHeader, Select, Skeleton, StatusBadge, useLoad } from '../components/ui';
import { useSession } from '../session';
import { loadOpenBranches } from './organization';
import type { Center } from '../components/center-box';

// ---------- Types (§27.9) ----------
interface CustomerRow { id: string; customer_code: string; full_name: string; primary_mobile: string; center: string | null; active_loans: number; status: string }
interface Consent { id: string; purpose: string; notice_version: string; language: string; method: string; granted_at: string; withdrawn_at: string | null }
interface Doc { id: string; document_type: string; version: number; file_id: string; is_masked: boolean }
export interface Profile {
  id: string; customer_code: string; full_name: string; full_name_ta: string | null; date_of_birth: string; age: number; gender: string | null; marital_status: string | null;
  father_name: string | null; spouse_name: string | null; occupation: string | null; education: string | null; primary_mobile: string; alternate_mobile: string | null; email: string | null;
  branch_name: string; center_name: string | null; status: string; version: number; photo_file_id: string | null; access: 'full';
  identifiers: { type: string; masked: string; status: string; current: boolean }[];
  /** Whether the Aadhaar can carry a loan, and how it was checked. The server decides both. */
  aadhaar_check: { shown: string; enough: boolean; why: string | null };
  addresses: { id: string; address_type: string; door_number: string | null; street: string | null; area: string | null; village: string | null; city: string; district: string | null; state: string; pin_code: string; landmark: string | null; residence_years: string | null; ownership_status: string | null; is_current: boolean; latitude: string | null }[];
  nominees: { id: string; full_name: string; relationship: string; age_at_capture: number; is_current: boolean }[];
  guarantors: { id: string; full_name: string; relationship: string }[];
  bank_accounts: { id: string; bank_name: string; account_last4: string; ifsc: string; is_primary: boolean }[];
  family: { serial_no: number; full_name: string; age: number | null; relationship: string; is_earning: boolean }[];
  housing: Record<string, boolean | null> | null;
  assets: { asset_type: string }[];
  income_assessments: { id: string; area_type: string; family_size: number; earning_members: number; dependent_members: number; household_annual_income: string; customer_monthly_income: string | null; other_income_sources: string | null; existing_loans: { lender: string; outstanding: string; instalment: string }[]; existing_monthly_obligations: string; assessed_at: string }[];
  consents: Consent[];
  documents: Doc[];
  readiness: { steps: { step: Step; done: boolean }[]; first_incomplete: Step | null };
}
export type Step = 'basics' | 'personal' | 'consent' | 'address' | 'identity' | 'household' | 'nominee';
const STEPS: { key: Step; label: string }[] = [
  { key: 'basics', label: 'Basic details' },
  { key: 'identity', label: 'Aadhaar' },
  { key: 'personal', label: 'Personal' },
  { key: 'consent', label: 'Consent' },
  { key: 'address', label: 'Address' },
  { key: 'household', label: 'Household and income' },
  { key: 'nominee', label: 'Nominee and bank' },
];

const maskPhone = (p: string) => `${p.slice(0, 2)}xxxxxx${p.slice(-2)}`;
const loadProfile = (id: string) => api<{ data: Profile }>('GET', `/customers/${id}`).then((r) => r.data);
const toApiError = (e: unknown) => (e instanceof ApiError ? e : new ApiError({ code: 'client', title: (e as Error).message, status: 0 }));

// ---------- List ----------

export function CustomersPage() {
  const { can, session } = useSession();
  // ?q= comes from the header search box; the form below keeps it in the address.
  const [params, setParams] = useSearchParams();
  const search = params.get('q') ?? '';
  const [q, setQ] = useState(search);
  useEffect(() => setQ(search), [search]);
  const setSearch = (v: string) => setParams(v ? { q: v } : {});
  const list = useLoad(() => api<List<CustomerRow>>('GET', `/customers?limit=50${search ? `&q=${encodeURIComponent(search)}` : ''}`), [search]);
  const ownOnly = session?.sees_all === false;
  return (
    <>
      <PageHeader title={ownOnly ? 'My customers' : 'Customers'} crumbs={['Customers']} actions={can('verification.initiate') ? <Link to="/verification/new"><Button variant="primary">+ New walk-in</Button></Link> : undefined} />
      <form className="mb-4 flex gap-2" onSubmit={(e) => { e.preventDefault(); setSearch(q.trim()); }}>
        <Input aria-label="Search by name, customer ID or mobile" placeholder="Name, customer ID or mobile" value={q} onChange={(e) => setQ(e.target.value)} />
        <Button type="submit">Search</Button>
      </form>
      {list.loading ? <Skeleton /> : list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : (
        <DataTable
          rows={list.data?.data ?? []}
          rowKey={(c) => c.id}
          empty={<EmptyState title={search ? 'No customer matches' : 'No customers yet'}>{search ? 'Try part of the name, the customer ID or the mobile number.' : 'Register a customer to start.'}</EmptyState>}
          columns={[
            { key: 'code', label: 'Customer ID', render: (c) => <Link className="font-mono text-primary underline" to={`/customers/${c.id}`}>{c.customer_code}</Link> },
            { key: 'name', label: 'Name', render: (c) => c.full_name },
            { key: 'mobile', label: 'Mobile', render: (c) => <span className="tabular">{maskPhone(c.primary_mobile)}</span> },
            { key: 'center', label: 'Center', render: (c) => c.center ?? 'No center yet' },
            { key: 'loans', label: 'Active loans', align: 'right', render: (c) => c.active_loans },
            { key: 'status', label: 'Status', render: (c) => <StatusBadge status={c.status} /> },

          ]}
        />
      )}
    </>
  );
}

// ---------- Registration wizard (§9.3): saves after each step; resumes at the first unfinished one ----------

export function CustomerWizardPage() {
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [error, setError] = useState<ApiError | null>(null);

  const reload = async (customerId: string) => {
    try {
      const p = await loadProfile(customerId);
      setProfile(p);
      return p;
    } catch (e) {
      setError(toApiError(e));
      return null;
    }
  };
  useEffect(() => {
    if (id) void reload(id);
  }, [id]);

  const stepLocked = (_s: Step) => false;
  const step: Step = !id
    ? 'basics'
    : ((params.get('step') as Step | null) ?? profile?.readiness.first_incomplete ?? 'nominee');
  const go = (s: Step) => setParams({ step: s });
  useEffect(() => {
    document.querySelector('[aria-current="step"]')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [step, profile]);
  const next = async () => {
    const p = await reload(id!);
    const idx = STEPS.findIndex((s) => s.key === step);
    const after = STEPS[idx + 1];
    if (after) go(after.key);
    else if (p) navigate(`/customers/${p.id}`);
  };

  if (error) return <ErrorState error={error} onRetry={() => { setError(null); if (id) void reload(id); }} />;
  if (id && !profile) return <Skeleton />;
  const idx = STEPS.findIndex((s) => s.key === step);
  return (
    <>
      <PageHeader title={profile ? `Register ${profile.full_name}` : 'Register customer'} crumbs={['Customers', 'Register']}>
        {profile && <span className="font-mono">{profile.customer_code}</span>} {profile && '· draft saved'}
      </PageHeader>
      <ol aria-label="Registration steps" className="mb-4 flex gap-1 overflow-x-auto text-xs">
        {STEPS.map((s, i) => {
          const done = profile?.readiness.steps.find((r) => r.step === s.key)?.done;
          const locked = stepLocked(s.key);
          return (
            <li key={s.key} className="shrink-0">
              <button
                type="button"
                disabled={!id || locked}
                aria-current={s.key === step ? 'step' : undefined}
                onClick={() => go(s.key)}
                title={locked ? 'Finish Aadhaar verification first' : undefined}
                className={cx('min-h-11 rounded-[var(--radius-control)] border px-3', s.key === step ? 'border-primary bg-primary text-white' : locked ? 'border-line text-muted opacity-50' : done ? 'border-success text-success' : 'border-line text-muted')}
              >
                {i + 1}. {s.label}{done ? ' ✓' : locked ? ' 🔒' : ''}
              </button>
            </li>
          );
        })}
      </ol>
      <p className="mb-2 text-sm text-muted">Step {idx + 1} of {STEPS.length}</p>
      <Card>
        {step === 'basics' && <BasicsStep onCreated={(newId) => navigate(`/customers/${newId}/complete`)} />}
        {profile && (
          <>
            {step === 'personal' && <PersonalStep p={profile} onSaved={next} />}
            {step === 'consent' && <ConsentStep p={profile} onSaved={next} />}
            {step === 'address' && <AddressStep p={profile} onSaved={next} />}
            {step === 'identity' && <IdentityStep p={profile} onSaved={next} onChanged={() => void reload(profile.id)} />}
            {step === 'household' && <HouseholdStep p={profile} onSaved={next} />}
            {step === 'nominee' && <NomineeStep p={profile} onSaved={next} />}
          </>
        )}
      </Card>
      {profile && (
        <div className="mt-4 flex justify-between">
          <Button onClick={() => navigate('/customers')}>Save and close</Button>
          <Link to={`/customers/${profile.id}`} className="self-center text-sm text-primary underline">Open profile</Link>
        </div>
      )}
    </>
  );
}

// ---------- Complete customer (one page): every part still needed, each saved on its own ----------

const SECTIONS: { key: Exclude<Step, 'basics'>; title: string }[] = [
  { key: 'identity', title: 'Photo and ID' },
  { key: 'personal', title: 'Personal details' },
  { key: 'consent', title: 'Consent' },
  { key: 'address', title: 'Address' },
  { key: 'household', title: 'Household and income' },
  { key: 'nominee', title: 'Nominee and bank' },
];
const OWNERSHIP: Record<string, string> = { self_owned: 'own house', rented: 'rented', parental: 'parental' };

/** Aadhaar first: what is wrong with this person's Aadhaar, and the way to have the Admin look at the card. */
function AadhaarNeeded({ p, onAsked }: { p: Profile; onAsked: () => Promise<unknown> }) {
  const { can } = useSession();
  const s = useSave(async () => { await onAsked(); });
  const consent = p.consents.find((c) => c.purpose === 'aadhaar_verification' && !c.withdrawn_at);
  const front = p.documents.find((d) => d.document_type === 'aadhaar_front');
  const back = p.documents.some((d) => d.document_type === 'aadhaar_back');
  const first = [!(front && back) && 'the pictures of both sides', !consent && 'the consent for the Aadhaar check'].filter(Boolean).join(' and ');
  const waiting = p.aadhaar_check.shown === 'manual_review';
  return (
    <Card className="mb-4 border-warning bg-warning/10">
      <p className="flex flex-wrap items-center gap-2 font-semibold">Aadhaar <CheckStatus shown={p.aadhaar_check.shown} /></p>
      <p className="mt-1 text-sm">No loan can be submitted: {p.aadhaar_check.why}.</p>
      {!waiting && can('verification.initiate') && (first ? <p className="mt-1 text-sm">Save {first} below, then ask the Admin to check the card.</p> : (
        <>
          <FormError error={s.error} />
          <Button className="mt-3" busy={s.busy} onClick={() => void s.run(() => api('POST', '/verifications', { customer_id: p.id, verification_type: 'aadhaar', consent_id: consent!.id, subject_document_id: front!.id }).then(() => undefined))}>Ask the Admin to check the card</Button>
        </>
      ))}
    </Card>
  );
}

/** Parts the short form on top can finish. */
const QUICK: Exclude<Step, 'basics'>[] = ['personal', 'consent', 'address', 'household', 'nominee'];

/** A short line saying what is already saved in a finished section. */
function sectionSummary(key: Exclude<Step, 'basics'>, p: Profile): string {
  const nominee = p.nominees.find((n) => n.is_current);
  const addr = p.addresses.find((a) => a.is_current && a.address_type === 'present');
  const income = p.income_assessments[0];
  const aadhaar = p.identifiers.find((i) => i.type === 'aadhaar' && i.current)?.masked;
  switch (key) {
    case 'identity': return [p.photo_file_id ? 'Photo saved' : 'No photo', aadhaar ? `Aadhaar ${aadhaar}` : null].filter(Boolean).join(' · ');
    case 'personal': return [p.gender, p.marital_status, p.occupation].filter(Boolean).join(' · ');
    case 'consent': return p.consents.filter((c) => !c.withdrawn_at).map((c) => c.purpose.replace(/_/g, ' ')).join(', ');
    case 'address': return addr ? [addr.city, addr.pin_code, addr.residence_years ? counted(Number(addr.residence_years), 'year') : null, addr.ownership_status ? OWNERSHIP[addr.ownership_status] ?? addr.ownership_status : null].filter(Boolean).join(' · ') : '';
    case 'household': return income ? `Household income ${rupees(income.household_annual_income)} a year` : '';
    case 'nominee': return nominee ? `${nominee.full_name} (${nominee.relationship})` : '';
  }
}

/** Only an in-app path may be a return address: never another site. */
const safeBack = (v: string | null) => (v && v.startsWith('/') && !v.startsWith('//') ? v : null);

export function CustomerCompletePage() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const back = safeBack(params.get('back'));
  // "Fix" on a loan's income line comes here with part=income (F-02).
  const confirmIncome = params.get('part') === 'income';
  const { can } = useSession();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  // A product that requires the PAN check makes the PAN card needed. If the list cannot be read, say so (rule 8).
  const products = useLoad(() => api<List<{ loan_type: string; is_active: boolean; required_verifications: string[] }>>('GET', '/products').then((r) => r.data));
  const checks = requiredChecks(products.data ?? []);
  const panNeeded = checks.includes('pan');
  const consentsNeeded = neededConsents(checks);

  const done = (key: Exclude<Step, 'basics'>, p: Profile) => {
    const ready = p.readiness.steps.find((r) => r.step === key)?.done ?? false;
    if (key === 'identity' && panNeeded) return ready && p.documents.some((d) => d.document_type === 'pan');
    if (key === 'consent') return ready && consentsNeeded.every((n) => p.consents.some((c) => c.purpose === n.purpose && !c.withdrawn_at));
    return ready;
  };
  const firstOpen = (p: Profile) => SECTIONS.find((x) => !done(x.key, p))?.key ?? null;

  const reload = async () => {
    try {
      const p = await loadProfile(id!);
      setProfile(p);
      return p;
    } catch (e) {
      setError(toApiError(e));
      return null;
    }
  };
  useEffect(() => {
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  // Open the first unfinished part once both the profile and the products (which say what is needed) are in.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current || !profile || products.loading) return;
    opened.current = true;
    if (confirmIncome) {
      // Saved amounts are confirmed in the card on top; without them the household part is where they are entered.
      if (!canConfirm(profile)) {
        setOpen('household');
        requestAnimationFrame(() => document.getElementById('section-household')?.scrollIntoView({ block: 'start' }));
      }
      return;
    }
    // The short form on top covers the other parts; only the photo and ID need their own part.
    setOpen(!done('identity', profile) ? 'identity' : QUICK.some((k) => !done(k, profile)) ? null : firstOpen(profile));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile, products.loading]);
  /** After a save, open the next unfinished part below this one, then any unfinished part above it. */
  const savedFrom = (key: string) => async () => {
    const p = await reload();
    if (!p) return;
    // Changed amounts were saved instead of confirmed: that settles the income too, so go back to the loan.
    if (confirmIncome && key === 'household' && back) return navigate(back);
    const at = SECTIONS.findIndex((x) => x.key === key);
    const ordered = [...SECTIONS.slice(at + 1), ...SECTIONS.slice(0, at + 1)];
    const nextKey = ordered.find((x) => !done(x.key, p))?.key ?? null;
    setOpen(nextKey);
    requestAnimationFrame(() => document.getElementById(`section-${nextKey ?? key}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };

  if (error) return <ErrorState error={error} onRetry={() => { setError(null); void reload(); }} />;
  if (!profile) return <Skeleton />;
  const finished = SECTIONS.filter((x) => done(x.key, profile)).length;
  const all = finished === SECTIONS.length && profile.aadhaar_check.enough;
  const hasAddress = profile.addresses.some((a) => a.is_current && a.address_type === 'present');
  const quick = QUICK.filter((k) => !done(k, profile) && (k !== 'address' || hasAddress));
  const given = (purpose: string) => profile.consents.some((c) => c.purpose === purpose && !c.withdrawn_at);
  const askConsents = quick.includes('consent')
    ? PURPOSES.filter((x) => !given(x.key) && (x.required || consentsNeeded.some((n) => n.purpose === x.key))).map((x) => ({ key: x.key, label: consentsNeeded.some((n) => n.purpose === x.key) ? `${x.label}, needed for a loan` : x.label, required: Boolean(x.required) }))
    : [];
  return (
    <>
      <PageHeader title={`Complete ${profile.full_name}`} crumbs={['Customers', 'Complete']}>
        <span className="font-mono">{profile.customer_code}</span> · {finished} of {SECTIONS.length} done · each part is saved on its own
      </PageHeader>
      {products.error && <p role="alert" className="mb-3 rounded-card bg-warning/10 p-2 text-sm text-warning">Could not check whether a PAN card is needed: {products.error.message}</p>}
      {confirmIncome && canConfirm(profile) && <ConfirmIncome p={profile} back={back} onChange={() => { setOpen('household'); requestAnimationFrame(() => document.getElementById('section-household')?.scrollIntoView({ behavior: 'smooth', block: 'start' })); }} />}
      {confirmIncome && !canConfirm(profile) && <p role="status" className="mb-4 rounded-card border border-warning bg-warning/10 p-3 text-sm">The income must be confirmed for this loan. Some of it was never saved: fill in the income under “Household and income” below and save.</p>}
      {all && !confirmIncome && (
        <Card className="mb-4 border-success bg-success/10">
          <p className="font-semibold text-success">✓ Ready for a loan</p>
          <div className="mt-3 flex flex-col gap-2 md:flex-row">
            {back ? <Link to={back}><Button variant="primary" className="w-full md:w-auto">Back to the loan</Button></Link>
              : can('application.write') && <Link to={`/sales/new/individual?customer=${profile.id}`}><Button variant="primary" className="w-full md:w-auto">Start an individual loan</Button></Link>}
            <Link to={`/customers/${profile.id}`}><Button className="w-full md:w-auto">Open profile</Button></Link>
          </div>
        </Card>
      )}
      {!profile.aadhaar_check.enough && <AadhaarNeeded p={profile} onAsked={reload} />}
      {quick.length > 0 && !products.loading && <QuickRegistration p={profile} missing={new Set(quick)} consents={askConsents} onSaved={reload} />}
      {quick.length > 0 && <h2 className="mb-2 mt-6 text-sm font-semibold text-muted">All details, to check or change</h2>}
      <div className="space-y-3">
        {SECTIONS.map((x) => {
          const ok = done(x.key, profile);
          const isOpen = open === x.key;
          return (
            <Card key={x.key} className="p-0! md:p-0! xl:p-0!">
              <span id={`section-${x.key}`} className="block scroll-mt-20" />
              <button type="button" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : x.key)} className="flex min-h-14 w-full items-center justify-between gap-3 px-4 py-3 text-left">
                <span>
                  <span className="font-semibold">{x.title}</span>
                  {ok && !isOpen && <span className="block text-xs text-muted">{sectionSummary(x.key, profile)}</span>}
                </span>
                <span className={cx('shrink-0 text-sm', ok ? 'text-success' : 'text-warning')}>{ok ? '✓ Done' : '⚠ Needed'} <span aria-hidden>{isOpen ? '▴' : '▾'}</span></span>
              </button>
              {isOpen && (
                <div className="border-t border-line px-4 pb-4 pt-2">
                  {x.key === 'identity' && <IdentityStep p={profile} panNeeded={panNeeded} onSaved={savedFrom(x.key)} onChanged={() => void reload()} />}
                  {x.key === 'personal' && <PersonalStep p={profile} onSaved={savedFrom(x.key)} />}
                  {x.key === 'consent' && <ConsentStep p={profile} needed={consentsNeeded} onSaved={savedFrom(x.key)} />}
                  {x.key === 'address' && <AddressStep p={profile} onSaved={savedFrom(x.key)} />}
                  {x.key === 'household' && <HouseholdStep p={profile} onSaved={savedFrom(x.key)} />}
                  {x.key === 'nominee' && <NomineeStep p={profile} onSaved={savedFrom(x.key)} />}
                </div>
              )}
            </Card>
          );
        })}
      </div>
      <div className="mt-4 flex justify-between">
        {back ? <Link to={back}><Button>Back to the loan</Button></Link> : <Button onClick={() => history.back()}>Close</Button>}
        <Link to={`/customers/${profile.id}`} className="self-center text-sm text-primary underline">Open profile</Link>
      </div>
    </>
  );
}

/** The newest assessment can be confirmed in one step only when nothing in it is missing. */
const canConfirm = (p: Profile) => Boolean(p.income_assessments[0]?.customer_monthly_income);

/** F-02: a repeat loan needs the income confirmed again. The saved amounts are shown; one button records them again for this loan. */
function ConfirmIncome({ p, back, onChange }: { p: Profile; back: string | null; onChange: () => void }) {
  const navigate = useNavigate();
  const i = p.income_assessments[0]!;
  const s = useSave(() => navigate(back ?? `/customers/${p.id}`));
  const confirmIt = () =>
    s.run(() =>
      api('POST', `/customers/${p.id}/income-assessments`, {
        area_type: i.area_type, family_size: i.family_size, earning_members: i.earning_members, dependent_members: i.dependent_members,
        customer_monthly_income: i.customer_monthly_income, household_annual_income: i.household_annual_income,
        existing_loans: i.existing_loans, no_existing_loans: i.existing_loans.length === 0, existing_monthly_obligations: i.existing_monthly_obligations,
        ...(i.other_income_sources ? { other_income_sources: i.other_income_sources } : {}),
      }),
    );
  return (
    <Card className="mb-4 border-warning">
      <h2 className="text-lg font-semibold">Confirm the income for this loan</h2>
      <p className="mt-1 text-sm">Each new loan needs the income confirmed again. Ask {p.full_name} if these amounts, saved {fmtDateTime(i.assessed_at)}, are still right.</p>
      <div className="my-3">
        <Facts rows={[
          ['Own income a month', rupees(i.customer_monthly_income)],
          ['Whole family’s income a year', rupees(i.household_annual_income)],
          ['Family', `${i.family_size}, ${i.earning_members} earning`],
          ['Other loans', i.existing_loans.length === 0 ? 'None' : i.existing_loans.map((l) => `${l.lender}: ${rupees(l.outstanding)} to pay, ${rupees(l.instalment)} a month`).join('; ')],
        ]} />
      </div>
      <FormError error={s.error} />
      <div className="flex flex-col gap-2 md:flex-row">
        <Button variant="primary" busy={s.busy} onClick={() => void confirmIt()}>Confirm</Button>
        <Button onClick={onChange}>Something changed</Button>
      </div>
    </Card>
  );
}

/** Runs a save; on success calls onDone. Errors stay on screen with the request ID (rule 8). */
function useSave(onDone: () => Promise<void> | void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      await onDone();
    } catch (e) {
      setError(toApiError(e));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, run, fe: fieldErrors(error) };
}

function StepButtons({ busy, label = 'Save and continue', extra }: { busy: boolean; label?: string; extra?: ReactNode }) {
  return (
    <div className="mt-4 flex flex-col gap-2 md:flex-row">
      <Button variant="primary" type="submit" busy={busy} className="w-full md:w-auto">{label}</Button>
      {extra}
    </div>
  );
}

function BasicsStep({ onCreated }: { onCreated: (id: string) => void }) {
  const branches = useLoad(loadOpenBranches);
  const [f, setF] = useState({ full_name: '', full_name_ta: '', date_of_birth: '', primary_mobile: '', branch_id: '', center_id: '' });
  const centers = useLoad(() => (f.branch_id ? api<List<Center>>('GET', `/centers?branch_id=${f.branch_id}&limit=200`).then((r) => r.data) : Promise.resolve([] as Center[])), [f.branch_id]);
  const [possible, setPossible] = useState(false);
  const created = useRef('');
  const s = useSave(() => onCreated(created.current));
  useEffect(() => {
    if (!f.branch_id && branches.data?.[0]) setF((x) => ({ ...x, branch_id: branches.data![0]!.id }));
  }, [branches.data, f.branch_id]);
  useEffect(() => {
    if (centers.data && !centers.data.some((c) => c.id === f.center_id)) setF((x) => ({ ...x, center_id: centers.data?.[0]?.id ?? '' }));
  }, [centers.data, f.center_id]);

  const create = (ack: boolean) =>
    s.run(async () => {
      try {
        const body = { ...f, full_name_ta: f.full_name_ta || undefined, duplicate_ack: ack };
        const r = await api<{ data: { id: string } }>('POST', '/customers', body);
        created.current = r.data.id;
      } catch (e) {
        if (e instanceof ApiError && e.problem.code === 'duplicate_possible') setPossible(true);
        throw e;
      }
    });
  const submit = (e: FormEvent) => { e.preventDefault(); setPossible(false); void create(false); };

  if (branches.error) return <ErrorState error={branches.error} onRetry={branches.reload} />;
  return (
    <form onSubmit={submit} noValidate className="grid gap-4 md:grid-cols-2">
      {possible ? (
        <div role="alertdialog" aria-label="Possible duplicate" className="rounded-card border border-warning/40 bg-warning/5 p-3 text-sm md:col-span-2">
          <p className="font-medium">A customer with these details may already exist. Request a review.</p>
          <p className="mt-1 text-muted">An admin will check both records before any application is submitted.</p>
          <div className="mt-3 flex flex-col gap-2 md:flex-row">
            <Button variant="primary" type="button" busy={s.busy} onClick={() => void create(true)}>Continue and request review</Button>
            <Button type="button" onClick={() => { setPossible(false); s.setError(null); }}>Check the details</Button>
          </div>
        </div>
      ) : <div className="md:col-span-2"><FormError error={s.error} /></div>}
      <Field label="Full name" required error={s.fe.full_name} hint="As on the identity document"><Input value={f.full_name} onChange={(e) => setF({ ...f, full_name: e.target.value })} autoComplete="off" /></Field>
      <Field label="Name in Tamil" error={s.fe.full_name_ta}><Input lang="ta" value={f.full_name_ta} onChange={(e) => setF({ ...f, full_name_ta: e.target.value })} /></Field>
      <Field label="Date of birth" required error={s.fe.date_of_birth}><Input type="date" value={f.date_of_birth} onChange={(e) => setF({ ...f, date_of_birth: e.target.value })} /></Field>
      <Field label="Mobile number" required error={s.fe.primary_mobile} hint="10 digits"><Input inputMode="numeric" maxLength={10} value={f.primary_mobile} onChange={(e) => setF({ ...f, primary_mobile: e.target.value.replace(/\D/g, '') })} /></Field>
      <Field label="Branch" required error={s.fe.branch_id}>
        <Select value={f.branch_id} onChange={(e) => setF({ ...f, branch_id: e.target.value, center_id: '' })}>
          {(branches.data ?? []).map((b) => <option key={b.id} value={b.id}>{b.code} · {b.name}</option>)}
        </Select>
      </Field>
      <Field label="Center" required error={s.fe.center_id}>
        <Select value={f.center_id} onChange={(e) => setF({ ...f, center_id: e.target.value })}>
          {(centers.data ?? []).map((c) => <option key={c.id} value={c.id}>{c.code} · {c.name}</option>)}
        </Select>
      </Field>
      {!possible && <div className="md:col-span-2"><StepButtons busy={s.busy} label="Save draft and continue" /></div>}
    </form>
  );
}

function PersonalStep({ p, onSaved }: { p: Profile; onSaved: () => Promise<void> }) {
  const [f, setF] = useState({ gender: p.gender ?? '', marital_status: p.marital_status ?? '', occupation: p.occupation ?? '', education: p.education ?? '', father_name: p.father_name ?? '', spouse_name: p.spouse_name ?? '', alternate_mobile: p.alternate_mobile ?? '', email: p.email ?? '' });
  const s = useSave(onSaved);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const body: Record<string, unknown> = { version: p.version };
    for (const [k, v] of Object.entries(f)) if (v !== '') body[k] = v;
    void s.run(() => api('PATCH', `/customers/${p.id}`, body));
  };
  return (
    <form onSubmit={submit} noValidate className="grid gap-4 md:grid-cols-2">
      <div className="md:col-span-2"><FormError error={s.error} /></div>
      <Field label="Gender" required error={s.fe.gender}>
        <Select value={f.gender} onChange={(e) => setF({ ...f, gender: e.target.value })}>
          <option value="">Choose</option><option value="female">Female</option><option value="male">Male</option><option value="other">Other</option><option value="undisclosed">Prefer not to say</option>
        </Select>
      </Field>
      <Field label="Marital status" required error={s.fe.marital_status}>
        <Select value={f.marital_status} onChange={(e) => setF({ ...f, marital_status: e.target.value })}>
          <option value="">Choose</option><option value="married">Married</option><option value="single">Single</option><option value="widow">Widow</option><option value="divorced">Divorced</option>
        </Select>
      </Field>
      <Field label="Occupation" required error={s.fe.occupation}><Input value={f.occupation} onChange={(e) => setF({ ...f, occupation: e.target.value })} /></Field>
      <Field label="Education" error={s.fe.education}><Input value={f.education} onChange={(e) => setF({ ...f, education: e.target.value })} /></Field>
      <Field label="Father's name" error={s.fe.father_name}><Input value={f.father_name} onChange={(e) => setF({ ...f, father_name: e.target.value })} /></Field>
      {['married', 'widow'].includes(f.marital_status) && <Field label="Husband’s / wife’s name" error={s.fe.spouse_name}><Input value={f.spouse_name} onChange={(e) => setF({ ...f, spouse_name: e.target.value })} /></Field>}
      <Field label="Alternate mobile" error={s.fe.alternate_mobile}><Input inputMode="numeric" maxLength={10} value={f.alternate_mobile} onChange={(e) => setF({ ...f, alternate_mobile: e.target.value.replace(/\D/g, '') })} /></Field>
      <Field label="Email" error={s.fe.email}><Input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
      <div className="md:col-span-2"><StepButtons busy={s.busy} /></div>
    </form>
  );
}

const PURPOSES: { key: string; label: string; required?: boolean }[] = [
  { key: 'loan_processing', label: 'Loan processing', required: true },
  { key: 'aadhaar_verification', label: 'Aadhaar verification' },
  { key: 'pan_verification', label: 'PAN verification' },
  { key: 'credit_bureau', label: 'Credit bureau check' },
  { key: 'location_capture', label: 'Location (GPS) at the home' },
];

/** One record per purpose (§8.2). The notice text is a labelled placeholder: no legal text is written here (rule 7). */
function ConsentStep({ p, onSaved, needed = [] }: { p: Profile; onSaved: () => Promise<void>; needed?: { purpose: string; check: string }[] }) {
  const notices = useLoad(() => api<{ data: Record<string, string> }>('GET', '/consents/notices').then((r) => r.data));
  const active = new Set(p.consents.filter((c) => !c.withdrawn_at).map((c) => c.purpose));
  // Consents the loan products' checks need are labelled, never ticked for the customer.
  const [chosen, setChosen] = useState<Set<string>>(new Set(['loan_processing', ...active]));
  const neededFor = (purpose: string) => needed.find((n) => n.purpose === purpose);
  const [language, setLanguage] = useState<'ta' | 'en'>('ta');
  const [method, setMethod] = useState<'in_app' | 'signature' | 'thumb_impression'>('in_app');
  const [evidence, setEvidence] = useState<string | null>(null);
  const s = useSave(onSaved);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void s.run(async () => {
      for (const purpose of chosen) {
        if (active.has(purpose)) continue;
        await api('POST', '/consents', { customer_id: p.id, purpose, notice_version: notices.data![purpose], language, method, ...(evidence ? { evidence_file_id: evidence } : {}) });
      }
    });
  };
  if (notices.loading) return <Skeleton rows={3} />;
  if (notices.error) return <ErrorState error={notices.error} onRetry={notices.reload} />;
  return (
    <form onSubmit={submit} noValidate>
      <FormError error={s.error} />
      <div className="my-3 rounded-card border-2 border-dashed border-warning bg-warning/5 p-4 text-sm" lang={language}>
        <p className="font-semibold text-warning">DUMMY NOTICE – NOT LEGAL TEXT</p>
        <p className="mt-1">The approved consent notice in Tamil and English is not confirmed yet. Read the printed notice to the customer. Version: <span className="font-mono">{notices.data?.loan_processing}</span></p>
      </div>
      <fieldset className="space-y-2">
        <legend className="mb-1 text-sm font-medium">Purposes the customer agrees to</legend>
        {PURPOSES.map((x) => (
          <label key={x.key} className="flex min-h-11 items-center gap-3 rounded-card border border-line px-3">
            <input type="checkbox" className="size-5" checked={chosen.has(x.key)} disabled={x.required || active.has(x.key)} onChange={(e) => { const n = new Set(chosen); if (e.target.checked) n.add(x.key); else n.delete(x.key); setChosen(n); }} />
            <span className="text-sm">{x.label}{x.required ? ' (required)' : neededFor(x.key) ? ` (needed for the ${CHECK_NAME[neededFor(x.key)!.check] ?? neededFor(x.key)!.check} check)` : ''}{active.has(x.key) ? ' · recorded' : ''}</span>
          </label>
        ))}
      </fieldset>
      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <Field label="Notice language"><Select value={language} onChange={(e) => setLanguage(e.target.value as 'ta' | 'en')}><option value="ta">Tamil</option><option value="en">English</option></Select></Field>
        <Field label="How the customer agreed">
          <Select value={method} onChange={(e) => { setMethod(e.target.value as typeof method); setEvidence(null); }}>
            <option value="in_app">On this screen</option><option value="signature">Signed paper</option><option value="thumb_impression">Thumb impression</option>
          </Select>
        </Field>
      </div>
      {method !== 'in_app' && (
        <div className="mt-4">
          {evidence ? <p className="text-sm text-success">Signed form attached.</p> : <DocumentUploader label="Signed consent form" classification="signed_document" mask={false} onUploaded={(id) => setEvidence(id)} />}
        </div>
      )}
      <StepButtons busy={s.busy} />
    </form>
  );
}

function AddressStep({ p, onSaved }: { p: Profile; onSaved: () => Promise<void> }) {
  const cur = p.addresses.find((a) => a.is_current && a.address_type === 'present');
  const [f, setF] = useState({ door_number: cur?.door_number ?? '', street: cur?.street ?? '', area: cur?.area ?? '', village: cur?.village ?? '', city: cur?.city ?? '', district: cur?.district ?? '', state: cur?.state ?? 'Tamil Nadu', pin_code: cur?.pin_code ?? '', landmark: cur?.landmark ?? '', residence_years: cur?.residence_years ?? '', ownership_status: cur?.ownership_status ?? '' });
  const [gps, setGps] = useState<{ latitude: number; longitude: number; accuracy_m: number } | null>(null);
  const [gpsError, setGpsError] = useState<string | null>(null);
  const locationConsent = p.consents.find((c) => c.purpose === 'location_capture' && !c.withdrawn_at);
  const s = useSave(onSaved);
  const capture = () => {
    setGpsError(null);
    if (!navigator.geolocation) return setGpsError('This phone cannot share its location.');
    navigator.geolocation.getCurrentPosition(
      (pos) => setGps({ latitude: Number(pos.coords.latitude.toFixed(6)), longitude: Number(pos.coords.longitude.toFixed(6)), accuracy_m: Math.round(pos.coords.accuracy) }),
      (err) => setGpsError(`Location not captured: ${err.message}`),
      { enableHighAccuracy: true, timeout: 20000 },
    );
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const body: Record<string, unknown> = { address_type: 'present', residence_years: f.residence_years === '' ? undefined : Number(f.residence_years) };
    for (const [k, v] of Object.entries(f)) if (v !== '' && k !== 'residence_years') body[k] = v;
    if (gps && locationConsent) body.gps = { ...gps, consent_id: locationConsent.id };
    void s.run(() => api('PUT', `/customers/${p.id}/address`, body));
  };
  const input = (k: keyof typeof f, label: string, req = false, extra: Record<string, unknown> = {}) => (
    <Field label={label} required={req} error={s.fe[k]}><Input value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} {...extra} /></Field>
  );
  return (
    <form onSubmit={submit} noValidate className="grid gap-4 md:grid-cols-2">
      <div className="md:col-span-2"><FormError error={s.error} /></div>
      {input('door_number', 'Door number')}
      {input('street', 'Street', false)}
      {input('area', 'Area')}
      {input('village', 'Village')}
      {input('city', 'City', true)}
      {input('district', 'District')}
      {input('state', 'State', true)}
      {input('pin_code', 'PIN code', true, { inputMode: 'numeric', maxLength: 6 })}
      {input('landmark', 'Landmark')}
      {input('residence_years', 'Years at this address', true, { inputMode: 'decimal' })}
      <Field label="Ownership" required error={s.fe.ownership_status}>
        <Select value={f.ownership_status} onChange={(e) => setF({ ...f, ownership_status: e.target.value })}>
          <option value="">Choose</option><option value="self_owned">Self-owned</option><option value="rented">Rented</option><option value="parental">Parental</option>
        </Select>
      </Field>
      <div className="md:col-span-2 text-sm">
        {locationConsent ? (
          <>
            <Button type="button" onClick={capture}>Capture GPS location</Button>
            {gps && <p className="mt-1 text-success">Location captured, accuracy {gps.accuracy_m} m.</p>}
            {gpsError && <p className="mt-1 text-danger" role="alert">{gpsError}</p>}
          </>
        ) : <p className="text-muted">GPS is off: the customer has not given location consent.</p>}
      </div>
      <div className="md:col-span-2"><StepButtons busy={s.busy} /></div>
    </form>
  );
}


function IdentityStep({ p, onSaved, onChanged, panNeeded = false }: { p: Profile; onSaved: () => Promise<void>; onChanged: () => void; panNeeded?: boolean }) {
  const has = (t: string) => p.documents.some((d) => d.document_type === t);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [f, setF] = useState({ aadhaar: '', pan: '' });
  const [note, setNote] = useState<string[]>([]);
  const front = useRef<UploaderHandle>(null);
  const backSide = useRef<UploaderHandle>(null);
  const photo = useRef<UploaderHandle>(null);

  const pick = (document_type: 'pan') => async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusy(true); setError(null);
    try {
      const file_id = await uploadFile(file, file.name, 'identity');
      await api('POST', `/customers/${p.id}/documents`, { document_type, file_id });
      onChanged();
    } catch (err) { setError(toApiError(err)); } finally { setBusy(false); e.target.value = ''; }
  };

  const saveIdentifiers = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null); setNote([]);
    try {
      // A picture that was chosen but not uploaded goes up now; nothing is dropped without a word (F-10).
      const notes: string[] = [];
      const needed: string[] = [];
      for (const [label, handle, saved] of [['Aadhaar front', front, has('aadhaar_front')], ['Aadhaar back', backSide, has('aadhaar_back')], ['Customer photograph', photo, Boolean(p.photo_file_id)]] as const) {
        const r = (await handle.current?.finish()) ?? 'none';
        if (r === 'mask') notes.push(`${label}: drag over the first eight digits in the picture to black them out, then press Continue again.`);
        else if (r === 'failed') notes.push(`${label}: not uploaded. The reason is shown next to it.`);
        else if (r === 'none' && !saved) needed.push(label);
      }
      if (!f.aadhaar.trim() && !current('aadhaar')) needed.push('Aadhaar, last four digits');
      if (panNeeded && !has('pan')) needed.push('PAN card');
      if (needed.length) notes.push(`Still needed: ${needed.join(', ')}.`);
      if (f.aadhaar.trim()) await api('PUT', `/customers/${p.id}/identifiers`, { id_type: 'aadhaar', value: f.aadhaar.trim() });
      if (f.pan.trim()) await api('PUT', `/customers/${p.id}/identifiers`, { id_type: 'pan', value: f.pan.trim().toUpperCase() });
      if (notes.length) {
        setNote(notes);
        onChanged();
      } else await onSaved();
    } catch (err) { setError(toApiError(err)); } finally { setBusy(false); }
  };

  const current = (t: string) => p.identifiers.find((i) => i.type === t && i.current)?.masked;

  return (
    <form className="space-y-5" onSubmit={saveIdentifiers} noValidate>
      <FormError error={error} />
      <div className="grid gap-4 md:grid-cols-2">
        <Field label="Aadhaar: last four digits only" hint={current('aadhaar') ? `Saved: ${current('aadhaar')}` : 'Never type the full number'}>
          <Input inputMode="numeric" maxLength={4} autoComplete="off" value={f.aadhaar} onChange={(e) => setF({ ...f, aadhaar: e.target.value.replace(/\D/g, '') })} />
        </Field>
        <Field label="PAN" hint={current('pan') ? `Saved: ${current('pan')}` : panNeeded ? 'Needed: a loan product checks the PAN' : 'If the customer has one'}>
          <Input autoComplete="off" maxLength={10} value={f.pan} onChange={(e) => setF({ ...f, pan: e.target.value.toUpperCase() })} />
        </Field>
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        <Field label="Aadhaar front">
          {has('aadhaar_front') ? <p className="text-sm text-success">Saved.</p> : (
            <DocumentUploader ref={front} label="Aadhaar front" classification="identity" mask onUploaded={async (file_id) => { await api('POST', `/customers/${p.id}/documents`, { document_type: 'aadhaar_front', file_id }); onChanged(); }} />
          )}
        </Field>
        <Field label="Aadhaar back">
          {has('aadhaar_back') ? <p className="text-sm text-success">Saved.</p> : (
            <DocumentUploader ref={backSide} label="Aadhaar back" classification="identity" mask onUploaded={async (file_id) => { await api('POST', `/customers/${p.id}/documents`, { document_type: 'aadhaar_back', file_id }); onChanged(); }} />
          )}
        </Field>
        <Field label={panNeeded ? 'PAN card (needed for loans)' : 'PAN card (optional)'}>
          {has('pan') ? <p className="text-sm text-success">Saved.</p> : (
            <input type="file" accept="image/jpeg,image/png,application/pdf" disabled={busy} className="block min-h-11 w-full text-sm file:mr-3 file:min-h-11 file:rounded-[8px] file:border file:border-line file:bg-surface file:px-3" onChange={pick('pan')} />
          )}
        </Field>
        <Field label="Customer photograph">
          {p.photo_file_id ? <p className="text-sm text-success">Saved.</p> : (
            <DocumentUploader ref={photo} label="Customer photograph" classification="photo" mask={false} onUploaded={async (id) => { await api('PATCH', `/customers/${p.id}`, { photo_file_id: id, version: p.version }); onChanged(); }} />
          )}
        </Field>
      </div>
      {note.length > 0 && (
        <div role="alert" className="rounded-card border border-warning bg-warning/10 p-3 text-sm">
          <p className="font-semibold">This part is not finished yet:</p>
          <ul className="mt-1 list-disc pl-5">{note.map((n) => <li key={n}>{n}</li>)}</ul>
        </div>
      )}
      <div className="flex justify-end">
        <Button variant="primary" type="submit" busy={busy}>Continue</Button>
      </div>
    </form>
  );
}

const ASSETS = ['fridge', 'washing_machine', 'air_cooler', 'television', 'gas_cylinder', 'two_wheeler', 'auto_tempo', 'other_four_wheeler', 'land', 'shop', 'other_property'];
const HOUSING = [['pucca_tile_flooring', 'Pucca, tile flooring'], ['pucca_cement_flooring', 'Pucca, cement flooring'], ['patra_roof_wall', 'Patra roof or wall'], ['pucca_with_slab', 'Pucca with slab']] as const;

function HouseholdStep({ p, onSaved }: { p: Profile; onSaved: () => Promise<void> }) {
  const [family, setFamily] = useState(p.family.length ? p.family.map((m) => ({ full_name: m.full_name, age: m.age === null ? '' : String(m.age), relationship: m.relationship, is_earning: m.is_earning })) : [{ full_name: '', age: '', relationship: '', is_earning: false }]);
  const [housing, setHousing] = useState<Record<string, boolean>>(Object.fromEntries(HOUSING.map(([k]) => [k, Boolean(p.housing?.[k])])));
  const [toilet, setToilet] = useState<string>(p.housing?.toilet_available === null || p.housing === null ? '' : String(p.housing.toilet_available));
  const [assets, setAssets] = useState<Set<string>>(new Set(p.assets.map((a) => a.asset_type)));
  // The newest saved assessment, shown so nobody types it again. Other loans are asked each time: "none" is only ever the person's own answer (§9.3).
  const last = p.income_assessments[0];
  const [inc, setInc] = useState({ area_type: last?.area_type ?? '', customer_monthly_income: last?.customer_monthly_income ?? '', household_annual_income: last?.household_annual_income ?? '', other_income_sources: last?.other_income_sources ?? '' });
  const [hasLoans, setHasLoans] = useState(last && last.existing_loans.length > 0 ? 'yes' : '');
  const [loans, setLoans] = useState(last && last.existing_loans.length > 0 ? last.existing_loans.map((l) => ({ lender: l.lender, outstanding: l.outstanding, instalment: l.instalment })) : [{ lender: '', outstanding: '', instalment: '' }]);
  const s = useSave(onSaved);
  const members = family.filter((m) => m.full_name.trim());
  // The short form saves only the family size. Until members are listed here, that saved size stands.
  const earning = members.length === 0 && last ? last.earning_members : members.filter((m) => m.is_earning).length + 1;
  const size = members.length === 0 && last ? last.family_size : members.length + 1;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void s.run(async () => {
      const need = [...(inc.area_type ? [] : ['area_type']), ...(hasLoans ? [] : ['no_existing_loans'])];
      if (need.length) throw new ApiError({ code: 'validation_failed', title: 'Fill in the fields marked below', status: 422, errors: need.map((field) => ({ field, message: 'Needed' })) });
      const listed = hasLoans === 'yes' ? loans.map((l) => ({ lender: l.lender, outstanding: typedMoney(l.outstanding), instalment: typedMoney(l.instalment) })) : [];
      await api('PUT', `/customers/${p.id}/household`, {
        family: members.map((m, i) => ({ serial_no: i + 1, full_name: m.full_name, age: m.age === '' ? null : Number(m.age), relationship: m.relationship, is_earning: m.is_earning })),
        housing: { ...housing, toilet_available: toilet === '' ? null : toilet === 'true' },
        assets: [...assets].map((asset_type) => ({ asset_type })),
      });
      await api('POST', `/customers/${p.id}/income-assessments`, {
        area_type: inc.area_type, family_size: size, earning_members: earning, dependent_members: size - earning,
        customer_monthly_income: typedMoney(inc.customer_monthly_income), household_annual_income: typedMoney(inc.household_annual_income),
        existing_monthly_obligations: addMoney(listed.map((l) => l.instalment)), existing_loans: listed, no_existing_loans: hasLoans === 'no',
        ...(inc.other_income_sources ? { other_income_sources: inc.other_income_sources } : {}),
      });
    });
  };
  return (
    <form onSubmit={submit} noValidate>
      <FormError error={s.error} />
      <h2 className="mt-2 text-base font-semibold">Family members</h2>
      <p className="text-xs text-muted">Not counting the customer. Family size {size}, earning {earning} (customer counted as earning).</p>
      <div className="mt-2 space-y-3">
        {family.map((m, i) => (
          <div key={i} className="grid grid-cols-2 gap-2 rounded-card border border-line p-3 md:grid-cols-5">
            <Input aria-label={`Member ${i + 1} name`} placeholder="Name" className="col-span-2" value={m.full_name} onChange={(e) => setFamily(family.map((x, j) => (j === i ? { ...x, full_name: e.target.value } : x)))} />
            <Input aria-label={`Member ${i + 1} relationship`} placeholder="Relationship" value={m.relationship} onChange={(e) => setFamily(family.map((x, j) => (j === i ? { ...x, relationship: e.target.value } : x)))} />
            <Input aria-label={`Member ${i + 1} age`} placeholder="Age" inputMode="numeric" value={m.age} onChange={(e) => setFamily(family.map((x, j) => (j === i ? { ...x, age: e.target.value.replace(/\D/g, '') } : x)))} />
            <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" className="size-5" checked={m.is_earning} onChange={(e) => setFamily(family.map((x, j) => (j === i ? { ...x, is_earning: e.target.checked } : x)))} />Earns</label>
          </div>
        ))}
        <Button type="button" variant="ghost" onClick={() => setFamily([...family, { full_name: '', age: '', relationship: '', is_earning: false }])}>Add family member</Button>
      </div>
      <h2 className="mt-4 text-base font-semibold">Housing</h2>
      <div className="mt-2 grid gap-2 md:grid-cols-2">
        {HOUSING.map(([k, label]) => (
          <label key={k} className="flex min-h-11 items-center gap-3 rounded-card border border-line px-3 text-sm"><input type="checkbox" className="size-5" checked={housing[k]} onChange={(e) => setHousing({ ...housing, [k]: e.target.checked })} />{label}</label>
        ))}
        <Field label="Toilet at home"><Select value={toilet} onChange={(e) => setToilet(e.target.value)}><option value="">Not asked</option><option value="true">Yes</option><option value="false">No</option></Select></Field>
      </div>
      <h2 className="mt-4 text-base font-semibold">Assets</h2>
      <div className="mt-2 grid grid-cols-2 gap-2 md:grid-cols-4">
        {ASSETS.map((a) => (
          <label key={a} className="flex min-h-11 items-center gap-2 rounded-card border border-line px-3 text-sm capitalize"><input type="checkbox" className="size-5" checked={assets.has(a)} onChange={(e) => { const n = new Set(assets); if (e.target.checked) n.add(a); else n.delete(a); setAssets(n); }} />{a.replace(/_/g, ' ')}</label>
        ))}
      </div>
      <h2 className="mt-4 text-base font-semibold">Income</h2>
      <div className="mt-2 grid gap-4 md:grid-cols-2">
        <Field label="Area" required error={s.fe.area_type}><Select value={inc.area_type} onChange={(e) => setInc({ ...inc, area_type: e.target.value })}><option value="">Choose</option><option value="rural">Rural</option><option value="urban">Urban</option></Select></Field>
        <Field label="Customer's monthly income (₹)" required error={s.fe.customer_monthly_income}><Input inputMode="decimal" value={inc.customer_monthly_income} onChange={(e) => setInc({ ...inc, customer_monthly_income: e.target.value })} /></Field>
        <Field label="Household annual income (₹)" required error={s.fe.household_annual_income}><Input inputMode="decimal" value={inc.household_annual_income} onChange={(e) => setInc({ ...inc, household_annual_income: e.target.value })} /></Field>
        <Field label="Other income sources"><Input value={inc.other_income_sources} onChange={(e) => setInc({ ...inc, other_income_sources: e.target.value })} /></Field>
        <Field label="Any other loan now?" required error={s.fe.no_existing_loans} hint="Ask the customer. Choose No only if they say so."><Select value={hasLoans} onChange={(e) => setHasLoans(e.target.value)}><option value="">Choose</option><option value="no">No existing loans</option><option value="yes">Yes</option></Select></Field>
      </div>
      {hasLoans === 'yes' && (
        <div className="mt-3 space-y-3">
          {loans.map((l, i) => {
            const change = (k: keyof typeof l) => (e: { target: { value: string } }) => setLoans(loans.map((x, j) => (j === i ? { ...x, [k]: e.target.value } : x)));
            return (
              <div key={i} className="grid gap-3 rounded-card border border-line p-3 md:grid-cols-3">
                <Field label="Lender" required error={s.fe[`existing_loans.${i}.lender`]}><Input value={l.lender} onChange={change('lender')} /></Field>
                <Field label="Balance to pay (₹)" required error={s.fe[`existing_loans.${i}.outstanding`]}><Input inputMode="decimal" value={l.outstanding} onChange={change('outstanding')} /></Field>
                <Field label="Paid each month (₹)" required error={s.fe[`existing_loans.${i}.instalment`]}><Input inputMode="decimal" value={l.instalment} onChange={change('instalment')} /></Field>
                {loans.length > 1 && <Button type="button" variant="ghost" className="md:col-span-3" onClick={() => setLoans(loans.filter((_, j) => j !== i))}>Remove this loan</Button>}
              </div>
            );
          })}
          <Button type="button" variant="ghost" onClick={() => setLoans([...loans, { lender: '', outstanding: '', instalment: '' }])}>Add another loan</Button>
        </div>
      )}
      <StepButtons busy={s.busy} />
    </form>
  );
}

function NomineeStep({ p, onSaved }: { p: Profile; onSaved: () => Promise<void> }) {
  const [n, setN] = useState({ full_name: '', relationship: '', age: '', phone: '' });
  const [bank, setBank] = useState({ account_holder_name: p.full_name, account_number: '', bank_name: '', ifsc: '' });
  const s = useSave(onSaved);
  const curNominee = p.nominees.find((x) => x.is_current);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void s.run(async () => {
      if (n.full_name || !curNominee) await api('POST', `/customers/${p.id}/nominees`, { full_name: n.full_name, relationship: n.relationship, age: Number(n.age), ...(n.phone ? { phone: n.phone } : {}) });
      if (bank.account_number) await api('POST', `/customers/${p.id}/bank-accounts`, { ...bank, is_primary: true });
    });
  };
  return (
    <form onSubmit={submit} noValidate>
      <FormError error={s.error} />
      <h2 className="text-base font-semibold">Nominee</h2>
      {curNominee && <p className="text-sm text-muted">Current nominee: {curNominee.full_name} ({curNominee.relationship}). Fill in below only to replace.</p>}
      <div className="mt-2 grid gap-4 md:grid-cols-2">
        <Field label="Nominee name" required={!curNominee} error={s.fe.full_name}><Input value={n.full_name} onChange={(e) => setN({ ...n, full_name: e.target.value })} /></Field>
        <Field label="Relationship" required={!curNominee} error={s.fe.relationship}><Input value={n.relationship} onChange={(e) => setN({ ...n, relationship: e.target.value })} /></Field>
        <Field label="Age" required={!curNominee} error={s.fe.age}><Input inputMode="numeric" value={n.age} onChange={(e) => setN({ ...n, age: e.target.value.replace(/\D/g, '') })} /></Field>
        <Field label="Phone" error={s.fe.phone}><Input inputMode="numeric" maxLength={10} value={n.phone} onChange={(e) => setN({ ...n, phone: e.target.value.replace(/\D/g, '') })} /></Field>
      </div>
      <h2 className="mt-4 text-base font-semibold">Bank account (optional now)</h2>
      <div className="mt-2 grid gap-4 md:grid-cols-2">
        <Field label="Account holder" error={s.fe.account_holder_name}><Input value={bank.account_holder_name} onChange={(e) => setBank({ ...bank, account_holder_name: e.target.value })} /></Field>
        <Field label="Account number" error={s.fe.account_number} hint="Stored encrypted; only the last four are shown"><Input inputMode="numeric" autoComplete="off" value={bank.account_number} onChange={(e) => setBank({ ...bank, account_number: e.target.value.replace(/\D/g, '') })} /></Field>
        <Field label="Bank name" error={s.fe.bank_name}><Input value={bank.bank_name} onChange={(e) => setBank({ ...bank, bank_name: e.target.value })} /></Field>
        <Field label="IFSC" error={s.fe.ifsc}><Input maxLength={11} value={bank.ifsc} onChange={(e) => setBank({ ...bank, ifsc: e.target.value.toUpperCase() })} /></Field>
      </div>
      <StepButtons busy={s.busy} label="Save and finish" />
    </form>
  );
}

// ---------- Profile (§9.2) ----------


export function CustomerProfilePage() {
  const { id } = useParams();
  const { can } = useSession();
  const profile = useLoad(() => loadProfile(id!), [id]);
  if (profile.loading && !profile.data) return <Skeleton />;
  if (profile.error) return <ErrorState error={profile.error} onRetry={profile.reload} />;
  const p = profile.data!;
  if ((p as { access: string }).access === 'collection_only') {
    return <><PageHeader title={p.full_name} crumbs={['Customers']}>{p.customer_code}</PageHeader><Card><p className="text-sm text-muted">You collect a loan for this customer. The full profile is not shown.</p></Card></>;
  }
  const incomplete = p.readiness.first_incomplete;
  return (
    <>
      <PageHeader title={p.full_name} crumbs={['Customers', p.customer_code]} actions={incomplete && can('customer.write') ? <Link to={`/customers/${p.id}/complete`}><Button variant="primary">Complete registration</Button></Link> : undefined}>
        <span className="font-mono">{p.customer_code}</span> · {counted(p.age, 'year')} · {p.center_name ?? 'No center yet'}
      </PageHeader>

      <div className="space-y-4">
        <ProfileSection title="Basics" editStep={!incomplete ? 'basics' : null} customerId={p.id}>
          <Facts rows={[
            ['Customer ID', p.customer_code], ['Status', <StatusBadge key="s" status={p.status} />], ['Mobile', maskPhone(p.primary_mobile)], ['Branch', p.branch_name], ['Center', p.center_name ?? 'No center yet'],
            ['Identifiers', p.identifiers.filter((i) => i.current).map((i) => `${i.type.replace('_', ' ')} ${i.masked}`).join(' · ') || '—'],
            ['Aadhaar', <span key="a" className="inline-flex flex-wrap items-center gap-2"><CheckStatus shown={p.aadhaar_check.shown} />{p.aadhaar_check.why && <span className="text-sm text-muted">{p.aadhaar_check.why}</span>}</span>],
            ['Registration', incomplete ? `Unfinished: ${STEPS.find((s) => s.key === incomplete)?.label}` : 'Complete'],
          ]} />
        </ProfileSection>

        <ProfileSection title="Forms to download" customerId={p.id}>
          <CustomerForms customerId={p.id} customerCode={p.customer_code} registered={!incomplete} />
        </ProfileSection>

        <ProfileSection title="Personal details" editStep={!incomplete ? 'personal' : null} customerId={p.id}>
          <Facts rows={[['Name', p.full_name], ['Tamil name', p.full_name_ta ?? '—'], ['Date of birth', p.date_of_birth], ['Gender', p.gender ?? '—'], ['Marital status', p.marital_status ?? '—'], ['Father / guardian', p.father_name ?? '—'], ['Spouse', p.spouse_name ?? '—'], ['Occupation', p.occupation ?? '—'], ['Education', p.education ?? '—'], ['Alternate mobile', p.alternate_mobile ? maskPhone(p.alternate_mobile) : '—'], ['Email', p.email ?? '—']]} />
        </ProfileSection>

        <ProfileSection title="Address" editStep={!incomplete ? 'address' : null} customerId={p.id}>
          {p.addresses.length ? (
            <ul className="space-y-2 text-sm">{p.addresses.map((a) => <li key={a.id} className={cx(!a.is_current && 'text-muted')}>{[a.door_number, a.street, a.area, a.city, a.pin_code].filter(Boolean).join(', ')} {a.is_current ? '(current)' : '(past)'} {a.latitude ? '· GPS recorded' : ''}</li>)}</ul>
          ) : <EmptyState title="No address yet" />}
        </ProfileSection>

        <ProfileSection title="Documents" customerId={p.id}>
          <DocumentChecklist p={p} onChanged={profile.reload} />
        </ProfileSection>

        <ProfileSection title="Household" editStep={!incomplete ? 'household' : null} customerId={p.id}>
          <Facts rows={[...(p.income_assessments[0] ? [['Family size', `${p.income_assessments[0].family_size}, ${p.income_assessments[0].earning_members} earning`] as [string, ReactNode]] : []), ...p.family.map((m): [string, ReactNode] => [`${m.serial_no}. ${m.full_name}`, `${m.relationship}${m.age !== null ? `, ${m.age}` : ''}${m.is_earning ? ', earns' : ''}`])]} />
          <p className="mt-3 text-sm">Assets: {p.assets.map((a) => a.asset_type.replace(/_/g, ' ')).join(', ') || '—'}</p>
        </ProfileSection>

        <ProfileSection title="Nominee and guarantor" editStep={!incomplete ? 'nominee' : null} customerId={p.id}>
          <Facts rows={[
            ...p.nominees.map((n) => [`Nominee${n.is_current ? '' : ' (past)'}`, `${n.full_name}, ${n.relationship}, ${n.age_at_capture}`] as [string, ReactNode]),
            ...p.guarantors.map((g) => ['Guarantor', `${g.full_name}, ${g.relationship}`] as [string, ReactNode]),
          ]} />
        </ProfileSection>

        <ProfileSection title="Financial" editStep={!incomplete ? 'household' : null} customerId={p.id}>
          <Facts rows={[
            ...p.income_assessments.map((i) => [`Assessed ${fmtDateTime(i.assessed_at)}`, `Household ₹${i.household_annual_income} a year · own ₹${i.customer_monthly_income ?? '—'} a month · obligations ₹${i.existing_monthly_obligations}`] as [string, ReactNode]),
            ...p.bank_accounts.map((b) => [b.is_primary ? 'Primary bank' : 'Bank', `${b.bank_name} · XXXX${b.account_last4} · ${b.ifsc}`] as [string, ReactNode]),
          ]} />
        </ProfileSection>

        <ProfileSection title="Consents" editStep={!incomplete ? 'consent' : null} customerId={p.id}>
          <Facts rows={p.consents.map((c) => [c.purpose.replace(/_/g, ' '), `${c.withdrawn_at ? 'withdrawn' : 'given'} ${fmtDateTime(c.withdrawn_at ?? c.granted_at)} · ${c.notice_version}`] as [string, ReactNode])} />
        </ProfileSection>

        <PanCaptureCard p={p} onDone={() => void profile.reload()} />
        <CreditReportCard p={p} />

        <ProfileSection title="History" customerId={p.id}>
          <HistoryTab id={p.id} />
        </ProfileSection>

        {can('customer.write') && (p.status === 'active' || p.status === 'inactive') && <ActiveState p={p} onChanged={() => void profile.reload()} />}
      </div>
    </>
  );
}

/** F-20: last on the page and asked twice, so it cannot be pressed by mistake. The server refuses it while there is a loan. */
function ActiveState({ p, onChanged }: { p: Profile; onChanged: () => void }) {
  const [asking, setAsking] = useState(false);
  const s = useSave(() => { setAsking(false); onChanged(); });
  const set = (status: 'active' | 'inactive') => s.run(() => api('PATCH', `/customers/${p.id}`, { version: p.version, status }));
  return (
    <ProfileSection title={p.status === 'active' ? 'Deactivate' : 'This customer is not active'} customerId={p.id}>
      <FormError error={s.error} />
      {p.status === 'inactive' ? (
        <Button busy={s.busy} onClick={() => void set('active')}>Activate again</Button>
      ) : asking ? (
        <div role="group" aria-label="Confirm" className="rounded-card border border-danger/40 bg-danger/5 p-3">
          <p className="text-sm">Deactivate {p.full_name} ({p.customer_code})? No new loan can start for them. Nothing is deleted, and you can activate them again.</p>
          <div className="mt-3 flex flex-col gap-2 md:flex-row">
            <Button onClick={() => setAsking(false)}>Cancel</Button>
            <Button variant="danger" busy={s.busy} onClick={() => void set('inactive')}>Yes, deactivate</Button>
          </div>
        </div>
      ) : (
        <Button onClick={() => setAsking(true)}>Deactivate customer</Button>
      )}
    </ProfileSection>
  );
}

function ProfileSection({ title, editStep, customerId, children }: { title: string; editStep?: Step | null; customerId: string; children: ReactNode }) {
  const { can } = useSession();
  return (
    <Card>
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{title}</h2>
        {editStep && can('customer.write') && (
          <Link to={`/customers/${customerId}/register?step=${editStep}`} className="min-h-11 rounded-[8px] border border-line px-3 py-2 text-xs text-primary hover:bg-primary-soft">Edit</Link>
        )}
      </div>
      {children}
    </Card>
  );
}

function Facts({ rows }: { rows: [string, ReactNode][] }) {
  if (!rows.length) return <EmptyState title="Nothing recorded yet" />;
  return (
    <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-sm md:grid-cols-[200px_1fr]">
      {rows.map(([k, v], i) => <div key={i} className="contents"><dt className="text-muted">{k}</dt><dd>{v}</dd></div>)}
    </dl>
  );
}

interface PanMatchResult {
  identifier: { id_type: 'pan'; masked: string };
  match: {
    name_match: 'match' | 'partial' | 'mismatch';
    dob_match: 'match' | 'mismatch';
    father_name_match: 'match' | 'partial' | 'mismatch' | 'skipped';
    verdict: 'match' | 'review_needed' | 'mismatch';
    reasons: string[];
  };
}

function PanCaptureCard({ p, onDone }: { p: Profile; onDone: () => void }) {
  const { can } = useSession();
  const panSaved = p.identifiers.some((i) => i.type === 'pan' && i.current);
  const [open, setOpen] = useState(!panSaved);
  const [f, setF] = useState({
    pan_number: '',
    name_on_pan: p.full_name,
    date_of_birth_on_pan: p.date_of_birth,
    father_name_on_pan: p.father_name ?? '',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [result, setResult] = useState<PanMatchResult['match'] | null>(null);
  const currentPan = p.identifiers.find((i) => i.type === 'pan' && i.current)?.masked;

  const submit = async () => {
    setBusy(true); setError(null); setResult(null);
    try {
      const r = await api<{ data: PanMatchResult }>('POST', `/customers/${p.id}/pan-capture`, {
        pan_number: f.pan_number.trim().toUpperCase(),
        name_on_pan: f.name_on_pan.trim(),
        date_of_birth_on_pan: f.date_of_birth_on_pan,
        ...(f.father_name_on_pan.trim() ? { father_name_on_pan: f.father_name_on_pan.trim() } : {}),
      });
      setResult(r.data.match);
      onDone();
    } catch (err) { setError(toApiError(err)); }
    finally { setBusy(false); }
  };

  const tone = result?.verdict === 'match' ? 'green' : result?.verdict === 'review_needed' ? 'amber' : result?.verdict === 'mismatch' ? 'red' : 'grey';

  return (
    <Card>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <h3 className="text-base font-semibold">PAN capture</h3>
        {panSaved && <StatusBadge status={`on file ${currentPan}`} tone="green" />}
        {!panSaved && <StatusBadge status="not captured" tone="grey" />}
        {can('customer.write') && (
          <button type="button" className="ml-auto text-xs font-medium text-primary hover:underline" onClick={() => setOpen((v) => !v)}>
            {open ? 'Hide' : (panSaved ? 'Replace / re-verify' : 'Capture PAN')}
          </button>
        )}
      </div>

      {open && can('customer.write') && (
        <form className="space-y-3" noValidate onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <FormError error={error} />
          <div className="grid gap-3 md:grid-cols-2">
            <Field label="PAN number" required>
              <Input value={f.pan_number} maxLength={10} autoComplete="off" placeholder="ABCDE1234F" onChange={(e) => setF({ ...f, pan_number: e.target.value.toUpperCase() })} />
            </Field>
            <Field label="Date of birth on PAN" required>
              <Input type="date" value={f.date_of_birth_on_pan} onChange={(e) => setF({ ...f, date_of_birth_on_pan: e.target.value })} />
            </Field>
            <Field label="Name as printed on PAN" required>
              <Input value={f.name_on_pan} onChange={(e) => setF({ ...f, name_on_pan: e.target.value })} />
            </Field>
            <Field label="Father / guardian name on PAN">
              <Input value={f.father_name_on_pan} onChange={(e) => setF({ ...f, father_name_on_pan: e.target.value })} />
            </Field>
          </div>
          <div className="flex gap-2">
            <Button variant="primary" type="submit" busy={busy}>Verify PAN against Aadhaar</Button>
            {panSaved && <Button type="button" onClick={() => { setOpen(false); setResult(null); setError(null); }}>Cancel</Button>}
          </div>
        </form>
      )}

      {result && (
        <div className={cx('mt-4 rounded-[8px] border p-3 text-sm', result.verdict === 'match' ? 'border-success/40 bg-success/5' : result.verdict === 'mismatch' ? 'border-danger/40 bg-danger/5' : 'border-warning/40 bg-warning/5')}>
          <p className="font-semibold">Verdict: <StatusBadge status={result.verdict.replace('_', ' ')} tone={tone} /></p>
          <ul className="mt-2 grid gap-y-1 text-xs md:grid-cols-3">
            <li>Name: <b className="capitalize">{result.name_match}</b></li>
            <li>DOB: <b className="capitalize">{result.dob_match}</b></li>
            <li>Father / guardian: <b className="capitalize">{result.father_name_match}</b></li>
          </ul>
          {result.reasons.length > 0 && (
            <ul className="mt-2 list-disc pl-5 text-xs">
              {result.reasons.map((r, i) => <li key={i}>{r}</li>)}
            </ul>
          )}
        </div>
      )}
    </Card>
  );
}

function CreditReportCard({ p }: { p: Profile }) {
  const credit = useLoad(() => api<{ data: CreditOverview }>('GET', `/customers/${p.id}/credit-report`).then((r) => r.data), [p.id]);
  const notices = useLoad(() => api<{ data: Record<string, string> }>('GET', '/consents/notices').then((r) => r.data));
  const failed = credit.error ?? notices.error;
  return (
    <Card>
      <h2 className="mb-3 text-base font-semibold">Credit score</h2>
      {failed ? <ErrorState error={failed} onRetry={() => { void credit.reload(); void notices.reload(); }} /> : !credit.data ? <Skeleton rows={2} /> : (
        <CreditScore path={`/customers/${p.id}/credit-report/pull`} credit={credit.data} hasPan={p.identifiers.some((i) => i.type === 'pan' && i.current)} noticeVersion={notices.data?.credit_bureau} onDone={credit.reload} />
      )}
    </Card>
  );
}

function HistoryTab({ id }: { id: string }) {
  const h = useLoad(() => api<{ data: { applications: unknown[]; loans: unknown[]; audit: { id: string; action: string; occurred_at: string; actor: string | null }[] } }>('GET', `/customers/${id}/history`).then((r) => r.data), [id]);
  if (h.loading) return <Skeleton rows={3} />;
  if (h.error) return <ErrorState error={h.error} onRetry={h.reload} />;
  return (
    <>
      <p className="mb-3 text-sm text-muted">Applications: {h.data!.applications.length} · Loans: {h.data!.loans.length}</p>
      <ul className="space-y-1 text-sm">{h.data!.audit.map((a) => <li key={a.id}>{fmtDateTime(a.occurred_at)} · {a.action} · {a.actor ?? 'system'}</li>)}</ul>
    </>
  );
}
