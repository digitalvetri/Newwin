/** C-29 on the real screens: add, OK, correct, repeat, limit, charts and filters. DUMMY data only. */
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DATABASE, type Database } from '../src/db/database';
import { addAutomaticExpense } from '../src/modules/expenses/expenses.queries';
import { adminSession, DEMO, officeSession, ownerQuery, startHarness, type Harness, type Session } from './harness';
import { activeIndividualLoan } from './loan-fixtures';
import { shot, shotBoth, startScreens, type Page, type Screens } from './screens';

let h: Harness;
let ui: Screens;
let admin: Session;
let credit: Session;
let scans: ReturnType<typeof setInterval>;
let last: Page | undefined;
const faults: string[] = [];
const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const month = today.slice(0, 7);
const back = (n: number) => { const [y, m] = month.split('-').map(Number); return new Date(Date.UTC(y!, m! - 1 - n, 1)).toISOString().slice(0, 7); };
const open = async (who: string, path = '/expenses', width = 1280) => {
  const p = await ui.open(who, path, width);
  last = p;
  p.on('pageerror', (e) => faults.push(`${path}: ${String(e)}`));
  return p;
};
const text = (p: Page, name: RegExp) => p.getByRole('dialog').getByRole('textbox', { name });
const pick = (p: Page, name: RegExp) => p.getByRole('dialog').getByRole('combobox', { name });
const seen = (p: Page, words: string | RegExp) => p.getByText(words).locator('visible=true').first();
const noSideScroll = async (p: Page) => expect(await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
const bill = async () => ({ name: 'bill.png', mimeType: 'image/png', buffer: await sharp({ create: { width: 500, height: 700, channels: 3, background: '#e8e0c8' } }).composite([{ input: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="500" height="700"><text x="60" y="120" font-size="44">DUMMY BILL</text></svg>') }]).png().toBuffer() });
const post = (s: Session, path: string, body: object) => s.agent.post(`/api/v1${path}`).set('X-CSRF-Token', s.csrf).send(body);
const category = async (code: string) => (await ownerQuery(h, 'SELECT id FROM expense_categories WHERE code = $1', [code]))[0]!.id as string;

beforeAll(async () => {
  h = await startHarness('api_screens_expenses');
  [admin, credit] = [await adminSession(h), await officeSession(h, 'credit')];
  const manager = await officeSession(h, 'manager');
  // Some months of counted entries, a salary that came by itself, and one payment with interest.
  for (let n = 0; n < 6; n++) {
    for (const [code, amount] of [['electricity', `${1200 + n * 130}.50`], ['travel_fuel', `${900 + n * 75}.00`]] as const) {
      const r = await post(credit, '/expenses', { branch_id: h.ids.branch1, category_id: await category(code), expense_date: `${back(n)}-01`, amount, paid_to: 'DUMMY Shop', payment_mode: 'cash' });
      expect(r.status, r.text).toBe(201);
      expect((await post(admin, `/expenses/${r.body.data.id}/decide`, { decision: 'approved' })).status).toBe(200);
    }
  }
  await h.built.app.get<Database>(DATABASE).transaction().execute((trx) => addAutomaticExpense(trx, { source: 'salary', source_id: randomUUID(), branch_id: h.ids.branch1, category_code: 'salary', amount: '12000.00', date: `${month}-01`, note: 'DUMMY salary', created_by: admin.userId, paid_to: 'DUMMY Person', payment_mode: 'bank_transfer' }));
  const given = new Date(Date.parse(`${today}T00:00:00Z`) - 8 * 86_400_000).toISOString().slice(0, 10);
  const { loan } = await activeIndividualLoan(h, { admin, agentA: manager }, { name: 'DUMMY Income Person', amount: '10000.00', weeks: 10, disbursedAt: `${given}T10:00:00+05:30`, prefix: 'XE' });
  const pay = await credit.agent.post('/api/v1/collections').set({ 'X-CSRF-Token': credit.csrf, 'Idempotency-Key': randomUUID() }).send({ client_uuid: randomUUID(), loan_id: loan.id, amount: '1023.00', payment_mode: 'cash', collected_at: new Date().toISOString() });
  expect(pay.status, pay.text).toBe(201);
  ui = await startScreens(h);
  scans = setInterval(() => void ownerQuery(h, "UPDATE files SET scan_status = 'clean' WHERE scan_status = 'pending'").catch(() => {}), 250);
}, 180_000);
afterAll(async () => {
  clearInterval(scans);
  await ui?.close();
  await h?.close();
});
afterEach(async ({ task }) => {
  if (task.result?.state === 'fail' && last) await shot(last, `FAILED-expenses-${task.name.slice(0, 14).replace(/\W+/g, '-')}`);
});

describe('C-29 on the screen', () => {
  it('the Admin limits a category and sets the rent that comes back every month', async () => {
    const p = await open(DEMO.admin.phone);
    await p.getByRole('button', { name: 'Categories' }).click();
    await p.getByRole('button', { name: 'Change Office repair' }).click();
    await text(p, /^Monthly limit/).last().fill('1,000');
    await p.getByRole('button', { name: 'Save', exact: true }).click();
    await p.getByText('Limit ₹1,000 a month').waitFor();
    await shotBoth(p, 'C-29-categories');
    await p.keyboard.press('Escape');

    await p.getByRole('button', { name: 'Repeating expenses' }).click();
    await pick(p, /^Category/).selectOption({ label: 'Rent' });
    await text(p, /^Amount/).fill('15,000');
    await text(p, /^Paid to/).fill('DUMMY Owner');
    await pick(p, /^Branch/).selectOption({ index: 1 });
    await pick(p, /^Paid by/).selectOption({ label: 'Bank' });
    await p.getByRole('button', { name: 'Add repeating expense' }).click();
    await p.getByRole('button', { name: 'Change amount' }).waitFor();
    await shotBoth(p, 'C-29-repeating');
  });

  it('the Credit Manager adds one with the bill, on a phone; it waits, and the limit warns without stopping it', async () => {
    const p = await open(DEMO.credit.phone, '/expenses', 375);
    expect(await p.getByRole('button', { name: 'Categories' }).count()).toBe(0);
    await p.getByRole('button', { name: '+ Add expense' }).click();
    expect(await p.getByLabel('Bill: take a photo').getAttribute('capture')).toBe('environment');
    await pick(p, /^Category/).selectOption({ label: 'Office repair' });
    await text(p, /^Amount/).fill('850');
    await text(p, /^Paid to/).fill('DUMMY Repair Shop');
    await pick(p, /^Branch/).selectOption({ index: 1 });
    await pick(p, /^Paid by/).selectOption({ label: 'UPI' });
    await text(p, /^Note/).fill('DUMMY fan');
    await p.getByLabel('Bill: choose a file').setInputFiles(await bill());
    await p.getByAltText('The bill').waitFor();
    await shotBoth(p, 'C-29-add');
    await p.getByRole('button', { name: 'Save expense' }).click();
    await p.getByText(/It waits for the Admin.s OK.*85%/).waitFor();
    await noSideScroll(p);
    expect(await p.getByRole('heading', { name: 'Waiting for your OK' }).count()).toBe(0);
    await shotBoth(p, 'C-29-credit-page');
  });

  it('the Admin finds it under Work to do, opens the bill, says OK and confirms the rent', async () => {
    const home = await open(DEMO.admin.phone, '/');
    await home.getByRole('tab', { name: /^Other work/ }).click();
    await home.getByRole('link', { name: 'Open Expenses to approve' }).click();
    const p = home;
    await p.getByRole('heading', { name: 'Waiting for your OK' }).waitFor();
    await shotBoth(p, 'C-29-admin-waiting');
    const waits = p.getByRole('listitem').filter({ hasText: 'DUMMY fan' });
    await waits.getByRole('button', { name: /View/ }).click();
    await p.getByRole('dialog').getByRole('img').waitFor();
    await p.keyboard.press('Escape');
    await waits.getByRole('button', { name: 'OK', exact: true }).click();
    await p.getByText('Office repair ₹850 is now counted.').waitFor();
    await p.getByRole('listitem').filter({ hasText: 'DUMMY Owner' }).getByRole('button', { name: 'Confirm' }).click();
    await shotBoth(p, 'C-29-confirm');
    await p.getByRole('dialog').getByRole('button', { name: 'Confirm' }).click();
    await p.getByText(/^Rent for .* is counted\./).waitFor();
    // 1,200.50 + 900 + 12,000 + 850 + 15,000
    await seen(p, '₹29,950.50').waitFor();
    await p.getByText('Nothing waits.').waitFor();
    await shotBoth(p, 'C-29-admin-page');
  });

  it('a wrong entry needs a reason, stays in the list and no longer counts; salary has no such button', async () => {
    const p = await open(DEMO.admin.phone);
    const row = (name: string) => p.getByRole('row').filter({ hasText: name });
    await row('Salary').first().waitFor();
    expect(await row('Salary').getByRole('button', { name: 'Wrong entry' }).count()).toBe(0);
    await row('DUMMY fan').getByRole('button', { name: 'Wrong entry' }).click();
    await text(p, /^Reason/).fill('DUMMY twice');
    await p.getByRole('button', { name: 'Mark as wrong entry' }).click();
    await p.getByText(/marked as wrong and no longer counts/).waitFor();
    await seen(p, '₹29,100.50').waitFor();
    expect(await row('Office repair').count()).toBe(2);
    await shotBoth(p, 'C-29-wrong');
  });

  it('pressing a part of a chart opens its entries, and the filters narrow the list', async () => {
    const p = await open(DEMO.admin.phone);
    await p.getByRole('button', { name: /^Electricity ₹/ }).click();
    await p.getByText('1 entry, counted total').waitFor();
    expect(new URL(p.url()).searchParams.get('category_id')).toBe(await category('electricity'));
    await shotBoth(p, 'C-29-filtered');
    await p.getByRole('button', { name: 'Clear filters' }).click();
    await p.getByText(/^6 entries|^7 entries/).waitFor();
    await p.getByRole('button', { name: new RegExp('income ₹.*Open the entries') }).last().click();
    await p.getByRole('dialog').getByText('Interest', { exact: true }).locator('visible=true').first().waitFor();
    await shotBoth(p, 'C-29-income');
    await p.keyboard.press('Escape');
    await p.getByRole('button', { name: new RegExp('expenses ₹.*Open the entries') }).nth(10).click();
    await p.waitForURL(new RegExp(`month=${back(1)}`));
    const phone = await open(DEMO.manager.phone, '/expenses', 375);
    await phone.getByText('Income against expenses').waitFor();
    await noSideScroll(phone);
    for (const no of ['+ Add expense', 'Categories', 'Wrong entry']) expect(await phone.getByRole('button', { name: no }).count(), no).toBe(0);
    expect(faults).toEqual([]);
  });
});

describe('an empty form', () => {
  it('says under each box what is needed, in the words of the app', async () => {
    const words = async (who: string, open: string, title: string, press: string) => {
      const p = await ui.open(who, '/expenses');
      await p.getByRole('button', { name: open }).first().click();
      const d = p.getByRole('dialog', { name: title });
      await d.getByRole('button', { name: press, exact: true }).first().click();
      await d.getByRole('alert').first().waitFor();
      const all = (await d.getByRole('alert').allInnerTexts()).map((x) => x.trim()).filter(Boolean);
      await p.keyboard.press('Escape');
      await d.waitFor({ state: 'detached' });
      return all;
    };
    for (const all of [await words(DEMO.credit.phone, 'Add expense', 'Add expense', 'Save expense'), await words(DEMO.admin.phone, 'Categories', 'Categories', 'Add'), await words(DEMO.admin.phone, 'Repeating expenses', 'Repeating expenses', 'Add repeating expense')]) {
      expect(all[0]).toBe('Fill this in');
      expect(all.join(' ')).not.toMatch(/\bid\b|Request ID|undefined/i);
    }
  });
});
