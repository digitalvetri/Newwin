/** Phase 2 of NEWWIN_FINAL on the real screens: C-09, C-10, C-12, C-13, C-16, C-18 (center box). DUMMY data only. */
import { dateWords } from '@newwin/contracts';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DEMO, ownerQuery, startHarness, type Harness } from './harness';
import { shot, shotBoth, startScreens, type Page, type Screens } from './screens';

/** A day in India, counted from today. */
const ist = (days: number) => new Date(Date.now() + 330 * 60_000 + days * 86_400_000).toISOString().slice(0, 10);
/** In the month that is open. */
const festival = `${ist(0).slice(0, 7)}-28`;
let h: Harness;
let ui: Screens;
let last: Page | undefined;
let scan: NodeJS.Timeout;
const faults: string[] = [];
/** A page whose faults (console or crash) count. */
const open = async (who: string, path: string, width = 1280) => {
  const p = await ui.open(who, path, width);
  last = p;
  p.on('pageerror', (e) => faults.push(`${path}: ${String(e)}`));
  return p;
};
const save = (p: Page, name = 'Save') => p.getByRole('button', { name, exact: true }).click();
/** A small picture made in the browser. */
const picture = async (p: Page) => {
  const b64 = (await p.evaluate("(() => { const c = document.createElement('canvas'); c.width = 900; c.height = 600; const g = c.getContext('2d'); g.fillStyle = '#8A6516'; g.fillRect(0,0,900,600); g.fillStyle = '#F3E3C0'; g.beginPath(); g.arc(450,300,180,0,7); g.fill(); return c.toDataURL('image/jpeg').split(',')[1]; })()")) as string;
  return { name: 'photo.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(b64, 'base64') };
};

beforeAll(async () => {
  h = await startHarness('api_screens_base');
  ui = await startScreens(h);
  // The worker checks uploads for viruses; it does not run in this test.
  scan = setInterval(() => void ownerQuery(h, "UPDATE files SET scan_status = 'clean' WHERE scan_status = 'pending'").catch(() => undefined), 300);
}, 180_000);
afterAll(async () => {
  clearInterval(scan);
  await ui?.close();
  await h?.close();
});

afterEach(async ({ task }) => {
  if (task.result?.state === 'fail' && last) await shot(last, `FAILED-${task.name.slice(0, 4)}`);
});

describe('Settings', () => {
  it('C-10: company details are refused with plain words, saved, and stay after a reload', async () => {
    const p = await open(DEMO.admin.phone, '/settings/company');
    await p.getByRole('button', { name: 'Edit' }).click();
    await save(p);
    await p.getByText('Fill in the registered address').first().waitFor();
    const fill = (l: string, v: string) => p.getByLabel(l, { exact: false }).first().fill(v);
    await fill('Legal name', 'DUMMY NEWWIN TEST COMPANY');
    await p.getByLabel(/^Entity type/).selectOption('trust');
    await fill('Registered address', 'DUMMY 1 Test Street, Coimbatore');
    await p.getByLabel(/^Phone/).fill('0422 1234567');
    await fill('Grievance officer', 'DUMMY Officer');
    await p.getByLabel(/^Grievance phone/).fill('9000000099');
    await p.getByLabel(/^Company PAN/).fill('ABC');
    await p.getByLabel(/^TN licence valid till/).fill(ist(20));
    await p.getByLabel('Logo', { exact: true }).setInputFiles(await picture(p));
    await p.getByRole('button', { name: 'Remove' }).waitFor();
    await save(p);
    await p.getByText('A PAN has 5 letters').first().waitFor();
    await shotBoth(p, 'C-10-company-edit');
    await p.getByLabel(/^Company PAN/).fill('');
    await save(p);
    await p.getByText('DUMMY NEWWIN TEST COMPANY').waitFor();
    await p.reload();
    await p.getByText('DUMMY NEWWIN TEST COMPANY').waitFor();
    await p.getByText(/20 days left/).waitFor();
    await p.getByRole('img', { name: 'Logo' }).waitFor();
    await shotBoth(p, 'C-10-company-saved');
  });

  it('C-09: a branch made in Settings can be chosen at once; closing and names in use', async () => {
    const p = await open(DEMO.admin.phone, '/settings/branches');
    await p.getByRole('button', { name: '+ New branch' }).click();
    await p.getByLabel(/^Branch name/).fill('DUMMY Gandhipuram');
    await p.getByLabel(/^Short code/).fill('gnp');
    await shotBoth(p, 'C-09-new-branch');
    await save(p, 'Add branch');
    await p.getByRole('link', { name: 'DUMMY Gandhipuram' }).waitFor();
    await p.getByRole('button', { name: '+ New branch' }).click();
    await p.getByLabel(/^Branch name/).fill('dummy gandhipuram');
    await p.getByLabel(/^Short code/).fill('GN2');
    await save(p, 'Add branch');
    await p.getByRole('dialog').getByRole('alert').first().waitFor();
    await p.keyboard.press('Escape');
    const m = await open(DEMO.manager.phone, '/sales/new/group');
    await expect.poll(() => m.locator('option', { hasText: 'DUMMY Gandhipuram' }).count()).toBeGreaterThan(0);
  });

  it('C-12: a new role from ticks, a new user with it, and the page they may not open', async () => {
    const p = await open(DEMO.admin.phone, '/settings/roles');
    await p.getByRole('button', { name: '+ New role' }).click();
    await p.getByLabel(/^Role name/).fill('DUMMY Cashier');
    await p.getByLabel('Collection: add or edit').check();
    await expect.poll(() => p.getByLabel('Collection: see').isChecked()).toBe(true);
    await shotBoth(p, 'C-12-role');
    await save(p, 'Add role');
    await p.getByRole('cell', { name: 'DUMMY Cashier', exact: true }).waitFor();
    await p.goto('/settings/users');
    await p.getByRole('button', { name: '+ New user' }).click();
    await p.getByLabel(/^Name/).fill('DUMMY Cashier One');
    await p.getByLabel(/^Phone number/).fill('9000000055');
    await p.getByRole('dialog').getByLabel(/^Role/).selectOption({ label: 'DUMMY Cashier' });
    await shotBoth(p, 'C-12-new-user');
    await save(p, 'Add user');
    await p.getByText('Give this one-time code to DUMMY Cashier One').waitFor();
    const code = await p.locator('p.font-mono').innerText();
    await save(p, 'I have given it');
    await p.getByRole('link', { name: 'DUMMY Cashier One', exact: true }).waitFor();

    const q = await p.context().browser()!.newContext({ baseURL: new URL(p.url()).origin });
    const n = await q.newPage();
    n.setDefaultTimeout(6_000);
    last = n;
    await n.goto(`/reset-password?token=${encodeURIComponent(code)}`);
    await n.getByLabel(/^New password/).fill('green mango tree 81');
    await n.getByRole('button', { name: /password/i }).last().click();
    await n.getByText(/sign in/i).first().waitFor();
    await n.goto('/login');
    await n.getByLabel(/^Mobile/).fill('9000000055');
    await n.getByLabel(/^Password/).fill('green mango tree 81');
    await n.getByRole('button', { name: 'Sign in' }).click();
    // No Dashboard: the first page is Collection, with the check in bar on it.
    await n.waitForURL('**/collection');
    await n.getByRole('button', { name: 'Check in' }).waitFor();
    const menu = await n.getByRole('navigation', { name: 'Main' }).innerText();
    expect(menu).toContain('Collection');
    for (const no of ['Settings', 'Sales', 'Expenses', 'Dashboard']) expect(menu).not.toContain(no);
    await n.goto('/expenses');
    await n.getByText('Page not found').waitFor();
    await shot(n, 'C-12-own-role');
    await q.close();
  });

  it('C-12: stopping a login asks who takes over the work', async () => {
    const p = await open(DEMO.admin.phone, `/settings/users/${h.ids.agentB}`);
    await p.getByRole('button', { name: 'Stop login' }).click();
    await p.getByLabel(/^Reason/).fill('DUMMY left the company');
    const box = p.getByRole('dialog');
    await box.getByRole('button', { name: 'Stop login' }).click();
    await box.getByRole('alert').first().waitFor();
    await shotBoth(p, 'C-12-stop-login');
    await box.getByLabel(/^Who takes over/).selectOption({ label: DEMO.agentA.name });
    await box.getByRole('button', { name: 'Stop login' }).click();
    await p.getByRole('button', { name: 'Start login again' }).waitFor();
    const left = await ownerQuery(h, 'SELECT count(*)::int AS n FROM agent_assignments WHERE agent_id = $1 AND effective_to IS NULL', [h.ids.agentB]);
    expect(left[0]!.n).toBe(0);
  });
});

describe('Everyone', () => {
  it('C-13, C-31: check in, check out, own month; then the Admin sees and corrects the day', async () => {
    const p = await open(DEMO.agentA.phone, '/', 375);
    await p.context().grantPermissions(['geolocation']);
    await p.context().setGeolocation({ latitude: 11.0168, longitude: 76.9558, accuracy: 12 });
    await p.getByRole('button', { name: 'Check in' }).click();
    await p.getByRole('button', { name: 'Check out' }).waitFor();
    await p.getByText(/Working since/).waitFor();
    await shotBoth(p, 'C-31-working');
    await p.getByRole('button', { name: 'Check out' }).click();
    await p.getByText(/^Today/).first().waitFor();
    await shotBoth(p, 'C-31-day-over');
    const row = (await ownerQuery(h, 'SELECT check_in_lat::text AS lat FROM attendance_days WHERE user_id = $1', [h.ids.agentA]))[0];
    expect(row?.lat).toContain('11.0168');

    const a = await open(DEMO.admin.phone, '/attendance');
    await a.getByRole('button', { name: 'Office times and holidays' }).click();
    await a.getByLabel(/^Office starts at/).fill('09:30');
    await a.getByLabel(/^Minutes allowed late/).fill('10');
    await a.getByLabel(/^Hours for a full day/).fill('8');
    await a.getByLabel(/^Hours for a half day/).fill('4');
    await a.getByLabel('Sunday').check();
    await save(a, 'Save times');
    await a.getByRole('status').getByText('Saved').or(a.getByText('Saved', { exact: true })).first().waitFor();
    await a.getByLabel('Date', { exact: true }).fill(festival);
    await a.getByLabel('Name', { exact: true }).fill('DUMMY Festival');
    await save(a, 'Add');
    await a.getByText(`${dateWords(festival)}, DUMMY Festival`).waitFor();
    await shotBoth(a, 'C-13-office-times');
    await a.keyboard.press('Escape');
    await a.getByText(new RegExp(`Holidays: ${dateWords(festival)}`)).waitFor();
    await a.getByRole('button', { name: new RegExp(`${DEMO.agentA.name}, ${dateWords(ist(0))}`) }).last().click();
    await a.getByLabel(/^Check in/).fill('00:01');
    await a.getByLabel(/^Check out/).fill('00:02');
    await a.getByLabel(/^Count the day as/).selectOption('half_day');
    await a.getByLabel(/^Reason/).fill('DUMMY forgot to check out');
    await shotBoth(a, 'C-13-correct-day');
    await save(a);
    await a.getByRole('dialog').waitFor({ state: 'detached' });
    await shotBoth(a, 'C-13-month');
  });

  it('C-16: photo with move and zoom, own details, and the photo shows in the header', async () => {
    const p = await open(DEMO.manager.phone, '/profile');
    await p.getByRole('button', { name: 'Change photo' }).click();
    await p.getByLabel('Choose a file').setInputFiles(await picture(p));
    await p.getByRole('slider').fill('1.8');
    await shotBoth(p, 'C-16-crop');
    await save(p, 'Save photo');
    await expect.poll(() => p.locator('header img').count(), { timeout: 15_000 }).toBe(1);
    await p.getByRole('button', { name: 'Edit', exact: true }).click();
    await p.getByLabel(/^Email/).fill('not an email');
    await save(p);
    await p.getByText(/email/i).nth(1).waitFor();
    await p.getByLabel(/^Email/).fill('dummy.manager@example.test');
    await p.getByLabel(/^Emergency contact name/).fill('DUMMY Relative');
    await p.getByLabel(/^Emergency contact phone/).fill('9000000098');
    await save(p);
    await p.getByText('Saved.').waitFor();
    await p.reload();
    await p.getByText('dummy.manager@example.test').waitFor();
    await shotBoth(p, 'C-16-profile');
  });

  it('C-09, C-18: a center made in the middle of a sale is chosen at once and nothing typed is lost', async () => {
    const p = await open(DEMO.manager.phone, '/sales/new/group', 375);
    await p.context().grantPermissions(['geolocation']);
    await p.context().setGeolocation({ latitude: 11.0301, longitude: 76.9702, accuracy: 80 });
    await p.getByRole('textbox', { name: /^Group name/ }).fill('DUMMY Malligai');
    await p.getByRole('combobox', { name: /^Branch/ }).selectOption({ label: 'DUMMY Branch Coimbatore' });
    await p.getByRole('combobox', { name: /^Center/ }).selectOption('+');
    const box = p.getByRole('dialog');
    await box.getByLabel(/^Center name/).fill('DUMMY New Center');
    await box.getByLabel(/^Meeting date/).fill('2027-01-04');
    await box.getByText('Meets every Monday').waitFor();
    await box.getByLabel(/^Meeting time/).fill('10:30');
    await box.getByRole('button', { name: 'Pin this place' }).click();
    await box.getByText(/may be off by 80 m/).waitFor();
    await p.context().setGeolocation({ latitude: 11.0302, longitude: 76.9703, accuracy: 9 });
    await box.getByRole('button', { name: 'Try again here' }).click();
    await box.getByText('11.030200, 76.970300').waitFor();
    await box.getByLabel(/^Field Executive/).selectOption({ label: DEMO.agentA.name });
    await shotBoth(p, 'C-18-new-center');
    await box.getByRole('button', { name: 'Add center' }).click();
    await box.waitFor({ state: 'detached' });
    await expect.poll(() => p.getByRole('combobox', { name: /^Center/ }).locator('option:checked').innerText()).toMatch(/^DUMMY New Center, 0 groups/);
    expect(await p.getByRole('textbox', { name: /^Group name/ }).inputValue()).toBe('DUMMY Malligai');
    const a = await open(DEMO.admin.phone, `/settings/branches/${h.ids.branch1}`);
    await a.getByText('DUMMY New Center').waitFor();
    await shotBoth(a, 'C-09-branch');
  });

  it('old addresses lead to the new pages, and no page crashed', async () => {
    const p = await open(DEMO.admin.phone, '/agents');
    await p.waitForURL('**/settings/users');
    for (const old of ['/agents/assignments', '/settings/system', '/settings/organization']) {
      await p.goto(old);
      await p.waitForURL('**/settings/company');
    }
    expect(faults).toEqual([]);
  });
});
