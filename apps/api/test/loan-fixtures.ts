/**
 * Builds active DUMMY loans through the real API (Slices 5 and 6): five borrowers in Agent A's
 * scope, a group with photo and leader, submitted application on the DUMMY product's
 * own terms, approved with a re-check, every member sanctioned, each loan disbursed (paid by the DUMMY Credit Manager) on a past date chosen by the test, so instalments can already be due.
 * Signed documents before disbursement are switched off for the fixture only (setting
 * disbursement_required_signed_documents = []); the Slice 6 tests cover that rule.
 */
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { expect } from 'vitest';
import { FileStorage } from '../src/modules/files/file-storage';
import { VerificationsService } from '../src/modules/verifications/verifications.service';
import { DEMO_PASSWORD, officeSession, ownerQuery, type Harness, type Session } from './harness';

export const csrf = (s: Session) => ({ 'X-CSRF-Token': s.csrf });
let seq = 0;

export async function cleanFile(h: Harness, uploader: string, classification: string, mime = 'image/png') {
  // The bytes are really there, so a page that shows the picture works as in the app.
  const bytes = await sharp({ create: { width: 60, height: 60, channels: 3, background: '#d8cfc4' } }).png().toBuffer();
  const key = `dummy/${randomUUID()}`;
  await h.built.app.get(FileStorage).write(key, bytes);
  const [f] = await ownerQuery(
    h,
    `INSERT INTO files (storage_key, original_name, mime_type, size_bytes, sha256, classification, scan_status, uploaded_by)
     VALUES ($1, 'dummy', $2, 100, $3, $4, 'clean', $5) RETURNING id`,
    [key, mime, randomUUID().replace(/-/g, '').padEnd(64, '0'), classification, uploader],
  );
  return f.id as string;
}

/** A re-check lasts five minutes and is rate limited, so a session that just passed one is not asked again. */
const checkedAt = new WeakMap<Session, number>();
async function fresh(s: Session) {
  if (Date.now() - (checkedAt.get(s) ?? 0) < 120_000) return;
  await reauth(s);
  checkedAt.set(s, Date.now());
}

export async function reauth(s: Session) {
  const r = await s.agent.post('/api/v1/auth/reauth').set(csrf(s)).send({ password: DEMO_PASSWORD });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
}

export async function consent(h: Harness, customerId: string, purpose: string) {
  const [c] = await ownerQuery(h, `INSERT INTO consent_records (customer_id, purpose, notice_version, language, method, captured_by) VALUES ($1,$2,'DUMMY-1','en','in_app',$3) RETURNING id`, [customerId, purpose, h.ids.agentA]);
  return c.id as string;
}

/** The admin looked at this person's card and saved the last four digits (A6 "Aadhaar first"). DUMMY digits. */
export async function aadhaarByHand(h: Harness, customerId: string) {
  const c = await consent(h, customerId, 'aadhaar_verification');
  await ownerQuery(h, `INSERT INTO customer_identifiers (customer_id, id_type, masked_value) VALUES ($1,'aadhaar','XXXXXXXX8642')`, [customerId]);
  await ownerQuery(h, `INSERT INTO verifications (customer_id, verification_type, consent_id, status, method, reviewed_by, reviewed_at, review_remarks) VALUES ($1,'aadhaar',$2,'verified','manual',$3,now(),'DUMMY card compared')`, [customerId, c, h.ids.adminId]);
}

/**
 * Everything of the registration form (C-08) that a loan needs, for a customer who has the personal
 * part already: DUMMY address, second ID, income, consent, checked Aadhaar and co-borrower.
 */
export async function makeReady(h: Harness, id: string, by = h.ids.agentA) {
  seq += 1;
  await ownerQuery(h, `INSERT INTO customer_addresses (customer_id, door_number, street, city, pin_code, residence_years, ownership_status) VALUES ($1,$2,'DUMMY Street','DUMMY Town','600001',5,'rented')`, [id, String(seq)]);
  for (const t of ['aadhaar_front', 'aadhaar_back', 'pan']) {
    await ownerQuery(h, `INSERT INTO customer_documents (customer_id, document_type, file_id, uploaded_by, is_masked) VALUES ($1,$2,$3,$4,$5)`, [id, t, await cleanFile(h, by, 'identity'), by, t !== 'pan']);
  }
  await ownerQuery(h, `INSERT INTO customer_identifiers (customer_id, id_type, masked_value) VALUES ($1,'pan','XXXXXX234F')`, [id]);
  await ownerQuery(h, `INSERT INTO nominees (customer_id, full_name, relationship) VALUES ($1,'DUMMY Partner','spouse')`, [id]);
  await ownerQuery(
    h,
    `INSERT INTO co_borrowers (customer_id, full_name, relationship, age_at_capture, phone, agreed, id_type, id_file_id, signature_file_id, is_nominee, created_by) VALUES ($1,'DUMMY Partner','Husband',40,'9000000077',true,'voter_id',$2,$3,true,$4)`,
    [id, await cleanFile(h, by, 'identity'), await cleanFile(h, by, 'signed_document'), by],
  );
  await ownerQuery(h, `INSERT INTO income_assessments (customer_id, area_type, family_size, earning_members, dependent_members, customer_monthly_income, household_monthly_income, household_annual_income, assessed_by) VALUES ($1,'rural',4,2,2,10000,10000,120000,$2)`, [id, by]);
  await consent(h, id, 'loan_processing');
  await aadhaarByHand(h, id);
}

export async function completeCustomer(h: Harness, name: string, prefix: string) {
  seq += 1;
  const photo = await cleanFile(h, h.ids.agentA, 'photo');
  const [c] = await ownerQuery(
    h,
    `INSERT INTO customers (customer_code, organization_id, branch_id, center_id, full_name, date_of_birth, gender, marital_status, occupation, primary_mobile, photo_file_id, created_by)
     VALUES ($1,$2,$3,$4,$5,'1990-01-01','female','married','DUMMY tailoring',$6,$7,$8) RETURNING id`,
    [`NWC-${prefix}${String(seq).padStart(4, '0')}`, h.ids.organizationId, h.ids.branch1, h.ids.center1, name, `83${String(seq).padStart(8, '0')}`, photo, h.ids.agentA],
  );
  const id = c.id as string;
  await makeReady(h, id);
  return { id, panConsent: await consent(h, id, 'pan_verification') };
}

/** A product may still ask for a PAN check with a provider. Off for the DUMMY products until a test wants it. */
export const askPanCheck = (h: Harness) => ownerQuery(h, "UPDATE loan_products SET required_verifications = '{pan}' WHERE code LIKE 'DUMMY-%'");
export async function panChecks(h: Harness, s: Session, people: { id: string; panConsent: string }[]) {
  if (!(await ownerQuery(h, "SELECT 1 FROM loan_products WHERE code LIKE 'DUMMY-%' AND 'pan' = ANY(required_verifications)")).length) return;
  for (const p of people) expect((await s.agent.post('/api/v1/verifications').set(csrf(s)).send({ customer_id: p.id, verification_type: 'pan', consent_id: p.panConsent })).status).toBe(202);
  await h.built.app.get(VerificationsService).drain();
}

/**
 * Registers a customer the only way there is one (C-06): a walk-in whose Aadhaar was accepted. The
 * acceptance itself is tested elsewhere, so it is written straight to the database here.
 */
export async function register(h: Harness, s: Session, b: { full_name: string; date_of_birth: string; primary_mobile: string; branch_id: string; duplicate_ack?: boolean }): Promise<{ status: number; text: string; body: any }> {
  const { duplicate_ack, ...person } = b;
  const w = await s.agent.post('/api/v1/walk-ins').set(csrf(s)).send({ ...person, consent: { notice_version: 'DUMMY-v1', language: 'ta', method: 'in_app' } });
  if (w.status !== 201) return w;
  const id = w.body.data.id as string;
  const [c] = await ownerQuery(h, 'SELECT id FROM consent_records WHERE walk_in_id = $1', [id]);
  await ownerQuery(h, `INSERT INTO verifications (walk_in_id, verification_type, consent_id, status, method, reviewed_by, reviewed_at, review_remarks) VALUES ($1,'aadhaar',$2,'verified','manual',$3,now(),'DUMMY card compared')`, [id, c.id, h.ids.adminId]);
  await ownerQuery(h, "UPDATE walk_ins SET status = 'verified' WHERE id = $1", [id]);
  const r = await s.agent.post(`/api/v1/walk-ins/${id}/convert`).set(csrf(s)).send({ duplicate_ack: duplicate_ack ?? false });
  if (r.status === 201) r.body.data.id = r.body.data.customer_id;
  return r;
}

/** Family and income as the form sends it: a couple who both earn and two children. DUMMY figures. */
export const familyIncome = (over: object = {}) => ({
  area_type: 'rural',
  family: [
    { full_name: 'DUMMY Partner', relationship: 'Husband', age: 40, is_earning: true, work_place: 'DUMMY Mill', monthly_income: '6000.00' },
    { full_name: 'DUMMY Child One', relationship: 'Daughter', age: 12, is_earning: false },
    { full_name: 'DUMMY Child Two', relationship: 'Son', age: 9, is_earning: false },
  ],
  customer_monthly_income: '9000.00',
  household_monthly_income: '15000.00',
  has_existing_loans: false,
  existing_loans: [],
  ...over,
});

/** A repeat borrower's income is confirmed again after the application is made (§11.3). DUMMY figures, no other loans. */
export async function confirmIncome(s: Session, customerId: string, monthlyObligations = '0.00') {
  const none = monthlyObligations === '0.00';
  const r = await s.agent.put(`/api/v1/customers/${customerId}/family-income`).set(csrf(s)).send(familyIncome({ has_existing_loans: !none, existing_loans: none ? [] : [{ lender: 'DUMMY Bank', loan_amount: '20000.00', instalment: monthlyObligations }] }));
  expect(r.status, r.text).toBe(200);
}

// ---------- The loan form (C-22), CGT and GRT (C-23) ----------

type Body = { status: number; text: string; body: any };
export interface Sale {
  kind?: 'group' | 'individual' | 'business';
  productId: string;
  /** Each with their own amount and number of payments; the first leads the group. */
  members: { id: string; amount: string; times: number; purpose?: string }[];
  /** Group name; the DUMMY center 1 unless said otherwise. */
  name?: string;
  center?: string;
  branch?: string;
  photo?: boolean;
  over?: Record<string, unknown>;
}

export const saleMembers = (members: Sale['members']) => members.map((m) => ({ customer_id: m.id, amount: m.amount, times: m.times, purpose: 'Other', purpose_other: m.purpose ?? 'DUMMY working capital' }));

/** Changes something in a form as it is now, the way the page saves it. */
export async function saveSale(s: Session, id: string, change: Record<string, unknown> | ((data: any) => Record<string, unknown>)): Promise<Body> {
  const now = await s.agent.get(`/api/v1/sales/${id}`);
  if (now.status !== 200) return now;
  const { data, version } = now.body.data;
  return s.agent.put(`/api/v1/sales/${id}`).set(csrf(s)).send({ version, data: { ...data, ...(typeof change === 'function' ? change(data) : change) } });
}

/** Fills in the whole form. Not submitted yet. */
export async function fillSale(h: Harness, s: Session, o: Sale): Promise<Body & { id: string }> {
  const kind = o.kind ?? 'group';
  const started = await s.agent.post('/api/v1/sales').set(csrf(s)).send({ kind });
  expect(started.status, started.text).toBe(201);
  const id = started.body.data.id as string;
  const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  const group = {
    branch_id: o.branch ?? h.ids.branch1, center_id: o.center ?? h.ids.center1, name: o.name ?? `DUMMY Group ${id.slice(0, 6)}`, created_on: today, photo_file_id: o.photo === false ? null : await cleanFile(h, s.userId, 'photo'),
    cgt: { user_id: null, name: 'DUMMY Trainer', date: today, time: '10:00' }, leader_id: o.members[0]?.id ?? null, center_leader_id: o.members[0]?.id ?? null,
  };
  const r = await saveSale(s, id, (data) => ({ product_id: o.productId, agent_id: data.agent_id ?? h.ids.agentA, members: saleMembers(o.members), ...(kind === 'group' ? group : {}), ...o.over }));
  return Object.assign(r, { id });
}

/** "Submit application" on the form as it is now. */
export async function sendSale(s: Session, id: string): Promise<Body> {
  const now = await s.agent.get(`/api/v1/sales/${id}`);
  if (now.status !== 200) return now;
  return s.agent.post(`/api/v1/sales/${id}/submit`).set(csrf(s)).send({ version: now.body.data.version });
}

/** Filled in and submitted: the application, its group, and the state it is in. */
export async function makeSale(h: Harness, s: Session, o: Sale): Promise<{ saleId: string; appId: string; groupId: string; status: string; memberIds: string[] }> {
  const filled = await fillSale(h, s, o);
  expect(filled.status, filled.text).toBe(200);
  const sent = await sendSale(s, filled.id);
  expect(sent.status, sent.text).toBe(200);
  const { application_id: appId, group_id: groupId } = sent.body.data.result;
  const [a] = await ownerQuery(h, 'SELECT status FROM loan_applications WHERE id = $1', [appId]);
  const members = await ownerQuery(h, 'SELECT id FROM application_members WHERE application_id = $1 ORDER BY member_application_no', [appId]);
  return { saleId: filled.id, appId, groupId, status: a.status, memberIds: members.map((m) => m.id as string) };
}

/** CGT and GRT of a group, both today, by the Branch Manager: everybody came, and the houses are not pinned for a written reason. */
export async function holdTraining(h: Harness, groupId: string) {
  const s = await officeSession(h, 'manager');
  const ok = async (method: 'post' | 'put', path: string, body: object = {}) => {
    const r = await s.agent[method](`/api/v1${path}`).set(csrf(s)).send(body);
    expect(r.status, `${path} ${r.text}`).toBe(200);
    return r.body.data;
  };
  const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  await ok('post', `/groups/${groupId}/cgt-done`);
  const g = await ok('post', `/grt/${groupId}/date`, { date: today, time: '10:00', reason: 'DUMMY: held on the same day' });
  await ok('put', `/grt/${groupId}`, { members: g.members.map((m: { customer_id: string }) => ({ customer_id: m.customer_id, came: true, no_pin_reason: 'DUMMY: no signal there' })) });
  await ok('post', `/grt/${groupId}/done`);
}

/** The review an approval needs first. */
export async function startReview(h: Harness, admin: Session, appId: string) {
  const [a] = await ownerQuery(h, 'SELECT version FROM loan_applications WHERE id = $1', [appId]);
  const r = await admin.agent.post(`/api/v1/applications/${appId}/start-review`).set(csrf(admin)).send({ version: a.version });
  expect(r.status, r.text).toBe(200);
}

export interface ActiveLoan {
  id: string;
  loan_no: string;
  name: string;
}

export async function activeGroupLoans(
  h: Harness,
  s: { admin: Session; agentA: Session },
  o: { names: string[]; amount: string; weeks: number; disbursedAt: string; groupName: string; prefix: string } & Variations,
): Promise<{ groupId: string; loans: ActiveLoan[]; applicationId: string }> {
  const { admin, agentA } = s;
  const people = [];
  for (const n of o.names) people.push(await completeCustomer(h, n, o.prefix));
  await panChecks(h, agentA, people);
  const product = (await ownerQuery(h, "SELECT id FROM loan_products WHERE code = 'DUMMY-GROUP'"))[0].id;
  const sale = await makeSale(h, agentA, { productId: product, name: o.groupName, members: people.map((p, i) => ({ id: p.id, amount: o.amounts?.[i] ?? o.amount, times: o.weeks })) });
  expect(sale.status).toBe('verification_completed');
  const { groupId, appId } = sale;
  await holdTraining(h, groupId);
  await startReview(h, admin, appId);
  const loans = await approveAndDisburse(h, s, appId, o);
  return { groupId, loans, applicationId: appId };
}

/** Per-member differences for scenario E1; by default every member gets o.amount and all succeed. */
interface Variations {
  /** Requested and sanctioned amount per member, in member order. */
  amounts?: string[];
  /** Member indexes the admin rejects, with a reason. */
  reject?: number[];
  /** Member indexes whose transfer fails (the loan stays sanctioned). */
  failTransfer?: number[];
  /** Stop after the approval: the money is not given. */
  payLater?: boolean;
}

/**
 * Approves every member of a submitted application under review on the product's own terms, then disburses
 * each loan (paid by the DUMMY Credit Manager) on the test's date. The first due date follows by itself (C-14).
 */
export async function approveAndDisburse(
  h: Harness,
  s: { admin: Session },
  appId: string,
  o: { amount: string; weeks: number; disbursedAt: string; prefix: string } & Variations,
): Promise<ActiveLoan[]> {
  const amountOf = (i: number) => o.amounts?.[i] ?? o.amount;
  const { admin } = s;
  const credit = await officeSession(h, 'credit');

  await fresh(admin);
  const members = (await ownerQuery(h, 'SELECT id FROM application_members WHERE application_id = $1 ORDER BY member_application_no', [appId])).map((r) => r.id as string);
  const version = (await ownerQuery(h, 'SELECT version FROM loan_applications WHERE id = $1', [appId]))[0].version;
  const ap = await admin.agent
    .post(`/api/v1/applications/${appId}/approve`)
    .set(csrf(admin))
    .send({
      members: members.map((id, i) => (o.reject?.includes(i) ? { application_member_id: id, decision: 'rejected', reason: 'DUMMY: income does not support the amount' } : { application_member_id: id, decision: 'approved', tenure_weeks: o.weeks, sanctioned_amount: amountOf(i) })),
      remarks: 'DUMMY fixture approval',
      version,
    });
  expect(ap.status, JSON.stringify(ap.body)).toBe(200);

  await ownerQuery(h, "UPDATE settings SET value = '[]'::jsonb WHERE key = 'disbursement_required_signed_documents'");
  const rows = await ownerQuery(
    h,
    `SELECT l.id, l.loan_no, c.full_name AS name, l.sanctioned_amount::text AS amount, (SELECT count(*)::int FROM application_members x WHERE x.application_id = m.application_id AND x.member_application_no < m.member_application_no) AS idx
       FROM loans l JOIN customers c ON c.id = l.customer_id JOIN application_members m ON m.id = l.application_member_id
      WHERE l.application_id = $1 ORDER BY m.member_application_no`,
    [appId],
  );
  if (o.payLater) return rows.map((r) => ({ id: r.id, loan_no: r.loan_no, name: r.name }));
  // One re-check covers every payment here (five minutes; re-checks are rate limited).
  await fresh(credit);
  for (const [k, l] of rows.entries()) {
    const p = await credit.agent.post('/api/v1/disbursements').set(csrf(credit)).send({ loan_id: l.id, net_amount: l.amount, deductions: [], payment_method: 'cash', beneficiary_name: l.name });
    expect(p.status, JSON.stringify(p.body)).toBe(201);
    const fail = o.failTransfer?.includes(l.idx);
    const r = await credit.agent
      .post(`/api/v1/disbursements/${p.body.data.id}/result`)
      .set(csrf(credit))
      .set('Idempotency-Key', randomUUID())
      .send(
        fail
          ? { result: 'failed', failure_reason: 'DUMMY: bank returned the transfer', occurred_at: o.disbursedAt }
          : { result: 'successful', transaction_reference: `DUMMY-UTR-${o.prefix}-${k}`, evidence_file_id: await cleanFile(h, credit.userId, 'financial', 'application/pdf'), occurred_at: o.disbursedAt },
      );
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
    if (!fail) expect(r.body.data?.loan_status, JSON.stringify(r.body)).toBe('active');
  }
  return rows.map((r) => ({ id: r.id, loan_no: r.loan_no, name: r.name }));
}

/**
 * An individual DUMMY loan (E2, E3): a complete customer in Agent A's scope (or the given one,
 * for a repeat loan), submitted, reviewed, approved and disbursed through the API.
 */
export async function activeIndividualLoan(
  h: Harness,
  s: { admin: Session; agentA: Session },
  o: { name: string; amount: string; weeks: number; disbursedAt: string; prefix: string; customerId?: string } & Pick<Variations, 'failTransfer' | 'payLater'>,
): Promise<{ applicationId: string; customerId: string; loan: ActiveLoan; submit: Record<string, unknown> }> {
  const { admin, agentA } = s;
  let customerId = o.customerId;
  if (!customerId) {
    const p = await completeCustomer(h, o.name, o.prefix);
    customerId = p.id;
    await panChecks(h, agentA, [p]);
  }
  const product = (await ownerQuery(h, "SELECT id FROM loan_products WHERE loan_type = 'individual' AND is_active"))[0].id;
  const sale = await makeSale(h, agentA, { kind: 'individual', productId: product, members: [{ id: customerId, amount: o.amount, times: o.weeks }] });
  const appId = sale.appId;
  if (sale.status !== 'verification_completed') return { applicationId: appId, customerId, loan: null as unknown as ActiveLoan, submit: { status: sale.status } };
  await startReview(h, admin, appId);
  const [loan] = await approveAndDisburse(h, s, appId, o);
  return { applicationId: appId, customerId, loan: loan!, submit: { status: sale.status } };
}
