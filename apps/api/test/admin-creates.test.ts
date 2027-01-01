/**
 * Decision 0027: the Admin adds customers, runs the checks and applies for the three kinds of loan. One
 * person still never creates a loan and approves or pays it. Real server, real browser; DUMMY data only.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEMO } from '../../../database/demo/demo';
import { adminSession, officeSession, ownerQuery, startHarness, type Harness, type Session } from './harness';
import { completeCustomer, give, holdTraining, makeSale, reauth, startReview } from './loan-fixtures';
import { shot, startScreens, type Screens } from './screens';

let h: Harness;
let ui: Screens;
let admin: Session;
let admin2: Session;
let credit: Session;

const call = (s: Session, m: 'get' | 'post' | 'put' | 'patch', path: string, body: object = {}) => {
  const r = s.agent[m](`/api/v1${path}`).set({ 'X-CSRF-Token': s.csrf, 'Idempotency-Key': randomUUID() });
  return Buffer.isBuffer(body) ? r.set('Content-Type', 'application/octet-stream').send(body) : m === 'get' ? r : r.send(body);
};
const product = async (type: string) => (await ownerQuery(h, 'SELECT id FROM loan_products WHERE loan_type = $1 AND is_active ORDER BY code LIMIT 1', [type]))[0].id as string;
const version = async (id: string) => (await ownerQuery(h, 'SELECT version FROM loan_applications WHERE id = $1', [id]))[0].version as number;
const decision = async (appId: string) => ({
  version: await version(appId),
  members: (await ownerQuery(h, 'SELECT id, requested_amount FROM application_members WHERE application_id = $1', [appId])).map((m) => ({ application_member_id: m.id, decision: 'approved', tenure_weeks: 10, sanctioned_amount: m.requested_amount })),
});

beforeAll(async () => {
  h = await startHarness('api_admin_creates');
  admin = await adminSession(h);
  admin2 = await adminSession(h, DEMO.admin2.phone);
  credit = await officeSession(h, 'credit');
  await ownerQuery(h, "UPDATE settings SET value = '[]'::jsonb WHERE key = 'disbursement_required_signed_documents'");
  // The sample data has no business product.
  const made = await call(admin, 'post', '/products', { name: 'DUMMY Business weekly', loan_type: 'business', amounts: ['10000'], times: [10], annual_rate_pct: '12', way: 'weekly', processing_charge: '0', document_charge: '0' });
  expect(made.status, made.text).toBe(201);
  const on = await call(admin, 'patch', `/products/${made.body.data.id}`, { is_active: true });
  expect(on.status, on.text).toBe(200);
  ui = await startScreens(h);
}, 180_000);
afterAll(async () => { await ui?.close(); await h?.close(); });

describe('a customer added by the Admin', () => {
  let id: string;
  it('is added and the card is uploaded; the same Admin cannot pass the card, and the page says so', async () => {
    const w = await call(admin, 'post', '/walk-ins', { full_name: 'DUMMY Admin Added', date_of_birth: '1989-06-15', gender: 'female', primary_mobile: '9820000311', branch_id: h.ids.branch1, consent: { notice_version: 'DUMMY-v1', language: 'ta', method: 'in_app' } });
    expect(w.status, w.text).toBe(201);
    id = w.body.data.id;
    for (const part of ['front', 'back']) {
      const up = await call(admin, 'put', `/walk-ins/${id}/aadhaar?part=${part}`, readFileSync(join(__dirname, 'fixtures', 'card-masked.png')));
      expect(up.status, up.text).toBe(200);
    }
    expect((await call(admin, 'post', `/walk-ins/${id}/aadhaar/submit`, {})).body.data.walk_in_status).toBe('in_review');
    const own = await call(admin, 'post', `/walk-ins/${id}/aadhaar/review`, { decision: 'accept', remarks: 'DUMMY', aadhaar_last4: '8642' });
    expect([own.status, own.body.code]).toEqual([403, 'same_person']);
    const p = await ui.open(DEMO.admin.phone, `/verification/${id}`);
    await p.getByText('You added this person, so another Admin must check the card.').waitFor();
    expect(await p.getByRole('button', { name: 'Accept' }).count()).toBe(0);
    await p.context().close();
  });

  it('another Admin passes the card, and the first one registers the customer', async () => {
    const p = await ui.open(DEMO.admin2.phone, `/verification/${id}`);
    await p.getByRole('button', { name: 'Accept' }).waitFor();
    await p.context().close();
    const ok = await call(admin2, 'post', `/walk-ins/${id}/aadhaar/review`, { decision: 'accept', remarks: 'DUMMY seen', aadhaar_last4: '8642' });
    expect(ok.status, ok.text).toBe(200);
    const c = await call(admin, 'post', `/walk-ins/${id}/convert`, {});
    expect(c.status, c.text).toBeLessThan(300);
    const now = (await ownerQuery(h, 'SELECT version FROM customers WHERE id = $1', [c.body.data.customer_id]))[0].version;
    const edit = await call(admin, 'patch', `/customers/${c.body.data.customer_id}`, { version: now, occupation: 'DUMMY tailoring' });
    expect(edit.status, edit.text).toBe(200);
  });
});

describe('a loan created by the Admin', () => {
  it('has the three boxes on the Sales page and the button on the Verification page', async () => {
    const p = await ui.open(DEMO.admin.phone, '/sales');
    const box = p.getByRole('region', { name: 'New loan' });
    await box.waitFor();
    expect(await box.getByRole('link').count()).toBe(3);
    await shot(p, 'admin-new-loan');
    await box.getByRole('link', { name: /Individual/ }).click();
    await p.waitForURL(/\/sales\/(forms|new)\//);
    await p.getByRole('combobox', { name: /^Product/ }).waitFor();
    await p.goto('/verification');
    await p.getByRole('button', { name: '+ New walk-in' }).waitFor();
    await p.context().close();
  });

  it.each(['individual', 'business', 'group'] as const)('%s: its creator cannot approve it, another Admin can, and the creator cannot pay it', async (kind) => {
    const people = [];
    for (let i = 0; i < (kind === 'group' ? 5 : 1); i++) people.push(await completeCustomer(h, `DUMMY By Admin ${kind} ${i + 1}`, `A${kind[0]!.toUpperCase()}`));
    const sale = await makeSale(h, admin, { kind, productId: await product(kind), name: 'DUMMY Group By Admin', members: people.map((c) => ({ id: c.id, amount: '10000', times: 10 })),
      ...(kind === 'business' ? { over: { business: { name: 'DUMMY Tea Shop', business_type: 'retail_shop', address: '12, DUMMY Street, Coimbatore' } } } : {}) });
    if (kind === 'group') {
      // The training and the house visits stay with the Branch Manager.
      const no = await call(admin, 'post', `/groups/${sale.groupId}/cgt-done`);
      expect([no.status, no.body.code]).toEqual([403, 'forbidden']);
      const g = await ui.open(DEMO.admin.phone, `/sales/groups/${sale.groupId}`);
      await g.getByRole('button', { name: 'Edit name and date' }).waitFor();
      for (const name of ['Change', 'CGT done']) expect(await g.getByRole('button', { name, exact: true }).count(), name).toBe(0);
      await g.context().close();
      await holdTraining(h, sale.groupId);
    }
    await reauth(admin);
    await reauth(admin2);
    // The approval page tells the creator so, and has no button to start or decide.
    const p = await ui.open(DEMO.admin.phone, `/approval/${sale.appId}`);
    await p.getByText(/^You (created|submitted) this application, so another person must decide it/).first().waitFor();
    expect(await p.getByRole('button', { name: /Start review|Approve and sanction/ }).count()).toBe(0);
    await p.context().close();
    await startReview(h, admin2, sale.appId);
    const own = await call(admin, 'post', `/applications/${sale.appId}/approve`, await decision(sale.appId));
    expect([own.status, own.body.code], own.text).toEqual([403, 'same_person']);
    const ok = await call(admin2, 'post', `/applications/${sale.appId}/approve`, await decision(sale.appId));
    expect(ok.status, ok.text).toBe(200);
    const loan = (await ownerQuery(h, 'SELECT id FROM loans WHERE application_id = $1 ORDER BY loan_no LIMIT 1', [sale.appId]))[0].id;
    const pay = await give(admin, { loan_id: loan, payment_method: 'cash', admin_reason: 'DUMMY: the manager is away' });
    expect([pay.status, pay.body.code], pay.text).toEqual([403, 'same_person']);
    await reauth(credit);
    const paid = await give(credit, { loan_id: loan, payment_method: 'cash' });
    expect(paid.status, paid.text).toBe(200);
  }, 60_000);
});
