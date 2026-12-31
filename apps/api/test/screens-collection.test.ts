/** Disbursement (C-27) and Collection (C-28) on the screens, pressed by the people who do it. DUMMY data only. */
import ExcelJS from 'exceljs';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminSession, agentSession, DEMO, officeSession, ownerQuery, startHarness, type Harness, type Session } from './harness';
import { activeGroupLoans, activeIndividualLoan, type ActiveLoan } from './loan-fixtures';
import { shot, shotBoth, startScreens, type Page, type Screens } from './screens';

const istToday = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const on = (days: number) => `${addDays(istToday(), -days)}T10:00:00+05:30`;
const W = 180_000;

let h: Harness;
let ui: Screens;
let s: { admin: Session; credit: Session; agentA: Session };
let group: { groupId: string; loans: ActiveLoan[]; applicationId: string };
let paying: { groupId: string; loans: ActiveLoan[]; applicationId: string };
const N = ['Anbu', 'Bala', 'Chitra', 'Devi', 'Ezhil'].map((n) => `DUMMY ${n}`);

beforeAll(async () => {
  h = await startHarness('api_screens_collection');
  s = { admin: await adminSession(h), credit: await officeSession(h, 'credit'), agentA: await agentSession(h, 'agentA') };
  group = await activeGroupLoans(h, s, { names: N, amount: '10000.00', weeks: 10, disbursedAt: on(7), groupName: 'DUMMY Lotus', prefix: 'SC' });
  await activeIndividualLoan(h, s, { name: 'DUMMY Five Days', amount: '10000.00', weeks: 10, disbursedAt: on(12), prefix: 'SD' });
  await activeIndividualLoan(h, s, { name: 'DUMMY Ten Days', amount: '10000.00', weeks: 10, disbursedAt: on(17), prefix: 'SE' });
  paying = await activeGroupLoans(h, s, { names: ['Fathima', 'Geetha', 'Hema', 'Indira', 'Jaya', 'Kala'].map((n) => `DUMMY ${n}`), amount: '10000.00', weeks: 10, disbursedAt: on(0), groupName: 'DUMMY Jasmine', prefix: 'SF', payLater: true });
  // The meeting of the first group is today, so it is out of the contact hours only by the clock; the rule itself is tested in collections.test.ts.
  await ownerQuery(h, `UPDATE settings SET value = '{"from":"00:00","to":"23:59"}'::jsonb WHERE key = 'contact_hours'`);
  ui = await startScreens(h);
}, 240_000);
afterAll(async () => {
  await ui?.close();
  await h?.close();
});

const row = (p: Page, who: string) => p.getByRole('listitem', { name: new RegExp(`^${who}`) });
const tab = (p: Page, name: RegExp) => p.getByRole('tab', { name });
const boxes = async (p: Page) => (await p.getByRole('list', { name: 'Today' }).innerText()).replace(/\s+/g, ' ');

describe('C-27: the Branch Credit Manager gives the money', () => {
  it('six people are paid one at a time by cash, bank and UPI; a transfer that failed is tried again; a second press changes nothing', async () => {
    const p = await ui.open(DEMO.credit.phone, '/disbursement');
    await expect.poll(() => tab(p, /^To pay/).innerText()).toMatch(/[1-9]/);
    expect(await p.locator('body').innerText()).not.toMatch(/Reconciliation|prepare/i);
    await shotBoth(p, 'C-27-to-pay');
    await p.getByPlaceholder('Name, group, ID or mobile').fill('Jasmine');
    await p.getByRole('link', { name: /^Open DUMMY Jasmine/ }).locator('visible=true').first().click();
    const pay = async (who: string, way: string, fill: (d: ReturnType<Page['getByRole']>) => Promise<void> = async () => undefined, end = 'Money given') => {
      await row(p, who).getByRole('combobox').selectOption(way);
      await row(p, who).getByRole('button', { name: /^(Give money|Try again)$/ }).click();
      const d = p.getByRole('dialog', { name: 'Give money' });
      await d.getByText(who, { exact: true }).waitFor();
      await fill(d);
      if (who === 'DUMMY Fathima' || who === 'DUMMY Geetha') await shotBoth(p, `C-27-give-${way}`);
      await d.getByRole('button', { name: end }).dblclick();
      await d.waitFor({ state: 'detached' });
    };
    await pay('DUMMY Fathima', 'cash');
    await pay('DUMMY Geetha', 'bank_transfer', async (d) => {
      await d.getByRole('textbox', { name: /^Name on the account/ }).fill('DUMMY Geetha');
      await d.getByRole('textbox', { name: /^Account number/ }).fill('000111222333');
      await d.getByRole('textbox', { name: /^IFSC/ }).fill('DUMM0000001');
      await d.getByRole('textbox', { name: /^Bank/ }).fill('DUMMY Bank');
      await d.getByRole('textbox', { name: /^Reference number/ }).fill('DUMMY-NEFT-1');
    });
    await pay('DUMMY Hema', 'upi', async (d) => {
      await d.getByRole('textbox', { name: /^UPI ID/ }).fill('hema@dummy');
      await d.getByRole('button', { name: 'Did not go through' }).click();
      await d.getByRole('textbox', { name: /^Why did it not go through/ }).fill('DUMMY: the bank returned it');
    }, 'Save: did not go through');
    await row(p, 'DUMMY Hema').getByText('DUMMY: the bank returned it').waitFor();
    await p.setViewportSize({ width: 375, height: 812 });
    const wide = await p.evaluate(() => [...document.querySelectorAll('main *, header *')].filter((e) => e.getBoundingClientRect().right > innerWidth + 1).map((e) => `${e.tagName}.${e.className} ${Math.round(e.getBoundingClientRect().right)} ${(e.textContent ?? '').slice(0, 40)}`));
    expect(wide).toEqual([]);
    await p.setViewportSize({ width: 1280, height: 900 });
    await shotBoth(p, 'C-27-application');
    await pay('DUMMY Hema', 'upi', async (d) => {
      await d.getByRole('textbox', { name: /^UPI ID/ }).fill('hema@dummy');
      await d.getByRole('textbox', { name: /^Reference number/ }).fill('DUMMY-UPI-1');
    });
    for (const who of ['DUMMY Indira', 'DUMMY Jaya', 'DUMMY Kala']) await pay(who, 'cash');
    await p.getByText('Paid 6 of 6').waitFor();
    const paid = await ownerQuery(h, "SELECT count(*)::int AS n, sum(net_amount)::text AS v FROM disbursements WHERE loan_id = ANY($1) AND status = 'successful'", [paying.loans.map((l) => l.id)]);
    expect(paid[0]).toEqual({ n: 6, v: '60000.00' });
  }, W);

  it('a wrong entry goes to the Admin, who cancels it; the loan is to be paid again', async () => {
    const p = await ui.open(DEMO.credit.phone, `/disbursement/applications/${paying.applicationId}`);
    await row(p, 'DUMMY Kala').getByRole('button', { name: 'Wrong entry' }).click();
    const d = p.getByRole('dialog', { name: 'Wrong entry: DUMMY Kala' });
    await d.getByRole('textbox', { name: /^What is wrong/ }).fill('DUMMY: the money was not given');
    await d.getByRole('button', { name: 'Send to the Admin' }).click();
    await d.waitFor({ state: 'detached' });
    const a = await ui.open(DEMO.admin.phone, '/disbursement');
    await a.getByRole('button', { name: 'Cancel this payout' }).waitFor();
    await shotBoth(a, 'C-27-wrong-entry-admin');
    await a.getByRole('button', { name: 'Cancel this payout' }).click();
    await a.getByRole('button', { name: 'Cancel this payout' }).waitFor({ state: 'detached' });
    await p.reload();
    await row(p, 'DUMMY Kala').getByRole('button', { name: 'Give money' }).waitFor();
    await shot(p, 'C-27-cancelled');
  }, W);
});

describe('C-28: the day of the Branch Credit Manager', () => {
  let p: Page;
  it('opens on the five boxes and everyone to collect from, in the order of the meeting', async () => {
    p = await ui.open(DEMO.credit.phone, '/collection');
    await row(p, N[0]!).waitFor();
    expect(await boxes(p)).toContain('Today collection ₹5,115');
    const today = p.getByRole('region', { name: /^GRP-/ });
    expect((await today.innerText()).replace(/\s+/g, ' ')).toMatch(/5 members ₹5,115/);
    await shotBoth(p, 'C-28-first-page');
  }, W);

  it('two presses save a payment; ₹1,123 is ₹1,023 to the loan and ₹100 to savings, and the boxes follow', async () => {
    await row(p, N[0]!).getByRole('button', { name: 'Collect' }).click();
    const d = p.getByRole('dialog', { name: `Collect from ${N[0]}` });
    await d.getByRole('textbox', { name: /^Amount/ }).fill('1123');
    await expect.poll(async () => (await d.locator('dl').innerText()).replace(/\s+/g, ' ')).toMatch(/To the loan ₹1,023 To savings .*₹100/);
    await shotBoth(p, 'C-28-savings-split');
    await d.getByRole('button', { name: 'Save ₹1,123' }).dblclick();
    await p.getByText(`${N[0]} paid ₹1,123`).waitFor();
    await row(p, N[0]!).waitFor({ state: 'detached' });
    await expect.poll(() => boxes(p)).toMatch(/Today collected ₹1,023 .*Today savings collected ₹100 Overall collected today ₹1,123/);
    await shot(p, 'C-28-saved');
  }, W);

  it('UPI waits until the Admin confirms it with one press', async () => {
    await row(p, N[1]!).getByRole('button', { name: 'Collect' }).click();
    const d = p.getByRole('dialog', { name: `Collect from ${N[1]}` });
    await d.getByRole('radio', { name: 'UPI' }).click();
    await d.getByRole('textbox', { name: /^Reference number/ }).fill('DUMMY-COL-1');
    await d.getByRole('button', { name: 'Save ₹1,023' }).click();
    await p.getByText(`${N[1]} paid ₹1,023`).waitFor();
    expect(await boxes(p)).toContain('Overall collected today ₹1,123');
    const a = await ui.open(DEMO.admin.phone, '/collection?tab=collected');
    await row(a, N[1]!).getByText('To be checked').waitFor();
    await shotBoth(a, 'C-28-collected-admin');
    await row(a, N[1]!).getByRole('button', { name: 'Money received' }).click();
    await row(a, N[1]!).getByRole('button', { name: 'Money received' }).waitFor({ state: 'detached' });
    await expect.poll(() => boxes(a)).toContain('Overall collected today ₹2,146');
  }, W);

  it('part paid, did not pay with a promise, next week too: each is under its own tab with its own words', async () => {
    await p.reload();
    await row(p, N[2]!).getByRole('button', { name: 'Collect' }).click();
    let d = p.getByRole('dialog', { name: `Collect from ${N[2]}` });
    await d.getByRole('textbox', { name: /^Amount/ }).fill('500');
    await d.getByRole('button', { name: 'Save ₹500' }).click();
    await row(p, N[2]!).waitFor({ state: 'detached' });

    await row(p, N[3]!).getByRole('button', { name: 'Did not pay' }).click();
    d = p.getByRole('dialog', { name: `${N[3]} did not pay` });
    await d.getByRole('combobox', { name: /^Why/ }).selectOption('promise_to_pay');
    expect(await d.getByRole('button', { name: 'Save' }).isDisabled()).toBe(true);
    await d.getByLabel(/^Promised date/).fill(addDays(istToday(), 2));
    await d.getByRole('textbox', { name: /^Promised amount/ }).fill('1,023');
    await shot(p, 'C-28-did-not-pay');
    await d.getByRole('button', { name: 'Save' }).click();
    await row(p, N[3]!).waitFor({ state: 'detached' });

    await row(p, N[4]!).getByRole('button', { name: 'Collect' }).click();
    d = p.getByRole('dialog', { name: `Collect from ${N[4]}` });
    await d.getByRole('checkbox', { name: 'Next week too' }).check();
    await d.getByRole('button', { name: 'Save ₹2,046' }).waitFor();
    await shotBoth(p, 'C-28-next-week-too');
    await d.getByRole('button', { name: 'Save ₹2,046' }).click();
    await row(p, N[4]!).waitFor({ state: 'detached' });

    const has = async (t: RegExp, who: string, ...words: string[]) => {
      await tab(p, t).click();
      await row(p, who).waitFor();
      for (const w of words) await expect.poll(async () => (await row(p, who).innerText()).replace(/\s+/g, ' '), { message: `${who} in ${String(t)}` }).toContain(w);
    };
    await has(/^Part paid 1/, N[2]!, 'Paid ₹500', 'Still to pay ₹523');
    await shotBoth(p, 'C-28-part-paid');
    await has(/^Not collected 1/, N[3]!, 'Promised to pay later', 'To collect ₹1,023');
    await has(/^Promise to pay 1/, N[3]!, 'Coming', 'Promised ₹1,023');
    await shotBoth(p, 'C-28-promises');
    await has(/^Advance 1/, N[4]!, 'Payment 2 of 10', 'In advance ₹1,023');
    await shotBoth(p, 'C-28-advance');
    await has(/^Overdue 2/, 'DUMMY Five Days', '5 days late', '1 payment missed', '₹1,023');
    await has(/^Overdue 2/, 'DUMMY Ten Days', '10 days late', '2 payments missed', '₹2,046');
    await shotBoth(p, 'C-28-overdue');
  }, W);

  it('a follow-up is added on the row and shows with its date and name; the late groups and the search filter the list', async () => {
    await p.getByRole('group', { name: 'Delay' }).getByRole('button', { name: /^8-14 days/ }).click();
    await row(p, 'DUMMY Five Days').waitFor({ state: 'detached' });
    await row(p, 'DUMMY Ten Days').getByRole('button', { name: 'Add follow-up' }).click();
    const d = p.getByRole('dialog', { name: 'Follow-up: DUMMY Ten Days' });
    await d.getByRole('combobox', { name: /^Result/ }).selectOption('promise_to_pay');
    await d.getByLabel(/^Promised date/).fill(istToday());
    await d.getByRole('textbox', { name: /^What was said/ }).fill('DUMMY: will pay at the shop');
    await d.getByRole('button', { name: 'Save follow-up' }).click();
    await d.getByRole('list').getByText('DUMMY: will pay at the shop').waitFor();
    await shotBoth(p, 'C-28-follow-up');
    await d.getByRole('button', { name: 'Close' }).click();
    await row(p, 'DUMMY Ten Days').getByText(/^Last follow-up/).waitFor();
    // Filters stay when the tab changes, and "Clear" removes them.
    await tab(p, /^Promise to pay/).click();
    await row(p, 'DUMMY Ten Days').waitFor();
    expect(await row(p, N[3]!).count()).toBe(0);
    await p.getByRole('button', { name: 'Clear' }).click();
    await row(p, N[3]!).waitFor();
  }, W);

  it('the list goes to Excel with real numbers', async () => {
    await tab(p, /^Overdue/).click();
    await row(p, 'DUMMY Five Days').waitFor();
    const [file] = await Promise.all([p.waitForEvent('download'), p.getByRole('button', { name: 'Export' }).click()]);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(readFileSync(await file.path()) as unknown as ExcelJS.Buffer);
    const sheet = wb.getWorksheet('Overdue')!;
    const head = (sheet.getRow(1).values as string[]).slice(1);
    const col = head.indexOf('Overdue') + 1;
    expect([sheet.rowCount, sheet.getCell(2, col).value, sheet.getCell(3, col).value]).toEqual([3, 2046, 1023]);
  }, W);

  it('"Wrong entry" goes to the Admin; the cancelled payment stays with a line through it and the person is to be collected from again', async () => {
    await p.goto('/collection?tab=collected');
    await row(p, N[0]!).getByRole('button', { name: 'Wrong entry' }).click();
    const d = p.getByRole('dialog', { name: /^Wrong entry/ });
    await d.getByRole('textbox', { name: /^What is wrong/ }).fill('DUMMY: typed for the wrong person');
    await d.getByRole('button', { name: 'Send to the Admin' }).click();
    await d.waitFor({ state: 'detached' });
    const a = await ui.open(DEMO.admin.phone, '/collection?tab=collected');
    await row(a, N[0]!).getByRole('button', { name: 'Cancel this payment' }).waitFor();
    await shotBoth(a, 'C-28-wrong-entry');
    await row(a, N[0]!).getByRole('button', { name: 'Cancel this payment' }).click();
    await row(a, N[0]!).locator('s').first().waitFor();
    await shot(a, 'C-28-cancelled');
    await p.goto('/collection');
    await row(p, N[0]!).getByRole('button', { name: 'Collect' }).waitFor();
  }, W);

  it('old addresses open the same thing on the one page, and the words of the old pages are gone', async () => {
    for (const [from, to] of [['/collection/today', '/collection'], ['/collection/payments', '/collection?tab=collected'], ['/overdue', '/collection?tab=overdue'], [`/collection/groups/${group.groupId}`, `/collection?group_id=${group.groupId}`], ['/disbursement/reconciliation', '/disbursement']] as const) {
      await p.goto(from);
      await p.getByRole('tablist').waitFor().catch(async (e) => { throw new Error(`${from} ${p.url()} ${(await p.locator('body').innerText()).slice(0, 400)} ${e}`); });
      expect(new URL(p.url()).pathname + new URL(p.url()).search).toBe(to);
      expect(await p.locator('body').innerText()).not.toMatch(/§|Reversal|Reconciliation|Who is due|\bBand\b/);
    }
    await p.goto(`/overdue/loans/${group.loans[3]!.id}`);
    await p.getByRole('dialog', { name: `Follow-up: ${N[3]}` }).waitFor();
  }, W);

  it('the customer page shows the savings and every entry', async () => {
    const id = (await ownerQuery(h, 'SELECT customer_id FROM loans WHERE id = $1', [group.loans[0]!.id]))[0].customer_id;
    const c = await ui.open(DEMO.credit.phone, `/customers/${id}`);
    await c.getByRole('heading', { name: 'Savings' }).waitFor();
    await c.getByText('Wrong entry cancelled').locator('visible=true').first().waitFor();
    await shotBoth(c, 'C-02-customer');
  }, W);
});
