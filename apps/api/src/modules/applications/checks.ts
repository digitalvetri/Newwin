import { VERIFICATION_TYPES, counted, rupees, type FieldError, type VerificationType } from '@newwin/contracts';
import Decimal from 'decimal.js';
import { sql } from 'kysely';
import { tooYoung } from '../../common/age';
import type { Executor } from '../../db/database';
import { aadhaarOf } from '../verifications/aadhaar-rule';
import { isMockResult, shownAs } from '../verifications/shown';

/** What v_customer_ready can miss (C-08), in words, with the box of the form it belongs to. */
const READY_WORDS: Record<string, [field: string, words: string]> = {
  personal: ['personal', 'gender, marital status and occupation are needed'],
  photo: ['photo', 'photograph missing'],
  consent: ['consent', 'loan processing consent missing'],
  second_id: ['second_id', 'a second ID with its photo is missing'],
  address: ['address', 'present address missing, with the years there and whose house it is'],
  income: ['income', 'income assessment missing'],
  co_borrower: ['co_borrower', 'co-borrower missing'],
  co_borrower_id: ['co_borrower', 'the co-borrower\'s photo ID is missing'],
  co_borrower_signature: ['co_borrower', 'the co-borrower\'s signature is missing'],
};

/** Statuses that end a check for §15.2 "Verification Completed": the admin sees each result. */
export const FINAL_STATUSES = ['verified', 'rejected', 'expired'] as const;

type Gap = { field: string; message: string };

/**
 * What still stops a loan for each of these people (C-08, C-19): not active, too young, not "Ready for loan",
 * no PAN where the product needs one, or a paper the virus scan has not passed. Empty means ready.
 */
export async function gaps(db: Executor, ids: string[], o: { pan: boolean; minimumAge: number | null; refuseMock: boolean }): Promise<Map<string, Gap[]>> {
  const out = new Map<string, Gap[]>(ids.map((id) => [id, []]));
  if (!ids.length) return out;
  const people = await db.selectFrom('customers').select(['id', 'status', 'date_of_birth']).where('id', 'in', ids).execute();
  const ready = await db.selectFrom('v_customer_ready').select(['customer_id', 'missing']).where('customer_id', 'in', ids).execute();
  const pans = o.pan ? await db.selectFrom('customer_identifiers').select('customer_id').where('customer_id', 'in', ids).where('id_type', '=', 'pan').where('superseded_at', 'is', null).execute() : [];
  // Files the loan rests on that the virus scan has not passed.
  const unsafe = await db
    .selectFrom('customer_documents as d')
    .innerJoin('files as f', 'f.id', 'd.file_id')
    .select(['d.customer_id', 'd.document_type', 'f.scan_status'])
    .where('d.customer_id', 'in', ids)
    .where('d.is_current', '=', true)
    .where('f.scan_status', '!=', 'clean')
    .execute();
  const aadhaar = await aadhaarOf(db, ids, o.refuseMock);
  for (const p of people) {
    const add = (field: string, message: string) => out.get(p.id)!.push({ field, message });
    if (p.status !== 'active') add('personal', 'the customer record is not active');
    const age = o.minimumAge === null ? null : tooYoung(String(p.date_of_birth), o.minimumAge);
    if (age) add('date_of_birth', age);
    // The same list the customer page shows. The Aadhaar has its own words below.
    for (const k of ready.find((x) => x.customer_id === p.id)?.missing ?? []) {
      const words = READY_WORDS[k];
      if (words) add(words[0], words[1]);
    }
    if (o.pan && !pans.some((x) => x.customer_id === p.id)) add('pan', 'this product needs a PAN');
    for (const d of unsafe.filter((x) => x.customer_id === p.id)) add('documents', `${d.document_type.replace(/_/g, ' ')} ${d.scan_status === 'pending' ? 'is still being virus-scanned' : 'failed the virus scan'}`);
    const why = aadhaar.get(p.id)?.why;
    if (why) add('aadhaar', why);
  }
  return out;
}

/**
 * C-08: a person who comes back for another loan is ready already and is asked once "Is anything changed?"
 * about address, income and other loans. Asked until the income is confirmed after their last loan.
 */
export async function askChanged(db: Executor, ids: string[], applicationId: string | null): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const r = await sql<{ id: string }>`
    SELECT l.customer_id AS id FROM loans l WHERE l.customer_id = ANY(${ids}::uuid[]) AND l.application_id IS DISTINCT FROM ${applicationId}::uuid
     GROUP BY l.customer_id
    HAVING max(l.sanctioned_at) > coalesce((SELECT max(i.assessed_at) FROM income_assessments i WHERE i.customer_id = l.customer_id), '-infinity')`.execute(db);
  return new Set(r.rows.map((x) => x.id));
}

export interface MemberState {
  application_member_id: string;
  customer_id: string;
  customer_code: string;
  full_name: string;
  photo_file_id: string | null;
  requested_amount: string;
  tenure_weeks: number;
  purpose: string;
  sanctioned_amount: string | null;
  sanctioned_tenure_weeks: number | null;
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
  verificationsDone: boolean;
}

/**
 * §15.3 submission checks, all evaluated together so the screen can list every problem at once,
 * each with its field and the member it belongs to. Also returns each member's "missing" list
 * for the member cards (§10.3 "Completeness") and whether every required check is final.
 */
export async function evaluate(
  db: Executor,
  appId: string,
  opts: { minimumMembers: number | null; minimumAge: number | null; refuseMock: boolean },
): Promise<Evaluation> {
  const app = await db
    .selectFrom('loan_applications as a')
    .innerJoin('loan_products as p', 'p.id', 'a.product_id')
    .select([
      'a.id',
      'a.loan_type',
      'a.group_id',
      'a.requested_total',
      'a.interest_policy_id',
      'a.created_at',
      'p.is_active',
      'p.required_verifications',
      'p.pan_needed',
      'p.id as product_id',
    ])
    .where('a.id', '=', appId)
    .executeTakeFirstOrThrow();
  const errors: FieldError[] = [];
  const warnings: { code: string; message: string }[] = [];
  const err = (field: string, message: string, member_id?: string) => errors.push(member_id ? { field, message, member_id } : { field, message });

  // 1. Product active, amount and count are options. One already sent keeps its own terms, whatever the product became (C-14).
  const sent = app.interest_policy_id !== null;
  if (!app.is_active && !sent) err('product_id', 'This product is turned off');
  const options = await db.selectFrom('loan_product_options').select(['option_type', 'value']).where('product_id', '=', app.product_id).where('is_active', '=', true).where('option_set', '=', 'product').execute();
  const amounts = options.filter((o) => o.option_type === 'amount').map((o) => o.value);
  const tenures = new Set(options.filter((o) => o.option_type === 'tenure_weeks').map((o) => Number(o.value)));
  const largest = [...amounts].reduce((m, v) => Decimal.max(m, v), new Decimal(0));

  const rows = await db
    .selectFrom('application_members as m')
    .innerJoin('customers as c', 'c.id', 'm.customer_id')
    .select(['m.id', 'm.customer_id', 'm.requested_amount', 'm.tenure_weeks', 'm.purpose', 'm.sanctioned_amount', 'm.sanctioned_tenure_weeks', 'm.member_status', 'm.cycle_type', 'm.member_application_no', 'c.customer_code', 'c.full_name', 'c.photo_file_id'])
    .where('m.application_id', '=', appId)
    .where('m.member_status', '!=', 'removed')
    .orderBy('m.member_application_no')
    .execute();
  if (rows.length === 0) err('members', app.loan_type === 'group' ? 'Add the members and their amounts' : 'Choose the borrower');
  const ids = rows.map((r) => r.customer_id);
  const none = ['00000000-0000-0000-0000-000000000000'];
  const q = ids.length ? ids : none;

  const notReady = await gaps(db, ids, { pan: app.pan_needed, minimumAge: opts.minimumAge, refuseMock: opts.refuseMock });
  const ask = await askChanged(db, ids, appId);
  // §15.2: the checks the product requires (Q-55), each member's latest of each type. Walk-in
  // checks have no customer_id and never match here. The Aadhaar is needed for every loan (A6).
  const productChecks = (app.required_verifications ?? []).filter((t): t is VerificationType => (VERIFICATION_TYPES as readonly string[]).includes(t));
  const required: VerificationType[] = ['aadhaar', ...productChecks.filter((t) => t !== 'aadhaar')];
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
    if (!sent && new Decimal(r.requested_amount).gt(largest)) miss('requested_amount', `${name}: ${rupees(r.requested_amount)} is above the largest loan of this product, ${rupees(largest.toFixed(2))}`);
    if (!sent && !tenures.has(r.tenure_weeks)) miss('tenure_weeks', `${name}: ${r.tenure_weeks} is not one of this product's numbers of payments`);
    // Ready for a loan (C-08): the same list the customer page shows.
    for (const g of notReady.get(r.customer_id) ?? []) {
      miss(g.field, `${name}: ${g.message}`);
      if (g.field === 'aadhaar') verificationsDone = false;
    }
    if (ask.has(r.customer_id)) miss('income', `${name}: is anything changed since the last loan?`);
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
      tenure_weeks: r.tenure_weeks,
      purpose: r.purpose,
      sanctioned_amount: r.sanctioned_amount,
      sanctioned_tenure_weeks: r.sanctioned_tenure_weeks,
      member_status: r.member_status,
      cycle_type: r.cycle_type,
      member_application_no: r.member_application_no,
      missing: [...new Set(missing)],
      checks,
    });
  }

  if (app.loan_type === 'group' && app.group_id) {
    const g = await db.selectFrom('groups').select(['photo_file_id', 'status']).where('id', '=', app.group_id).executeTakeFirstOrThrow();
    if (!g.photo_file_id) warnings.push({ code: 'group_photo', message: 'The group photo is still needed before GRT is done' });
    if (g.status === 'dissolved') err('group', 'This group is dissolved');
    // 8. Member count matches, and allocations add up.
    const active = await db.selectFrom('group_members').select(['id', 'customer_id']).where('group_id', '=', app.group_id).where('left_on', 'is', null).execute();
    for (const r of rows) {
      if (!active.some((a) => a.customer_id === r.customer_id)) err('members', `${r.full_name} is no longer an active member of the group`, r.id);
    }
    if (active.length !== rows.length) err('members', `The group has ${counted(active.length, 'active member')} but ${rows.length} ${rows.length === 1 ? 'is' : 'are'} on this application`);
    if (opts.minimumMembers !== null && rows.length < opts.minimumMembers) err('members', `A group needs ${opts.minimumMembers} members or more; this one has ${rows.length}`);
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
  }
  // Written together, so a difference is a fault, and the loan must not go on with it.
  if (rows.length && !allocated.eq(app.requested_total)) err('requested_total', `The members' amounts add up to ${rupees(allocated.toFixed(2))}, the loan total is ${rupees(app.requested_total)}`);
  // 11. Strong duplicates (same PAN, Voter ID or bank account) are refused when entered
  // (customers.service, 409 duplicate_strong), so none can be unresolved here.

  return { errors, warnings, members, verificationsDone };
}

/**
 * What changed after an application was sent in and must be settled before it is approved: the Aadhaar
 * (A6 "Aadhaar first"), the age, and any required check that was opened again, e.g. by a new picture.
 */
export async function reopened(db: Executor, appId: string, opts: { minimumAge: number | null; refuseMock: boolean }): Promise<FieldError[]> {
  const ev = await evaluate(db, appId, { minimumMembers: null, ...opts });
  const checks = ev.members.flatMap((m) =>
    m.checks
      .filter((c) => c.type !== 'aadhaar' && !(FINAL_STATUSES as readonly string[]).includes(c.status))
      .map((c) => ({ field: 'checks', message: `${m.full_name}: the ${c.type.replace(/_/g, ' ')} check ${c.shown === 'not_checked' ? 'was a MOCK and does not count' : 'is not finished'}`, member_id: m.application_member_id })),
  );
  return [...ev.errors.filter((e) => e.field === 'aadhaar' || e.field === 'date_of_birth'), ...checks];
}
