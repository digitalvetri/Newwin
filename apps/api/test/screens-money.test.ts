/** The 31 December fix list on the screens: money and loans (F-01 to F-06, F-11). DUMMY data only. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminSession, agentSession, DEMO, startHarness, type Harness, type Session } from './harness';
import { activeIndividualLoan, type ActiveLoan } from './loan-fixtures';
import { shot, startScreens, type Screens } from './screens';

const istToday = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

let h: Harness;
let ui: Screens;
let s: { admin: Session; admin2: Session; agentA: Session };
let loan: ActiveLoan;
let customerId: string;

beforeAll(async () => {
  h = await startHarness('api_screens_money');
  s = { admin: await adminSession(h), admin2: await adminSession(h, DEMO.admin2.phone), agentA: await agentSession(h, 'agentA') };
  // Paid 8 days ago: week 1 fell due yesterday.
  const paid = addDays(istToday(), -8);
  const made = await activeIndividualLoan(h, s, { name: 'DUMMY Screens Borrower', amount: '10000.00', weeks: 10, firstDueDate: addDays(paid, 7), disbursedAt: `${paid}T10:00:00+05:30`, prefix: 'SM' });
  loan = made.loan;
  customerId = made.customerId;
  ui = await startScreens(h);
}, 180_000);
afterAll(async () => {
  await ui?.close();
  await h?.close();
});

describe('F-01: a loan with no approved terms', () => {
  it('the loan page opens and says the terms are missing', async () => {
    const p = await ui.open(DEMO.admin.phone, `/disbursement/loans/${h.ids.loanViaCollection}`);
    await p.getByText('This loan has no approved terms').waitFor();
    await p.getByText('This loan cannot be paid').waitFor();
    await shot(p, 'F-01-loan-page');
  });
});

describe('F-04 and F-03: after a payment', () => {
  it('the top card shows the new figures at once, and the balance says what it includes', async () => {
    const p = await ui.open(DEMO.admin.phone, `/collection/loans/${loan.id}`);
    await p.getByText('Arrears').waitFor();
    const card = p.locator('dl').first();
    await expect.poll(() => card.innerText()).toContain('₹1,023.00');
    await p.getByLabel(/Amount received/).fill('500');
    await p.getByRole('button', { name: 'Save payment' }).click();
    await p.getByText('Payment posted').waitFor();
    await expect.poll(() => card.innerText()).toContain('₹523.00');
    await expect.poll(() => card.innerText()).not.toContain('₹1,023.00');
    const words = ['Principal outstanding', 'Interest due, unpaid', 'Total balance after this payment'];
    for (const w of words) await p.getByText(w, { exact: true }).last().waitFor();
    await shot(p, 'F-04-after-payment');
    await p.locator('a[href^="/collection/receipts/"]').first().click();
    await p.getByRole('heading', { name: /^Receipt / }).waitFor();
    for (const w of words) await p.getByText(w, { exact: true }).waitFor();
    expect(await p.locator('body').innerText()).not.toContain('Balance after\n');
    await shot(p, 'F-03-receipt');
  });
});

describe('F-05: every amount box reads 500, 1,023 and 9000.00', () => {
  it('the payment box takes a comma', async () => {
    const p = await ui.open(DEMO.admin.phone, `/collection/loans/${loan.id}`);
    await p.getByLabel(/Amount received/).fill('5,23');
    expect(await p.getByRole('button', { name: 'Save payment' }).isDisabled()).toBe(true);
    await p.getByLabel(/Amount received/).fill('0,523');
    await p.getByLabel('Mode').selectOption('upi');
    await p.getByLabel(/UTR or reference/).fill('DUMMY-F05');
    await p.getByRole('button', { name: 'Save payment' }).click();
    await p.getByText('Saved, waiting for an admin').waitFor();
    expect(await p.locator('body').innerText()).toContain('₹523.00');
  });

  it('the income boxes take 9000 and 1,80,000 exactly as typed', async () => {
    const p = await ui.open(DEMO.admin.phone, `/customers/${customerId}/complete`);
    await p.getByRole('button', { name: /Household and income/ }).click();
    await p.getByLabel(/Customer's monthly income/).fill('9000');
    await p.getByLabel(/Household annual income/).fill('1,80,000');
    const sent = p.waitForRequest((r) => r.url().endsWith('/income-assessments') && r.method() === 'POST');
    await p.locator('#section-household ~ div').getByRole('button', { name: 'Save' }).click();
    const r = (await (await sent).response())!;
    expect(r.status(), await r.text()).toBe(201);
    expect((await sent).postDataJSON()).toMatchObject({ customer_monthly_income: '9000.00', household_annual_income: '180000.00' });
  });
});
