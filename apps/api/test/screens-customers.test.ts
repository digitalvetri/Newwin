/** The 31 December fix list on the screens: customers, applications and lists (F-07, F-10, F-12 to F-20). DUMMY data only. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminSession, agentSession, DEMO, ownerQuery, startHarness, type Harness, type Session } from './harness';
import { activeIndividualLoan, completeCustomer, type ActiveLoan } from './loan-fixtures';
import { shot, startScreens, type Page, type Screens } from './screens';

const istToday = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const words = (p: Page) => p.locator('body').innerText();
const sizes = [['desktop', 1280], ['phone', 375]] as const;

let h: Harness;
let ui: Screens;
let s: { admin: Session; admin2: Session; agentA: Session };
let loan: ActiveLoan;
let customerId: string;
let applicationId: string;

beforeAll(async () => {
  h = await startHarness('api_screens_customers');
  s = { admin: await adminSession(h), admin2: await adminSession(h, DEMO.admin2.phone), agentA: await agentSession(h, 'agentA') };
  const paid = addDays(istToday(), -8); // week 1 fell due yesterday, nothing is due today
  const made = await activeIndividualLoan(h, s, { name: 'DUMMY Lists Borrower', amount: '10000.00', weeks: 10, disbursedAt: `${paid}T10:00:00+05:30`, prefix: 'SC' });
  loan = made.loan;
  customerId = made.customerId;
  applicationId = (await ownerQuery(h, 'SELECT application_id FROM loans WHERE id = $1', [loan.id]))[0]!.application_id;
  ui = await startScreens(h);
}, 180_000);
afterAll(async () => {
  await ui?.close();
  await h?.close();
});

describe('F-07: the application page offers the same form as the customer page', () => {
  it('has a download for the borrower, and names no menu that does not exist', async () => {
    for (const [name, width] of sizes) {
      const p = await ui.open(DEMO.admin.phone, `/sales/applications/${applicationId}`, width);
      const download = p.getByRole('button', { name: `Download the income generation application for ${loan.loan_no}` });
      await download.waitFor();
      expect(await words(p)).not.toContain('under Templates');
      await shot(p, `F-07-application-${name}`);
      await p.goto(`/customers/${customerId}`);
      await download.waitFor();
    }
  });
  it('before submitting, the page says when the form is made', async () => {
    const c = await completeCustomer(h, 'DUMMY Form Text', 'SF');
    const product = (await ownerQuery(h, "SELECT id FROM loan_products WHERE code = 'DUMMY-IND'"))[0]!.id;
    const made = await s.agentA.agent.post('/api/v1/applications').set('X-CSRF-Token', s.agentA.csrf).send({ product_id: product, customer_id: c.id, requested_total: '10000', tenure_weeks: 10, purpose: 'DUMMY text check' });
    expect(made.status, made.text).toBe(201);
    const p = await ui.open(DEMO.agentA.phone, `/sales/applications/${made.body.data.id}?step=review`);
    await p.getByText(/The application form is saved for each borrower when you submit/).waitFor();
    expect(await words(p)).not.toContain('None is generated at submission');
    await shot(p, 'F-07-before-submitting');
  });
});

describe('F-12: the individual loan card', () => {
  it('names the three steps there are', async () => {
    for (const [name, width] of sizes) {
      const p = await ui.open(DEMO.agentA.phone, '/sales', width);
      await p.getByText('3 steps: borrower, loan, check and submit').waitFor();
      expect(await words(p)).not.toContain('6 steps');
      await shot(p, `F-12-sales-${name}`);
    }
  });
});

describe('F-13: Verification', () => {
  it('opens on All for an admin', async () => {
    for (const [name, width] of sizes) {
      const p = await ui.open(DEMO.admin.phone, '/verification', width);
      expect(await p.getByRole('tab', { selected: true }).innerText()).toMatch(/^All/);
      await shot(p, `F-13-verification-${name}`);
    }
  });
});

