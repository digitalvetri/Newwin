import { useEffect, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { api, ApiError, openFile, rawPut, rawSend, type List } from '../api';
import { Button, Card, cx, DataTable, EmptyState, ErrorState, Field, fieldErrors, fmtDateTime, FormError, Input, PageHeader, Select, Skeleton, StatusBadge, useLoad } from '../components/ui';
import { useSession } from '../session';
import { loadBranches, type Center } from './organization';

/**
 * Walk-in verification (decision 0011). A person is verified first (Aadhaar), and only then
 * registered as a customer. The Aadhaar check has no automatic UIDAI signature check yet, so every
 * submission goes to an admin for manual review, labelled DUMMY.
 */

interface Row { id: string; walk_in_code: string; full_name: string; primary_mobile: string; status: string; aadhaar_masked: string | null; customer_id: string | null; created_at: string; center_name: string; created_by_name: string }
interface Doc { id: string; document_type: string; file_id: string; qr_found: boolean; uploaded_at: string; scan_status: string }
interface Detail {
  id: string; walk_in_code: string; full_name: string; date_of_birth: string; gender: string | null; primary_mobile: string; status: string;
  aadhaar_masked: string | null; branch_name: string; center_name: string; created_by_name: string; created_at: string;
  customer_id: string | null; customer_code: string | null; ready_to_submit: boolean; documents: Doc[];
  address: Partial<Record<string, string>> | null;
  verification: { id: string; status: string; method: string | null; review_remarks: string | null; reviewed_at: string | null; reviewed_by_name: string | null } | null;
  attempts: { attempt_no: number; provider: string; is_mock: boolean; outcome: string; result_summary: Record<string, unknown>; completed_at: string }[];
}

const TONE: Record<string, 'grey' | 'blue' | 'green' | 'amber' | 'red'> = { new: 'blue', in_review: 'amber', verified: 'green', rejected: 'red', converted: 'grey' };
const LABEL: Record<string, string> = { new: 'Waiting', in_review: 'Manual review', verified: 'Verified', rejected: 'Failed', converted: 'Customer' };
const WalkInStatus = ({ status }: { status: string }) => <StatusBadge status={LABEL[status] ?? status} tone={TONE[status]} />;
const DummyLabel = () => <span className="rounded bg-danger px-2 py-0.5 text-xs font-bold text-white">DUMMY – NOT A UIDAI CHECK</span>;
const TABS: { key: string; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'new', label: 'Waiting' },
  { key: 'in_review', label: 'Manual review' },
  { key: 'verified', label: 'Verified' },
  { key: 'rejected', label: 'Failed' },
  { key: 'converted', label: 'Customers' },
];
const toApiError = (e: unknown) => (e instanceof ApiError ? e : new ApiError({ code: 'client', title: (e as Error).message, status: 0 }));
const REASON: Record<string, string> = {
  qr_signature_check_not_available: 'Secure QR found. Its UIDAI signature cannot be checked yet, so an admin must compare the card.',
  no_secure_qr_found: 'No secure QR was found (front only, old card or blurry photo). An admin must compare the card.',
};

// ---------- List ----------

export function WalkInsPage() {
  const { session, can } = useSession();
  const isAgent = session?.base_role === 'FIELD_AGENT';
  const [params, setParams] = useSearchParams();
  const tab = params.get('status') ?? (isAgent ? 'all' : 'in_review');
  const q = params.get('q') ?? '';
  const list = useLoad(() => api<{ data: Row[]; counts: Record<string, number> }>('GET', `/walk-ins?limit=100${tab !== 'all' ? `&status=${tab}` : ''}${q ? `&q=${encodeURIComponent(q)}` : ''}`), [tab, q]);
  const counts = list.data?.counts ?? {};
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  return (
    <>
      <PageHeader
        title={isAgent ? 'My walk-ins' : 'Verification'}
        crumbs={['Verification']}
        actions={can('verification.initiate') ? <Link to="/verification/new"><Button variant="primary">+ New walk-in</Button></Link> : undefined}
      >
        A person is verified here first. Only a verified walk-in can be registered as a customer.
      </PageHeader>
      <div role="tablist" aria-label="Walk-in status" className="mb-3 flex gap-1 overflow-x-auto">
        {TABS.map((t) => (
          <button key={t.key} role="tab" aria-selected={t.key === tab} onClick={() => setParams({ status: t.key })} className={cx('min-h-11 shrink-0 rounded-full border px-3 text-sm', t.key === tab ? 'border-primary bg-primary text-white' : 'border-line')}>
            {t.label} <span className="opacity-75">({t.key === 'all' ? total : counts[t.key] ?? 0})</span>
          </button>
        ))}
      </div>
      <form className="mb-3 max-w-md" onSubmit={(e) => { e.preventDefault(); const v = new FormData(e.currentTarget).get('q'); setParams({ status: tab, q: String(v ?? '') }); }}>
        <Input name="q" defaultValue={q} placeholder="Search name, mobile or code" aria-label="Search walk-ins" />
      </form>
      {list.loading ? <Skeleton /> : list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : (
        <DataTable
          rows={list.data?.data ?? []}
          rowKey={(r) => r.id}
          empty={<EmptyState title="Nothing here">No walk-ins with this status.</EmptyState>}
          columns={[
            { key: 'name', label: 'Name', render: (r) => <Link className="text-primary underline" to={`/verification/${r.id}`}>{r.full_name} <span className="font-mono text-xs">{r.walk_in_code}</span></Link> },
            { key: 'mobile', label: 'Mobile', render: (r) => r.primary_mobile },
            { key: 'aadhaar', label: 'Aadhaar', render: (r) => <span className="font-mono">{r.aadhaar_masked ?? '—'}</span> },
            { key: 'status', label: 'Status', render: (r) => <WalkInStatus status={r.status} /> },
            { key: 'center', label: 'Center', render: (r) => r.center_name },
            ...(isAgent ? [] : [{ key: 'by', label: 'Recorded by', render: (r: Row) => r.created_by_name }]),
            { key: 'created', label: 'Recorded', render: (r) => fmtDateTime(r.created_at) },
          ]}
        />
      )}
    </>
  );
}

// ---------- New walk-in ----------

type Addr = { door_number: string; street: string; area: string; village: string; city: string; district: string; state: string; pin_code: string; landmark: string };
interface ReadResult { full_name?: string; date_of_birth?: string; gender?: string; address?: Partial<Addr>; fields_read: string[] }
const EMPTY_ADDR: Addr = { door_number: '', street: '', area: '', village: '', city: '', district: '', state: '', pin_code: '', landmark: '' };
const ADDR_FIELDS: { key: keyof Addr; label: string }[] = [
  { key: 'door_number', label: 'Door / house no.' },
  { key: 'street', label: 'Street' },
  { key: 'area', label: 'Area / locality' },
  { key: 'village', label: 'Village / town' },
  { key: 'city', label: 'City' },
  { key: 'district', label: 'District' },
  { key: 'state', label: 'State' },
  { key: 'pin_code', label: 'PIN code' },
  { key: 'landmark', label: 'Landmark' },
];
const READ_LABEL: Record<string, string> = { full_name: 'Name', date_of_birth: 'Date of birth', gender: 'Gender', 'address.street': 'Street', 'address.city': 'City', 'address.pin_code': 'PIN code', 'address.state': 'State' };

/**
 * New walk-in (decision 0012): step 1 reads the Aadhaar (consent first), step 2 is the form filled
 * from it, which the agent checks. Saving creates the walk-in, then uploads the same files, which
 * the server masks as before.
 */
export function WalkInNewPage() {
  const navigate = useNavigate();
  const branches = useLoad(loadBranches);
  const notices = useLoad(() => api<{ data: Record<string, string> }>('GET', '/consents/notices').then((r) => r.data));
  const [step, setStep] = useState<'aadhaar' | 'details'>('aadhaar');
  const [mode, setMode] = useState<'photos' | 'pdf'>('photos');
  const [front, setFront] = useState<File | null>(null);
  const [back, setBack] = useState<File | null>(null);
  const [pdf, setPdf] = useState<File | null>(null);
  const [password, setPassword] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [loanAgreed, setLoanAgreed] = useState(false);
  const [language, setLanguage] = useState<'ta' | 'en'>('ta');
  const [read, setRead] = useState<string[] | null>(null);
  const [f, setF] = useState({ full_name: '', date_of_birth: '', gender: '', primary_mobile: '', branch_id: '', center_id: '' });
  const [addr, setAddr] = useState<Addr>(EMPTY_ADDR);
  const centers = useLoad(() => (f.branch_id ? api<List<Center>>('GET', `/centers?branch_id=${f.branch_id}&limit=200`).then((r) => r.data) : Promise.resolve([] as Center[])), [f.branch_id]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  useEffect(() => {
    if (!f.branch_id && branches.data?.[0]) setF((x) => ({ ...x, branch_id: branches.data![0]!.id }));
  }, [branches.data, f.branch_id]);
  useEffect(() => {
    if (centers.data && !centers.data.some((c) => c.id === f.center_id)) setF((x) => ({ ...x, center_id: centers.data?.[0]?.id ?? '' }));
  }, [centers.data, f.center_id]);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const setA = (k: keyof Addr) => (e: { target: { value: string } }) => setAddr((x) => ({ ...x, [k]: e.target.value }));
  const files = (): { part: 'front' | 'back' | 'pdf'; file: File }[] =>
    mode === 'pdf' ? (pdf ? [{ part: 'pdf', file: pdf }] : []) : [...(front ? [{ part: 'front' as const, file: front }] : []), ...(back ? [{ part: 'back' as const, file: back }] : [])];
  const pwHeader = (): Record<string, string> => (mode === 'pdf' && password ? { 'X-Document-Password': password } : {});
  const needConsent = () => {
    if (agreed) return false;
    setError(new ApiError({ code: 'consent_required', title: 'Read the notice to the person and tick the consent box', status: 0 }));
    return true;
  };

  const readAadhaar = async () => {
    if (needConsent()) return;
    const chosen = files();
    if (!chosen.length) {
      setError(new ApiError({ code: 'no_file', title: mode === 'pdf' ? 'Choose the e-Aadhaar PDF' : 'Choose at least one photo of the card', status: 0 }));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const got: string[] = [];
      let next = { ...f };
      let nextAddr = { ...addr };
      for (const c of chosen) {
        const r = await rawSend<{ data: ReadResult }>('POST', `/api/v1/walk-ins/read-aadhaar?part=${c.part}`, c.file, { 'X-Aadhaar-Consent': 'given', ...pwHeader() });
        const d = r.data;
        // The first side to read a field wins; nothing the agent already typed is overwritten.
        if (d.full_name && !next.full_name) next = { ...next, full_name: d.full_name };
        if (d.date_of_birth && !next.date_of_birth) next = { ...next, date_of_birth: d.date_of_birth };
        if (d.gender && !next.gender) next = { ...next, gender: d.gender };
        for (const [k, v] of Object.entries(d.address ?? {})) if (v && !nextAddr[k as keyof Addr]) nextAddr = { ...nextAddr, [k]: v };
        got.push(...d.fields_read);
      }
      setF(next);
      setAddr(nextAddr);
      setRead(got);
      setStep('details');
    } catch (err) {
      setError(toApiError(err));
    } finally {
      setBusy(false);
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (needConsent()) return;
    setBusy(true);
    setError(null);
    const address = Object.fromEntries(Object.entries(addr).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v));
    let id: string;
    try {
      const r = await api<{ data: { id: string } }>('POST', '/walk-ins', {
        full_name: f.full_name,
        date_of_birth: f.date_of_birth,
        ...(f.gender ? { gender: f.gender } : {}),
        primary_mobile: f.primary_mobile,
        branch_id: f.branch_id,
        center_id: f.center_id,
        consent: { notice_version: notices.data!.aadhaar_verification, language, method: 'in_app' },
        ...(loanAgreed && notices.data?.loan_processing ? { loan_processing_notice_version: notices.data.loan_processing } : {}),
        ...(Object.keys(address).length ? { address } : {}),
      });
      id = r.data.id;
    } catch (err) {
      setError(toApiError(err));
      setBusy(false);
      return;
    }
    // The walk-in is saved. Upload the same files; a failure here is shown on the walk-in page,
    // where the agent can upload again.
    let uploadError: string | null = null;
    for (const c of files()) {
      try {
        await rawPut(`/api/v1/walk-ins/${id}/aadhaar?part=${c.part}`, c.file, pwHeader());
      } catch (err) {
        uploadError = `${c.part === 'pdf' ? 'e-Aadhaar PDF' : `${c.part} photo`}: ${toApiError(err).message}`;
        break;
      }
    }
    navigate(`/verification/${id}`, { state: uploadError ? { uploadError } : undefined });
  };

  if (branches.error) return <ErrorState error={branches.error} onRetry={branches.reload} />;
  if (notices.error) return <ErrorState error={notices.error} onRetry={notices.reload} />;
  const fe = fieldErrors(error);
  const missing = read ? ['full_name', 'date_of_birth', 'gender', 'address.street', 'address.city', 'address.pin_code', 'address.state'].filter((k) => !read.includes(k)) : [];

  if (step === 'aadhaar') {
    return (
      <>
        <PageHeader title="New walk-in" crumbs={['Verification', 'New walk-in']}>Step 1 of 2 · Read the Aadhaar. The details are filled in for you to check.</PageHeader>
        <Card className="max-w-2xl space-y-3">
          <div className="rounded-card border border-warning/40 bg-warning/10 p-3 text-sm">
            <p className="font-semibold">Consent</p>
            <p className="mt-1">The approved notice text is not confirmed yet (Q-53). Read the printed notices to the person. Versions: Aadhaar <span className="font-mono">{notices.data?.aadhaar_verification ?? '…'}</span>, loan <span className="font-mono">{notices.data?.loan_processing ?? '…'}</span></p>
            <div className="mt-2 flex flex-col gap-1">
              <label className="flex min-h-11 items-center gap-2"><input type="checkbox" className="size-5" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} /> The person agreed to Aadhaar verification</label>
              <label className="flex min-h-11 items-center gap-2"><input type="checkbox" className="size-5" checked={loanAgreed} onChange={(e) => setLoanAgreed(e.target.checked)} /> The person also agreed to loan processing (asked again later if not ticked)</label>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-3">
              <Select aria-label="Notice language" value={language} onChange={(e) => setLanguage(e.target.value as 'ta' | 'en')} className="w-auto">
                <option value="ta">Notice read in Tamil</option>
                <option value="en">Notice read in English</option>
              </Select>
            </div>
          </div>
          <div className="flex flex-wrap gap-4 text-sm" role="radiogroup" aria-label="Aadhaar form">
            <label className="flex min-h-11 items-center gap-2"><input type="radio" checked={mode === 'photos'} onChange={() => setMode('photos')} /> Card photos</label>
            <label className="flex min-h-11 items-center gap-2"><input type="radio" checked={mode === 'pdf'} onChange={() => setMode('pdf')} /> e-Aadhaar PDF</label>
          </div>
          {mode === 'photos' ? (
            <div className="grid gap-3 md:grid-cols-2">
              <Field label="Front photo"><Input type="file" accept="image/jpeg,image/png" onChange={(e) => setFront(e.target.files?.[0] ?? null)} /></Field>
              <Field label="Back photo (with the QR)"><Input type="file" accept="image/jpeg,image/png" onChange={(e) => setBack(e.target.files?.[0] ?? null)} /></Field>
            </div>
          ) : (
            <div className="grid gap-3 md:grid-cols-2">
              <Field label="e-Aadhaar PDF"><Input type="file" accept="application/pdf" onChange={(e) => setPdf(e.target.files?.[0] ?? null)} /></Field>
              <Field label="PDF password"><Input type="password" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
            </div>
          )}
          <p className="text-sm text-muted">The card is read on New Win’s own server. Nothing is stored until you save, and the first 8 digits are blacked out before the image is kept.</p>
          <FormError error={error} />
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" busy={busy} disabled={notices.loading} onClick={() => void readAadhaar()}>Read Aadhaar</Button>
            <Button onClick={() => { if (!needConsent()) { setError(null); setRead(null); setStep('details'); } }}>Type the details instead</Button>
          </div>
        </Card>
      </>
    );
  }

  return (
    <>
      <PageHeader title="New walk-in" crumbs={['Verification', 'New walk-in']}>Step 2 of 2 · Check every field against the card and correct anything wrong.</PageHeader>
      <Card className="max-w-2xl">
        <form onSubmit={(e) => void submit(e)} className="space-y-3">
          {read && (
            <div className={cx('rounded-card border p-3 text-sm', missing.length ? 'border-warning/40 bg-warning/10' : 'border-success/40 bg-success/10')} role="status">
              {read.length ? `Read from the Aadhaar: ${read.length} fields. Check each one.` : 'Nothing could be read from the Aadhaar. Type the details.'}
              {missing.length > 0 && <> Not read, please type: {missing.map((k) => READ_LABEL[k] ?? k).join(', ')}.</>}
            </div>
          )}
          <Field label="Full name (as on Aadhaar)" required error={fe.full_name}><Input value={f.full_name} onChange={set('full_name')} autoComplete="off" /></Field>
          <div className="grid gap-3 md:grid-cols-2">
            <Field label="Date of birth" required error={fe.date_of_birth}><Input type="date" value={f.date_of_birth} onChange={set('date_of_birth')} /></Field>
            <Field label="Gender" error={fe.gender}>
              <Select value={f.gender} onChange={set('gender')}>
                <option value="">Not given</option>
                <option value="female">Female</option>
                <option value="male">Male</option>
                <option value="other">Other</option>
                <option value="undisclosed">Prefers not to say</option>
              </Select>
            </Field>
          </div>
          <fieldset className="space-y-3">
            <legend className="mb-1 text-sm font-semibold">Address (as on Aadhaar)</legend>
            <div className="grid gap-3 md:grid-cols-2">
              {ADDR_FIELDS.map((a) => (
                <Field key={a.key} label={a.label} error={fe[`address.${a.key}`]}>
                  <Input value={addr[a.key]} onChange={setA(a.key)} autoComplete="off" {...(a.key === 'pin_code' ? { inputMode: 'numeric' as const, maxLength: 6 } : {})} />
                </Field>
              ))}
            </div>
          </fieldset>
          <Field label="Mobile" required error={fe.primary_mobile}><Input inputMode="numeric" maxLength={10} value={f.primary_mobile} onChange={set('primary_mobile')} /></Field>
          <div className="grid gap-3 md:grid-cols-2">
            <Field label="Branch" required error={fe.branch_id}>
              <Select value={f.branch_id} onChange={set('branch_id')}>{(branches.data ?? []).map((b) => <option key={b.id} value={b.id}>{b.code} · {b.name}</option>)}</Select>
            </Field>
            <Field label="Center" required error={fe.center_id}>
              <Select value={f.center_id} onChange={set('center_id')}>{(centers.data ?? []).map((c) => <option key={c.id} value={c.id}>{c.code} · {c.name}</option>)}</Select>
            </Field>
          </div>
          <FormError error={error} />
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" type="submit" busy={busy}>{files().length ? 'Save walk-in and upload Aadhaar' : 'Save and add Aadhaar'}</Button>
            <Button onClick={() => { setError(null); setStep('aadhaar'); }}>Back</Button>
          </div>
        </form>
      </Card>
    </>
  );
}

// ---------- Detail ----------

function MaskedImage({ doc }: { doc: Doc }) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  useEffect(() => {
    if (doc.scan_status !== 'clean') return;
    let made: string | null = null;
    openFile(doc.file_id, 'Walk-in Aadhaar check').then((u) => { made = u; setUrl(u); }, (e) => setError(toApiError(e)));
    return () => { if (made) URL.revokeObjectURL(made); };
  }, [doc.file_id, doc.scan_status]);
  const label = doc.document_type === 'aadhaar_pdf_page' ? 'e-Aadhaar (PDF page)' : doc.document_type === 'aadhaar_front' ? 'Front' : 'Back';
  return (
    <figure className="rounded-card border border-line p-2">
      <figcaption className="mb-1 text-sm font-medium">{label} · masked {doc.qr_found && <span className="text-muted">· secure QR found</span>}</figcaption>
      {doc.scan_status !== 'clean' ? <p className="text-sm text-muted">Virus scan: {doc.scan_status}. The image opens once the scan is clean.</p> : error ? <ErrorState error={error} /> : url ? <img src={url} alt={`Masked Aadhaar ${label}`} className="w-full rounded" /> : <Skeleton rows={2} />}
    </figure>
  );
}

function AadhaarUpload({ id, onDone }: { id: string; onDone: () => Promise<void> }) {
  const [mode, setMode] = useState<'photos' | 'pdf'>('photos');
  const [front, setFront] = useState<File | null>(null);
  const [back, setBack] = useState<File | null>(null);
  const [pdf, setPdf] = useState<File | null>(null);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const send = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const parts: [string, File][] = mode === 'pdf' ? (pdf ? [['pdf', pdf]] : []) : [...(front ? [['front', front] as [string, File]] : []), ...(back ? [['back', back] as [string, File]] : [])];
      if (!parts.length) throw new ApiError({ code: 'client', title: mode === 'pdf' ? 'Choose the e-Aadhaar PDF' : 'Choose a photo of the front and the back', status: 0 });
      const found: string[] = [];
      for (const [part, file] of parts) {
        const r = await rawPut<{ data: { qr_found: boolean; last4_read: boolean } }>(`/api/v1/walk-ins/${id}/aadhaar?part=${part}`, file, mode === 'pdf' && password ? { 'X-Document-Password': password } : {});
        found.push(`${part}: ${r.data.qr_found ? 'QR found' : 'no QR'}, ${r.data.last4_read ? 'number read and masked' : 'number not read'}`);
      }
      setNote(found.join(' · '));
      setPassword('');
      await onDone();
    } catch (err) {
      setError(toApiError(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(e) => void send(e)} className="space-y-3">
      <div role="radiogroup" aria-label="Aadhaar format" className="flex gap-2">
        {(['photos', 'pdf'] as const).map((m) => (
          <button type="button" key={m} role="radio" aria-checked={mode === m} onClick={() => setMode(m)} className={cx('min-h-11 rounded-full border px-3 text-sm', mode === m ? 'border-primary bg-primary text-white' : 'border-line')}>
            {m === 'photos' ? 'Card photos (front and back)' : 'e-Aadhaar PDF'}
          </button>
        ))}
      </div>
      {mode === 'photos' ? (
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="Front photo" hint="JPEG or PNG"><Input type="file" accept="image/jpeg,image/png" capture="environment" onChange={(e) => setFront(e.target.files?.[0] ?? null)} /></Field>
          <Field label="Back photo (with the QR)" hint="JPEG or PNG"><Input type="file" accept="image/jpeg,image/png" capture="environment" onChange={(e) => setBack(e.target.files?.[0] ?? null)} /></Field>
        </div>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="e-Aadhaar PDF"><Input type="file" accept="application/pdf" onChange={(e) => setPdf(e.target.files?.[0] ?? null)} /></Field>
          <Field label="PDF password" hint="Used once to open the file. Never saved."><Input type="password" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
        </div>
      )}
      <p className="text-sm text-muted">The server blacks out the QR and the first 8 digits before saving. The original file is never saved.</p>
      <FormError error={error} />
      {note && <p className="text-sm text-success">{note}</p>}
      <Button type="submit" busy={busy}>Upload</Button>
    </form>
  );
}

export function WalkInDetailPage() {
  const uploadError = (useLocation().state as { uploadError?: string } | null)?.uploadError;
  const { id } = useParams();
  const { can } = useSession();
  const navigate = useNavigate();
  const d = useLoad(() => api<{ data: Detail }>('GET', `/walk-ins/${id}`).then((r) => r.data), [id]);
  const [remarks, setRemarks] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [dupWarning, setDupWarning] = useState(false);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await d.reload();
    } catch (e) {
      setError(toApiError(e));
    } finally {
      setBusy(false);
    }
  };
  const convert = async (ack: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ data: { customer_id: string } }>('POST', `/walk-ins/${id}/convert`, { duplicate_ack: ack });
      navigate(`/customers/${r.data.customer_id}/complete`);
    } catch (e) {
      const err = toApiError(e);
      if (err.problem.code === 'duplicate_possible') setDupWarning(true);
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  if (d.loading && !d.data) return <Skeleton />;
  if (d.error) return <ErrorState error={d.error} onRetry={d.reload} />;
  const w = d.data!;
  const mock = w.attempts.some((a) => a.is_mock);
  const reason = w.attempts.find((a) => typeof a.result_summary.reason === 'string')?.result_summary.reason as string | undefined;
  const fe = fieldErrors(error);
  const canUpload = ['new', 'rejected'].includes(w.status) && can('document.upload');
  return (
    <>
      <PageHeader title={w.full_name} crumbs={['Verification', w.walk_in_code]}>
        <WalkInStatus status={w.status} /> {mock && <DummyLabel />}
      </PageHeader>
      {uploadError && <p role="alert" className="mb-3 rounded-card border border-danger/40 bg-danger/10 p-3 text-sm">The walk-in was saved, but the Aadhaar upload failed ({uploadError}). Upload it again below.</p>}
      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <h2 className="mb-2 font-semibold">Details checked by the agent</h2>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-muted">Name</dt><dd>{w.full_name}</dd>
            <dt className="text-muted">Date of birth</dt><dd>{w.date_of_birth}</dd>
            <dt className="text-muted">Gender</dt><dd className="capitalize">{w.gender ?? '—'}</dd>
            <dt className="text-muted">Mobile</dt><dd>{w.primary_mobile}</dd>
            <dt className="text-muted">Address</dt><dd>{w.address ? [w.address.door_number, w.address.street, w.address.area, w.address.village, w.address.city, w.address.district, w.address.state, w.address.pin_code].filter(Boolean).join(', ') : '—'}</dd>
            <dt className="text-muted">Aadhaar</dt><dd className="font-mono">{w.aadhaar_masked ?? 'Not read yet'}</dd>
            <dt className="text-muted">Center</dt><dd>{w.branch_name} · {w.center_name}</dd>
            <dt className="text-muted">Recorded</dt><dd>{w.created_by_name}, {fmtDateTime(w.created_at)}</dd>
          </dl>
          {w.verification && (
            <div className="mt-4 text-sm">
              <h3 className="font-semibold">Aadhaar check</h3>
              {reason && <p className="mt-1">{REASON[reason] ?? reason}</p>}
              {w.verification.review_remarks && <p className="mt-1">Admin remarks: {w.verification.review_remarks} ({w.verification.reviewed_by_name}, {fmtDateTime(w.verification.reviewed_at)})</p>}
            </div>
          )}
        </Card>
        <Card>
          <h2 className="mb-2 font-semibold">Aadhaar (masked)</h2>
          <div className="space-y-3">
            {w.documents.map((doc) => <MaskedImage key={doc.id} doc={doc} />)}
            {w.documents.length === 0 && <p className="text-sm text-muted">Nothing uploaded yet.</p>}
          </div>
        </Card>
      </div>

      {canUpload && (
        <Card className="mt-4">
          <h2 className="mb-2 font-semibold">{w.status === 'rejected' ? 'Upload the Aadhaar again' : 'Upload the Aadhaar'}</h2>
          <AadhaarUpload id={w.id} onDone={d.reload} />
          {w.ready_to_submit && can('verification.initiate') && (
            <div className="mt-4 border-t border-line pt-4">
              <FormError error={error} />
              <Button variant="primary" busy={busy} onClick={() => void run(() => api('POST', `/walk-ins/${w.id}/aadhaar/submit`, {}))}>Verify Aadhaar</Button>
            </div>
          )}
        </Card>
      )}

      {w.status === 'in_review' && can('verification.review') && (
        <Card className="mt-4">
          <h2 className="mb-2 font-semibold">Manual review</h2>
          <p className="mb-3 text-sm">Compare the name, date of birth and photo on the masked card with the details on the left.</p>
          <form onSubmit={(e) => e.preventDefault()} className="space-y-3">
            <Field label="Remarks" required error={fe.remarks} hint="Never type a full Aadhaar number.">
              <Input value={remarks} onChange={(e) => setRemarks(e.target.value)} />
            </Field>
            <FormError error={error} />
            <div className="flex flex-col gap-2 md:flex-row">
              <Button variant="primary" busy={busy} onClick={() => void run(() => api('POST', `/walk-ins/${w.id}/aadhaar/review`, { decision: 'accept', remarks }))}>Accept</Button>
              <Button variant="danger" busy={busy} onClick={() => void run(() => api('POST', `/walk-ins/${w.id}/aadhaar/review`, { decision: 'reject', remarks }))}>Reject</Button>
            </div>
          </form>
        </Card>
      )}
      {w.status === 'in_review' && !can('verification.review') && <p className="mt-4 text-sm text-muted">Waiting for an admin to review the Aadhaar.</p>}

      {w.status === 'verified' && can('customer.write') && (
        <Card className="mt-4">
          <h2 className="mb-2 font-semibold">Aadhaar verified</h2>
          <p className="mb-3 text-sm">Register this person as a customer. Name, date of birth, gender, mobile, address and the masked Aadhaar carry over.</p>
          <FormError error={error} />
          {dupWarning ? (
            <Button variant="primary" busy={busy} onClick={() => void convert(true)}>Register anyway and ask for a duplicate review</Button>
          ) : (
            <Button variant="primary" busy={busy} onClick={() => void convert(false)}>Register as customer →</Button>
          )}
        </Card>
      )}
      {w.status === 'converted' && w.customer_id && (
        <p className="mt-4 text-sm">Registered as customer <Link className="text-primary underline" to={`/customers/${w.customer_id}`}>{w.customer_code}</Link>.</p>
      )}
    </>
  );
}
