/** The 31 December fix list on the screens: customers, applications and lists (F-07, F-10, F-12 to F-20). DUMMY data only. */
import { dateWords, formName } from '@newwin/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminSession, agentSession, DEMO, officeSession, ownerQuery, startHarness, type Harness, type Session } from './harness';
import { activeIndividualLoan, completeCustomer, type ActiveLoan } from './loan-fixtures';
import { shot, shotBoth, startScreens, type Page, type Screens } from './screens';

const istToday = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const words = (p: Page) => p.locator('body').innerText();
const sizes = [['desktop', 1280], ['phone', 375]] as const;

let h: Harness;
let ui: Screens;
let s: { admin: Session; manager: Session; credit: Session; agentA: Session };
let loan: ActiveLoan;
let customerId: string;
let applicationId: string;

beforeAll(async () => {
  h = await startHarness('api_screens_customers');
  s = { admin: await adminSession(h), manager: await officeSession(h, 'manager'), credit: await officeSession(h, 'credit'), agentA: await agentSession(h, 'agentA') };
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
  it('lists the borrower’s form with a download, and names no menu that does not exist', async () => {
    for (const [name, width] of sizes) {
      const p = await ui.open(DEMO.admin.phone, `/sales/applications/${applicationId}`, width);
      const form = p.getByText(formName('INCOME_GEN_APPLICATION'), { exact: false }).locator('visible=true').first();
      await form.waitFor();
      await p.getByRole('button', { name: 'Download all' }).waitFor();
      expect(await words(p)).not.toContain('under Templates');
      await shot(p, `F-07-application-${name}`);
      await p.goto(`/customers/${customerId}`);
      await form.waitFor();
    }
  });
});

describe('F-10: a photo that was taken is saved at once', () => {
  it('without another button, and typing under it is not lost', async () => {
    const c = await completeCustomer(h, 'DUMMY Photo Borrower', 'SP');
    await ownerQuery(h, 'UPDATE customers SET photo_file_id = NULL WHERE id = $1', [c.id]);
    // The address of the page before still leads to the same part.
    const p = await ui.open(DEMO.agentA.phone, `/customers/${c.id}/complete?part=basics`);
    await p.waitForURL(/\/form\?part=personal/);
    const png = Buffer.from(await p.evaluate(() => {
      const k = document.createElement('canvas'); k.width = 300; k.height = 300;
      const x = k.getContext('2d')!; x.fillStyle = '#88a'; x.fillRect(0, 0, 300, 300);
      return k.toDataURL('image/png').split(',')[1]!;
    }), 'base64');
    await p.getByRole('textbox', { name: /^Occupation/ }).fill('DUMMY weaver');
    await p.getByRole('button', { name: 'Take a photo' }).click();
    await p.locator('input[type=file]').first().setInputFiles({ name: 'photo.png', mimeType: 'image/png', buffer: png });
    await p.getByRole('button', { name: 'Save photo' }).click();
    await p.getByRole('button', { name: 'Take a new photo' }).waitFor();
    expect((await ownerQuery(h, 'SELECT photo_file_id FROM customers WHERE id = $1', [c.id]))[0]!.photo_file_id).not.toBeNull();
    expect(await p.getByRole('textbox', { name: /^Occupation/ }).inputValue()).toBe('DUMMY weaver');
    await shotBoth(p, 'F-10-continue');
  });
  it('an Aadhaar picture is never sent without its black box (rule 5)', async () => {
    const c = await completeCustomer(h, 'DUMMY Card Borrower', 'SB');
    await ownerQuery(h, "DELETE FROM customer_documents WHERE customer_id = $1 AND document_type = 'aadhaar_back'", [c.id]);
    const p = await ui.open(DEMO.agentA.phone, `/customers/${c.id}/form?part=documents`);
    await p.getByRole('button', { name: 'Add Aadhaar back' }).click();
    const png = Buffer.from(await p.evaluate(() => { const k = document.createElement('canvas'); k.width = 300; k.height = 200; return k.toDataURL('image/png').split(',')[1]!; }), 'base64');
    await p.getByLabel('Choose Aadhaar back').setInputFiles({ name: 'back.png', mimeType: 'image/png', buffer: png });
    await p.getByText(/drag over the first eight Aadhaar digits/i).first().waitFor();
    expect(await ownerQuery(h, "SELECT 1 FROM customer_documents WHERE customer_id = $1 AND document_type = 'aadhaar_back'", [c.id])).toHaveLength(0);
  });
});

describe('F-12 and C-22: the loan cards', () => {
  it('name each kind of loan, and no steps', async () => {
    for (const [name, width] of sizes) {
      const p = await ui.open(DEMO.agentA.phone, '/sales', width);
      for (const kind of ['Group loan', 'Individual loan', 'Business loan']) await p.getByRole('link', { name: new RegExp(`^${kind}`) }).waitFor();
      expect(await words(p)).not.toMatch(/\d steps/);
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

describe('F-14 and F-15: the dashboard', () => {
  it('says nothing is due and what was collected, names the customer count, and draws only real collections', async () => {
    const p0 = await ui.open(DEMO.admin.phone, '/');
    await p0.getByText('Customers with a loan').waitFor();
    await p0.getByRole('table', { name: 'Due and collected each day this week' }).waitFor({ state: 'attached' });
    const paid = await s.credit.agent.post('/api/v1/collections').set({ 'X-CSRF-Token': s.credit.csrf, 'Idempotency-Key': crypto.randomUUID() }).send({ client_uuid: crypto.randomUUID(), loan_id: loan.id, amount: '523.00', payment_mode: 'cash', collected_at: new Date().toISOString() });
    expect(paid.status, paid.text).toBe(201);
    for (const [name, width] of sizes) {
      const p = await ui.open(DEMO.admin.phone, '/', width);
      await p.getByText('Nothing due today, ₹523 collected').waitFor();
      expect(await words(p)).not.toContain('of ₹0');
      expect(await words(p)).not.toContain('Active customers');
      // The week chart holds what was collected on each day, from the ledger.
      const row = p.getByRole('table', { name: 'Due and collected each day this week' }).locator('tr', { hasText: dateWords(istToday()) });
      expect(await row.textContent()).toContain('₹523');
      await p.waitForTimeout(700);
      await shot(p, `F-14-F-15-dashboard-${name}`);
    }
  });
});

describe('F-16: the overdue list', () => {
  it('shows the agent who serves the borrower', async () => {
    for (const [name, width] of sizes) {
      const p = await ui.open(DEMO.admin.phone, '/overdue', width);
      const row = p.getByRole('listitem').filter({ hasText: 'Field Executive' }).first();
      await row.waitFor();
      expect(await row.innerText()).toContain('DUMMY Executive A');
      await shot(p, `F-16-overdue-${name}`);
    }
  });
});

describe('F-17: one and many', () => {
  it('the overdue list, the due list and the submission say "1 instalment", "1 loan", "1 problem"', async () => {
    const read = async (path: string, wait: RegExp, name: string, who: string = DEMO.admin.phone) => {
      const p = await ui.open(who, path);
      await p.getByText(wait).first().waitFor();
      expect(await words(p)).not.toMatch(/\b1 (instalments|loans|members|days|weeks|payments|rows|problems|agents|fields|years)\b|\(s\)/);
      await shotBoth(p, `F-17-${name}`);
    };
    await read('/overdue', /1 payment missed/, 'overdue');
    await read('/', /1 borrower\b/, 'due', DEMO.credit.phone);
    await read('/reports/overdue', /1 row\b/, 'report');
  });
});

describe('F-18: tables at medium width', () => {
  it('the status stays in view without scrolling', async () => {
    const paid = await s.credit.agent.post('/api/v1/collections').set({ 'X-CSRF-Token': s.credit.csrf, 'Idempotency-Key': crypto.randomUUID() }).send({ client_uuid: crypto.randomUUID(), loan_id: loan.id, amount: '100.00', payment_mode: 'cash', collected_at: new Date().toISOString() });
    expect(paid.status, paid.text).toBe(201);
    for (const path of ['/collection?tab=collected', '/sales', '/customers', '/disbursement/loans']) {
      const p = await ui.open(DEMO.admin.phone, path, 820);
      // The payments of the day are lines, not a table: every part of a line must be in view.
      if (path.startsWith('/collection')) {
        const line = p.getByRole('listitem').filter({ hasText: loan.loan_no }).or(p.getByRole('listitem').filter({ hasText: '₹100' })).first();
        await line.waitFor();
        const b = (await line.boundingBox())!;
        expect(b.x + b.width, path).toBeLessThanOrEqual(820);
        expect(await line.evaluate((e) => e.scrollWidth <= e.clientWidth + 1), path).toBe(true);
        await shot(p, 'F-18-medium-collection');
        continue;
      }
      // Cards at this width: the status is on the card, in view, and nothing lies over an amount.
      const cell = p.locator('main dl:visible').first().locator('dt', { hasText: /^Status$/ }).locator('xpath=following-sibling::dd[1]');
      await cell.waitFor();
      const box = (await cell.boundingBox())!;
      expect(box.x + box.width, path).toBeLessThanOrEqual(820);
      expect(box.x, path).toBeGreaterThan(0);
      await shot(p, `F-18-medium${path.replace(/\//g, '-')}`);
    }
  });
});

describe('F-20: deactivating a customer', () => {
  it('is not in the list; inside the page it asks first, works, and can be undone', async () => {
    const c = await completeCustomer(h, 'DUMMY Leaving Person', 'SD');
    for (const [name, width] of sizes) {
      const p = await ui.open(DEMO.admin.phone, '/customers', width);
      await p.locator('text=DUMMY Leaving Person >> visible=true').first().waitFor();
      expect(await p.getByRole('button', { name: /Deactivate/ }).count()).toBe(0);
      await shot(p, `F-20-list-${name}`);
    }
    const status = async () => (await ownerQuery(h, 'SELECT status FROM customers WHERE id = $1', [c.id]))[0]!.status;
    const p = await ui.open(DEMO.manager.phone, `/customers/${c.id}`, 375);
    await p.getByRole('button', { name: 'Deactivate customer' }).click();
    await p.getByText(/No new loan can start/).waitFor();
    expect(await status()).toBe('active');
    await shotBoth(p, 'F-20-confirm');
    await p.getByRole('button', { name: 'Cancel' }).click();
    await p.getByRole('button', { name: 'Deactivate customer' }).click();
    await p.getByRole('button', { name: 'Yes, deactivate' }).click();
    await p.getByRole('button', { name: 'Activate again' }).waitFor();
    expect(await status()).toBe('inactive');
    await p.getByRole('button', { name: 'Activate again' }).click();
    await p.getByRole('button', { name: 'Deactivate customer' }).waitFor();
    expect(await status()).toBe('active');
  });
  it('the server refuses it while the customer has a loan', async () => {
    const v = (await s.admin.agent.get(`/api/v1/customers/${customerId}`)).body.data.version;
    const r = await s.manager.agent.patch(`/api/v1/customers/${customerId}`).set('X-CSRF-Token', s.manager.csrf).send({ version: v, status: 'inactive' });
    expect(r.status, r.text).toBe(409);
    expect(r.body.code).toBe('customer_has_loan');
  });
});
