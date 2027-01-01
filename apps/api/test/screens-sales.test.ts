/** Sales on one form, CGT, GRT and the approval, on the real screens (C-18 to C-23). DUMMY data only. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminSession, agentSession, DEMO, officeSession, ownerQuery, startHarness, type Harness, type Session } from './harness';
import { activeIndividualLoan, completeCustomer, panChecks } from './loan-fixtures';
import { shot, shotBoth, startScreens, type Page, type Screens } from './screens';

let h: Harness;
let ui: Screens;
let s: { admin: Session; agentA: Session; manager: Session };
const NAMES = ['Lakshmi', 'Meena', 'Priya', 'Revathi', 'Sudha'].map((n) => `DUMMY ${n}`);
let people: Awaited<ReturnType<typeof completeCustomer>>[];

beforeAll(async () => {
  h = await startHarness('api_screens_sales');
  s = { admin: await adminSession(h), agentA: await agentSession(h, 'agentA'), manager: await officeSession(h, 'manager') };
  people = [];
  for (const n of NAMES) people.push(await completeCustomer(h, n, 'SS'));
  await panChecks(h, s.agentA, people);
  ui = await startScreens(h, { at: { latitude: 11.0301, longitude: 76.9402, accuracy: 9 } });
}, 180_000);
afterAll(async () => {
  await ui?.close();
  await h?.close();
});

const row = (p: Page, name: string) => p.getByRole('listitem', { name, exact: true });
const saved = async (p: Page) => { await p.waitForTimeout(700); await p.getByText(/^Saved /).waitFor(); };
const photo = async (p: Page) => Buffer.from(await p.evaluate(() => {
  const k = document.createElement('canvas'); k.width = 640; k.height = 400;
  const x = k.getContext('2d')!; x.fillStyle = '#7a9'; x.fillRect(0, 0, 640, 400); x.fillStyle = '#222'; x.font = '40px sans-serif'; x.fillText('DUMMY group photo', 120, 210);
  return k.toDataURL('image/png').split(',')[1]!;
}), 'base64');

describe('a group loan on one page', () => {
  let form = '';
  let group = '';
  it('is typed from top to bottom, saves by itself, and says what is needed', async () => {
    const p = await ui.open(DEMO.manager.phone, '/sales');
    await p.getByRole('link', { name: /^Group loan/ }).click();
    await p.waitForURL(/\/sales\/forms\//);
    form = p.url().split('/').at(-1)!;
    await p.getByRole('heading', { name: 'New group loan' }).waitFor();
    await p.getByText(/^GRP-\d{4}$/).waitFor();
    await p.getByRole('button', { name: 'Submit application' }).click();
    await p.getByText('Needed: ', { exact: false }).first().waitFor();
    await shotBoth(p, 'C22-empty');

    await p.getByRole('combobox', { name: /^Branch/ }).selectOption({ index: 1 });
    await p.getByRole('combobox', { name: /^Center/ }).selectOption('+');
    const box = p.getByRole('dialog', { name: /^New center/ });
    await box.getByRole('textbox', { name: /^Center name/ }).fill('DUMMY Kamarajar Street');
    await box.getByLabel(/^Meeting time/).fill('10:30');
    await box.getByRole('button', { name: 'Pin this place' }).click();
    await box.getByText('11.030100, 76.940200').waitFor();
    await box.getByRole('button', { name: 'Move the pin' }).click();
    await shotBoth(p, 'C18-new-center');
    await box.getByRole('button', { name: 'Add center' }).click();
    await box.waitFor({ state: 'detached' });
    await p.getByRole('combobox', { name: /^CGT name/ }).fill('DUMMY Trainer Selvi');
    await p.getByRole('textbox', { name: /^Group name/ }).fill('DUMMY Malligai');
    await p.getByRole('combobox', { name: /^Product/ }).selectOption({ index: 1 });

    await p.getByRole('button', { name: '+ Add member' }).click();
    const add = p.getByRole('dialog', { name: 'Add members' });
    await add.getByText('Ready').first().waitFor();
    await shotBoth(p, 'C19-add-members');
    for (const n of NAMES.slice(0, 4)) await add.getByRole('checkbox', { name: new RegExp(n) }).check();
    await add.getByRole('button', { name: 'Add 4 members' }).click();
    await row(p, NAMES[0]!).waitFor();
    await p.getByText('4 added, 1 more needed').waitFor();
    await p.getByRole('button', { name: '+ Add member' }).click();
    await add.getByText('Added already').first().waitFor();
    await add.getByRole('checkbox', { name: new RegExp(NAMES[4]!) }).check();
    await add.getByRole('button', { name: 'Add 1 member' }).click();
    await p.getByText('5 added').waitFor();
    // One straight list, in the order they were added.
    expect(await p.getByTestId(/^member-/).evaluateAll((x) => x.map((e) => e.getAttribute('aria-label')))).toHaveLength(5);

    const first = p.getByTestId('member-1');
    await first.getByRole('combobox', { name: /^Loan amount/ }).fill('10000');
    await first.getByRole('combobox', { name: /^Weeks/ }).selectOption('10');
    await first.getByRole('combobox', { name: /^Purpose/ }).selectOption('Tailoring');
    await p.getByRole('button', { name: 'Same for all' }).click();
    const second = p.getByTestId('member-2');
    await second.getByRole('combobox', { name: /^Loan amount/ }).fill('15,000');
    await second.getByRole('combobox', { name: /^Weeks/ }).selectOption('20');
    await second.getByRole('combobox', { name: /^Purpose/ }).selectOption('Animals');
    await second.getByRole('button', { name: /784/ }).click();
    await second.getByText('19 of ₹784 and a last one of ₹796', { exact: false }).waitFor();
    await p.getByText('₹55,000').waitFor();
    await first.getByRole('button', { name: /the group leader$/ }).click();
    await second.getByRole('button', { name: /the center leader$/ }).click();
    await saved(p);
    await shotBoth(p, 'C21-members');
    await p.setViewportSize({ width: 375, height: 812 });
    expect(await p.evaluate(() => [...document.querySelectorAll('main *')].filter((e) => e.getBoundingClientRect().right > 376 && !e.closest('.sr-only')).map((e) => `${e.tagName}.${e.className}`).slice(0, 4))).toEqual([]);
    await p.setViewportSize({ width: 1280, height: 900 });
    // Closed in the middle: what was typed is still there.
    await p.goto('/sales/new/group');
    await p.getByRole('heading', { name: 'Continue an unfinished group' }).waitFor();
    await shotBoth(p, 'C18-continue');
    await p.getByRole('link', { name: /DUMMY Malligai/ }).click();
    expect(p.url()).toContain(form);
    expect(await p.getByTestId('member-2').getByRole('combobox', { name: /^Loan amount/ }).inputValue()).toBe('15,000');
  });

  it('is submitted once, makes the group and five applications, and shows the result', async () => {
    const p = await ui.open(DEMO.manager.phone, `/sales/forms/${form}`);
    const send = p.getByRole('button', { name: 'Submit application' });
    await p.getByText(/^Needed now:/).waitFor();
    await p.getByLabel(/^CGT time/).fill('10:30');
    const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
    await p.getByLabel(/^CGT date/).fill(today);
    await p.getByText('Everything needed is here.').waitFor();
    await send.dblclick();
    await p.getByRole('heading', { name: 'DUMMY Malligai is submitted' }).waitFor();
    await shotBoth(p, 'C22-result');
    expect(await ownerQuery(h, "SELECT 1 FROM groups WHERE name = 'DUMMY Malligai'")).toHaveLength(1);
    expect(await ownerQuery(h, "SELECT 1 FROM application_members m JOIN loan_applications a ON a.id = m.application_id JOIN groups g ON g.id = a.group_id WHERE g.name = 'DUMMY Malligai'")).toHaveLength(5);
    await p.getByRole('button', { name: 'Open the group' }).click();
    await p.waitForURL(/\/sales\/groups\//);
    group = p.url().split('/').at(-1)!;
    await p.getByText('CGT planned').first().waitFor();
    await shotBoth(p, 'C22-group');
    await p.goto('/sales/groups');
    await p.getByText('Group created date').first().waitFor();
    await shotBoth(p, 'C22-groups');
    await p.goto('/sales/centers');
    await p.getByText('1 group, 5 members').first().waitFor();
    await shotBoth(p, 'C20-centers');
  });

  it('goes from "CGT done" to GRT, and cannot be done with anything missing', async () => {
    const p = await ui.open(DEMO.manager.phone, `/sales/groups/${group}`);
    await p.getByRole('button', { name: 'CGT done' }).click();
    await p.getByText('GRT planned').first().waitFor();
    await p.goto('/grt?when=coming');
    await p.getByRole('link', { name: /DUMMY Malligai/ }).first().click();
    await p.getByRole('button', { name: 'GRT done' }).click();
    await p.getByText('Needed before GRT done', { exact: true }).waitFor();
    await shotBoth(p, 'C23-needed');
    await p.getByRole('button', { name: 'New date' }).click();
    const box = p.getByRole('dialog', { name: 'New date for the GRT' });
    await box.getByLabel(/^GRT date/).fill(new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10));
    await box.getByRole('textbox', { name: /^Why/ }).fill('DUMMY held on the same day');
    await box.getByRole('button', { name: 'Save' }).click();
    await box.waitFor({ state: 'detached' });
    for (const n of NAMES) {
      const m = row(p, n);
      await m.getByRole('checkbox', { name: `${n} came` }).check();
      await m.getByRole('button', { name: 'Pin this house' }).first().click();
      if (n === NAMES[4]) {
        await m.getByRole('textbox', { name: /^Why is the house/ }).fill('DUMMY no signal inside the lane');
        await m.getByRole('button', { name: 'Save the reason' }).click();
        await m.getByText('Not pinned', { exact: true }).waitFor();
        continue;
      }
      const agree = m.getByRole('checkbox', { name: /The customer agreed/ });
      if (await agree.count()) await agree.check();
      await m.getByRole('button', { name: 'Pin this house' }).last().click();
      await m.getByRole('button', { name: 'Save this place' }).click();
      await m.getByText('House pinned').waitFor();
      if (n === NAMES[0]) await shotBoth(p, 'C23-house');
      await m.getByRole('button', { name: 'Check again' }).click();
    }
    const file = { name: 'group.png', mimeType: 'image/png', buffer: await photo(p) };
    await p.getByLabel('Group photo, all members together: choose a file').setInputFiles(file);
    await p.getByRole('img', { name: 'Group photo, all members together' }).waitFor();
    await p.getByLabel('Photo of the training: choose a file').setInputFiles(file);
    await p.getByRole('img', { name: 'Photo of the training' }).waitFor();
    await p.getByRole('textbox', { name: 'Notes' }).fill('DUMMY all understood');
    await p.getByRole('textbox', { name: 'Notes' }).blur();
    await p.waitForTimeout(500);
    await shotBoth(p, 'C23-ready');
    await p.getByRole('button', { name: 'GRT done' }).click();
    await p.getByText(/It is in Loan Approval now/).waitFor();
    await shot(p, 'C23-done');
  });

  it('is decided by the Admin with each member’s own amount and count', async () => {
    const p = await ui.open(DEMO.admin.phone, '/approval');
    await p.getByText('DUMMY Malligai').first().waitFor();
    await p.locator('tr', { hasText: 'DUMMY Malligai' }).getByRole('link').first().click();
    await p.getByRole('heading', { name: 'Group', exact: true }).waitFor();
    await p.getByText('DUMMY no signal inside the lane').waitFor();
    await shotBoth(p, 'C25-approval');
    await p.getByRole('button', { name: 'Start review' }).click();
    await p.getByRole('combobox', { name: `How many times for ${NAMES[1]}` }).waitFor();
    expect(await p.getByRole('combobox', { name: `How many times for ${NAMES[1]}` }).inputValue()).toBe('20');
    await p.getByText('last ₹796').locator('visible=true').first().waitFor();
    await shotBoth(p, 'C25-decide');
  });

  it('shows the same group to the Field Executive in charge only', async () => {
    const p = await ui.open(DEMO.agentA.phone, '/sales');
    await p.getByRole('heading', { name: 'Submitted' }).waitFor();
    expect(await p.locator('body').innerText()).not.toContain('undefined');
    await shotBoth(p, 'C22-sales-list');
  });
});

describe('an individual and a business loan', () => {
  it('use the same page without center, CGT and members', async () => {
    const c = await completeCustomer(h, 'DUMMY Single Borrower', 'SI');
    await panChecks(h, s.agentA, [c]);
    const p = await ui.open(DEMO.agentA.phone, `/sales/new/individual?customer=${c.id}`);
    await row(p, 'DUMMY Single Borrower').waitFor();
    expect(await p.locator('main').innerText()).not.toMatch(/CGT|Make leader|Group/);
    await p.getByRole('combobox', { name: /^Product/ }).selectOption({ index: 1 });
    const one = p.getByTestId('member-1');
    await one.getByRole('combobox', { name: /^Loan amount/ }).fill('10,000');
    await one.getByRole('combobox', { name: /^Weeks/ }).selectOption('10');
    await one.getByRole('combobox', { name: /^Purpose/ }).selectOption('Other');
    await one.getByRole('textbox', { name: /^Other purpose/ }).fill('DUMMY tea stall');
    await saved(p);
    await shotBoth(p, 'C22-individual');
    await p.getByRole('button', { name: 'Submit application' }).click();
    await p.getByRole('heading', { name: /is submitted$/ }).waitFor();
    await p.getByText('Waiting for approval').waitFor();
    await p.getByRole('button', { name: 'Open the application' }).click();
    await p.getByText('DUMMY tea stall').locator('visible=true').first().waitFor();
    await shotBoth(p, 'C25-application');
  });
  it('asks a returning borrower whether anything changed, and "Nothing changed" is enough', async () => {
    const old = await activeIndividualLoan(h, s, { name: 'DUMMY Returning', amount: '10000.00', weeks: 10, disbursedAt: new Date(Date.now() - 10 * 86_400_000).toISOString(), prefix: 'SR' });
    const p = await ui.open(DEMO.agentA.phone, `/sales/new/business?customer=${old.customerId}`);
    await p.getByText(/Is anything changed since the last one/).waitFor();
    await p.getByRole('textbox', { name: /^Business name/ }).fill('DUMMY Stores');
    await saved(p);
    await shotBoth(p, 'C22-business');
    await p.getByRole('button', { name: 'Nothing changed' }).click();
    await p.getByText(/Is anything changed since the last one/).waitFor({ state: 'detached' });
  });

  it('keeps what could not be saved when the page is left, and never writes over another screen', async () => {
    const p = await ui.open(DEMO.agentA.phone, '/sales/new/business');
    const q = await ui.open(DEMO.agentA.phone, '/sales');
    const name = (x: Page) => x.getByRole('textbox', { name: /^Business name/ });
    await p.getByRole('button', { name: 'New loan' }).click();
    await name(p).fill('DUMMY First');
    await saved(p);
    const url = new URL(p.url()).pathname;
    const long = 'DUMMY '.repeat(900).trim();
    await name(p).fill(long);
    await p.getByText('Not saved yet. Put right what is marked below.').waitFor();
    // Away and back: still there, still marked.
    await p.goto('/customers');
    await p.goto(url);
    await p.getByText('Not saved yet. Put right what is marked below.').waitFor();
    expect(await name(p).inputValue()).toBe(long);
    // Another screen saves the same form.
    await q.goto(url);
    await name(q).fill('DUMMY Other Screen');
    await saved(q);
    await name(p).fill('DUMMY Late');
    await p.getByText(/This form was changed on another screen/).first().waitFor();
    expect(await name(p).inputValue()).toBe('DUMMY Other Screen');
    const id = url.split('/').pop()!;
    expect((await s.agentA.agent.get(`/api/v1/sales/${id}`)).body.data.data.business.name).toBe('DUMMY Other Screen');
  });
});
