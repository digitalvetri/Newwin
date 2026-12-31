/**
 * Builds active DUMMY loans through the real API (Slices 5 and 6): five borrowers in Agent A's
 * scope, a group with photo and leader, PAN checks, submitted application, DUMMY-FLAT approved
 * with a re-check, every member sanctioned, each loan disbursed (paid by the DUMMY Credit Manager) on a past date chosen by the test, so instalments can already be due.
 * Signed documents before disbursement are switched off for the fixture only (setting
 * disbursement_required_signed_documents = []); the Slice 6 tests cover that rule.
 */
import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import { VerificationsService } from '../src/modules/verifications/verifications.service';
import { DEMO_PASSWORD, officeSession, ownerQuery, type Harness, type Session } from './harness';

export const csrf = (s: Session) => ({ 'X-CSRF-Token': s.csrf });
let seq = 0;

export async function cleanFile(h: Harness, uploader: string, classification: string, mime = 'image/png') {
  const [f] = await ownerQuery(
    h,
    `INSERT INTO files (storage_key, original_name, mime_type, size_bytes, sha256, classification, scan_status, uploaded_by)
     VALUES ($1, 'dummy', $2, 100, $3, $4, 'clean', $5) RETURNING id`,
    [`dummy/${randomUUID()}`, mime, randomUUID().replace(/-/g, '').padEnd(64, '0'), classification, uploader],
  );
  return f.id as string;
}

export async function reauth(s: Session) {
  const r = await s.agent.post('/api/v1/auth/reauth').set(csrf(s)).send({ password: DEMO_PASSWORD });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
}

async function consent(h: Harness, customerId: string, purpose: string) {
  const [c] = await ownerQuery(h, `INSERT INTO consent_records (customer_id, purpose, notice_version, language, method, captured_by) VALUES ($1,$2,'DUMMY-1','en','in_app',$3) RETURNING id`, [customerId, purpose, h.ids.agentA]);
  return c.id as string;
}

/** The admin looked at this person's card and saved the last four digits (A6 "Aadhaar first"). DUMMY digits. */
export async function aadhaarByHand(h: Harness, customerId: string) {
  const c = await consent(h, customerId, 'aadhaar_verification');
  await ownerQuery(h, `INSERT INTO customer_identifiers (customer_id, id_type, masked_value) VALUES ($1,'aadhaar','XXXXXXXX8642')`, [customerId]);
  await ownerQuery(h, `INSERT INTO verifications (customer_id, verification_type, consent_id, status, method, reviewed_by, reviewed_at, review_remarks) VALUES ($1,'aadhaar',$2,'verified','manual',$3,now(),'DUMMY card compared')`, [customerId, c, h.ids.adminId]);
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
  await ownerQuery(h, `INSERT INTO customer_addresses (customer_id, door_number, street, city, pin_code) VALUES ($1,$2,'DUMMY Street','DUMMY Town','600001')`, [id, String(seq)]);
  for (const t of ['aadhaar_front', 'aadhaar_back', 'pan']) {
    const f = await cleanFile(h, h.ids.agentA, 'identity');
    await ownerQuery(h, `INSERT INTO customer_documents (customer_id, document_type, file_id, uploaded_by, is_masked) VALUES ($1,$2,$3,$4,$5)`, [id, t, f, h.ids.agentA, t !== 'pan']);
  }
  await ownerQuery(h, `INSERT INTO nominees (customer_id, full_name, relationship) VALUES ($1,'DUMMY Nominee','spouse')`, [id]);
  await ownerQuery(h, `INSERT INTO income_assessments (customer_id, area_type, family_size, earning_members, dependent_members, household_annual_income, assessed_by) VALUES ($1,'rural',4,2,2,120000,$2)`, [id, h.ids.agentA]);
  await consent(h, id, 'loan_processing');
  await aadhaarByHand(h, id);
  return { id, panConsent: await consent(h, id, 'pan_verification') };
}

/** A repeat borrower's income is confirmed again after the application is made (§11.3). DUMMY figures, no other loans. */
export async function confirmIncome(s: Session, customerId: string, monthlyObligations = '0.00') {
  const none = monthlyObligations === '0.00';
  const r = await s.agent.post(`/api/v1/customers/${customerId}/income-assessments`).set(csrf(s)).send({ area_type: 'rural', family_size: 4, earning_members: 2, dependent_members: 2, customer_monthly_income: '9000.00', household_annual_income: '180000.00', existing_loans: none ? [] : [{ lender: 'DUMMY Bank', outstanding: '20000.00', instalment: monthlyObligations }], no_existing_loans: none, existing_monthly_obligations: monthlyObligations });
  expect(r.status, r.text).toBe(201);
}

export interface ActiveLoan {
  id: string;
  loan_no: string;
  name: string;
}

export async function activeGroupLoans(
  h: Harness,
  s: { admin: Session; agentA: Session },
  o: { names: string[]; amount: string; weeks: number; firstDueDate?: string; disbursedAt: string; groupName: string; prefix: string } & Variations,
): Promise<{ groupId: string; loans: ActiveLoan[]; applicationId: string }> {
  const { admin, agentA } = s;
  const today = new Date().toISOString().slice(0, 10);
  const people = [];
  for (const n of o.names) people.push(await completeCustomer(h, n, o.prefix));
  const g = await agentA.agent.post('/api/v1/groups').set(csrf(agentA)).send({ name: o.groupName, branch_id: h.ids.branch1, center_id: h.ids.center1, main_location: 'DUMMY Street', formed_on: today });
  expect(g.status, JSON.stringify(g.body)).toBe(201);
  const groupId = g.body.data.id as string;
  const memberIds: string[] = [];
  for (const p of people) {
    const r = await agentA.agent.post(`/api/v1/groups/${groupId}/members`).set(csrf(agentA)).send({ customer_id: p.id, joined_on: today });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    memberIds.push(r.body.data.id);
  }
  const gv = await agentA.agent.get(`/api/v1/groups/${groupId}`);
  expect((await agentA.agent.patch(`/api/v1/groups/${groupId}`).set(csrf(agentA)).send({ version: gv.body.data.version, photo_file_id: await cleanFile(h, agentA.userId, 'photo') })).status).toBe(200);
  expect((await agentA.agent.put(`/api/v1/groups/${groupId}/leader`).set(csrf(agentA)).send({ group_member_id: memberIds[0] })).status).toBe(200);
  for (const p of people) expect((await agentA.agent.post('/api/v1/verifications').set(csrf(agentA)).send({ customer_id: p.id, verification_type: 'pan', consent_id: p.panConsent })).status).toBe(202);
  await h.built.app.get(VerificationsService).drain();
  const product = (await ownerQuery(h, "SELECT id FROM loan_products WHERE code = 'DUMMY-GROUP'"))[0].id;
  const amountOf = (i: number) => o.amounts?.[i] ?? o.amount;
  const total = o.names.reduce((t, _n, i) => t + Number(amountOf(i)), 0).toFixed(2);
  const created = await agentA.agent.post('/api/v1/applications').set(csrf(agentA)).send({ product_id: product, group_id: groupId, requested_total: total, tenure_weeks: o.weeks, purpose: 'DUMMY working capital' });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const appId = created.body.data.id as string;
  expect((await agentA.agent.put(`/api/v1/applications/${appId}/members`).set(csrf(agentA)).send({ members: people.map((p, i) => ({ customer_id: p.id, requested_amount: amountOf(i) })) })).status).toBe(200);
  let app = (await agentA.agent.get(`/api/v1/applications/${appId}`)).body.data;
  expect((await agentA.agent.post(`/api/v1/applications/${appId}/submit`).set(csrf(agentA)).send({ version: app.version })).body.data?.status).toBe('verification_completed');
  app = (await admin.agent.get(`/api/v1/applications/${appId}`)).body.data;
  expect((await admin.agent.post(`/api/v1/applications/${appId}/start-review`).set(csrf(admin)).send({ version: app.version })).status).toBe(200);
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
 * Approves every member of a submitted application under review with DUMMY-FLAT, then disburses
 * each loan (paid by the DUMMY Credit Manager) on the test's date. A first due date, when given, must be 7 days later (F-09).
 */
export async function approveAndDisburse(
  h: Harness,
  s: { admin: Session },
  appId: string,
  o: { amount: string; weeks: number; firstDueDate?: string; disbursedAt: string; prefix: string } & Variations,
): Promise<ActiveLoan[]> {
  const amountOf = (i: number) => o.amounts?.[i] ?? o.amount;
  const { admin } = s;
  const credit = await officeSession(h, 'credit');

  const [policy] = await ownerQuery(h, "SELECT id, status FROM interest_policies WHERE code = 'DUMMY-FLAT' AND version = 1");
  if (policy.status !== 'approved') {
    await reauth(admin);
    const ok = await admin.agent.post(`/api/v1/policies/${policy.id}/approve`).set(csrf(admin)).send({ approval_document_file_id: await cleanFile(h, admin.userId, 'financial', 'application/pdf'), effective_from: '2026-01-01' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
  }
  const members = (await ownerQuery(h, 'SELECT id FROM application_members WHERE application_id = $1 ORDER BY member_application_no', [appId])).map((r) => r.id as string);
  const version = (await ownerQuery(h, 'SELECT version FROM loan_applications WHERE id = $1', [appId]))[0].version;
  const ap = await admin.agent
    .post(`/api/v1/applications/${appId}/approve`)
    .set(csrf(admin))
    .send({
      interest_policy_id: policy.id,
      tenure_weeks: o.weeks,
      members: members.map((id, i) => (o.reject?.includes(i) ? { application_member_id: id, decision: 'rejected', reason: 'DUMMY: income does not support the amount' } : { application_member_id: id, decision: 'approved', sanctioned_amount: amountOf(i) })),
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
  await reauth(credit);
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
          : { result: 'successful', transaction_reference: `DUMMY-UTR-${o.prefix}-${k}`, evidence_file_id: await cleanFile(h, credit.userId, 'financial', 'application/pdf'), occurred_at: o.disbursedAt, ...(o.firstDueDate ? { first_due_date: o.firstDueDate } : {}) },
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
  o: { name: string; amount: string; weeks: number; firstDueDate?: string; disbursedAt: string; prefix: string; customerId?: string } & Pick<Variations, 'failTransfer' | 'payLater'>,
): Promise<{ applicationId: string; customerId: string; loan: ActiveLoan; submit: Record<string, unknown> }> {
  const { admin, agentA } = s;
  let customerId = o.customerId;
  if (!customerId) {
    const p = await completeCustomer(h, o.name, o.prefix);
    customerId = p.id;
    expect((await agentA.agent.post('/api/v1/verifications').set(csrf(agentA)).send({ customer_id: p.id, verification_type: 'pan', consent_id: p.panConsent })).status).toBe(202);
    await h.built.app.get(VerificationsService).drain();
  }
  const product = (await ownerQuery(h, "SELECT id FROM loan_products WHERE loan_type = 'individual' AND is_active"))[0].id;
  const created = await agentA.agent.post('/api/v1/applications').set(csrf(agentA)).send({ product_id: product, customer_id: customerId, requested_total: o.amount, tenure_weeks: o.weeks, purpose: 'DUMMY working capital' });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const appId = created.body.data.id as string;
  let app = (await agentA.agent.get(`/api/v1/applications/${appId}`)).body.data;
  const submit = await agentA.agent.post(`/api/v1/applications/${appId}/submit`).set(csrf(agentA)).send({ version: app.version });
  expect(submit.status, JSON.stringify(submit.body)).toBe(200);
  if (submit.body.data.status !== 'verification_completed') return { applicationId: appId, customerId, loan: null as unknown as ActiveLoan, submit: submit.body.data };
  app = (await admin.agent.get(`/api/v1/applications/${appId}`)).body.data;
  expect((await admin.agent.post(`/api/v1/applications/${appId}/start-review`).set(csrf(admin)).send({ version: app.version })).status).toBe(200);
  const [loan] = await approveAndDisburse(h, s, appId, o);
  return { applicationId: appId, customerId, loan: loan!, submit: submit.body.data };
}
