/**
 * Slice 6 gate (Appendix C), API side, on the Slice 5 five-member group on the DUMMY-GROUP
 * product (flat, 12%, weekly, instalments to ₹1, §18.4):
 *   1. approval is refused while the application has no terms that can be used, and terms never change;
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
import { adminSession, agentSession, DEMO, DEMO_PASSWORD, loadShippedTemplates, officeSession, ownerQuery, startHarness, startPdfService, type Harness, type Session } from './harness';
import { askPanCheck, cleanFile as realFile, give, holdTraining, makeReady, makeSale, panChecks, startReview } from './loan-fixtures';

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

const cleanFile = (uploader: string, classification: string, mime = 'image/png') => realFile(h, uploader, classification, mime);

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
  await makeReady(h, id);
  return { id, panConsent: await consent(id, 'pan_verification') };
}

/** Slice 5 flow: five borrowers, group with photo and leader, PAN checks, submitted, review started. */
async function groupUnderReview(amounts: string[], weeks: number) {
  const people = [];
  for (let i = 0; i < amounts.length; i++) people.push(await completeCustomer(`DUMMY Gate6 Member ${i + 1}`));
  await panChecks(h, agentA, people);
  const product = (await ownerQuery(h, "SELECT id FROM loan_products WHERE code = 'DUMMY-GROUP'"))[0].id;
  const sale = await makeSale(h, agentA, { productId: product, name: 'DUMMY Gate6 Group', members: people.map((p, i) => ({ id: p.id, amount: amounts[i]!, times: weeks })) });
  expect(sale.status).toBe('verification_completed');
  await holdTraining(h, sale.groupId);
  const { appId, memberIds: members } = sale;
  await startReview(h, admin, appId);
  const [app] = await ownerQuery(h, 'SELECT application_no FROM loan_applications WHERE id = $1', [appId]);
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
  await askPanCheck(h);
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
  state.policyId = (await ownerQuery(h, "SELECT id FROM interest_policies WHERE code = 'DUMMY-GROUP' AND version = 1"))[0].id;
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
  members: state.members!.map((id, i) => (i === 4 ? { application_member_id: id, decision: 'rejected', reason: 'DUMMY: income proof unclear' } : { application_member_id: id, decision: 'approved', tenure_weeks: 10, sanctioned_amount: '10000.00' })),
  remarks: 'DUMMY gate approval',
  version: await version(state.appId!),
});

describe('gate 1: approval uses the terms the application was sent with', () => {
  it('answers 409 policy_not_approved when it has none, and the terms it has can never be edited', async () => {
    const [mine] = await ownerQuery(h, 'SELECT interest_policy_id AS terms, product_id FROM loan_applications WHERE id = $1', [state.appId]);
    expect(mine.terms).toBe(state.policyId);
    await ownerQuery(h, 'UPDATE loan_applications SET interest_policy_id = NULL WHERE id = $1', [state.appId]);
    await ownerQuery(h, 'UPDATE loan_products SET default_interest_policy_id = NULL WHERE id = $1', [mine.product_id]);
    await reauth(admin);
    const r = await admin.agent.post(`/api/v1/applications/${state.appId}/approve`).set(csrf(admin)).send(await approveBody());
    console.log('[gate] approve without terms:', r.status, r.body.code, r.body.detail);
    expect([r.status, r.body.code]).toEqual([409, 'policy_not_approved']);
    expect((await ownerQuery(h, 'SELECT count(*)::int AS n FROM loans WHERE application_id = $1', [state.appId]))[0].n).toBe(0);
    await ownerQuery(h, 'UPDATE loan_applications SET interest_policy_id = $2 WHERE id = $1', [state.appId, state.policyId]);
    await ownerQuery(h, 'UPDATE loan_products SET default_interest_policy_id = $2 WHERE id = $1', [mine.product_id, state.policyId]);
    // The approver cannot send other terms.
    const own = await admin.agent.post(`/api/v1/applications/${state.appId}/approve`).set(csrf(admin)).send({ ...(await approveBody()), interest_policy_id: state.policyId });
    expect(own.status).toBe(422);
    // Terms in use are frozen in the database (migration 0005).
    const err = await ownerQuery(h, 'UPDATE interest_policies SET annual_rate_pct = 13 WHERE id = $1', [state.policyId]).catch((e: Error) => e.message);
    console.log('[gate] database, editing the approved terms:', err);
    expect(String(err)).toMatch(/draft a new version instead/);
  });
});

describe('gate 2: five borrowers, one rejected → four sanctioned loans and no money moved', () => {
  it('creates four loans with frozen terms, no ledger rows and ₹0.00 principal', async () => {
    const ws = await admin.agent.get(`/api/v1/approvals/${state.appId}`);
    expect(ws.status).toBe(200);
    expect(ws.body.data.members).toHaveLength(5);
    expect(ws.body.data.members[0].checks.find((c: { verification_type: string }) => c.verification_type === 'pan').is_mock).toBe(true);

    const tooHigh = await admin.agent.post(`/api/v1/applications/${state.appId}/approve`).set(csrf(admin)).send({ ...(await approveBody()), members: state.members!.map((id) => ({ application_member_id: id, decision: 'approved', tenure_weeks: 10, sanctioned_amount: '10000.01' })) });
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
    expect(loan.body.data).toMatchObject({ status: 'sanctioned', policy_code: 'DUMMY-GROUP', is_dummy_policy: true, balances: { principal_outstanding: '0.00' } });
    await drainDocs();
    const letters = await ownerQuery(h, "SELECT g.status, count(*)::int AS n FROM generated_documents g JOIN document_templates t ON t.id = g.template_id WHERE t.code = 'SANCTION_LETTER' GROUP BY g.status");
    console.log('[gate] sanction letters:', JSON.stringify(letters));
    expect(letters).toEqual([{ status: 'ready', n: 4 }]);
  });
});

describe('gate 3: money given in one press; a failed transfer is tried again as attempt 2', () => {
  it('runs failed → given, posting principal once; nobody who applied for the loan can pay it', async () => {
    const loan = state.loans![0]!;
    const cash = { loan_id: loan.id, payment_method: 'cash' };
    const upi = { loan_id: loan.id, payment_method: 'upi', upi_id: 'dummy@upi' };

    const unsigned = await give(credit, cash);
    console.log('[gate] money before the signed papers:', unsigned.status, unsigned.body.code, unsigned.body.detail);
    expect([unsigned.status, unsigned.body.code]).toEqual([409, 'documents_unsigned']);
    expect((await give(credit, { ...upi, reason: 'DUMMY' }, '/failed')).body.code).toBe('documents_unsigned');

    // The box is told the same thing the rule enforces.
    const ready = async (s: Session) => (await s.agent.get(`/api/v1/disbursements/readiness?loan_id=${loan.id}`)).body.data;
    const before = await ready(credit);
    expect(before).toMatchObject({ amount: '10000.00', charges_total: '0.00', instalment: '1023.00', payments: 10, first_due_date: dueOn(7), approved_by: { id: admin.userId, full_name: 'DUMMY Admin' }, borrower: { full_name: 'DUMMY Gate6 Member 1' }, pay_blocked: null, needs_admin_reason: false });
    expect(before.borrower.photo_file_id).toBeTruthy();
    expect(before.unsigned.length).toBeGreaterThan(0);
    await generateAndSign(loan.id, before.unsigned);
    expect((await ready(admin)).unsigned).toEqual([]);

    // C-27: the Admin gives money only with a written reason; the submitter never, whatever their role is.
    const plain = await give(admin, cash);
    expect([plain.status, plain.body.errors?.[0]?.field]).toEqual([422, 'admin_reason']);
    const [sender] = await ownerQuery(h, 'SELECT created_by FROM loan_applications WHERE id = $1', [state.appId]);
    await ownerQuery(h, 'UPDATE loan_applications SET created_by = $2 WHERE id = $1', [state.appId, credit.userId]);
    const same = await give(credit, cash);
    await ownerQuery(h, 'UPDATE loan_applications SET created_by = $2 WHERE id = $1', [state.appId, sender.created_by]);
    console.log('[gate] paid by the person who applied:', same.status, same.body.code, same.body.detail);
    expect([same.status, same.body.code]).toEqual([403, 'same_person']);
    // The amount cannot be sent at all: it is the approved amount.
    expect((await give(credit, { ...cash, net_amount: '9000.00' })).status).toBe(422);
    // A transfer needs its reference; a time to come and a cash payment that "failed" are refused.
    expect((await give(credit, upi)).body.errors[0].field).toBe('reference');
    expect((await give(credit, { ...cash, given_at: new Date(Date.now() + 86_400_000).toISOString() })).body.errors[0].field).toBe('given_at');
    expect((await give(credit, { ...cash, reason: 'DUMMY' }, '/failed')).status).toBe(422);
    expect(await ownerQuery(h, 'SELECT id FROM disbursements WHERE loan_id = $1', [loan.id])).toEqual([]);

    const failed = await give(credit, { ...upi, reason: 'DUMMY: the bank rejected the transfer' }, '/failed');
    expect(failed.body.data, JSON.stringify(failed.body)).toMatchObject({ status: 'failed', attempt_no: 1, loan_status: 'sanctioned' });
    expect(await ownerQuery(h, 'SELECT id FROM loan_ledger WHERE loan_id = $1', [loan.id])).toEqual([]);

    const key = randomUUID();
    const body = { ...upi, reference: 'DUMMY-UTR-6001', photo_file_id: await cleanFile(credit.userId, 'financial') };
    const ok = await give(credit, body, '', key);
    expect(ok.body.data, JSON.stringify(ok.body)).toMatchObject({ status: 'successful', loan_status: 'active', amount: '10000.00', replayed: false });
    const again = await give(credit, body, '', key);
    console.log('[gate] same Idempotency-Key sent again:', again.status, JSON.stringify(again.body.data));
    expect(again.body.data).toMatchObject({ id: ok.body.data.id, status: 'successful', replayed: true });
    // Pressed again on another screen: nothing is paid twice.
    expect((await give(credit, cash)).body.code).toBe('live_disbursement_exists');
    state.disbursementId = ok.body.data.id as string;

    const attempts = await ownerQuery(h, 'SELECT attempt_no, result, transaction_reference, failure_reason FROM disbursement_transactions WHERE disbursement_id = $1 ORDER BY attempt_no', [state.disbursementId]);
    console.log('[gate] attempts:\n' + attempts.map((a) => `  #${a.attempt_no} ${a.result} ${a.transaction_reference ?? ''}${a.failure_reason ?? ''}`).join('\n'));
    expect(attempts.map((a) => [a.attempt_no, a.result])).toEqual([
      [1, 'failed'],
      [2, 'successful'],
    ]);
    // A7 rule 2: the Admin's approval is the permission to pay; there is no second one.
    expect((await ownerQuery(h, 'SELECT authorised_by, prepared_by FROM disbursements WHERE id = $1', [state.disbursementId]))[0]).toEqual({ authorised_by: admin.userId, prepared_by: credit.userId });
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
    const text = execFileSync('pdftotext', ['-layout', f, '-'], { encoding: 'utf8' }).replace(/\s+/g, ' ');
    const printed = /LOAN DISBURSEMENT DATE ?:\s*(\d\S+)/.exec(text)?.[1];
    console.log('[gate] loan card disbursement date:', printed, 'activated_at (IST):', row.d);
    expect(printed).toBe(row.d);
  }, 60_000);

  it('opens to who may see payouts and sees this customer; a Field Executive is refused (C-12)', async () => {
    const own = await officeSession(h, 'credit', 'own');
    expect((await credit.agent.get(`/api/v1/disbursements/applications/${state.appId}`)).body.data.members[0].payout).toMatchObject({ id: state.disbursementId, amount: '10000.00', reference: 'DUMMY-UTR-6001' });
    expect((await own.agent.get(`/api/v1/disbursements/applications/${state.appId}`)).status).toBe(404);
    expect((await own.agent.get('/api/v1/disbursements')).body.data).toEqual([]);
    expect((await own.agent.get('/api/v1/disbursements/desk')).body).toMatchObject({ data: [], counts: { to_pay: 0, problem: 0 } });
    for (const s of [agentA, agentB]) for (const path of [`/applications/${state.appId}`, '/desk', '']) expect((await s.agent.get(`/api/v1/disbursements${path}`)).status).toBe(403);
    expect((await agentB.agent.get(`/api/v1/loans/${state.loans![0]!.id}`)).status).toBe(404);
  });

  it('a wrong payout entry is cancelled by the Admin with opposite entries, and the loan goes back to "To pay"', async () => {
    const loan = state.loans![1]!;
    const form = (await credit.agent.get(`/api/v1/disbursements/readiness?loan_id=${loan.id}`)).body.data;
    await generateAndSign(loan.id, form.unsigned);
    // One bank reference pays one loan.
    const dupRef = await give(credit, { loan_id: loan.id, payment_method: 'upi', upi_id: 'dummy@upi', reference: 'DUMMY-UTR-6001' });
    expect([dupRef.status, dupRef.body.code]).toEqual([409, 'reference_in_use']);
    const ok = await give(credit, { loan_id: loan.id, payment_method: 'cash' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    // Without a photo, under the payout's own number, and the record says so.
    const bare = await ownerQuery(h, 'SELECT t.transaction_reference = d.disbursement_no AS own_number, t.evidence_file_id, t.without_proof, l.status FROM disbursement_transactions t JOIN disbursements d ON d.id = t.disbursement_id JOIN loans l ON l.id = d.loan_id WHERE d.id = $1', [ok.body.data.id]);
    expect(bare).toEqual([{ own_number: true, evidence_file_id: null, without_proof: true, status: 'active' }]);

    const ask = (s: Session) => s.agent.post('/api/v1/disbursements/requests').set(csrf(s)).send({ kind: 'wrong_payout', loan_id: loan.id, reason: 'DUMMY: the money was not given' });
    const asked = await ask(credit);
    expect(asked.status, asked.text).toBe(201);
    expect((await ask(credit)).body.code).toBe('request_open');
    const decide = (s: Session) => s.agent.post(`/api/v1/disbursements/requests/${asked.body.data.id}/decide`).set(csrf(s)).send({ decision: 'approved' });
    expect((await decide(credit)).status).toBe(403);
    const done = await decide(admin);
    expect(done.body.data, done.text).toMatchObject({ status: 'approved', loan_status: 'sanctioned' });
    expect((await decide(admin)).status).toBe(409);
    const [bal] = await ownerQuery(h, 'SELECT principal_outstanding::text AS p FROM v_loan_balances WHERE loan_id = $1', [loan.id]);
    const entries = await ownerQuery(h, 'SELECT entry_type, debit::text, credit::text FROM loan_ledger WHERE loan_id = $1 ORDER BY id', [loan.id]);
    console.log('[gate] after the wrong entry was cancelled:', bal.p, JSON.stringify(entries));
    expect(bal.p).toBe('0.00');
    expect(entries).toEqual([
      { entry_type: 'disbursement', debit: '10000.00', credit: '0.00' },
      { entry_type: 'disbursement_reversal', debit: '0.00', credit: '10000.00' },
    ]);
    // Given again, really this time: a new payout with a new plan; the old one stays in the records.
    const second = await give(credit, { loan_id: loan.id, payment_method: 'cash' });
    expect(second.body.data, second.text).toMatchObject({ loan_status: 'active' });
    expect(second.body.data.disbursement_no).not.toBe(ok.body.data.disbursement_no);
    expect(await ownerQuery(h, 'SELECT version_no, is_current FROM repayment_schedules WHERE loan_id = $1 ORDER BY version_no', [loan.id])).toEqual([{ version_no: 1, is_current: false }, { version_no: 2, is_current: true }]);
  });

  it('the Admin may give the money with a reason, and an approved loan can be sent back and cancelled', async () => {
    const [, , third, fourth] = state.loans!;
    await generateAndSign(third!.id, (await credit.agent.get(`/api/v1/disbursements/readiness?loan_id=${third!.id}`)).body.data.unsigned);
    const back = await credit.agent.post('/api/v1/disbursements/requests').set(csrf(credit)).send({ kind: 'send_back', loan_id: third!.id, reason: 'DUMMY: the amount looks wrong' });
    expect(back.status, back.text).toBe(201);
    // Nobody pays while the Admin's answer is open.
    expect((await give(admin, { loan_id: third!.id, payment_method: 'cash', admin_reason: 'DUMMY: manager on leave' })).body.code).toBe('request_open');
    const answer = (id: string, decision: string) => admin.agent.post(`/api/v1/disbursements/requests/${id}/decide`).set(csrf(admin)).send({ decision });
    expect((await answer(back.body.data.id, 'rejected')).body.data).toMatchObject({ loan_status: 'sanctioned' });
    expect((await give(admin, { loan_id: third!.id, payment_method: 'cash', admin_reason: 'DUMMY: manager on leave' })).body.data).toMatchObject({ loan_status: 'active' });
    expect((await ownerQuery(h, 'SELECT admin_reason FROM disbursements WHERE loan_id = $1', [third!.id]))[0].admin_reason).toBe('DUMMY: manager on leave');

    const off = await credit.agent.post('/api/v1/disbursements/requests').set(csrf(credit)).send({ kind: 'send_back', loan_id: fourth!.id, reason: 'DUMMY: the member no longer wants it' });
    expect((await answer(off.body.data.id, 'approved')).body.data).toMatchObject({ loan_status: 'cancelled' });
    expect((await give(credit, { loan_id: fourth!.id, payment_method: 'cash' })).status).toBe(409);
  });
});
