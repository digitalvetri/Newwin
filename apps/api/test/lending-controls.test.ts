/** R-02 and R-03 of the 31 December fix list: who may approve, and what the approver is shown. DUMMY data only. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { VerificationsService } from '../src/modules/verifications/verifications.service';
import { adminSession, agentSession, officeSession, ownerQuery, startHarness, type Harness, type Session } from './harness';
import { approveAndDisburse, completeCustomer, csrf } from './loan-fixtures';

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
async function underReview(customerId: string, creates: Session, submits: Session): Promise<string> {
  const made = await creates.agent.post('/api/v1/applications').set(csrf(creates)).send({ product_id: product, customer_id: customerId, requested_total: '10000', tenure_weeks: 10, purpose: 'DUMMY working capital' });
  expect(made.status, made.text).toBe(201);
  const id = made.body.data.id as string;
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
