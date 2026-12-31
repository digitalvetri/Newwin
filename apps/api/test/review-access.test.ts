/** Faults found by the permissions review of the 31 December branch (docs/NEW_WIN_FIX_LOG.md, Phase 4). DUMMY data only. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminSession, officeSession, ownerQuery, startHarness, type Harness, type Session } from './harness';
import { cleanFile, completeCustomer, csrf, reauth } from './loan-fixtures';

let h: Harness;
let admin: Session;
let manager: Session;
let policyId: string;
let productId: string;
const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const post = (s: Session, path: string, body: object = {}) => s.agent.post(`/api/v1${path}`).set(csrf(s)).send(body);
const get = (s: Session, path: string) => s.agent.get(`/api/v1${path}`);
const aadhaar = async (customerId: string) => (await ownerQuery(h, "SELECT status FROM verifications WHERE customer_id = $1 AND verification_type = 'aadhaar'", [customerId]))[0]!.status;
const version = async (app: string) => (await ownerQuery(h, 'SELECT version FROM loan_applications WHERE id = $1', [app]))[0]!.version;
const attach = async (customerId: string, type: string) => {
  const file = await cleanFile(h, manager.userId, 'identity');
  const r = await post(manager, `/customers/${customerId}/documents`, { document_type: type, file_id: file });
  expect(r.status, r.text).toBe(201);
  return file;
};
const cover = async (code: string, branchId?: string) => {
  const [role] = await ownerQuery(h, 'SELECT id FROM roles WHERE code = $1', [code]);
  const r = await post(admin, `/users/${manager.userId}/covers`, { role_id: role!.id, ...(branchId ? { branch_id: branchId } : {}), from_date: today, to_date: today, reason: 'DUMMY leave' });
  expect(r.status, r.text).toBe(201);
  return async () => {
    const e = await post(admin, `/users/${manager.userId}/covers/${r.body.data.id}/end`, { reason: 'DUMMY back' });
    expect(e.status, e.text).toBeLessThan(300);
  };
};

beforeAll(async () => {
  h = await startHarness('api_review_access');
  [admin, manager] = [await adminSession(h), await officeSession(h, 'manager')];
  await reauth(admin);
  policyId = (await ownerQuery(h, "SELECT id FROM interest_policies WHERE code = 'DUMMY-FLAT' AND version = 1"))[0]!.id as string;
  const r = await post(admin, `/policies/${policyId}/approve`, { approval_document_file_id: await cleanFile(h, admin.userId, 'financial', 'application/pdf'), effective_from: '2026-01-01' });
  expect(r.status, r.text).toBeLessThan(300);
  // Only the Aadhaar, which every loan needs, so the application reaches the Admin at once.
  await ownerQuery(h, "UPDATE loan_products SET required_verifications = '{}' WHERE loan_type = 'individual'");
  productId = (await ownerQuery(h, "SELECT id FROM loan_products WHERE loan_type = 'individual' AND is_active"))[0]!.id as string;
});
afterAll(async () => { await h?.close(); });

async function underReview(name: string, prefix: string) {
  const c = await completeCustomer(h, name, prefix);
  const made = await post(manager, '/applications', { product_id: productId, customer_id: c.id, requested_total: '10000', tenure_weeks: 10, purpose: 'DUMMY loan' });
  expect(made.status, made.text).toBe(201);
  const app = made.body.data.id as string;
  const sent = await post(manager, `/applications/${app}/submit`, { version: await version(app) });
  expect(sent.status, sent.text).toBe(200);
  const started = await post(admin, `/applications/${app}/start-review`, { version: await version(app) });
  expect(started.status, started.text).toBe(200);
  const [m] = await ownerQuery(h, 'SELECT id FROM application_members WHERE application_id = $1', [app]);
  const approve = async () => {
    return post(admin, `/applications/${app}/approve`, { interest_policy_id: policyId, tenure_weeks: 10, members: [{ application_member_id: m!.id, decision: 'approved', sanctioned_amount: '10000' }], remarks: 'DUMMY', version: await version(app) });
  };
  return { customerId: c.id as string, app, approve };
}
const codes = async (app: string) => ((await get(admin, `/approvals/${app}`)).body.data.warnings as { code: string }[]).map((w) => w.code);

describe('the borrower’s record changes while the Admin is reviewing', () => {
  it('a new Aadhaar picture stops the approval, and the page says so', async () => {
    const { customerId, app, approve } = await underReview('DUMMY Swapped Card', 'RVA');
    expect(await codes(app)).not.toContain('check_reopened');
    await attach(customerId, 'aadhaar_front');
    expect(await aadhaar(customerId)).toBe('pending');
    expect(await codes(app)).toContain('check_reopened');
    const r = await approve();
    expect([r.status, r.body.code, r.body.errors?.[0]?.field], r.text).toEqual([422, 'submission_incomplete', 'aadhaar']);
    expect(await ownerQuery(h, 'SELECT count(*)::int AS n FROM loans WHERE application_id = $1', [app])).toEqual([{ n: 0 }]);
    // The way back, with the application still under review: the manager starts the check, the Admin looks at the card.
    const consent = await post(manager, `/customers/${customerId}/consents`, { purpose: 'aadhaar_verification', version: 'DUMMY-v1', language: 'en', method: 'paper' });
    const [saved] = await ownerQuery(h, "SELECT id FROM consent_records WHERE customer_id = $1 AND purpose = 'aadhaar_verification' AND withdrawn_at IS NULL LIMIT 1", [customerId]);
    expect(saved, consent.text).toBeTruthy();
    const check = await post(manager, '/verifications', { customer_id: customerId, verification_type: 'aadhaar', consent_id: saved!.id });
    expect([check.status, check.body.data?.status], check.text).toEqual([202, 'manual_review']);
    expect((await approve()).status).toBe(422);
    const looked = await post(admin, `/verifications/${check.body.data.id}/review`, { decision: 'verified', remarks: 'DUMMY card seen', aadhaar_last4: '8642' });
    expect(looked.status, looked.text).toBe(200);
    expect(await codes(app)).not.toContain('check_reopened');
    const done = await approve();
    expect(done.status, done.text).toBe(200);
  });

  it('a borrower who is too young by the corrected birth date is not approved', async () => {
    const { customerId, approve } = await underReview('DUMMY Too Young', 'RVB');
    await ownerQuery(h, 'UPDATE customers SET date_of_birth = $2 WHERE id = $1', [customerId, `${Number(today.slice(0, 4)) - 12}-01-01`]);
    const r = await approve();
    expect([r.status, r.body.errors?.map((e: { field: string }) => e.field)], r.text).toEqual([422, ['date_of_birth']]);
  });

  it('an unchanged borrower is approved as before', async () => {
    const { approve } = await underReview('DUMMY Unchanged', 'RVC');
    const r = await approve();
    expect(r.status, r.text).toBe(200);
  });
});

it('the first Aadhaar picture put on file after the check opens the check again', async () => {
  const c = await completeCustomer(h, 'DUMMY First Picture', 'RVD');
  await ownerQuery(h, "DELETE FROM customer_documents WHERE customer_id = $1 AND document_type LIKE 'aadhaar%'", [c.id]);
  expect(await aadhaar(c.id)).toBe('verified');
  await attach(c.id, 'aadhaar_front');
  expect(await aadhaar(c.id)).toBe('pending');
});

describe('files after a temporary role ends', () => {
  const link = (file: string) => post(manager, `/files/${file}/view-link`, { purpose: 'DUMMY look' });

  it('a group photo opens for the managers of that branch only, whoever uploaded it', async () => {
    const credit = await officeSession(h, 'credit');
    const photo = await cleanFile(h, admin.userId, 'photo');
    const [g] = await ownerQuery(h, 'SELECT id, branch_id FROM groups LIMIT 1');
    await ownerQuery(h, 'UPDATE groups SET photo_file_id = $2, branch_id = $3 WHERE id = $1', [g!.id, photo, h.ids.branch1]);
    expect([(await link(photo)).status, (await post(credit, `/files/${photo}/view-link`, { purpose: 'DUMMY look' })).status]).toEqual([200, 200]);
    await ownerQuery(h, 'UPDATE groups SET branch_id = $2 WHERE id = $1', [g!.id, h.ids.branch2]);
    expect((await link(photo)).status).toBe(404);
    await ownerQuery(h, 'UPDATE groups SET branch_id = $2 WHERE id = $1', [g!.id, g!.branch_id]);
  });

  it('a file on another branch’s customer closes with the role; own branch and unattached files stay open', async () => {
    const own = await completeCustomer(h, 'DUMMY Own Branch', 'RVE');
    const ownFile = await attach(own.id, 'aadhaar_back');
    const loose = await cleanFile(h, manager.userId, 'identity');
    const other = await completeCustomer(h, 'DUMMY Other Branch', 'RVF');
    await ownerQuery(h, 'UPDATE customers SET branch_id = $2, center_id = NULL WHERE id = $1', [other.id, h.ids.branch2]);
    const end = await cover('BRANCH_MANAGER', h.ids.branch2);
    const file = await attach(other.id, 'aadhaar_front');
    expect((await link(file)).status).toBe(200);
    await end();
    expect((await get(manager, `/customers/${other.id}`)).status).toBe(404);
    expect((await link(file)).status).toBe(404);
    expect((await link(ownFile)).status).toBe(200);
    expect((await link(loose)).status).toBe(200);
  });

  it('a report made while covering the Admin cannot be downloaded afterwards; their own report can', async () => {
    const ready = async () => {
      const r = await manager.agent.post('/api/v1/reports/daily_collection/export').set(csrf(manager)).set('Idempotency-Key', randomUUID()).send({ format: 'xlsx', final: false, filters: { from: today, to: today } });
      expect(r.status, r.text).toBe(202);
      for (let i = 0; i < 60; i += 1) {
        const j = await get(manager, `/jobs/${r.body.data.job_id}`);
        if (j.body.data?.status !== 'queued') { expect(j.body.data.status, j.text).toBe('ready'); return r.body.data.job_id as string; }
        await new Promise((ok) => setTimeout(ok, 100));
      }
      throw new Error('export did not finish');
    };
    const mine = await ready();
    const end = await cover('ADMIN');
    const wide = await ready();
    await end();
    expect((await get(manager, `/jobs/${wide}`)).status).toBe(404);
    expect((await get(manager, `/jobs/${mine}`)).status).toBe(200);
    // Moved to another branch: the old branch's report closes too. Moved back for the tests that follow.
    for (const branch of [h.ids.branch2, h.ids.branch1]) {
      const r = await admin.agent.patch(`/api/v1/users/${manager.userId}`).set(csrf(admin)).send({ branch_id: branch });
      expect(r.status, r.text).toBe(200);
    }
    expect((await get(manager, `/jobs/${mine}`)).status).toBe(404);
  });
});
