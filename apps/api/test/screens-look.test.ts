import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEMO } from '../../../database/demo/demo';
import { startHarness, type Harness } from './harness';
import { startScreens, type Screens } from './screens';

/** Decision 0026: what the new look added that can be pressed. */
let h: Harness;
let ui: Screens;
beforeAll(async () => {
  h = await startHarness('look');
  ui = await startScreens(h);
}, 180_000);
afterAll(async () => {
  await ui?.close();
  await h?.close();
});

describe('the bell', () => {
  it('shows the sum of the tabs of Work to do, and opens that list from another page', async () => {
    const p = await ui.open(DEMO.manager.phone, '/customers');
    const bell = p.getByRole('link', { name: /^\d+ waiting\. Open Work to do$/ });
    await bell.waitFor();
    const n = Number(/^\d+/.exec((await bell.getAttribute('aria-label'))!)![0]);
    await bell.click();
    const tabs = p.getByRole('tablist', { name: 'Work to do' });
    await tabs.waitFor();
    const counts = (await tabs.getByRole('tab').allInnerTexts()).map((t) => Number(/(\d+)\s*$/.exec(t)![1]));
    expect(n).toBeGreaterThan(0);
    expect(counts.reduce((a, b) => a + b, 0)).toBe(n);
    await expect.poll(async () => (await p.getByRole('heading', { name: 'Work to do' }).boundingBox())!.y).toBeLessThan(700);
  });

  it('says so when the work could not be counted, and never shows nothing instead', async () => {
    const p = await ui.open(DEMO.manager.phone, '/profile');
    await p.route('**/dashboard/work*', (r) => r.abort());
    await p.goto('/customers');
    await p.getByRole('link', { name: /could not be counted/ }).waitFor();
  });
});

describe('the menu', () => {
  it('folds to pictures and opens again; each page keeps its name', async () => {
    const p = await ui.open(DEMO.admin.phone, '/customers', 1440);
    const menu = p.getByRole('navigation', { name: 'Main' });
    await menu.getByText('Loan Approval').waitFor();
    await p.getByRole('button', { name: 'Fold the menu' }).click();
    await menu.getByText('Loan Approval').waitFor({ state: 'hidden' });
    await menu.getByTitle('Loan Approval').click();
    await p.getByRole('heading', { name: 'Loan Approval' }).waitFor();
    await p.getByRole('button', { name: 'Show the names in the menu' }).click();
    await menu.getByText('Loan Approval').waitFor();
  });
});

describe('the boxes of the dashboard', () => {
  it('keep an amount of crores on one line inside its box, on every width', async () => {
    const p = await ui.open(DEMO.admin.phone, '/profile', 1440);
    await p.route('**/dashboard/summary*', async (r) => {
      const a = await r.fetch();
      const j = await a.json();
      const big = { collection: '12345678.50', collected: '12345678.50', savings_collection: '12345678.50', savings_collected: '12345678.50', overall: '12345678.50' };
      Object.assign(j.data.day, big);
      Object.assign(j.data.week.total, big);
      j.data.left.principal_outstanding = '1234567890.50';
      await r.fulfill({ response: a, json: j });
    });
    await p.goto('/');
    for (const width of [1440, 1280, 1200, 1024, 768, 375]) {
      await p.setViewportSize({ width, height: 850 });
      await p.waitForTimeout(150);
      const bad = await p.evaluate(`[...document.querySelectorAll('.nw-tone .tabular')].filter((e) => { const r = document.createRange(); r.selectNodeContents(e); const t = r.getBoundingClientRect(), b = e.closest('.nw-tone').getBoundingClientRect(); return r.getClientRects().length !== 1 || t.right > b.right - 4; }).map((e) => e.textContent)`);
      expect(bad, `${width}`).toEqual([]);
    }
  });
});
