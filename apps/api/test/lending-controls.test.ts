/** R-02 and R-03 of the 31 December fix list: who may approve, and what the approver is shown. DUMMY data only. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { VerificationsService } from '../src/modules/verifications/verifications.service';
import { adminSession, agentSession, officeSession, ownerQuery, startHarness, type Harness, type Session } from './harness';
import { activeIndividualLoan, approveAndDisburse, completeCustomer, confirmIncome, csrf } from './loan-fixtures';

let h: Harness;
let admin: Session;
let agentA: Session;
let manager: Session;
let product: string;

beforeAll(async () => {
  h = await startHarness('api_lending');
  [admin, agentA, manager] = [await adminSession(h), await agentSession(h, 'agentA'), await officeSession(h, 'manager')];
  product = (await ownerQuery(h, "SELECT id FROM loan_products WHERE loan_type = 'individual' AND is_active"))[0]!.id;
});
afterAll(async () => { await h?.close(); });

async function borrower(name: string, prefix: string) {
  const p = await completeCustomer(h, name, prefix);
  expect((await agentA.agent.post('/api/v1/verifications').set(csrf(agentA)).send({ customer_id: p.id, verification_type: 'pan', consent_id: p.panConsent })).status).toBe(202);
  await h.built.app.get(VerificationsService).drain();
  return p.id;
}

/** Created by one person, submitted by another, then under review. */
async function underReview(customerId: string, creates: Session, submits: Session, declared = '0.00'): Promise<string> {
  const made = await creates.agent.post('/api/v1/applications').set(csrf(creates)).send({ product_id: product, customer_id: customerId, requested_total: '10000', tenure_weeks: 10, purpose: 'DUMMY working capital' });
  expect(made.status, made.text).toBe(201);
  const id = made.body.data.id as string;
  const repeat = (await ownerQuery(h, 'SELECT 1 FROM loans WHERE customer_id = $1', [customerId])).length > 0;
  if (repeat) await confirmIncome(submits, customerId, declared);
  const version = async () => (await ownerQuery(h, 'SELECT version FROM loan_applications WHERE id = $1', [id]))[0]!.version;
  const sent = await submits.agent.post(`/api/v1/applications/${id}/submit`).set(csrf(submits)).send({ version: await version() });
  expect(sent.body.data?.status, sent.text).toBe('verification_completed');
  expect((await admin.agent.post(`/api/v1/applications/${id}/start-review`).set(csrf(admin)).send({ version: await version() })).status).toBe(200);
  return id;
}

describe('R-02: nobody approves a loan they created or submitted', () => {
  it.each([
    ['created', 'R2A', () => [manager, agentA] as const, 'You created this application, so another person must decide it'],
    ['submitted', 'R2B', () => [agentA, manager] as const, 'You submitted this application, so another person must decide it'],
  ] as const)('refuses the person who %s it, even while they hold the Admin role', async (_what, prefix, who, why) => {
    const id = await underReview(await borrower(`DUMMY ${prefix} Person`, prefix), ...who());
    const [cover] = await ownerQuery(h, "INSERT INTO role_covers (user_id, role_id, from_date, to_date, reason, granted_by) SELECT $1, id, (now() AT TIME ZONE 'Asia/Kolkata')::date, (now() AT TIME ZONE 'Asia/Kolkata')::date, 'DUMMY leave', $2 FROM roles WHERE code = 'ADMIN' RETURNING id", [manager.userId, admin.userId]);
    const seen = (await manager.agent.get(`/api/v1/approvals/${id}`)).body.data;
    expect(seen.cannot_decide).toBe(why);
    const policy = (await ownerQuery(h, "SELECT id FROM interest_policies WHERE status = 'approved' LIMIT 1"))[0]!.id;
    const approve = await manager.agent.post(`/api/v1/applications/${id}/approve`).set(csrf(manager)).send({ interest_policy_id: policy, tenure_weeks: 10, members: [{ application_member_id: seen.members[0].application_member_id, decision: 'approved', sanctioned_amount: '10000' }], version: seen.version });
    const reject = await manager.agent.post(`/api/v1/applications/${id}/reject`).set(csrf(manager)).send({ reason: 'DUMMY', version: seen.version });
    await ownerQuery(h, 'UPDATE role_covers SET ended_at = now(), ended_by = $2 WHERE id = $1', [cover!.id, admin.userId]);
    for (const x of [approve, reject]) expect([x.status, x.body.code, x.body.detail]).toEqual([403, 'same_person', why]);
    expect((await ownerQuery(h, 'SELECT status, (SELECT count(*)::int FROM loans WHERE application_id = $1) AS loans FROM loan_applications WHERE id = $1', [id]))[0]).toEqual({ status: 'under_review', loans: 0 });

    // The Admin, who did neither, decides it.
    expect((await admin.agent.get(`/api/v1/approvals/${id}`)).body.data.cannot_decide).toBeNull();
    await approveAndDisburse(h, { admin }, id, { amount: '10000.00', weeks: 10, disbursedAt: new Date().toISOString(), prefix, payLater: true });
  });
});

describe('R-03: the approver sees lateness and what the borrower already pays New Win', () => {
  it('counts active CRM loans as obligations and says how late each is', async () => {
    const day = (n: number) => new Date(Date.now() - n * 86_400_000);
    // ₹10,000 at 12% flat for 10 weeks: ₹1,023.00 a week (hand worked, A4). Given 18 days ago: week 1 is 11 days late, week 2 is 4.
    const first = await activeIndividualLoan(h, { admin, agentA }, { name: 'DUMMY Late Payer', amount: '10000.00', weeks: 10, disbursedAt: day(18).toISOString(), prefix: 'R3A' });
    const credit = await officeSession(h, 'credit');
    const paid = await credit.agent.post('/api/v1/collections').set({ ...csrf(credit), 'Idempotency-Key': randomUUID() }).send({ client_uuid: randomUUID(), loan_id: first.loan.id, amount: '500.00', payment_mode: 'cash', collected_at: new Date().toISOString() });
    expect(paid.status, paid.text).toBe(201);
    // The borrower tells of ₹1,500.00 a month elsewhere.
    const id = await underReview(first.customerId, agentA, agentA, '1500.00');
    const w = (await admin.agent.get(`/api/v1/approvals/${id}`)).body.data;
    // Weeks 1 and 2 less ₹500: 2046.00 - 500.00. A month: 1023.00 x 52 / 12 = 4433.00.
    expect(w.warnings.filter((x: { code: string }) => ['overdue', 'existing_loan'].includes(x.code)).map((x: { message: string }) => x.message)).toEqual([
      `DUMMY Late Payer is 11 days late on loan ${first.loan.loan_no}: ₹1546.00 unpaid`,
      `DUMMY Late Payer already has loan ${first.loan.loan_no} (₹4433.00 a month)`,
    ]);
    expect(w.members[0]).toMatchObject({ crm_monthly_obligations: '4433.00', total_monthly_obligations: '5933.00' });
    // The same figures as the overdue list.
    const late = (await admin.agent.get('/api/v1/overdue')).body.data.find((x: { loan_no: string }) => x.loan_no === first.loan.loan_no);
    expect([late.days_overdue, late.overdue_amount]).toEqual([11, '1546.00']);
    // The list of applications says it too.
    const row = (await admin.agent.get('/api/v1/approvals/queue')).body.data.find((x: { application_id: string }) => x.application_id === id);
    expect(row.warnings).toEqual(expect.arrayContaining(['overdue', 'existing_loan']));

    // Once approved, the loan this application became is not counted against itself.
    await approveAndDisburse(h, { admin }, id, { amount: '10000.00', weeks: 10, disbursedAt: new Date().toISOString(), prefix: 'R3B' });
    expect((await admin.agent.get(`/api/v1/approvals/${id}`)).body.data.members[0].crm_monthly_obligations).toBe('4433.00');
  });

  it('counts nothing for a first loan, and an approved loan that is not paid yet costs nothing so far', async () => {
    const c = await borrower('DUMMY First Loan', 'R3C');
    const one = await underReview(c, agentA, agentA);
    const at = async (id: string) => (await admin.agent.get(`/api/v1/approvals/${id}`)).body.data;
    expect((await at(one)).members[0].crm_monthly_obligations).toBe('0.00');
    expect((await at(one)).warnings).toEqual([]);
    const [loan] = await approveAndDisburse(h, { admin }, one, { amount: '10000.00', weeks: 10, disbursedAt: new Date().toISOString(), prefix: 'R3C', payLater: true });
    const two = await at(await underReview(c, agentA, agentA));
    expect(two.members[0].crm_monthly_obligations).toBe('0.00');
    expect(two.warnings.map((x: { message: string }) => x.message)).toEqual([`DUMMY First Loan already has loan ${loan!.loan_no} (approved, money not given yet)`]);
  });
});
