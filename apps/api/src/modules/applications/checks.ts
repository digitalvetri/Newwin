import { VERIFICATION_TYPES, counted, type CorrectionField, type FieldError, type VerificationType } from '@newwin/contracts';
import Decimal from 'decimal.js';
import { tooYoung } from '../../common/age';
import type { Executor } from '../../db/database';
import { aadhaarOf } from '../verifications/aadhaar-rule';
import { isMockResult, shownAs } from '../verifications/shown';

/** Documents each check needs on file before submission (§15.3 check 4). */
export const DOCUMENTS_FOR_CHECK: Record<VerificationType, string[]> = {
  aadhaar: ['aadhaar_front', 'aadhaar_back'],
  pan: ['pan'],
  voter_id: ['voter_id_front', 'voter_id_back'],
  credit_bureau: [],
  bank_account: [],
  business_document: [],
};

/** Statuses that end a check for §15.2 "Verification Completed": the admin sees each result. */
export const FINAL_STATUSES = ['verified', 'rejected', 'expired'] as const;

/** A flagged item also opens what depends on it (§15.4). */
export const DEPENDS: Partial<Record<CorrectionField, CorrectionField[]>> = {
  requested_total: ['requested_amount'],
  requested_amount: ['requested_total'],
  members: ['requested_amount', 'requested_total', 'nominee', 'guarantor'],
};

export interface MemberState {
  application_member_id: string;
  customer_id: string;
  customer_code: string;
  full_name: string;
  photo_file_id: string | null;
  requested_amount: string;
  member_status: string;
  cycle_type: string;
  member_application_no: string;
  missing: string[];
  /** `shown` is the status in the words people see (R-01). */
  checks: { type: string; status: string; shown: string }[];
}

export interface Evaluation {
  errors: FieldError[];
  warnings: { code: string; message: string }[];
  members: MemberState[];
  allocated: string;
  difference: string;
  verificationsDone: boolean;
}

const rupees = (d: Decimal) => `₹${d.abs().toFixed(2)}`;

/**
 * §15.3 submission checks, all evaluated together so the screen can list every problem at once,
 * each with its field and the member it belongs to. Also returns each member's "missing" list
 * for the member cards (§10.3 "Completeness") and whether every required check is final.
 */
export async function evaluate(
  db: Executor,
  appId: string,
  opts: { groupSizeLimits: { min: number; max: number } | null; minimumAge: number | null; refuseMock: boolean },
): Promise<Evaluation> {
  const app = await db
    .selectFrom('loan_applications as a')
    .innerJoin('loan_products as p', 'p.id', 'a.product_id')
    .select([
      'a.id',
      'a.loan_type',
      'a.group_id',
      'a.requested_total',
      'a.tenure_weeks',
      'a.created_at',
      'p.is_active',
      'p.guarantor_required',
      'p.allocation_must_match_total',
      'p.required_verifications',
      'p.id as product_id',
    ])
    .where('a.id', '=', appId)
    .executeTakeFirstOrThrow();
  const errors: FieldError[] = [];
  const warnings: { code: string; message: string }[] = [];
  const err = (field: string, message: string, member_id?: string) => errors.push(member_id ? { field, message, member_id } : { field, message });

  // 1. Product active, amount and duration are options.
  if (!app.is_active) err('product_id', 'This product is not active yet');
  const options = await db.selectFrom('loan_product_options').select(['option_type', 'value']).where('product_id', '=', app.product_id).where('is_active', '=', true).where('option_set', '=', 'crm_requested').execute();
  const amounts = new Set(options.filter((o) => o.option_type === 'amount').map((o) => new Decimal(o.value).toFixed(2)));
  const tenures = new Set(options.filter((o) => o.option_type === 'tenure_weeks').map((o) => Number(o.value)));
  if (!tenures.has(Number(app.tenure_weeks))) err('tenure_weeks', `${counted(Number(app.tenure_weeks), 'week')} is not one of this product's durations`);

  const rows = await db
    .selectFrom('application_members as m')
    .innerJoin('customers as c', 'c.id', 'm.customer_id')
    .select(['m.id', 'm.customer_id', 'm.requested_amount', 'm.member_status', 'm.cycle_type', 'm.member_application_no', 'm.nominee_id', 'm.guarantor_id', 'c.customer_code', 'c.full_name', 'c.photo_file_id', 'c.gender', 'c.marital_status', 'c.occupation', 'c.status', 'c.date_of_birth'])
    .where('m.application_id', '=', appId)
    .where('m.member_status', '!=', 'removed')
    .orderBy('m.member_application_no')
    .execute();
  if (rows.length === 0) err('members', app.loan_type === 'group' ? 'Add the members and their amounts' : 'Choose the borrower');
  const ids = rows.map((r) => r.customer_id);
  const none = ['00000000-0000-0000-0000-000000000000'];
  const q = ids.length ? ids : none;

  const [addresses, docs, consents, nominees, guarantors, incomes] = await Promise.all([
    db.selectFrom('customer_addresses').select('customer_id').where('customer_id', 'in', q).where('is_current', '=', true).where('address_type', '=', 'present').execute(),
    db
      .selectFrom('customer_documents as d')
      .innerJoin('files as f', 'f.id', 'd.file_id')
      .select(['d.customer_id', 'd.document_type', 'f.scan_status'])
      .where('d.customer_id', 'in', q)
      .where('d.is_current', '=', true)
      .execute(),
    db.selectFrom('consent_records').select(['customer_id', 'purpose']).where('customer_id', 'in', q).where('withdrawn_at', 'is', null).where((eb) => eb.or([eb('expires_at', 'is', null), eb('expires_at', '>', new Date())])).execute(),
    db.selectFrom('nominees').select(['id', 'customer_id']).where('customer_id', 'in', q).where('is_current', '=', true).execute(),
    db.selectFrom('guarantors').select(['id', 'customer_id']).where('customer_id', 'in', q).where('is_current', '=', true).execute(),
    db.selectFrom('income_assessments').select(['customer_id', 'assessed_at']).where('customer_id', 'in', q).execute(),
  ]);
  // §15.2: the checks the product requires (Q-55), each member's latest of each type. Walk-in
  // checks have no customer_id and never match here. The Aadhaar is needed for every loan (A6).
  const productChecks = (app.required_verifications ?? []).filter((t): t is VerificationType => (VERIFICATION_TYPES as readonly string[]).includes(t));
  const required: VerificationType[] = ['aadhaar', ...productChecks.filter((t) => t !== 'aadhaar')];
  const aadhaar = await aadhaarOf(db, ids, opts.refuseMock);
  const verifications = await db
    .selectFrom('verifications')
    .select(['customer_id', 'verification_type', 'status', 'reviewed_by', isMockResult('verifications.id').as('is_mock')])
    .where('customer_id', 'in', q)
    .where('verification_type', 'in', required)
    .orderBy('created_at', 'desc')
    .orderBy('id')
    .execute();
  let verificationsDone = true;
  const members: MemberState[] = [];
  let allocated = new Decimal(0);

  for (const r of rows) {
    const missing: string[] = [];
    const miss = (field: string, message: string) => {
      missing.push(field);
      err(field, message, r.id);
    };
    const name = r.full_name;
    allocated = allocated.plus(r.requested_amount);
    if (!amounts.has(new Decimal(r.requested_amount).toFixed(2))) {
      miss('requested_amount', amounts.size ? `${name}: ${rupees(new Decimal(r.requested_amount))} is not one of this product's amounts` : `${name}: no amount options are confirmed for this product (Q-22)`);
    }
    if (r.status !== 'active') miss('personal', `${name}: the customer record is not active`);
    const age = opts.minimumAge === null ? null : tooYoung(String(r.date_of_birth), opts.minimumAge);
    if (age) miss('date_of_birth', `${name}: ${age}`);
    // 2. Required customer fields (the registration wizard's own completeness rules, Slice 3).
    if (!r.gender || !r.marital_status || !r.occupation) miss('personal', `${name}: gender, marital status and occupation are needed`);
    if (!r.photo_file_id) miss('photo', `${name}: photograph missing`);
    if (!addresses.some((a) => a.customer_id === r.customer_id)) miss('address', `${name}: present address missing`);
    // 3. Loan processing consent.
    if (!consents.some((c) => c.customer_id === r.customer_id && c.purpose === 'loan_processing')) miss('consent', `${name}: loan processing consent missing`);
    // 4. Documents present and virus-scanned: Aadhaar (Slice 3 identity step) and those the required checks need.
    const mine = docs.filter((d) => d.customer_id === r.customer_id);
    const needDocs = new Set(['aadhaar_front', 'aadhaar_back', ...required.flatMap((t) => DOCUMENTS_FOR_CHECK[t] ?? [])]);
    for (const t of needDocs) {
      const d = mine.find((x) => x.document_type === t);
      if (!d) miss('documents', `${name}: ${t.replace(/_/g, ' ')} missing`);
      else if (d.scan_status !== 'clean') miss('documents', `${name}: ${t.replace(/_/g, ' ')} ${d.scan_status === 'pending' ? 'is still being virus-scanned' : 'failed the virus scan'}`);
    }
    // The Aadhaar itself was read from its QR, or accepted by the admin (A6 "Aadhaar first").
    const noAadhaar = aadhaar.get(r.customer_id)?.why;
    if (noAadhaar) {
      miss('aadhaar', `${name}: ${noAadhaar}`);
      verificationsDone = false;
    }
    // 5. Nominee.
    if (!nominees.some((n) => n.customer_id === r.customer_id)) miss('nominee', `${name}: nominee missing`);
    // 6. Income assessment recorded for this application. Repeat borrowers re-confirm it (§11.3, §11.4).
    const inc = incomes.filter((i) => i.customer_id === r.customer_id);
    if (!inc.length) miss('income', `${name}: income assessment missing`);
    else if (r.cycle_type === 'repeat' && !inc.some((i) => new Date(i.assessed_at) >= new Date(app.created_at))) miss('income', `${name}: confirm income again for this repeat loan`);
    // 7. Guarantor when the product needs one. Unset (Q-30) is reported, not enforced.
    if (app.guarantor_required === true && !guarantors.some((g) => g.customer_id === r.customer_id)) miss('guarantor', `${name}: guarantor missing`);

    const checks = required.map((t) => {
      const v = verifications.find((x) => x.customer_id === r.customer_id && x.verification_type === t) ?? { status: 'not_submitted', reviewed_by: null, is_mock: false };
      const status = opts.refuseMock && v.is_mock && v.status === 'verified' ? 'not_submitted' : (v.status as string);
      return { type: t as string, status, shown: shownAs(v) };
    });
    if (checks.some((c) => !(FINAL_STATUSES as readonly string[]).includes(c.status))) verificationsDone = false;
    members.push({
      application_member_id: r.id,
      customer_id: r.customer_id,
      customer_code: r.customer_code,
      full_name: r.full_name,
      photo_file_id: r.photo_file_id,
      requested_amount: r.requested_amount,
      member_status: r.member_status,
      cycle_type: r.cycle_type,
      member_application_no: r.member_application_no,
      missing: [...new Set(missing)],
      checks,
    });
  }
  if (app.guarantor_required === null) warnings.push({ code: 'guarantor_rule_unconfirmed', message: 'Whether this product needs a guarantor is not confirmed (Q-30).' });
  if (!productChecks.length) warnings.push({ code: 'required_checks_unconfirmed', message: 'No checks are set as required for this product yet (Q-55).' });

  // Individual loans: the amount is the borrower's amount.
  const total = new Decimal(app.requested_total);
  const difference = total.minus(allocated);

  if (app.loan_type === 'group' && app.group_id) {
    const g = await db.selectFrom('groups').select(['photo_file_id', 'status']).where('id', '=', app.group_id).executeTakeFirstOrThrow();
    if (!g.photo_file_id) err('group.photo', 'Add the group photograph');
    if (g.status === 'dissolved') err('group', 'This group is dissolved');
    // 8. Member count matches, and allocations add up.
    const active = await db.selectFrom('group_members').select(['id', 'customer_id']).where('group_id', '=', app.group_id).where('left_on', 'is', null).execute();
    for (const r of rows) {
      if (!active.some((a) => a.customer_id === r.customer_id)) err('members', `${r.full_name} is no longer an active member of the group`, r.id);
    }
    if (active.length !== rows.length) err('members', `The group has ${counted(active.length, 'active member')} but ${rows.length} ${rows.length === 1 ? 'is' : 'are'} on this application`);
    if (opts.groupSizeLimits) {
      const { min, max } = opts.groupSizeLimits;
      if (rows.length < min || rows.length > max) err('members', `A group needs ${min} to ${max} members; this one has ${rows.length}`);
    } else {
      warnings.push({ code: 'group_size_unconfirmed', message: 'Group size limits are not confirmed (Q-33); no limit was applied.' });
    }
    if (app.allocation_must_match_total && rows.length && !difference.isZero()) {
      err('requested_total', `Member amounts add up to ${rupees(allocated)}, the group total is ${rupees(total)}: ${rupees(difference)} ${difference.isPositive() ? 'short' : 'over'}`);
    }
    // 9. Exactly one leader, who borrows on this application. The database allows only one.
    const leader = await db
      .selectFrom('group_leaders as l')
      .innerJoin('group_members as gm', 'gm.id', 'l.group_member_id')
      .select(['gm.customer_id'])
      .where('l.group_id', '=', app.group_id)
      .where('l.effective_to', 'is', null)
      .executeTakeFirst();
    if (!leader) err('leader', 'Choose the group leader');
    else if (!rows.some((r) => r.customer_id === leader.customer_id)) err('leader', 'The leader must be one of the members on this application');
  } else if (rows.length && !difference.isZero()) {
    err('requested_total', 'The amount and the borrower\'s amount differ');
  }
  // 11. Strong duplicates (same PAN, Voter ID or bank account) are refused when entered
  // (customers.service, 409 duplicate_strong), so none can be unresolved here.

  return { errors, warnings, members, allocated: allocated.toFixed(2), difference: difference.toFixed(2), verificationsDone };
}

/**
 * What changed after an application was sent in and must be settled before it is approved: the Aadhaar
 * (A6 "Aadhaar first"), the age, and any required check that was opened again, e.g. by a new picture.
 */
export async function reopened(db: Executor, appId: string, opts: { minimumAge: number | null; refuseMock: boolean }): Promise<FieldError[]> {
  const ev = await evaluate(db, appId, { groupSizeLimits: null, ...opts });
  const checks = ev.members.flatMap((m) =>
    m.checks
      .filter((c) => c.type !== 'aadhaar' && !(FINAL_STATUSES as readonly string[]).includes(c.status))
      .map((c) => ({ field: 'checks', message: `${m.full_name}: the ${c.type.replace(/_/g, ' ')} check ${c.shown === 'not_checked' ? 'was a MOCK and does not count' : 'is not finished'}`, member_id: m.application_member_id })),
  );
  return [...ev.errors.filter((e) => e.field === 'aadhaar' || e.field === 'date_of_birth'), ...checks];
}
