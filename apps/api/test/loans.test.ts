/**
 * Slice 6 gate (Appendix C), API side, on the Slice 5 five-member group with DUMMY policy
 * DUMMY-FLAT v1 (flat, 12%, 52 periods, instalments to ₹1, §18.4):
 *   1. approval is refused while the policy is not approved;
 *   2. five borrowers, one rejected: four sanctioned loans, no ledger rows, principal ₹0.00;
 *   3. success without evidence is refused; a failed then successful transfer shows attempts 1 and 2,
 *      the principal is posted once (a repeated request is answered from the stored response) and
 *      the schedule matches §18.4 Example 1.
 * Plus: re-check, separate people (Q-64), signed documents before disbursement, agents see status
 * only, reversal before any repayment, and the closure quote refused while Q-35 is open.
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AppConfig } from '../src/config/config';
import { DocumentsService } from '../src/modules/documents/documents.service';
import { VerificationsService } from '../src/modules/verifications/verifications.service';
import { adminSession, agentSession, DEMO, DEMO_PASSWORD, loadShippedTemplates, officeSession, ownerQuery, startHarness, startPdfService, type Harness, type Session } from './harness';
import { aadhaarByHand } from './loan-fixtures';

const csrf = (s: Session) => ({ 'X-CSRF-Token': s.csrf });
const today = new Date().toISOString().slice(0, 10);

let h: Harness;
let pdf: { url: string; close: () => Promise<void> };
let admin: Session;
let credit: Session;
let agentA: Session;
let agentB: Session;
let seq = 0;

const state: { appId?: string; members?: string[]; policyId?: string; loans?: { id: string; loan_no: string; application_member_id: string }[]; disbursementId?: string } = {};

async function cleanFile(uploader: string, classification: string, mime = 'image/png') {
  const [f] = await ownerQuery(
    h,
    `INSERT INTO files (storage_key, original_name, mime_type, size_bytes, sha256, classification, scan_status, uploaded_by)
     VALUES ($1, 'dummy', $2, 100, $3, $4, 'clean', $5) RETURNING id`,
    [`dummy/${randomUUID()}`, mime, randomUUID().replace(/-/g, '').padEnd(64, '0'), classification, uploader],
  );
  return f.id as string;
}

async function consent(customerId: string, purpose: string) {
  const [c] = await ownerQuery(h, `INSERT INTO consent_records (customer_id, purpose, notice_version, language, method, captured_by) VALUES ($1,$2,'DUMMY-1','en','in_app',$3) RETURNING id`, [customerId, purpose, h.ids.agentA]);
  return c.id as string;
}

/** A DUMMY borrower with everything §15.3 asks for, in Agent A's scope (as in the Slice 5 gate). */
async function completeCustomer(name: string) {
  seq += 1;
  const photo = await cleanFile(h.ids.agentA, 'photo');
  const [c] = await ownerQuery(
    h,
    `INSERT INTO customers (customer_code, organization_id, branch_id, center_id, full_name, date_of_birth, gender, marital_status, occupation, primary_mobile, photo_file_id, created_by)
     VALUES ($1,$2,$3,$4,$5,'1990-01-01','female','married','DUMMY tailoring',$6,$7,$8) RETURNING id`,
    [`NWC-T6${String(seq).padStart(4, '0')}`, h.ids.organizationId, h.ids.branch1, h.ids.center1, name, `84${String(seq).padStart(8, '0')}`, photo, h.ids.agentA],
  );
  const id = c.id as string;
  await ownerQuery(h, `INSERT INTO customer_addresses (customer_id, door_number, street, city, pin_code) VALUES ($1,$2,'DUMMY Street','DUMMY Town','600001')`, [id, String(seq)]);
  for (const t of ['aadhaar_front', 'aadhaar_back', 'pan']) {
    const f = await cleanFile(h.ids.agentA, 'identity');
    await ownerQuery(h, `INSERT INTO customer_documents (customer_id, document_type, file_id, uploaded_by, is_masked) VALUES ($1,$2,$3,$4,$5)`, [id, t, f, h.ids.agentA, t !== 'pan']);
  }
  await ownerQuery(h, `INSERT INTO nominees (customer_id, full_name, relationship) VALUES ($1,'DUMMY Nominee','spouse')`, [id]);
  await aadhaarByHand(h, id);
  await ownerQuery(h, `INSERT INTO income_assessments (customer_id, area_type, family_size, earning_members, dependent_members, household_annual_income, assessed_by) VALUES ($1,'rural',4,2,2,120000,$2)`, [id, h.ids.agentA]);
  await consent(id, 'loan_processing');
  return { id, panConsent: await consent(id, 'pan_verification') };
}

/** Slice 5 flow: five borrowers, group with photo and leader, PAN checks, submitted, review started. */
async function groupUnderReview(amounts: string[], weeks: number) {
  const people = [];
  for (let i = 0; i < amounts.length; i++) people.push(await completeCustomer(`DUMMY Gate6 Member ${i + 1}`));
  const g = await agentA.agent.post('/api/v1/groups').set(csrf(agentA)).send({ name: 'DUMMY Gate6 Group', branch_id: h.ids.branch1, center_id: h.ids.center1, main_location: 'DUMMY Street', formed_on: today });
  expect(g.status, JSON.stringify(g.body)).toBe(201);
  const groupId = g.body.data.id as string;
  const memberIds: string[] = [];
  for (const p of people) {
    const r = await agentA.agent.post(`/api/v1/groups/${groupId}/members`).set(csrf(agentA)).send({ customer_id: p.id, joined_on: today });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    memberIds.push(r.body.data.id);
  }
  const gv = await agentA.agent.get(`/api/v1/groups/${groupId}`);
  expect((await agentA.agent.patch(`/api/v1/groups/${groupId}`).set(csrf(agentA)).send({ version: gv.body.data.version, photo_file_id: await cleanFile(agentA.userId, 'photo') })).status).toBe(200);
  expect((await agentA.agent.put(`/api/v1/groups/${groupId}/leader`).set(csrf(agentA)).send({ group_member_id: memberIds[0] })).status).toBe(200);
  for (const p of people) expect((await agentA.agent.post('/api/v1/verifications').set(csrf(agentA)).send({ customer_id: p.id, verification_type: 'pan', consent_id: p.panConsent })).status).toBe(202);
  await h.built.app.get(VerificationsService).drain();
  const total = amounts.reduce((s, a) => s + Number(a), 0).toFixed(2);
  const product = (await ownerQuery(h, "SELECT id FROM loan_products WHERE code = 'DUMMY-GROUP'"))[0].id;
  const created = await agentA.agent.post('/api/v1/applications').set(csrf(agentA)).send({ product_id: product, group_id: groupId, requested_total: total, tenure_weeks: weeks, purpose: 'DUMMY working capital' });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const appId = created.body.data.id as string;
  expect((await agentA.agent.put(`/api/v1/applications/${appId}/members`).set(csrf(agentA)).send({ members: people.map((p, i) => ({ customer_id: p.id, requested_amount: amounts[i] })) })).status).toBe(200);
  let app = (await agentA.agent.get(`/api/v1/applications/${appId}`)).body.data;
  const sub = await agentA.agent.post(`/api/v1/applications/${appId}/submit`).set(csrf(agentA)).send({ version: app.version });
  expect(sub.body.data?.status, JSON.stringify(sub.body)).toBe('verification_completed');
  app = (await admin.agent.get(`/api/v1/applications/${appId}`)).body.data;
  expect((await admin.agent.post(`/api/v1/applications/${appId}/start-review`).set(csrf(admin)).send({ version: app.version })).status).toBe(200);
  const members = (await ownerQuery(h, 'SELECT id FROM application_members WHERE application_id = $1 ORDER BY member_application_no', [appId])).map((r) => r.id as string);
  return { appId, members, application_no: app.application_no as string };
}

const version = async (appId: string) => (await ownerQuery(h, 'SELECT version FROM loan_applications WHERE id = $1', [appId]))[0].version as number;
const reauth = async (s: Session) => {
  const r = await s.agent.post('/api/v1/auth/reauth').set(csrf(s)).send({ password: DEMO_PASSWORD });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};
const drainDocs = () => h.built.app.get(DocumentsService).drain();

async function generateAndSign(loanId: string, codes: string[]) {
  for (const code of codes) {
    const g = await admin.agent.post('/api/v1/documents/generate').set(csrf(admin)).send({ template_code: code, loan_id: loanId });
    expect(g.status, JSON.stringify(g.body)).toBe(201);
  }
  await drainDocs();
  const list = (await admin.agent.get(`/api/v1/documents/generated?loan_id=${loanId}`)).body.data as { id: string; template_code: string; status: string; error_message: string | null }[];
  for (const code of codes) {
    const d = list.find((x) => x.template_code === code)!;
    expect([code, d.status, d.error_message]).toEqual([code, 'ready', null]);
    const s = await admin.agent
      .post(`/api/v1/documents/generated/${d.id}/signed-copies`)
      .set(csrf(admin))
      .send({ signer_role: 'borrower', signer_name: 'DUMMY Borrower', signature_method: 'thumb_impression', file_id: await cleanFile(admin.userId, 'signed_document'), signed_on: today });
    expect(s.status, JSON.stringify(s.body)).toBe(201);
  }
}

/** F-09: week n of a loan paid today is due 7 x n days later (IST). */
const dueOn = (days: number) => new Date(Date.now() + 330 * 60_000 + days * 86_400_000).toISOString().slice(0, 10);

beforeAll(async () => {
  pdf = await startPdfService();
  h = await startHarness('api_loans', { pdf: { url: pdf.url, timeoutMs: 30000 } } as Partial<AppConfig>);
  admin = await adminSession(h);
  credit = await officeSession(h, 'credit');
  agentA = await agentSession(h, 'agentA');
  agentB = await agentSession(h, 'agentB');
  // The four loan templates, activated by an admin as a real company would after checking them.
  await loadShippedTemplates(h);
  for (const code of ['SANCTION_LETTER', 'TERMS_STATEMENT', 'INCOME_GEN_APPLICATION', 'DISBURSEMENT_ACK']) {
    const [t] = await ownerQuery(h, "SELECT id FROM document_templates WHERE code = $1 AND status = 'draft'", [code]);
    const r = await admin.agent.post(`/api/v1/templates/${t.id}/activate`).set(csrf(admin)).send({});
    expect(r.status, `${code} ${JSON.stringify(r.body)}`).toBe(200);
  }
  state.policyId = (await ownerQuery(h, "SELECT id FROM interest_policies WHERE code = 'DUMMY-FLAT' AND version = 1"))[0].id;
  const g = await groupUnderReview(['10000.00', '10000.00', '10000.00', '10000.00', '10000.00'], 10);
  state.appId = g.appId;
  state.members = g.members;
}, 240_000);
afterAll(async () => {
  if (h) await drainDocs();
  await h?.close();
  await pdf?.close();
});

const approveBody = async () => ({
  interest_policy_id: state.policyId,
  tenure_weeks: 10,
  members: state.members!.map((id, i) => (i === 4 ? { application_member_id: id, decision: 'rejected', reason: 'DUMMY: income proof unclear' } : { application_member_id: id, decision: 'approved', sanctioned_amount: '10000.00' })),
  remarks: 'DUMMY gate approval',
  version: await version(state.appId!),
});

describe('gate 1: approval is refused while the policy is not approved', () => {
  it('answers 409 policy_not_approved for the DUMMY draft, then approves the policy with a re-check', async () => {
    const r = await admin.agent.post(`/api/v1/applications/${state.appId}/approve`).set(csrf(admin)).send(await approveBody());
    console.log('[gate] approve with draft policy:', r.status, r.body.code, r.body.detail);
    expect([r.status, r.body.code]).toEqual([409, 'policy_not_approved']);
    expect((await ownerQuery(h, 'SELECT count(*)::int AS n FROM loans WHERE application_id = $1', [state.appId]))[0].n).toBe(0);

    const doc = await cleanFile(admin.userId, 'financial', 'application/pdf');
    const noCheck = await admin.agent.post(`/api/v1/policies/${state.policyId}/approve`).set(csrf(admin)).send({ approval_document_file_id: doc, effective_from: '2026-01-01' });
    console.log('[gate] approve policy without re-check:', noCheck.status, noCheck.body.code);
    expect([noCheck.status, noCheck.body.code]).toEqual([403, 'reauth_required']);
    await reauth(admin);
    // Decision 0016: the signed document is optional; the password re-check is not.
    const ok = await admin.agent.post(`/api/v1/policies/${state.policyId}/approve`).set(csrf(admin)).send({ effective_from: '2026-01-01' });
    console.log('[gate] approve policy after re-check:', ok.status, JSON.stringify(ok.body.data));
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);

    // An approved policy is frozen in the database (migration 0005).
    const err = await ownerQuery(h, "UPDATE interest_policies SET annual_rate_pct = 13 WHERE id = $1", [state.policyId]).catch((e: Error) => e.message);
    console.log('[gate] database, editing the approved policy:', err);
    expect(String(err)).toMatch(/draft a new version instead/);
  });
});

describe('gate 2: five borrowers, one rejected → four sanctioned loans and no money moved', () => {
  it('creates four loans with frozen terms, no ledger rows and ₹0.00 principal', async () => {
    const ws = await admin.agent.get(`/api/v1/approvals/${state.appId}`);
    expect(ws.status).toBe(200);
    expect(ws.body.data.members).toHaveLength(5);
    expect(ws.body.data.members[0].checks.find((c: { verification_type: string }) => c.verification_type === 'pan').is_mock).toBe(true);

    const tooHigh = await admin.agent.post(`/api/v1/applications/${state.appId}/approve`).set(csrf(admin)).send({ ...(await approveBody()), members: state.members!.map((id) => ({ application_member_id: id, decision: 'approved', sanctioned_amount: '10000.01' })) });
    expect([tooHigh.status, tooHigh.body.code]).toEqual([422, 'amount_too_high']);

    const r = await admin.agent.post(`/api/v1/applications/${state.appId}/approve`).set(csrf(admin)).send(await approveBody());
    console.log('[gate] approve:', r.status, JSON.stringify({ status: r.body.data?.status, sanctioned_total: r.body.data?.sanctioned_total, loans: r.body.data?.loans?.map((l: { loan_no: string; status: string }) => `${l.loan_no} ${l.status}`), documents: r.body.data?.documents?.map((d: { template_code: string; status: string }) => `${d.template_code} ${d.status}`) }));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    state.loans = r.body.data.loans;
    expect(state.loans).toHaveLength(4);

    const counts = await ownerQuery(
      h,
      `SELECT (SELECT count(*)::int FROM loans WHERE application_id = $1 AND status = 'sanctioned') AS sanctioned,
              (SELECT count(*)::int FROM loan_ledger g JOIN loans l ON l.id = g.loan_id WHERE l.application_id = $1) AS ledger_rows,
              (SELECT coalesce(sum(b.principal_outstanding),0)::numeric(14,2)::text FROM v_loan_balances b JOIN loans l ON l.id = b.loan_id WHERE l.application_id = $1) AS principal,
              (SELECT count(*)::int FROM loan_terms t JOIN loans l ON l.id = t.loan_id WHERE l.application_id = $1) AS frozen_terms,
              (SELECT member_status FROM application_members WHERE id = $2) AS rejected_member`,
      [state.appId, state.members![4]],
    );
    console.log('[gate] database after approval:', JSON.stringify(counts[0]));
    expect(counts[0]).toEqual({ sanctioned: 4, ledger_rows: 0, principal: '0.00', frozen_terms: 4, rejected_member: 'rejected' });
    const hist = await ownerQuery(h, 'SELECT action FROM approval_history WHERE application_id = $1 ORDER BY id', [state.appId]);
    expect(hist.map((x) => x.action)).toEqual(['submitted', 'review_started', 'member_approved', 'member_approved', 'member_approved', 'member_approved', 'member_rejected', 'approved']);
    const loan = await admin.agent.get(`/api/v1/loans/${state.loans![0]!.id}`);
    expect(loan.body.data).toMatchObject({ status: 'sanctioned', policy_code: 'DUMMY-FLAT', is_dummy_policy: true, balances: { principal_outstanding: '0.00' } });
    await drainDocs();
    const letters = await ownerQuery(h, "SELECT g.status, count(*)::int AS n FROM generated_documents g JOIN document_templates t ON t.id = g.template_id WHERE t.code = 'SANCTION_LETTER' GROUP BY g.status");
    console.log('[gate] sanction letters:', JSON.stringify(letters));
    expect(letters).toEqual([{ status: 'ready', n: 4 }]);
  });
});

describe('gate 3: disbursement needs evidence; a failed transfer is retried as attempt 2', () => {
  it('runs pay → failed → retry → successful, posting principal once; only someone who neither applied nor approved can pay', async () => {
    const loan = state.loans![0]!;
    const prepare = { loan_id: loan.id, net_amount: '10000.00', deductions: [], payment_method: 'cash', beneficiary_name: 'DUMMY Gate6 Member 1' };

    // Giving money needs the password again.
    const stale = await credit.agent.post('/api/v1/disbursements').set(csrf(credit)).send(prepare);
    expect([stale.status, stale.body.code]).toEqual([403, 'reauth_required']);
    await reauth(credit);
    const unsigned = await credit.agent.post('/api/v1/disbursements').set(csrf(credit)).send(prepare);
    console.log('[gate] prepare before signed documents:', unsigned.status, unsigned.body.code, unsigned.body.detail);
    expect([unsigned.status, unsigned.body.code]).toEqual([409, 'documents_unsigned']);

    // Decision 0018: the guided screen is told the same thing the prepare rule enforces.
    const ready = async (s: Session) => (await s.agent.get(`/api/v1/disbursements/readiness?loan_id=${loan.id}`)).body.data;
    const before = await ready(credit);
    expect(before).toMatchObject({ sanctioned_amount: '10000.00', fee_deducted: '0.00', net_amount: '10000.00', approved_by: { id: admin.userId, full_name: 'DUMMY Admin' }, borrower: { full_name: 'DUMMY Gate6 Member 1' }, pay_blocked: null });
    expect(before.borrower.photo_file_id).toBeTruthy();
    const needed = (before.documents as { code: string; signed: boolean; template_active: boolean }[]).map((d) => [d.code, d.signed, d.template_active]);
    expect(needed.length).toBeGreaterThan(0);
    expect(needed.every(([, signed, active]) => signed === false && active === true)).toBe(true);
    // The admin who approved it is told that someone else pays.
    expect((await ready(admin)).pay_blocked).toMatch(/approved this loan/);
    // Without an active form the newest draft is offered, and generating says what to do.
    await ownerQuery(h, "UPDATE document_templates SET status = 'draft' WHERE code = 'INCOME_GEN_APPLICATION' AND status = 'active'");
    const [form] = await ownerQuery(h, "SELECT id FROM document_templates WHERE code = 'INCOME_GEN_APPLICATION' AND status = 'draft' ORDER BY version DESC LIMIT 1");
    const off = ((await ready(admin)).documents as { code: string; template_active: boolean; draft: { id: string } | null }[]).find((d) => d.code === 'INCOME_GEN_APPLICATION')!;
    expect([off.template_active, off.draft?.id]).toEqual([false, form.id]);
    const notOn = await admin.agent.post('/api/v1/documents/generate').set(csrf(admin)).send({ template_code: 'INCOME_GEN_APPLICATION', loan_id: loan.id });
    expect([notOn.status, notOn.body.code]).toEqual([409, 'template_not_active']);
    expect((await admin.agent.post(`/api/v1/templates/${form.id}/activate`).set(csrf(admin)).send({})).status).toBe(200);

    await generateAndSign(loan.id, ['INCOME_GEN_APPLICATION', 'TERMS_STATEMENT']);
    expect((await ready(admin)).documents.every((d: { signed: boolean }) => d.signed)).toBe(true);

    // Q-64: the admin who approved may not pay, even while standing in for the credit manager.
    expect((await admin.agent.post('/api/v1/disbursements').set(csrf(admin)).send(prepare)).body.code).toBe('forbidden');
    const [cover] = await ownerQuery(h, "INSERT INTO role_covers (user_id, role_id, branch_id, from_date, to_date, reason, granted_by) SELECT $1, id, $2, (now() AT TIME ZONE 'Asia/Kolkata')::date, (now() AT TIME ZONE 'Asia/Kolkata')::date, 'DUMMY leave', $3 FROM roles WHERE code = 'CREDIT_MANAGER' RETURNING id", [admin.userId, h.ids.branch1, h.ids.admin2Id]);
    await reauth(admin);
    const same = await admin.agent.post('/api/v1/disbursements').set(csrf(admin)).send(prepare);
    await ownerQuery(h, 'UPDATE role_covers SET ended_at = now(), ended_by = $2 WHERE id = $1', [cover.id, h.ids.admin2Id]);
    console.log('[gate] paid by the person who approved:', same.status, same.body.code, same.body.detail);
    expect([same.status, same.body.code]).toEqual([403, 'same_person']);
    // Another amount is refused.
    const other = await credit.agent.post('/api/v1/disbursements').set(csrf(credit)).send({ ...prepare, net_amount: '9000.00' });
    expect([other.status, other.body.code]).toEqual([422, 'deductions_mismatch']);

    const p = await credit.agent.post('/api/v1/disbursements').set(csrf(credit)).send(prepare);
    expect(p.status, JSON.stringify(p.body)).toBe(201);
    const id = p.body.data.id as string;
    state.disbursementId = id;
    expect((await credit.agent.post('/api/v1/disbursements').set(csrf(credit)).send(prepare)).body.code).toBe('live_disbursement_exists');

    // A7 rule 2: the admin's approval is the permission to pay; there is no second one.
    const live = (await credit.agent.get(`/api/v1/disbursements/${id}`)).body.data;
    expect(live).toMatchObject({ status: 'processing', authorised_by: admin.userId, prepared_by: credit.userId, pay_blocked: null });

    const noEvidence = await credit.agent
      .post(`/api/v1/disbursements/${id}/result`)
      .set(csrf(credit))
      .set('Idempotency-Key', randomUUID())
      .send({ result: 'successful', transaction_reference: 'DUMMY-UTR-6001', occurred_at: new Date().toISOString() });
    console.log('[gate] success without evidence:', noEvidence.status, noEvidence.body.code, JSON.stringify(noEvidence.body.errors));
    expect([noEvidence.status, noEvidence.body.code]).toEqual([422, 'evidence_required']);
    // Decision 0020: with the setting on, saying "without proof" does not get round it.
    await ownerQuery(h, "UPDATE settings SET value = 'true'::jsonb WHERE key = 'disbursement_proof_required'");
    const refused = await credit.agent.post(`/api/v1/disbursements/${id}/result`).set(csrf(credit)).set('Idempotency-Key', randomUUID()).send({ result: 'successful', without_proof: true, occurred_at: new Date().toISOString() });
    await ownerQuery(h, "UPDATE settings SET value = 'false'::jsonb WHERE key = 'disbursement_proof_required'");
    expect([refused.status, refused.body.code]).toEqual([422, 'evidence_required']);

    const failed = await credit.agent.post(`/api/v1/disbursements/${id}/result`).set(csrf(credit)).set('Idempotency-Key', randomUUID()).send({ result: 'failed', failure_reason: 'DUMMY: beneficiary bank rejected the transfer', occurred_at: new Date().toISOString() });
    expect(failed.body.data, JSON.stringify(failed.body)).toMatchObject({ status: 'failed', attempt_no: 1 });
    const retry = await credit.agent.post(`/api/v1/disbursements/${id}/retry`).set(csrf(credit)).send({ reason: 'DUMMY: corrected the details' });
    expect(retry.body.data).toMatchObject({ status: 'processing' });

    const key = randomUUID();
    const body = { result: 'successful', transaction_reference: 'DUMMY-UTR-6001', evidence_file_id: await cleanFile(credit.userId, 'financial', 'application/pdf'), occurred_at: new Date().toISOString() };
    const ok = await credit.agent.post(`/api/v1/disbursements/${id}/result`).set(csrf(credit)).set('Idempotency-Key', key).send(body);
    expect(ok.body.data, JSON.stringify(ok.body)).toMatchObject({ status: 'successful', attempt_no: 2, loan_status: 'active', replayed: false });
    const again = await credit.agent.post(`/api/v1/disbursements/${id}/result`).set(csrf(credit)).set('Idempotency-Key', key).send(body);
    console.log('[gate] same Idempotency-Key sent again:', again.status, JSON.stringify(again.body.data));
    expect(again.body.data).toMatchObject({ status: 'successful', attempt_no: 2, replayed: true });

    const attempts = (await admin.agent.get(`/api/v1/disbursements/${id}`)).body.data.attempts as { attempt_no: number; result: string; transaction_reference: string | null; failure_reason: string | null }[];
    console.log('[gate] attempts:\n' + attempts.map((a) => `  #${a.attempt_no} ${a.result} ${a.transaction_reference ?? ''}${a.failure_reason ?? ''}`).join('\n'));
    expect(attempts.map((a) => [a.attempt_no, a.result])).toEqual([
      [1, 'failed'],
      [2, 'successful'],
    ]);
    const ledger = await ownerQuery(h, "SELECT entry_type, component, debit::text, credit::text FROM loan_ledger WHERE loan_id = $1 ORDER BY id", [loan.id]);
    console.log('[gate] ledger:', JSON.stringify(ledger));
    expect(ledger).toEqual([{ entry_type: 'disbursement', component: 'principal', debit: '10000.00', credit: '0.00' }]);

    const sched = (await admin.agent.get(`/api/v1/loans/${loan.id}/schedule`)).body.data;
    const rows = sched.instalments.map((i: { instalment_no: number; due_date: string; principal_due: string; interest_due: string; total_due: string; principal_left: string }) => `${i.instalment_no} ${i.due_date} ${i.principal_due} ${i.interest_due} ${i.total_due} ${i.principal_left}`);
    console.log('[gate] schedule (§18.4 Example 1, total interest rounded down to a rupee, F-08):\n  ' + rows.join('\n  ') + `\n  interest_total ${sched.schedule.interest_total}`);
    expect(rows[0]).toBe(`1 ${dueOn(7)} 1000.00 23.00 1023.00 9000.00`);
    expect(rows[9]).toBe(`10 ${dueOn(70)} 1000.00 23.00 1023.00 0.00`);
    expect(sched.schedule.interest_total).toBe('230.00');
    const l = (await admin.agent.get(`/api/v1/loans/${loan.id}`)).body.data;
    expect(l).toMatchObject({ status: 'active', disbursed_amount: '10000.00', balances: { principal_outstanding: '10000.00' }, next_due: { instalment_no: 1, due_date: dueOn(7), amount: '1023.00' } });
    const quote = await admin.agent.get(`/api/v1/loans/${loan.id}/closure-quote`);
    console.log('[gate] closure quote:', quote.status, quote.body.code, quote.body.detail);
    expect([quote.status, quote.body.code]).toEqual([409, 'policy_tbd']);
  });

  it('prints the disbursement date on the loan card as the IST day the money went out', async () => {
    const loanId = state.loans![0]!.id;
    // Decision 0021: the customer's page lists each loan with its amount, for the two downloads.
    const [own] = await ownerQuery(h, 'SELECT customer_id, sanctioned_amount::text AS amount FROM loans WHERE id = $1', [loanId]);
    const history = await admin.agent.get(`/api/v1/customers/${own.customer_id}/history`);
    expect(history.body.data.loans).toEqual(expect.arrayContaining([expect.objectContaining({ id: loanId, status: 'active', sanctioned_amount: own.amount })]));
    // Another agent reaches neither the list nor either document (rule 4).
    for (const path of [`/customers/${own.customer_id}/history`, `/customers/${own.customer_id}/documents/application-form.pdf`, `/loans/${loanId}/documents/loan-card.pdf`, `/documents/generated?loan_id=${loanId}`]) {
      expect([path, (await agentB.agent.get(`/api/v1${path}`)).status]).toEqual([path, 404]);
    }
    const [row] = await ownerQuery(h, "SELECT to_char(activated_at AT TIME ZONE 'Asia/Kolkata', 'DD-MM-YYYY') AS d FROM loans WHERE id = $1", [loanId]);
    const res = await admin.agent.get(`/api/v1/loans/${loanId}/documents/loan-card.pdf`).buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(res.status, String(res.body)).toBe(200);
    const f = join(mkdtempSync(join(tmpdir(), 'nwcard-')), 'card.pdf');
    writeFileSync(f, res.body as Buffer);
    const text = execFileSync('pdftotext', [f, '-'], { encoding: 'utf8' }).replace(/\s+/g, ' ');
    const printed = /LOAN DISBURSEMENT DATE: (\S+)/.exec(text)?.[1];
    console.log('[gate] loan card disbursement date:', printed, 'activated_at (IST):', row.d);
    expect(printed).toBe(row.d);
  }, 60_000);

  it('shows Agent A the disbursement status only, and Agent B nothing', async () => {
    const asAgent = await agentA.agent.get(`/api/v1/disbursements/${state.disbursementId}`);
    console.log('[gate] agent view of a disbursement:', JSON.stringify(asAgent.body.data));
    expect(Object.keys(asAgent.body.data).sort()).toEqual(['disbursed_on', 'full_name', 'id', 'loan_id', 'loan_no', 'status']);
    expect((await agentB.agent.get(`/api/v1/disbursements/${state.disbursementId}`)).status).toBe(404);
    expect((await agentB.agent.get(`/api/v1/loans/${state.loans![0]!.id}`)).status).toBe(404);
    const list = await agentA.agent.get('/api/v1/disbursements');
    expect(list.body.data.every((d: Record<string, unknown>) => !('net_amount' in d))).toBe(true);
  });

  it('reverses a disbursement before any repayment: principal back to ₹0.00, loan cancelled', async () => {
    const loan = state.loans![1]!;
    // Decision 0019: without a photo, the preparer confirms the form is signed on paper, unless the setting is off.
    const body = { loan_id: loan.id, net_amount: '10000.00', deductions: [], payment_method: 'cash', beneficiary_name: 'DUMMY Gate6 Member 2' };
    await reauth(credit);
    const send = (extra: object) => credit.agent.post('/api/v1/disbursements').set(csrf(credit)).send({ ...body, ...extra });
    expect((await send({})).body.code).toBe('documents_unsigned');
    expect((await send({ form_signed_on_paper: false })).body.code).toBe('documents_unsigned');
    await ownerQuery(h, "UPDATE settings SET value = 'false'::jsonb WHERE key = 'disbursement_paper_signature_accepted'");
    expect((await send({ form_signed_on_paper: true })).body.code).toBe('documents_unsigned');
    await ownerQuery(h, "UPDATE settings SET value = 'true'::jsonb WHERE key = 'disbursement_paper_signature_accepted'");
    const p = await send({ form_signed_on_paper: true });
    expect(p.status, JSON.stringify(p.body)).toBe(201);
    const id = p.body.data.id as string;
    expect((await admin.agent.get(`/api/v1/disbursements/${id}`)).body.data.form_signed_on_paper).toBe(true);
    expect((await admin.agent.get(`/api/v1/disbursements/${state.disbursementId}`)).body.data.form_signed_on_paper).toBe(false);
    const dupRef = await credit.agent
      .post(`/api/v1/disbursements/${id}/result`)
      .set(csrf(credit))
      .set('Idempotency-Key', randomUUID())
      .send({ result: 'successful', transaction_reference: 'DUMMY-UTR-6001', evidence_file_id: await cleanFile(credit.userId, 'financial', 'application/pdf'), occurred_at: new Date().toISOString() });
    expect([dupRef.status, dupRef.body.code]).toEqual([409, 'reference_in_use']);
    const ok = await credit.agent
      .post(`/api/v1/disbursements/${id}/result`)
      .set(csrf(credit))
      .set('Idempotency-Key', randomUUID())
      .send({ result: 'successful', without_proof: true, occurred_at: new Date().toISOString() });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    // Decision 0020: recorded without proof, under the payment's own number, and the record says so.
    const bare = await ownerQuery(h, 'SELECT t.transaction_reference = d.disbursement_no AS own_number, t.evidence_file_id, t.without_proof, l.status FROM disbursement_transactions t JOIN disbursements d ON d.id = t.disbursement_id JOIN loans l ON l.id = d.loan_id WHERE d.id = $1', [id]);
    expect(bare).toEqual([{ own_number: true, evidence_file_id: null, without_proof: true, status: 'active' }]);
    await reauth(admin);
    const rev = await admin.agent.post(`/api/v1/disbursements/${id}/reverse`).set(csrf(admin)).send({ reason: 'DUMMY: paid to the wrong account', evidence_file_id: await cleanFile(admin.userId, 'financial', 'application/pdf') });
    expect(rev.body.data, JSON.stringify(rev.body)).toMatchObject({ status: 'reversed', loan_status: 'cancelled' });
    const bal = await ownerQuery(h, 'SELECT principal_outstanding::text AS p FROM v_loan_balances WHERE loan_id = $1', [loan.id]);
    console.log('[gate] after reversal, principal outstanding:', bal[0].p);
    expect(bal[0].p).toBe('0.00');
  });
});
