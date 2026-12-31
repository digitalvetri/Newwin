/**
 * Slice 5 gate (Appendix C), API side: a group of five with different amounts is saved and
 * submitted; allocation mismatch and missing leader are refused; the database refuses two leaders;
 * a check without consent is refused; a returned application opens only the flagged fields; and an
 * agent's view of a verification is status only. DUMMY customers are created directly in the
 * database so the tests exercise the sales rules rather than repeat Slice 3's registration.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { VerificationsService } from '../src/modules/verifications/verifications.service';
import { adminSession, agentSession, officeSession, ownerQuery, startHarness, type Harness, type Session } from './harness';
import { aadhaarByHand } from './loan-fixtures';

const csrf = (s: Session) => ({ 'X-CSRF-Token': s.csrf });
const today = new Date().toISOString().slice(0, 10);

let h: Harness;
let admin: Session;
let manager: Session;
let agentA: Session;
let agentB: Session;
let groupProduct: string;
let indProduct: string;
let seq = 0;

async function cleanFile(uploader: string, classification: string, mime = 'image/png') {
  const [f] = await ownerQuery(
    h,
    `INSERT INTO files (storage_key, original_name, mime_type, size_bytes, sha256, classification, scan_status, uploaded_by)
     VALUES ($1, 'dummy.png', $2, 100, $3, $4, 'clean', $5) RETURNING id`,
    [`dummy/${randomUUID()}`, mime, randomUUID().replace(/-/g, '').padEnd(64, '0'), classification, uploader],
  );
  return f.id as string;
}

async function consent(customerId: string, purpose: string) {
  const [c] = await ownerQuery(
    h,
    `INSERT INTO consent_records (customer_id, purpose, notice_version, language, method, captured_by) VALUES ($1,$2,'DUMMY-1','en','in_app',$3) RETURNING id`,
    [customerId, purpose, h.ids.agentA],
  );
  return c.id as string;
}

/** A DUMMY customer with everything §15.3 asks for, in Agent A's scope (created by Agent A, center 1). */
async function completeCustomer(name: string, opts: { createdBy?: string; center?: string } = {}) {
  seq += 1;
  const photo = await cleanFile(h.ids.agentA, 'photo');
  const [c] = await ownerQuery(
    h,
    `INSERT INTO customers (customer_code, organization_id, branch_id, center_id, full_name, date_of_birth, gender, marital_status, occupation, primary_mobile, photo_file_id, created_by)
     VALUES ($1,$2,$3,$4,$5,'1990-01-01','female','married','DUMMY tailoring',$6,$7,$8) RETURNING id`,
    [`NWC-T5${String(seq).padStart(4, '0')}`, h.ids.organizationId, h.ids.branch1, opts.center ?? h.ids.center1, name, `83${String(seq).padStart(8, '0')}`, photo, opts.createdBy ?? h.ids.agentA],
  );
  const id = c.id as string;
  await ownerQuery(h, `INSERT INTO customer_addresses (customer_id, city, pin_code) VALUES ($1,'DUMMY Town','600001')`, [id]);
  for (const t of ['aadhaar_front', 'aadhaar_back', 'pan']) {
    const f = await cleanFile(h.ids.agentA, 'identity');
    await ownerQuery(h, `INSERT INTO customer_documents (customer_id, document_type, file_id, uploaded_by, is_masked) VALUES ($1,$2,$3,$4,$5)`, [id, t, f, h.ids.agentA, t !== 'pan']);
  }
  await ownerQuery(h, `INSERT INTO nominees (customer_id, full_name, relationship) VALUES ($1,'DUMMY Nominee','spouse')`, [id]);
  await aadhaarByHand(h, id);
  await ownerQuery(
    h,
    `INSERT INTO income_assessments (customer_id, area_type, family_size, earning_members, dependent_members, household_annual_income, assessed_by) VALUES ($1,'rural',4,2,2,120000,$2)`,
    [id, h.ids.agentA],
  );
  const loanConsent = await consent(id, 'loan_processing');
  const panConsent = await consent(id, 'pan_verification');
  return { id, loanConsent, panConsent };
}

async function newGroup(s: Session, name: string) {
  const r = await s.agent.post('/api/v1/groups').set(csrf(s)).send({ name, branch_id: h.ids.branch1, center_id: h.ids.center1, main_location: 'DUMMY Street', formed_on: today });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.data.id as string;
}

async function addMembers(s: Session, groupId: string, customers: string[]) {
  const ids: string[] = [];
  for (const c of customers) {
    const r = await s.agent.post(`/api/v1/groups/${groupId}/members`).set(csrf(s)).send({ customer_id: c, joined_on: today });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    ids.push(r.body.data.id);
  }
  return ids;
}

async function verifyPan(s: Session, customer: { id: string; panConsent: string }) {
  const r = await s.agent.post('/api/v1/verifications').set(csrf(s)).send({ customer_id: customer.id, verification_type: 'pan', consent_id: customer.panConsent });
  expect(r.status, JSON.stringify(r.body)).toBe(202);
  return r.body.data.id as string;
}

const drain = () => h.built.app.get(VerificationsService).drain();
const getApp = async (s: Session, id: string) => (await s.agent.get(`/api/v1/applications/${id}`)).body.data;

/** A group of five, photo set, leader chosen, every PAN verified; returns the draft application. */
async function readyGroup(label: string, amounts: string[]) {
  const people = [];
  for (let i = 0; i < amounts.length; i++) people.push(await completeCustomer(`DUMMY ${label} Member ${i + 1}`));
  const groupId = await newGroup(agentA, `DUMMY ${label} Group`);
  const memberIds = await addMembers(agentA, groupId, people.map((p) => p.id));
  const photo = await cleanFile(agentA.userId, 'photo');
  const g = await agentA.agent.get(`/api/v1/groups/${groupId}`);
  expect((await agentA.agent.patch(`/api/v1/groups/${groupId}`).set(csrf(agentA)).send({ version: g.body.data.version, photo_file_id: photo })).status).toBe(200);
  for (const p of people) await verifyPan(agentA, p);
  await drain();
  const total = amounts.reduce((s, a) => s + Number(a), 0);
  const created = await agentA.agent.post('/api/v1/applications').set(csrf(agentA)).send({ product_id: groupProduct, group_id: groupId, requested_total: total.toFixed(2), tenure_weeks: 25, purpose: 'DUMMY working capital' });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return { appId: created.body.data.id as string, appNo: created.body.data.application_no as string, groupId, memberIds, people, total };
}

beforeAll(async () => {
  h = await startHarness('api_sales');
  admin = await adminSession(h);
  manager = await officeSession(h, 'manager');
  agentA = await agentSession(h, 'agentA');
  agentB = await agentSession(h, 'agentB');
  groupProduct = (await ownerQuery(h, "SELECT id FROM loan_products WHERE code = 'DUMMY-GROUP'"))[0].id;
  indProduct = (await ownerQuery(h, "SELECT id FROM loan_products WHERE loan_type = 'individual' AND is_active"))[0].id;
}, 120_000);
afterAll(async () => h?.close());

describe('products (§10.2, §12)', () => {
  it('keeps the two amount option sets apart and refuses business loans and inactive products', async () => {
    const sets = await ownerQuery(
      h,
      `SELECT o.option_set, string_agg(o.value::text, ',' ORDER BY o.value) AS amounts FROM loan_product_options o JOIN loan_products p ON p.id = o.product_id
        WHERE p.code = 'GROUP' AND o.option_type = 'amount' GROUP BY o.option_set ORDER BY o.option_set`,
    );
    console.log('[gate] GROUP product amount option sets:', JSON.stringify(sets));
    expect(sets.map((s) => s.option_set)).toEqual(['crm_requested', 'legacy_form']);
    const business = (await ownerQuery(h, "SELECT id FROM loan_products WHERE code = 'BUSINESS'"))[0].id;
    const b = await agentA.agent.post('/api/v1/applications').set(csrf(agentA)).send({ product_id: business, requested_total: '10000.00', tenure_weeks: 25, purpose: 'x' });
    expect(b.status).toBe(422);
    expect(b.body.code).toBe('option_not_allowed');
    const inactive = (await ownerQuery(h, "SELECT id FROM loan_products WHERE code = 'GROUP'"))[0].id;
    const i = await agentA.agent.post('/api/v1/applications').set(csrf(agentA)).send({ product_id: inactive, requested_total: '10000.00', tenure_weeks: 25, purpose: 'x' });
    expect(i.status).toBe(422);
    expect(i.body.code).toBe('product_inactive');
    // Agents see active products only (§27.15).
    const asAgent = (await agentA.agent.get('/api/v1/products')).body.data;
    const asAdmin = (await admin.agent.get('/api/v1/products')).body.data;
    expect(asAgent.every((p: { is_active: boolean }) => p.is_active)).toBe(true);
    const group = asAdmin.find((p: { code: string }) => p.code === 'GROUP');
    expect(Object.keys(group.options).sort()).toEqual(['crm_requested', 'legacy_form']);
    expect(group.options.legacy_form.amount).toEqual(['5000.00', '7000.00', '10000.00', '12000.00', '15000.00', '20000.00']);
  });
});

describe('gate 1: a group of five with different amounts is saved and submitted', () => {
  it('gives five member application numbers under one group reference', async () => {
    const amounts = ['10000.00', '15000.00', '20000.00', '25000.00', '30000.00'];
    const g = await readyGroup('Gate1', amounts);
    expect((await agentA.agent.put(`/api/v1/groups/${g.groupId}/leader`).set(csrf(agentA)).send({ group_member_id: g.memberIds[0] })).status).toBe(200);
    const put = await agentA.agent
      .put(`/api/v1/applications/${g.appId}/members`)
      .set(csrf(agentA))
      .send({ members: g.people.map((p, i) => ({ customer_id: p.id, requested_amount: amounts[i] })) });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect(put.body.data).toMatchObject({ allocated: '100000.00', requested_total: '100000.00', difference: '0.00' });

    // Resume: everything saved is read back.
    const resumed = await getApp(agentA, g.appId);
    expect(resumed.members.map((m: { requested_amount: string }) => m.requested_amount)).toEqual(amounts);
    expect(resumed.missing).toEqual([]);

    const sub = await agentA.agent.post(`/api/v1/applications/${g.appId}/submit`).set(csrf(agentA)).send({ version: resumed.version });
    expect(sub.status, JSON.stringify(sub.body)).toBe(200);
    expect(sub.body.data.status).toBe('verification_completed');
    const rows = await ownerQuery(
      h,
      `SELECT a.application_no, m.member_application_no, m.requested_amount::text AS amount FROM application_members m JOIN loan_applications a ON a.id = m.application_id
        WHERE a.id = $1 ORDER BY m.member_application_no`,
      [g.appId],
    );
    console.log('[gate] group of five submitted:\n' + rows.map((r) => `  ${r.application_no}  ${r.member_application_no}  ${r.amount}`).join('\n'));
    expect(rows).toHaveLength(5);
    expect(new Set(rows.map((r) => r.application_no)).size).toBe(1);
    expect(rows.every((r, i) => r.member_application_no === `${g.appNo}-0${i + 1}`)).toBe(true);
    const hist = await ownerQuery(h, 'SELECT action, from_status, to_status FROM approval_history WHERE application_id = $1', [g.appId]);
    expect(hist).toEqual([{ action: 'submitted', from_status: 'draft', to_status: 'verification_completed' }]);
  });
});

describe('gate 2: allocation mismatch and missing leader are refused; the database refuses two leaders', () => {
  it('lists every problem with the difference in rupees', async () => {
    const g = await readyGroup('Gate2', ['10000.00', '15000.00', '20000.00', '25000.00', '30000.00']);
    // 100000 requested, members add to 95000: ₹5000 short. No leader chosen.
    const put = await agentA.agent
      .put(`/api/v1/applications/${g.appId}/members`)
      .set(csrf(agentA))
      .send({ members: g.people.map((p, i) => ({ customer_id: p.id, requested_amount: ['10000.00', '15000.00', '20000.00', '25000.00', '25000.00'][i] })) });
    expect(put.body.data.difference).toBe('5000.00');
    const v = (await getApp(agentA, g.appId)).version;
    const sub = await agentA.agent.post(`/api/v1/applications/${g.appId}/submit`).set(csrf(agentA)).send({ version: v });
    console.log('[gate] submit refused:', JSON.stringify({ status: sub.status, code: sub.body.code, errors: sub.body.errors }));
    expect(sub.status).toBe(422);
    expect(sub.body.code).toBe('submission_incomplete');
    expect(sub.body.errors).toEqual(
      expect.arrayContaining([
        { field: 'requested_total', message: 'Member amounts add up to ₹95000.00, the group total is ₹100000.00: ₹5000.00 short' },
        { field: 'leader', message: 'Choose the group leader' },
      ]),
    );
    expect((await ownerQuery(h, 'SELECT status FROM loan_applications WHERE id = $1', [g.appId]))[0].status).toBe('draft');

    // The database refuses a second current leader whatever the API does.
    await ownerQuery(h, `INSERT INTO group_leaders (group_id, group_member_id, effective_from, appointed_by) VALUES ($1,$2,$3,$4)`, [g.groupId, g.memberIds[0], today, h.ids.agentA]);
    let dbError = '';
    try {
      await ownerQuery(h, `INSERT INTO group_leaders (group_id, group_member_id, effective_from, appointed_by) VALUES ($1,$2,$3,$4)`, [g.groupId, g.memberIds[1], today, h.ids.agentA]);
    } catch (e) {
      dbError = (e as Error).message;
    }
    console.log('[gate] database, second leader:', dbError);
    expect(dbError).toMatch(/ux_group_leader_active/);
  });
});

describe('gate 3: a check without consent is refused by the API', () => {
  it('refuses a missing, wrong-purpose or withdrawn consent with 422 consent_required', async () => {
    const c = await completeCustomer('DUMMY Gate3 Consent');
    const other = await completeCustomer('DUMMY Gate3 Other');
    const start = (consent_id: string) => agentA.agent.post('/api/v1/verifications').set(csrf(agentA)).send({ customer_id: c.id, verification_type: 'pan', consent_id });
    const missing = await start(randomUUID());
    const wrongPurpose = await start(c.loanConsent);
    const othersConsent = await start(other.panConsent);
    await ownerQuery(h, "UPDATE consent_records SET withdrawn_at = now(), withdrawal_reason = 'DUMMY' WHERE id = $1", [c.panConsent]);
    const withdrawn = await start(c.panConsent);
    for (const [label, r] of [['missing', missing], ['wrong purpose', wrongPurpose], ['other customer', othersConsent], ['withdrawn', withdrawn]] as const) {
      console.log(`[gate] API, ${label} consent:`, r.status, r.body.code, r.body.errors?.[0]?.message);
      expect(r.status).toBe(422);
      expect(r.body.code).toBe('consent_required');
    }
    // Only the Aadhaar check the borrower came with: none of the refused starts left a row.
    expect(await ownerQuery(h, 'SELECT verification_type FROM verifications WHERE customer_id = $1', [c.id])).toEqual([{ verification_type: 'aadhaar' }]);
  });

  it('records each provider attempt and refuses a second run while one is open', async () => {
    const c = await completeCustomer('DUMMY mock:timeout Retry');
    const id = await verifyPan(agentA, c);
    await drain();
    expect((await admin.agent.get(`/api/v1/verifications/${id}`)).body.data.status).toBe('failed');
    const retry = await agentA.agent.post(`/api/v1/verifications/${id}/retry`).set(csrf(agentA)).send({});
    expect(retry.status).toBe(202);
    await drain();
    const attempts = await ownerQuery(h, 'SELECT attempt_no, outcome, is_mock FROM verification_attempts WHERE verification_id = $1 ORDER BY attempt_no', [id]);
    expect(attempts).toEqual([
      { attempt_no: 1, outcome: 'timeout', is_mock: true },
      { attempt_no: 2, outcome: 'timeout', is_mock: true },
    ]);
    const verified = await completeCustomer('DUMMY Verified Once');
    const v = await verifyPan(agentA, verified);
    await drain();
    const again = await agentA.agent.post(`/api/v1/verifications/${v}/retry`).set(csrf(agentA)).send({});
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('not_retryable');
  });
});

describe('gate 4: a returned application opens only the flagged fields', () => {
  it('saves the flagged field, refuses the rest with 409 not_editable, and resubmits', async () => {
    const amounts = ['10000.00', '15000.00', '20000.00', '25000.00', '30000.00'];
    const g = await readyGroup('Gate4', amounts);
    await agentA.agent.put(`/api/v1/groups/${g.groupId}/leader`).set(csrf(agentA)).send({ group_member_id: g.memberIds[0] });
    await agentA.agent.put(`/api/v1/applications/${g.appId}/members`).set(csrf(agentA)).send({ members: g.people.map((p, i) => ({ customer_id: p.id, requested_amount: amounts[i] })) });
    let app = await getApp(agentA, g.appId);
    expect((await agentA.agent.post(`/api/v1/applications/${g.appId}/submit`).set(csrf(agentA)).send({ version: app.version })).status).toBe(200);

    // The agent cannot start the review; the admin can.
    app = await getApp(admin, g.appId);
    expect((await agentA.agent.post(`/api/v1/applications/${g.appId}/start-review`).set(csrf(agentA)).send({ version: app.version })).status).toBe(403);
    const review = await admin.agent.post(`/api/v1/applications/${g.appId}/start-review`).set(csrf(admin)).send({ version: app.version });
    expect(review.status, JSON.stringify(review.body)).toBe(200);
    const second = app.members[1];
    const noReason = await admin.agent.post(`/api/v1/applications/${g.appId}/request-correction`).set(csrf(admin)).send({ reason: '', items: [], version: review.body.data.version });
    expect(noReason.body.code).toBe('reason_required');
    const ret = await admin.agent
      .post(`/api/v1/applications/${g.appId}/request-correction`)
      .set(csrf(admin))
      .send({ reason: 'DUMMY: member 2 amount is too high for the income', items: [{ field: 'requested_amount', member_id: second.application_member_id }], version: review.body.data.version });
    expect(ret.status, JSON.stringify(ret.body)).toBe(200);
    expect(ret.body.data.status).toBe('correction_required');

    app = await getApp(agentA, g.appId);
    console.log('[gate] returned application, editable map:', JSON.stringify(app.editable), 'reason:', app.correction.reason);
    expect(app.editable.application).toEqual(['requested_total']);
    expect(app.editable.members).toEqual({ [second.application_member_id]: ['requested_amount'] });

    // Unflagged: duration, and another member's amount.
    const tenure = await agentA.agent.patch(`/api/v1/applications/${g.appId}`).set(csrf(agentA)).send({ version: app.version, tenure_weeks: 30 });
    console.log('[gate] unflagged tenure_weeks:', tenure.status, tenure.body.code, JSON.stringify(tenure.body.errors));
    expect(tenure.status).toBe(409);
    expect(tenure.body.code).toBe('not_editable');
    const otherAmount = await agentA.agent
      .put(`/api/v1/applications/${g.appId}/members`)
      .set(csrf(agentA))
      .send({ members: g.people.map((p, i) => ({ customer_id: p.id, requested_amount: i === 2 ? '10000.00' : amounts[i] })) });
    console.log('[gate] unflagged member 3 amount:', otherAmount.status, otherAmount.body.code, JSON.stringify(otherAmount.body.errors));
    expect(otherAmount.status).toBe(409);
    expect(otherAmount.body.code).toBe('not_editable');

    // Flagged: member 2's amount, and the total that depends on it.
    const fixed = await agentA.agent
      .put(`/api/v1/applications/${g.appId}/members`)
      .set(csrf(agentA))
      .send({ members: g.people.map((p, i) => ({ customer_id: p.id, requested_amount: i === 1 ? '10000.00' : amounts[i] })) });
    console.log('[gate] flagged member 2 amount:', fixed.status, JSON.stringify(fixed.body.data));
    expect(fixed.status).toBe(200);
    const total = await agentA.agent.patch(`/api/v1/applications/${g.appId}`).set(csrf(agentA)).send({ version: fixed.body.data.version, requested_total: '95000.00' });
    expect(total.status, JSON.stringify(total.body)).toBe(200);
    const resub = await agentA.agent.post(`/api/v1/applications/${g.appId}/submit`).set(csrf(agentA)).send({ version: total.body.data.version });
    console.log('[gate] resubmitted:', resub.status, resub.body.data?.status);
    expect(resub.status, JSON.stringify(resub.body)).toBe(200);
    expect(resub.body.data.status).toBe('verification_completed');
    const hist = await ownerQuery(h, 'SELECT action FROM approval_history WHERE application_id = $1 ORDER BY id', [g.appId]);
    expect(hist.map((r) => r.action)).toEqual(['submitted', 'review_started', 'correction_requested', 'resubmitted']);
    const open = await ownerQuery(h, 'SELECT count(*)::int AS n FROM application_correction_items WHERE application_id = $1 AND resolved_at IS NULL', [g.appId]);
    expect(open[0].n).toBe(0);
    // Once submitted nothing is editable.
    const locked = await agentA.agent.patch(`/api/v1/applications/${g.appId}`).set(csrf(agentA)).send({ version: resub.body.data.version, purpose: 'changed' });
    expect(locked.body.code).toBe('not_editable');
  });
});

describe('gate 5: an agent sees a verification’s status only', () => {
  it('returns id, customer, type and status to the agent; the admin sees attempts and results', async () => {
    const c = await completeCustomer('DUMMY mock:name_mismatch Gate5');
    const id = await verifyPan(agentA, c);
    await drain();
    const asAgent = await agentA.agent.get(`/api/v1/verifications/${id}`);
    const asAdmin = await admin.agent.get(`/api/v1/verifications/${id}`);
    console.log('[gate] agent JSON:', JSON.stringify(asAgent.body));
    console.log('[gate] admin JSON:', JSON.stringify(asAdmin.body));
    console.log('[gate] agent keys:', Object.keys(asAgent.body.data).join(', '));
    expect(Object.keys(asAgent.body.data).sort()).toEqual(['customer_id', 'id', 'status', 'verification_type']);
    expect(asAgent.body.data.status).toBe('manual_review');
    expect(asAdmin.body.data.attempts[0].result_summary.label).toBe('MOCK – NOT A REAL CHECK');
    const list = await agentA.agent.get(`/api/v1/verifications?customer_id=${c.id}`);
    expect(Object.keys(list.body.data[0]).sort()).toEqual(['customer_id', 'id', 'status', 'verification_type']);

    // The agent cannot decide; the admin decides with remarks, and a 12-digit number is refused.
    expect((await agentA.agent.post(`/api/v1/verifications/${id}/review`).set(csrf(agentA)).send({ decision: 'verified', remarks: 'x' })).status).toBe(403);
    const aadhaar = await admin.agent.post(`/api/v1/verifications/${id}/review`).set(csrf(admin)).send({ decision: 'verified', remarks: 'Checked 2345 6789 0124' });
    expect(aadhaar.body.code).toBe('full_aadhaar_refused');
    const ok = await admin.agent.post(`/api/v1/verifications/${id}/review`).set(csrf(admin)).send({ decision: 'verified', remarks: 'DUMMY: name differs by initial only' });
    expect(ok.status).toBe(200);
    expect((await agentA.agent.get(`/api/v1/verifications/${id}`)).body.data).toEqual({ id, customer_id: c.id, verification_type: 'pan', status: 'verified' });
    const attempts = await ownerQuery(h, 'SELECT provider, outcome FROM verification_attempts WHERE verification_id = $1 ORDER BY attempt_no', [id]);
    expect(attempts).toEqual([
      { provider: 'mock-pan', outcome: 'manual' },
      { provider: 'manual', outcome: 'manual' },
    ]);
  });

  it('sends a replaced document’s check back to pending (§8.1 rule 5)', async () => {
    const c = await completeCustomer('DUMMY Replace Doc');
    const doc = (await ownerQuery(h, "SELECT id FROM customer_documents WHERE customer_id = $1 AND document_type = 'aadhaar_front'", [c.id]))[0].id;
    const aConsent = await consent(c.id, 'aadhaar_verification');
    const start = await agentA.agent.post('/api/v1/verifications').set(csrf(agentA)).send({ customer_id: c.id, verification_type: 'aadhaar', consent_id: aConsent, subject_document_id: doc });
    expect(start.status, JSON.stringify(start.body)).toBe(202);
    expect(start.body.data.status).toBe('manual_review');
    await admin.agent.post(`/api/v1/verifications/${start.body.data.id}/review`).set(csrf(admin)).send({ decision: 'verified', remarks: 'DUMMY ok' });
    const f = await cleanFile(agentA.userId, 'identity');
    const attach = await agentA.agent.post(`/api/v1/customers/${c.id}/documents`).set(csrf(agentA)).send({ document_type: 'aadhaar_front', file_id: f });
    expect(attach.status, JSON.stringify(attach.body)).toBe(201);
    const after = await ownerQuery(h, 'SELECT status, subject_document_id FROM verifications WHERE id = $1', [start.body.data.id]);
    expect(after).toEqual([{ status: 'pending', subject_document_id: attach.body.data.id }]);
  });
});

describe('scope (§4.3)', () => {
  it('hides another agent’s groups, applications and checks with 404', async () => {
    const g = await readyGroup('Scope', ['10000.00']);
    expect((await agentB.agent.get(`/api/v1/groups/${g.groupId}`)).status).toBe(404);
    expect((await agentB.agent.get(`/api/v1/applications/${g.appId}`)).status).toBe(404);
    const v = (await ownerQuery(h, 'SELECT id FROM verifications WHERE customer_id = $1', [g.people[0]!.id]))[0].id;
    expect((await agentB.agent.get(`/api/v1/verifications/${v}`)).status).toBe(404);
    expect((await agentB.agent.patch(`/api/v1/applications/${g.appId}`).set(csrf(agentB)).send({ version: 1, purpose: 'x' })).status).toBe(404);
    const list = await agentB.agent.get('/api/v1/applications');
    expect(list.body.data.map((a: { id: string }) => a.id)).not.toContain(g.appId);
  });

  it('creates an individual application with its one borrower', async () => {
    const c = await completeCustomer('DUMMY Individual');
    const r = await agentA.agent.post('/api/v1/applications').set(csrf(agentA)).send({ product_id: indProduct, customer_id: c.id, requested_total: '20000.00', tenure_weeks: 20, purpose: 'DUMMY shop stock' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const app = await getApp(agentA, r.body.data.id);
    expect(app.members).toHaveLength(1);
    expect(app.members[0].member_application_no).toBe(`${r.body.data.application_no}-01`);
    const bad = await agentA.agent.post('/api/v1/applications').set(csrf(agentA)).send({ product_id: indProduct, customer_id: c.id, requested_total: '12345.00', tenure_weeks: 20, purpose: 'x' });
    expect(bad.body.code).toBe('option_not_allowed');
  });
});

describe('decision 0009: the agent an office application belongs to', () => {
  const create = (s: Session, customerId: string, extra: Record<string, unknown> = {}) =>
    s.agent.post('/api/v1/applications').set(csrf(s)).send({ product_id: indProduct, customer_id: customerId, requested_total: '20000.00', tenure_weeks: 20, purpose: 'DUMMY shop stock', ...extra });
  const responsible = (s: Session, q: string) => s.agent.get(`/api/v1/applications/responsible-agent?${q}`);

  it('needs no agent when nobody answers for the borrower, and accepts any active one', async () => {
    // Registered by the office in center 1, which has no agent: nobody answers for this borrower.
    const c = await completeCustomer('DUMMY Admin Registered', { createdBy: h.ids.adminId });
    const none = await responsible(manager, `customer_id=${c.id}`);
    expect(none.status, JSON.stringify(none.body)).toBe(200);
    expect(none.body.data).toBeNull();
    // A7: the branch applies for itself; a field agent is not required any more.
    const own = await create(manager, c.id);
    expect(own.status, JSON.stringify(own.body)).toBe(201);
    expect(await getApp(manager, own.body.data.id)).toMatchObject({ agent_name: null, created_by_name: 'DUMMY Branch Manager' });
    // C-12: a Field Executive is not tied to a branch, so any active one may be chosen.
    const other = await create(manager, c.id, { agent_id: h.ids.agentB });
    expect(other.status, JSON.stringify(other.body)).toBe(201);
    const chosen = await create(manager, c.id, { agent_id: h.ids.agentA });
    expect(chosen.status, JSON.stringify(chosen.body)).toBe(201);
    expect((await getApp(manager, chosen.body.data.id)).agent_name).toBe('DUMMY Executive A');
  });

  it('refuses an id that is not an active field agent', async () => {
    const c = await completeCustomer('DUMMY Admin Registered Two', { createdBy: h.ids.adminId });
    const r = await create(manager, c.id, { agent_id: h.ids.adminId });
    expect(r.status).toBe(422);
    expect(r.body.errors).toEqual([{ field: 'agent_id', message: 'Choose an active Field Executive' }]);
  });

  it('fills in the center\'s one agent, then the registering agent, then the directly assigned agent', async () => {
    // Center 2 is served by Agent A alone (demo data).
    const c = await completeCustomer('DUMMY Center Two Borrower', { createdBy: h.ids.adminId, center: h.ids.center2 });
    expect((await responsible(manager, `customer_id=${c.id}`)).body.data).toEqual({ id: h.ids.agentA, full_name: 'DUMMY Executive A' });
    const made = await create(manager, c.id);
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect((await getApp(manager, made.body.data.id)).agent_name).toBe('DUMMY Executive A');

    // Registered by Agent A in center 1: Agent A answers for it while nobody is assigned.
    const mine = await completeCustomer('DUMMY Registered By A');
    expect((await responsible(manager, `customer_id=${mine.id}`)).body.data.id).toBe(h.ids.agentA);
    // A direct assignment wins over both.
    await ownerQuery(h, `INSERT INTO agent_assignments (agent_id, customer_id, assigned_by, reason) VALUES ($1,$2,$3,'DUMMY test')`, [h.ids.agentB, mine.id, h.ids.adminId]);
    expect((await responsible(manager, `customer_id=${mine.id}`)).body.data.id).toBe(h.ids.agentB);
  });

  it('answers an agent with themselves, keeps their scope, and refuses a bad query', async () => {
    const c = await completeCustomer('DUMMY Agent Scope Borrower');
    expect((await responsible(agentA, `customer_id=${c.id}`)).body.data.id).toBe(h.ids.agentA);
    expect((await responsible(agentB, `customer_id=${c.id}`)).status).toBe(404);
    expect((await create(agentA, c.id, { agent_id: h.ids.agentB })).body.errors).toEqual([{ field: 'agent_id', message: 'Only the office can choose another Field Executive' }]);
    expect((await responsible(manager, '')).status).toBe(422);
    expect((await responsible(manager, `customer_id=${c.id}&group_id=${c.id}`)).status).toBe(422);
  });
});
