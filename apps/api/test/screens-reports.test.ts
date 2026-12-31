/** C-30 on the real screens: the cards, the search, every report on a desktop and a phone, filters, order, columns and both files. DUMMY data only. */
import { readFileSync } from 'node:fs';
import { REPORT_CODES, REPORTS } from '@newwin/contracts';
import ExcelJS from 'exceljs';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { AppConfig } from '../src/config/config';
import { adminSession, agentSession, DEMO, officeSession, ownerQuery, startHarness, startPdfService, type Harness } from './harness';
import { addDays, istToday, reportData, type ReportData } from './report-fixtures';
import { shot, shotBoth, startScreens, type Page, type Screens } from './screens';

let h: Harness;
let ui: Screens;
let pdf: Awaited<ReturnType<typeof startPdfService>>;
let data: ReportData;
let last: Page | undefined;
const faults: string[] = [];
const today = istToday();
const givenOn = addDays(today, -14);
const open = async (who: string, path = '/reports', width = 1280) => {
  const p = await ui.open(who, path, width);
  last = p;
  p.on('pageerror', (e) => faults.push(`${path}: ${String(e)}`));
  return p;
};
const noSideScroll = async (p: Page, what: string) => expect(await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${what} fits`).toBeLessThanOrEqual(0);
const ready = async (p: Page) => { await p.getByRole('list', { name: 'Main figures' }).waitFor(); await p.locator('[aria-busy=true]').waitFor({ state: 'detached' }).catch(() => {}); };
const column = (p: Page, n: number) => p.locator('tbody tr').evaluateAll((rows, i) => rows.map((r) => (r as unknown as { cells: { innerText: string }[] }).cells[i]!.innerText.trim()), n);

beforeAll(async () => {
  pdf = await startPdfService();
  h = await startHarness('api_screens_reports', { pdf: { url: pdf.url, timeoutMs: 30000 } } as Partial<AppConfig>);
  data = await reportData(h, { admin: await adminSession(h), credit: await officeSession(h, 'credit'), agentA: await agentSession(h, 'agentA') });
  ui = await startScreens(h);
}, 300_000);
afterAll(async () => {
  await ui?.close();
  await h?.close();
  await pdf?.close();
});
afterEach(async ({ task }) => {
  if (task.result?.state === 'fail' && last && !last.isClosed()) await shot(last, `fail-${task.name.slice(0, 30).replace(/\W+/g, '-')}`).catch(() => {});
  await last?.context().close().catch(() => {});
  expect(faults.splice(0)).toEqual([]);
});

describe('the page of reports', () => {
  it('has a card for each report in its group, a search, and the last used at the top', async () => {
    const p = await open(DEMO.admin.phone);
    await p.getByRole('heading', { name: 'Collection', exact: true }).waitFor();
    expect(await p.getByRole('main').getByRole('listitem').count()).toBe(REPORT_CODES.length);
    expect(await p.getByRole('heading', { name: 'Used last' }).count()).toBe(0);
    await noSideScroll(p, 'cards');
    await p.getByRole('link', { name: /^Savings / }).click();
    await ready(p);
    await p.getByRole('link', { name: 'All reports' }).click();
    await p.getByRole('region', { name: 'Used last' }).getByText('Savings', { exact: true }).waitFor();
    await shotBoth(p, 'reports-cards');
    await p.getByRole('searchbox', { name: 'Search a report' }).fill('late');
    expect(await p.getByRole('main').getByRole('listitem').count()).toBeGreaterThan(0);
    await p.getByRole('link', { name: /^Overdue / }).waitFor();
    expect(await p.getByRole('link', { name: /^Sales / }).count()).toBe(0);
    await p.getByRole('searchbox', { name: 'Search a report' }).fill('zzz');
    await p.getByText('No report found').waitFor();
  });
  it('shows a Field Executive only their reports, and says so on a closed one', async () => {
    const p = await open(DEMO.agentA.phone, '/reports', 375);
    await p.getByRole('link', { name: /^Daily Collection / }).waitFor();
    for (const x of ['Salary', 'Financial Summary', 'Income and Expenses', 'Charges Received']) expect(await p.getByRole('main').getByText(x, { exact: true }).count(), x).toBe(0);
    await p.goto('/reports/salary');
    await p.getByText('You do not have access to this report').waitFor();
    await p.goto('/reports/daily_collection');
    await ready(p);
    await p.getByRole('combobox', { name: /^Loan type/ }).waitFor();
    for (const x of [/^Branch/, /^Center/, /^Field Executive/]) expect(await p.getByRole('combobox', { name: x }).count()).toBe(0);
    await noSideScroll(p, 'own report');
  });
  it('works when the browser keeps nothing', async () => {
    const p = await open(DEMO.admin.phone);
    await p.addInitScript(() => { Object.defineProperty(window, 'localStorage', { get() { throw new Error('DUMMY: storage is closed'); } }); });
    await p.goto('/reports/overdue');
    await ready(p);
    await p.goto('/reports');
    await p.getByRole('link', { name: /^Overdue / }).waitFor();
  });
});

describe('each report', () => {
  it.each(REPORT_CODES)('%s opens, on a desktop and a phone, in plain words', async (code) => {
    const p = await open(DEMO.admin.phone, `/reports/${code}`);
    await ready(p);
    await p.getByRole('heading', { name: REPORTS[code].title, level: 1 }).waitFor();
    const words = (await p.getByRole('main').innerText()).replace(/\S+@\S+/g, '');
    expect(words.match(/§|\bnull\b|undefined|\bNaN\b|\d{4}-\d\d-\d\d|\b[a-z]+_[a-z]+\b|\bagent\b|ledger|reconcil/i)?.[0], code).toBeUndefined();
    await noSideScroll(p, `${code} on a desktop`);
    await shotBoth(p, `report-${code}`);
    await p.setViewportSize({ width: 375, height: 812 });
    await noSideScroll(p, `${code} on a phone`);
  });
});

describe('Daily Collection and Overdue at work', () => {
  it('filters by date and branch, sorts, hides a column and keeps it hidden', async () => {
    const p = await open(DEMO.admin.phone, '/reports/daily_collection');
    await ready(p);
    expect(await p.getByRole('button', { name: 'Today', exact: true }).getAttribute('aria-pressed')).toBe('true');
    const figure = (name: string) => p.getByRole('list', { name: 'Main figures' }).getByRole('listitem').filter({ has: p.getByText(name, { exact: true }) }).innerText();
    expect(await figure('Overall collected')).toContain('₹14,895.25');
    await p.getByRole('button', { name: 'This week' }).click();
    await p.waitForURL(/from=.*to=/);
    await p.locator('button[aria-pressed=true]', { hasText: 'This week' }).waitFor();
    const [from, to] = await Promise.all([p.getByLabel('From', { exact: true }).inputValue(), p.getByLabel('To', { exact: true }).inputValue()]);
    expect([new Date(`${from}T00:00:00Z`).getUTCDay(), new Date(`${to}T00:00:00Z`).getUTCDay()]).toEqual([0, 6]);
    await p.getByRole('button', { name: 'Today', exact: true }).click();
    await p.waitForURL(new RegExp(`to=${today}`));
    await ready(p);

    const heads = await p.locator('thead th').allInnerTexts();
    const amount = heads.findIndex((x) => x.trim() === 'Amount');
    await p.getByRole('columnheader', { name: 'Amount' }).getByRole('button').click();
    await p.locator('th[aria-sort=descending]').waitFor();
    await ready(p);
    expect((await column(p, amount)).slice(0, 3)).toEqual(['₹10,330', '₹3,069', '₹2,096']);
    await p.getByRole('columnheader', { name: 'Amount' }).getByRole('button').click();
    await p.locator('th[aria-sort=ascending]').waitFor();
    await ready(p);
    expect((await column(p, amount))[0]).toBe('-₹1,300');
    expect((await p.locator('tfoot td').nth(amount).innerText()).trim()).toBe('₹14,895.25');

    await p.getByText('Columns', { exact: true }).click();
    await p.getByRole('checkbox', { name: 'Reference' }).uncheck();
    expect(await p.getByRole('columnheader', { name: 'Reference' }).count()).toBe(0);
    await p.reload();
    await ready(p);
    expect(await p.getByRole('columnheader', { name: 'Reference' }).count()).toBe(0);
    await p.getByText('(1 hidden)').waitFor();

    await p.getByRole('combobox', { name: /^Branch/ }).selectOption(h.ids.branch2);
    await p.waitForURL(/branch_id=/);
    await p.getByText('1 row', { exact: false }).first().waitFor();
    expect(await figure('Overall collected')).toContain('₹200');
    await p.getByRole('button', { name: 'Clear the filters' }).click();
    await p.waitForURL((u) => !u.search.includes('branch_id'));
    await p.locator('tbody').getByRole('link', { name: 'DUMMY Asha' }).click();
    await p.waitForURL(/\/customers\/[0-9a-f-]{36}$/);
  });

  it('keeps the heading and the total in view while the rows move', async () => {
    const p = await open(DEMO.admin.phone, '/reports/customers');
    await ready(p);
    const box = p.getByRole('region', { name: 'Customers, table' });
    await box.evaluate((e) => { const x = e as unknown as { style: { maxHeight: string }; scrollTop: number }; x.style.maxHeight = '260px'; x.scrollTop = 200; });
    const [b, head, foot] = await Promise.all([box.boundingBox(), p.locator('thead th').first().boundingBox(), p.locator('tfoot td').first().boundingBox()]);
    expect(Math.abs(head!.y - b!.y)).toBeLessThan(2);
    expect(Math.abs(foot!.y + foot!.height - (b!.y + b!.height))).toBeLessThan(18);
  });

  it('keeps the status in view on a wide table, and reads a link with one date as that day', async () => {
    const p = await open(DEMO.admin.phone, `/reports/disbursement?to=${givenOn}`);
    await ready(p);
    expect(await p.getByLabel('From', { exact: true }).inputValue()).toBe(givenOn);
    await p.goto('/reports/daily_collection');
    await ready(p);
    const box = (await p.getByRole('region', { name: 'Daily Collection, table' }).boundingBox())!;
    for (const x of ['thead th', 'tbody tr:first-child td', 'tfoot td']) {
      const cell = (await p.locator(x).last().boundingBox())!;
      expect(cell.x + cell.width, x).toBeLessThanOrEqual(box.x + box.width + 1);
    }
  });

  it('gives the PDF and the Excel file', async () => {
    const p = await open(DEMO.admin.phone, '/reports/overdue');
    await ready(p);
    for (const [name, ext] of [['PDF', 'pdf'], ['Excel', 'xlsx']] as const) {
      const [file] = await Promise.all([p.waitForEvent('download', { timeout: 40_000 }), p.getByRole('button', { name, exact: true }).click()]);
      expect(file.suggestedFilename()).toMatch(new RegExp(`^overdue_.*\\.${ext}$`));
      const bytes = readFileSync(await file.path());
      if (ext === 'pdf') expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
      else {
        const wb = new ExcelJS.Workbook();
        await wb.xlsx.load(bytes as unknown as ArrayBuffer);
        expect(wb.getWorksheet('Data')!.rowCount).toBe(3);
      }
      await p.getByText(`Downloaded ${file.suggestedFilename()}`).waitFor();
    }
  });

  it('"Send every day" is off, cannot be switched on, and says why; only on the two reports', async () => {
    const p = await open(DEMO.admin.phone, '/reports/overdue');
    await ready(p);
    const sw = p.getByRole('switch', { name: 'Send every day' });
    expect([await sw.getAttribute('aria-checked'), await sw.isDisabled()]).toEqual(['false', true]);
    await p.getByText('email sending is not set up', { exact: false }).waitFor();
    await p.goto('/reports/savings');
    await ready(p);
    expect(await p.getByRole('switch').count()).toBe(0);
  });

  it('a wide report on a phone: cards, the total above the menu, order, and the empty and error pages', async () => {
    const p = await open(DEMO.admin.phone, '/reports/daily_collection', 375);
    await ready(p);
    await p.getByLabel('Sort by').selectOption('amount');
    await ready(p);
    await p.getByRole('button', { name: /Biggest first/ }).waitFor();
    await p.getByRole('main').getByRole('listitem').filter({ hasText: 'DUMMY Banu' }).or(p.getByRole('main').getByRole('listitem').filter({ hasText: 'DUMMY Asha' })).first().scrollIntoViewIfNeeded();
    const [bar, menu] = await Promise.all([p.locator('details').filter({ hasText: 'Total' }).boundingBox(), p.getByRole('navigation', { name: 'Most used pages' }).boundingBox()]);
    expect(bar!.y + bar!.height).toBeLessThanOrEqual(menu!.y);
    await p.locator('summary').filter({ hasText: 'Total' }).click();
    await p.waitForTimeout(100);
    if (process.env.SCREENSHOTS) await p.screenshot({ path: `${process.env.SCREENSHOTS}/report-phone-total.png` });
    await noSideScroll(p, 'phone total');
    await p.goto('/reports/daily_collection?from=2025-01-01&to=2025-01-02');
    await p.getByText('Nothing to show').waitFor();
    await shot(p, 'report-empty-phone');
    await p.goto('/reports/daily_collection?from=2025-01-01&to=2026-12-31');
    await p.getByRole('button', { name: 'Try again' }).waitFor();
    await noSideScroll(p, 'error');
  });

  it('shows more than 100 rows in parts, with the total of all', async () => {
    // 120 more customers straight in the database. DUMMY.
    await ownerQuery(h, `INSERT INTO customers (customer_code, organization_id, branch_id, full_name, date_of_birth, primary_mobile, created_by, status) SELECT 'DUMMY-' || n, $1, $2, 'DUMMY Many ' || n, '1990-01-01', '82' || lpad(n::text, 8, '0'), $3, 'active' FROM generate_series(1, 120) n`, [h.ids.organizationId, h.ids.branch1, h.ids.agentA]);
    const p = await open(DEMO.admin.phone, '/reports/customers');
    await ready(p);
    expect(await p.locator('tbody tr').count()).toBe(100);
    const total = await p.locator('tfoot').innerText();
    await p.getByRole('button', { name: 'Show more' }).click();
    await p.getByRole('button', { name: 'Show more' }).waitFor({ state: 'detached' });
    const n = await p.locator('tbody tr').count();
    expect(n).toBeGreaterThan(120);
    expect(new Set(await p.locator('tbody tr').allInnerTexts()).size).toBe(n);
    expect(await p.locator('tfoot').innerText()).toBe(total);
    expect(data.loans).toHaveLength(5);
  });
});
