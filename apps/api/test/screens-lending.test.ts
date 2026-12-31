/** The lending controls on the screens (31 December fix list, R-01 to R-04 and Aadhaar first). DUMMY data only. */
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminSession, agentSession, DEMO, officeSession, ownerQuery, startHarness, type Harness, type Session } from './harness';
import { activeIndividualLoan, completeCustomer, confirmIncome, csrf } from './loan-fixtures';
import { shotBoth, startScreens, type Screens } from './screens';

let h: Harness;
let ui: Screens;
let s: { admin: Session; agentA: Session; manager: Session };

beforeAll(async () => {
  h = await startHarness('api_screens_lending');
  s = { admin: await adminSession(h), agentA: await agentSession(h, 'agentA'), manager: await officeSession(h, 'manager') };
  ui = await startScreens(h);
}, 180_000);
afterAll(async () => {
  await ui?.close();
  await h?.close();
});

describe('R-03: the approval screen', () => {
  it('warns with days and amount, and adds the CRM loan to the obligations', async () => {
    const first = await activeIndividualLoan(h, s, { name: 'DUMMY Late Payer', amount: '10000.00', weeks: 10, disbursedAt: new Date(Date.now() - 18 * 86_400_000).toISOString(), prefix: 'SL' });
    const product = (await ownerQuery(h, "SELECT id FROM loan_products WHERE loan_type = 'individual' AND is_active"))[0]!.id;
    const made = await s.agentA.agent.post('/api/v1/applications').set(csrf(s.agentA)).send({ product_id: product, customer_id: first.customerId, requested_total: '10000', tenure_weeks: 10, purpose: 'DUMMY repeat loan' });
    const id = made.body.data.id as string;
    await confirmIncome(s.agentA, first.customerId, '1500.00');
    const version = (await ownerQuery(h, 'SELECT version FROM loan_applications WHERE id = $1', [id]))[0]!.version;
    expect((await s.agentA.agent.post(`/api/v1/applications/${id}/submit`).set(csrf(s.agentA)).send({ version })).status).toBe(200);
    const p = await ui.open(DEMO.admin.phone, `/approval/${id}`);
    await p.getByText(`DUMMY Late Payer is 11 days late on loan ${first.loan.loan_no}: ₹2,046 unpaid`).waitFor();
    await p.getByText(/₹4,433 for loans in this CRM/).waitFor();
    // R-04: nobody checked the credit of this person, and the page says so.
    await p.getByText('Credit score').first().waitFor();
    await p.getByText('Not checked').first().waitFor();
    expect(await p.getByText('Verified', { exact: true }).count()).toBe(0);
    await shotBoth(p, 'R03-approval');
  });
});

describe('R-01: an Aadhaar whose QR was not read', () => {
  it('asks the Admin for the last four digits, then says "Checked by hand"', async () => {
    const blank = await sharp({ create: { width: 800, height: 500, channels: 3, background: '#ffffff' } }).png().toBuffer();
    const made = await s.manager.agent.post('/api/v1/walk-ins').set(csrf(s.manager)).send({ full_name: 'DUMMY Hand Checked', date_of_birth: '1989-06-15', gender: 'female', primary_mobile: '9840000001', branch_id: h.ids.branch1, consent: { notice_version: 'DUMMY-v1', language: 'ta', method: 'in_app' } });
    const id = made.body.data.id as string;
    for (const part of ['front', 'back']) expect((await s.manager.agent.put(`/api/v1/walk-ins/${id}/aadhaar?part=${part}`).set(csrf(s.manager)).set('Content-Type', 'application/octet-stream').send(blank)).status).toBe(200);
    expect((await s.manager.agent.post(`/api/v1/walk-ins/${id}/aadhaar/submit`).set(csrf(s.manager)).send({ photo_matches: true })).status).toBe(202);

    const bm = await ui.open(DEMO.manager.phone, `/verification/${id}`);
    await bm.getByText('Waiting for the Admin to look at the card.').waitFor();
    expect(await bm.getByRole('button', { name: 'Accept' }).count()).toBe(0);

    const p = await ui.open(DEMO.admin.phone, `/verification/${id}`);
    await p.getByLabel(/Remarks/).fill('DUMMY: card compared');
    await p.getByRole('button', { name: 'Accept' }).click();
    await p.getByText('Type the last four digits you see on the card').first().waitFor();
    await shotBoth(p, 'R01-by-hand-asks');
    await p.getByLabel(/Last four digits on the card/).fill('8642');
    await p.getByRole('button', { name: 'Accept' }).click();
    await p.getByText(/Checked by hand: .* looked at the card and accepted it\./).waitFor();
    expect(await p.getByText('Aadhaar verified').count()).toBe(0);
    await shotBoth(p, 'R01-by-hand-done');
    await bm.goto(bm.url().replace(/\/verification\/.*/, '/verification?status=verified'));
    await bm.getByText('Checked by hand').locator('visible=true').first().waitFor();
    await shotBoth(bm, 'R01-list');
  });
});

describe('Aadhaar first: the customer page', () => {
  it('says no loan can be submitted, and sends the card to the Admin', async () => {
    const c = await completeCustomer(h, 'DUMMY Card Not Checked', 'SL');
    await ownerQuery(h, "DELETE FROM verifications WHERE customer_id = $1 AND verification_type = 'aadhaar'", [c.id]);
    await ownerQuery(h, "DELETE FROM customer_identifiers WHERE customer_id = $1 AND id_type = 'aadhaar'", [c.id]);
    const p = await ui.open(DEMO.manager.phone, `/customers/${c.id}/form?part=documents`);
    await p.getByText(/No loan can be sent for approval: the Aadhaar is not checked yet/).waitFor();
    await shotBoth(p, 'AF-needed');
    await p.getByRole('button', { name: 'Ask the Admin to check the card' }).click();
    await p.getByText(/the Admin has not looked at the Aadhaar card yet/).waitFor();
    const [v] = await ownerQuery(h, "SELECT id, status FROM verifications WHERE customer_id = $1 AND verification_type = 'aadhaar'", [c.id]);
    expect(v.status).toBe('manual_review');

    const a = await ui.open(DEMO.admin.phone, `/verification/checks/${v.id}`);
    await a.getByLabel(/Last four digits on the card/).fill('8642');
    await a.getByLabel(/Remarks/).fill('DUMMY: card compared');
    await a.getByRole('button', { name: 'Accept' }).click();
    await a.getByText('Checked by hand').waitFor();
    await shotBoth(a, 'AF-admin-done');
    await p.goto(p.url().replace(/\/form.*/, ''));
    await p.getByText('Checked by hand').first().waitFor();
    await shotBoth(p, 'AF-profile');
  });
});
