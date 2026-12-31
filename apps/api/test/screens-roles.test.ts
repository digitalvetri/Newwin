/** The three roles on the screens (31 December fix list, A7). DUMMY data only. */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminSession, agentSession, DEMO, DEMO_PASSWORD, officeSession, ownerQuery, startHarness, uploadFile, type Harness, type Session } from './harness';
import { activeIndividualLoan, type ActiveLoan } from './loan-fixtures';
import { shot, shotBoth, startScreens, type Page, type Screens } from './screens';

const today = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

let h: Harness;
let ui: Screens;
let s: { admin: Session; agentA: Session };
let loan: ActiveLoan;

beforeAll(async () => {
  h = await startHarness('api_screens_roles');
  s = { admin: await adminSession(h), agentA: await agentSession(h, 'agentA') };
  await officeSession(h, 'manager');
  await officeSession(h, 'credit');
  loan = (await activeIndividualLoan(h, s, { name: 'DUMMY Waiting Borrower', amount: '10000.00', weeks: 10, disbursedAt: new Date().toISOString(), prefix: 'SR', payLater: true })).loan;
  // A real picture, so the photo on the payout page can be looked at.
  const photo = await uploadFile(s.agentA, readFileSync(join(__dirname, 'fixtures', 'card-masked.png')), { classification: 'photo' });
  await ownerQuery(h, 'UPDATE customers SET photo_file_id = $1 WHERE id = (SELECT customer_id FROM loans WHERE id = $2)', [photo.link.body.data.file_id, loan.id]);
  await ownerQuery(h, "UPDATE files SET scan_status = 'clean' WHERE id = $1", [photo.link.body.data.file_id]);
  ui = await startScreens(h);
}, 180_000);
afterAll(async () => {
  await ui?.close();
  await h?.close();
});

const menu = (p: Page) => p.locator('nav a').evaluateAll((as) => [...new Set(as.map((a) => (a as unknown as { innerText: string }).innerText.trim()))].filter(Boolean));

describe('rule 6: the menu and the dashboard show what each role uses', () => {
  const cases = [
    { name: 'admin', who: DEMO.admin.phone, has: ['Loan Approval', 'Disbursement', 'Settings', 'Expenses'], not: [], first: 'Loans to approve', role: 'Admin' },
    { name: 'manager', who: DEMO.manager.phone, has: ['Verification', 'Customers', 'Sales', 'Expenses', 'Reports'], not: ['Loan Approval', 'Disbursement', 'Settings'], first: 'Applications sent back to correct', role: 'Branch Manager' },
    { name: 'credit', who: DEMO.credit.phone, has: ['Disbursement', 'Collection', 'Overdue Management', 'Expenses'], not: ['Loan Approval', 'Settings'], first: 'Approved loans to pay', role: 'Branch Credit Manager' },
  ];
  it.each(cases)('$name', async (c) => {
    const p = await ui.open(c.who, '/');
    const waiting = p.getByRole('region', { name: 'Waiting for you' });
    await waiting.waitFor();
    expect(await waiting.locator('li').first().innerText()).toContain(c.first);
    const items = await menu(p);
    for (const x of c.has) expect(items, x).toContain(x);
    for (const x of c.not) expect(items, x).not.toContain(x);
    await p.getByText(c.role, { exact: true }).first().waitFor();
    // Every waiting line opens a page this role may see.
    for (const href of await waiting.locator('a').evaluateAll((as) => as.map((a) => a.getAttribute('href')!))) {
      const q = await ui.open(c.who, href);
      await q.locator('h1').first().waitFor();
      expect(await q.locator('h1').first().innerText(), href).not.toMatch(/not found/i);
      await q.context().close();
    }
    await shotBoth(p, `A7-dashboard-${c.name}`);
  });
});

describe('rules 2 and 3: giving the money', () => {
  it('the Admin sees it and cannot pay; the Credit Manager sees the photo, amount and approver, and pays', async () => {
    const a = await ui.open(DEMO.admin.phone, `/disbursement/loans/${loan.id}?tab=disbursement`);
    await a.getByText('The Branch Credit Manager gives the money and records it here.').waitFor();
    expect(await a.getByRole('button', { name: /Continue|Record/ }).count()).toBe(0);
    await shot(a, 'A7-payout-admin');

    const m = await ui.open(DEMO.manager.phone, `/disbursement/loans/${loan.id}`);
    await m.getByRole('heading', { name: `Loan ${loan.loan_no}` }).waitFor();
    expect(await m.getByRole('tab', { name: 'Disbursement' }).count()).toBe(0);

    const p = await ui.open(DEMO.credit.phone, `/disbursement/loans/${loan.id}`);
    await p.getByText('Approved amount').waitFor();
    const who = await p.locator('dl', { hasText: 'Approved amount' }).innerText();
    expect(who).toContain('DUMMY Waiting Borrower');
    expect(who).toContain('₹10,000.00');
    expect(who).toContain('DUMMY Admin');
    await shotBoth(p, 'A7-payout-credit');
    await p.getByRole('button', { name: 'Continue' }).click();
    await p.getByLabel(/password/i).fill(DEMO_PASSWORD);
    await p.getByRole('button', { name: /confirm/i }).click();
    await p.getByRole('button', { name: 'Record ₹10,000.00 as given' }).waitFor();
    await shot(p, 'A7-payout-credit-record');
    await p.getByRole('button', { name: 'Record ₹10,000.00 as given' }).click();
    await p.getByText('active', { exact: false }).first().waitFor();
    await expect.poll(async () => (await ownerQuery(h, 'SELECT status FROM loans WHERE id = $1', [loan.id]))[0]!.status).toBe('active');
  });
});

describe('rules 1 and 5: users, branches and temporary roles', () => {
  it('invites a Branch Manager with a branch, and gives and ends a temporary role', async () => {
    const p = await ui.open(DEMO.admin.phone, '/settings/users?tab=admins');
    await p.getByRole('button', { name: 'Invite a user' }).click();
    await p.getByLabel(/Full name/).fill('DUMMY New Manager');
    await p.getByLabel(/Mobile number/).fill('9000000077');
    await p.getByLabel(/^Role/).selectOption({ label: 'Branch Manager' });
    await p.getByRole('button', { name: 'Invite user' }).click();
    await p.getByText('Choose the branch of this Branch Manager').first().waitFor();
    await p.getByLabel(/^Branch/).selectOption({ index: 1 });
    await p.getByRole('button', { name: 'Invite user' }).click();
    await p.locator('tr', { hasText: 'DUMMY New Manager' }).waitFor();
    const [u] = await ownerQuery(h, "SELECT u.branch_id, r.code FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id WHERE u.phone LIKE '%9000000077'");
    expect(u!.code).toBe('BRANCH_MANAGER');
    expect(u!.branch_id).toBeTruthy();

    const row = p.locator('tr', { hasText: DEMO.manager.name });
    await row.getByRole('button', { name: 'Temporary role' }).click();
    await p.getByLabel(/^Role/).selectOption({ label: 'Branch Credit Manager' });
    await p.getByLabel(/^Branch/).selectOption({ index: 1 });
    await p.getByLabel(/Last day/).fill(today());
    await p.getByLabel(/^Reason/).fill('DUMMY: covering leave');
    await shot(p, 'A7-temporary-role');
    await p.getByRole('button', { name: 'Give this role' }).click();
    await row.getByText(/Branch Credit Manager, .* to /).waitFor();
    await shot(p, 'A7-users');
    const m = await ui.open(DEMO.manager.phone, '/');
    await m.getByText(/Branch Credit Manager, until/).first().waitFor();
    expect(await menu(m)).toContain('Disbursement');

    await row.getByRole('button', { name: 'Temporary role' }).click();
    await p.getByRole('button', { name: 'End this temporary role' }).click();
    await p.getByLabel(/Why end it now/).fill('DUMMY: back at work');
    await p.getByRole('button', { name: 'End now' }).click();
    await expect.poll(() => row.innerText()).not.toContain('Credit Manager');
    await m.reload();
    await m.getByText('Branch Manager', { exact: true }).first().waitFor();
    expect(await menu(m)).not.toContain('Disbursement');
  });
});

describe('R-06: who confirms a UPI payment', () => {
  it('offers Confirm to the one role that may, and tells the others who does', async () => {
    const credit = await officeSession(h, 'credit');
    // Money given eight days ago, so the first week is due and can be paid.
    const due = (await activeIndividualLoan(h, s, { name: 'DUMMY Paying Borrower', amount: '10000.00', weeks: 10, disbursedAt: new Date(Date.now() - 8 * 86_400_000).toISOString(), prefix: 'SU' })).loan;
    const post = (who: Session, path: string, body: object) => who.agent.post(`/api/v1${path}`).set({ 'X-CSRF-Token': who.csrf, 'Idempotency-Key': randomUUID() }).send(body);
    const upi = async (who: Session, ref: string) => {
      const r = await post(who, '/collections', { client_uuid: randomUUID(), loan_id: due.id, amount: '100.00', payment_mode: 'upi', transaction_reference: ref, collected_at: new Date().toISOString() });
      expect(r.status, r.text).toBe(201);
      return `/collection/payments/${r.body.data.payment_id}`;
    };
    const byCredit = await upi(credit, 'DUMMY-R06-CREDIT');
    const byAgent = await upi(s.agentA, 'DUMMY-R06-AGENT');
    const confirm = (p: Page) => p.getByRole('button', { name: 'Money received: post' });

    const own = await ui.open(DEMO.credit.phone, byCredit);
    await own.getByText('You recorded this payment, so another person must confirm it.').waitFor();
    expect(await confirm(own).count()).toBe(0);
    await shotBoth(own, 'R06-recorder');
    const notMine = await ui.open(DEMO.admin.phone, byAgent);
    await notMine.getByText('This payment is confirmed by the Branch Credit Manager.').waitFor();
    expect(await confirm(notMine).count()).toBe(0);

    for (const [who, path] of [[DEMO.admin.phone, byCredit], [DEMO.credit.phone, byAgent]] as const) {
      const p = await ui.open(who, path);
      await confirm(p).click();
      await p.getByText('Confirmed', { exact: true }).waitFor();
      await p.context().close();
    }
  });
});

describe('expenses', () => {
  it('the Credit Manager adds, the Admin corrects, the Branch Manager only reads', async () => {
    const add = (p: Page) => p.getByRole('button', { name: 'Add expense' });
    for (const [who, may] of [[DEMO.credit.phone, true], [DEMO.admin.phone, false], [DEMO.manager.phone, false]] as const) {
      const p = await ui.open(who, '/expenses');
      await p.getByText(/Profit|Loss/).first().waitFor();
      expect(await add(p).count(), who).toBe(may ? 1 : 0);
      expect(await p.getByRole('button', { name: 'Categories' }).count(), who).toBe(who === DEMO.admin.phone ? 1 : 0);
    }
  });
});
