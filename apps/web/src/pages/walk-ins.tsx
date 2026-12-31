import { counted } from '@newwin/contracts';
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { api, ApiError, openFile, rawPut, rawSend, uploadFile, type List } from '../api';
import { AadhaarCard, FlowSteps, StoredPhoto } from '../components/aadhaar-card';
import { CreditScore, type CreditOverview } from '../components/credit-report';
import { fmtDate, Button, Card, cx, DataTable, EmptyState, ErrorState, Field, fieldErrors, fmtDateTime, FormError, Input, PageHeader, Select, Skeleton, StatusBadge, useLoad } from '../components/ui';
import { useSession } from '../session';
import { loadOpenBranches } from './organization';
import type { Center } from '../components/center-box';

/**
 * Walk-in verification (decisions 0011, 0012 and 0022): Aadhaar, then PAN and credit score, then
 * registration as a customer. A genuine UIDAI QR with the photo confirmed verifies the person at
 * once; anything else goes to an admin.
 */

interface Row { id: string; walk_in_code: string; full_name: string; primary_mobile: string; status: string; shown: string; aadhaar_masked: string | null; customer_id: string | null; created_at: string; center_name: string; created_by_name: string }
interface Doc { id: string; document_type: string; file_id: string; qr_found: boolean; qr_status: string | null; qr_is_test: boolean; qr_made_on: string | null; photo_file_id: string | null; uploaded_at: string; scan_status: string }
interface Detail {
  id: string; walk_in_code: string; full_name: string; date_of_birth: string; gender: string | null; primary_mobile: string; status: string; shown: string;
  aadhaar_masked: string | null; branch_name: string; center_name: string; created_by_name: string; created_at: string;
  customer_id: string | null; customer_code: string | null; ready_to_submit: boolean; documents: Doc[];
  address: Partial<Record<string, string>> | null; father_name: string | null; spouse_name: string | null;
  pan_masked: string | null; pan_file_id: string | null; credit: CreditOverview;
  verification: { id: string; status: string; method: string | null; review_remarks: string | null; reviewed_at: string | null; reviewed_by_name: string | null } | null;
  attempts: { attempt_no: number; provider: string; is_mock: boolean; outcome: string; result_summary: Record<string, unknown>; completed_at: string }[];
}

const TONE: Record<string, 'grey' | 'blue' | 'green' | 'amber' | 'red'> = { new: 'blue', in_review: 'amber', verified: 'green', checked_by_hand: 'blue', not_checked: 'red', rejected: 'red', converted: 'grey' };
const LABEL: Record<string, string> = { new: 'Waiting', in_review: 'Manual review', verified: 'Aadhaar verified', checked_by_hand: 'Checked by hand', not_checked: 'Not checked (DUMMY card)', rejected: 'Failed', converted: 'Customer' };
/** `shown` comes from the server: "Checked by hand" when the admin looked at the card, never "verified" (R-01). */
const WalkInStatus = ({ shown }: { shown: string }) => <StatusBadge status={LABEL[shown] ?? shown} tone={TONE[shown]} />;
const DummyLabel = () => <span className="rounded bg-danger px-2 py-0.5 text-xs font-bold text-white">DUMMY – NOT A UIDAI CHECK</span>;
const TABS: { key: string; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'new', label: 'Waiting' },
  { key: 'in_review', label: 'Manual review' },
  { key: 'verified', label: 'Ready to register' },
  { key: 'rejected', label: 'Failed' },
  { key: 'converted', label: 'Customers' },
];
const toApiError = (e: unknown) => (e instanceof ApiError ? e : new ApiError({ code: 'client', title: (e as Error).message, status: 0 }));
const REASON: Record<string, string> = {
  dummy: 'The QR is signed with the DUMMY test key, not by UIDAI. The details match and the photo was confirmed.',
  qr_genuine: 'UIDAI’s signature on the QR is genuine, the details match, and the staff member confirmed the photo.',
  qr_check_off: 'The QR check is switched off, so an admin must compare the card.',
  uploaded_before_check: 'The card was uploaded before the QR check existed. An admin must compare it, or a staff member can upload it again.',
  no_secure_qr_found: 'No secure QR was found (old card or blurry photo). An admin must compare the card.',
  not_aadhaar_qr: 'The QR on the card is not an Aadhaar QR. An admin must compare the card.',
  old_qr: 'The card has the old QR, which UIDAI did not sign. An admin must compare the card.',
  qr_unreadable: 'The QR could not be read fully. An admin must compare the card.',
  qr_not_genuine: 'Warning: the QR looks like an Aadhaar QR but is NOT signed by UIDAI. The card may be forged.',
  details_mismatch: 'The QR is genuine, but some details differ from the form or the other side of the card.',
  no_photo_in_qr: 'The QR is genuine but has no photo, so an admin must compare the card.',
  photo_not_confirmed: 'The QR is genuine, but the staff member did not confirm the photo.',
  // Checks made before decision 0022.
  qr_signature_check_not_available: 'Secure QR found. An admin compared the card.',
};
/** What reading the card showed, for the agent. */
const QR_NOTE: Record<string, string> = {
  none: 'No secure QR was found. Use a sharp, flat photo of the back with the whole QR, or the e-Aadhaar PDF. If you continue, an admin checks this person.',
  unreadable: 'The QR could not be read fully. Take a closer, sharper photo of it, or continue and an admin checks this person.',
  old_format: 'This card has the old QR, which cannot be checked. Use the e-Aadhaar PDF, or continue and an admin checks this person.',
  not_aadhaar: 'The QR on this card is not an Aadhaar QR. If you continue, an admin checks this person.',
  not_genuine: 'Stop and check: this QR is NOT signed by UIDAI. The card may be forged. If you continue, an admin checks this person.',
  off: 'The QR check is switched off. An admin checks this person.',
};
const FIELD_NAME: Record<string, string> = { full_name: 'name', date_of_birth: 'date of birth', gender: 'gender', aadhaar_last4: 'last four digits of the number' };
const addressLine = (a: Partial<Record<string, string | null>> | null) => (a ? [a.door_number, a.street, a.area, a.landmark, a.village !== a.city ? a.village : null, a.city, a.district !== a.city ? a.district : null, a.state, a.pin_code].filter(Boolean).join(', ') : '');
const relativeLine = (w: { father_name?: string | null; spouse_name?: string | null }) => [w.father_name && `Father: ${w.father_name}`, w.spouse_name && `Husband / wife: ${w.spouse_name}`].filter(Boolean).join(' · ') || null;

// ---------- List ----------

export function WalkInsPage() {
  const { session, can } = useSession();
  const ownOnly = session?.sees_all === false;
  const [params, setParams] = useSearchParams();
  // Always a tab with people in it, if there are any (F-13). The others say how many they hold.
  const tab = params.get('status') ?? 'all';
  const q = params.get('q') ?? '';
  const list = useLoad(() => api<{ data: Row[]; counts: Record<string, number> }>('GET', `/walk-ins?limit=100${tab !== 'all' ? `&status=${tab}` : ''}${q ? `&q=${encodeURIComponent(q)}` : ''}`), [tab, q]);
  const counts = list.data?.counts ?? {};
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  return (
    <>
      <PageHeader
        title={ownOnly ? 'My walk-ins' : 'Verification'}
        crumbs={['Verification']}
        actions={can('verification.initiate') ? <Link to="/verification/new"><Button variant="primary">+ New walk-in</Button></Link> : undefined}
      >
        A person’s Aadhaar is checked here first. Only then can they be registered as a customer.
      </PageHeader>
      <div role="tablist" aria-label="Walk-in status" className="mb-3 flex gap-1 overflow-x-auto">
        {TABS.map((t) => (
          <button key={t.key} role="tab" aria-selected={t.key === tab} onClick={() => setParams({ status: t.key })} className={cx('min-h-11 shrink-0 rounded-[var(--radius-control)] border px-3 text-sm', t.key === tab ? 'border-primary bg-primary text-white' : 'border-line')}>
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
            { key: 'status', label: 'Status', render: (r) => <WalkInStatus shown={r.shown} /> },
            { key: 'center', label: 'Center', render: (r) => r.center_name },
            ...(ownOnly ? [] : [{ key: 'by', label: 'Recorded by', render: (r: Row) => r.created_by_name }]),
            { key: 'created', label: 'Recorded', render: (r) => fmtDateTime(r.created_at) },
          ]}
        />
      )}
    </>
  );
}

// ---------- New walk-in ----------

type Addr = { door_number: string; street: string; area: string; village: string; city: string; district: string; state: string; pin_code: string; landmark: string };
interface GenuineQr { status: 'genuine'; is_test: boolean; aadhaar_masked: string; made_on: string | null; photo: string | null }
interface ReadResult { full_name?: string; date_of_birth?: string; gender?: string; father_name?: string; spouse_name?: string; address?: Partial<Addr>; fields_read: string[]; qr: GenuineQr | { status: string } }
const isGenuine = (q: ReadResult['qr']): q is GenuineQr => q.status === 'genuine';
/** The most useful thing to tell the agent when no side is genuine. */
const QR_ORDER = ['not_genuine', 'old_format', 'unreadable', 'not_aadhaar', 'none', 'off'];
const BLANK = { full_name: '', date_of_birth: '', gender: '', father_name: '', spouse_name: '' };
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
 * New walk-in: reading the Aadhaar (consent first) fills everything the card holds. Only what is not
 * on the card is typed. Saving creates the walk-in, uploads the same files, which the server masks,
 * and sends them for checking.
 */
export function WalkInNewPage() {
  const navigate = useNavigate();
  const branches = useLoad(loadOpenBranches);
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
  const [qr, setQr] = useState<GenuineQr | null>(null);
  const [qrNote, setQrNote] = useState<string | null>(null);
  const [photoMatches, setPhotoMatches] = useState(false);
  /** Fields the genuine QR did not hold; the agent types these. */
  const [gaps, setGaps] = useState<string[]>([]);
  const [f, setF] = useState({ ...BLANK, primary_mobile: '', branch_id: '', center_id: '' });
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
  const complete = mode === 'pdf' ? Boolean(pdf) : Boolean(front && back);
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
      const results: ReadResult[] = [];
      for (const c of chosen) results.push((await rawSend<{ data: ReadResult }>('POST', `/api/v1/walk-ins/read-aadhaar?part=${c.part}`, c.file, { 'X-Aadhaar-Consent': 'given', ...pwHeader() })).data);
      const genuine = results.find((x) => isGenuine(x.qr));
      // A genuine QR replaces everything. Otherwise the first side to read a field wins and nothing
      // the agent typed is overwritten, unless it came from an earlier card's QR.
      let person = genuine || qr ? BLANK : { full_name: f.full_name, date_of_birth: f.date_of_birth, gender: f.gender, father_name: f.father_name, spouse_name: f.spouse_name };
      let nextAddr: Addr = genuine || qr ? EMPTY_ADDR : addr;
      for (const d of genuine ? [genuine] : results) {
        for (const k of Object.keys(BLANK) as (keyof typeof BLANK)[]) if (d[k] && !person[k]) person = { ...person, [k]: d[k] };
        for (const [k, v] of Object.entries(d.address ?? {})) if (v && !nextAddr[k as keyof Addr]) nextAddr = { ...nextAddr, [k]: v };
      }
      setF((x) => ({ ...x, ...person }));
      setAddr(nextAddr);
      setPhotoMatches(false);
      setQr(genuine && isGenuine(genuine.qr) ? genuine.qr : null);
      setGaps(genuine ? [...(['full_name', 'date_of_birth', 'gender'] as const).filter((k) => !person[k]), ...(['city', 'state', 'pin_code'] as const).filter((k) => !nextAddr[k])] : []);
      setQrNote(genuine ? null : QR_NOTE[QR_ORDER.find((o) => results.some((x) => x.qr.status === o)) ?? 'none'] ?? null);
      setRead(results.flatMap((x) => x.fields_read));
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
        ...(f.father_name.trim() ? { father_name: f.father_name.trim() } : {}),
        ...(f.spouse_name.trim() ? { spouse_name: f.spouse_name.trim() } : {}),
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
    // Both sides (or the PDF) are in: send them for checking now, so there is no extra button to press.
    let checkError: string | null = null;
    if (!uploadError && complete) {
      try {
        await api('POST', `/walk-ins/${id}/aadhaar/submit`, { photo_matches: Boolean(qr) && photoMatches });
      } catch (err) {
        checkError = toApiError(err).message;
      }
    }
    navigate(`/verification/${id}`, { state: uploadError || checkError ? { uploadError, checkError } : undefined });
  };

  if (branches.error) return <ErrorState error={branches.error} onRetry={branches.reload} />;
  if (notices.error) return <ErrorState error={notices.error} onRetry={notices.reload} />;
  const fe = fieldErrors(error);
  const gap = (k: string) => !qr || gaps.includes(k);
  const missing = read && !qr ? ['full_name', 'date_of_birth', 'gender', 'address.street', 'address.city', 'address.pin_code', 'address.state'].filter((k) => !read.includes(k)) : [];

  if (step === 'aadhaar') {
    return (
      <>
        <PageHeader title="New walk-in" crumbs={['Verification', 'New walk-in']}>Read the Aadhaar and the details are filled in for you.</PageHeader>
        <FlowSteps at={1} />
        <Card className="max-w-2xl space-y-3">
          <div className="rounded-card border border-warning/40 bg-warning/10 p-3 text-sm">
            <p className="font-semibold">Consent</p>
            <p className="mt-1">The approved notice text is not confirmed yet. Read the printed notices to the person. Versions: Aadhaar <span className="font-mono">{notices.data?.aadhaar_verification ?? '…'}</span>, loan <span className="font-mono">{notices.data?.loan_processing ?? '…'}</span></p>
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
            <Button onClick={() => { if (!needConsent()) { setError(null); setRead(null); if (qr) { setF((x) => ({ ...x, ...BLANK })); setAddr(EMPTY_ADDR); } setQr(null); setQrNote(null); setGaps([]); setPhotoMatches(false); setStep('details'); } }}>Type the details instead</Button>
          </div>
        </Card>
      </>
    );
  }

  return (
    <>
      <PageHeader title="New walk-in" crumbs={['Verification', 'New walk-in']}>{qr ? 'The details below are signed by UIDAI. Type only what is missing.' : 'Check every field against the card and correct anything wrong.'}</PageHeader>
      <FlowSteps at={1} />
      <Card className="max-w-3xl">
        <form onSubmit={(e) => void submit(e)} className="space-y-3">
          {qrNote && <p role="alert" className={cx('rounded-card border p-3 text-sm', qrNote === QR_NOTE.not_genuine ? 'border-danger/40 bg-danger/10' : 'border-warning/40 bg-warning/10')}>{qrNote}</p>}
          {qr && (
            <>
              <AadhaarCard
                photo={qr.photo ? <img src={qr.photo} alt="Photo from the Aadhaar QR" /> : <span className="flex items-center justify-center bg-primary-soft p-1 text-center text-xs text-muted">No photo in this QR</span>}
                name={f.full_name} masked={qr.aadhaar_masked} dob={f.date_of_birth || null} gender={f.gender || null} relative={relativeLine(f)} address={addressLine(addr)} madeOn={fmtDate(qr.made_on)} isTest={qr.is_test}
              />
              <div className="rounded-card border border-warning/40 bg-warning/10 p-3 text-sm">
                <p className="font-semibold">Check before you continue</p>
                <ul className="mt-1 list-disc space-y-0.5 pl-5">
                  <li>A genuine QR proves the card is real, not that this person owns it. Compare the photo with the person.</li>
                  <li>Ask whether the address has changed since the QR was made.</li>
                </ul>
                {qr.photo && <label className="mt-2 flex min-h-11 items-center gap-2 font-medium"><input type="checkbox" className="size-5" checked={photoMatches} onChange={(e) => setPhotoMatches(e.target.checked)} /> The photo matches this person</label>}
                {!photoMatches && <p className="text-muted">{qr.photo ? 'Not ticked: an admin checks this person before registration.' : 'No photo to compare: an admin checks this person before registration.'}</p>}
              </div>
            </>
          )}
          {read && !qr && (
            <div className={cx('rounded-card border p-3 text-sm', missing.length ? 'border-warning/40 bg-warning/10' : 'border-success/40 bg-success/10')} role="status">
              {read.length ? `Read from the Aadhaar: ${counted(read.length, 'field')}. Check each one.` : 'Nothing could be read from the Aadhaar. Type the details.'}
              {missing.length > 0 && <> Not read, please type: {missing.map((k) => READ_LABEL[k] ?? k).join(', ')}.</>}
            </div>
          )}
          {gap('full_name') && <Field label="Full name (as on Aadhaar)" required error={fe.full_name}><Input value={f.full_name} onChange={set('full_name')} autoComplete="off" /></Field>}
          <div className="grid gap-3 empty:hidden md:grid-cols-2">
            {gap('date_of_birth') && <Field label="Date of birth" required error={fe.date_of_birth}><Input type="date" value={f.date_of_birth} onChange={set('date_of_birth')} /></Field>}
            {gap('gender') && <Field label="Gender" error={fe.gender}>
              <Select value={f.gender} onChange={set('gender')}>
                <option value="">Not given</option>
                <option value="female">Female</option>
                <option value="male">Male</option>
                <option value="other">Other</option>
                <option value="undisclosed">Prefers not to say</option>
              </Select>
            </Field>}
            {!qr && <Field label="Father’s name" error={fe.father_name}><Input value={f.father_name} onChange={set('father_name')} autoComplete="off" /></Field>}
            {!qr && <Field label="Husband’s / wife’s name" error={fe.spouse_name}><Input value={f.spouse_name} onChange={set('spouse_name')} autoComplete="off" /></Field>}
          </div>
          {ADDR_FIELDS.some((a) => gap(a.key)) && <fieldset className="space-y-3">
            <legend className="mb-1 text-sm font-semibold">Address (as on Aadhaar)</legend>
            <div className="grid gap-3 md:grid-cols-2">
              {ADDR_FIELDS.filter((a) => gap(a.key)).map((a) => (
                <Field key={a.key} label={a.label} error={fe[`address.${a.key}`]}>
                  <Input value={addr[a.key]} onChange={setA(a.key)} autoComplete="off" {...(a.key === 'pin_code' ? { inputMode: 'numeric' as const, maxLength: 6 } : {})} />
                </Field>
              ))}
            </div>
          </fieldset>}
          <Field label="Mobile" required error={fe.primary_mobile}><Input inputMode="numeric" maxLength={10} value={f.primary_mobile} onChange={set('primary_mobile')} /></Field>
          <div className="grid gap-3 md:grid-cols-2">
            <Field label="Branch" required error={fe.branch_id}>
              <Select value={f.branch_id} onChange={set('branch_id')}>{(branches.data ?? []).map((b) => <option key={b.id} value={b.id}>{b.code} · {b.name}</option>)}</Select>
            </Field>
            <Field label="Center" required error={fe.center_id}>
              <Select value={f.center_id} onChange={set('center_id')}>{(centers.data ?? []).map((c) => <option key={c.id} value={c.id}>{c.code} · {c.name}</option>)}</Select>
            </Field>
          </div>
          {qr && mode === 'photos' && !complete && (
            <div className="rounded-card border border-line p-3">
              <p className="mb-2 text-sm">Both sides of the card are kept, with the number masked. Add the {front ? 'back' : 'front'} photo.</p>
              <Field label={front ? 'Back photo' : 'Front photo'}><Input type="file" accept="image/jpeg,image/png" onChange={(e) => (front ? setBack : setFront)(e.target.files?.[0] ?? null)} /></Field>
            </div>
          )}
          <FormError error={error} />
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" type="submit" busy={busy}>{complete ? 'Continue' : files().length ? 'Save and add the other side' : 'Save and add Aadhaar'}</Button>
            <Button type="button" onClick={() => { setError(null); setStep('aadhaar'); }}>Back</Button>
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
          <button type="button" key={m} role="radio" aria-checked={mode === m} onClick={() => setMode(m)} className={cx('min-h-11 rounded-[var(--radius-control)] border px-3 text-sm', mode === m ? 'border-primary bg-primary text-white' : 'border-line')}>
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

/** Step 2: the PAN and the optional credit score. Neither blocks registration. */
function PanAndCredit({ w, onDone }: { w: Detail; onDone: () => Promise<void> }) {
  const { can } = useSession();
  const notices = useLoad(() => api<{ data: Record<string, string> }>('GET', '/consents/notices').then((r) => r.data));
  const [edit, setEdit] = useState(!w.pan_masked);
  const [pan, setPan] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const fe = fieldErrors(error);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const file_id = file ? await uploadFile(file, file.name, 'identity') : undefined;
      await api('PUT', `/walk-ins/${w.id}/pan`, { pan_number: pan.trim().toUpperCase(), ...(file_id ? { file_id } : {}) });
      setPan('');
      setFile(null);
      setEdit(false);
      await onDone();
    } catch (err) {
      setError(toApiError(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card>
      <h2 className="mb-2 font-semibold">PAN and credit score</h2>
      {w.pan_masked && (
        <p className="text-sm"><span className="text-success">✓</span> PAN <span className="font-mono">{w.pan_masked}</span> · {w.pan_file_id ? 'card saved' : 'no card photo'} {!edit && can('verification.initiate') && <button type="button" className="ml-2 min-h-11 text-primary underline" onClick={() => setEdit(true)}>Change</button>}</p>
      )}
      {edit && can('verification.initiate') && (
        <form onSubmit={(e) => void save(e)} noValidate className="space-y-3">
          <div className="grid gap-3 md:grid-cols-2">
            <Field label="PAN" error={fe.pan_number} hint="For example ABCDE1234F"><Input value={pan} maxLength={10} autoComplete="off" onChange={(e) => setPan(e.target.value.toUpperCase())} /></Field>
            <Field label="PAN card photo (optional)" error={fe.file_id}><Input type="file" accept="image/jpeg,image/png,application/pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></Field>
          </div>
          <FormError error={error} />
          <Button type="submit" busy={busy} disabled={!pan.trim()}>Save PAN</Button>
        </form>
      )}
      <div className="mt-4 border-t border-line pt-4">
        {notices.error ? <ErrorState error={notices.error} onRetry={notices.reload} /> : <CreditScore path={`/walk-ins/${w.id}/credit-report/pull`} credit={w.credit} hasPan={Boolean(w.pan_masked)} noticeVersion={notices.data?.credit_bureau} onDone={onDone} />}
      </div>
    </Card>
  );
}

export function WalkInDetailPage() {
  const { uploadError, checkError } = (useLocation().state as { uploadError?: string | null; checkError?: string | null } | null) ?? {};
  const { id } = useParams();
  const { can } = useSession();
  const navigate = useNavigate();
  const d = useLoad(() => api<{ data: Detail }>('GET', `/walk-ins/${id}`).then((r) => r.data), [id]);
  const [remarks, setRemarks] = useState('');
  const [last4, setLast4] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [dupWarning, setDupWarning] = useState(false);
  const [photoMatches, setPhotoMatches] = useState(false);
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
  const genuine = w.documents.find((x) => x.qr_status === 'genuine');
  const photoFile = w.documents.find((x) => x.photo_file_id)?.photo_file_id;
  const mismatch = (w.attempts.find((a) => Array.isArray(a.result_summary.mismatch))?.result_summary.mismatch as string[] | undefined) ?? [];
  const step = w.status === 'converted' ? 3 : w.status === 'verified' ? (w.pan_masked ? 3 : 2) : 1;
  const reason = w.attempts.find((a) => typeof a.result_summary.reason === 'string')?.result_summary.reason as string | undefined;
  const fe = fieldErrors(error);
  const canUpload = ['new', 'rejected'].includes(w.status) && can('document.upload');
  return (
    <>
      <PageHeader title={w.full_name} crumbs={['Verification', w.walk_in_code]}>
        <WalkInStatus shown={w.shown} /> {mock && <DummyLabel />}
      </PageHeader>
      <FlowSteps at={step} />
      {uploadError && <p role="alert" className="mb-3 rounded-card border border-danger/40 bg-danger/10 p-3 text-sm">The walk-in was saved, but the Aadhaar upload failed ({uploadError}). Upload it again below.</p>}
      {checkError && <p role="alert" className="mb-3 rounded-card border border-danger/40 bg-danger/10 p-3 text-sm">The Aadhaar was uploaded but could not be sent for checking: {checkError}. Press “Verify Aadhaar” below.</p>}
      {w.status === 'verified' && (
        w.shown === 'checked_by_hand'
          ? <p role="status" className="mb-3 rounded-card border border-primary/40 bg-primary-soft p-3 text-sm font-medium">Checked by hand. {w.verification?.reviewed_by_name ?? 'The Admin'} looked at the card and accepted it.</p>
          : w.shown === 'not_checked'
            ? <p role="status" className="mb-3 rounded-card border border-danger/40 bg-danger/10 p-3 text-sm font-medium">Not checked. This card is signed with the DUMMY test key, so UIDAI did not confirm anything. It works for testing only.</p>
            : <p role="status" className="mb-3 rounded-card border border-success/40 bg-success/10 p-3 text-sm font-medium text-success">✓ Aadhaar verified</p>
      )}
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
        <Card>
          <h2 className="mb-2 font-semibold">Aadhaar</h2>
          {genuine ? (
            <AadhaarCard
              photo={photoFile ? <StoredPhoto fileId={photoFile} purpose="Walk-in Aadhaar check" alt="Photo from the Aadhaar QR" /> : <span className="flex items-center justify-center bg-primary-soft p-1 text-center text-xs text-muted">No photo in this QR</span>}
              name={w.full_name} masked={w.aadhaar_masked} dob={w.date_of_birth} gender={w.gender} relative={relativeLine(w)} address={addressLine(w.address)} madeOn={fmtDate(genuine.qr_made_on)} isTest={genuine.qr_is_test}
            />
          ) : (
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
              <dt className="text-muted">Name</dt><dd>{w.full_name}</dd>
              <dt className="text-muted">Date of birth</dt><dd>{w.date_of_birth}</dd>
              <dt className="text-muted">Gender</dt><dd className="capitalize">{w.gender ?? '—'}</dd>
              {relativeLine(w) && <><dt className="text-muted">Relative</dt><dd>{relativeLine(w)}</dd></>}
              <dt className="text-muted">Address</dt><dd>{addressLine(w.address) || '—'}</dd>
              <dt className="text-muted">Aadhaar</dt><dd className="font-mono">{w.aadhaar_masked ?? 'Not read yet'}</dd>
            </dl>
          )}
          <p className="mt-3 text-sm text-muted">Mobile {w.primary_mobile} · {w.branch_name} · {w.center_name}<br />Recorded by {w.created_by_name}, {fmtDateTime(w.created_at)}</p>
          {w.verification && reason && <p className={cx('mt-3 text-sm', reason === 'qr_not_genuine' && 'font-medium text-danger')}>{REASON[reason === 'qr_genuine' && mock ? 'dummy' : reason] ?? reason}{mismatch.length > 0 && <> Different: <b>{mismatch.map((m) => FIELD_NAME[m] ?? m).join(', ')}</b>.</>}</p>}
          {w.verification?.review_remarks && <p className="mt-1 text-sm">Admin remarks: {w.verification.review_remarks} ({w.verification.reviewed_by_name}, {fmtDateTime(w.verification.reviewed_at)})</p>}
          <details className="mt-4" open={w.status === 'in_review'}>
            <summary className="min-h-11 cursor-pointer py-2 text-sm font-medium text-primary">Card images (masked)</summary>
            <div className="mt-2 space-y-3">
              {w.documents.map((doc) => <MaskedImage key={doc.id} doc={doc} />)}
              {w.documents.length === 0 && <p className="text-sm text-muted">Nothing uploaded yet.</p>}
            </div>
          </details>
        </Card>
        {w.status !== 'converted' && w.status !== 'rejected' && <PanAndCredit w={w} onDone={d.reload} />}
      </div>

      {canUpload && (
        <Card className="mt-4">
          <h2 className="mb-2 font-semibold">{w.status === 'rejected' ? 'Upload the Aadhaar again' : 'Upload the Aadhaar'}</h2>
          <AadhaarUpload id={w.id} onDone={d.reload} />
          {w.ready_to_submit && can('verification.initiate') && (
            <div className="mt-4 border-t border-line pt-4">
              <FormError error={error} />
              {photoFile && <label className="mb-2 flex min-h-11 items-center gap-2 text-sm font-medium"><input type="checkbox" className="size-5" checked={photoMatches} onChange={(e) => setPhotoMatches(e.target.checked)} /> The photo matches this person (if not ticked, an admin checks)</label>}
              <Button variant="primary" busy={busy} onClick={() => void run(() => api('POST', `/walk-ins/${w.id}/aadhaar/submit`, { photo_matches: photoMatches }))}>Verify Aadhaar</Button>
            </div>
          )}
        </Card>
      )}

      {w.status === 'in_review' && can('verification.review') && (
        <Card className="mt-4">
          <h2 className="mb-2 font-semibold">Check the card by hand</h2>
          <p className="mb-3 text-sm">Compare the name, date of birth and photo on the masked card with the details above.</p>
          <form onSubmit={(e) => e.preventDefault()} className="space-y-3">
            {!genuine && (
              <Field label="Last four digits on the card" required={!w.aadhaar_masked} error={fe.aadhaar_last4} hint={w.aadhaar_masked ? `The reader found ${w.aadhaar_masked}. Type them only if that is wrong.` : 'The reader could not find them. Never type the full number.'}>
                <Input inputMode="numeric" maxLength={4} autoComplete="off" value={last4} onChange={(e) => setLast4(e.target.value.replace(/\D/g, ''))} />
              </Field>
            )}
            <Field label="Remarks" required error={fe.remarks} hint="Never type a full Aadhaar number.">
              <Input value={remarks} onChange={(e) => setRemarks(e.target.value)} />
            </Field>
            <FormError error={error} />
            <div className="flex flex-col gap-2 md:flex-row">
              <Button variant="primary" busy={busy} onClick={() => void run(() => api('POST', `/walk-ins/${w.id}/aadhaar/review`, { decision: 'accept', remarks, ...(last4 ? { aadhaar_last4: last4 } : {}) }))}>Accept</Button>
              <Button variant="danger" busy={busy} onClick={() => void run(() => api('POST', `/walk-ins/${w.id}/aadhaar/review`, { decision: 'reject', remarks }))}>Reject</Button>
            </div>
          </form>
        </Card>
      )}
      {w.status === 'in_review' && !can('verification.review') && <p className="mt-4 text-sm text-muted">Waiting for the Admin to look at the card and accept it.</p>}

      {w.status === 'verified' && can('customer.write') && (
        <Card className="mt-4">
          <h2 className="mb-2 font-semibold">Register</h2>
          <p className="mb-3 text-sm">Everything above is filled in on the customer’s record. {!w.pan_masked && 'The PAN can also be added later.'}</p>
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
