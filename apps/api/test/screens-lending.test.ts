/** The lending controls on the screens (31 December fix list, R-01 to R-04 and Aadhaar first). DUMMY data only. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminSession, agentSession, DEMO, officeSession, ownerQuery, startHarness, type Harness, type Session } from './harness';
import { activeIndividualLoan, confirmIncome, csrf } from './loan-fixtures';
import { shotBoth, startScreens, type Screens } from './screens';

let h: Harness;
let ui: Screens;
let s: { admin: Session; agentA: Session };

beforeAll(async () => {
  h = await startHarness('api_screens_lending');
  s = { admin: await adminSession(h), agentA: await agentSession(h, 'agentA') };
  await officeSession(h, 'manager');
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
    await p.getByText(`DUMMY Late Payer is 11 days late on loan ${first.loan.loan_no}: ₹2046.00 unpaid`).waitFor();
    await p.getByText(/₹4,433\.00 for loans in this CRM/).waitFor();
    await shotBoth(p, 'R03-approval');
  });
});
