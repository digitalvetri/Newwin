/** Phase 4 of NEWWIN_FINAL on the real screens: C-14, one product form for three types and three ways to pay. DUMMY data only. */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DEMO, startHarness, type Harness } from './harness';
import { shot, shotBoth, startScreens, type Page, type Screens } from './screens';

let h: Harness;
let ui: Screens;
let last: Page | undefined;
const faults: string[] = [];
const open = async (who: string, path: string, width = 1280) => {
  const p = await ui.open(who, path, width);
  last = p;
  p.on('pageerror', (e) => faults.push(`${path}: ${String(e)}`));
  return p;
};
const row = (p: Page, name: string) => p.getByRole('row').filter({ hasText: name });
const box = (p: Page, name: string) => p.getByRole('textbox', { name, exact: true });
async function fill(p: Page, o: { name: string; type: string; amount: string; way: string; times: string; processing?: string; document?: string }) {
  await p.getByRole('textbox', { name: /^Product name/ }).fill(o.name);
  await p.getByText(o.type, { exact: true }).last().click();
  await box(p, 'Amount').fill(o.amount);
  await p.getByRole('textbox', { name: /^Interest/ }).fill('12');
  await p.getByText(o.way, { exact: true }).last().click();
  await box(p, 'How many times').fill(o.times);
  if (o.processing) await p.getByLabel(/^Processing charge/).fill(o.processing);
  if (o.document) await p.getByLabel(/^Document charge/).fill(o.document);
}

beforeAll(async () => {
  h = await startHarness('api_screens_products');
  ui = await startScreens(h);
}, 180_000);
afterAll(async () => {
  await ui?.close();
  await h?.close();
});
afterEach(async ({ task }) => {
  if (task.result?.state === 'fail' && last) await shot(last, `FAILED-products-${task.name.slice(0, 12).replace(/\W+/g, '-')}`);
});

describe('C-14 on the screen', () => {
  it('three products, one for each way of paying, show the right cost while they are typed', async () => {
    const p = await open(DEMO.admin.phone, '/settings/products');
    const cases = [
      { name: 'DUMMY Weekly', type: 'Individual loan', amount: '12,000', way: 'Weekly', times: '12', says: 'For ₹12,000: interest ₹332, 12 weekly payments of ₹1,027 (the last ₹1,035), total ₹12,332.' },
      { name: 'DUMMY Fortnight', type: 'Group loan', amount: '12000', way: 'Every 2 weeks', times: '6', says: 'For ₹12,000: interest ₹332, 6 payments every 2 weeks of ₹2,055 (the last ₹2,057), total ₹12,332.' },
      { name: 'DUMMY Month', type: 'Business loan', amount: '12000', way: 'Monthly', times: '3', processing: '100', document: '50', says: 'For ₹12,000: interest ₹360, 3 monthly payments of ₹4,120, total ₹12,360.' },
    ];
    for (const [n, c] of cases.entries()) {
      await p.getByRole('button', { name: '+ New product' }).first().click();
      expect(await p.getByRole('textbox', { name: /^Product ID/ }).inputValue()).toBe(`LP-00${n + 1}`);
      await fill(p, c);
      await p.getByText(c.says).waitFor();
      await shotBoth(p, `C-14-new-${n + 1}`);
      await p.getByRole('button', { name: 'Save product' }).click();
      await p.getByText(`${c.name} is saved and on.`).waitFor();
      expect(await row(p, c.name).innerText()).toContain('On');
    }
    await shotBoth(p, 'C-14-list');
    const page = await p.locator('main').innerText();
    for (const gone of ['Interest polic', 'Guarantor', 'Coming later', 'paper form', 'must add up', 'Needed before']) expect(page).not.toContain(gone);
  }, 60_000);

  it('several amounts and counts show a small table, and a mistake is marked beside its box', async () => {
    const p = await open(DEMO.admin.phone, '/settings/products');
    await row(p, 'DUMMY Weekly').getByRole('button', { name: /^Edit/ }).click();
    await p.getByRole('button', { name: '+ Add another amount' }).click();
    await p.getByRole('textbox', { name: 'Amount 2' }).fill('15000');
    await p.getByRole('button', { name: '+ Add another', exact: true }).click();
    await p.getByRole('textbox', { name: 'How many times 2' }).fill('20');
    await p.getByText('4 loans can be chosen from this product.').waitFor();
    await p.getByText('22.49%').waitFor();
    await shotBoth(p, 'C-14-table');
    await p.getByRole('textbox', { name: 'Amount 2' }).fill('12000');
    await p.getByRole('button', { name: 'Save product' }).click();
    await p.getByRole('alert').first().waitFor();
    await shot(p, 'C-14-mistake');
    await p.getByRole('textbox', { name: 'Amount 2' }).fill('15000');
    await p.getByRole('button', { name: 'Save product' }).click();
    await p.getByText('DUMMY Weekly is saved and on.').waitFor();
    expect(await row(p, 'DUMMY Weekly').innerText()).toContain('₹12,000, ₹15,000');
  }, 60_000);

  it('the switch hides a product from new sales; the old address leads to the new page', async () => {
    const p = await open(DEMO.admin.phone, '/approval/policies');
    await p.waitForURL('**/settings/products');
    const s = row(p, 'DUMMY Month').getByRole('switch');
    await s.click();
    await row(p, 'DUMMY Month').getByRole('switch', { name: 'DUMMY Month: off' }).waitFor();
    const agent = await open(DEMO.agentA.phone, '/sales/individual');
    await agent.waitForLoadState('networkidle');
    expect(await agent.locator('body').innerText()).not.toContain('DUMMY Month');
    await row(p, 'DUMMY Month').getByRole('switch').click();
    await row(p, 'DUMMY Month').getByRole('switch', { name: 'DUMMY Month: on' }).waitFor();
    expect(faults).toEqual([]);
  }, 60_000);
});
