import { useState, type FormEvent, type ReactNode } from 'react';
import { api, ApiError } from '../api';
import type { Profile, Step } from '../pages/customers';
import { Button, Card, ErrorState, Field, fieldErrors, FormError, Input, Select, useLoad } from './ui';

const HOUSE: [string, string][] = [['pucca_with_slab', 'Pucca with slab'], ['pucca_tile_flooring', 'Pucca, tile flooring'], ['pucca_cement_flooring', 'Pucca, cement flooring'], ['patra_roof_wall', 'Patra roof or wall']];
/** "9000" and "9,000" are sent as "9000.00". Anything else goes to the server as typed, which refuses it. */
const money = (v: string) => { const x = v.replace(/[,\s]/g, ''); return /^\d+$/.test(x) ? `${x}.00` : x; };
const digits = (v: string) => v.replace(/\D/g, '');

/**
 * One short form with only what is still missing (decision 0022). Everything the Aadhaar gave is
 * already saved, so it is not asked again. Each part is saved through its own endpoint: if one
 * fails, the parts before it stay saved and disappear from the form.
 */
export function QuickRegistration({ p, missing, consents, onSaved }: { p: Profile; missing: Set<Step>; consents: { key: string; label: string; required: boolean }[]; onSaved: () => Promise<unknown> }) {
  const notices = useLoad(() => api<{ data: Record<string, string> }>('GET', '/consents/notices').then((r) => r.data));
  const addr = p.addresses.find((a) => a.is_current && a.address_type === 'present');
  // Without an address to complete, the full address part below asks for all of it.
  const askAddress = missing.has('address') && Boolean(addr);
  const [f, setF] = useState({
    gender: p.gender ?? '', marital_status: p.marital_status ?? '', occupation: p.occupation ?? '', spouse_name: p.spouse_name ?? '',
    residence_years: '', ownership_status: '', area_type: '', family_size: '', earning_members: '', house: '',
    customer_monthly_income: '', household_annual_income: '', loans: '', lender: '', outstanding: '', instalment: '',
    full_name: '', relationship: '', age: '', phone: '', account_number: '', bank_name: '', ifsc: '',
  });
  const [agreed, setAgreed] = useState<Set<string>>(new Set());
  const [language, setLanguage] = useState<'ta' | 'en'>('ta');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const fe = fieldErrors(error);
  const set = (k: keyof typeof f, clean: (v: string) => string = (v) => v) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: clean(e.target.value) }));

  const save = async () => {
    const version = p.version;
    if (consents.length) {
      if (consents.some((c) => c.required && !agreed.has(c.key))) throw new ApiError({ code: 'consent_required', title: 'Tick the required consent after reading the notice to the person', status: 0 });
      for (const c of consents) if (agreed.has(c.key)) await api('POST', '/consents', { customer_id: p.id, purpose: c.key, notice_version: notices.data![c.key], language, method: 'in_app' });
    }
    if (missing.has('personal')) {
      const body: Record<string, unknown> = { version };
      for (const k of ['gender', 'marital_status', 'occupation', 'spouse_name'] as const) if (f[k].trim()) body[k] = f[k].trim();
      const need = (['gender', 'marital_status', 'occupation'] as const).filter((k) => !body[k]);
      if (need.length) throw required(need);
      await api('PATCH', `/customers/${p.id}`, body);
    }
    if (askAddress && addr) {
      const need = (['residence_years', 'ownership_status'] as const).filter((k) => !f[k]);
      if (need.length) throw required(need);
      const body: Record<string, unknown> = { address_type: 'present', residence_years: Number(f.residence_years), ownership_status: f.ownership_status };
      for (const k of ['door_number', 'street', 'area', 'village', 'city', 'district', 'state', 'pin_code', 'landmark'] as const) if (addr[k]) body[k] = addr[k];
      await api('PUT', `/customers/${p.id}/address`, body);
    }
    if (missing.has('household')) {
      const need = (['house', 'area_type', 'family_size', 'earning_members', 'customer_monthly_income', 'household_annual_income', 'loans'] as const).filter((k) => !f[k]);
      if (need.length) throw required(need);
      if (Number(f.earning_members) > Number(f.family_size)) throw new ApiError({ code: 'validation_failed', title: 'Some details need attention', status: 422, errors: [{ field: 'earning_members', message: 'Cannot be more than the family size' }] });
      await api('PUT', `/customers/${p.id}/household`, {
        family: p.family.map((m) => ({ serial_no: m.serial_no, full_name: m.full_name, age: m.age, relationship: m.relationship, is_earning: m.is_earning })),
        housing: { ...Object.fromEntries(HOUSE.map(([k]) => [k, k === f.house])), toilet_available: p.housing?.toilet_available ?? null },
        assets: p.assets.map((a) => ({ asset_type: a.asset_type })),
      });
      const has = f.loans === 'yes';
      await api('POST', `/customers/${p.id}/income-assessments`, {
        area_type: f.area_type, family_size: Number(f.family_size), earning_members: Number(f.earning_members), dependent_members: Number(f.family_size) - Number(f.earning_members),
        customer_monthly_income: money(f.customer_monthly_income), household_annual_income: money(f.household_annual_income),
        existing_loans: has ? [{ lender: f.lender, outstanding: money(f.outstanding), instalment: money(f.instalment) }] : [],
        no_existing_loans: !has, existing_monthly_obligations: has ? money(f.instalment) : '0.00',
      });
    }
    // Before the nominee: once the last part is saved this form closes, and an error would be lost.
    if (f.account_number && p.bank_accounts.length === 0) await api('POST', `/customers/${p.id}/bank-accounts`, { account_holder_name: p.full_name, account_number: f.account_number, bank_name: f.bank_name, ifsc: f.ifsc, is_primary: true });
    if (missing.has('nominee')) {
      const need = (['full_name', 'relationship', 'age'] as const).filter((k) => !f[k].trim());
      if (need.length) throw required(need);
      await api('POST', `/customers/${p.id}/nominees`, { full_name: f.full_name.trim(), relationship: f.relationship.trim(), age: Number(f.age), ...(f.phone ? { phone: f.phone } : {}) });
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await save();
    } catch (err) {
      setError(err instanceof ApiError ? err : new ApiError({ code: 'client', title: (err as Error).message, status: 0 }));
    } finally {
      // Also after an error: the parts already saved must not be sent twice.
      await onSaved();
      setBusy(false);
    }
  };

  const part = (title: string, children: ReactNode) => (
    <fieldset>
      <legend className="mb-2 text-sm font-semibold text-primary">{title}</legend>
      <div className="grid gap-x-4 gap-y-3 md:grid-cols-2 xl:grid-cols-3">{children}</div>
    </fieldset>
  );
  if (notices.error) return <ErrorState error={notices.error} onRetry={notices.reload} />;
  const married = ['married', 'widow'].includes(f.marital_status);
  const spouse = p.spouse_name ?? f.spouse_name;
  return (
    <Card className="mb-4">
      <h2 className="text-lg font-semibold">{missing.size === 1 && missing.has('consent') ? 'Only the consent is left' : 'Only these are left'}</h2>
      <p className="mb-4 text-sm text-muted">Everything read from the Aadhaar is already filled in.</p>
      <form onSubmit={(e) => void submit(e)} noValidate className="space-y-5">
        {missing.has('personal') && part('About the person', <>
          {!p.gender && <Field label="Gender" required error={fe.gender}><Select value={f.gender} onChange={set('gender')}><option value="">Choose</option><option value="female">Female</option><option value="male">Male</option><option value="other">Other</option><option value="undisclosed">Prefer not to say</option></Select></Field>}
          <Field label="Marital status" required error={fe.marital_status}><Select value={f.marital_status} onChange={set('marital_status')}><option value="">Choose</option><option value="married">Married</option><option value="single">Single</option><option value="widow">Widow</option><option value="divorced">Divorced</option></Select></Field>
          <Field label="Occupation" required error={fe.occupation}><Input value={f.occupation} onChange={set('occupation')} /></Field>
          {married && !p.spouse_name && <Field label="Husband’s / wife’s name" error={fe.spouse_name}><Input value={f.spouse_name} onChange={set('spouse_name')} /></Field>}
        </>)}
        {(askAddress || missing.has('household')) && part('Home and family', <>
          {askAddress && <>
            <Field label="Years at this address" required error={fe.residence_years}><Input inputMode="numeric" maxLength={2} value={f.residence_years} onChange={set('residence_years', digits)} /></Field>
            <Field label="The house is" required error={fe.ownership_status}><Select value={f.ownership_status} onChange={set('ownership_status')}><option value="">Choose</option><option value="self_owned">Own</option><option value="rented">Rented</option><option value="parental">Parents’</option></Select></Field>
          </>}
          {missing.has('household') && <>
            <Field label="House type" required error={fe.house}><Select value={f.house} onChange={set('house')}><option value="">Choose</option>{HOUSE.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select></Field>
            <Field label="Area" required error={fe.area_type}><Select value={f.area_type} onChange={set('area_type')}><option value="">Choose</option><option value="rural">Rural</option><option value="urban">Urban</option></Select></Field>
            <Field label="Family size" hint="Counting this person" required error={fe.family_size}><Input inputMode="numeric" maxLength={2} value={f.family_size} onChange={set('family_size', digits)} /></Field>
            <Field label="How many of them earn" required error={fe.earning_members}><Input inputMode="numeric" maxLength={2} value={f.earning_members} onChange={set('earning_members', digits)} /></Field>
          </>}
        </>)}
        {missing.has('household') && part('Income', <>
          <Field label="Own income a month (₹)" required error={fe.customer_monthly_income}><Input inputMode="decimal" value={f.customer_monthly_income} onChange={set('customer_monthly_income')} /></Field>
          <Field label="Whole family’s income a year (₹)" required error={fe.household_annual_income}><Input inputMode="decimal" value={f.household_annual_income} onChange={set('household_annual_income')} /></Field>
          <Field label="Any other loan now?" required error={fe.loans}><Select value={f.loans} onChange={set('loans')}><option value="">Choose</option><option value="no">No</option><option value="yes">Yes</option></Select></Field>
          {f.loans === 'yes' && <>
            <Field label="Lender" required error={fe['existing_loans.0.lender']}><Input value={f.lender} onChange={set('lender')} /></Field>
            <Field label="Balance to pay (₹)" required error={fe['existing_loans.0.outstanding']}><Input inputMode="decimal" value={f.outstanding} onChange={set('outstanding')} /></Field>
            <Field label="Paid each month (₹)" required error={fe['existing_loans.0.instalment']} hint="More than one loan? Add up the balances and payments, and name the lenders."><Input inputMode="decimal" value={f.instalment} onChange={set('instalment')} /></Field>
          </>}
        </>)}
        {missing.has('nominee') && (
          <div>
            {part('Nominee', <>
              <Field label="Nominee name" required error={fe.full_name}><Input value={f.full_name} onChange={set('full_name')} /></Field>
              <Field label="Relationship" required error={fe.relationship}><Input value={f.relationship} onChange={set('relationship')} /></Field>
              <Field label="Nominee age" required error={fe.age}><Input inputMode="numeric" maxLength={3} value={f.age} onChange={set('age', digits)} /></Field>
              <Field label="Nominee mobile" error={fe.phone}><Input inputMode="numeric" maxLength={10} value={f.phone} onChange={set('phone', digits)} /></Field>
            </>)}
            {spouse && !f.full_name && <button type="button" className="mt-1 min-h-11 text-sm text-primary underline" onClick={() => setF((x) => ({ ...x, full_name: spouse, relationship: p.gender === 'female' ? 'Husband' : p.gender === 'male' ? 'Wife' : 'Spouse' }))}>Use {spouse}</button>}
          </div>
        )}
        {p.bank_accounts.length === 0 && part('Bank account (optional now)', <>
          <Field label="Account number" error={fe.account_number} hint="Stored encrypted"><Input inputMode="numeric" autoComplete="off" value={f.account_number} onChange={set('account_number', digits)} /></Field>
          <Field label="Bank name" error={fe.bank_name}><Input value={f.bank_name} onChange={set('bank_name')} /></Field>
          <Field label="IFSC" error={fe.ifsc}><Input maxLength={11} value={f.ifsc} onChange={set('ifsc', (v) => v.toUpperCase())} /></Field>
        </>)}
        {consents.length > 0 && (
          <fieldset className="rounded-card border border-warning/40 bg-warning/10 p-3 text-sm">
            <legend className="px-1 text-sm font-semibold">Consent</legend>
            <p>The approved notice text is not confirmed yet (Q-53). Read the printed notice to the person, then tick what they agree to.</p>
            {consents.map((c) => (
              <label key={c.key} className="flex min-h-11 items-center gap-2"><input type="checkbox" className="size-5" checked={agreed.has(c.key)} onChange={(e) => setAgreed((x) => { const n = new Set(x); if (e.target.checked) n.add(c.key); else n.delete(c.key); return n; })} />{c.label}{c.required && ' (required)'} <span className="font-mono text-xs text-muted">{notices.data?.[c.key]}</span></label>
            ))}
            {consents.some((c) => !c.required && !agreed.has(c.key)) && <p className="text-muted">Without the ticks marked “needed for a loan”, registration stays open and a loan cannot be approved.</p>}
            <Select aria-label="Notice language" className="mt-1 max-w-xs" value={language} onChange={(e) => setLanguage(e.target.value as 'ta' | 'en')}><option value="ta">Read in Tamil</option><option value="en">Read in English</option></Select>
          </fieldset>
        )}
        <FormError error={error} />
        <Button type="submit" variant="primary" busy={busy} disabled={consents.length > 0 && !notices.data} className="w-full md:w-auto">Save and finish</Button>
      </form>
    </Card>
  );
}

const required = (fields: readonly string[]) => new ApiError({ code: 'validation_failed', title: 'Fill in the fields marked below', status: 422, errors: fields.map((field) => ({ field, message: 'Needed' })) });
