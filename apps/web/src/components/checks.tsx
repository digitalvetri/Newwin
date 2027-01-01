import { counted, payments, REPAYMENT_RESULTS, SECOND_ID_BOXES, SECOND_ID_NAMES, type LoanPreview, type Product, type RepaymentResult, type SecondIdType } from '@newwin/contracts';
import { useRef, useState, type ChangeEvent, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router';
import { api, ApiError, rawSend, uploadFile, uuid } from '../api';
import { useSession } from '../session';
import { rupees, toApiError } from './loan-ui';
import { Button, Card, cx, Dialog, ErrorState, Field, fieldErrors, fmtDate, fmtDateTime, FormError, fmtMonth, Input, Select, StatusBadge, useLoad } from './ui';
import { ViewFile } from './view-file';

export interface IdCard {
  id: string; id_type: SecondIdType; masked_value: string; name_on_card: string | null; relative_name: string | null; date_of_birth: string | null; age_on_card: number | null; address: string | null; valid_until: string | null;
  family: { full_name: string; relationship?: string; age?: number | null }[]; file_id: string | null; read_from_photo: boolean; name_match: boolean | null; dob_match: boolean | null; added_at: string; added_by_name: string;
}
export interface Statement {
  id: string; file_id: string; status: 'read' | 'unreadable' | 'changed'; problems: string[]; holder_name: string | null; name_match: boolean | null; period_from: string | null; period_to: string | null; months_covered: number | null;
  months: { month: string; money_in: string }[] | null; average_money_in: string | null; average_balance: string | null; lowest_balance: string | null; bounced: number | null; loan_payments_monthly: string | null; added_at: string; added_by_name: string;
  reviewed_by_name: string | null; reviewed_at: string | null; review_remarks: string | null;
}
export interface Credit {
  available: boolean; consent: boolean; price: string | null; last_check: { status: string; charged: boolean | null; message: string | null; requested_at: string } | null;
  report: { id: string; bureau: string; is_mock: boolean; pulled_at: string; expires_at: string; free: boolean; restricted: boolean; score?: number | null; score_note?: string | null; active_loan_count?: number | null; monthly_obligation?: string | null; late_loan_count?: number | null } | null;
}
export interface Repay { result: RepaymentResult | null; reasons: string[]; income: string | null; income_from: 'statement' | 'profile' | null; other_loans: string; this_loan: string | null; ratio_pct: string | null }
export interface Checks { id_cards: IdCard[]; statement: Statement | null; credit: Credit; repayment: Repay }

const NotChecked = ({ what = 'Not checked' }: { what?: string }) => <StatusBadge status={what} tone="grey" />;
const Same = ({ v, what }: { v: boolean | null; what: string }) => (v === null ? null : v ? <StatusBadge status={`${what} matches Aadhaar`} tone="green" /> : <StatusBadge status={`Check the ${what.toLowerCase()}`} tone="amber" />);

// ---------- 1. ID card ----------

type Box = { number: string; name_on_card: string; relative_name: string; date_of_birth: string; age_on_card: string; address: string; valid_until: string; family: { full_name: string; relationship: string; age: string }[] };
const EMPTY: Box = { number: '', name_on_card: '', relative_name: '', date_of_birth: '', age_on_card: '', address: '', valid_until: '', family: [] };
const RELATIVE: Partial<Record<SecondIdType, string>> = { pan: 'Father’s name', voter_id: 'Father’s or husband’s name' };
const ACCEPT = 'image/jpeg,image/png';

/** Any one of five cards. Its photo is read on this server and fills the boxes; nothing is saved until the button is pressed. */
export function IdCards({ base, cards, types, onChanged, start }: { base: string; cards: IdCard[]; types: SecondIdType[]; onChanged: () => Promise<unknown>; start?: SecondIdType | null }) {
  const { can } = useSession();
  const [type, setType] = useState<SecondIdType | null>(start ?? (cards.length ? null : types[0] ?? null));
  const mayAdd = can('document.upload') && (base.startsWith('/walk-ins') ? can('verification.initiate') : can('customer.write'));
  return (
    <div className="space-y-4">
      {cards.map((c) => (
        <div key={c.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-card border border-line p-3 text-sm [overflow-wrap:anywhere]">
          <p className="font-medium">{SECOND_ID_NAMES[c.id_type]} <span className="ml-1 font-mono text-muted">{c.masked_value}</span></p>
          <Same v={c.name_match} what="Name" />
          <Same v={c.dob_match} what="Date of birth" />
          <span className="text-muted">{c.read_from_photo ? 'Read from card' : 'Typed'}, not verified with the issuer. {fmtDate(c.added_at)}, {c.added_by_name}{c.valid_until ? `. Valid until ${fmtDate(c.valid_until)}` : ''}</span>
          <span className="ml-auto flex">
            {c.file_id && can('document.view') ? <ViewFile fileId={c.file_id} label={SECOND_ID_NAMES[c.id_type]} purpose="Second ID check" /> : !c.file_id && <span className="self-center text-warning">No photo yet</span>}
            {mayAdd && type !== c.id_type && <Button variant="ghost" className="px-3!" aria-label={`Change ${SECOND_ID_NAMES[c.id_type]}`} onClick={() => setType(c.id_type)}>Change</Button>}
          </span>
        </div>
      ))}
      {!mayAdd ? !cards.length && <NotChecked what="No second ID yet" /> : type ? (
        <>
          <fieldset>
            <legend className="mb-1 text-sm font-medium">Which ID?</legend>
            <div className="flex flex-wrap gap-x-5">
              {types.map((t) => <label key={t} className="flex min-h-11 items-center gap-2 text-sm"><input type="radio" name="id-type" className="size-5 accent-primary" checked={type === t} onChange={() => setType(t)} />{SECOND_ID_NAMES[t]}</label>)}
            </div>
          </fieldset>
          <IdCardForm key={type} base={base} type={type} onSaved={async () => { await onChanged(); setType(null); }} onCancel={cards.length ? () => setType(null) : undefined} />
        </>
      ) : <Button variant="ghost" className="px-3!" onClick={() => setType(types.find((t) => !cards.some((c) => c.id_type === t)) ?? types[0]!)}>+ Add another ID</Button>}
    </div>
  );
}

function IdCardForm({ base, type, onSaved, onCancel }: { base: string; type: SecondIdType; onSaved: () => Promise<unknown>; onCancel?: () => void }) {
  const [f, setF] = useState<Box>(EMPTY);
  const [file, setFile] = useState<{ id: string; name: string } | null>(null);
  const [read, setRead] = useState<string[] | null>(null);
  const [busy, setBusy] = useState<'read' | 'save' | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const boxes = SECOND_ID_BOXES[type];
  const has = (b: (typeof boxes)[number]) => boxes.includes(b);
  const name = SECOND_ID_NAMES[type];
  const fe = fieldErrors(error);
  const on = (k: Exclude<keyof Box, 'family'>) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const hint = (k: string) => (read?.includes(k) ? 'Read from the photo. Please check' : undefined);
  const pick = async (e: ChangeEvent<HTMLInputElement>) => {
    const chosen = e.target.files?.[0];
    e.target.value = '';
    if (!chosen) return;
    setBusy('read');
    setError(null);
    try {
      const id = await uploadFile(chosen, chosen.name, 'identity');
      setFile({ id, name: chosen.name });
      const r = (await api<{ data: Partial<Omit<Box, 'age_on_card' | 'family'>> & { age_on_card?: number; family?: IdCard['family']; fields_read: string[] } }>('POST', '/id-cards/read', { id_type: type, file_id: id })).data;
      const { fields_read, family, age_on_card, ...words } = r;
      setRead(fields_read);
      setF((x) => ({ ...x, ...words, ...(age_on_card === undefined ? {} : { age_on_card: String(age_on_card) }), ...(family ? { family: family.map((m) => ({ full_name: m.full_name, relationship: m.relationship ?? '', age: m.age == null ? '' : String(m.age) })) } : {}) }));
    } catch (err) {
      setError(toApiError(err));
    } finally {
      setBusy(null);
    }
  };
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy('save');
    setError(null);
    const some = (k: 'name_on_card' | 'relative_name' | 'address') => (has(k) && f[k].trim() ? { [k]: f[k].trim() } : {});
    try {
      await api('PUT', `${base}/id-card`, {
        id_type: type, number: f.number, ...some('name_on_card'), ...some('relative_name'), ...some('address'),
        ...(has('date_of_birth') && f.date_of_birth ? { date_of_birth: f.date_of_birth } : {}), ...(has('age_on_card') && f.age_on_card ? { age_on_card: Number(f.age_on_card) } : {}), ...(has('valid_until') && f.valid_until ? { valid_until: f.valid_until } : {}),
        ...(has('family') ? { family: f.family.filter((m) => m.full_name.trim() || m.relationship.trim() || m.age).map((m) => ({ full_name: m.full_name.trim(), ...(m.relationship.trim() ? { relationship: m.relationship.trim() } : {}), ...(m.age ? { age: Number(m.age) } : {}) })) } : {}),
        file_id: file?.id ?? null, read_from_photo: Boolean(file && read?.length),
      });
      await onSaved();
    } catch (err) {
      setError(toApiError(err));
      setBusy(null);
    }
  };
  const member = (i: number, change: Partial<Box['family'][number]>) => setF((x) => ({ ...x, family: x.family.map((m, j) => (j === i ? { ...m, ...change } : m)) }));
  return (
    <form onSubmit={(e) => void save(e)} noValidate className="space-y-4">
      <FormError error={error} />
      <label className={cx('flex min-h-14 cursor-pointer items-center justify-center rounded-card border-2 border-dashed px-4 text-center text-sm font-semibold focus-within:ring-2 focus-within:ring-primary', file && busy !== 'read' ? 'border-success text-success' : 'border-primary text-primary')}>
        <input type="file" accept={ACCEPT} className="sr-only" disabled={busy !== null} aria-label={`Upload photo of the ${name}`} onChange={(e) => void pick(e)} />
        <span aria-live="polite">{busy === 'read' ? 'Reading the card…' : file ? `✓ ${file.name}. Press to replace` : 'Upload photo: the boxes fill by themselves'}</span>
      </label>
      {read && !read.length && <p role="status" className="text-sm text-warning">Nothing could be read from this photo. Use a sharper one, or type the details.</p>}
      <div className="grid gap-4 md:grid-cols-2">
        <Field label={`${name} number`} required error={fe.number} hint={hint('number')}><Input autoComplete="off" className="uppercase" value={f.number} onChange={on('number')} /></Field>
        {has('name_on_card') && <Field label={type === 'ration_card' ? 'Head of family' : 'Name on the card'} error={fe.name_on_card} hint={hint('name_on_card')}><Input autoComplete="off" value={f.name_on_card} onChange={on('name_on_card')} /></Field>}
        {has('relative_name') && <Field label={RELATIVE[type] ?? 'Father’s name'} error={fe.relative_name} hint={hint('relative_name')}><Input autoComplete="off" value={f.relative_name} onChange={on('relative_name')} /></Field>}
        {has('date_of_birth') && <Field label="Date of birth on the card" error={fe.date_of_birth} hint={hint('date_of_birth')}><Input type="date" value={f.date_of_birth} onChange={on('date_of_birth')} /></Field>}
        {has('age_on_card') && !f.date_of_birth && <Field label="Or the age on the card" error={fe.age_on_card} hint={hint('age_on_card')}><Input inputMode="numeric" value={f.age_on_card} onChange={(e) => setF({ ...f, age_on_card: e.target.value.replace(/\D/g, '') })} /></Field>}
        {has('valid_until') && <Field label="Valid until" required error={fe.valid_until} hint={hint('valid_until')}><Input type="date" value={f.valid_until} onChange={on('valid_until')} /></Field>}
        {has('address') && <div className="md:col-span-2"><Field label="Address on the card" error={fe.address} hint={hint('address')}><Input autoComplete="off" value={f.address} onChange={on('address')} /></Field></div>}
      </div>
      {has('family') && (
        <fieldset className="space-y-2">
          <legend className="mb-1 text-sm font-medium">People on the ration card</legend>
          {f.family.map((m, i) => (
            <div key={i} className="grid grid-cols-[1fr_5rem_auto] gap-2 md:grid-cols-[2fr_1fr_6rem_auto]">
              <Input aria-label={`Person ${i + 1} name`} placeholder="Name" value={m.full_name} onChange={(e) => member(i, { full_name: e.target.value })} />
              <Input aria-label={`Person ${i + 1} relationship`} placeholder="Relationship" className="max-md:order-last max-md:col-span-3" value={m.relationship} onChange={(e) => member(i, { relationship: e.target.value })} />
              <Input aria-label={`Person ${i + 1} age`} placeholder="Age" inputMode="numeric" value={m.age} onChange={(e) => member(i, { age: e.target.value.replace(/\D/g, '') })} />
              <Button variant="ghost" className="px-3!" aria-label={`Remove person ${i + 1}`} onClick={() => setF((x) => ({ ...x, family: x.family.filter((_, j) => j !== i) }))}>Remove</Button>
            </div>
          ))}
          <Button variant="ghost" className="px-3!" onClick={() => setF((x) => ({ ...x, family: [...x.family, { full_name: '', relationship: '', age: '' }] }))}>+ Add person</Button>
        </fieldset>
      )}
      <div className="flex gap-2"><Button type="submit" variant="primary" busy={busy === 'save'} disabled={!f.number.trim() || busy === 'read'}>Save {name}</Button>{onCancel && <Button onClick={onCancel}>Cancel</Button>}</div>
    </form>
  );
}

// ---------- 2. PAN and credit ----------

const chargedWords = (c: boolean | null) => (c === true ? 'The provider charged for it.' : c === false ? 'It was not charged.' : 'The provider did not say whether it was charged.');

/** The paid check. It runs only from its own button, and only after "Yes" (C-05). */
export function CreditCheck({ base, credit, hasPan, onAddPan, onChanged }: { base: string; credit: Credit; hasPan: boolean; onAddPan?: () => void; onChanged: () => Promise<unknown> }) {
  const { can } = useSession();
  const notices = useLoad(() => api<{ data: Record<string, string> }>('GET', '/consents/notices').then((r) => r.data));
  const [agreed, setAgreed] = useState(false);
  const [language, setLanguage] = useState<'ta' | 'en'>('ta');
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [said, setSaid] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);
  // One key for one "Yes": pressed twice or sent again after a lost line, it pays once.
  const key = useRef('');
  const r = credit.report;
  const cost = credit.price === null ? null : `about ${rupees(credit.price)}`;
  const last = credit.last_check;
  const run = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const d = (await api<{ data: { bought: boolean; failed: boolean; charged: boolean | null; message: string | null } }>('POST', `${base}/credit-report/pull`, { request_key: key.current, buy_new: Boolean(r?.free), ...(credit.consent ? {} : { consent: { notice_version: notices.data!.credit_bureau, language } }) })).data;
      setSaid(d.failed ? { tone: 'bad', text: `The check did not work${d.message ? `: ${d.message}` : ''}. ${chargedWords(d.charged)} The application can go on without a score.` } : { tone: 'ok', text: 'Done.' });
      setAsking(false);
      await onChanged();
    } catch (e) {
      // The key stays: pressing Yes again asks for the same check, not for a second one.
      setError(toApiError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-3 text-sm">
      {r ? r.restricted ? <p>A credit report of {fmtDate(r.pulled_at)} is here. The Admin and the managers can open it.</p> : (
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <div className="min-w-24">{typeof r.score === 'number' ? <><p className="tabular text-3xl font-bold">{r.score}</p><p className="text-xs text-muted">Credit score</p></> : <StatusBadge status="No history yet" tone="grey" />}</div>
          <dl className="grid grid-cols-[auto_auto] gap-x-4 gap-y-1">
            <dt className="text-muted">Bureau</dt><dd className="uppercase">{r.bureau} {r.is_mock && <span className="rounded bg-danger px-2 py-0.5 text-xs font-bold text-white">MOCK</span>}</dd>
            <dt className="text-muted">Active loans</dt><dd className="tabular">{r.active_loan_count ?? 'Not given'}</dd>
            <dt className="text-muted">Late loans</dt><dd className="tabular">{r.late_loan_count ?? 'Not given'}</dd>
            <dt className="text-muted">Loan payments a month</dt><dd className="tabular">{r.monthly_obligation ? rupees(r.monthly_obligation) : 'Not given'}</dd>
            <dt className="text-muted">Report of</dt><dd>{fmtDateTime(r.pulled_at)}{r.free ? ' · free to use again' : ''}</dd>
          </dl>
        </div>
      ) : <NotChecked what="Score not checked" />}
      {!r && last?.status === 'failed' && !said && <p className="text-muted">Tried on {fmtDateTime(last.requested_at)}, and it did not work{last.message ? `: ${last.message}` : ''}. {chargedWords(last.charged)}</p>}
      {said && <p role="status" className={said.tone === 'bad' ? 'text-danger' : 'text-success'}>{said.text}</p>}
      {!can('verification.paid') ? null : !credit.available ? (
        <p className="text-muted">The credit check is switched off. {can('settings.manage') ? <Link className="text-primary underline" to="/settings/integrations">Set it up under Integrations</Link> : 'The Admin can switch it on.'} The application can go on without a score.</p>
      ) : !hasPan ? (
        <div className="flex flex-wrap items-center gap-3"><StatusBadge status="Score needs a PAN" tone="amber" />{onAddPan && <Button onClick={onAddPan}>Add PAN</Button>}</div>
      ) : notices.error ? <ErrorState error={notices.error} onRetry={notices.reload} /> : (
        <>
          {!credit.consent && (
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex min-h-11 items-center gap-2"><input type="checkbox" className="size-5 accent-primary" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />The person agreed to a credit check</label>
              <Select aria-label="Credit notice read in" className="w-auto!" value={language} onChange={(e) => setLanguage(e.target.value as 'ta' | 'en')}><option value="ta">Notice read in Tamil</option><option value="en">Notice read in English</option></Select>
            </div>
          )}
          <Button disabled={(!credit.consent && !agreed) || !notices.data} onClick={() => { key.current = uuid(); setError(null); setSaid(null); setAsking(true); }}>{r?.free ? 'Buy a new report' : 'Check PAN and credit'}, {cost ?? 'price not set'}</Button>
        </>
      )}
      {asking && (
        <Dialog title="Paid check" onClose={() => { if (!busy) setAsking(false); }}>
          <FormError error={error} />
          {r?.free && <p className="mb-2 text-sm">A report of {fmtDate(r.pulled_at)} is already here and free to use.</p>}
          <p className="text-base font-medium">{cost ? `This costs ${cost}.` : 'This costs money. The Admin has not typed the price yet.'} Go on?</p>
          <div className="mt-5 flex gap-2"><Button variant="primary" busy={busy} onClick={() => void run()}>Yes</Button><Button disabled={busy} onClick={() => setAsking(false)}>No</Button></div>
        </Dialog>
      )}
    </div>
  );
}

// ---------- 3. Bank statement ----------

const PROBLEM: Record<string, string> = { entries_do_not_add_up: 'the entries do not add up to the balance', pages_do_not_follow: 'a page does not start with the balance of the page before', totals_do_not_match: 'the printed totals are not the sum of the entries' };

export function BankStatement({ base, st, onChanged }: { base: string; st: Statement | null; onChanged: () => Promise<unknown> }) {
  const { can } = useSession();
  const [file, setFile] = useState<File | null>(null);
  const [password, setPassword] = useState('');
  const [needs, setNeeds] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [remarks, setRemarks] = useState('');
  const mayAdd = can('document.upload') && (base.startsWith('/walk-ins') ? can('verification.initiate') : can('customer.write'));
  const send = async (f: File, pw: string) => {
    setBusy(true);
    setError(null);
    try {
      await rawSend('POST', `/api/v1${base}/bank-statement`, f, pw ? { 'X-Document-Password': pw } : {});
      setFile(null);
      setNeeds(false);
      await onChanged();
    } catch (e) {
      const err = toApiError(e);
      if (err.problem.code === 'wrong_pdf_password') setNeeds(true);
      // The first try without a password is only how the app finds out that one is needed.
      setError(err.problem.code === 'wrong_pdf_password' && !pw ? null : err);
    } finally {
      setPassword('');
      setBusy(false);
    }
  };
  const review = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('POST', `/bank-statements/${st!.id}/review`, { remarks });
      await onChanged();
    } catch (err) {
      setError(toApiError(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-3 text-sm">
      {st ? (
        <>
          <div className="flex flex-wrap items-center gap-3">
            {st.status === 'read' ? <StatusBadge status={`${counted(st.months_covered ?? 0, 'month')} read`} tone="green" /> : st.status === 'changed' ? <StatusBadge status="This statement may have been changed" tone="red" /> : <StatusBadge status="Could not read it, please check by hand" tone="amber" />}
            {st.name_match !== null && <Same v={st.name_match} what="Name" />}
            <span className="text-muted">{st.period_from ? `${fmtDate(st.period_from)} to ${fmtDate(st.period_to)}. ` : ''}Added {fmtDate(st.added_at)}, {st.added_by_name}</span>
            {can('document.view') && <ViewFile fileId={st.file_id} label="Bank statement" purpose="Bank statement check" pdf />}
          </div>
          {st.problems.length > 0 && <p className="text-danger">Why: {st.problems.map((x) => PROBLEM[x] ?? x).join('; ')}.</p>}
          {st.average_money_in !== null && (
            <dl className="grid grid-cols-2 gap-x-6 gap-y-2 md:grid-cols-4">
              {([['Average money in, a month', rupees(st.average_money_in)], ['Loan payments, a month', rupees(st.loan_payments_monthly ?? '0')], ['Lowest balance', rupees(st.lowest_balance ?? '0')], ['Bounced payments', String(st.bounced ?? 0)]] as const).map(([k, v]) => <div key={k}><dt className="text-xs text-muted">{k}</dt><dd className="tabular font-semibold">{v}</dd></div>)}
            </dl>
          )}
          {!!st.months?.length && <details><summary className="min-h-11 cursor-pointer py-2 text-primary">Money in, month by month</summary><ul className="max-w-xs space-y-1">{st.months.map((m) => <li key={m.month} className="flex justify-between gap-4"><span>{fmtMonth(m.month)}</span><span className="tabular">{rupees(m.money_in)}</span></li>)}</ul></details>}
          {st.reviewed_at ? <p>Checked by hand by {st.reviewed_by_name}, {fmtDateTime(st.reviewed_at)}: {st.review_remarks}</p> : st.status !== 'read' && (can('verification.review') ? (
            <form onSubmit={(e) => void review(e)} className="flex flex-wrap items-end gap-2"><div className="min-w-60 flex-1"><Field label="What did you find in the statement?" error={fieldErrors(error).remarks}><Input value={remarks} onChange={(e) => setRemarks(e.target.value)} /></Field></div><Button type="submit" busy={busy}>Save</Button></form>
          ) : <p className="text-muted">Waiting for the Admin to look at it.</p>)}
        </>
      ) : <p><NotChecked what="No statement" /></p>}
      <FormError error={error} />
      {needs && file ? (
        <form onSubmit={(e) => { e.preventDefault(); void send(file, password); }} className="flex flex-wrap items-end gap-2">
          <div className="min-w-60 flex-1"><Field label="Password of the PDF" hint="Used once to open the file. Never saved."><Input type="password" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} /></Field></div>
          <Button type="submit" variant="primary" busy={busy} disabled={!password}>Open it</Button>
        </form>
      ) : mayAdd && (
        <label className={cx('inline-flex min-h-11 cursor-pointer items-center rounded-[var(--radius-control)] border border-line px-5 font-semibold focus-within:ring-2 focus-within:ring-primary hover:border-primary hover:text-primary', busy && 'pointer-events-none opacity-60')}>
          <input type="file" accept="application/pdf" className="sr-only" disabled={busy} aria-label="Upload the bank statement" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) { setFile(f); void send(f, ''); } }} />
          <span aria-live="polite">{busy ? 'Reading the statement…' : st ? 'Upload a newer statement' : 'Upload PDF, the last 6 months'}</span>
        </label>
      )}
      {!st && <p className="text-muted">Optional. Without one the typed income is used and the result says “Income not proved”.</p>}
    </div>
  );
}

// ---------- The result ----------

const RESULT_TONE = { fine: 'border-success/50 bg-success/5', check: 'border-warning/50 bg-warning/5', high: 'border-danger/50 bg-danger/5' } as const;
const RESULT_TEXT = { fine: 'text-success', check: 'text-warning', high: 'text-danger' } as const;

/** Advice only: it never stops anybody (C-05). */
export function RepayResult({ r, compact, loan }: { r: Repay; compact?: boolean; loan?: LoanPreview }) {
  const line = (k: string, v: ReactNode) => <div className="flex justify-between gap-4 border-b border-line/70 py-1.5 last:border-0"><dt className="text-muted">{k}</dt><dd className="tabular text-right font-medium">{v}</dd></div>;
  return (
    <section aria-label="Can they repay?" className={cx('rounded-card border-2 text-sm', compact ? 'p-3' : 'p-4', r.result ? RESULT_TONE[r.result] : 'border-line')}>
      <p className={cx('font-bold uppercase tracking-wide', compact ? 'text-sm' : 'text-lg', r.result ? RESULT_TEXT[r.result] : 'text-muted')}>{r.result ? REPAYMENT_RESULTS[r.result] : 'Not known yet'}</p>
      <dl className="mt-1 max-w-xl">
        {line(r.income_from === 'profile' ? 'Household income (typed)' : 'Average money in', r.income ? `${rupees(r.income)} a month` : 'Not known')}
        {line('Other loan payments', `${rupees(r.other_loans)} a month`)}
        {line('This loan', r.this_loan ? `${loan && loan.way !== 'monthly' ? `${rupees(loan.each)} ${loan.way === 'weekly' ? 'a week' : 'every 2 weeks'}, about ` : ''}${rupees(Math.round(Number(r.this_loan)))} a month` : 'No loan asked for yet')}
        {line('All loans take', r.ratio_pct ? `${r.ratio_pct}% of income` : 'Not known')}
      </dl>
      {r.reasons.length > 0 && <div className="mt-2"><p className="font-medium">Watch</p><ul className="list-disc pl-5">{r.reasons.map((x) => <li key={x}>{x}</li>)}</ul></div>}
      {!compact && <p className="mt-2 text-xs text-muted">Advice from fixed rules. The Admin decides.</p>}
    </section>
  );
}

/** The result, with a loan that can be tried out before anybody applies for one. Nothing is saved. */
export function TryLoan({ base, r }: { base: string; r: Repay }) {
  const products = useLoad(() => api<{ data: Product[] }>('GET', '/products').then((x) => x.data.filter((p) => p.is_active && p.ready)), []);
  const [f, setF] = useState({ id: '', amount: '', times: '' });
  const p = products.data?.find((x) => x.id === f.id);
  const ready = p && f.amount && f.times;
  const got = useLoad(() => (ready ? api<{ data: { repayment: Repay; loan: LoanPreview } }>('GET', `${base}/try-loan?${new URLSearchParams({ product_id: f.id, amount: f.amount, times: f.times })}`).then((x) => x.data) : Promise.resolve(null)), [f.id, f.amount, f.times]);
  const pick = (id: string) => { const n = products.data?.find((x) => x.id === id); setF({ id, amount: n?.amounts.length === 1 ? n.amounts[0]! : '', times: n?.times.length === 1 ? String(n.times[0]) : '' }); };
  return (
    <div className="space-y-3">
      {products.error && <ErrorState error={products.error} onRetry={products.reload} />}
      {products.data && products.data.length > 0 && (
        <div>
          <p className="mb-2 text-sm font-medium">Try a loan</p>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Product"><Select value={f.id} onChange={(e) => pick(e.target.value)}><option value="">Choose</option>{products.data.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select></Field>
            <Field label="Amount"><Select value={f.amount} disabled={!p} onChange={(e) => setF({ ...f, amount: e.target.value })}><option value="">Choose</option>{p?.amounts.map((a) => <option key={a} value={a}>{rupees(a)}</option>)}</Select></Field>
            <Field label="How many times"><Select value={f.times} disabled={!p} onChange={(e) => setF({ ...f, times: e.target.value })}><option value="">Choose</option>{p?.times.map((t) => <option key={t} value={t}>{payments(t, p.way ?? 'weekly')}</option>)}</Select></Field>
          </div>
        </div>
      )}
      {got.error && <ErrorState error={got.error} onRetry={got.reload} />}
      <RepayResult r={(ready && got.data?.repayment) || r} loan={(ready && got.data?.loan) || undefined} />
    </div>
  );
}

/** Step 2 of Verification, also on the customer page: any part can be left out and done later. */
export function RepayChecks({ base, checks, types, onChanged }: { base: string; checks: Checks; types: SecondIdType[]; onChanged: () => Promise<unknown> }) {
  const [addPan, setAddPan] = useState(0);
  const top = useRef<HTMLDivElement>(null);
  const part = (n: number, title: string, body: ReactNode) => <Card><h2 className="mb-3 flex items-center gap-2 font-semibold"><span aria-hidden className="grid size-7 place-items-center rounded-full bg-gold/30 text-sm text-cherry">{n}</span>{title}</h2>{body}</Card>;
  return (
    <div className="space-y-4" ref={top}>
      {part(1, 'ID card', <IdCards key={addPan} start={addPan ? 'pan' : null} base={base} cards={checks.id_cards} types={types} onChanged={onChanged} />)}
      {part(2, 'PAN and credit', <CreditCheck base={base} credit={checks.credit} hasPan={checks.id_cards.some((c) => c.id_type === 'pan')} onAddPan={types.includes('pan') ? () => { setAddPan((x) => x + 1); top.current?.scrollIntoView({ block: 'start' }); } : undefined} onChanged={onChanged} />)}
      {part(3, 'Bank statement', <BankStatement base={base} st={checks.statement} onChanged={onChanged} />)}
      <TryLoan base={base} r={checks.repayment} />
    </div>
  );
}
