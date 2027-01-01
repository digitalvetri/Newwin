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
    { name: 'admin', who: DEMO.admin.phone, has: ['Loan Approval', 'Disbursement', 'Settings', 'Expenses'], not: [], first: 'Approvals', role: 'Admin' },
    { name: 'manager', who: DEMO.manager.phone, has: ['Verification', 'Customers', 'Sales', 'Expenses', 'Reports'], not: ['Loan Approval', 'Disbursement', 'Settings'], first: 'Verification', role: 'Branch Manager' },
    { name: 'credit', who: DEMO.credit.phone, has: ['Disbursement', 'Collection', 'Expenses'], not: ['Loan Approval', 'Settings'], first: 'To disburse', role: 'Branch Credit Manager' },
  ];
  it.each(cases)('$name', async (c) => {
    const p = await ui.open(c.who, '/');
    const tabs = p.getByRole('tablist', { name: 'Work to do' });
    await tabs.waitFor();
    // The work this role must do opens first (C-03).
    expect(await tabs.getByRole('tab', { selected: true }).innerText()).toContain(c.first);
    const items = await menu(p);
    for (const x of c.has) expect(items, x).toContain(x);
    for (const x of c.not) expect(items, x).not.toContain(x);
    await p.getByText(c.role, { exact: true }).first().waitFor();
    // Every tab, box and line opens a page this role may see.
    const links = new Set(await p.locator('main a').evaluateAll((as) => as.map((x) => x.getAttribute('href')!)));
    for (const t of await tabs.getByRole('tab').all()) {
      await t.click();
      for (const href of await p.getByRole('tabpanel').locator('a').evaluateAll((as) => as.map((x) => x.getAttribute('href')!))) links.add(href);
    }
    expect(links.size).toBeGreaterThan(13);
    for (const href of [...links].filter((x) => !x.startsWith('tel:'))) {
      const q = await ui.open(c.who, href);
      await q.locator('h1, [role=dialog]').first().waitFor();
      expect(await q.locator('h1').first().innerText(), href).not.toMatch(/not found|not allowed/i);
      await q.context().close();
    }
    await shotBoth(p, `A7-dashboard-${c.name}`);
  });
});

describe('rules 2 and 3: giving the money', () => {
  it('the Admin cannot pay without saying why; the Credit Manager sees the photo, amount and approver, and pays', async () => {
    const [app] = await ownerQuery(h, 'SELECT application_id AS id FROM loans WHERE id = $1', [loan.id]);
    const m = await ui.open(DEMO.manager.phone, `/disbursement/loans/${loan.id}`);
    await m.getByRole('heading', { name: `Loan ${loan.loan_no}` }).waitFor();
    expect(await m.getByRole('button', { name: /Give money/ }).count()).toBe(0);
    await m.goto(`/disbursement/applications/${app!.id}`);
    await m.getByText(/cannot open|not allowed|not found/i).first().waitFor();

    // The Admin can only step in with a reason that is kept.
    const a = await ui.open(DEMO.admin.phone, `/disbursement/applications/${app!.id}`);
    await a.getByRole('button', { name: 'Give money' }).click();
    await a.getByRole('dialog').getByRole('button', { name: 'Money given' }).waitFor();
    await a.getByLabel(/Why is the Branch Credit Manager not paying/).waitFor();
    await a.getByRole('dialog').getByRole('button', { name: 'Money given' }).click();
    await a.getByRole('dialog').getByRole('alert').first().waitFor();
    await shot(a, 'A7-payout-admin');
    expect((await ownerQuery(h, 'SELECT status FROM loans WHERE id = $1', [loan.id]))[0]!.status).toBe('sanctioned');

    const p = await ui.open(DEMO.credit.phone, `/disbursement/applications/${app!.id}`);
    await p.getByText(/Approved by DUMMY Admin/).waitFor();
    await shotBoth(p, 'A7-payout-credit');
    await p.getByRole('button', { name: 'Give money' }).click();
    const box = p.getByRole('dialog', { name: 'Give money' });
    await box.getByRole('img', { name: 'Photo of DUMMY Waiting Borrower' }).waitFor();
    expect(await box.innerText()).toContain('₹10,000');
    await shot(p, 'A7-payout-credit-record');
    await box.getByRole('button', { name: 'Money given' }).click();
    await box.waitFor({ state: 'detached' });
    await p.getByText(/^Paid /).first().waitFor();
    await expect.poll(async () => (await ownerQuery(h, 'SELECT status FROM loans WHERE id = $1', [loan.id]))[0]!.status).toBe('active');
  });
});

describe('rules 1 and 5: users, branches and temporary roles', () => {
  it('adds a Branch Manager, who belongs to no branch, and gives and ends a temporary role', async () => {
    const p = await ui.open(DEMO.admin.phone, '/settings/users');
    await p.getByRole('button', { name: '+ New user' }).click();
    const box = p.getByRole('dialog');
    await box.getByLabel(/^Name/).fill('DUMMY New Manager');
    await box.getByLabel(/^Phone number/).fill('9000000077');
    await box.getByLabel(/^Role/).selectOption({ label: 'Branch Manager' });
    await box.getByRole('button', { name: 'Add user' }).click();
    await p.locator('tr', { hasText: 'DUMMY New Manager' }).waitFor();
    const [u] = await ownerQuery(h, "SELECT u.branch_id, r.code FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id WHERE u.phone LIKE '%9000000077'");
    expect(u!.code).toBe('BRANCH_MANAGER');
    expect(u!.branch_id).toBeNull();

    await p.goto(`/settings/users/${(await ownerQuery(h, 'SELECT id FROM users WHERE full_name = $1', [DEMO.manager.name]))[0]!.id}`);
    const row = p.locator('main');
    await row.getByRole('button', { name: 'Temporary role' }).click();
    await p.getByLabel(/^Role/).selectOption({ label: 'Branch Credit Manager' });
    await p.getByLabel(/Last day/).fill(today());
    await p.getByLabel(/^Reason/).fill('DUMMY: covering leave');
    await shot(p, 'A7-temporary-role');
    await p.getByRole('button', { name: 'Give this role' }).click();
    await row.getByText(/Branch Credit Manager: .* to /).waitFor();
    await shot(p, 'A7-users');
    const m = await ui.open(DEMO.manager.phone, '/');
    await m.getByText(/Branch Credit Manager, until/).first().waitFor();
    expect(await menu(m)).toContain('Disbursement');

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
    const confirm = (p: Page) => p.getByRole('button', { name: 'Money received', exact: true });

    const own = await ui.open(DEMO.credit.phone, byCredit);
    await own.getByText(/You recorded this payment/).waitFor();
    expect(await confirm(own).count()).toBe(0);
    await shotBoth(own, 'R06-recorder');
    const notMine = await ui.open(DEMO.admin.phone, byAgent);
    await notMine.getByText(/To be checked on the bank statement/).waitFor();
    expect(await confirm(notMine).count()).toBe(0);

    for (const [who, path] of [[DEMO.admin.phone, byCredit], [DEMO.credit.phone, byAgent]] as const) {
      const p = await ui.open(who, path);
      await confirm(p).click();
      await p.getByText(/Money received, checked/).waitFor();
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
