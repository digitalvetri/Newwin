import { addMoney, ASSET_TYPES, counted, PIN_GOOD_METRES, SECOND_ID_NAMES, typedMoney, type SecondIdType } from '@newwin/contracts';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { api, ApiError, uploadFile } from '../api';
import { useSession } from '../session';
import { addressLine, FromAadhaar, StoredPhoto, type Address } from './aadhaar-card';
import { whereAmI } from './check-in-bar';
import { CheckStatus } from './check-status';
import { BankStatement, IdCards, type Checks } from './checks';
import { DocumentUploader } from './DocumentUploader';
import { useDraft } from './draft';
import { LocalMap } from './local-map';
import { rupees, toApiError } from './loan-ui';
import { spaced } from './mobile';
import { PhotoPicker } from './photo-crop';
import { Button, cx, Field, fieldErrors, fmtDate, fmtDateTime, FormError, Input, mobileOf, numberOf, Select, StatusBadge, useLoad } from './ui';
import { ViewFile } from './view-file';

// ---------- What the server sends (§27.9) ----------
export type PartKey = 'personal' | 'documents' | 'address' | 'family' | 'co_borrower';
export const PARTS: { key: PartKey; label: string }[] = [
  { key: 'personal', label: 'Personal' },
  { key: 'documents', label: 'Documents' },
  { key: 'address', label: 'Address' },
  { key: 'family', label: 'Family and income' },
  { key: 'co_borrower', label: 'Co-borrower' },
];
export interface Readiness { is_ready: boolean; missing: string[]; parts_done: PartKey[]; parts: number; first_open: PartKey | null }
/** The names of the things still missing, as the lists show them. */
export const MISSING: Record<string, string> = {
  personal: 'Marital status and occupation', photo: 'Photo', consent: 'Loan consent', aadhaar: 'Aadhaar check', second_id: 'Second ID with photo', address: 'Present address', income: 'Income and other loans',
  co_borrower: 'Co-borrower', co_borrower_id: 'Co-borrower’s ID', co_borrower_signature: 'Co-borrower’s signature',
};
export const missingNames = (r: Pick<Readiness, 'missing'>) => r.missing.map((m) => MISSING[m] ?? m).join(', ');
interface Consent { id: string; purpose: string; notice_version: string; language: string; granted_at: string; withdrawn_at: string | null }
interface PersonRow { id: string; full_name: string; relationship: string; age_at_capture: number; phone: string | null; is_current?: boolean; created_at: string }
export interface Profile {
  id: string; customer_code: string; full_name: string; full_name_ta: string | null; date_of_birth: string; age: number; gender: string | null; marital_status: string | null;
  father_name: string | null; spouse_name: string | null; occupation: string | null; education: string | null; primary_mobile: string; alternate_mobile: string | null; extra_mobiles: string[]; email: string | null;
  branch_id: string; branch_name: string; center_id: string | null; center_name: string | null; status: string; version: number; access: 'full' | 'collection_only';
  photo_file_id: string | null; photo_at: string | null; photo_by: string | null; aadhaar_photo_file_id: string | null; aadhaar_fields: string[];
  identifiers: { type: string; masked: string; current: boolean }[];
  aadhaar_check: { shown: string; enough: boolean; why: string | null };
  addresses: (Address & { id: string; address_type: string; is_current: boolean; same_as_aadhaar: boolean; residence_years: string | null; ownership_status: string | null })[];
  house_pin: { latitude: string; longitude: string; accuracy_m: string | null; moved_by_hand: boolean; pinned_at: string; pinned_by_name: string | null } | null;
  co_borrower: (PersonRow & { id_type: string | null; id_file_id: string | null; signature_file_id: string | null; is_nominee: boolean }) | null;
  nominees: PersonRow[]; guarantors: PersonRow[];
  family: { serial_no: number; full_name: string; age: number | null; relationship: string; is_earning: boolean; work_place: string | null; monthly_income: string | null }[];
  housing: Partial<Record<'pucca_tile_flooring' | 'pucca_cement_flooring' | 'patra_roof_wall' | 'pucca_with_slab', boolean | null>> | null;
  assets: { asset_type: string }[];
  income_assessments: { id: string; area_type: 'urban' | 'rural'; family_size: number; earning_members: number; customer_monthly_income: string | null; household_monthly_income: string | null; household_annual_income: string; other_income_sources: string | null; existing_monthly_obligations: string; existing_loans: { lender: string; loan_amount?: string; outstanding?: string; instalment: string }[]; assessed_at: string }[];
  consents: Consent[];
  documents: { id: string; document_type: string; name: string | null; file_id: string; uploaded_at: string }[];
  id_types: SecondIdType[]; checks: Checks | null; readiness: Readiness; loans: number;
}
export const loadProfile = (id: string) => api<{ data: Profile }>('GET', `/customers/${id}`).then((r) => r.data);
export const presentOf = (p: Profile) => p.addresses.find((a) => a.is_current && a.address_type === 'present') ?? null;
export const aadhaarAddressOf = (p: Profile) => p.addresses.find((a) => a.is_current && a.address_type === 'permanent') ?? null;
export const hasConsent = (p: Profile, purpose: string) => p.consents.some((c) => c.purpose === purpose && !c.withdrawn_at);
export const OWNERSHIP: Record<string, string> = { self_owned: 'Own house', rented: 'Rented', parental: 'Parents’ house' };
export const MARITAL: Record<string, string> = { married: 'Married', single: 'Single', widow: 'Widow', divorced: 'Divorced' };
export const GENDER: Record<string, string> = { female: 'Female', male: 'Male', other: 'Other', undisclosed: 'Prefers not to say' };
export const HOUSING: [keyof NonNullable<Profile['housing']>, string][] = [['pucca_tile_flooring', 'Pucca house, tile floor'], ['pucca_cement_flooring', 'Pucca house, cement floor'], ['patra_roof_wall', 'Sheet roof or walls'], ['pucca_with_slab', 'Pucca house with slab']];
/** A number the server masked for this person cannot be typed over by accident. */
const full = (v: string | null) => (v && /^\d{10}$/.test(v) ? v : '');
const RELATIONS = ['Husband', 'Wife', 'Father', 'Mother', 'Son', 'Daughter', 'Brother', 'Sister', 'Father-in-law', 'Mother-in-law', 'Other relative'];

export interface PartProps { p: Profile; onSaved: () => Promise<unknown>; onChanged: () => Promise<unknown>; onLater: () => void; last?: boolean }

function useSave(done: () => Promise<unknown> | void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const run = async (work: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await work();
      await done();
    } catch (e) {
      setError(toApiError(e));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, run, fe: fieldErrors(error) };
}
const Foot = ({ busy, onLater, last, error }: { busy: boolean; onLater: () => void; last?: boolean; error?: ApiError | null }) => (
  <>
    {error && <div className="mt-5"><FormError error={error} /></div>}
    <div className="mt-5 flex flex-wrap gap-2 border-t border-line pt-4"><Button type="submit" variant="primary" busy={busy}>{last ? 'Save and finish' : 'Save and next'}</Button><Button disabled={busy} onClick={onLater}>Finish later</Button></div>
  </>
);
const Kept = ({ d }: { d: { kept: boolean; reset: () => void } }) => (d.kept ? <p role="status" className="mb-3 flex flex-wrap items-center gap-2 rounded-card bg-warning/10 px-3 py-1 text-sm">What you typed last time is still here, not saved yet.<Button variant="ghost" className="px-2!" onClick={d.reset}>Clear it</Button></p> : null);
export const Facts = ({ rows }: { rows: [string, ReactNode][] }) => <dl className="grid gap-x-6 gap-y-2 text-sm md:grid-cols-[13rem_1fr]">{rows.map(([k, v]) => <div key={k} className="contents"><dt className="text-muted max-md:mt-1">{k}</dt><dd className="min-w-0 break-words">{v === null || v === undefined || v === '' ? '—' : v}</dd></div>)}</dl>;

// ---------- 1. Personal ----------

export function PersonalPart({ p, onSaved, onLater, onChanged }: PartProps) {
  const { session } = useSession();
  const notices = useLoad(() => api<{ data: Record<string, string> }>('GET', '/consents/notices').then((r) => r.data));
  const d = useDraft(`${session?.user_id}:${p.id}:personal`, {
    marital_status: p.marital_status ?? '', occupation: p.occupation ?? '', education: p.education ?? '', father_name: p.father_name ?? '', spouse_name: p.spouse_name ?? '', full_name_ta: p.full_name_ta ?? '',
    alternate_mobile: full(p.alternate_mobile), extra: p.extra_mobiles.map((m) => full(m)).filter(Boolean), email: p.email ?? '',
    // Only sent when "Correct a detail" is open.
    fixing: false, full_name: p.full_name, date_of_birth: p.date_of_birth, gender: p.gender ?? '', primary_mobile: full(p.primary_mobile), reason: '',
  });
  const { f, set } = d;
  const [agreed, setAgreed] = useState(false);
  const [language, setLanguage] = useState<'ta' | 'en'>('ta');
  const consent = hasConsent(p, 'loan_processing');
  const locked = (k: string) => p.aadhaar_fields.includes(k);
  const s = useSave(async () => { d.done(); await onSaved(); });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const need = [...(f.marital_status ? [] : ['marital_status']), ...(f.occupation.trim() ? [] : ['occupation']), ...(p.gender || f.gender ? [] : ['gender']), ...(consent || agreed ? [] : ['consent'])];
    if (need.length) return s.setError(new ApiError({ code: 'validation_failed', title: 'Fill in what is marked below', status: 422, errors: need.map((field) => ({ field, message: field === 'consent' ? 'Ask the customer, then tick' : 'Needed' })) }));
    void s.run(async () => {
      const text = (v: string) => v.trim() || null;
      const free = { marital_status: f.marital_status, occupation: f.occupation.trim(), education: text(f.education), full_name_ta: text(f.full_name_ta), email: text(f.email) };
      const mayMobile = !p.alternate_mobile || full(p.alternate_mobile);
      await api('PATCH', `/customers/${p.id}`, {
        version: p.version, ...free,
        ...(locked('father_name') && !f.fixing ? {} : { father_name: text(f.father_name) }), ...(locked('spouse_name') && !f.fixing ? {} : { spouse_name: text(f.spouse_name) }),
        ...(mayMobile ? { alternate_mobile: f.alternate_mobile || null, extra_mobiles: f.extra.filter(Boolean) } : {}),
        ...(!p.gender && f.gender ? { gender: f.gender } : {}),
        ...(f.fixing ? { full_name: f.full_name.trim(), date_of_birth: f.date_of_birth, ...(f.gender ? { gender: f.gender } : {}), ...(f.primary_mobile ? { primary_mobile: f.primary_mobile } : {}), ...(f.reason.trim() ? { correction_reason: f.reason.trim() } : {}) } : {}),
      });
      if (!consent) await api('POST', '/consents', { customer_id: p.id, purpose: 'loan_processing', notice_version: notices.data!.loan_processing, language, method: 'in_app' });
    });
  };
  const aadhaar = p.identifiers.find((i) => i.type === 'aadhaar' && i.current)?.masked;
  const known = (k: string, label: string, v: ReactNode): [string, ReactNode] => [label, <>{v || '—'}{v && locked(k) && <FromAadhaar />}</>];
  return (
    <form onSubmit={submit} noValidate>
      <Kept d={d} />
      <div className="mb-5 flex flex-col gap-5 sm:flex-row">
        <Photos p={p} onChanged={onChanged} />
        <div className="min-w-0 flex-1">
          {f.fixing ? (
            <div className="grid gap-4 rounded-card border border-warning/40 bg-warning/5 p-3 md:grid-cols-2">
              <Field label="Name" error={s.fe.full_name}><Input value={f.full_name} onChange={(e) => set({ full_name: e.target.value })} /></Field>
              <Field label="Date of birth" error={s.fe.date_of_birth}><Input type="date" value={f.date_of_birth} onChange={(e) => set({ date_of_birth: e.target.value })} /></Field>
              <Field label="Gender" error={s.fe.gender}><GenderSelect value={f.gender} onChange={(gender) => set({ gender })} /></Field>
              <Field label="Mobile" error={s.fe.primary_mobile}><Input inputMode="numeric" value={f.primary_mobile} onChange={(e) => set({ primary_mobile: mobileOf(e.target.value) })} /></Field>
              <div className="md:col-span-2"><Field label="Why is it corrected?" error={s.fe.correction_reason} hint="Needed to change anything that came from the Aadhaar. The Admin can see it."><Input value={f.reason} onChange={(e) => set({ reason: e.target.value })} /></Field></div>
              <Button className="md:col-span-2" onClick={() => set({ fixing: false, full_name: p.full_name, date_of_birth: p.date_of_birth, gender: p.gender ?? '', primary_mobile: full(p.primary_mobile), reason: '' })}>Leave it as it was</Button>
            </div>
          ) : (
            <>
              <Facts rows={[known('full_name', 'Name', <b key="n">{p.full_name}</b>), known('date_of_birth', 'Date of birth', `${fmtDate(p.date_of_birth)} (${p.age} years)`), ...(p.gender ? [known('gender', 'Gender', GENDER[p.gender] ?? p.gender)] : []), ['Aadhaar', <span key="a" className="font-mono">{aadhaar ?? '—'}</span>], ['Mobile', spaced(p.primary_mobile)]]} />
              <Button variant="ghost" className="mt-1 px-2!" onClick={() => set({ fixing: true })}>Something is wrong here</Button>
            </>
          )}
        </div>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        {!p.gender && !f.fixing && <Field label="Gender" required error={s.fe.gender}><GenderSelect value={f.gender} onChange={(gender) => set({ gender })} /></Field>}
        <Field label="Marital status" required error={s.fe.marital_status}><Select value={f.marital_status} onChange={(e) => set({ marital_status: e.target.value })}><option value="">Choose</option>{Object.entries(MARITAL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
        <Field label="Occupation" required error={s.fe.occupation}><Input value={f.occupation} onChange={(e) => set({ occupation: e.target.value })} /></Field>
        <Field label="Education" error={s.fe.education}><Input value={f.education} onChange={(e) => set({ education: e.target.value })} /></Field>
        <Field label="Father’s name" error={s.fe.father_name} hint={locked('father_name') ? 'From Aadhaar' : undefined}><Input value={f.father_name} readOnly={locked('father_name') && !f.fixing} className={locked('father_name') && !f.fixing ? 'bg-bg' : undefined} onChange={(e) => set({ father_name: e.target.value })} /></Field>
        <Field label="Husband’s or wife’s name" error={s.fe.spouse_name} hint={locked('spouse_name') ? 'From Aadhaar' : undefined}><Input value={f.spouse_name} readOnly={locked('spouse_name') && !f.fixing} className={locked('spouse_name') && !f.fixing ? 'bg-bg' : undefined} onChange={(e) => set({ spouse_name: e.target.value })} /></Field>
        <Field label="Name in Tamil (optional)" error={s.fe.full_name_ta}><Input value={f.full_name_ta} onChange={(e) => set({ full_name_ta: e.target.value })} /></Field>
        <Field label="Email (optional)" error={s.fe.email}><Input type="email" value={f.email} onChange={(e) => set({ email: e.target.value })} /></Field>
        <div className="space-y-2">
          <Field label="Alternate mobile (optional)" error={s.fe.alternate_mobile}><Input inputMode="numeric" value={f.alternate_mobile} onChange={(e) => set({ alternate_mobile: mobileOf(e.target.value) })} /></Field>
          {f.extra.map((m, i) => <div key={i}><div className="flex gap-2"><Input aria-label={`More mobile ${i + 1}`} inputMode="numeric" value={m} onChange={(e) => set({ extra: f.extra.map((x, j) => (j === i ? mobileOf(e.target.value) : x)) })} /><Button variant="ghost" className="px-3!" aria-label={`Remove mobile ${i + 1}`} onClick={() => set({ extra: f.extra.filter((_, j) => j !== i) })}>Remove</Button></div>{s.fe[`extra_mobiles.${f.extra.slice(0, i).filter(Boolean).length}`] && <p role="alert" data-label={s.fe[`extra_mobiles.${f.extra.slice(0, i).filter(Boolean).length}`]} data-name={`More mobile ${i + 1}`} className="mt-1 text-xs text-danger">{s.fe[`extra_mobiles.${f.extra.slice(0, i).filter(Boolean).length}`]}</p>}</div>)}
          {s.fe.extra_mobiles && <p role="alert" data-label={s.fe.extra_mobiles} data-name="More mobiles" className="text-xs text-danger">{s.fe.extra_mobiles}</p>}
          {f.alternate_mobile && f.extra.length < 5 && <Button variant="ghost" className="px-2!" onClick={() => set({ extra: [...f.extra, ''] })}>+ Add another</Button>}
        </div>
      </div>
      {!consent && (
        <div className="mt-4 rounded-card border border-line p-3 text-sm">
          <div className="flex flex-wrap items-center gap-x-5"><label className="flex min-h-11 items-center gap-2 font-medium"><input type="checkbox" className="size-5 accent-primary" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />The customer agreed to loan processing</label>
            <label className="flex min-h-11 items-center gap-2">Notice read in<Select aria-label="Loan notice read in" className="w-auto!" value={language} onChange={(e) => setLanguage(e.target.value as 'ta' | 'en')}><option value="ta">Tamil</option><option value="en">English</option></Select></label></div>
          {s.fe.consent && <p role="alert" data-label={s.fe.consent} data-name="Consent" className="text-xs text-danger">{s.fe.consent}</p>}
        </div>
      )}
      <Foot busy={s.busy} onLater={onLater} error={s.error} />
    </form>
  );
}
const GenderSelect = ({ value, onChange }: { value: string; onChange: (v: string) => void }) => <Select value={value} onChange={(e) => onChange(e.target.value)}><option value="">Choose</option>{Object.entries(GENDER).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select>;

/** Today's photo of the person beside the one from the Aadhaar, which is often years old. Both are kept. */
export function Photos({ p, onChanged }: { p: Profile; onChanged: () => Promise<unknown> }) {
  const { can } = useSession();
  const [error, setError] = useState<ApiError | null>(null);
  const box = 'aspect-square w-28 rounded-card object-cover';
  const fresh = p.photo_file_id && p.photo_file_id !== p.aadhaar_photo_file_id ? p.photo_file_id : null;
  return (
    <div className="shrink-0 space-y-2">
      <div className="flex gap-3">
        <figure>{fresh ? <StoredPhoto fileId={fresh} purpose="Customer page" alt={`Photo of ${p.full_name}`} className={box} /> : <span className={cx(box, 'grid place-items-center border-2 border-dashed border-line p-2 text-center text-xs text-muted')}>No new photo yet</span>}<figcaption className="mt-1 text-xs text-muted">{fresh ? `Taken ${fmtDate(p.photo_at)}` : 'Taken by us'}</figcaption></figure>
        {p.aadhaar_photo_file_id && <figure><StoredPhoto fileId={p.aadhaar_photo_file_id} purpose="Customer page" alt="Photo from the Aadhaar" className={box} /><figcaption className="mt-1 text-xs text-muted">From Aadhaar</figcaption></figure>}
      </div>
      {can('customer.write') && can('document.upload') && <PhotoPicker label={fresh ? 'Take a new photo' : 'Take a photo'} onSaved={async (photo_file_id) => { try { await api('PATCH', `/customers/${p.id}`, { version: p.version, photo_file_id }); await onChanged(); } catch (e) { setError(toApiError(e)); throw e; } }} />}
      <FormError error={error} />
    </div>
  );
}

// ---------- 2. Documents ----------

const DOC_NAME: Record<string, string> = { aadhaar_front: 'Aadhaar front', aadhaar_back: 'Aadhaar back', pan: 'PAN', voter_id_front: 'Voter ID', voter_id_back: 'Voter ID back', driving_licence: 'Driving licence', ration_card: 'Ration card', passport: 'Passport', other: 'Other' };

/** One list of everything the person has given, and what is still open (C-08 part 2). */
export function DocumentRows({ p, onChanged, add }: { p: Profile; onChanged: () => Promise<unknown>; add: boolean }) {
  const { can } = useSession();
  const rows = useLoad(() => (can('document.view') ? api<{ data: { id: string; document_type: string; name: string | null; file_id: string; mime_type: string; uploaded_at: string; uploaded_by_name: string | null; scan_status: string }[] }>('GET', `/customers/${p.id}/documents`).then((r) => r.data) : Promise.resolve([])), [p.id, p.version, p.documents.length]);
  const [masking, setMasking] = useState<string | null>(null);
  const [other, setOther] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const pending = rows.data?.some((d) => d.scan_status === 'pending') ?? false;
  const { reload } = rows;
  useEffect(() => { if (!pending) return; const t = setInterval(() => void reload(), 3000); return () => clearInterval(t); }, [pending, reload]);
  const attach = async (document_type: string, file_id: string, name?: string) => { await api('POST', `/customers/${p.id}/documents`, { document_type, file_id, ...(name ? { name } : {}) }); setMasking(null); await rows.reload(); await onChanged(); };
  const given = (type: string) => rows.data?.find((d) => d.document_type === type) ?? null;
  const upload = add && can('customer.write') && can('document.upload');
  const second = rows.data?.filter((d) => !d.document_type.startsWith('aadhaar') && d.document_type !== 'other') ?? [];
  const others = rows.data?.filter((d) => d.document_type === 'other') ?? [];
  const st = p.checks?.statement ?? null;
  const line = (key: string, label: string, r: { file_id: string; at: string | null; by: string | null; pdf?: boolean; scan?: string } | null, action?: ReactNode, note?: string) => (
    <li key={key} className="flex min-h-12 flex-wrap items-center gap-x-4 gap-y-1 py-1.5 text-sm">
      <span className="w-40 font-medium">{label}</span>
      {r ? <StatusBadge status={r.scan === 'infected' ? 'Refused by the virus check' : r.scan === 'pending' ? 'Checking' : 'Given'} tone={r.scan === 'infected' ? 'red' : r.scan === 'pending' ? 'grey' : 'green'} /> : <StatusBadge status={note ?? 'Not given'} tone="grey" />}
      {r && <span className="text-muted">{fmtDate(r.at)}{r.by ? `, ${r.by}` : ''}</span>}
      <span className="ml-auto flex items-center">{r && r.scan !== 'infected' && r.scan !== 'pending' && can('document.view') && <ViewFile fileId={r.file_id} label={label} purpose="Customer page" pdf={r.pdf} />}{action}</span>
    </li>
  );
  const doc = (d: NonNullable<ReturnType<typeof given>>) => ({ file_id: d.file_id, at: d.uploaded_at, by: d.uploaded_by_name, pdf: d.mime_type === 'application/pdf', scan: d.scan_status });
  return (
    <>
      {rows.error && <FormError error={rows.error} />}
      {!can('document.view') && <p className="text-sm text-muted">Your role cannot open documents.</p>}
      <ul className="divide-y divide-line border-y border-line">
        {(['aadhaar_front', 'aadhaar_back'] as const).map((t) => { const d = given(t); return line(t, DOC_NAME[t]!, d && doc(d), upload && (!d || d.scan_status === 'infected') ? <Button variant="ghost" className="px-3!" aria-label={`Add ${DOC_NAME[t]}`} onClick={() => setMasking(masking === t ? null : t)}>Add</Button> : undefined, p.aadhaar_check.enough ? 'Not needed, Aadhaar checked' : undefined); })}
        {second.length ? second.map((d) => line(d.id, DOC_NAME[d.document_type] ?? d.document_type, doc(d))) : line('second', 'Second ID', null)}
        {line('statement', 'Bank statement', st && { file_id: st.file_id, at: st.added_at, by: st.added_by_name, pdf: true }, undefined, 'Not given, optional')}
        {line('photo', 'Photo', p.photo_file_id ? { file_id: p.photo_file_id, at: p.photo_at, by: p.photo_by } : null)}
        {others.map((d) => line(d.id, d.name ?? 'Other', doc(d)))}
      </ul>
      {masking && <div className="mt-3"><DocumentUploader key={masking} label={DOC_NAME[masking]!} classification="identity" mask onUploaded={(id) => attach(masking, id)} /></div>}
      {upload && (other === null ? <Button variant="ghost" className="mt-1 px-2!" onClick={() => setOther('')}>+ Add another document</Button> : (
        <div className="mt-3 flex flex-wrap items-end gap-2">
          <div className="min-w-56 flex-1"><Field label="What is it?"><Input value={other} onChange={(e) => setOther(e.target.value)} /></Field></div>
          <label className={cx('inline-flex min-h-11 cursor-pointer items-center rounded-[var(--radius-control)] border border-line px-5 text-sm font-semibold focus-within:ring-2 focus-within:ring-primary', (!other.trim() || busy) && 'pointer-events-none opacity-60')}>{busy ? 'Uploading…' : 'Choose the file'}
            <input type="file" className="sr-only" aria-label="Choose the file" disabled={!other.trim() || busy} accept="image/jpeg,image/png,application/pdf" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (!f) return; setBusy(true); setError(null); uploadFile(f, f.name, 'general').then((id) => attach('other', id, other.trim())).then(() => setOther(null), (x) => setError(toApiError(x))).finally(() => setBusy(false)); }} /></label>
          <Button onClick={() => setOther(null)}>Cancel</Button>
        </div>
      ))}
      <FormError error={error} />
    </>
  );
}

/** Every row here is saved at once, so the button only goes on. */
export function DocumentsPart({ p, onSaved, onChanged, onLater }: PartProps) {
  const sub = (title: string, body: ReactNode) => <section className="mt-6"><h3 className="mb-2 text-sm font-semibold">{title}</h3>{body}</section>;
  return (
    <>
      <AadhaarState p={p} onChanged={onChanged} />
      <DocumentRows p={p} onChanged={onChanged} add />
      {p.checks && <>{sub('Second ID, needed before a loan', <IdCards base={`/customers/${p.id}`} cards={p.checks.id_cards} types={p.id_types} onChanged={onChanged} />)}{sub('Bank statement, optional', <BankStatement base={`/customers/${p.id}`} st={p.checks.statement} onChanged={onChanged} />)}</>}
      <div className="mt-5 flex flex-wrap gap-2 border-t border-line pt-4"><Button variant="primary" onClick={() => void onSaved()}>Next</Button><Button onClick={onLater}>Finish later</Button></div>
    </>
  );
}

/** Older customers without a checked Aadhaar: what is wrong, and the way to have the Admin look at the card. */
function AadhaarState({ p, onChanged }: { p: Profile; onChanged: () => Promise<unknown> }) {
  const { can } = useSession();
  const s = useSave(async () => { await onChanged(); });
  if (p.aadhaar_check.enough) return <p className="mb-3 flex flex-wrap items-center gap-2 text-sm">Aadhaar <CheckStatus shown={p.aadhaar_check.shown} /></p>;
  const front = p.documents.find((d) => d.document_type === 'aadhaar_front');
  const back = p.documents.some((d) => d.document_type === 'aadhaar_back');
  const consent = p.consents.find((c) => c.purpose === 'aadhaar_verification' && !c.withdrawn_at);
  return (
    <div className="mb-4 rounded-card border border-warning/40 bg-warning/10 p-3 text-sm">
      <p className="flex flex-wrap items-center gap-2 font-medium">Aadhaar <CheckStatus shown={p.aadhaar_check.shown} /></p>
      <p className="mt-1">No loan can be sent for approval: {p.aadhaar_check.why}.</p>
      <FormError error={s.error} />
      {p.aadhaar_check.shown !== 'manual_review' && can('verification.initiate') && (!front || !back ? <p className="mt-1">Add both sides of the card below, then ask the Admin to check it.</p> : (
        <Button className="mt-2" busy={s.busy} onClick={() => void s.run(async () => {
          const consent_id = consent?.id ?? (await api<{ data: { id: string } }>('POST', '/consents', { customer_id: p.id, purpose: 'aadhaar_verification', notice_version: (await api<{ data: Record<string, string> }>('GET', '/consents/notices')).data.aadhaar_verification, language: 'ta', method: 'in_app' })).data.id;
          await api('POST', '/verifications', { customer_id: p.id, verification_type: 'aadhaar', consent_id, subject_document_id: front.id });
        })}>{consent ? 'Ask the Admin to check the card' : 'The customer agreed: ask the Admin to check'}</Button>
      ))}
    </div>
  );
}

// ---------- 3. Address ----------

const ADDR: [string, string, boolean?][] = [['door_number', 'Door number'], ['street', 'Street', true], ['area', 'Area'], ['landmark', 'Landmark'], ['village', 'Village'], ['city', 'City or town', true], ['district', 'District'], ['state', 'State', true], ['pin_code', 'PIN code', true]];
type AddrText = Record<string, string>;
const addrText = (a: Address | null): AddrText => Object.fromEntries(ADDR.map(([k]) => [k, a?.[k as keyof Address] ?? '']));
const AddressBoxes = ({ a, fe, onChange }: { a: AddrText; fe: Record<string, string>; onChange: (a: AddrText) => void }) => (
  <div className="grid gap-4 md:grid-cols-3">{ADDR.map(([k, label, need]) => <Field key={k} label={label} required={need} error={fe[k]}><Input value={a[k] ?? ''} {...(k === 'pin_code' ? { inputMode: 'numeric' as const } : {})} onChange={(e) => onChange({ ...a, [k]: e.target.value })} /></Field>)}</div>
);
const some = (a: AddrText) => Object.fromEntries(Object.entries(a).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v));

export function AddressPart({ p, onSaved, onChanged, onLater }: PartProps) {
  const { session } = useSession();
  const now = presentOf(p);
  const card = aadhaarAddressOf(p);
  const d = useDraft(`${session?.user_id}:${p.id}:address`, { same: now ? now.same_as_aadhaar : false, a: addrText(now && !now.same_as_aadhaar ? now : null), years: now?.residence_years ? String(Number(now.residence_years)) : '', own: now?.ownership_status ?? '' });
  const { f, set } = d;
  const [fix, setFix] = useState<AddrText | null>(null);
  const [reason, setReason] = useState('');
  const c = useSave(async () => { setFix(null); setReason(''); await onChanged(); });
  const s = useSave(async () => { d.done(); await onSaved(); });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!/^\d{1,2}(\.\d)?$/.test(f.years.trim()) || !f.own) return s.setError(new ApiError({ code: 'validation_failed', title: 'Fill in what is marked below', status: 422, errors: [...(/^\d{1,2}(\.\d)?$/.test(f.years.trim()) ? [] : [{ field: 'residence_years', message: 'Type the years, like 5 or 0.5' }]), ...(f.own ? [] : [{ field: 'ownership_status', message: 'Choose one' }])] }));
    void s.run(() => api('PUT', `/customers/${p.id}/address`, { same_as_aadhaar: f.same, ...(f.same ? {} : some(f.a)), residence_years: numberOf(f.years), ownership_status: f.own }));
  };
  return (
    <form onSubmit={submit} noValidate>
      <Kept d={d} />
      <section className="rounded-card border border-line p-3 text-sm">
        <h3 className="mb-1 font-semibold">Aadhaar address</h3>
        {card ? <p>{addressLine(card)}{p.aadhaar_fields.includes('address') && <FromAadhaar />}</p> : <p className="text-muted">Not known yet.</p>}
        {fix ? (
          <div className="mt-3 space-y-3">
            <AddressBoxes a={fix} fe={c.fe} onChange={setFix} />
            {p.aadhaar_fields.includes('address') && <Field label="Why is it corrected?" required error={c.fe.correction_reason}><Input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>}
            <FormError error={c.error} />
            <div className="flex gap-2"><Button busy={c.busy} onClick={() => void c.run(() => api('PUT', `/customers/${p.id}/aadhaar-address`, { ...some(fix), ...(reason.trim() ? { correction_reason: reason.trim() } : {}) }))}>Save the Aadhaar address</Button><Button onClick={() => setFix(null)}>Cancel</Button></div>
          </div>
        ) : <Button variant="ghost" className="mt-1 px-2!" onClick={() => setFix(addrText(card))}>{card ? 'It is wrong, correct it' : 'Type it from the card'}</Button>}
      </section>
      <h3 className="mb-2 mt-5 text-sm font-semibold">Where they live now</h3>
      <label className={cx('mb-3 flex min-h-11 items-center gap-2 text-sm', !card && 'opacity-60')}><input type="checkbox" className="size-5 accent-primary" disabled={!card} checked={f.same} onChange={(e) => set({ same: e.target.checked })} />Same as Aadhaar address</label>
      {!f.same && <AddressBoxes a={f.a} fe={s.fe} onChange={(a) => set({ a })} />}
      <div className="mt-4 grid gap-4 md:grid-cols-3">
        <Field label="Years at this address" required error={s.fe.residence_years}><Input inputMode="decimal" value={f.years} onChange={(e) => set({ years: e.target.value })} /></Field>
        <Field label="House" required error={s.fe.ownership_status}><Select value={f.own} onChange={(e) => set({ own: e.target.value })}><option value="">Choose</option>{Object.entries(OWNERSHIP).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
      </div>
      <section className="mt-6"><h3 className="mb-2 text-sm font-semibold">House on the map, optional</h3><HousePin p={p} onChanged={onChanged} /></section>
      <Foot busy={s.busy} onLater={onLater} error={s.error} />
    </form>
  );
}

/** Stand at the house and press once (C-08). Without the customer's consent there is no pin. */
export const HousePin = ({ p, onChanged }: { p: Profile; onChanged: () => Promise<unknown> }) => <PinHouse path={`/customers/${p.id}/house-pin`} saved={p.house_pin} consent={hasConsent(p, 'location_capture')} may={useSession().can('customer.write')} onChanged={onChanged} />;

type SavedPin = { latitude: string; longitude: string; accuracy_m: string | null; pinned_at: string; pinned_by_name?: string | null; moved_by_hand?: boolean };
/** The same pin on the customer page and at the GRT. */
export function PinHouse({ path, saved, consent, may, onChanged }: { path: string; saved: SavedPin | null; consent: boolean; may: boolean; onChanged: () => Promise<unknown> }) {
  const notices = useLoad(() => api<{ data: Record<string, string> }>('GET', '/consents/notices').then((r) => r.data));
  const [agreed, setAgreed] = useState(false);
  const [language, setLanguage] = useState<'ta' | 'en'>('ta');
  const [at, setAt] = useState<{ latitude: number; longitude: number; accuracy_m: number | null; moved: boolean } | null>(null);
  const [looking, setLooking] = useState(false);
  const s = useSave(async () => { setAt(null); await onChanged(); });
  const find = async () => {
    setLooking(true);
    s.setError(null);
    const w = await whereAmI(20_000);
    setLooking(false);
    if (!w) return s.setError(new ApiError({ code: 'no_place', title: 'The phone did not give its place. Allow location for this app, go outside, and try again.', status: 0 }));
    setAt({ latitude: w.latitude, longitude: w.longitude, accuracy_m: w.accuracy_m, moved: false });
  };
  const show = at ?? (saved ? { latitude: Number(saved.latitude), longitude: Number(saved.longitude), accuracy_m: saved.accuracy_m === null ? null : Number(saved.accuracy_m), moved: Boolean(saved.moved_by_hand) } : null);
  const far = at && !at.moved && at.accuracy_m !== null && at.accuracy_m > PIN_GOOD_METRES;
  return (
    <div className="space-y-3 text-sm">
      {show && (
        <div className="max-w-xl">
          <LocalMap height={300} pins={[{ id: 'house', latitude: show.latitude, longitude: show.longitude, fill: 'var(--color-primary)', label: may ? 'The house. Drag to correct, or use the arrow keys' : 'The house' }]} onMove={may ? (latitude, longitude) => setAt({ latitude, longitude, accuracy_m: show.accuracy_m, moved: true }) : undefined} />
          <p className="mt-1 text-muted">{at ? (at.moved ? 'Moved by hand, not saved yet.' : `Found within ${Math.round(at.accuracy_m ?? 0)} m, not saved yet.`) : `Pinned ${fmtDateTime(saved!.pinned_at)}${saved!.pinned_by_name ? ` by ${saved!.pinned_by_name}` : ''}, ${saved!.moved_by_hand ? 'moved by hand' : `within ${Math.round(Number(saved!.accuracy_m ?? 0))} m`}.`}{may ? ' Drag the pin to correct it.' : ''}</p>
        </div>
      )}
      {far && <p role="alert" className="rounded-card border border-warning/40 bg-warning/10 p-3">The place may be wrong by {Math.round(at.accuracy_m!)} metres. Go to an open spot and try again, or drag the pin.</p>}
      {!show && <p className="text-muted">Not pinned yet. Stand at the house to pin it.</p>}
      {may && !consent && <div className="flex flex-wrap items-center gap-x-5"><label className="flex min-h-11 items-center gap-2"><input type="checkbox" className="size-5 accent-primary" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />The customer agreed to keep the place of the house</label><Select aria-label="Location notice read in" className="w-auto!" value={language} onChange={(e) => setLanguage(e.target.value as 'ta' | 'en')}><option value="ta">Notice read in Tamil</option><option value="en">Notice read in English</option></Select></div>}
      <FormError error={s.error} />
      {may && (
        <div className="flex flex-wrap gap-2">
          {at && <Button variant="primary" busy={s.busy} disabled={!consent && !notices.data} onClick={() => void s.run(() => api('POST', path, { latitude: at.latitude, longitude: at.longitude, accuracy_m: at.accuracy_m, moved_by_hand: at.moved, ...(consent ? {} : { consent: { notice_version: notices.data!.location_capture, language } }) }))}>Save this place</Button>}
          <Button busy={looking} disabled={!consent && !agreed} onClick={() => void find()}>{looking ? 'Looking for this place…' : at ? 'Try again' : saved ? 'Pin it again' : 'Pin this house'}</Button>
          {at && <Button onClick={() => setAt(null)}>Cancel</Button>}
        </div>
      )}
    </div>
  );
}

// ---------- 4. Family and income ----------

interface Fam { full_name: string; relationship: string; age: string; earns: boolean; work_place: string; income: string }
const typed = (v: string) => typedMoney(v);
const isMoney = (v: string) => /^\d+(\.\d{1,2})?$/.test(typed(v));

export function FamilyPart({ p, onSaved, onLater, onChanged }: PartProps) {
  const { session } = useSession();
  const last = p.income_assessments[0];
  const noted = p.assets.map((a) => a.asset_type);
  const d = useDraft(`${session?.user_id}:${p.id}:family`, {
    family: p.family.map((m): Fam => ({ full_name: m.full_name, relationship: m.relationship, age: m.age === null ? '' : String(m.age), earns: m.is_earning, work_place: m.work_place ?? '', income: m.monthly_income ?? '' })),
    area: last?.area_type ?? 'urban', mine: last?.customer_monthly_income ?? '',
    /** Null: follows the sum of the rows. */
    house: last?.household_monthly_income ?? (null as string | null), other: last?.other_income_sources ?? '',
    /** "No" is never chosen in advance: a new loan may have started since it was asked (F-11). */
    loans: (last?.existing_loans.length ? 'yes' : '') as '' | 'yes' | 'no',
    rows: last?.existing_loans.map((l) => ({ lender: l.lender, loan_amount: l.loan_amount ?? l.outstanding ?? '', instalment: l.instalment })) ?? [],
    housing: Object.fromEntries(HOUSING.map(([k]) => [k, Boolean(p.housing?.[k])])) as Record<string, boolean>, assets: noted as string[],
    based_on: last?.id ?? (null as string | null),
  });
  const { f, set } = d;
  const s = useSave(async () => { d.done(); await onSaved(); });
  const people = f.family.filter((m) => m.full_name.trim() || m.relationship.trim() || m.age || m.work_place?.trim() || (m.earns && m.income.trim()));
  const earners = people.filter((m) => m.earns);
  const sum = addMoney([f.mine, ...earners.map((m) => m.income)].map((v) => (isMoney(v) ? typed(v) : '0')));
  const house = f.house ?? (isMoney(f.mine) ? sum.replace(/\.00$/, '') : '');
  const emi = addMoney(f.rows.map((l) => (isMoney(l.instalment) ? typed(l.instalment) : '0')));
  const member = (i: number, change: Partial<Fam>) => set({ family: f.family.map((m, j) => (j === i ? { ...m, ...change } : m)), ...('income' in change || 'earns' in change ? { house: null } : {}) });
  const loan = (i: number, change: Partial<(typeof f.rows)[number]>) => set({ rows: f.rows.map((l, j) => (j === i ? { ...l, ...change } : l)) });
  const ration = p.checks?.id_cards.find((c) => c.id_type === 'ration_card' && c.family.length);
  const fromCard = ration?.family.filter((m) => m.full_name.toLowerCase() !== p.full_name.toLowerCase() && !f.family.some((x) => x.full_name.toLowerCase() === m.full_name.toLowerCase())) ?? [];
  const at = (i: number) => people.indexOf(f.family[i]!);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void s.run(() => api('PUT', `/customers/${p.id}/family-income`, {
      area_type: f.area, based_on: f.based_on,
      family: people.map((m) => ({ full_name: m.full_name.trim(), relationship: m.relationship.trim(), age: m.age ? Number(m.age) : null, is_earning: m.earns, ...(m.earns ? { work_place: m.work_place.trim(), monthly_income: m.income ? typed(m.income) : null } : {}) })),
      customer_monthly_income: typed(f.mine), household_monthly_income: typed(house), ...(f.other.trim() ? { other_income_sources: f.other.trim() } : {}),
      ...(f.loans ? { has_existing_loans: f.loans === 'yes' } : {}), existing_loans: f.loans === 'yes' ? f.rows.map((l) => ({ lender: l.lender, loan_amount: typed(l.loan_amount), instalment: typed(l.instalment) })) : [],
      housing: f.housing, assets: f.assets.map((asset_type) => ({ asset_type })),
    }));
  };
  const yesNo = (name: string, value: boolean | null, onChange: (v: boolean) => void) => <span className="flex gap-4">{([['Yes', true], ['No', false]] as const).map(([t, v]) => <label key={t} className="flex min-h-11 items-center gap-2 text-sm"><input type="radio" name={name} className="size-5 accent-primary" checked={value === v} onChange={() => onChange(v)} />{t}</label>)}</span>;
  return (
    <form onSubmit={submit} noValidate>
      <Kept d={d} />
      <h3 className="text-sm font-semibold">Family members</h3>
      <p className="mb-2 text-sm text-muted">Everybody except the customer. {counted(people.length + 1, 'person', 'people')} in the family, {earners.length + 1} earning.</p>
      {fromCard.length > 0 && <Button className="mb-3" onClick={() => set({ family: [...f.family, ...fromCard.map((m) => ({ full_name: m.full_name, relationship: m.relationship ?? '', age: m.age == null ? '' : String(m.age), earns: false, work_place: '', income: '' }))] })}>Copy {counted(fromCard.length, 'person', 'people')} from the ration card</Button>}
      <datalist id="nw-relations">{RELATIONS.map((r) => <option key={r} value={r} />)}</datalist>
      <div className="space-y-3">
        {f.family.map((m, i) => (
          <fieldset key={i} className="rounded-card border border-line p-3">
            <legend className="sr-only">Member {i + 1}</legend>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-[2fr_1.4fr_5rem_9rem_auto] md:items-end">
              <div className="max-md:col-span-2"><Field label="Name" error={s.fe[`family.${at(i)}.full_name`]}><Input value={m.full_name} onChange={(e) => member(i, { full_name: e.target.value })} /></Field></div>
              <Field label="Relationship" error={s.fe[`family.${at(i)}.relationship`]}><Input list="nw-relations" value={m.relationship} onChange={(e) => member(i, { relationship: e.target.value })} /></Field>
              <Field label="Age" error={s.fe[`family.${at(i)}.age`]}><Input inputMode="numeric" value={m.age} onChange={(e) => member(i, { age: e.target.value.replace(/\D/g, '') })} /></Field>
              <div role="group" aria-label={`Does ${m.full_name || `member ${i + 1}`} earn?`}><span className="block text-sm font-medium">Earns?</span>{yesNo(`earns-${i}`, m.earns, (earns) => member(i, { earns }))}</div>
              <Button variant="ghost" className="px-2!" aria-label={`Remove member ${i + 1}`} onClick={() => set({ family: f.family.filter((_, j) => j !== i), house: null })}>Remove</Button>
            </div>
            {m.earns && <div className="mt-3 grid gap-3 md:grid-cols-2"><Field label="Where do they work?" required error={s.fe[`family.${at(i)}.work_place`]}><Input value={m.work_place} onChange={(e) => member(i, { work_place: e.target.value })} /></Field><Field label="Monthly income (₹)" required error={s.fe[`family.${at(i)}.monthly_income`]}><Input inputMode="decimal" value={m.income} onChange={(e) => member(i, { income: e.target.value })} /></Field></div>}
          </fieldset>
        ))}
        <Button variant="ghost" className="px-2!" onClick={() => set({ family: [...f.family, { full_name: '', relationship: '', age: '', earns: false, work_place: '', income: '' }] })}>+ Add member</Button>
      </div>
      <h3 className="mb-2 mt-5 text-sm font-semibold">Income</h3>
      <div className="grid gap-4 md:grid-cols-2">
        <Field label="Area" error={s.fe.area_type}><Select value={f.area} onChange={(e) => set({ area: e.target.value as 'urban' | 'rural' })}><option value="urban">Urban</option><option value="rural">Rural</option></Select></Field>
        <Field label="Other source of income (optional)" error={s.fe.other_income_sources}><Input value={f.other} onChange={(e) => set({ other: e.target.value })} /></Field>
        <Field label="Customer’s monthly income (₹)" required error={s.fe.customer_monthly_income}><Input inputMode="decimal" value={f.mine} onChange={(e) => set({ mine: e.target.value, house: null })} /></Field>
        <Field label="Household monthly income (₹)" required error={s.fe.household_monthly_income} hint={f.house === null ? 'Customer and earning members added up. Change it if it is wrong.' : undefined}><Input inputMode="decimal" value={house} onChange={(e) => set({ house: e.target.value })} /></Field>
      </div>
      <h3 className="mt-5 text-sm font-semibold">Any other loan now? <span className="text-danger">*</span></h3>
      <div role="group" aria-label="Any other loan now?">{yesNo('loans', f.loans === '' ? null : f.loans === 'yes', (v) => set({ loans: v ? 'yes' : 'no', ...(v && !f.rows.length ? { rows: [{ lender: '', loan_amount: '', instalment: '' }] } : {}) }))}</div>
      {s.fe.has_existing_loans && <p role="alert" data-label={s.fe.has_existing_loans} data-name="Any other loan now?" className="text-xs text-danger">{s.fe.has_existing_loans}</p>}
      {f.loans === 'yes' && (
        <div className="space-y-3">
          {f.rows.map((l, i) => (
            <div key={i} className="grid gap-3 rounded-card border border-line p-3 md:grid-cols-[2fr_1fr_1fr_auto] md:items-end">
              <Field label="Company" required error={s.fe[`existing_loans.${i}.lender`]}><Input value={l.lender} onChange={(e) => loan(i, { lender: e.target.value })} /></Field>
              <Field label="Loan amount (₹)" required error={s.fe[`existing_loans.${i}.loan_amount`]}><Input inputMode="decimal" value={l.loan_amount} onChange={(e) => loan(i, { loan_amount: e.target.value })} /></Field>
              <Field label="Monthly EMI (₹)" required error={s.fe[`existing_loans.${i}.instalment`]}><Input inputMode="decimal" value={l.instalment} onChange={(e) => loan(i, { instalment: e.target.value })} /></Field>
              {f.rows.length > 1 && <Button variant="ghost" className="px-2!" aria-label={`Remove loan ${i + 1}`} onClick={() => set({ rows: f.rows.filter((_, j) => j !== i) })}>Remove</Button>}
            </div>
          ))}
          <div className="flex flex-wrap items-center justify-between gap-2"><Button variant="ghost" className="px-2!" onClick={() => set({ rows: [...f.rows, { lender: '', loan_amount: '', instalment: '' }] })}>+ Add loan</Button><p className="tabular text-sm">All EMIs together {rupees(emi)} a month</p></div>
        </div>
      )}
      <details className="mt-5 rounded-card border border-line px-3"><summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold">More details: house and things owned</summary>
        <div className="grid gap-x-4 pb-3 sm:grid-cols-2 lg:grid-cols-3">
          {HOUSING.map(([k, label]) => <label key={k} className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" className="size-5 accent-primary" checked={f.housing[k] ?? false} onChange={(e) => set({ housing: { ...f.housing, [k]: e.target.checked } })} />{label}</label>)}
          {ASSET_TYPES.map((a) => <label key={a} className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" className="size-5 accent-primary" checked={f.assets.includes(a)} onChange={(e) => set({ assets: e.target.checked ? [...f.assets, a] : f.assets.filter((x) => x !== a) })} /><span className="inline-block first-letter:uppercase">{a.replace(/_/g, ' ')}</span></label>)}
        </div>
      </details>
      {s.error?.problem.code === 'version_conflict' && <Button className="mt-4" onClick={() => { d.done(); void onChanged(); }}>Load the new details</Button>}
      <Foot busy={s.busy} onLater={onLater} error={s.error} />
    </form>
  );
}

// ---------- 5. Co-borrower ----------

export function CoBorrowerPart({ p, onSaved, onLater }: PartProps) {
  const { session, can } = useSession();
  const b = p.co_borrower;
  const other = !b || b.is_nominee ? null : p.nominees.find((n) => n.is_current) ?? null;
  const d = useDraft(`${session?.user_id}:${p.id}:co_borrower`, {
    full_name: b?.full_name ?? '', relationship: b?.relationship ?? '', age: b ? String(b.age_at_capture) : '', phone: full(b?.phone ?? null), agreed: Boolean(b),
    id_type: b?.id_type ?? '', id_file: b?.id_file_id ?? (null as string | null), sign: b?.signature_file_id ?? (null as string | null), nominee: b ? b.is_nominee : true,
    n: { full_name: other?.full_name ?? '', relationship: other?.relationship ?? '', age: other ? String(other.age_at_capture) : '', phone: full(other?.phone ?? null) },
  });
  const { f, set } = d;
  const [busy, setBusy] = useState<string | null>(null);
  const s = useSave(async () => { d.done(); await onSaved(); });
  const upload = (what: 'id_file' | 'sign', file: File | undefined) => {
    if (!file) return;
    setBusy(what);
    s.setError(null);
    uploadFile(file, file.name, what === 'sign' ? 'signed_document' : 'identity').then((id) => set({ [what]: id }), (e) => s.setError(toApiError(e))).finally(() => setBusy(null));
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!f.agreed) return s.setError(new ApiError({ code: 'validation_failed', title: 'Fill in what is marked below', status: 422, errors: [{ field: 'agreed', message: 'Ask the co-borrower, then tick' }] }));
    void s.run(() => api('PUT', `/customers/${p.id}/co-borrower`, {
      full_name: f.full_name, relationship: f.relationship, ...(f.age ? { age: Number(f.age) } : {}), phone: f.phone, agreed: true,
      id_type: f.id_file ? f.id_type || null : null, id_file_id: f.id_type ? f.id_file : null, signature_file_id: f.sign, is_nominee: f.nominee,
      ...(!f.nominee && Object.values(f.n).some((v) => v.trim()) ? { nominee: { full_name: f.n.full_name, relationship: f.n.relationship, ...(f.n.age ? { age: Number(f.n.age) } : {}), ...(f.n.phone ? { phone: f.n.phone } : {}) } } : {}),
    }));
  };
  const picker = (what: 'id_file' | 'sign', label: string, off?: boolean) => (
    <label className={cx('flex min-h-14 cursor-pointer items-center justify-center rounded-card border-2 border-dashed px-3 text-center text-sm font-semibold focus-within:ring-2 focus-within:ring-primary', f[what] ? 'border-success text-success' : 'border-primary text-primary', off && 'pointer-events-none opacity-50')}>
      <input type="file" className="sr-only" accept="image/jpeg,image/png" capture="environment" aria-label={label} disabled={off || busy !== null || !can('document.upload')} onChange={(e) => { const x = e.target.files?.[0]; e.target.value = ''; upload(what, x); }} />
      {busy === what ? 'Uploading…' : f[what] ? `✓ ${label}. Press to replace` : label}
    </label>
  );
  return (
    <form onSubmit={submit} noValidate>
      <Kept d={d} />
      <p className="mb-4 text-sm text-muted">A co-borrower repays the loan together with the customer. The ID photo and the signature are needed before a loan is sent for approval.</p>
      <datalist id="nw-relations-co">{RELATIONS.map((r) => <option key={r} value={r} />)}</datalist>
      <div className="grid gap-4 md:grid-cols-2">
        <Field label="Name" required error={s.fe.full_name}><Input value={f.full_name} onChange={(e) => set({ full_name: e.target.value })} /></Field>
        <Field label="Relationship to the customer" required error={s.fe.relationship}><Input list="nw-relations-co" value={f.relationship} onChange={(e) => set({ relationship: e.target.value })} /></Field>
        <Field label="Age" required error={s.fe.age} hint="18 or older"><Input inputMode="numeric" value={f.age} onChange={(e) => set({ age: e.target.value.replace(/\D/g, '') })} /></Field>
        <Field label="Phone" required error={s.fe.phone}><Input inputMode="numeric" value={f.phone} onChange={(e) => set({ phone: mobileOf(e.target.value) })} /></Field>
        <Field label="Photo ID" error={s.fe.id_type}><Select value={f.id_type} onChange={(e) => set({ id_type: e.target.value, id_file: null })}><option value="">Choose the kind of ID</option>{['aadhaar', 'voter_id', 'pan', 'driving_licence', 'ration_card', 'passport'].map((t) => <option key={t} value={t}>{SECOND_ID_NAMES[t as SecondIdType | 'aadhaar']}</option>)}</Select></Field>
        <div className="self-end">{f.id_type === 'aadhaar' && !f.id_file ? null : picker('id_file', 'Photo of the ID', !f.id_type)}{s.fe.id_file_id && <p role="alert" data-label={s.fe.id_file_id} data-name="Photo of the ID" className="mt-1 text-xs text-danger">{s.fe.id_file_id}</p>}</div>
        {f.id_type === 'aadhaar' && !f.id_file && <div className="md:col-span-2"><DocumentUploader label="Co-borrower’s Aadhaar" classification="identity" mask onUploaded={(id) => set({ id_file: id })} /></div>}
        <div className="md:col-span-2">{picker('sign', 'Photo of the signature')}</div>
      </div>
      <div className="mt-3 flex flex-wrap gap-x-8">
        <div><label className="flex min-h-11 items-center gap-2 text-sm font-medium"><input type="checkbox" className="size-5 accent-primary" checked={f.agreed} onChange={(e) => { set({ agreed: e.target.checked }); s.setError(null); }} />They agree to repay together with the customer</label>{s.fe.agreed && <p role="alert" data-label={s.fe.agreed} data-name="They agree to repay" className="text-xs text-danger">{s.fe.agreed}</p>}</div>
        <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" className="size-5 accent-primary" checked={f.nominee} onChange={(e) => set({ nominee: e.target.checked })} />Also the nominee</label>
      </div>
      {!f.nominee && (
        <fieldset className="mt-2 grid gap-4 rounded-card border border-line p-3 md:grid-cols-4"><legend className="px-1 text-sm font-semibold">Nominee, optional now</legend>
          <Field label="Name" error={s.fe['nominee.full_name']}><Input value={f.n.full_name} onChange={(e) => set({ n: { ...f.n, full_name: e.target.value } })} /></Field>
          <Field label="Relationship" error={s.fe['nominee.relationship']}><Input list="nw-relations-co" value={f.n.relationship} onChange={(e) => set({ n: { ...f.n, relationship: e.target.value } })} /></Field>
          <Field label="Age" error={s.fe['nominee.age']}><Input inputMode="numeric" value={f.n.age} onChange={(e) => set({ n: { ...f.n, age: e.target.value.replace(/\D/g, '') } })} /></Field>
          <Field label="Phone" error={s.fe['nominee.phone']}><Input inputMode="numeric" value={f.n.phone} onChange={(e) => set({ n: { ...f.n, phone: mobileOf(e.target.value) } })} /></Field>
        </fieldset>
      )}
      <Foot busy={s.busy} onLater={onLater} last error={s.error} />
    </form>
  );
}
