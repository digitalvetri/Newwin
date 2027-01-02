import { SECOND_ID_NAMES, type SecondIdType } from '@newwin/contracts';
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { api, ApiError, rawPut, rawSend } from '../api';
import { AadhaarCard, addressLine, ageOf, DummyQr, FlowSteps, NoPhoto, StoredPhoto, type Address } from '../components/aadhaar-card';
import { RepayChecks, RepayResult, type Checks } from '../components/checks';
import { rupees, toApiError } from '../components/loan-ui';
import { Mobile } from '../components/mobile';
import { QrScan } from '../components/qr-scan';
import { BranchPick } from '../components/branch-pick';
import { Button, Card, cx, DataTable, EmptyState, ErrorState, Field, fieldErrors, fmtDate, fmtDateTime, FormError, Input, last4Of, mobileOf, intoRow, PageHeader, Select, Skeleton, StatusBadge, useLoad } from '../components/ui';
import { ViewFile } from '../components/view-file';
import { useSession } from '../session';
import { loadOpenBranches } from './organization';

/**
 * Verification (C-04, C-05): the Aadhaar first, then the checks that can be left out, then
 * registration. A genuine UIDAI QR with the photo confirmed settles the Aadhaar at once; anything
 * else goes to the Admin and never shows as verified.
 */

type Missing = 'card' | 'front' | 'back' | null;
interface Row { missing: Missing; id: string; walk_in_code: string; full_name: string; primary_mobile: string; status: string; shown: string; aadhaar_masked: string | null; customer_id: string | null; customer_code: string | null; created_at: string; branch_name: string; created_by_name: string }
interface Doc { id: string; document_type: string; file_id: string | null; qr_found: boolean; qr_status: string | null; qr_is_test: boolean; qr_made_on: string | null; photo_file_id: string | null; uploaded_at: string; scan_status: string | null }
interface Detail extends Checks {
  id: string; walk_in_code: string; full_name: string; date_of_birth: string; gender: string | null; primary_mobile: string; status: string; shown: string;
  aadhaar_masked: string | null; branch_name: string; created_by_name: string; cannot_review: string | null; added_by_me: boolean; missing: Missing; created_at: string; id_types: SecondIdType[]; aadhaar_fields: string[]; mobile_matches_aadhaar: boolean | null;
  customer_id: string | null; customer_code: string | null; ready_to_submit: boolean; documents: Doc[]; consents: string[];
  address: Address | null; father_name: string | null; spouse_name: string | null;
  verification: { id: string; status: string; method: string | null; review_remarks: string | null; reviewed_at: string | null; reviewed_by_name: string | null } | null;
  attempts: { attempt_no: number; provider: string; is_mock: boolean; outcome: string; result_summary: Record<string, unknown>; completed_at: string }[];
}

const TONE: Record<string, 'grey' | 'blue' | 'green' | 'amber' | 'red'> = { new: 'amber', in_review: 'blue', verified: 'green', checked_by_hand: 'green', not_checked: 'red', rejected: 'red', converted: 'grey' };
const LABEL: Record<string, string> = { in_review: 'Admin must check', verified: 'Aadhaar verified – ready', checked_by_hand: 'Checked by hand – ready', not_checked: 'Not checked (DUMMY card)', rejected: 'Refused', converted: 'Customer' };
/** `shown` comes from the server: "Checked by hand" when the Admin looked at the card, never "verified" (R-01). */
const WalkInStatus = ({ shown, missing }: { shown: string; missing: Missing }) => <StatusBadge status={shown === 'new' ? MISSING[missing ?? 'nothing'].label : LABEL[shown] ?? shown} tone={TONE[shown]} />;
/** A card that was not sent for checking: what is missing, and what to do. */
const MISSING: Record<'card' | 'front' | 'back' | 'nothing', { label: string; button: string; todo: string }> = {
  card: { label: 'Aadhaar not uploaded', button: 'Upload Aadhaar', todo: 'Upload the front and back photos or the e-Aadhaar PDF, then press “Check the Aadhaar”.' },
  front: { label: 'Front photo missing', button: 'Upload front', todo: 'Upload the front photo, then press “Check the Aadhaar”.' },
  back: { label: 'Back photo missing', button: 'Upload back', todo: 'Upload the back photo, then press “Check the Aadhaar”.' },
  nothing: { label: 'Not sent for checking', button: 'Check now', todo: 'The card is uploaded. Press “Check the Aadhaar” below.' },
};
const TABS: { key: string; label: string }[] = [
  { key: 'all', label: 'All open' },
  { key: 'new', label: 'Not finished' },
  { key: 'in_review', label: 'For the Admin' },
  { key: 'verified', label: 'Ready to register' },
  { key: 'rejected', label: 'Refused' },
  { key: 'converted', label: 'Registered' },
];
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
const FIELD_NAME: Record<string, string> = { full_name: 'name', date_of_birth: 'date of birth', gender: 'gender', aadhaar_last4: 'last four digits of the number' };

// ---------- List ----------

export function WalkInsPage() {
  const { session, can } = useSession();
  const ownOnly = session?.sees_all === false;
  const [params, setParams] = useSearchParams();
  const tab = params.get('status') ?? 'all';
  const q = params.get('q') ?? '';
  const branch = params.get('branch_id') ?? '';
  const query = new URLSearchParams({ limit: '100', ...(tab !== 'all' ? { status: tab } : {}), ...(q ? { q } : {}), ...(branch ? { branch_id: branch } : {}) }).toString();
  const list = useLoad(() => api<{ data: Row[]; counts: Record<string, number> }>('GET', `/walk-ins?${query}`), [query]);
  const here: Record<string, string> = branch ? { branch_id: branch } : {};
  const counts = list.data?.counts ?? {};
  const upload = can('verification.initiate') && can('document.upload');
  /** The one button of a row: the next thing to do. */
  const next = (r: Row): [string, string] => r.status === 'new' && upload ? [MISSING[r.missing ?? 'nothing'].button, '#upload'] : r.status === 'rejected' && upload ? ['Upload again', '#upload'] : r.status === 'verified' && can('customer.write') ? ['Register', '?step=register'] : ['Open', ''];
  const open = Object.entries(counts).reduce((a, [k, n]) => (k === 'converted' ? a : a + n), 0);
  return (
    <>
      <PageHeader title={ownOnly ? 'My walk-ins' : 'Verification'} crumbs={['Verification']} actions={can('verification.initiate') ? <Link to="/verification/new"><Button variant="primary">+ New walk-in</Button></Link> : undefined}>
        A person’s Aadhaar is checked here first. Only then can they be registered as a customer.
      </PageHeader>
      <div role="tablist" aria-label="Walk-in status" className="nw-tabs mb-4 overflow-x-auto">
        {TABS.map((t) => (
          <button key={t.key} role="tab" aria-selected={t.key === tab} ref={t.key === tab ? intoRow : undefined} onClick={() => setParams({ status: t.key, ...here })} className="nw-tab">
            {t.label} <span className="opacity-75">({t.key === 'all' ? open : counts[t.key] ?? 0})</span>
          </button>
        ))}
      </div>
      <form className="mb-3 flex max-w-xl gap-2" onSubmit={(e) => { e.preventDefault(); const v = new FormData(e.currentTarget).get('q'); setParams({ status: tab, ...here, ...(v ? { q: String(v).trim() } : {}) }); }}>
        <Input key={q} name="q" defaultValue={q} placeholder="Name, mobile or walk-in number" aria-label="Search walk-ins" />
        <Button type="submit">Search</Button>
      </form>
      {!ownOnly && <div className="mb-3"><BranchPick /></div>}
      {list.loading && !list.data ? <Skeleton /> : list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : (
        <DataTable
          rows={list.data?.data ?? []}
          rowKey={(r) => r.id}
          empty={<EmptyState title="Nobody here">{q ? 'Try a part of the name or the mobile.' : tab === 'all' && can('verification.initiate') ? 'Press “New walk-in” when a person comes in.' : tab === 'all' ? 'People who came in and are not registered yet show here.' : 'Nobody is at this step now.'}</EmptyState>}
          columns={[
            { key: 'name', label: 'Name', render: (r) => <Link className="font-medium text-primary underline" to={`/verification/${r.id}`}>{r.full_name}</Link> },
            { key: 'code', label: 'Walk-in', render: (r) => <span className="font-mono text-xs">{r.walk_in_code}</span> },
            { key: 'mobile', label: 'Mobile', render: (r) => <Mobile n={r.primary_mobile} /> },
            { key: 'aadhaar', label: 'Aadhaar', render: (r) => <span className="whitespace-nowrap font-mono text-xs">{r.aadhaar_masked ?? '—'}</span> },
            { key: 'branch', label: 'Branch', render: (r) => r.branch_name },
            ...(ownOnly ? [] : [{ key: 'by', label: 'Added by', render: (r: Row) => r.created_by_name }]),
            { key: 'created', label: 'Added', render: (r) => fmtDateTime(r.created_at) },
            { key: 'status', label: 'Status', render: (r) => (r.customer_id ? <Link className="font-mono text-sm text-primary underline" to={`/customers/${r.customer_id}`}>{r.customer_code}</Link> : (
              <div className="flex flex-col items-start gap-1">
                <WalkInStatus shown={r.shown} missing={r.missing} />
                <Link aria-label={`${next(r)[0]}: ${r.full_name}, ${r.walk_in_code}`} className="inline-flex min-h-[44px] items-center whitespace-nowrap px-2.5 text-sm font-semibold text-primary underline" to={`/verification/${r.id}${next(r)[1]}`}>{next(r)[0]}</Link>
              </div>
            )) },
          ]}
        />
      )}
    </>
  );
}

// ---------- New walk-in ----------

type Addr = Record<'door_number' | 'street' | 'area' | 'village' | 'city' | 'district' | 'state' | 'pin_code' | 'landmark', string>;
interface GenuineQr { status: 'genuine'; is_test: boolean; aadhaar_masked: string; made_on: string | null; photo: string | null; mobile_check: string | null }
interface ReadResult { full_name?: string; date_of_birth?: string; gender?: string; father_name?: string; spouse_name?: string; address?: Partial<Addr>; fields_read: string[]; possible_customer: { id: string | null; customer_code: string | null } | null; qr: GenuineQr | { status: string } }
const isGenuine = (q: ReadResult['qr']): q is GenuineQr => q.status === 'genuine';
/** Why the QR could not settle it, and what helps. */
const QR_NOTE: Record<string, string> = {
  none: 'No secure QR was found in this photo. The card may be old, or the photo blurred or cut off.',
  unreadable: 'The QR could not be read fully. The card may be torn, or the photo not sharp enough.',
  old_format: 'This card has the old QR, which UIDAI did not sign, so it cannot be checked. The e-Aadhaar PDF works.',
  not_aadhaar: 'The QR in this photo is not from an Aadhaar.',
  off: 'The QR check is switched off.',
};
const PERSON = { full_name: '', date_of_birth: '', gender: '', father_name: '', spouse_name: '' };
const EMPTY_ADDR: Addr = { door_number: '', street: '', area: '', village: '', city: '', district: '', state: '', pin_code: '', landmark: '' };
const ADDR_FIELDS: { key: keyof Addr; label: string }[] = [
  { key: 'door_number', label: 'Door number' }, { key: 'street', label: 'Street' }, { key: 'area', label: 'Area' }, { key: 'village', label: 'Village' }, { key: 'city', label: 'City or town' },
  { key: 'district', label: 'District' }, { key: 'state', label: 'State' }, { key: 'pin_code', label: 'PIN code' }, { key: 'landmark', label: 'Landmark' },
];
type Side = 'front' | 'back';
interface Files { front?: File; back?: File; pdf?: File; password: string }

/** Scan the QR or upload one photo, and everything on the card fills in (C-04). */
export function WalkInNewPage() {
  const navigate = useNavigate();
  const branches = useLoad(loadOpenBranches);
  const notices = useLoad(() => api<{ data: Record<string, string> }>('GET', '/consents/notices').then((r) => r.data));
  const [agreed, setAgreed] = useState(false);
  const [loanAgreed, setLoanAgreed] = useState(false);
  const [language, setLanguage] = useState<'ta' | 'en'>('ta');
  const [scanning, setScanning] = useState(false);
  const [mode, setMode] = useState<'start' | 'form'>('start');
  const [scanned, setScanned] = useState<string | null>(null);
  const [files, setFiles] = useState<Files>({ password: '' });
  const [askPassword, setAskPassword] = useState(false);
  const [qr, setQr] = useState<GenuineQr | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [read, setRead] = useState<string[]>([]);
  const [possible, setPossible] = useState<ReadResult['possible_customer']>(null);
  const [photoMatches, setPhotoMatches] = useState(false);
  const [f, setF] = useState(PERSON);
  const [mobile, setMobile] = useState('');
  const [mobileOk, setMobileOk] = useState<boolean | null>(null);
  const [branch, setBranch] = useState('');
  const [addr, setAddr] = useState(EMPTY_ADDR);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const upload = useRef<HTMLInputElement>(null);
  const consentBox = useRef<HTMLInputElement>(null);

  useEffect(() => { if (branches.data?.length === 1) setBranch(branches.data[0]!.id); }, [branches.data]);
  // "Matches Aadhaar" while the number is typed: the QR holds a code of the mobile, never the number.
  const check = qr?.mobile_check ?? null;
  useEffect(() => {
    setMobileOk(null);
    if (!check || !/^[6-9]\d{9}$/.test(mobile)) return;
    let live = true;
    api<{ data: { matches: boolean } }>('POST', '/walk-ins/mobile-match', { check, mobile }).then((r) => { if (live) setMobileOk(r.data.matches); }, (e) => { if (live) setError(toApiError(e)); });
    return () => { live = false; };
  }, [check, mobile]);

  const consented = () => {
    if (agreed) return true;
    setError(new ApiError({ code: 'consent_required', title: 'Read the notice to the person first, then tick that they agreed', status: 0 }));
    consentBox.current?.focus();
    return false;
  };
  /** One result on the page: signed details replace everything, read words only fill empty boxes. */
  const show = useCallback((r: ReadResult) => {
    const genuine = isGenuine(r.qr) ? r.qr : null;
    const person = Object.fromEntries((Object.keys(PERSON) as (keyof typeof PERSON)[]).map((k) => [k, r[k] ?? ''])) as typeof PERSON;
    setF((x) => (genuine ? person : { ...person, ...Object.fromEntries(Object.entries(x).filter(([, v]) => v)) } as typeof PERSON));
    setAddr((x) => (genuine ? { ...EMPTY_ADDR, ...r.address } : { ...EMPTY_ADDR, ...r.address, ...Object.fromEntries(Object.entries(x).filter(([, v]) => v)) }));
    setQr(genuine);
    setRead((x) => (genuine ? r.fields_read : [...new Set([...x, ...r.fields_read])]));
    setPossible(r.possible_customer);
    setPhotoMatches(false);
    setNote(genuine ? null : QR_NOTE[r.qr.status] ?? QR_NOTE.none!);
    setMode('form');
  }, []);
  const work = async (what: string, run: () => Promise<void>) => {
    setBusy(what);
    setError(null);
    try {
      await run();
    } catch (e) {
      const err = toApiError(e);
      if (err.problem.code === 'wrong_pdf_password') setAskPassword(true);
      setError(err.problem.code === 'wrong_pdf_password' && !files.password ? null : err);
    } finally {
      setBusy(null);
    }
  };
  const again = () => { setQr(null); setNote(null); setRead([]); setPossible(null); setF(PERSON); setAddr(EMPTY_ADDR); setScanned(null); setFiles({ password: '' }); setAskPassword(false); setError(null); };
  const found = (text: string) => {
    setScanning(false);
    again();
    void work('Checking UIDAI’s signature…', async () => {
      const r = await api<{ data: ReadResult }>('POST', '/walk-ins/scan', { qr_text: text }, { 'X-Aadhaar-Consent': 'given' });
      setScanned(text);
      show(r.data);
    });
  };
  const readFile = (file: File, side: Side | 'pdf', password: string, keep: Files) =>
    work('Reading the card…', async () => {
      const r = (await rawSend<{ data: ReadResult }>('POST', `/api/v1/walk-ins/read-aadhaar?part=${side}`, file, { 'X-Aadhaar-Consent': 'given', ...(password ? { 'X-Document-Password': password } : {}) })).data;
      setAskPassword(false);
      // The back of a card holds the address and no name; only its place on the page depends on this.
      const at = side === 'pdf' ? 'pdf' : keep.front || keep.back ? side : !r.full_name && r.address ? 'back' : 'front';
      setFiles({ ...keep, [at]: file, password });
      show(r);
    });
  const pick = (side?: Side) => (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !consented()) return;
    const pdf = file.type === 'application/pdf';
    if (!side) again();
    const keep: Files = side ? files : { password: '' };
    if (pdf) setFiles({ pdf: file, password: '' });
    void readFile(file, pdf ? 'pdf' : side ?? 'front', '', pdf ? { password: '' } : keep);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !consented()) return;
    const some = (x: Record<string, string>) => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v));
    const address = some(addr);
    // A half typed address could not be kept for the customer, so the rest is asked for here.
    const rest = qr || !Object.keys(address).length ? [] : [...(address.street || address.area ? [] : ['street']), ...(address.city || address.village ? [] : ['city']), ...(['state', 'pin_code'] as const).filter((k) => !address[k])];
    if (rest.length) return setError(new ApiError({ code: 'validation_failed', title: 'Type the rest of the address on the card', status: 422, errors: rest.map((k) => ({ field: `address.${k}`, message: k === 'street' ? 'Type the street or the area' : 'Fill this in' })) }));
    setBusy('Saving…');
    setError(null);
    let id: string;
    try {
      const r = await api<{ data: { id: string } }>('POST', '/walk-ins', {
        ...some(f), primary_mobile: mobile, branch_id: branch,
        consent: { notice_version: notices.data!.aadhaar_verification, language, method: 'in_app' },
        ...(loanAgreed && notices.data?.loan_processing ? { loan_processing_notice_version: notices.data.loan_processing } : {}),
        ...(Object.keys(address).length ? { address } : {}),
        ...(scanned ? { qr_text: scanned, photo_matches: photoMatches } : {}),
      });
      id = r.data.id;
      // Sent here from a loan form: after registering, back to it with this person added.
      const back = new URLSearchParams(window.location.search).get('back');
      if (back && /^\/sales\/forms\/[0-9a-f-]{36}$/.test(back)) sessionStorage.setItem(`loan-form-${id}`, back);
    } catch (err) {
      setError(toApiError(err));
      setBusy(null);
      return;
    }
    // Saved. What goes wrong from here is shown on the walk-in's own page, where it can be done again.
    let failed: string | null = null;
    try {
      for (const part of ['pdf', 'front', 'back'] as const) if (files[part]) await rawPut(`/api/v1/walk-ins/${id}/aadhaar?part=${part}`, files[part], part === 'pdf' && files.password ? { 'X-Document-Password': files.password } : {});
      if (!scanned && (qr || files.pdf || (files.front && files.back))) await api('POST', `/walk-ins/${id}/aadhaar/submit`, { photo_matches: Boolean(qr) && photoMatches });
    } catch (err) {
      failed = toApiError(err).message;
    }
    navigate(`/verification/${id}`, { state: failed ? { failed } : undefined });
  };

  if (branches.error) return <ErrorState error={branches.error} onRetry={branches.reload} />;
  if (notices.error) return <ErrorState error={notices.error} onRetry={notices.reload} />;
  const fe = fieldErrors(error);
  const signed = qr ? [...new Set(read.map((k) => k.split('.')[0]!))] : [];
  const please = (k: string) => (!qr && read.includes(k) ? 'Please check' : undefined);
  const one = (k: keyof typeof PERSON, label: string, type = 'text') => <Field label={label} error={fe[k]} hint={please(k)} required={k === 'full_name' || k === 'date_of_birth'}><Input type={type} autoComplete="off" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></Field>;
  const big = 'flex min-h-32 w-full cursor-pointer flex-col items-center justify-center gap-1 rounded-card border-2 px-4 text-center transition-colors focus-within:ring-2 focus-within:ring-primary focus-visible:ring-2 focus-visible:ring-primary';

  return (
    <>
      <PageHeader title="New walk-in" crumbs={['Verification', 'New walk-in']}>Scan the Aadhaar and the details fill in by themselves.</PageHeader>
      <FlowSteps at={1} />
      <Card className="max-w-3xl">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-sm">
          <label className="flex min-h-11 items-center gap-2 font-medium"><input ref={consentBox} type="checkbox" className="size-5 accent-primary" checked={agreed} onChange={(e) => { setAgreed(e.target.checked); if (e.target.checked) setError(null); }} />The person agreed to Aadhaar verification</label>
          <label className="flex min-h-11 items-center gap-2"><input type="checkbox" className="size-5 accent-primary" checked={loanAgreed} onChange={(e) => setLoanAgreed(e.target.checked)} />They also agreed to loan processing</label>
          <label className="flex min-h-11 items-center gap-2 whitespace-nowrap">Notice read in<Select aria-label="Notice read in" value={language} onChange={(e) => setLanguage(e.target.value as 'ta' | 'en')} className="w-auto!"><option value="ta">Tamil</option><option value="en">English</option></Select></label>
        </div>
        <p className="mb-4 text-xs text-muted">Read the printed notices to the person: Aadhaar {notices.data?.aadhaar_verification ?? '…'}, loan {notices.data?.loan_processing ?? '…'}. Their wording is not confirmed yet.</p>

        <input ref={upload} type="file" accept="image/jpeg,image/png,application/pdf" className="sr-only" tabIndex={-1} aria-label="Aadhaar photo or e-Aadhaar PDF" onChange={pick()} />
        {mode === 'start' && !busy && !askPassword && (
          <>
            <div className="grid gap-4 md:grid-cols-2">
              <button type="button" className={cx(big, 'border-primary bg-primary text-white hover:bg-[var(--color-primary-hover)]')} onClick={() => { if (consented()) setScanning(true); }}><span className="text-lg font-bold">SCAN AADHAAR QR</span><span className="text-sm">Opens the camera</span></button>
              <button type="button" className={cx(big, 'border-primary bg-surface text-primary hover:bg-primary-soft')} onClick={() => { if (consented()) upload.current?.click(); }}><span className="text-lg font-bold">UPLOAD PHOTO</span><span className="text-sm">Photo or e-Aadhaar PDF</span></button>
            </div>
            <div className="mt-3 text-center"><Button variant="ghost" onClick={() => { if (consented()) { again(); setMode('form'); } }}>Type the details instead</Button></div>
          </>
        )}
        {busy && mode === 'start' && <p role="status" className="flex items-center justify-center gap-3 py-12 text-sm font-medium"><span aria-hidden className="size-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />{busy}</p>}
        {askPassword && files.pdf && (
          <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void readFile(files.pdf!, 'pdf', files.password, { password: files.password }); }}>
            <div className="min-w-60 flex-1"><Field label="Password of the e-Aadhaar PDF" hint="Used once to open the file. Never saved."><Input type="password" autoComplete="off" autoFocus value={files.password} onChange={(e) => setFiles({ ...files, password: e.target.value })} /></Field></div>
            <Button type="submit" variant="primary" busy={busy !== null} disabled={!files.password}>Open it</Button><Button onClick={again}>Cancel</Button>
          </form>
        )}
        {mode === 'start' && <div className="mt-3"><FormError error={error} /></div>}

        {mode === 'form' && (
          <form onSubmit={(e) => void submit(e)} noValidate className="space-y-4">
            {note && (
              <div role="alert" className="rounded-card border border-warning/40 bg-warning/10 p-3 text-sm">
                <p className="font-medium">{note}</p>
                <p className="mt-1">{read.length ? 'The words on the card were read instead: check every box. ' : 'Type the details. '}The Admin must look at the card before this person can be registered.</p>
                <div className="mt-2 flex flex-wrap gap-2"><Button onClick={() => setScanning(true)}>Scan again</Button><Button onClick={() => upload.current?.click()}>Use a clearer photo</Button></div>
              </div>
            )}
            {possible && (
              <p role="alert" className="rounded-card border border-warning/40 bg-warning/10 p-3 text-sm">
                <strong>This person may already be a customer.</strong> {possible.id ? <>Same date of birth and nearly the same name as <Link className="font-mono text-primary underline" to={`/customers/${possible.id}`}>{possible.customer_code}</Link>. Open that record first.</> : 'A customer of somebody else has the same date of birth and nearly the same name. Ask the Admin.'}
              </p>
            )}
            {qr ? (
              <>
                <AadhaarCard p={{ ...f, aadhaar_masked: qr.aadhaar_masked, address: addr }} photo={qr.photo ? <img src={qr.photo} alt="From the Aadhaar QR" /> : <NoPhoto />} signed={signed} madeOn={qr.made_on} isTest={qr.is_test} />
                <p className="text-xs text-muted">These details came from the QR and cannot be typed over here. A correction is made later on the customer page, with a reason.</p>
                {!f.date_of_birth && one('date_of_birth', 'Date of birth (this QR gives only the year)', 'date')}
                {qr.photo ? (
                  <div className="rounded-card border border-line p-3 text-sm">
                    <label className="flex min-h-11 items-center gap-2 font-medium"><input type="checkbox" className="size-5 accent-primary" checked={photoMatches} onChange={(e) => setPhotoMatches(e.target.checked)} />The photo is this person</label>
                    <p className="text-muted">A genuine QR proves the card, not who holds it. {photoMatches ? '' : 'Without the tick the Admin must look at it first.'}</p>
                  </div>
                ) : <p className="text-sm text-warning">This QR has no photo, so the Admin must look at the card first.</p>}
              </>
            ) : (
              <>
                {!note && <p className="text-sm text-muted">Type what is on the card. The Admin must look at the card before this person can be registered.</p>}
                {one('full_name', 'Full name, as on the Aadhaar')}
                <div className="grid gap-4 md:grid-cols-2">
                  <div>{one('date_of_birth', 'Date of birth', 'date')}{f.date_of_birth && <p className="mt-1 text-xs text-muted">{ageOf(f.date_of_birth)} years old</p>}</div>
                  <Field label="Gender" error={fe.gender} hint={please('gender')}><Select value={f.gender} onChange={(e) => setF({ ...f, gender: e.target.value })}><option value="">Choose</option><option value="female">Female</option><option value="male">Male</option><option value="other">Other</option><option value="undisclosed">Prefers not to say</option></Select></Field>
                  {one('father_name', 'Father’s name')}
                  {one('spouse_name', 'Husband’s or wife’s name')}
                </div>
                <fieldset className="grid gap-4 md:grid-cols-3"><legend className="mb-2 text-sm font-semibold">Address, as on the Aadhaar</legend>
                  {ADDR_FIELDS.map((a) => <Field key={a.key} label={a.label} error={fe[`address.${a.key}`]} hint={please(`address.${a.key}`)}><Input autoComplete="off" value={addr[a.key]} onChange={(e) => setAddr({ ...addr, [a.key]: e.target.value })} {...(a.key === 'pin_code' ? { inputMode: 'numeric' as const } : {})} /></Field>)}
                </fieldset>
                {!files.pdf && (
                  <fieldset className="grid gap-3 md:grid-cols-2"><legend className="mb-2 text-sm font-semibold">Photos of the card, for the Admin</legend>
                    {(['front', 'back'] as const).map((side) => (
                      <label key={side} className={cx('flex min-h-14 cursor-pointer items-center justify-center rounded-card border-2 border-dashed px-3 text-center text-sm font-semibold focus-within:ring-2 focus-within:ring-primary', files[side] ? 'border-success text-success' : 'border-line hover:border-primary hover:text-primary')}>
                        <input type="file" accept="image/jpeg,image/png" className="sr-only" disabled={busy !== null} aria-label={`Photo of the ${side}`} onChange={pick(side)} />
                        {files[side] ? `✓ ${side === 'front' ? 'Front' : 'Back'} added. Press to replace` : `Add the ${side}`}
                      </label>
                    ))}
                  </fieldset>
                )}
              </>
            )}
            <div className="grid gap-4 md:grid-cols-2">
              <div>
                <Field label="Mobile" required error={fe.primary_mobile} hint={qr && !qr.mobile_check ? 'This Aadhaar has no mobile to compare with' : undefined}><Input inputMode="numeric" autoComplete="off" value={mobile.replace(/^(\d{5})(\d)/, '$1 $2')} onChange={(e) => setMobile(mobileOf(e.target.value))} /></Field>
                <p role="status" className="mt-1 text-xs">{mobileOk === true ? <span className="text-success">✓ Matches Aadhaar</span> : mobileOk === false ? <span className="text-warning">Does not match the mobile of the Aadhaar</span> : ''}</p>
              </div>
              <Field label="Branch" required error={fe.branch_id}><Select value={branch} onChange={(e) => setBranch(e.target.value)}><option value="">Choose</option>{branches.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select></Field>
            </div>
            <FormError error={error} />
            <div className="flex flex-wrap gap-2"><Button type="submit" variant="primary" busy={busy !== null}>{busy ?? 'Save and continue'}</Button><Button disabled={busy !== null} onClick={() => { again(); setMode('start'); }}>Start again</Button></div>
          </form>
        )}
      </Card>
      {scanning && <QrScan onFound={found} onClose={() => setScanning(false)} onUpload={() => { setScanning(false); upload.current?.click(); }} />}
    </>
  );
}

// ---------- One walk-in ----------

const SIDE_NAME: Record<string, string> = { aadhaar_pdf_page: 'e-Aadhaar', aadhaar_front: 'Front of the card', aadhaar_back: 'Back of the card' };

/** For a walk-in saved without its pictures, or refused by the Admin. */
function AadhaarUpload({ id, hasPhoto, ready, saved, onDone }: { id: string; hasPhoto: boolean; ready: boolean; saved: string[]; onDone: () => Promise<void> }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [locked, setLocked] = useState<File | null>(null);
  const [password, setPassword] = useState('');
  const [photoMatches, setPhotoMatches] = useState(false);
  const run = async (what: string, fn: () => Promise<unknown>) => {
    setBusy(what);
    setError(null);
    try {
      await fn();
      await onDone();
    } catch (e) {
      setError(toApiError(e));
    } finally {
      setBusy(null);
    }
  };
  const send = (part: string, file: File, pw = '') => run(part, async () => {
    try {
      await rawPut(`/api/v1/walk-ins/${id}/aadhaar?part=${part}`, file, pw ? { 'X-Document-Password': pw } : {});
      setLocked(null);
    } catch (e) {
      if (e instanceof ApiError && e.problem.code === 'wrong_pdf_password') { setLocked(file); if (!pw) return; }
      throw e;
    } finally {
      setPassword('');
    }
  });
  return (
    <>
      <div className="grid gap-3 md:grid-cols-3">
        {([['front', 'Front photo', 'image/jpeg,image/png'], ['back', 'Back photo', 'image/jpeg,image/png'], ['pdf', 'e-Aadhaar PDF', 'application/pdf']] as const).map(([part, label, accept]) => (
          <label key={part} className="flex min-h-14 cursor-pointer items-center justify-center rounded-card border-2 border-dashed border-primary px-3 text-center text-sm font-semibold text-primary focus-within:ring-2 focus-within:ring-primary">
            <input type="file" accept={accept} className="sr-only" aria-label={label} disabled={busy !== null} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void send(part, f); }} />
            {busy === part ? 'Reading the card…' : saved.includes(part) ? `✓ ${label} saved. Press to change` : label}
          </label>
        ))}
      </div>
      <p className="mt-2 text-xs text-muted">One side is enough when its QR can be read. The first 8 digits and the QR are covered before a picture is saved.</p>
      {locked && <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void send('pdf', locked, password); }}><div className="min-w-60 flex-1"><Field label="Password of the e-Aadhaar PDF" hint="Used once. Never saved."><Input type="password" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} /></Field></div><Button type="submit" busy={busy !== null} disabled={!password}>Open it</Button></form>}
      <div className="mt-3"><FormError error={error} /></div>
      {ready && (
        <div className="mt-3 border-t border-line pt-3">
          {hasPhoto && <label className="flex min-h-11 items-center gap-2 text-sm font-medium"><input type="checkbox" className="size-5 accent-primary" checked={photoMatches} onChange={(e) => setPhotoMatches(e.target.checked)} />The photo is this person</label>}
          <Button variant="primary" busy={busy === 'submit'} onClick={() => void run('submit', () => api('POST', `/walk-ins/${id}/aadhaar/submit`, { photo_matches: photoMatches }))}>Check the Aadhaar</Button>
        </div>
      )}
    </>
  );
}

/** The Admin compares the card by eye (K2). */
function HandCheck({ w, genuine, onDone }: { w: Detail; genuine: boolean; onDone: () => Promise<void> }) {
  const [remarks, setRemarks] = useState('');
  const [last4, setLast4] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const fe = fieldErrors(error);
  const decide = async (decision: 'accept' | 'reject') => {
    setBusy(true);
    setError(null);
    try {
      await api('POST', `/walk-ins/${w.id}/aadhaar/review`, { decision, remarks, ...(decision === 'accept' && last4 ? { aadhaar_last4: last4 } : {}) });
      await onDone();
    } catch (e) {
      setError(toApiError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className="mt-4">
      <h2 className="mb-1 font-semibold">Check the card by hand</h2>
      <p className="mb-3 text-sm">Compare the name, date of birth and photo on the pictures with the details above.</p>
      <form onSubmit={(e) => e.preventDefault()} className="space-y-3">
        {!genuine && <Field label="Last four digits on the card" required={!w.aadhaar_masked} error={fe.aadhaar_last4} hint={w.aadhaar_masked ? `The reader found ${w.aadhaar_masked}. Type them only if that is wrong.` : 'The reader could not find them. Never type the full number.'}><Input inputMode="numeric" autoComplete="off" value={last4} onChange={(e) => setLast4(last4Of(e.target.value))} /></Field>}
        <Field label="Remarks" required error={fe.remarks} hint="Never type a full Aadhaar number."><Input value={remarks} onChange={(e) => setRemarks(e.target.value)} /></Field>
        <FormError error={error} />
        <div className="flex flex-wrap gap-2"><Button variant="primary" busy={busy} onClick={() => void decide('accept')}>Accept</Button><Button variant="danger" busy={busy} onClick={() => void decide('reject')}>Refuse</Button></div>
      </form>
    </Card>
  );
}

/** Step 3: everything on one page and one button. */
function RegisterStep({ w, waiting, onChecks }: { w: Detail; waiting: string | null; onChecks: () => void }) {
  const navigate = useNavigate();
  const { can } = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [twin, setTwin] = useState(false);
  const register = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ data: { customer_id: string } }>('POST', `/walk-ins/${w.id}/convert`, { duplicate_ack: twin });
      const back = sessionStorage.getItem(`loan-form-${w.id}`);
      navigate(`/customers/${r.data.customer_id}/form?part=personal&registered=1${back ? `&back=${encodeURIComponent(`${back}?add=${r.data.customer_id}`)}` : ''}`);
    } catch (e) {
      const err = toApiError(e);
      if (err.problem.code === 'duplicate_possible') setTwin(true);
      setError(err);
      setBusy(false);
    }
  };
  const c = w.credit.report;
  const grey = (t: string): ReactNode => <span className="text-muted">{t}</span>;
  const rows: [string, ReactNode][] = [
    ['Mobile', <><Mobile n={w.primary_mobile} />{w.mobile_matches_aadhaar !== null && <span className={cx('ml-2 text-xs', w.mobile_matches_aadhaar ? 'text-success' : 'text-warning')}>{w.mobile_matches_aadhaar ? 'Matches Aadhaar' : 'Does not match Aadhaar'}</span>}</>],
    ['Branch', w.branch_name],
    ['Second ID', w.id_cards.length ? w.id_cards.map((i) => `${SECOND_ID_NAMES[i.id_type]} ${i.masked_value}`).join(', ') : grey('Not given yet. Needed before a loan')],
    ['Credit score', c ? (c.restricted ? 'Checked' : c.score ?? 'No history yet') : grey('Not checked')],
    ['Bank statement', w.statement?.average_money_in ? `${rupees(w.statement.average_money_in)} comes in a month` : w.statement ? 'Given, check by hand' : grey('Not checked')],
  ];
  return (
    <Card>
      <h2 className="mb-3 font-semibold">Register {w.full_name}</h2>
      <dl className="grid grid-cols-[auto_1fr] items-center gap-x-6 gap-y-2 text-sm">{rows.map(([k, v]) => <div key={k} className="contents"><dt className="text-muted">{k}</dt><dd>{v}</dd></div>)}</dl>
      {w.repayment.result && <div className="mt-4"><RepayResult r={w.repayment} compact /></div>}
      <div className="mt-4"><FormError error={error} /></div>
      {waiting ? <p role="status" className="mt-4 rounded-card border border-warning/40 bg-warning/10 p-3 text-sm">{waiting}</p> : can('customer.write') && (
        <>
          <Button variant="primary" className="mt-4 w-full sm:w-auto" busy={busy} onClick={() => void register()}>{twin ? 'It is another person: register and tell the Admin' : 'Register as customer'}</Button>
          <p className="mt-2 text-xs text-muted">The customer ID is made now. What is still missing is asked on the next page.</p>
        </>
      )}
      {!w.id_cards.length && !c && !w.statement && can('verification.initiate') && <p className="mt-2 text-sm"><button type="button" className="min-h-11 text-primary underline" onClick={onChecks}>Check first if they can repay</button></p>}
    </Card>
  );
}

const PART_OF: Record<string, string> = { aadhaar_front: 'front', aadhaar_back: 'back', aadhaar_pdf_page: 'pdf' };
/** Once, when the page opens from a button of the list. */
const intoView = (el: HTMLElement | null) => el?.scrollIntoView({ block: 'start' });

export function WalkInDetailPage() {
  const location = useLocation();
  const { failed } = (location.state as { failed?: string } | null) ?? {};
  const { id } = useParams();
  const { can } = useSession();
  const [params, setParams] = useSearchParams();
  const d = useLoad(() => api<{ data: Detail }>('GET', `/walk-ins/${id}`).then((r) => r.data), [id]);
  if (d.loading && !d.data) return <Skeleton />;
  if (d.error) return <ErrorState error={d.error} onRetry={d.reload} />;
  const w = d.data!;
  const asked = params.get('step');
  const at = w.status === 'converted' ? 1 : asked === 'checks' ? 2 : asked === 'register' ? 3 : 1;
  const go = (n: 1 | 2 | 3) => { setParams(n === 1 ? {} : { step: n === 2 ? 'checks' : 'register' }); window.scrollTo({ top: 0 }); };
  const genuine = w.documents.find((x) => x.qr_status === 'genuine');
  const photoFile = w.documents.find((x) => x.photo_file_id)?.photo_file_id;
  const mock = genuine?.qr_is_test ?? w.attempts.some((a) => a.is_mock);
  const mismatch = (w.attempts.find((a) => Array.isArray(a.result_summary.mismatch))?.result_summary.mismatch as string[] | undefined) ?? [];
  const reason = w.attempts.find((a) => typeof a.result_summary.reason === 'string')?.result_summary.reason as string | undefined;
  const waiting = w.status === 'verified' ? null : w.status === 'in_review' ? 'The Admin must look at the Aadhaar first. The other checks can be done meanwhile.' : w.status === 'rejected' ? 'The Aadhaar was refused. Upload it again under step 1.' : `${MISSING[w.missing ?? 'nothing'].label}. Finish step 1 first.`;
  const pictures = w.documents.filter((x) => x.file_id);
  const canUpload = can('verification.initiate') && can('document.upload');
  return (
    <>
      <PageHeader title={w.full_name} crumbs={['Verification', w.walk_in_code]}><WalkInStatus shown={w.shown} missing={w.missing} /> {mock && w.shown !== 'not_checked' && <DummyQr />}</PageHeader>
      {w.status !== 'converted' && <FlowSteps at={at} onGo={go} />}
      {failed && at === 1 && <p role="alert" className="mb-4 rounded-card border border-danger/40 bg-danger/10 p-3 text-sm">The person is saved, but the Aadhaar was not: {failed} Upload it again below.</p>}
      {w.status === 'converted' && w.customer_id && <p className="mb-4 rounded-card border border-success/40 bg-success/10 p-3 text-sm">Registered as <Link className="font-mono text-primary underline" to={`/customers/${w.customer_id}`}>{w.customer_code}</Link>.</p>}

      {at === 1 && (
        <>
          {w.status === 'new' && (
            <div role="status" className="mb-4 rounded-card border border-warning/40 bg-warning/10 p-4 text-sm"><p className="font-semibold">{MISSING[w.missing ?? 'nothing'].label}</p><p>{canUpload ? MISSING[w.missing ?? 'nothing'].todo : 'The Branch Manager must finish this.'}</p></div>
          )}
          {['new', 'rejected'].includes(w.status) && canUpload && can('verification.review') && (
            <p role="note" className="mb-4 rounded-card border border-line bg-surface p-4 text-sm">{w.cannot_review
              ? `${w.cannot_review}, unless its QR proves it. ${w.added_by_me ? 'Another Admin can accept it.' : 'Another Admin can accept it, or somebody else uploads the card again and you accept it.'}`
              : 'If you upload or send this card yourself, somebody else must accept it, unless its QR proves it.'}</p>
          )}
          {w.status === 'verified' && (
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-card border border-line bg-surface p-4 shadow-card">
              <p role="status" className="text-sm font-medium">
                {w.shown === 'checked_by_hand' ? `Checked by hand: ${w.verification?.reviewed_by_name ?? 'the Admin'} looked at the card and accepted it.` : w.shown === 'not_checked' ? 'Not checked: this card is signed with the DUMMY test key. It works for testing only.' : '✓ Aadhaar verified.'}
              </p>
              <div className="flex flex-wrap gap-2">
                {can('customer.write') && <Button variant="primary" onClick={() => go(3)}>Register now</Button>}
                {can('verification.initiate') && <Button onClick={() => go(2)}>Check first</Button>}
              </div>
            </div>
          )}
          {w.status === 'in_review' && !can('verification.review') && (
            <div role="status" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-card border border-warning/40 bg-warning/10 p-4 text-sm">Waiting for the Admin to look at the card.{can('verification.initiate') && <Button onClick={() => go(2)}>Do the other checks meanwhile</Button>}</div>
          )}
          <Card>
            <AadhaarCard p={w} photo={photoFile ? <StoredPhoto fileId={photoFile} purpose="Walk-in Aadhaar check" alt="From the Aadhaar QR" /> : <NoPhoto />} signed={w.aadhaar_fields} madeOn={genuine?.qr_made_on} isTest={genuine?.qr_is_test} />
            {w.verification && reason && <p className={cx('mt-3 text-sm', reason === 'qr_not_genuine' && 'font-medium text-danger')}>{REASON[reason === 'qr_genuine' && mock ? 'dummy' : reason] ?? reason}{mismatch.length > 0 && <> Different: <b>{mismatch.map((m) => FIELD_NAME[m] ?? m).join(', ')}</b>.</>}</p>}
            {w.verification?.review_remarks && <p className="mt-1 text-sm">Remarks of {w.verification.reviewed_by_name}, {fmtDateTime(w.verification.reviewed_at)}: {w.verification.review_remarks}</p>}
            {pictures.length > 0 && <ul className="mt-3 divide-y divide-line border-y border-line text-sm">{pictures.map((x) => <li key={x.id} className="flex items-center justify-between gap-3 py-1"><span>{SIDE_NAME[x.document_type] ?? x.document_type} <span className="text-muted">· number covered · {fmtDate(x.uploaded_at)}</span></span>{can('document.view') && <ViewFile fileId={x.file_id!} label={SIDE_NAME[x.document_type] ?? 'Aadhaar'} purpose="Walk-in Aadhaar check" />}</li>)}</ul>}
            <p className="mt-3 text-sm text-muted">Mobile <Mobile n={w.primary_mobile} />{w.mobile_matches_aadhaar !== null && ` (${w.mobile_matches_aadhaar ? 'matches Aadhaar' : 'does not match Aadhaar'})`} · {w.branch_name} · recorded by {w.created_by_name}, {fmtDateTime(w.created_at)}{addressLine(w.address) ? '' : ' · no address yet'}</p>
          </Card>
          {['new', 'rejected'].includes(w.status) && canUpload && <div id="upload" ref={location.hash === '#upload' ? intoView : undefined} className="scroll-mt-24"><Card className="mt-4"><h2 className="mb-3 font-semibold">{w.status === 'rejected' ? 'Upload the Aadhaar again' : 'Upload the Aadhaar'}</h2><AadhaarUpload id={w.id} hasPhoto={Boolean(photoFile)} ready={w.ready_to_submit} saved={w.status === 'new' ? w.documents.map((x) => PART_OF[x.document_type] ?? '') : []} onDone={d.reload} /></Card></div>}
          {w.status === 'in_review' && can('verification.review') && w.cannot_review && <div role="status" className="mt-4 rounded-card border border-warning/40 bg-warning/10 p-4 text-sm">{w.cannot_review}. The other checks can be done meanwhile.</div>}
          {w.status === 'in_review' && can('verification.review') && !w.cannot_review && <HandCheck w={w} genuine={Boolean(genuine)} onDone={d.reload} />}
        </>
      )}
      {at === 2 && (
        <>
          <RepayChecks base={`/walk-ins/${w.id}`} checks={w} types={w.id_types} onChanged={d.reload} />
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            {!w.id_cards.length && !w.credit.report && !w.statement ? <Button onClick={() => go(3)}>Skip checks, register now</Button> : <Button variant="primary" onClick={() => go(3)}>Go to Register</Button>}
          </div>
        </>
      )}
      {at === 3 && <RegisterStep w={w} waiting={waiting} onChecks={() => go(2)} />}
    </>
  );
}
