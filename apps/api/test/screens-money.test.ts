/** The 31 December fix list on the screens: money and loans (F-01 to F-06, F-11). DUMMY data only. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminSession, agentSession, DEMO, officeSession, ownerQuery, startHarness, type Harness, type Session } from './harness';
import { activeIndividualLoan, type ActiveLoan } from './loan-fixtures';
import { shot, startScreens, type Page, type Screens } from './screens';

const istToday = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Part 4 of the customer form. */
const form = (p: Page) => p.locator('main form');
const box = (p: Page, name: RegExp) => form(p).getByRole('textbox', { name });

let h: Harness;
let ui: Screens;
let s: { admin: Session; manager: Session; credit: Session; agentA: Session };
let loan: ActiveLoan;
let customerId: string;

beforeAll(async () => {
  h = await startHarness('api_screens_money');
  s = { admin: await adminSession(h), manager: await officeSession(h, 'manager'), credit: await officeSession(h, 'credit'), agentA: await agentSession(h, 'agentA') };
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
    const p = await ui.open(DEMO.credit.phone, `/collection/loans/${loan.id}`);
    await p.getByText('Arrears').waitFor();
    const card = p.locator('dl').first();
    await expect.poll(() => card.innerText()).toContain('₹1,023');
    await p.getByLabel(/Amount received/).fill('500');
    await p.getByRole('button', { name: 'Save payment' }).click();
    await p.getByText('Payment posted').waitFor();
    await expect.poll(() => card.innerText()).toContain('₹523');
    await expect.poll(() => card.innerText()).not.toContain('₹1,023');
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
    const p = await ui.open(DEMO.credit.phone, `/collection/loans/${loan.id}`);
    await p.getByLabel(/Amount received/).fill('5,23');
    expect(await p.getByRole('button', { name: 'Save payment' }).isDisabled()).toBe(true);
    await p.getByLabel(/Amount received/).fill('0,523');
    await p.getByLabel('Mode').selectOption('upi');
    await p.getByLabel(/UTR or reference/).fill('DUMMY-F05');
    await p.getByRole('button', { name: 'Save payment' }).click();
    await p.getByText('Saved, waiting for the transfer to be confirmed').waitFor();
    expect(await p.locator('body').innerText()).toContain('₹523');
  });

  it('the income boxes take 9000 and 15,000 exactly as typed', async () => {
    const p = await ui.open(DEMO.manager.phone, `/customers/${customerId}/form?part=family`);
    await box(p, /^Customer.s monthly income/).fill('9000');
    await box(p, /^Household monthly income/).fill('15,000');
    await form(p).getByRole('radio', { name: 'No' }).last().check();
    const sent = p.waitForRequest((r) => r.url().endsWith('/family-income') && r.method() === 'PUT');
    await form(p).getByRole('button', { name: 'Save and next' }).click();
    const r = (await (await sent).response())!;
    expect(r.status(), await r.text()).toBe(200);
    const [saved] = await ownerQuery(h, 'SELECT customer_monthly_income, household_monthly_income, household_annual_income FROM income_assessments WHERE customer_id = $1 ORDER BY assessed_at DESC LIMIT 1', [customerId]);
    expect(saved).toEqual({ customer_monthly_income: '9000.00', household_monthly_income: '15000.00', household_annual_income: '180000.00' });
  });
});

describe('F-11: the income form starts from what is saved', () => {
  it('shows the saved amounts and loans, and never answers "No" to other loans by itself', async () => {
    const saved = { area_type: 'urban', family: [], customer_monthly_income: '9000.00', household_monthly_income: '15000.00', has_existing_loans: true, existing_loans: [{ lender: 'DUMMY Bank', loan_amount: '20000.00', instalment: '1500.00' }], assets: [] };
    const put = async (b: object) => { const r = await s.manager.agent.put(`/api/v1/customers/${customerId}/family-income`).set('X-CSRF-Token', s.manager.csrf).send(b); expect(r.status, r.text).toBe(200); };
    await put(saved);
    const p = await ui.open(DEMO.manager.phone, `/customers/${customerId}/form?part=family`);
    await box(p, /^Customer.s monthly income/).waitFor();
    expect(await box(p, /^Customer.s monthly income/).inputValue()).toBe('9000.00');
    expect(await box(p, /^Household monthly income/).inputValue()).toBe('15000.00');
    expect(await form(p).getByRole('combobox', { name: 'Area' }).inputValue()).toBe('urban');
    expect(await form(p).getByRole('radio', { name: 'Yes' }).last().isChecked()).toBe(true);
    expect(await box(p, /^Company/).inputValue()).toBe('DUMMY Bank');
    await shot(p, 'F-11-income-form');
    await put({ ...saved, has_existing_loans: false, existing_loans: [] });
    await p.reload();
    await box(p, /^Customer.s monthly income/).waitFor();
    for (const name of ['Yes', 'No']) expect(await form(p).getByRole('radio', { name }).last().isChecked()).toBe(false);
    await form(p).getByRole('button', { name: 'Save and next' }).click();
    await form(p).getByRole('alert').first().waitFor();
    expect(await p.url()).toContain('part=family');
  });
});

describe('F-02: "Fix" on the income of a repeat loan', () => {
  it('opens the income, shows the saved amounts, and one save settles it', async () => {
    const product = (await ownerQuery(h, "SELECT id FROM loan_products WHERE loan_type = 'individual' AND is_active"))[0]!.id;
    const made = await s.agentA.agent.post('/api/v1/applications').set('X-CSRF-Token', s.agentA.csrf).send({ product_id: product, customer_id: customerId, requested_total: '10000', tenure_weeks: 10, purpose: 'DUMMY repeat loan' });
    expect(made.status, made.text).toBe(201);
    const p = await ui.open(DEMO.agentA.phone, `/sales/applications/${made.body.data.id}?step=review`);
    const line = p.getByRole('list', { name: 'Problems to fix' }).getByRole('listitem').filter({ hasText: 'confirm income again' });
    await line.getByRole('link', { name: 'Fix' }).click();
    await box(p, /^Customer.s monthly income/).waitFor();
    expect(await box(p, /^Customer.s monthly income/).inputValue()).toBe('9000.00');
    expect(await box(p, /^Household monthly income/).inputValue()).toBe('15000.00');
    await form(p).getByRole('radio', { name: 'No' }).last().check();
    await shot(p, 'F-02-confirm-income');
    await form(p).getByRole('button', { name: /^Save/ }).click();
    // Back on the loan by itself.
    await p.getByRole('heading', { name: 'Before submitting' }).waitFor();
    expect(await p.locator('body').innerText()).not.toContain('confirm income again');
  });
});

describe('F-06: the weekly amount at the Loan step', () => {
  it('shows it after the amount and weeks are chosen; the product page flags a product that is on without a rate', async () => {
    const p = await ui.open(DEMO.agentA.phone, `/sales/new/individual?customer=${customerId}&step=loan`);
    await p.getByLabel(/Loan amount/).selectOption({ label: '₹10,000' });
    await p.getByLabel(/Duration/).selectOption('10');
    await p.getByText('Weekly payment about').waitFor();
    expect(await p.locator('body').innerText()).toContain('₹1,023');
    await shot(p, 'F-06-weekly-amount');
    await ownerQuery(h, "UPDATE loan_products SET default_interest_policy_id = NULL WHERE code = 'DUMMY-GROUP'");
    const a = await ui.open(DEMO.admin.phone, '/settings/products');
    await a.getByText('On, but not ready').waitFor();
    await a.getByText('No new loan can start until this is done').waitFor();
    await shot(a, 'F-06-products');
  });
});
