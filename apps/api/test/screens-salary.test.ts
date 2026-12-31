/** C-31 on the real screens: salary, advance, a missing check out, Mark as paid, and the own pay slip. DUMMY people. */
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DEMO, ownerQuery, startHarness, startPdfService, type Harness } from './harness';
import { shot, shotBoth, startScreens, type Page, type Screens } from './screens';

let h: Harness;
let ui: Screens;
let pdf: Awaited<ReturnType<typeof startPdfService>>;
const errors: string[] = [];
let now: Page | null = null;
const watch = (p: Page) => { now = p; p.on('pageerror', (e) => errors.push(e.message)); p.on('console', (m) => { if (m.type() === 'error' && !/status of 4(04|09|22)/.test(m.text())) errors.push(m.text()); }); return p; };
/** Phone, tablet and desktop: nothing may stick out at the side. */
async function three(p: Page, name: string) {
  await shotBoth(p, name);
  const was = p.viewportSize()!;
  for (const width of [375, 768, 1440]) {
    await p.setViewportSize({ width, height: 900 });
    await p.waitForTimeout(120);
    expect(await p.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth'), `${name} at ${width}`).toBeLessThanOrEqual(1);
    if (width === 768) await shot(p, `${name}-tablet`);
  }
  await p.setViewportSize(was);
}

beforeAll(async () => {
  pdf = await startPdfService();
  h = await startHarness('api_screens_salary', { pdf: { url: pdf.url, timeoutMs: 30000 } });
  await ownerQuery(h, "UPDATE users SET joining_date = '2026-01-01'");
  await ownerQuery(h, "UPDATE organizations SET display_name = 'DUMMY Microfinance', legal_name = 'DUMMY Microfinance Trust', registered_address = 'DUMMY 1 Test Street, Coimbatore 641001', filled_in_at = now()");
  await ownerQuery(h, "INSERT INTO attendance_rules (valid_from, office_start, late_minutes, full_day_hours, half_day_hours, weekly_off, set_by) VALUES ('2026-10-01','09:30',15,8,4,'{0}',$1)", [h.ids.adminId]);
  await ownerQuery(h, `INSERT INTO attendance_days (user_id, work_date, check_in_at, check_out_at)
    SELECT u.id, d::date, (d::date + time '04:00') AT TIME ZONE 'UTC', (d::date + time '12:30') AT TIME ZONE 'UTC' FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id AND r.base_role <> 'ADMIN',
           generate_series('2026-11-01'::date, '2026-11-30'::date, '1 day') d WHERE extract(dow FROM d) <> 0`);
  // Executive A: one day absent, one half day, and one check out forgotten.
  await ownerQuery(h, "DELETE FROM attendance_days WHERE user_id = $1 AND work_date = '2026-11-12'", [h.ids.agentA]);
  await ownerQuery(h, "UPDATE attendance_days SET check_out_at = check_in_at + interval '5 hours' WHERE user_id = $1 AND work_date = '2026-11-17'", [h.ids.agentA]);
  await ownerQuery(h, "UPDATE attendance_days SET check_out_at = NULL WHERE user_id = $1 AND work_date = '2026-11-05'", [h.ids.agentA]);
  ui = await startScreens(h);
}, 180_000);
afterEach(async (t) => { if (t.task.result?.state === 'fail' && now) await shot(now, `FAILED-${t.task.name.slice(0, 30)}`); });
afterAll(async () => { await ui?.close(); await h?.close(); await pdf?.close(); });

describe('C-31', () => {
  it('sets a salary and an advance, checks a day, pays the month, and opens the pay slip', async () => {
    const p = watch(await ui.open(DEMO.admin.phone, `/settings/users/${h.ids.agentA}`));
    await p.getByRole('button', { name: 'Salary' }).click();
    const box = p.getByRole('dialog');
    await box.getByRole('button', { name: 'Set salary' }).click();
    await box.getByLabel(/^From month/).fill('2026-11');
    await box.getByRole('button', { name: 'Save salary' }).click();
    await box.getByRole('alert').first().waitFor();
    await box.getByRole('textbox', { name: /^Monthly salary/ }).fill('18,250');
    await box.getByRole('textbox', { name: /^Allowances/ }).fill('1000');
    await box.getByRole('checkbox', { name: 'Provident fund (PF)' }).check();
    await box.getByRole('textbox', { name: /Provident fund/ }).fill('250');
    await three(p, 'C-31-set-salary');
    await box.getByRole('button', { name: 'Save salary' }).click();
    await box.getByText('₹18,250 a month').waitFor();
    await box.getByRole('button', { name: 'Add advance' }).click();
    await box.getByLabel(/^Given on/).fill('2026-11-20');
    await box.getByRole('textbox', { name: /^Amount/ }).fill('2000');
    await box.getByRole('combobox', { name: /^Given by/ }).selectOption('cash');
    await box.getByRole('button', { name: 'Save advance' }).click();
    await box.getByText('Advances, ₹2,000 open').waitFor();
    await three(p, 'C-31-person');
    await p.keyboard.press('Escape');
    await three(p, 'C-31-people');

    await p.goto('/salary?month=2026-11');
    await p.getByText('No salary set for').waitFor();
    expect(await p.getByRole('button', { name: 'Mark as paid' }).isDisabled()).toBe(true);
    await three(p, 'C-31-month-to-check');
    await p.getByRole('link', { name: /^Check 5/ }).first().click();
    await p.getByRole('button', { name: /DUMMY Executive A, 5 Nov 2026/ }).click();
    await p.getByRole('combobox', { name: 'Count the day as' }).selectOption('present');
    await p.getByRole('textbox', { name: /^Reason/ }).fill('DUMMY forgot to check out');
    await p.getByRole('button', { name: 'Save', exact: true }).click();
    await p.getByRole('dialog').waitFor({ state: 'detached' });

    await p.goto('/salary?month=2026-11');
    // 5 Sundays + 23 full days + half a day = 28.5 of 30: 17,337.50 -> 17,338 + 1,000 - 250 - 2,000.
    await p.getByText('₹16,088').first().waitFor();
    await three(p, 'C-31-month');
    await p.getByRole('button', { name: 'Change DUMMY Executive A' }).click();
    await shotBoth(p, 'C-31-change');
    await p.keyboard.press('Escape');
    await p.getByRole('button', { name: 'Mark as paid' }).click();
    await p.getByRole('dialog').getByRole('combobox', { name: /^Paid by/ }).selectOption('bank');
    await p.getByRole('dialog').getByRole('combobox', { name: /^Branch/ }).selectOption({ index: 1 });
    await shotBoth(p, 'C-31-pay');
    await p.getByRole('dialog').getByRole('button', { name: 'Mark as paid' }).click();
    await p.getByText('Paid and locked').waitFor();
    await three(p, 'C-31-paid');
    const [slip] = await Promise.all([p.waitForResponse((r) => r.url().endsWith('/pdf')), p.getByRole('button', { name: 'Pay slip of DUMMY Executive A' }).click()]);
    expect(slip.status()).toBe(200);
    await p.goto('/expenses');
    await p.getByText(/Salary of November 2026: DUMMY Executive A/).first().waitFor();
    expect(await p.getByRole('button', { name: 'Correct', exact: true }).count()).toBe(0);
    await p.context().close();
    expect(errors).toEqual([]);
  }, 120_000);

  it('Executive A has the pay slip in Profile; the menu shows no Salary', async () => {
    const p = watch(await ui.open(DEMO.agentA.phone, '/profile', 375));
    await p.getByRole('heading', { name: 'Pay slips' }).waitFor();
    expect(await p.getByRole('link', { name: 'Salary' }).count()).toBe(0);
    await three(p, 'C-31-profile');
    const [res] = await Promise.all([p.waitForResponse((r) => r.url().endsWith('/pdf')), p.getByRole('button', { name: 'Open the pay slip of Nov 2026' }).first().click()]);
    expect(res.headers()['content-type']).toBe('application/pdf');
    const id = (await ownerQuery(h, 'SELECT id FROM salary_lines'))[0].id;
    const bytes = await (await p.context().request.get(`${new URL(p.url()).origin}/api/v1/salary/slips/${id}/pdf`)).body();
    const dir = mkdtempSync(join(tmpdir(), 'newwin-slip-'));
    writeFileSync(join(dir, 'slip.pdf'), bytes);
    execFileSync('pdftoppm', ['-r', '80', '-png', '-singlefile', join(dir, 'slip.pdf'), join(dir, 'slip')]);
    if (process.env.SCREENSHOTS) copyFileSync(join(dir, 'slip.png'), join(process.env.SCREENSHOTS, 'C-31-pay-slip.png'));
    rmSync(dir, { recursive: true });
    await p.goto('/salary');
    expect(await p.locator('body').innerText()).not.toContain('Prepare salaries');
    await p.context().close();
    expect(errors).toEqual([]);
  }, 60_000);
});
