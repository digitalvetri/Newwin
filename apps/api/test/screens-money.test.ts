/** The 31 December fix list on the screens: money and loans (F-01 to F-06, F-11). DUMMY data only. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminSession, agentSession, DEMO, officeSession, ownerQuery, startHarness, type Harness, type Session } from './harness';
import { activeIndividualLoan, type ActiveLoan, completeCustomer } from './loan-fixtures';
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
  const made = await activeIndividualLoan(h, s, { name: 'DUMMY Screens Borrower', amount: '10000.00', weeks: 10, disbursedAt: `${paid}T10:00:00+05:30`, prefix: 'SM' });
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
    await p.getByRole('tab', { name: 'Payout' }).click();
    await p.getByText('This loan cannot be paid').waitFor();
    await shot(p, 'F-01-loan-page');
  });
});

const collectBox = (p: Page) => p.getByRole('dialog', { name: 'Collect from DUMMY Screens Borrower' });

describe('F-04 and F-03: after a payment', () => {
  it('two presses save it; the list shows the new figures at once, and the receipt says what the balance includes', async () => {
    const p = await ui.open(DEMO.credit.phone, '/collection?q=DUMMY Screens');
    const row = p.getByRole('listitem', { name: 'DUMMY Screens Borrower' });
    await expect.poll(() => row.innerText()).toContain('₹1,023');
    await shot(p, 'C-28-to-collect');
    await row.getByRole('button', { name: 'Collect' }).click();
    const amount = collectBox(p).getByRole('textbox', { name: /^Amount/ });
    await expect.poll(() => amount.inputValue()).toBe('1023.00');
    await amount.fill('500');
    await expect.poll(() => collectBox(p).innerText()).toContain('₹523 still due');
    await shot(p, 'C-28-collect-box');
    await collectBox(p).getByRole('button', { name: 'Save ₹500' }).click();
    await p.getByText('DUMMY Screens Borrower paid ₹500').waitFor();
    // Paid today, so no longer in "To collect": the rest is under "Part paid".
    await row.waitFor({ state: 'detached' });
    await p.getByRole('tab', { name: /^Part paid/ }).click();
    await expect.poll(() => row.innerText()).toContain('₹523');
    await expect.poll(() => row.innerText()).not.toContain('₹1,023');
    await shot(p, 'F-04-after-payment');
    await p.getByRole('tab', { name: /^Collected/ }).click();
    await p.locator('a[href^="/collection/payments/"]').first().click();
    const words = ['Principal outstanding', 'Interest due, unpaid', 'Total balance after this payment'];
    await p.locator('a[href^="/collection/receipts/"]').first().click();
    await p.getByRole('heading', { name: /^Receipt / }).waitFor();
    for (const w of [...words, 'To the loan', 'To savings', 'Savings total']) await p.getByText(w, { exact: true }).waitFor();
    expect(await p.locator('body').innerText()).not.toContain('Balance after\n');
    await shot(p, 'F-03-receipt');
  });
});

describe('F-05: every amount box reads 500, 1,023 and 9000.00', () => {
  it('the payment box takes a comma', async () => {
    const p = await ui.open(DEMO.credit.phone, `/collection/loans/${loan.id}`);
    const amount = collectBox(p).getByRole('textbox', { name: /^Amount/ });
    await amount.waitFor();
    await amount.fill('5,23');
    expect(await collectBox(p).getByRole('button', { name: /^Save/ }).isDisabled()).toBe(true);
    await amount.fill('0,523');
    await collectBox(p).getByRole('radio', { name: 'UPI' }).click();
    await collectBox(p).getByRole('textbox', { name: /^Reference number/ }).fill('DUMMY-F05');
    await collectBox(p).getByRole('button', { name: 'Save ₹523' }).click();
    await p.getByText('DUMMY Screens Borrower paid ₹523').waitFor();
    await p.getByText(/^To be checked\. It is counted/).waitFor();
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

describe('F-02 and C-22: the income of a repeat loan', () => {
  it('is one question on the form: "Yes, change it" opens the customer and leads back', async () => {
    // The income was typed again above; this loan is newer than that.
    await ownerQuery(h, 'UPDATE loans SET sanctioned_at = now() WHERE id = $1', [loan.id]);
    const p = await ui.open(DEMO.agentA.phone, `/sales/new/individual?customer=${customerId}`);
    await p.getByText(/Is anything changed since the last one/).waitFor();
    const back = p.url().replace(/^https?:\/\/[^/]+/, '');
    await p.getByRole('link', { name: 'Yes, change it' }).click();
    await p.goto(`${p.url().replace('part=personal', 'part=family')}`);
    await box(p, /^Customer.s monthly income/).waitFor();
    expect(await box(p, /^Customer.s monthly income/).inputValue()).toBe('9000.00');
    expect(await box(p, /^Household monthly income/).inputValue()).toBe('15000.00');
    await form(p).getByRole('radio', { name: 'No' }).last().check();
    await shot(p, 'F-02-confirm-income');
    await form(p).getByRole('button', { name: /^Save/ }).click();
    // Back on the loan by itself.
    await p.waitForURL((u) => u.pathname === back.split('?')[0]);
    await p.getByText(/Is anything changed since the last one/).waitFor({ state: 'detached' });
  });
});

describe('F-06: what the loan costs, while it is typed', () => {
  it('shows it after the amount and weeks are chosen; the product page flags a product that is on without a rate', async () => {
    const c = await completeCustomer(h, 'DUMMY Cost Shown', 'SK');
    const p = await ui.open(DEMO.agentA.phone, `/sales/new/individual?customer=${c.id}`);
    // A slow phone network: what is typed while an answer is on its way must stay.
    await p.route('**/api/v1/**', async (r) => { await new Promise((k) => setTimeout(k, 200 + Math.random() * 1200)); await r.continue(); });
    // The unfinished one from before is offered first.
    const fresh = p.getByRole('button', { name: 'New loan' });
    const product = p.getByRole('combobox', { name: /^Product/ });
    await fresh.or(product).first().waitFor({ timeout: 20_000 });
    if (await fresh.isVisible()) await fresh.click();
    await p.getByRole('combobox', { name: /^Product/ }).selectOption({ index: 1 });
    await p.getByRole('combobox', { name: /^Loan amount/ }).fill('10000');
    await p.getByRole('combobox', { name: /^Weeks/ }).selectOption('10');
    await p.getByText('₹10,230 in all').waitFor();
    await p.getByText('₹1,023').first().waitFor();
    await shot(p, 'F-06-weekly-amount');
    await ownerQuery(h, "UPDATE loan_products SET default_interest_policy_id = NULL WHERE code = 'DUMMY-GROUP'");
    const a = await ui.open(DEMO.admin.phone, '/settings/products');
    await a.getByText('Open and save it').first().waitFor();
    await shot(a, 'F-06-products');
  });
});

describe('the loan form keeps what is typed', () => {
  const start = async (name: string) => {
    const c = await completeCustomer(h, name, 'SK');
    const p = await ui.open(DEMO.agentA.phone, '/sales/new/individual');
    const fresh = p.getByRole('button', { name: 'New loan' });
    const product = p.getByRole('combobox', { name: /^Product/ });
    await fresh.or(product).first().waitFor();
    if (await fresh.isVisible()) await fresh.click();
    await product.waitFor();
    return { p, c, product };
  };
  const add = async (p: Page, name: string) => {
    await p.locator('#sale-members').click();
    const d = p.getByRole('dialog');
    // One borrower: choosing the name adds them.
    await d.getByText(name).first().click();
    await d.waitFor({ state: 'detached' });
  };

  it('does not move the cursor away from a box the person has already gone to', async () => {
    const { p, product } = await start('DUMMY Cursor Stays');
    await add(p, 'DUMMY Cursor Stays');
    await product.focus();
    await p.waitForTimeout(700);
    expect(await product.evaluate((e) => e === document.activeElement)).toBe(true);
  });

  it('does not lose a box that was being saved when a refused Submit brings back the older form', async () => {
    const { p, product } = await start('DUMMY Nothing Lost');
    await add(p, 'DUMMY Nothing Lost');
    await product.selectOption({ index: 1 });
    await p.waitForTimeout(700);
    await p.getByText(/^Saved /).waitFor();
    const gate = () => { let open!: () => void; const wait = new Promise<void>((k) => { open = k; }); return { open, wait }; };
    const refused = gate(); const save = gate();
    await p.route(/\/sales\/[^/]+\/submit$/, async (r) => { const a = await r.fetch(); await refused.wait; await r.fulfill({ response: a }); });
    await p.route(/\/api\/v1\/sales\/[^/]+$/, async (r) => { if (r.request().method() === 'PUT') await save.wait; await r.continue(); });
    await p.getByRole('button', { name: 'Submit application' }).click();
    const putSent = p.waitForRequest((r) => r.method() === 'PUT');
    await p.getByRole('combobox', { name: /^Loan amount/ }).fill('10000');
    await putSent;
    const older = p.waitForResponse((r) => r.request().method() === 'GET' && /\/sales\/[^/]+$/.test(r.url()));
    refused.open();
    await older;
    await p.waitForTimeout(200);
    await p.getByRole('combobox', { name: /^Weeks/ }).selectOption('10');
    save.open();
    await p.waitForTimeout(700);
    await p.getByText(/^Saved /).waitFor();
    expect(await p.getByRole('combobox', { name: /^Loan amount/ }).inputValue()).toMatch(/^10,?000/);
    await p.getByText('₹10,230 in all').waitFor();
  });
});
