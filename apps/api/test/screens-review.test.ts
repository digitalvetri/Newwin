/** What the reviews and the fault hunt of 1 January 2027 found, on the real screens. DUMMY data only. */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { adminSession, agentSession, DEMO, officeSession, ownerQuery, startHarness, type Harness, type Session } from './harness';
import { activeIndividualLoan, completeCustomer, csrf, familyIncome, type ActiveLoan } from './loan-fixtures';
import { shot, startScreens, type Screens } from './screens';

let h: Harness;
let ui: Screens;
let s: { admin: Session; agentA: Session };
let loan: ActiveLoan;

beforeAll(async () => {
  h = await startHarness('api_screens_review');
  s = { admin: await adminSession(h), agentA: await agentSession(h, 'agentA') };
  await officeSession(h, 'manager');
  await officeSession(h, 'credit');
  loan = (await activeIndividualLoan(h, s, { name: 'DUMMY Running', amount: '10000.00', weeks: 10, disbursedAt: new Date(Date.now() - 14 * 86_400_000).toISOString(), prefix: 'SV' })).loan;
  ui = await startScreens(h);
}, 180_000);
afterAll(async () => {
  await ui?.close();
  await h?.close();
});

it('a person with a running loan is marked where the borrower of an individual loan is chosen, and in the form', async () => {
  const p = await ui.open(DEMO.manager.phone, '/sales/new/individual');
  await p.getByRole('button', { name: '+ Choose the borrower' }).click();
  const d = p.getByRole('dialog');
  const row = d.getByRole('listitem').filter({ hasText: 'DUMMY Running' });
  await row.getByText('Has a running loan', { exact: true }).waitFor();
  await shot(p, 'running-loan-list');
  await row.getByRole('checkbox').click();
  await p.getByRole('listitem').filter({ hasText: 'DUMMY Running' }).getByText('Has a running loan', { exact: true }).waitFor();
  await shot(p, 'running-loan-form');
}, 60_000);

it('the summary of a form calls a box what stands above it', async () => {
  const p = await ui.open(DEMO.credit.phone, `/collection?q=DUMMY%20Running`);
  await p.getByRole('button', { name: 'Collect', exact: true }).first().click();
  const d = p.getByRole('dialog');
  await d.getByRole('radio', { name: 'UPI' }).click();
  await d.getByRole('button', { name: /^Save ₹/ }).click();
  await d.getByText('Reference number: Enter the UPI or bank reference').waitFor();
  expect(await d.getByText('Transaction reference').count()).toBe(0);
}, 60_000);

it('a new product with nothing filled in: every line of the summary has the name that stands on the form', async () => {
  const p = await ui.open(DEMO.admin.phone, '/settings/products');
  await p.getByRole('button', { name: '+ New product' }).click();
  const d = p.getByRole('dialog', { name: 'New product' });
  await d.getByRole('button', { name: 'Save product' }).click();
  await d.getByText('Some details need attention').waitFor();
  const lines = await d.getByRole('alert').filter({ hasText: 'Some details need attention' }).getByRole('listitem').allInnerTexts();
  expect(lines.map((l) => l.split(':')[0])).toEqual(['Product name', 'Product type', 'Amount', 'How many times', 'Interest', 'Paid']);
}, 60_000);

it('"Next week too" says what to do first while a payment waits to be checked', async () => {
  const sent = await s.agentA.agent.post('/api/v1/collections').set(csrf(s.agentA)).set('Idempotency-Key', crypto.randomUUID()).send({ client_uuid: crypto.randomUUID(), loan_id: loan.id, amount: '500.00', payment_mode: 'upi', transaction_reference: 'DUMMY-WAIT', collected_at: new Date().toISOString() });
  expect(sent.status, sent.text).toBe(201);
  const p = await ui.open(DEMO.credit.phone, `/collection/loans/${loan.id}`);
  const d = p.getByRole('dialog');
  await d.getByLabel(/^Next week too/).check();
  await d.getByRole('button', { name: /^Save ₹/ }).click();
  await d.getByText(/₹500 still waits to be checked\. Check it first, then pay ahead/).first().waitFor();
  await shot(p, 'next-week-waits');
}, 60_000);

it('"Family and income" that somebody else saved meanwhile: nothing is lost silently, one button loads the new details', async () => {
  const c = await completeCustomer(h, 'DUMMY Two Editors', 'SW');
  const p = await ui.open(DEMO.manager.phone, `/customers/${c.id}/form?part=family`);
  await p.getByRole('button', { name: /^Save/ }).first().waitFor();
  const other = await s.agentA.agent.put(`/api/v1/customers/${c.id}/family-income`).set(csrf(s.agentA)).send(familyIncome({ customer_monthly_income: '9100.00' }));
  expect(other.status, other.text).toBe(200);
  await p.getByLabel(/^Customer’s monthly income/).fill('8000');
  await p.getByRole('button', { name: /^Save/ }).first().click();
  await p.getByText('Any other loan now? Choose Yes or No').waitFor();
  await p.getByRole('group', { name: 'Any other loan now?' }).getByText('No', { exact: true }).click();
  await p.getByRole('button', { name: /^Save/ }).first().click();
  await p.getByText(/Somebody saved the family and income while this form was open/).waitFor();
  await shot(p, 'family-conflict');
  await p.getByRole('button', { name: 'Load the new details' }).click();
  await expect.poll(() => p.getByLabel(/^Customer’s monthly income/).inputValue()).toMatch(/^9,?100/);
  const [n] = await ownerQuery(h, 'SELECT customer_monthly_income::text AS v FROM income_assessments WHERE customer_id = $1 ORDER BY assessed_at DESC LIMIT 1', [c.id]);
  expect(n.v).toBe('9100.00');
}, 60_000);

it('a role that sees only its own customers is refused the Expenses page in the words of the form', async () => {
  const p = await ui.open(DEMO.admin.phone, '/settings/roles');
  await p.getByRole('button', { name: /New role/ }).first().click();
  const d = p.getByRole('dialog', { name: 'New role' });
  await d.getByLabel(/^Role name/).fill('DUMMY Narrow');
  await d.getByLabel('Only the customers given to them').check();
  await d.getByLabel('Expenses: see', { exact: true }).check();
  await d.getByRole('button', { name: 'Add role' }).click();
  await d.getByText(/Which customers\? Expenses shows the whole company/).waitFor();
  await shot(p, 'role-expenses');
}, 60_000);
