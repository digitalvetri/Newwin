/**
 * Slice 9 gate item 6: the §33.4 end-to-end scenarios E1, E2, E3, E5, E6, E7, E8 and E9, through
 * the real API on DUMMY data (DUMMY-FLAT policy, DUMMY products, MOCK PAN checks). E4, E10, E11
 * and E12 depend on features of later slices (docs/later.md).
 *
 * Order matters: E2 closes the loan that E3 repeats; E1's loans carry E6, E7 and E9; E8 runs last
 * because it deactivates Agent A.
 */
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runExpireVerifications } from '../../worker/src/jobs/expire-verifications';
import { runInterestDemand } from '../../worker/src/jobs/interest-demand';
import { runReconciliation } from '../../worker/src/jobs/reconciliation';
import { type AppConfig } from '../src/config/config';
import { DocumentsService } from '../src/modules/documents/documents.service';
import { VerificationsService } from '../src/modules/verifications/verifications.service';
import { adminSession, agentSession, DEMO, DEMO_PASSWORD, loadShippedTemplates, login, officeSession, ownerQuery, startHarness, startPdfService, type Harness, type Session } from './harness';
import { askPanCheck, activeGroupLoans, activeIndividualLoan, completeCustomer, reauth, type ActiveLoan } from './loan-fixtures';

const csrf = (s: Session) => ({ 'X-CSRF-Token': s.csrf });
const istToday = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const weekdayOnOrBefore = (d: string) => {
  let x = d;
  while ([0, 6].includes(new Date(`${x}T00:00:00Z`).getUTCDay())) x = addDays(x, -1);
  return x;
};

let h: Harness;
let pdf: { url: string; close: () => Promise<void> };
let admin: Session;
let credit: Session;
let agentA: Session;
let agentB: Session;
const drainDocs = () => h.built.app.get(DocumentsService).drain();

async function activate(code: string) {
  const [t] = await ownerQuery(h, "SELECT id FROM document_templates WHERE code = $1 AND status = 'draft' ORDER BY version DESC LIMIT 1", [code]);
  const r = await admin.agent.post(`/api/v1/templates/${t.id}/activate`).set(csrf(admin)).send({});
  expect(r.status, `${code} ${JSON.stringify(r.body)}`).toBe(200);
}

async function pay(s: Session, loanId: string, amount: string, collectedAt: string, extra: Record<string, unknown> = {}, key = randomUUID(), clientUuid = randomUUID()) {
  return s.agent.post('/api/v1/collections').set(csrf(s)).set('Idempotency-Key', key).send({ client_uuid: clientUuid, loan_id: loanId, amount, payment_mode: 'cash', collected_at: collectedAt, ...extra });
}

async function instalment(loanId: string, n: number) {
  const [i] = await ownerQuery(h, 'SELECT due_date::text AS due, (total_due - principal_paid - interest_paid)::text AS owed FROM repayment_instalments i JOIN repayment_schedules s ON s.id = i.schedule_id AND s.is_current WHERE i.loan_id = $1 AND i.instalment_no = $2', [loanId, n]);
  return i as { due: string; owed: string };
}

async function balances(loanId: string) {
  const [b] = await ownerQuery(h, 'SELECT principal_outstanding::text AS principal, interest_due_unpaid::text AS interest FROM v_loan_balances WHERE loan_id = $1', [loanId]);
  const inst = await ownerQuery(h, 'SELECT instalment_no, principal_paid::text, interest_paid::text FROM repayment_instalments WHERE loan_id = $1 ORDER BY instalment_no', [loanId]);
  return { ...b, paid: inst.map((i) => `${i.instalment_no}:${i.principal_paid}+${i.interest_paid}`).join(' ') };
}

/** Ledger, allocations and instalment cache agree with the posted payments (what reconciliation checks). */
async function consistent(loanId: string) {
  const [r] = await ownerQuery(
    h,
    `SELECT
       (SELECT coalesce(sum(credit - debit), 0) FROM loan_ledger WHERE loan_id = $1 AND entry_type IN ('payment','payment_reversal'))::text AS ledger,
       (SELECT coalesce(sum(a.amount), 0) FROM payment_allocations a JOIN payments p ON p.id = a.payment_id WHERE p.loan_id = $1)::text AS allocations,
       (SELECT coalesce(sum(principal_paid + interest_paid), 0) FROM repayment_instalments WHERE loan_id = $1)::text AS cache,
       (SELECT coalesce(sum(amount), 0) FROM payments WHERE loan_id = $1 AND status = 'posted')::text AS posted`,
    [loanId],
  );
  expect([r.ledger, r.allocations, r.cache], JSON.stringify(r)).toEqual([r.posted, r.posted, r.posted]);
  return r as { ledger: string; posted: string };
}

/** §33.3 reconciliation as the worker runs it; returns its findings. */
async function reconciliationFindings(): Promise<unknown[]> {
  const pool = new pg.Pool({ connectionString: h.ownerUrl });
  try {
    return (await runReconciliation(pool, istToday(), 'manual')).findings;
  } finally {
    await pool.end();
  }
}

beforeAll(async () => {
  pdf = await startPdfService();
  h = await startHarness('api_scen', { pdf: { url: pdf.url, timeoutMs: 30000 } } as Partial<AppConfig>);
  await askPanCheck(h);
  admin = await adminSession(h);
  credit = await officeSession(h, 'credit');
  agentA = await agentSession(h, 'agentA');
  agentB = await agentSession(h, 'agentB');
  await loadShippedTemplates(h);
  for (const code of ['WEEKLY_RECEIPT', 'INDIVIDUAL_RECEIPT', 'INCOME_GEN_APPLICATION']) await activate(code);
  // Q-54 is open: a DUMMY validity of one year for PAN, so verified checks get a valid_until (E3).
  await ownerQuery(h, `UPDATE settings SET value = '{"pan": 365}'::jsonb WHERE key = 'verification_validity_days'`);
}, 120_000);
afterAll(async () => {
  if (h) await drainDocs();
  await h?.close();
  await pdf?.close();
});

// ---------------------------------------------------------------------------------------------
let e2: { applicationId: string; customerId: string; loan: ActiveLoan };

describe('E2: individual first-cycle loan to closure', () => {
  it('closes the loan when the last payment clears it; balance zero; no-dues certificate', async () => {
    const first = weekdayOnOrBefore(addDays(istToday(), -70));
    const f = await activeIndividualLoan(h, { admin, agentA }, { name: 'DUMMY E2 Borrower', amount: '10000.00', weeks: 10, disbursedAt: `${addDays(first, -7)}T10:00:00+05:30`, prefix: 'E2' });
    e2 = f;
    const [cyc] = await ownerQuery(h, 'SELECT cycle_no FROM loan_cycles WHERE loan_id = $1', [f.loan.id]);
    expect(cyc.cycle_no).toBe(1);
    const [owed] = await ownerQuery(h, 'SELECT sum(total_due)::text AS n FROM repayment_instalments i JOIN repayment_schedules s ON s.id = i.schedule_id AND s.is_current WHERE i.loan_id = $1', [f.loan.id]);

    // The certificate template is still a draft: the loan closes, and the screen says why there is no certificate.
    const p = await pay(agentA, f.loan.id, owed.n, new Date().toISOString());
    expect(p.status, JSON.stringify(p.body)).toBe(201);
    console.log('[gate] E2 final payment', owed.n, '→ loan_status', p.body.data.loan_status, 'closure_document', JSON.stringify(p.body.data.closure_document));
    expect(p.body.data.loan_status).toBe('closed');
    expect(p.body.data.closure_document).toMatchObject({ status: 'not_generated' });
    let loan = (await admin.agent.get(`/api/v1/loans/${f.loan.id}`)).body.data;
    expect(loan.closure).toMatchObject({ closure_type: 'scheduled', certificate: null, reason: 'Certificate template is a draft: activate it in Templates' });
    expect(loan.balances.principal_outstanding).toBe('0.00');
    const more = await pay(agentA, f.loan.id, '1.00', new Date().toISOString());
    expect([more.status, more.body.code]).toEqual([409, 'loan_not_active']);

    // Activate the template; a reversal reopens the loan, the next payment closes it again with a certificate.
    await activate('CLOSURE_CERTIFICATE');
    const req = await credit.agent.post(`/api/v1/collections/${p.body.data.payment_id}/reversal-requests`).set(csrf(credit)).send({ reason: 'DUMMY: cash counted short at the office' });
    expect(req.status, JSON.stringify(req.body)).toBe(201);
    await reauth(admin);
    const rev = await admin.agent.post(`/api/v1/reversal-requests/${req.body.data.id}/decide`).set(csrf(admin)).send({ decision: 'approved', remarks: 'DUMMY: checked' });
    console.log('[gate] E2 reversal after closure:', JSON.stringify(rev.body.data));
    expect(rev.body.data).toMatchObject({ status: 'approved', loan_reopened: true });
    loan = (await admin.agent.get(`/api/v1/loans/${f.loan.id}`)).body.data;
    expect([loan.status, loan.closed_at, loan.closure_type, loan.closure]).toEqual(['active', null, null, null]);

    const again = await pay(agentA, f.loan.id, owed.n, new Date().toISOString());
    expect(again.body.data.loan_status, JSON.stringify(again.body)).toBe('closed');
    await drainDocs();
    loan = (await admin.agent.get(`/api/v1/loans/${f.loan.id}`)).body.data;
    console.log('[gate] E2 loan after closing:', JSON.stringify({ status: loan.status, closure: loan.closure, balances: loan.balances }));
    expect(loan.closure).toMatchObject({ closure_type: 'scheduled', certificate: { status: 'ready' } });
    expect(Object.values(loan.balances)).toEqual(['0.00', '0.00', '0.00', '0.00', '0.00']);
    const [cert] = await ownerQuery(h, "SELECT g.data_snapshot->'loan' AS loan, f.size_bytes::int AS bytes FROM generated_documents g JOIN files f ON f.id = g.file_id WHERE g.id = $1", [loan.closure.certificate.id]);
    console.log('[gate] E2 certificate data:', JSON.stringify(cert.loan), 'pdf bytes', cert.bytes);
    expect(cert.loan).toMatchObject({ loan_no: f.loan.loan_no, outstanding: '0.00', total_repaid: owed.n });
    const audit = await ownerQuery(h, "SELECT action FROM audit_logs WHERE (entity_type = 'loan' AND entity_id = $1) OR action = 'document.void' ORDER BY id", [f.loan.id]);
    expect(audit.map((a) => a.action).filter((a) => ['loan.close', 'loan.reopen', 'document.void'].includes(a))).toEqual(['loan.close', 'loan.reopen', 'loan.close']);
    await consistent(f.loan.id);
    expect(await reconciliationFindings()).toEqual([]);
  });

  it('voids the certificate when a reversal reopens the loan, and keeps the voided row', async () => {
    const [p] = await ownerQuery(h, "SELECT id FROM payments WHERE loan_id = $1 AND status = 'posted'", [e2.loan.id]);
    const req = await credit.agent.post(`/api/v1/collections/${p.id}/reversal-requests`).set(csrf(credit)).send({ reason: 'DUMMY: second test of reopening' });
    await reauth(admin);
    expect((await admin.agent.post(`/api/v1/reversal-requests/${req.body.data.id}/decide`).set(csrf(admin)).send({ decision: 'approved' })).body.data.loan_reopened).toBe(true);
    const certs = await ownerQuery(h, "SELECT g.document_no, g.status, g.voided_at IS NOT NULL AS void, g.void_reason FROM generated_documents g JOIN document_templates t ON t.id = g.template_id WHERE g.loan_id = $1 AND t.code = 'CLOSURE_CERTIFICATE'", [e2.loan.id]);
    console.log('[gate] E2 certificates after reopening:', JSON.stringify(certs));
    expect(certs).toHaveLength(1);
    expect(certs[0]).toMatchObject({ status: 'ready', void: true });
    const unvoid = await ownerQuery(h, 'SELECT 1').then(() =>
      ownerQuery(h, 'UPDATE generated_documents SET voided_at = NULL, voided_by = NULL, void_reason = NULL WHERE document_no = $1', [certs[0].document_no]).then(
        () => 'allowed',
        (e: Error) => e.message,
      ),
    );
    expect(unvoid).toContain('a voided document stays void');
    // Close it again for E3.
    const [owed] = await ownerQuery(h, 'SELECT sum(total_due - principal_paid - interest_paid)::text AS n FROM repayment_instalments WHERE loan_id = $1', [e2.loan.id]);
    expect((await pay(agentA, e2.loan.id, owed.n, new Date().toISOString())).body.data.loan_status).toBe('closed');
    await drainDocs();
  });
});

// ---------------------------------------------------------------------------------------------
describe('E3: the same customer takes a repeat loan', () => {
  it('keeps the Customer ID, numbers it cycle 2, and needs the expired check again', async () => {
    const [before] = await ownerQuery(h, 'SELECT customer_code FROM customers WHERE id = $1', [e2.customerId]);
    const [v0] = await ownerQuery(h, "SELECT id, status, valid_until::text FROM verifications WHERE customer_id = $1 AND verification_type = 'pan'", [e2.customerId]);
    console.log('[gate] E3 PAN check from cycle 1:', JSON.stringify(v0));
    expect(v0.valid_until).toBe(addDays(istToday(), 365));
    // A year passes (DUMMY: the date is moved back in the test database), then the daily job runs.
    await ownerQuery(h, 'UPDATE verifications SET valid_until = $2 WHERE id = $1', [v0.id, addDays(istToday(), -1)]);
    const pool = new pg.Pool({ connectionString: h.ownerUrl });
    try {
      const r = await runExpireVerifications(pool, istToday());
      expect(r.expired).toBeGreaterThanOrEqual(1);
      expect((await runExpireVerifications(pool, istToday())).expired).toBe(0);
    } finally {
      await pool.end();
    }
    // Repeat borrowers confirm income again (§11.3).
    await ownerQuery(h, "INSERT INTO income_assessments (customer_id, area_type, family_size, earning_members, dependent_members, customer_monthly_income, household_monthly_income, household_annual_income, assessed_by, assessed_at) VALUES ($1,'rural',4,2,2,9000,11000,132000,$2, now() + interval '1 minute')", [e2.customerId, h.ids.agentA]);
    const product = (await ownerQuery(h, "SELECT id FROM loan_products WHERE loan_type = 'individual' AND is_active"))[0].id;
    const created = await agentA.agent.post('/api/v1/applications').set(csrf(agentA)).send({ product_id: product, customer_id: e2.customerId, requested_total: '15000.00', tenure_weeks: 10, purpose: 'DUMMY repeat working capital' });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const appId = created.body.data.id;
    let app = (await agentA.agent.get(`/api/v1/applications/${appId}`)).body.data;
    expect(app.members[0]).toMatchObject({ customer_code: before.customer_code, cycle_type: 'repeat' });
    expect(app.members[0].checks).toEqual([{ type: 'aadhaar', status: 'verified', shown: 'checked_by_hand' }, { type: 'pan', status: 'expired', shown: 'expired' }]);
    console.log('[gate] E3 repeat application member:', JSON.stringify({ customer_code: app.members[0].customer_code, cycle_type: app.members[0].cycle_type, checks: app.members[0].checks }));

    // The check is requested again (it restarts in place) and passes.
    const [consent] = await ownerQuery(h, "SELECT id FROM consent_records WHERE customer_id = $1 AND purpose = 'pan_verification'", [e2.customerId]);
    const again = await agentA.agent.post('/api/v1/verifications').set(csrf(agentA)).send({ customer_id: e2.customerId, verification_type: 'pan', consent_id: consent.id });
    expect(again.status, JSON.stringify(again.body)).toBe(202);
    await h.built.app.get(VerificationsService).drain();
    app = (await agentA.agent.get(`/api/v1/applications/${appId}`)).body.data;
    expect(app.members[0].checks).toEqual([{ type: 'aadhaar', status: 'verified', shown: 'checked_by_hand' }, { type: 'pan', status: 'verified', shown: 'not_checked' }]);
    const sub = await agentA.agent.post(`/api/v1/applications/${appId}/submit`).set(csrf(agentA)).send({ version: app.version });
    expect(sub.body.data?.status, JSON.stringify(sub.body)).toBe('verification_completed');
    app = (await admin.agent.get(`/api/v1/applications/${appId}`)).body.data;
    expect((await admin.agent.post(`/api/v1/applications/${appId}/start-review`).set(csrf(admin)).send({ version: app.version })).status).toBe(200);
    const { approveAndDisburse } = await import('./loan-fixtures');
    const first = addDays(istToday(), 7);
    const [loan] = await approveAndDisburse(h, { admin }, appId, { amount: '15000.00', weeks: 10, disbursedAt: new Date().toISOString(), prefix: 'E3' });
    const cycles = await ownerQuery(h, 'SELECT c.cycle_no, l.loan_no, l.status, cu.customer_code FROM loan_cycles c JOIN loans l ON l.id = c.loan_id JOIN customers cu ON cu.id = c.customer_id WHERE c.customer_id = $1 ORDER BY c.cycle_no', [e2.customerId]);
    console.log('[gate] E3 cycles of', before.customer_code, JSON.stringify(cycles));
    expect(cycles.map((c) => [c.cycle_no, c.status, c.customer_code])).toEqual([
      [1, 'closed', before.customer_code],
      [2, 'active', before.customer_code],
    ]);
    expect(cycles[1].loan_no).toBe(loan!.loan_no);
  });
});

// ---------------------------------------------------------------------------------------------
describe('E5: application returned and resubmitted', () => {
  it('opens only the flagged fields and keeps both PDF versions', async () => {
    const p = await completeCustomer(h, 'DUMMY E5 Borrower', 'E5');
    expect((await agentA.agent.post('/api/v1/verifications').set(csrf(agentA)).send({ customer_id: p.id, verification_type: 'pan', consent_id: p.panConsent })).status).toBe(202);
    await h.built.app.get(VerificationsService).drain();
    const product = (await ownerQuery(h, "SELECT id FROM loan_products WHERE loan_type = 'individual' AND is_active"))[0].id;
    const created = await agentA.agent.post('/api/v1/applications').set(csrf(agentA)).send({ product_id: product, customer_id: p.id, requested_total: '20000.00', tenure_weeks: 10, purpose: 'DUMMY working capital' });
    const appId = created.body.data.id;
    let app = (await agentA.agent.get(`/api/v1/applications/${appId}`)).body.data;
    const v1 = await agentA.agent.post(`/api/v1/applications/${appId}/submit`).set(csrf(agentA)).send({ version: app.version });
    expect(v1.body.data.application_forms).toHaveLength(1);
    app = (await admin.agent.get(`/api/v1/applications/${appId}`)).body.data;
    const review = await admin.agent.post(`/api/v1/applications/${appId}/start-review`).set(csrf(admin)).send({ version: app.version });
    const ret = await admin.agent
      .post(`/api/v1/applications/${appId}/request-correction`)
      .set(csrf(admin))
      .send({ reason: 'DUMMY: amount too high for the income', items: [{ field: 'requested_amount', member_id: app.members[0].application_member_id }], version: review.body.data.version });
    expect(ret.body.data?.status, JSON.stringify(ret.body)).toBe('correction_required');

    app = (await agentA.agent.get(`/api/v1/applications/${appId}`)).body.data;
    console.log('[gate] E5 editable after return:', JSON.stringify(app.editable));
    const tenure = await agentA.agent.patch(`/api/v1/applications/${appId}`).set(csrf(agentA)).send({ version: app.version, tenure_weeks: 15 });
    const purpose = await agentA.agent.patch(`/api/v1/applications/${appId}`).set(csrf(agentA)).send({ version: app.version, purpose: 'DUMMY changed' });
    console.log('[gate] E5 unflagged fields:', tenure.status, tenure.body.code, purpose.status, purpose.body.code);
    expect([tenure.status, tenure.body.code, purpose.status, purpose.body.code]).toEqual([409, 'not_editable', 409, 'not_editable']);
    const fixed = await agentA.agent.patch(`/api/v1/applications/${appId}`).set(csrf(agentA)).send({ version: app.version, requested_total: '10000.00' });
    expect(fixed.status, JSON.stringify(fixed.body)).toBe(200);
    const v2 = await agentA.agent.post(`/api/v1/applications/${appId}/submit`).set(csrf(agentA)).send({ version: fixed.body.data.version });
    expect(v2.body.data?.status, JSON.stringify(v2.body)).toBe('verification_completed');
    await drainDocs();

    const list = await agentA.agent.get(`/api/v1/documents/generated?application_id=${appId}`);
    const forms = list.body.data.filter((d: { template_code: string; loan_id: string | null }) => d.template_code === 'INCOME_GEN_APPLICATION' && !d.loan_id);
    const snaps = await ownerQuery(h, "SELECT document_no, status, file_id, data_snapshot->'loan'->>'amount_applied' AS amount FROM generated_documents WHERE application_id = $1 ORDER BY generated_at", [appId]);
    console.log('[gate] E5 application PDFs:', JSON.stringify(snaps));
    expect(forms).toHaveLength(2);
    expect(snaps.map((s) => [s.status, s.amount])).toEqual([
      ['ready', '20000.00'],
      ['ready', '10000.00'],
    ]);
    expect(snaps[0].file_id).not.toBe(snaps[1].file_id);
    // Both open for the agent who has the customer's full profile.
    for (const s of snaps) {
      const link = await agentA.agent.post(`/api/v1/files/${s.file_id}/view-link`).set(csrf(agentA)).send({ purpose: 'E5 check' });
      expect(link.status, JSON.stringify(link.body)).toBe(200);
    }
    const hist = await ownerQuery(h, 'SELECT action FROM approval_history WHERE application_id = $1 ORDER BY id', [appId]);
    expect(hist.map((r) => r.action)).toEqual(['submitted', 'review_started', 'correction_requested', 'resubmitted']);
  });
});

// ---------------------------------------------------------------------------------------------
let group: { groupId: string; loans: ActiveLoan[]; applicationId: string };
const AMOUNTS = ['10000.00', '15000.00', '20000.00', '25000.00', '30000.00'];

describe('E1: group of five', () => {
  it('keeps every member’s amount separate: four approved, one rejected, three disbursed, one transfer failed, three weeks collected', async () => {
    // This group product also offers 25,000 and 30,000 for one member.
    await ownerQuery(h, "INSERT INTO loan_product_options (product_id, option_set, option_type, value) SELECT p.id, 'product', 'amount', v FROM loan_products p, unnest(ARRAY[25000, 30000]) v WHERE p.code = 'DUMMY-GROUP'");
    const first = weekdayOnOrBefore(addDays(istToday(), -21));
    group = await activeGroupLoans(
      h,
      { admin, agentA },
      { names: [1, 2, 3, 4, 5].map((n) => `DUMMY E1 Member 0${n}`), amount: '10000.00', amounts: AMOUNTS, reject: [4], failTransfer: [3], weeks: 10, disbursedAt: `${addDays(first, -7)}T10:00:00+05:30`, groupName: 'DUMMY E1 Group', prefix: 'E1' },
    );
    const members = await ownerQuery(
      h,
      `SELECT m.member_application_no AS no, m.requested_amount::text AS requested, m.member_status AS status, m.sanctioned_amount::text AS sanctioned, l.status AS loan, d.status AS transfer, d.net_amount::text AS paid_out
         FROM application_members m LEFT JOIN loans l ON l.application_member_id = m.id LEFT JOIN disbursements d ON d.loan_id = l.id
        WHERE m.application_id = $1 ORDER BY m.member_application_no`,
      [group.applicationId],
    );
    console.log('[gate] E1 members after approval and disbursement:\n' + members.map((m) => `        ${m.no} requested ${m.requested} ${m.status} sanctioned ${m.sanctioned} loan ${m.loan} transfer ${m.transfer} ${m.paid_out}`).join('\n'));
    expect(members.map((m) => [m.requested, m.status, m.sanctioned, m.loan, m.transfer, m.paid_out])).toEqual([
      ['10000.00', 'approved', '10000.00', 'active', 'successful', '10000.00'],
      ['15000.00', 'approved', '15000.00', 'active', 'successful', '15000.00'],
      ['20000.00', 'approved', '20000.00', 'active', 'successful', '20000.00'],
      ['25000.00', 'approved', '25000.00', 'sanctioned', 'failed', '25000.00'],
      ['30000.00', 'rejected', null, null, null, null],
    ]);
    const active = group.loans.slice(0, 3);
    for (const week of [1, 2, 3]) {
      for (const l of active) {
        const i = await instalment(l.id, week);
        const r = await pay(agentA, l.id, i.owed, `${i.due}T11:00:00+05:30`);
        expect(r.status, JSON.stringify(r.body)).toBe(201);
      }
    }
    const paid = await ownerQuery(
      h,
      `SELECT l.loan_no, l.sanctioned_amount::text AS amount, count(p.id)::int AS payments, sum(p.amount)::text AS collected, b.principal_outstanding::text AS principal_left
         FROM loans l JOIN payments p ON p.loan_id = l.id AND p.status = 'posted' JOIN v_loan_balances b ON b.loan_id = l.id
        WHERE l.id = ANY($1) GROUP BY 1, 2, 5 ORDER BY 2`,
      [active.map((l) => l.id)],
    );
    console.log('[gate] E1 after three weeks:', JSON.stringify(paid));
    expect(paid.map((p) => [p.amount, p.payments])).toEqual([
      ['10000.00', 3],
      ['15000.00', 3],
      ['20000.00', 3],
    ]);
    // Each loan's principal falls by its own three instalments, not a share of the group.
    for (const [k, p] of paid.entries()) expect(Number(p.principal_left)).toBeCloseTo(Number(AMOUNTS[k]) * 0.7, -1);
    for (const l of active) await consistent(l.id);
  });
});

// ---------------------------------------------------------------------------------------------
describe('E9: UPI payment not found in the bank', () => {
  it('is rejected by the Credit Manager and the balance is unchanged', async () => {
    const l = group.loans[2]!;
    const before = await balances(l.id);
    const i = await instalment(l.id, 4);
    const upi = await pay(agentA, l.id, i.owed, new Date().toISOString(), { payment_mode: 'upi', transaction_reference: 'DUMMY-UPI-E9-01' });
    expect(upi.body.data.status).toBe('pending_confirmation');
    const rej = await credit.agent.post(`/api/v1/collections/${upi.body.data.payment_id}/confirm`).set(csrf(credit)).send({ decision: 'rejected', remarks: 'DUMMY: not on the bank statement' });
    expect(rej.body.data).toMatchObject({ status: 'rejected' });
    const after = await balances(l.id);
    console.log('[gate] E9 balance before/after the rejected UPI:', JSON.stringify(before), JSON.stringify(after));
    expect(after).toEqual(before);
    await consistent(l.id);
  });
});

describe('E7: signal lost while saving', () => {
  it('creates one payment when the phone sends again with the same key, and again under a new key', async () => {
    const l = group.loans[2]!;
    const i = await instalment(l.id, 4);
    const key = randomUUID();
    const entry = randomUUID();
    const at = new Date().toISOString();
    const a = await pay(agentA, l.id, i.owed, at, {}, key, entry);
    const b = await pay(agentA, l.id, i.owed, at, {}, key, entry);
    const c = await pay(agentA, l.id, i.owed, at, {}, randomUUID(), entry);
    console.log('[gate] E7 three sends:', a.status, b.status, c.status, 'payment ids', a.body.data.payment_id === b.body.data.payment_id && b.body.data.payment_id === c.body.data.payment_id ? 'all the same' : 'DIFFERENT');
    expect(a.status).toBe(201);
    expect([b.body.data.payment_id, c.body.data.payment_id]).toEqual([a.body.data.payment_id, a.body.data.payment_id]);
    const [n] = await ownerQuery(h, 'SELECT count(*)::int AS n FROM payments WHERE client_uuid = $1', [entry]);
    expect(n.n).toBe(1);
    await consistent(l.id);
  });
});

describe('E6: agent enters a payment on the wrong loan', () => {
  it('is reversed by another person; both loans end correct', async () => {
    const right = group.loans[0]!;
    const wrong = group.loans[1]!;
    // Today's interest demands, as the 00:05 job posts them, so "before" includes what is due today.
    const pool = new pg.Pool({ connectionString: h.ownerUrl });
    try {
      await runInterestDemand(pool, istToday());
    } finally {
      await pool.end();
    }
    const rightBefore = await balances(right.id);
    const wrongBefore = await balances(wrong.id);
    const w = await instalment(wrong.id, 4);
    const p = await pay(agentA, wrong.id, w.owed, new Date().toISOString());
    expect(p.status).toBe(201);
    const req = await agentA.agent.post(`/api/v1/collections/${p.body.data.payment_id}/reversal-requests`).set(csrf(agentA)).send({ reason: 'DUMMY: entered on the wrong member' });
    expect(req.status, JSON.stringify(req.body)).toBe(201);
    await reauth(admin);
    const ok = await admin.agent.post(`/api/v1/reversal-requests/${req.body.data.id}/decide`).set(csrf(admin)).send({ decision: 'approved', remarks: 'DUMMY: confirmed with the group leader' });
    expect(ok.body.data, JSON.stringify(ok.body)).toMatchObject({ status: 'approved', payment_status: 'reversed' });
    const r = await instalment(right.id, 4);
    const correct = await pay(agentA, right.id, r.owed, new Date().toISOString(), { remarks: `Replaces ${p.body.data.payment_no}` });
    expect(correct.status).toBe(201);
    const wrongAfter = await balances(wrong.id);
    const rightAfter = await balances(right.id);
    const [who] = await ownerQuery(h, 'SELECT x.requested_by = $2 AS by_agent, x.decided_by = $3 AS by_admin FROM payment_reversals x WHERE x.id = $1', [req.body.data.id, h.ids.agentA, h.ids.adminId]);
    console.log('[gate] E6 wrong loan before/after:', JSON.stringify(wrongBefore), JSON.stringify(wrongAfter), '\n        right loan before/after:', JSON.stringify(rightBefore), JSON.stringify(rightAfter), '\n        requested by agent, decided by admin:', JSON.stringify(who));
    expect(wrongAfter).toEqual(wrongBefore);
    expect(rightAfter.paid.split(' ')[3]).toMatch(/^4:[1-9]/);
    expect(who).toEqual({ by_agent: true, by_admin: true });
    await consistent(wrong.id);
    await consistent(right.id);
  });
});

// ---------------------------------------------------------------------------------------------
describe('E8: Agent A leaves the company', () => {
  it('moves the accounts to Agent B, ends access and keeps the history', async () => {
    const loanId = group.loans[0]!.id;
    expect((await agentB.agent.get(`/api/v1/loans/${loanId}`)).status).toBe(404);
    const refused = await admin.agent.post(`/api/v1/users/${h.ids.agentA}/deactivate`).set(csrf(admin)).send({ reason: 'DUMMY: resigned' });
    console.log('[gate] E8 stop login with accounts still given:', refused.status, refused.body.code, refused.body.detail);
    expect([refused.status, refused.body.code]).toEqual([409, 'work_to_hand_over']);

    const open = await ownerQuery(h, 'SELECT center_id, group_id, customer_id FROM agent_assignments WHERE agent_id = $1 AND effective_to IS NULL', [h.ids.agentA]);
    const viaCollection = await ownerQuery(h, 'SELECT DISTINCT l.customer_id FROM collection_assignments ca JOIN loans l ON l.id = ca.loan_id WHERE ca.agent_id = $1 AND ca.effective_to IS NULL', [h.ids.agentA]);
    const targets = [
      ...open.map((a) => (a.center_id ? { type: 'center', id: a.center_id } : a.group_id ? { type: 'group', id: a.group_id } : { type: 'customer', id: a.customer_id })),
      ...viaCollection.filter((c) => !open.some((a) => a.customer_id === c.customer_id)).map((c) => ({ type: 'customer', id: c.customer_id })),
    ];
    const moved = await admin.agent.post('/api/v1/assignments').set(csrf(admin)).send({ agent_id: h.ids.agentB, from_agent_id: h.ids.agentA, targets, move_collections: true, reason: 'DUMMY: Agent A leaving' });
    expect(moved.status, JSON.stringify(moved.body)).toBeLessThan(300);
    const [paymentsBefore] = await ownerQuery(h, 'SELECT count(*)::int AS n FROM payments WHERE collected_by = $1', [h.ids.agentA]);

    const done = await admin.agent.post(`/api/v1/users/${h.ids.agentA}/deactivate`).set(csrf(admin)).send({ reason: 'DUMMY: resigned' });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    const oldSession = await agentA.agent.get('/api/v1/auth/session');
    const relogin = await login(h, DEMO.agentA.phone, DEMO_PASSWORD);
    const nowB = await agentB.agent.get(`/api/v1/loans/${loanId}`);
    const [paymentsAfter] = await ownerQuery(h, 'SELECT count(*)::int AS n FROM payments WHERE collected_by = $1', [h.ids.agentA]);
    const [audit] = await ownerQuery(h, "SELECT count(*)::int AS n FROM audit_logs WHERE actor_id = $1", [h.ids.agentA]);
    console.log('[gate] E8 moved:', JSON.stringify(moved.body.data), '\n        old session:', oldSession.status, '| new login:', relogin.status, relogin.body.code, '| Agent B opens the loan:', nowB.status, '\n        payments by Agent A kept:', paymentsBefore.n, '→', paymentsAfter.n, '| audit rows by Agent A:', audit.n);
    expect(oldSession.status).toBe(401);
    expect(relogin.status).toBeGreaterThanOrEqual(400);
    expect(nowB.status).toBe(200);
    expect(paymentsAfter.n).toBe(paymentsBefore.n);
    expect(paymentsAfter.n).toBeGreaterThan(0);
    expect(audit.n).toBeGreaterThan(0);
  });
});
