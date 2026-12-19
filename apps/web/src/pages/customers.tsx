import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { HybridBinarizer, BinaryBitmap, DecodeHintType, HTMLCanvasElementLuminanceSource, MultiFormatReader, BarcodeFormat } from '@zxing/library';
import jsQR from 'jsqr';
import { api, ApiError, openFile, uploadFile, type List } from '../api';
import { DocumentUploader } from '../components/DocumentUploader';
import { Button, Card, cx, DataTable, EmptyState, ErrorState, Field, fieldErrors, fmtDateTime, FormError, Input, PageHeader, Select, Skeleton, StatusBadge, useLoad } from '../components/ui';
import { useSession } from '../session';
import { loadBranches, type Center } from './organization';

// ---------- Types (§27.9) ----------
interface CustomerRow { id: string; customer_code: string; full_name: string; primary_mobile: string; center: string | null; active_loans: number; status: string }
interface Consent { id: string; purpose: string; notice_version: string; language: string; method: string; granted_at: string; withdrawn_at: string | null }
interface Doc { id: string; document_type: string; version: number; file_id: string; is_masked: boolean }
interface Profile {
  id: string; customer_code: string; full_name: string; full_name_ta: string | null; date_of_birth: string; age: number; gender: string | null; marital_status: string | null;
  father_name: string | null; spouse_name: string | null; occupation: string | null; education: string | null; primary_mobile: string; alternate_mobile: string | null; email: string | null;
  branch_name: string; center_name: string | null; status: string; version: number; photo_file_id: string | null; access: 'full';
  identifiers: { type: string; masked: string; status: string; current: boolean }[];
  addresses: { id: string; address_type: string; door_number: string | null; street: string | null; area: string | null; city: string; pin_code: string; is_current: boolean; latitude: string | null }[];
  nominees: { id: string; full_name: string; relationship: string; age_at_capture: number; is_current: boolean }[];
  guarantors: { id: string; full_name: string; relationship: string }[];
  bank_accounts: { id: string; bank_name: string; account_last4: string; ifsc: string; is_primary: boolean }[];
  family: { serial_no: number; full_name: string; age: number | null; relationship: string; is_earning: boolean }[];
  housing: Record<string, boolean | null> | null;
  assets: { asset_type: string }[];
  income_assessments: { id: string; household_annual_income: string; customer_monthly_income: string | null; existing_monthly_obligations: string; assessed_at: string }[];
  consents: Consent[];
  documents: Doc[];
  readiness: { steps: { step: Step; done: boolean }[]; first_incomplete: Step | null };
}
type Step = 'basics' | 'personal' | 'consent' | 'address' | 'identity' | 'household' | 'nominee';
const STEPS: { key: Step; label: string }[] = [
  { key: 'basics', label: 'Basic details' },
  { key: 'identity', label: 'Aadhaar' },
  { key: 'personal', label: 'Personal' },
  { key: 'consent', label: 'Consent' },
  { key: 'address', label: 'Address' },
  { key: 'household', label: 'Household and income' },
  { key: 'nominee', label: 'Nominee and bank' },
];
const STEPS_AFTER_IDENTITY: Step[] = ['personal', 'consent', 'address', 'household', 'nominee'];

const maskPhone = (p: string) => `${p.slice(0, 2)}xxxxxx${p.slice(-2)}`;
const loadProfile = (id: string) => api<{ data: Profile }>('GET', `/customers/${id}`).then((r) => r.data);
const toApiError = (e: unknown) => (e instanceof ApiError ? e : new ApiError({ code: 'client', title: (e as Error).message, status: 0 }));

// ---------- List ----------

export function CustomersPage() {
  const { can, session } = useSession();
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const list = useLoad(() => api<List<CustomerRow>>('GET', `/customers?limit=50${search ? `&q=${encodeURIComponent(search)}` : ''}`), [search]);
  const isAgent = session?.base_role === 'FIELD_AGENT';
  return (
    <>
      <PageHeader title={isAgent ? 'My customers' : 'Customers'} crumbs={['Customers']} actions={can('customer.write') ? <Link to="/customers/new"><Button variant="primary">Register customer</Button></Link> : undefined} />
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
            { key: 'center', label: 'Center', render: (c) => c.center ?? '—' },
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
  const [aadhaarStatus, setAadhaarStatus] = useState<string | null>(null);

  const reload = async (customerId: string) => {
    try {
      const p = await loadProfile(customerId);
      setProfile(p);
      try {
        const vr = await api<{ data: { verification_type: string; status: string }[] }>('GET', `/verifications?customer_id=${customerId}&limit=50`);
        const a = vr.data.find((v) => v.verification_type === 'aadhaar');
        setAadhaarStatus(a?.status ?? null);
      } catch { setAadhaarStatus(null); }
      return p;
    } catch (e) {
      setError(toApiError(e));
      return null;
    }
  };
  useEffect(() => {
    if (id) void reload(id);
  }, [id]);

  const aadhaarVerified = aadhaarStatus === 'verified';
  const stepLocked = (s: Step) => STEPS_AFTER_IDENTITY.includes(s) && !aadhaarVerified;
  const requestedStep = (params.get('step') as Step | null);
  const step: Step = !id
    ? 'basics'
    : (requestedStep && !stepLocked(requestedStep) ? requestedStep : (aadhaarVerified ? (profile?.readiness.first_incomplete && !stepLocked(profile.readiness.first_incomplete) ? profile.readiness.first_incomplete : 'personal') : 'identity'));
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
                className={cx('min-h-11 rounded-full border px-3', s.key === step ? 'border-primary bg-primary text-white' : locked ? 'border-line text-muted opacity-50' : done ? 'border-success text-success' : 'border-line text-muted')}
              >
                {i + 1}. {s.label}{done ? ' ✓' : locked ? ' 🔒' : ''}
              </button>
            </li>
          );
        })}
      </ol>
      <p className="mb-2 text-sm text-muted">Step {idx + 1} of {STEPS.length}</p>
      <Card>
        {step === 'basics' && <BasicsStep onCreated={(newId) => navigate(`/customers/${newId}/register?step=identity`)} />}
        {profile && stepLocked(step) ? (
          <div className="space-y-2">
            <p className="font-semibold">Aadhaar verification is pending.</p>
            <p className="text-sm text-muted">
              An admin must verify this customer's Aadhaar before you can enter personal details, address, consent, household or nominee information.
              {aadhaarStatus && <> Current status: <StatusBadge status={aadhaarStatus.replace('_', ' ')} tone={aadhaarStatus === 'rejected' ? 'red' : 'amber'} />.</>}
            </p>
            <Button type="button" variant="primary" onClick={() => go('identity')}>Back to Aadhaar step</Button>
          </div>
        ) : (
          <>
            {profile && step === 'personal' && <PersonalStep p={profile} onSaved={next} />}
            {profile && step === 'consent' && <ConsentStep p={profile} onSaved={next} />}
            {profile && step === 'address' && <AddressStep p={profile} onSaved={next} />}
            {profile && step === 'identity' && <IdentityStep p={profile} onSaved={next} onChanged={() => void reload(profile.id)} />}
            {profile && step === 'household' && <HouseholdStep p={profile} onSaved={next} />}
            {profile && step === 'nominee' && <NomineeStep p={profile} onSaved={next} />}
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
  const branches = useLoad(loadBranches);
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
        <div role="alertdialog" aria-label="Possible duplicate" className="rounded-[8px] border border-warning/40 bg-warning/5 p-3 text-sm md:col-span-2">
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
      {['married', 'widow'].includes(f.marital_status) && <Field label="Husband's name" error={s.fe.spouse_name}><Input value={f.spouse_name} onChange={(e) => setF({ ...f, spouse_name: e.target.value })} /></Field>}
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
function ConsentStep({ p, onSaved }: { p: Profile; onSaved: () => Promise<void> }) {
  const notices = useLoad(() => api<{ data: Record<string, string> }>('GET', '/consents/notices').then((r) => r.data));
  const active = new Set(p.consents.filter((c) => !c.withdrawn_at).map((c) => c.purpose));
  const [chosen, setChosen] = useState<Set<string>>(new Set(['loan_processing', ...active]));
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
      <div className="my-3 rounded-[8px] border-2 border-dashed border-warning bg-warning/5 p-4 text-sm" lang={language}>
        <p className="font-semibold text-warning">DUMMY NOTICE – NOT LEGAL TEXT</p>
        <p className="mt-1">The approved consent notice in Tamil and English is not confirmed yet (Q-53). Read the printed notice to the customer. Version: <span className="font-mono">{notices.data?.loan_processing}</span></p>
      </div>
      <fieldset className="space-y-2">
        <legend className="mb-1 text-sm font-medium">Purposes the customer agrees to</legend>
        {PURPOSES.map((x) => (
          <label key={x.key} className="flex min-h-11 items-center gap-3 rounded-[8px] border border-line px-3">
            <input type="checkbox" className="size-5" checked={chosen.has(x.key)} disabled={x.required || active.has(x.key)} onChange={(e) => { const n = new Set(chosen); if (e.target.checked) n.add(x.key); else n.delete(x.key); setChosen(n); }} />
            <span className="text-sm">{x.label}{x.required ? ' (required)' : ''}{active.has(x.key) ? ' · recorded' : ''}</span>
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
  const [f, setF] = useState({ door_number: cur?.door_number ?? '', street: cur?.street ?? '', area: cur?.area ?? '', village: '', city: cur?.city ?? '', district: '', state: 'Tamil Nadu', pin_code: cur?.pin_code ?? '', landmark: '', residence_years: '', ownership_status: '' });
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

interface UidaiDemographics {
  full_name: string;
  date_of_birth: string;
  gender: 'female' | 'male' | 'other' | null;
  father_name: string | null;
  aadhaar_last_4: string;
  reference_id: string | null;
  address: { care_of: string | null; house: string | null; street: string | null; landmark: string | null; locality: string | null; vtc: string | null; subdistrict: string | null; district: string | null; state: string | null; country: string | null; pin_code: string | null };
  photo_data_url: string | null;
}

function IdentityStep({ p, onSaved, onChanged }: { p: Profile; onSaved: () => Promise<void>; onChanged: () => void }) {
  const has = (t: string) => p.documents.some((d) => d.document_type === t);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [verif, setVerif] = useState<{ id: string; status: string } | null>(null);
  const [loadingVerif, setLoadingVerif] = useState(true);
  const [uidaiZip, setUidaiZip] = useState<File | null>(null);
  const [uidaiCode, setUidaiCode] = useState('');
  const [uidaiBusy, setUidaiBusy] = useState(false);
  const [uidaiError, setUidaiError] = useState<ApiError | null>(null);
  const [uidaiResult, setUidaiResult] = useState<{ verification_id: string; demographics: UidaiDemographics; signature_verified: boolean; signature_warning: string | null } | null>(null);
  const [applyError, setApplyError] = useState<ApiError | null>(null);
  const [applied, setApplied] = useState(false);
  const [qrBusy, setQrBusy] = useState(false);
  const [qrError, setQrError] = useState<ApiError | null>(null);
  const [qrResult, setQrResult] = useState<{ verification_id: string; demographics: UidaiDemographics; signature_verified: boolean; signature_warning: string | null } | null>(null);

  useEffect(() => {
    let done = false;
    api<{ data: { id: string; verification_type: string; status: string }[] }>('GET', `/verifications?customer_id=${p.id}&limit=50`)
      .then((r) => {
        if (done) return;
        const v = r.data.find((x) => x.verification_type === 'aadhaar');
        if (v) setVerif({ id: v.id, status: v.status });
      })
      .catch(() => {})
      .finally(() => { if (!done) setLoadingVerif(false); });
    return () => { done = true; };
  }, [p.id, p.documents.length]);


  const ensureConsent = async (): Promise<string> => {
    const existing = p.consents.find((c) => c.purpose === 'aadhaar_verification' && !c.withdrawn_at);
    if (existing) return existing.id;
    const notices = await api<{ data: Record<string, string> }>('GET', '/consents/notices');
    const notice_version = notices.data.aadhaar_verification ?? 'DUMMY-v1';
    const c = await api<{ data: { id: string } }>('POST', '/consents', {
      customer_id: p.id, purpose: 'aadhaar_verification', notice_version, language: 'en', method: 'in_app',
    });
    return c.data.id;
  };

  const submitUidai = async () => {
    if (!uidaiZip || !uidaiCode.trim()) return;
    setUidaiBusy(true); setUidaiError(null); setUidaiResult(null); setApplied(false);
    try {
      const buf = await uidaiZip.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let binary = '';
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + chunk)));
      }
      const zip_base64 = btoa(binary);
      const consent_id = await ensureConsent();
      const r = await api<{ data: { verification_id: string; demographics: UidaiDemographics; signature_verified: boolean; signature_warning: string | null } }>('POST', '/verifications/aadhaar/uidai-offline-ekyc', {
        customer_id: p.id, consent_id, share_code: uidaiCode.trim(), zip_base64,
      });
      setUidaiResult(r.data);
      setVerif({ id: r.data.verification_id, status: 'verified' });
    } catch (err) { setUidaiError(toApiError(err)); }
    finally { setUidaiBusy(false); }
  };

  const decodeWithBarcodeDetector = async (canvas: HTMLCanvasElement): Promise<string | null> => {
    const g = globalThis as unknown as { BarcodeDetector?: new (opts?: { formats?: string[] }) => { detect: (source: HTMLCanvasElement) => Promise<{ rawValue: string }[]> } };
    if (!g.BarcodeDetector) return null;
    try {
      const det = new g.BarcodeDetector({ formats: ['qr_code'] });
      const results = await det.detect(canvas);
      return results[0]?.rawValue ?? null;
    } catch { return null; }
  };

  const decodeWithZxing = (canvas: HTMLCanvasElement, reader: MultiFormatReader): string | null => {
    try {
      const source = new HTMLCanvasElementLuminanceSource(canvas);
      const bitmap = new BinaryBitmap(new HybridBinarizer(source));
      return reader.decode(bitmap).getText();
    } catch { return null; }
  };

  const decodeWithJsQr = (canvas: HTMLCanvasElement): string | null => {
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const code = jsQR(data.data, data.width, data.height, { inversionAttempts: 'attemptBoth' });
    return code?.data ?? null;
  };

  const preprocessCanvas = (src: HTMLCanvasElement, mode: 'none' | 'contrast' | 'invert' | 'binarize'): HTMLCanvasElement => {
    if (mode === 'none') return src;
    const out = document.createElement('canvas');
    out.width = src.width; out.height = src.height;
    const ctx = out.getContext('2d');
    if (!ctx) return src;
    ctx.drawImage(src, 0, 0);
    const img = ctx.getImageData(0, 0, out.width, out.height);
    const d = img.data;
    if (mode === 'contrast') {
      const factor = 2.5;
      for (let i = 0; i < d.length; i += 4) {
        const l = (d[i]! + d[i + 1]! + d[i + 2]!) / 3;
        const c = Math.min(255, Math.max(0, (l - 128) * factor + 128));
        d[i] = c; d[i + 1] = c; d[i + 2] = c;
      }
    } else if (mode === 'invert') {
      for (let i = 0; i < d.length; i += 4) { d[i] = 255 - d[i]!; d[i + 1] = 255 - d[i + 1]!; d[i + 2] = 255 - d[i + 2]!; }
    } else if (mode === 'binarize') {
      for (let i = 0; i < d.length; i += 4) {
        const l = 0.299 * d[i]! + 0.587 * d[i + 1]! + 0.114 * d[i + 2]!;
        const b = l > 140 ? 255 : 0;
        d[i] = b; d[i + 1] = b; d[i + 2] = b;
      }
    }
    ctx.putImageData(img, 0, 0);
    return out;
  };

  const scanCanvasWithScales = async (source: HTMLImageElement | HTMLCanvasElement, sourceWidth: number, sourceHeight: number): Promise<string | null> => {
    const reader = new MultiFormatReader();
    reader.setHints(new Map<DecodeHintType, unknown>([
      [DecodeHintType.POSSIBLE_FORMATS, [BarcodeFormat.QR_CODE]],
      [DecodeHintType.TRY_HARDER, true],
    ]));
    const longEdge = Math.max(sourceWidth, sourceHeight);
    // Try the original first, then upscale small photos (2x, 1.5x), then downscale big ones.
    const targets = [
      longEdge,
      Math.round(longEdge * 2),
      Math.round(longEdge * 1.5),
      2400, 1800, 1200, 900,
    ].filter((t) => t >= 300 && t <= 6000);
    const seen = new Set<number>();
    const modes: ('none' | 'contrast' | 'binarize' | 'invert')[] = ['none', 'contrast', 'binarize', 'invert'];
    for (const target of targets) {
      const scale = target / longEdge;
      const w = Math.max(32, Math.round(sourceWidth * scale));
      const h = Math.max(32, Math.round(sourceHeight * scale));
      const key = w * 10000 + h;
      if (seen.has(key)) continue;
      seen.add(key);
      const base = document.createElement('canvas');
      base.width = w; base.height = h;
      const bctx = base.getContext('2d');
      if (!bctx) continue;
      bctx.imageSmoothingEnabled = true;
      bctx.imageSmoothingQuality = 'high';
      bctx.drawImage(source, 0, 0, w, h);
      for (const mode of modes) {
        const canvas = preprocessCanvas(base, mode);
        const bd = await decodeWithBarcodeDetector(canvas);
        if (bd) return bd;
        const zx = decodeWithZxing(canvas, reader);
        if (zx) return zx;
        const jq = decodeWithJsQr(canvas);
        if (jq) return jq;
      }
    }
    return null;
  };

  const decodeQrFromImageFile = async (file: File): Promise<string> => {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const i = new Image();
        i.onload = () => resolve(i);
        i.onerror = () => reject(new Error('The image cannot be read'));
        i.src = url;
      });
      const found = await scanCanvasWithScales(img, img.width, img.height);
      if (!found) throw new Error('No QR code was found in the image. Try a sharper, closer photo of the Aadhaar front.');
      return found;
    } finally {
      URL.revokeObjectURL(url);
    }
  };

  const decodeQrFromPdfFile = async (file: File): Promise<string> => {
    const pdfjs = await import('pdfjs-dist');
    const workerUrl = (await import('pdfjs-dist/build/pdf.worker.mjs?url')).default;
    (pdfjs.GlobalWorkerOptions as { workerSrc: string }).workerSrc = workerUrl;
    const buf = await file.arrayBuffer();
    const doc = await pdfjs.getDocument({ data: new Uint8Array(buf) }).promise;
    try {
      const maxPages = Math.min(doc.numPages, 3);
      for (let pageNum = 1; pageNum <= maxPages; pageNum++) {
        const page = await doc.getPage(pageNum);
        for (const scale of [3, 2, 1.5]) {
          const viewport = page.getViewport({ scale });
          const canvas = document.createElement('canvas');
          canvas.width = Math.round(viewport.width);
          canvas.height = Math.round(viewport.height);
          const ctx = canvas.getContext('2d');
          if (!ctx) continue;
          await page.render({ canvas, canvasContext: ctx, viewport } as unknown as Parameters<typeof page.render>[0]).promise;
          const found = await scanCanvasWithScales(canvas, canvas.width, canvas.height);
          if (found) return found;
        }
      }
    } finally {
      try { await (doc as unknown as { destroy?: () => Promise<void> }).destroy?.(); } catch { /* ignore */ }
    }
    throw new Error('No QR code was found in the PDF. Try a sharper scan or send a photo of the Aadhaar front.');
  };

  const decodeQrFromFile = async (file: File): Promise<string> => {
    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
    return isPdf ? decodeQrFromPdfFile(file) : decodeQrFromImageFile(file);
  };

  const submitQr = async (file: File) => {
    setQrBusy(true); setQrError(null); setQrResult(null); setApplied(false);
    try {
      const qr_data = await decodeQrFromFile(file);
      const consent_id = await ensureConsent();
      const r = await api<{ data: { verification_id: string; demographics: UidaiDemographics; signature_verified: boolean; signature_warning: string | null } }>('POST', '/verifications/aadhaar/secure-qr', {
        customer_id: p.id, consent_id, qr_data,
      });
      setQrResult(r.data);
      setVerif({ id: r.data.verification_id, status: 'verified' });
    } catch (err) { setQrError(err instanceof Error && !(err instanceof ApiError) ? new ApiError({ code: 'qr_scan', title: err.message, status: 422 }) : toApiError(err)); }
    finally { setQrBusy(false); }
  };

  const applyQr = async () => {
    if (!qrResult) return;
    setQrBusy(true); setApplyError(null);
    try {
      await applyDemographics(qrResult.demographics);
      setApplied(true);
      onChanged();
    } catch (err) { setApplyError(toApiError(err)); }
    finally { setQrBusy(false); }
  };

  const applyDemographics = async (d: UidaiDemographics) => {
    const patch: Record<string, unknown> = { version: p.version };
    if (d.full_name && d.full_name !== p.full_name) patch.full_name = d.full_name;
    if (d.date_of_birth && d.date_of_birth !== p.date_of_birth) patch.date_of_birth = d.date_of_birth;
    if (d.gender && d.gender !== p.gender) patch.gender = d.gender;
    if (d.father_name && d.father_name !== p.father_name) patch.father_name = d.father_name;
    if (Object.keys(patch).length > 1) await api('PATCH', `/customers/${p.id}`, patch);
    const addr = d.address;
    const anyAddr = addr.house || addr.street || addr.vtc || addr.district || addr.state || addr.pin_code;
    if (anyAddr && /^[1-9]\d{5}$/.test(addr.pin_code ?? '')) {
      await api('PUT', `/customers/${p.id}/address`, {
        address_type: 'present',
        ...(addr.house ? { door_number: addr.house.slice(0, 30) } : {}),
        ...(addr.street ? { street: addr.street.slice(0, 120) } : {}),
        ...(addr.locality ? { area: addr.locality.slice(0, 120) } : {}),
        ...(addr.vtc ? { village: addr.vtc.slice(0, 120) } : {}),
        city: (addr.vtc || addr.district || 'Unknown').slice(0, 80),
        ...(addr.district ? { district: addr.district.slice(0, 80) } : {}),
        state: (addr.state ?? 'Unknown').slice(0, 80),
        pin_code: addr.pin_code!,
        ...(addr.landmark ? { landmark: addr.landmark.slice(0, 120) } : {}),
        residence_years: 1,
        ownership_status: 'self_owned',
      });
    }
    if (d.aadhaar_last_4 && d.aadhaar_last_4.length === 4) {
      try { await api('PUT', `/customers/${p.id}/identifiers`, { id_type: 'aadhaar', value: d.aadhaar_last_4 }); }
      catch { /* identifier may already exist */ }
    }
  };

  const applyUidai = async () => {
    if (!uidaiResult) return;
    setUidaiBusy(true); setApplyError(null);
    try {
      await applyDemographics(uidaiResult.demographics);
      setApplied(true);
      onChanged();
    } catch (err) { setApplyError(toApiError(err)); }
    finally { setUidaiBusy(false); }
  };

  const startVerification = async () => {
    setBusy(true); setError(null);
    try {
      const notices = await api<{ data: Record<string, string> }>('GET', '/consents/notices');
      const notice_version = notices.data.aadhaar_verification ?? 'DUMMY-v1';
      const existingConsent = p.consents.find((c) => c.purpose === 'aadhaar_verification' && !c.withdrawn_at);
      let consent_id: string;
      if (existingConsent) {
        consent_id = existingConsent.id;
      } else {
        const c = await api<{ data: { id: string } }>('POST', '/consents', {
          customer_id: p.id, purpose: 'aadhaar_verification', notice_version, language: 'en', method: 'in_app',
        });
        consent_id = c.data.id;
      }
      const aadhaarDoc = p.documents.find((d) => d.document_type === 'aadhaar_front');
      if (!aadhaarDoc) throw new ApiError({ code: 'missing_document', title: 'Upload the Aadhaar front first', status: 422 });
      const v = await api<{ data: { id: string; status: string } }>('POST', '/verifications', {
        customer_id: p.id, verification_type: 'aadhaar', consent_id, subject_document_id: aadhaarDoc.id,
      });
      setVerif({ id: v.data.id, status: v.data.status });
      onChanged();
    } catch (err) { setError(toApiError(err)); } finally { setBusy(false); }
  };

  const bothUploaded = has('aadhaar_front') && has('aadhaar_back');
  const verifiedOk = verif?.status === 'verified';
  const canStartVerification = bothUploaded && !verif;

  return (
    <div className="space-y-5">
      <div>
        <p className="font-semibold">Step 1 · Aadhaar</p>
      </div>
      <FormError error={error} />

      <Card className="!p-4 border-primary/40">
        <p className="mb-3 font-semibold">Scan Aadhaar QR</p>
        {qrResult ? (
          <UidaiResultCard result={qrResult} applying={qrBusy} applied={applied} applyError={applyError} onApply={() => void applyQr()} />
        ) : (
          <div>
            <input type="file" accept="image/jpeg,image/png,application/pdf" disabled={qrBusy}
              className="block min-h-11 w-full text-sm file:mr-3 file:min-h-11 file:rounded-[8px] file:border file:border-line file:bg-surface file:px-3"
              onChange={(e) => { const f = e.target.files?.[0]; if (f) void submitQr(f); e.target.value = ''; }} />
            {qrBusy && <p className="mt-2 text-sm text-muted">Scanning…</p>}
          </div>
        )}
        {qrError && <div className="mt-3"><FormError error={qrError} /></div>}
      </Card>

      <details className="border-t border-line pt-4">
        <summary className="cursor-pointer text-sm text-muted">No QR? Upload Aadhaar card images instead</summary>
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          <AadhaarUpload label="Aadhaar front" docType="aadhaar_front" saved={has('aadhaar_front')} customerId={p.id} onChanged={onChanged} busy={busy} setBusy={setBusy} setError={setError} />
          <AadhaarUpload label="Aadhaar back" docType="aadhaar_back" saved={has('aadhaar_back')} customerId={p.id} onChanged={onChanged} busy={busy} setBusy={setBusy} setError={setError} />
        </div>
      </details>

      <div className="rounded-[8px] border border-line bg-surface p-3 text-sm text-muted">
        PAN and credit bureau checks happen after the rest of registration is complete — open the customer's profile when you're done here.
      </div>


      <Card className={cx('!p-4', verifiedOk ? 'border-success/60' : verif ? 'border-warning/60' : 'border-line')}>
        <p className="mb-2 font-semibold">Aadhaar verification</p>
        {loadingVerif ? (
          <p className="text-sm text-muted">Checking…</p>
        ) : verif ? (
          <p className="text-sm">Status: <StatusBadge status={verif.status.replace('_', ' ')} tone={verifiedOk ? 'green' : verif.status === 'rejected' ? 'red' : 'amber'} />
            {verif.status === 'manual_review' && ' — an admin is reviewing the Aadhaar.'}
            {verifiedOk && ' — admin has verified. You can continue registration.'}
            {verif.status === 'rejected' && ' — rejected. Re-upload the correct Aadhaar and submit again.'}
          </p>
        ) : canStartVerification ? (
          <>
            <p className="mb-2 text-sm text-muted">By continuing you record that the customer has given verbal consent to verify their Aadhaar.</p>
            <Button type="button" variant="primary" busy={busy} onClick={() => void startVerification()}>Submit for verification</Button>
          </>
        ) : (
          <p className="text-sm text-muted">Upload both sides of the Aadhaar to enable submission.</p>
        )}
      </Card>

      {!p.photo_file_id && (
        <DocumentUploader label="Customer photograph (optional)" classification="photo" mask={false} onUploaded={async (id) => { await api('PATCH', `/customers/${p.id}`, { photo_file_id: id, version: p.version }); onChanged(); }} />
      )}

      <div className="flex justify-end">
        <Button variant="primary" disabled={!verifiedOk} onClick={() => void onSaved()}>Continue</Button>
      </div>
    </div>
  );
}

function UidaiResultCard({ result, applying, applied, applyError, onApply }: { result: { verification_id: string; demographics: UidaiDemographics; signature_verified: boolean; signature_warning: string | null }; applying: boolean; applied: boolean; applyError: ApiError | null; onApply: () => void }) {
  const d = result.demographics;
  const a = d.address;
  const addr = [a.house, a.street, a.locality, a.landmark, a.vtc, a.district, a.state, a.pin_code].filter(Boolean).join(', ');
  return (
    <div className="space-y-3">
      <div className="rounded-[8px] border border-success/40 bg-success/5 p-3 text-sm">
        <p className="font-semibold text-success">Aadhaar verification passed · XXXXXXXX{d.aadhaar_last_4}</p>
        {!result.signature_verified && result.signature_warning && (
          <p className="mt-1 text-xs text-warning">{result.signature_warning}</p>
        )}
      </div>
      <div className="grid gap-4 md:grid-cols-[auto_1fr]">
        {d.photo_data_url && <img src={d.photo_data_url} alt="Aadhaar photo" className="h-32 w-24 rounded-[8px] border border-line object-cover" />}
        <dl className="grid gap-x-6 gap-y-1 text-sm md:grid-cols-[140px_1fr]">
          <dt className="text-muted">Name</dt><dd>{d.full_name || '—'}</dd>
          <dt className="text-muted">Date of birth</dt><dd>{d.date_of_birth || '—'}</dd>
          <dt className="text-muted">Gender</dt><dd className="capitalize">{d.gender ?? '—'}</dd>
          <dt className="text-muted">Father / guardian</dt><dd>{d.father_name ?? '—'}</dd>
          <dt className="text-muted">Address</dt><dd>{addr || '—'}</dd>
        </dl>
      </div>
      {applied ? (
        <p className="text-sm text-success">Applied to the customer record.</p>
      ) : (
        <>
          {applyError && <FormError error={applyError} />}
          <Button type="button" variant="primary" busy={applying} onClick={onApply}>Apply these details to the customer</Button>
        </>
      )}
    </div>
  );
}

function AadhaarUpload({ label, docType, saved, customerId, onChanged, busy, setBusy, setError }: {
  label: string; docType: 'aadhaar_front' | 'aadhaar_back'; saved: boolean; customerId: string;
  onChanged: () => void; busy: boolean; setBusy: (b: boolean) => void; setError: (e: ApiError | null) => void;
}) {
  if (saved) return <p className="text-sm text-success">{label} saved.</p>;
  return (
    <Field label={label} required>
      <input
        type="file"
        accept="image/jpeg,image/png,application/pdf"
        disabled={busy}
        className="block min-h-11 w-full text-sm file:mr-3 file:min-h-11 file:rounded-[8px] file:border file:border-line file:bg-surface file:px-3"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          if (!file) return;
          setBusy(true); setError(null);
          try {
            const file_id = await uploadFile(file, file.name, 'identity');
            await api('POST', `/customers/${customerId}/documents`, { document_type: docType, file_id });
            onChanged();
          } catch (err) { setError(toApiError(err)); }
          finally { setBusy(false); e.target.value = ''; }
        }}
        aria-label={label}
      />
    </Field>
  );
}

const ASSETS = ['fridge', 'washing_machine', 'air_cooler', 'television', 'gas_cylinder', 'two_wheeler', 'auto_tempo', 'other_four_wheeler', 'land', 'shop', 'other_property'];
const HOUSING = [['pucca_tile_flooring', 'Pucca, tile flooring'], ['pucca_cement_flooring', 'Pucca, cement flooring'], ['patra_roof_wall', 'Patra roof or wall'], ['pucca_with_slab', 'Pucca with slab']] as const;

function HouseholdStep({ p, onSaved }: { p: Profile; onSaved: () => Promise<void> }) {
  const [family, setFamily] = useState(p.family.length ? p.family.map((m) => ({ full_name: m.full_name, age: m.age === null ? '' : String(m.age), relationship: m.relationship, is_earning: m.is_earning })) : [{ full_name: '', age: '', relationship: '', is_earning: false }]);
  const [housing, setHousing] = useState<Record<string, boolean>>(Object.fromEntries(HOUSING.map(([k]) => [k, Boolean(p.housing?.[k])])));
  const [toilet, setToilet] = useState<string>(p.housing?.toilet_available === null || p.housing === null ? '' : String(p.housing.toilet_available));
  const [assets, setAssets] = useState<Set<string>>(new Set(p.assets.map((a) => a.asset_type)));
  const [inc, setInc] = useState({ area_type: 'rural', customer_monthly_income: '', household_annual_income: '', existing_monthly_obligations: '0.00', other_income_sources: '', no_existing_loans: true });
  const s = useSave(onSaved);
  const members = family.filter((m) => m.full_name.trim());
  const earning = members.filter((m) => m.is_earning).length + 1;
  const size = members.length + 1;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void s.run(async () => {
      await api('PUT', `/customers/${p.id}/household`, {
        family: members.map((m, i) => ({ serial_no: i + 1, full_name: m.full_name, age: m.age === '' ? null : Number(m.age), relationship: m.relationship, is_earning: m.is_earning })),
        housing: { ...housing, toilet_available: toilet === '' ? null : toilet === 'true' },
        assets: [...assets].map((asset_type) => ({ asset_type })),
      });
      await api('POST', `/customers/${p.id}/income-assessments`, {
        area_type: inc.area_type, family_size: size, earning_members: earning, dependent_members: size - earning,
        customer_monthly_income: inc.customer_monthly_income, household_annual_income: inc.household_annual_income,
        existing_monthly_obligations: inc.existing_monthly_obligations, existing_loans: [], no_existing_loans: inc.no_existing_loans,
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
          <div key={i} className="grid grid-cols-2 gap-2 rounded-[8px] border border-line p-3 md:grid-cols-5">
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
          <label key={k} className="flex min-h-11 items-center gap-3 rounded-[8px] border border-line px-3 text-sm"><input type="checkbox" className="size-5" checked={housing[k]} onChange={(e) => setHousing({ ...housing, [k]: e.target.checked })} />{label}</label>
        ))}
        <Field label="Toilet at home"><Select value={toilet} onChange={(e) => setToilet(e.target.value)}><option value="">Not asked</option><option value="true">Yes</option><option value="false">No</option></Select></Field>
      </div>
      <h2 className="mt-4 text-base font-semibold">Assets</h2>
      <div className="mt-2 grid grid-cols-2 gap-2 md:grid-cols-4">
        {ASSETS.map((a) => (
          <label key={a} className="flex min-h-11 items-center gap-2 rounded-[8px] border border-line px-3 text-sm capitalize"><input type="checkbox" className="size-5" checked={assets.has(a)} onChange={(e) => { const n = new Set(assets); if (e.target.checked) n.add(a); else n.delete(a); setAssets(n); }} />{a.replace(/_/g, ' ')}</label>
        ))}
      </div>
      <h2 className="mt-4 text-base font-semibold">Income</h2>
      <div className="mt-2 grid gap-4 md:grid-cols-2">
        <Field label="Area" required><Select value={inc.area_type} onChange={(e) => setInc({ ...inc, area_type: e.target.value })}><option value="rural">Rural</option><option value="urban">Urban</option></Select></Field>
        <Field label="Customer's monthly income (₹)" required error={s.fe.customer_monthly_income} hint="For example 9000.00"><Input inputMode="decimal" value={inc.customer_monthly_income} onChange={(e) => setInc({ ...inc, customer_monthly_income: e.target.value })} /></Field>
        <Field label="Household annual income (₹)" required error={s.fe.household_annual_income} hint="For example 180000.00"><Input inputMode="decimal" value={inc.household_annual_income} onChange={(e) => setInc({ ...inc, household_annual_income: e.target.value })} /></Field>
        <Field label="Other income sources"><Input value={inc.other_income_sources} onChange={(e) => setInc({ ...inc, other_income_sources: e.target.value })} /></Field>
        <label className="flex min-h-11 items-center gap-3 rounded-[8px] border border-line px-3 text-sm md:col-span-2"><input type="checkbox" className="size-5" checked={inc.no_existing_loans} onChange={(e) => setInc({ ...inc, no_existing_loans: e.target.checked })} />No existing loans (choose this only if the customer says so)</label>
      </div>
      {!inc.no_existing_loans && <p className="mt-2 text-sm text-warning">Listing existing loans arrives with the application screens; until then record them in the profile after saving.</p>}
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
  if (profile.loading) return <Skeleton />;
  if (profile.error) return <ErrorState error={profile.error} onRetry={profile.reload} />;
  const p = profile.data!;
  if ((p as { access: string }).access === 'collection_only') {
    return <><PageHeader title={p.full_name} crumbs={['Customers']}>{p.customer_code}</PageHeader><Card><p className="text-sm text-muted">You collect a loan for this customer. The full profile is not shown (§4.3).</p></Card></>;
  }
  const incomplete = p.readiness.first_incomplete;
  return (
    <>
      <PageHeader title={p.full_name} crumbs={['Customers', p.customer_code]} actions={incomplete && can('customer.write') ? <Link to={`/customers/${p.id}/register`}><Button variant="primary">Continue registration</Button></Link> : undefined}>
        <span className="font-mono">{p.customer_code}</span> · {p.age} years · {p.center_name ?? '—'}
      </PageHeader>

      <div className="space-y-4">
        <ProfileSection title="Basics" editStep={!incomplete ? 'basics' : null} customerId={p.id}>
          <Facts rows={[
            ['Customer ID', p.customer_code], ['Status', <StatusBadge key="s" status={p.status} />], ['Mobile', maskPhone(p.primary_mobile)], ['Branch', p.branch_name], ['Center', p.center_name ?? '—'],
            ['Identifiers', p.identifiers.filter((i) => i.current).map((i) => `${i.type.replace('_', ' ')} ${i.masked}`).join(' · ') || '—'],
            ['Registration', incomplete ? `Unfinished: ${STEPS.find((s) => s.key === incomplete)?.label}` : 'Complete'],
          ]} />
        </ProfileSection>

        <ProfileSection title="Personal details" editStep={!incomplete ? 'personal' : null} customerId={p.id}>
          <Facts rows={[['Name', p.full_name], ['Tamil name', p.full_name_ta ?? '—'], ['Date of birth', p.date_of_birth], ['Gender', p.gender ?? '—'], ['Marital status', p.marital_status ?? '—'], ['Father / guardian', p.father_name ?? '—'], ['Spouse', p.spouse_name ?? '—'], ['Occupation', p.occupation ?? '—'], ['Education', p.education ?? '—'], ['Alternate mobile', p.alternate_mobile ? maskPhone(p.alternate_mobile) : '—'], ['Email', p.email ?? '—']]} />
        </ProfileSection>

        <ProfileSection title="Address" editStep={!incomplete ? 'address' : null} customerId={p.id}>
          {p.addresses.length ? (
            <ul className="space-y-2 text-sm">{p.addresses.map((a) => <li key={a.id} className={cx(!a.is_current && 'text-muted')}>{[a.door_number, a.street, a.area, a.city, a.pin_code].filter(Boolean).join(', ')} {a.is_current ? '(current)' : '(past)'} {a.latitude ? '· GPS recorded' : ''}</li>)}</ul>
          ) : <EmptyState title="No address yet" />}
        </ProfileSection>

        <ProfileSection title="Documents" editStep={!incomplete ? 'identity' : null} customerId={p.id}>
          <DocumentsTab p={p} />
        </ProfileSection>

        <ProfileSection title="Household" editStep={!incomplete ? 'household' : null} customerId={p.id}>
          <Facts rows={p.family.map((m) => [`${m.serial_no}. ${m.full_name}`, `${m.relationship}${m.age !== null ? `, ${m.age}` : ''}${m.is_earning ? ', earns' : ''}`])} />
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

        {incomplete ? (
          <Card className="border-warning/40 bg-warning/5">
            <p className="text-sm text-muted">Finish registration — PAN, credit bureau checks and the application form download become available here after the wizard is complete.</p>
          </Card>
        ) : (
          <>
            <PanVerifyPanel p={p} onChanged={() => void profile.reload()} />
            <CreditBureauPanel customerId={p.id} hasPan={p.identifiers.some((i) => i.type === 'pan' && i.current)} hasLoanProcessingConsent={p.consents.some((c) => c.purpose === 'loan_processing' && !c.withdrawn_at)} />
            <Card>
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h3 className="text-base font-semibold">Loan application form</h3>
                  <p className="text-sm text-muted">Filled with the details captured during registration. Prints as 2 pages: the application and the Tamil terms.</p>
                </div>
                <a className="min-h-11 rounded-[8px] bg-primary px-4 py-2 text-sm font-medium text-white" href={`/api/v1/customers/${p.id}/documents/application-form.pdf`} target="_blank" rel="noreferrer">Download</a>
              </div>
            </Card>
          </>
        )}

        <ProfileSection title="History" customerId={p.id}>
          <HistoryTab id={p.id} />
        </ProfileSection>
      </div>
    </>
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

function DocumentsTab({ p }: { p: Profile }) {
  const { can } = useSession();
  const docs = useLoad(() => api<List<Doc & { scan_status: string; verification_status: string }>>('GET', `/customers/${p.id}/documents`), [p.id]);
  const [shown, setShown] = useState<{ url: string; label: string } | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  useEffect(() => () => { if (shown) URL.revokeObjectURL(shown.url); }, [shown]);
  if (!can('document.view')) return <p className="text-sm text-muted">You cannot open documents.</p>;
  if (docs.loading) return <Skeleton rows={2} />;
  if (docs.error) return <ErrorState error={docs.error} onRetry={docs.reload} />;
  return (
    <>
      <FormError error={error} />
      <DataTable
        rows={docs.data?.data ?? []}
        rowKey={(d) => d.id}
        empty={<EmptyState title="No documents yet" />}
        columns={[
          { key: 't', label: 'Document', render: (d) => d.document_type.replace(/_/g, ' ') },
          { key: 'v', label: 'Version', align: 'right', render: (d) => d.version },
          { key: 's', label: 'Virus check', render: (d) => <StatusBadge status={d.scan_status} tone={d.scan_status === 'clean' ? 'green' : d.scan_status === 'pending' ? 'blue' : 'red'} /> },
          { key: 'x', label: 'Check', render: (d) => <StatusBadge status={d.verification_status} tone="blue" /> },
          { key: 'o', label: '', render: (d) => <Button variant="ghost" disabled={d.scan_status !== 'clean'} onClick={async () => { setError(null); try { setShown({ url: await openFile(d.file_id, 'Customer profile review'), label: d.document_type }); } catch (e) { setError(toApiError(e)); } }}>View</Button> },
        ]}
      />
      {shown && (
        <div className="mt-4">
          <img src={shown.url} alt={shown.label.replace(/_/g, ' ')} className="max-h-[70vh] rounded-[8px] border border-line" />
          <Button className="mt-2" onClick={() => setShown(null)}>Close</Button>
        </div>
      )}
    </>
  );
}

interface PanMatchResponse {
  identifier: { id_type: 'pan'; masked: string };
  verification_id: string;
  match: {
    name_match: 'match' | 'partial' | 'mismatch';
    dob_match: 'match' | 'mismatch';
    father_name_match: 'match' | 'partial' | 'mismatch' | 'skipped';
    verdict: 'match' | 'review_needed' | 'mismatch';
    reasons: string[];
  };
}

function PanVerifyPanel({ p, onChanged }: { p: Profile; onChanged: () => void }) {
  const { can } = useSession();
  const [verif, setVerif] = useState<{ id: string; status: string; review_remarks: string | null } | null>(null);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [result, setResult] = useState<PanMatchResponse['match'] | null>(null);
  const [f, setF] = useState({ pan_number: '', name_on_pan: p.full_name, date_of_birth_on_pan: p.date_of_birth, father_name_on_pan: p.father_name ?? '' });
  const [file, setFile] = useState<File | null>(null);

  useEffect(() => {
    let done = false;
    api<{ data: { id: string; verification_type: string; status: string; review_remarks?: string | null }[] }>('GET', `/verifications?customer_id=${p.id}&limit=50`)
      .then((r) => { if (!done) { const v = r.data.find((x) => x.verification_type === 'pan'); setVerif(v ? { id: v.id, status: v.status, review_remarks: v.review_remarks ?? null } : null); } })
      .catch(() => {})
      .finally(() => { if (!done) setLoading(false); });
    return () => { done = true; };
  }, [p.id]);

  const panSaved = p.identifiers.some((i) => i.type === 'pan' && i.current);

  const ensureConsent = async (): Promise<string> => {
    const existing = p.consents.find((c) => c.purpose === 'pan_verification' && !c.withdrawn_at);
    if (existing) return existing.id;
    const notices = await api<{ data: Record<string, string> }>('GET', '/consents/notices');
    const notice_version = notices.data.pan_verification ?? 'DUMMY-v1';
    const r = await api<{ data: { id: string } }>('POST', '/consents', { customer_id: p.id, purpose: 'pan_verification', notice_version, language: 'en', method: 'in_app' });
    return r.data.id;
  };

  const submit = async () => {
    if (!file) { setError(new ApiError({ code: 'validation_failed', title: 'Upload the PAN card', status: 422 })); return; }
    setBusy(true); setError(null); setResult(null);
    try {
      const consent_id = await ensureConsent();
      const file_id = await uploadFile(file, file.name, 'identity');
      const r = await api<{ data: PanMatchResponse }>('POST', `/customers/${p.id}/pan-capture`, {
        pan_number: f.pan_number.trim().toUpperCase(),
        name_on_pan: f.name_on_pan.trim(),
        date_of_birth_on_pan: f.date_of_birth_on_pan,
        ...(f.father_name_on_pan.trim() ? { father_name_on_pan: f.father_name_on_pan.trim() } : {}),
        file_id,
        consent_id,
      });
      setResult(r.data.match);
      setVerif({ id: r.data.verification_id, status: r.data.match.verdict === 'mismatch' ? 'failed' : r.data.match.verdict === 'review_needed' ? 'manual_review' : 'verified', review_remarks: null });
      setEditing(false);
      onChanged();
    } catch (err) { setError(toApiError(err)); }
    finally { setBusy(false); }
  };

  if (loading) return null;
  const verdictFromStatus = verif ? (verif.status === 'verified' ? 'match' : verif.status === 'manual_review' ? 'review_needed' : verif.status === 'failed' ? 'mismatch' : null) : null;
  const tone = verdictFromStatus === 'match' ? 'green' : verdictFromStatus === 'review_needed' ? 'amber' : verdictFromStatus === 'mismatch' ? 'red' : 'grey';

  return (
    <div className="mt-6 rounded-[8px] border border-line p-4">
      <div className="mb-2 flex flex-wrap items-center gap-3">
        <h3 className="text-base font-semibold">PAN</h3>
        {verif ? <StatusBadge status={verdictFromStatus ?? verif.status.replace('_', ' ')} tone={tone} /> : <StatusBadge status="not captured" tone="grey" />}
      </div>
      {verif && !editing && (
        <>
          <p className="text-sm text-muted">{verif.review_remarks ?? '—'}</p>
          {panSaved && <p className="mt-1 text-sm">PAN on file: <span className="font-mono">{p.identifiers.find((i) => i.type === 'pan' && i.current)?.masked ?? '—'}</span></p>}
          {can('customer.write') && <Button className="mt-3" onClick={() => { setEditing(true); setResult(null); }}>Replace / re-verify</Button>}
        </>
      )}
      {!verif && !editing && can('customer.write') && (
        <Button variant="primary" onClick={() => setEditing(true)}>Capture PAN</Button>
      )}
      {editing && (
        <form onSubmit={(e) => { e.preventDefault(); void submit(); }} className="mt-3 space-y-3" noValidate>
          <FormError error={error} />
          <div className="grid gap-3 md:grid-cols-2">
            <Field label="PAN number" required>
              <Input value={f.pan_number} maxLength={10} onChange={(e) => setF({ ...f, pan_number: e.target.value.toUpperCase() })} autoComplete="off" placeholder="ABCDE1234F" />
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
            <Field label="PAN card file" required>
              <input type="file" accept="image/jpeg,image/png,application/pdf" disabled={busy}
                className="block min-h-11 w-full text-sm file:mr-3 file:min-h-11 file:rounded-[8px] file:border file:border-line file:bg-surface file:px-3"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            </Field>
          </div>
          <div className="flex gap-2">
            <Button variant="primary" type="submit" busy={busy}>Verify PAN</Button>
            <Button type="button" onClick={() => { setEditing(false); setError(null); }}>Cancel</Button>
          </div>
        </form>
      )}
      {result && (
        <div className={cx('mt-3 rounded-[8px] border p-3 text-sm', result.verdict === 'match' ? 'border-success/40 bg-success/5' : result.verdict === 'mismatch' ? 'border-danger/40 bg-danger/5' : 'border-warning/40 bg-warning/5')}>
          <p className="font-semibold">Match verdict: {result.verdict.replace('_', ' ')}</p>
          <ul className="mt-1 list-disc pl-5 text-xs">
            <li>Name: {result.name_match}</li>
            <li>DOB: {result.dob_match}</li>
            <li>Father / guardian: {result.father_name_match}</li>
          </ul>
          {result.reasons.length > 0 && <ul className="mt-1 list-disc pl-5 text-xs">{result.reasons.map((r) => <li key={r}>{r}</li>)}</ul>}
        </div>
      )}
    </div>
  );
}

interface BureauAttempt { id: string; attempt_no: number; provider: string; is_mock: boolean; outcome: string; completed_at: string; result_summary: Record<string, unknown>; error_code: string | null }
interface BureauDetail { id: string; status: string; attempts: BureauAttempt[] }

function CreditBureauPanel({ customerId, hasPan, hasLoanProcessingConsent }: { customerId: string; hasPan: boolean; hasLoanProcessingConsent: boolean }) {
  const { can } = useSession();
  const [verif, setVerif] = useState<{ id: string; status: string; is_mock?: boolean } | null>(null);
  const [detail, setDetail] = useState<BureauDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let done = false;
    api<{ data: { id: string; verification_type: string; status: string; is_mock?: boolean }[] }>('GET', `/verifications?customer_id=${customerId}&limit=50`)
      .then(async (r) => {
        if (done) return;
        const v = r.data.find((x) => x.verification_type === 'credit_bureau');
        if (v) {
          setVerif({ id: v.id, status: v.status, is_mock: v.is_mock });
          try { const d = await api<{ data: BureauDetail }>('GET', `/verifications/${v.id}`); if (!done) setDetail(d.data); } catch { /* not allowed as agent */ }
        } else {
          setVerif(null); setDetail(null);
        }
      })
      .catch(() => {})
      .finally(() => { if (!done) setLoading(false); });
    return () => { done = true; };
  }, [customerId, tick]);

  useEffect(() => {
    if (!verif || verif.status !== 'processing') return;
    const t = setInterval(() => setTick((x) => x + 1), 3000);
    return () => clearInterval(t);
  }, [verif?.status]);

  const ensureConsent = async (): Promise<string> => {
    const notices = await api<{ data: Record<string, string> }>('GET', '/consents/notices');
    const notice_version = notices.data.credit_bureau ?? 'DUMMY-v1';
    const c = await api<{ data: { id: string } }>('POST', '/consents', {
      customer_id: customerId, purpose: 'credit_bureau', notice_version, language: 'en', method: 'in_app',
    });
    return c.data.id;
  };

  const pull = async () => {
    setBusy(true); setError(null);
    try {
      const consent_id = await ensureConsent();
      const r = await api<{ data: { id: string; status: string } }>('POST', '/verifications', {
        customer_id: customerId, verification_type: 'credit_bureau', consent_id,
      });
      setVerif({ id: r.data.id, status: r.data.status });
      setTick((x) => x + 1);
    } catch (e) { setError(toApiError(e)); }
    finally { setBusy(false); }
  };

  if (loading) return null;
  const canStart = can('verification.initiate');
  const latestAttempt = detail?.attempts[0];
  const summary = (latestAttempt?.result_summary ?? {}) as { score?: number | null; score_note?: string; active_loans?: number | null; bureau?: string; label?: string };
  const score = typeof summary.score === 'number' ? summary.score : null;
  const activeLoans = typeof summary.active_loans === 'number' ? summary.active_loans : null;

  return (
    <div className="mt-6 rounded-[8px] border border-line p-4">
      <div className="mb-2 flex flex-wrap items-center gap-3">
        <h3 className="text-base font-semibold">Credit bureau check</h3>
        {verif ? <StatusBadge status={verif.status.replace('_', ' ')} tone={verif.status === 'verified' ? 'green' : verif.status === 'failed' ? 'red' : verif.status === 'no_match' ? 'amber' : 'blue'} /> : <StatusBadge status="not started" tone="grey" />}
        {verif?.is_mock && <span className="rounded bg-danger px-2 py-0.5 text-xs font-bold text-white">MOCK – NOT A REAL CHECK</span>}
      </div>
      {detail && (
        <dl className="grid gap-x-6 gap-y-1 text-sm md:grid-cols-[160px_1fr]">
          {summary.label ? <><dt className="text-muted">Provider</dt><dd>{String(summary.label)}</dd></> : null}
          {summary.bureau ? <><dt className="text-muted">Bureau</dt><dd className="capitalize">{String(summary.bureau)}</dd></> : null}
          {score !== null ? <><dt className="text-muted">Score</dt><dd className="text-xl font-semibold tabular">{score}</dd></> : null}
          {summary.score_note ? <><dt className="text-muted">Score type</dt><dd>{String(summary.score_note)}</dd></> : null}
          {activeLoans !== null ? <><dt className="text-muted">Active loans</dt><dd>{activeLoans}</dd></> : null}
          {latestAttempt?.error_code ? <><dt className="text-muted">Last error</dt><dd className="text-danger">{latestAttempt.error_code}</dd></> : null}
          {latestAttempt?.completed_at ? <><dt className="text-muted">Last pull</dt><dd>{fmtDateTime(latestAttempt.completed_at)}</dd></> : null}
        </dl>
      )}
      <FormError error={error} />
      {!hasPan && <p className="mt-2 text-sm text-warning">A PAN must be saved for this customer before a bureau pull. Add it under the Aadhaar / Identity step.</p>}
      {!hasLoanProcessingConsent && <p className="mt-1 text-sm text-warning">Loan processing consent isn't recorded yet.</p>}
      {canStart && hasPan && (
        <Button className="mt-3" variant="primary" busy={busy} disabled={verif?.status === 'processing'} onClick={() => void pull()}>
          {verif ? 'Pull again' : 'Pull credit report'}
        </Button>
      )}
    </div>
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
