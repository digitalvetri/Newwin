/**
 * The working month at New Win (A5 of docs/NEWWIN_FINAL.md, steps 1 to 12), from an empty database
 * with one Admin until every loan is closed. Everything is pressed and typed on the real screens;
 * the figures expected are worked out here by hand rules, never by the app's own code.
 * The clock is a test clock (clock.ts); the app has none. DUMMY people and money only.
 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { runInterestDemand } from '../../worker/src/jobs/interest-demand';
import { createAdmin } from '../../../database/src/create-admin';
import { setAppRolePassword } from '../../../database/src/migrate';
import { loadTemplates } from '../../../database/src/templates';
import { freshDatabase } from '../../../database/tests/helpers';
import { buildApp } from '../src/app.factory';
import type { AppConfig } from '../src/config/config';
import { addDays, browserClock, goTo, installClock, minutes, restoreClock, today } from './clock';
import { ownerQuery, startPdfService, testConfig, type Harness } from './harness';
import { cardBack, dummySigner, qrPng, secureQrText } from './secure-qr';
import { inNewTab, shot, startScreens, type Page, type Screens } from './screens';

const W = 600_000;
const signer = dummySigner();
const START = '2027-02-01'; // a Monday, the meeting day
const HOLIDAY = '2027-03-01'; // a Monday too
const PLACE = { latitude: 11.0301, longitude: 76.9402, accuracy: 9 };
const secret = `green ${randomBytes(6).toString("hex")} mango tree`;
const STAFF = {
  admin: { name: 'DUMMY Admin Vel', phone: '9000000101', role: 'Admin' },
  manager: { name: 'DUMMY Manager Uma', phone: '9000000102', role: 'Branch Manager' },
  credit: { name: 'DUMMY Credit Ravi', phone: '9000000103', role: 'Branch Credit Manager' },
  field: { name: 'DUMMY Field Selvam', phone: '9000000104', role: 'Field Executive' },
  cashier: { name: 'DUMMY Cashier Nila', phone: '9000000105', role: 'DUMMY Cashier' },
} as const;
type Who = keyof typeof STAFF;
const FIRST = ['Amudha', 'Bhavani', 'Chitra', 'Deepa', 'Eswari', 'Fathima', 'Gomathi', 'Hema', 'Indira', 'Jaya', 'Kavitha', 'Latha', 'Malar', 'Nandhini', 'Oviya', 'Parvathi'];
const SECOND_ID = ['PAN', 'Voter ID', 'Driving licence', 'Ration card', 'Passport'] as const;
const people = FIRST.map((n, i) => ({ name: `DUMMY ${n}`, mobile: `98400002${String(i).padStart(2, '0')}`, how: i < 3 ? 'scan' : i > 13 ? 'hand' : 'photo', second: SECOND_ID[i % 5]!, id: '', code: '' }));
type Person = (typeof people)[number];

let h: Harness;
let ui: Screens;
let origin = '';
let dir = '';
let pdf: Awaited<ReturnType<typeof startPdfService>>;
let scans: ReturnType<typeof setInterval>;
let last: Page | null = null;
const errors: string[] = [];
const tabs = new Map<string, Page>();

/** The page this person has in front of them; signed in through the form, like anybody. */
async function as(who: Who, path: string, width = 1280): Promise<Page> {
  const key = `${who} ${today()} ${width}`;
  let p = tabs.get(key);
  if (!p) {
    for (const [k, old] of tabs) if (k.startsWith(`${who} `)) { await old.context().close(); tabs.delete(k); }
    p = await ui.open('', '/login', width);
    await browserClock(p);
    p.setDefaultTimeout(12_000);
    p.on('pageerror', (e) => errors.push(`${who} ${path}: ${String(e).slice(0, 200)}`));
    p.on('response', (r) => { if (r.status() >= 500) errors.push(`${who}: ${r.status()} ${new URL(r.url()).pathname}`); });
    await p.goto('/login');
    await signIn(p, who);
    tabs.set(key, p);
  }
  last = p;
  await p.goto(path);
  await p.locator('main h1, form h1').first().waitFor();
  // Too long idle: the app asks for the password again, as it should.
  if (new URL(p.url()).pathname === '/login') { await signIn(p, who); await p.goto(path); }
  return p;
}
async function signIn(p: Page, who: Who) {
  await p.getByRole('textbox', { name: /^Mobile/ }).fill(STAFF[who].phone);
  await p.getByLabel(/^Password/).fill(secret);
  await p.getByRole('button', { name: 'Sign in' }).click();
  await p.waitForURL((u) => u.pathname !== '/login');
}
const seen = (p: Page, words: string | RegExp) => p.getByText(words).locator('visible=true').first().waitFor();
const picture = async (label: string, w = 600, ht = 600) => ({ name: `${label.replace(/\W+/g, '-')}.png`, mimeType: 'image/png', buffer: await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${ht}"><rect width="100%" height="100%" fill="#d9c7b0"/><circle cx="50%" cy="38%" r="110" fill="#8a6a50"/><text x="50%" y="92%" font-size="34" text-anchor="middle" font-family="sans-serif">DUMMY ${label}</text></svg>`)).png().toBuffer() });

/** What the phone's camera sees: the card's QR on a grey table. The film is replaced before each scan. */
async function film(text: string) {
  const [w, ht] = [1280, 960];
  const code = await sharp(await qrPng(text, 5)).resize(820, 820, { fit: 'inside', kernel: 'nearest' }).png().toBuffer();
  const y = await sharp({ create: { width: w, height: ht, channels: 3, background: '#9a9a92' } }).composite([{ input: code, gravity: 'centre' }]).greyscale().raw().toBuffer();
  const luma = y.length === w * ht ? y : Buffer.from(Array.from({ length: w * ht }, (_x, i) => y[i * (y.length / (w * ht))]!));
  const frame = Buffer.concat([Buffer.from('FRAME\n'), luma, Buffer.alloc((w * ht) / 2, 128)]);
  writeFileSync(join(dir, 'card.y4m'), Buffer.concat([Buffer.from(`YUV4MPEG2 W${w} H${ht} F10:1 Ip A1:1 C420jpeg\n`), ...Array.from({ length: 5 }, () => frame)]));
}
const qrOf = (p: { name: string; mobile?: string }, n: number, over: object = {}) => secureQrText(signer.privatePem, { mobile: p.mobile, fields: { name: p.name, referenceId: `${4300 + n}20240615103000123`, dob: `15-06-${1980 + (n % 16)}`, ...over } });

beforeAll(async () => {
  pdf = await startPdfService();
  const db = await freshDatabase('api_month');
  await installClock(db.url);
  await goTo(db.url, `${START}T08:30:00+05:30`);
  const c = new pg.Client({ connectionString: db.url });
  await c.connect();
  const appPassword = randomBytes(18).toString('hex');
  await setAppRolePassword(c, appPassword);
  const { inviteToken } = await createAdmin(c, { fullName: STAFF.admin.name, phone: STAFF.admin.phone });
  await loadTemplates(c, 'test', () => undefined);
  await c.end();
  const appUrl = new URL(db.url);
  appUrl.username = 'newwin_app';
  appUrl.password = appPassword;
  const built = await buildApp({ ...testConfig({ aadhaarQr: { testSignerPem: signer.publicPem }, pdf: { url: pdf.url, timeoutMs: 30_000 } }), database: { connectionString: appUrl.toString(), port: 5432, database: '', user: '', ssl: false } } as AppConfig);
  h = { built, ids: {} as Harness['ids'], ownerUrl: db.url, appUrl: appUrl.toString(), close: async () => { await built.app.close(); await built.db.destroy(); await db.drop(); } };
  dir = mkdtempSync(join(tmpdir(), 'newwin-month-'));
  await film(await qrOf(people[0]!, 0));
  ui = await startScreens(h, { camera: join(dir, 'card.y4m'), at: PLACE });
  // The virus scanner is not running here: files are passed as clean a moment after they arrive.
  scans = setInterval(() => void ownerQuery(h, "UPDATE files SET scan_status = 'clean' WHERE scan_status = 'pending'").catch(() => {}), 200);
  await password(inviteToken);
}, W);
afterEach(async (t) => { if (t.task.result?.state === 'fail' && last) await shot(last, `FAILED-month-${t.task.name.slice(0, 24).replace(/\W+/g, '-')}`); });
afterAll(async () => {
  clearInterval(scans);
  await ui?.close();
  await h?.close();
  await pdf?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
  restoreClock();
});

/** The one-time code of an invite, opened by the person themself. */
async function password(token: string) {
  const p = await ui.open('', '/login');
  origin = new URL(p.url()).origin;
  await p.goto(`${origin}/reset-password?token=${encodeURIComponent(token)}`);
  await p.getByLabel(/^New password/).fill(secret);
  await p.getByRole('button', { name: 'Set password' }).click();
  await seen(p, 'Your password is set. Sign in with it now.').catch(async (e) => { await shot(p, 'FAILED-month-password'); throw e; });
  await p.context().close();
}

describe('1 and 2: the office is set up', () => {
  it('company details, four branches, a role of their own, a user for each role, three products and a holiday', async () => {
    let p = await as('admin', '/settings/company');
    await p.getByRole('button', { name: 'Edit' }).click();
    const fill = (l: string, v: string) => p.getByLabel(l, { exact: false }).first().fill(v);
    await fill('Legal name', 'DUMMY NEWWIN TEST COMPANY');
    await p.getByLabel(/^Entity type/).selectOption('trust');
    await fill('Registered address', 'DUMMY 1 Test Street, Coimbatore 641001');
    await p.getByLabel(/^Phone/).fill('0422 1234567');
    await fill('Grievance officer', 'DUMMY Officer');
    await p.getByLabel(/^Grievance phone/).fill('9000000099');
    await p.getByRole('button', { name: 'Save', exact: true }).last().click();
    await seen(p, 'DUMMY NEWWIN TEST COMPANY');

    await p.goto('/settings/branches');
    for (const [name, code] of [['Gandhipuram', 'GNP'], ['Saravanampatti', 'SVP'], ['Goundampalayam', 'GDP'], ['Avinashi', 'AVN']] as const) {
      await p.getByRole('button', { name: '+ New branch' }).first().click();
      await p.getByLabel(/^Branch name/).fill(name);
      await p.getByLabel(/^Short code/).fill(code);
      await p.getByLabel(/^City/).fill('Coimbatore');
      await p.getByRole('button', { name: 'Add branch' }).click();
      await p.getByRole('link', { name, exact: true }).locator('visible=true').first().waitFor();
    }

    await p.goto('/settings/roles');
    await p.getByRole('button', { name: '+ New role' }).click();
    await p.getByLabel(/^Role name/).fill('DUMMY Cashier');
    await p.getByLabel('Collection: add or edit').check();
    await p.getByRole('button', { name: 'Add role' }).click();
    await p.getByRole('cell', { name: 'DUMMY Cashier', exact: true }).waitFor();

    for (const who of ['manager', 'credit', 'field', 'cashier'] as const) {
      p = await as('admin', '/settings/users');
      await p.getByRole('button', { name: '+ New user' }).click();
      await p.getByLabel(/^Name/).fill(STAFF[who].name);
      await p.getByLabel(/^Phone number/).fill(STAFF[who].phone);
      await p.getByRole('dialog').getByLabel(/^Role/).selectOption({ label: STAFF[who].role });
      await p.getByRole('button', { name: 'Add user' }).click();
      await seen(p, `Give this one-time code to ${STAFF[who].name}`);
      const code = await p.locator('p.font-mono').innerText();
      await p.getByRole('button', { name: 'I have given it' }).click();
      await password(code);
      last = p;
    }

    p = await as('admin', '/settings/products');
    const old = p.getByRole('switch', { name: /: on$/ });
    expect(await old.count(), 'no product is on before the Admin makes one').toBe(0);
    for (const c of [
      { name: 'DUMMY Group weekly', type: 'Group loan', way: 'Weekly', amounts: ['10000', '12,000', '15000'], times: ['10', '12'] },
      { name: 'DUMMY Individual fortnight', type: 'Individual loan', way: 'Every 2 weeks', amounts: ['12000'], times: ['6'] },
      { name: 'DUMMY Business monthly', type: 'Business loan', way: 'Monthly', amounts: ['12000'], times: ['3'], processing: '100', document: '50' },
    ]) {
      await p.getByRole('button', { name: '+ New product' }).first().click();
      await p.getByRole('textbox', { name: /^Product name/ }).fill(c.name);
      await p.getByText(c.type, { exact: true }).last().click();
      for (const [i, a] of c.amounts.entries()) {
        if (i) await p.getByRole('button', { name: '+ Add another amount' }).click();
        await p.getByRole('textbox', { name: i ? `Amount ${i + 1}` : /^Amount/ }).first().fill(a);
      }
      await p.getByRole('textbox', { name: /^Interest/ }).fill('12');
      await p.getByText(c.way, { exact: true }).last().click();
      for (const [i, t] of c.times.entries()) {
        if (i) await p.getByRole('button', { name: '+ Add another', exact: true }).click();
        await p.getByRole('textbox', { name: i ? `How many times ${i + 1}` : /^How many times/ }).first().fill(t);
      }
      if (c.processing) await p.getByLabel(/^Processing charge/).fill(c.processing);
      if (c.document) await p.getByLabel(/^Document charge/).fill(c.document);
      await p.getByRole('button', { name: 'Save product' }).click();
      await seen(p, `${c.name} is saved and on.`);
    }
    await shot(p, 'A5-01-products');

    await p.goto('/attendance');
    await p.getByRole('button', { name: 'Office times and holidays' }).click();
    await p.getByLabel(/^Office starts at/).fill('09:30');
    await p.getByLabel(/^Minutes allowed late/).fill('10');
    await p.getByLabel(/^Hours for a full day/).fill('8');
    await p.getByLabel(/^Hours for a half day/).fill('4');
    await p.getByLabel('Sunday').check();
    await p.getByRole('button', { name: 'Save times' }).click();
    await seen(p, /^Saved/);
    await p.getByLabel('Date', { exact: true }).fill(HOLIDAY);
    await p.getByLabel('Name', { exact: true }).fill('DUMMY Festival');
    await p.getByRole('button', { name: 'Add', exact: true }).click();
    await seen(p, '1 Mar 2027, DUMMY Festival');
  }, W);

  it('every user signs in, sets a photo and checks in', async () => {
    for (const who of ['manager', 'credit', 'field', 'cashier'] as const) {
      const p = await as(who, '/profile', who === 'field' ? 375 : 1280);
      await p.getByRole('button', { name: 'Change photo' }).click();
      await p.getByLabel('Choose a file').setInputFiles(await picture(STAFF[who].name));
      await p.getByRole('button', { name: 'Save photo' }).click();
      await expect.poll(() => p.locator('header img').count(), { timeout: 15_000 }).toBe(1);
      await p.goto('/');
      await p.getByRole('button', { name: 'Check in' }).click();
      await seen(p, /Working since 0?8:3|Working since/);
    }
    expect((await ownerQuery(h, 'SELECT count(*)::int AS n FROM attendance_days WHERE work_date = $1', [START]))[0].n).toBe(4);
  }, W);
});

/** The five parts of the registration form, until "Ready for loan". */
async function parts(p: Page, who: Person, n: number) {
  await p.waitForURL(/\/customers\/[0-9a-f-]{36}\/form/);
  who.id = p.url().match(/customers\/([0-9a-f-]{36})/)![1]!;
  await p.getByLabel('Marital status').selectOption('married');
  await p.getByRole('textbox', { name: /^Occupation/ }).fill('DUMMY tailor');
  await p.getByRole('button', { name: 'Take a photo' }).click();
  await p.locator('input[type=file]').first().setInputFiles(await picture(who.name));
  await p.getByRole('button', { name: 'Save photo' }).click();
  await p.getByRole('button', { name: 'Take a new photo' }).waitFor();
  const agree = p.getByLabel('The customer agreed to loan processing');
  if (await agree.count()) await agree.check();
  await p.getByRole('button', { name: 'Save and next' }).click();
  await p.waitForURL(/part=documents/);
  await p.getByRole('heading', { name: 'Documents', exact: true }).waitFor(); // The address changes a moment before the page.

  await p.getByRole('radio', { name: who.second, exact: true }).check();
  await p.getByLabel(`Upload photo of the ${who.second}`).setInputFiles(await picture(`${who.second} ${n}`));
  await seen(p, new RegExp(`${who.second.replace(/\W+/g, '-')}-${n}\\.png`));
  const number = { PAN: `ABCPD${1000 + n}F`, 'Voter ID': `XYZ${1000000 + n}`, 'Driving licence': `TN38 2015${String(n).padStart(7, '0')}`, 'Ration card': `33${String(1000000000 + n)}`, Passport: `K${1234500 + n}` }[who.second];
  await p.getByLabel(`${who.second} number`).fill(number);
  await p.getByLabel(who.second === 'Ration card' ? 'Head of family' : 'Name on the card').fill(who.name);
  if (who.second === 'Driving licence' || who.second === 'Passport') await p.getByLabel('Valid until').fill('2034-05-31');
  await p.getByRole('button', { name: `Save ${who.second}` }).click();
  await seen(p, /Name matches Aadhaar|matches/i);
  await p.getByRole('button', { name: 'Next', exact: true }).click();
  await p.waitForURL(/part=address/);
  await p.getByRole('heading', { name: 'Address', exact: true }).waitFor(); // The address changes a moment before the page.

  const same = p.getByLabel('Same as Aadhaar address');
  await same.check();
  await p.getByLabel('Years at this address').fill('6');
  await p.getByRole('combobox', { name: /^House/ }).selectOption('rented');
  await p.getByRole('button', { name: 'Save and next' }).click();
  await p.waitForURL(/part=family/);
  await p.getByRole('heading', { name: 'Family and income', exact: true }).waitFor(); // The address changes a moment before the page.

  await p.getByRole('button', { name: '+ Add member' }).click();
  await p.getByRole('textbox', { name: /^Name\W*$/ }).fill('DUMMY Husband');
  await p.getByRole('combobox', { name: /^Relationship/ }).fill('Husband');
  await p.getByRole('textbox', { name: /^Age/ }).fill('45');
  await p.getByRole('group', { name: 'Does DUMMY Husband earn?' }).getByLabel('Yes').check();
  await p.getByLabel('Where do they work?').fill('DUMMY mill');
  await p.getByRole('textbox', { name: /^Monthly income/ }).fill('18,000');
  await p.getByLabel('Customer’s monthly income (₹)').fill('12000');
  await p.getByRole('group', { name: 'Any other loan now?' }).getByLabel('No').check();
  await p.getByRole('button', { name: 'Save and next' }).click();
  await p.waitForURL(/part=co_borrower/);
  await p.getByRole('heading', { name: 'Co-borrower', exact: true }).waitFor(); // The address changes a moment before the page.

  await p.getByRole('textbox', { name: /^Name\W*$/ }).fill('DUMMY Husband');
  await p.getByRole('combobox', { name: /^Relationship/ }).fill('Husband');
  await p.getByRole('textbox', { name: /^Age/ }).fill('45');
  await p.getByRole('textbox', { name: /^Phone/ }).fill(`97700003${String(n).padStart(2, '0')}`);
  await p.getByRole('combobox', { name: /^Photo ID/ }).selectOption('voter_id');
  await p.getByLabel('Photo of the ID').setInputFiles(await picture('co-borrower card'));
  await seen(p, '✓ Photo of the ID. Press to replace');
  await p.getByLabel('Photo of the signature').setInputFiles(await picture('signature'));
  await seen(p, '✓ Photo of the signature. Press to replace');
  await p.getByLabel('They agree to repay together with the customer').check();
  await p.getByRole('button', { name: 'Save and finish' }).click();
  await seen(p, 'Ready for loan');
}

async function consentAnd(p: Page) {
  await p.getByLabel(/The person agreed to Aadhaar verification/).check();
  await p.getByLabel('They also agreed to loan processing').check();
}
async function register(p: Page, who: Person) {
  await p.getByRole('textbox', { name: /^Mobile/ }).fill(who.mobile);
  await p.getByRole('combobox', { name: 'Branch' }).selectOption({ label: 'Gandhipuram' });
}

describe('3 and 4: sixteen people come in', () => {
  it('by the camera, by a photo and by hand, each ends at "Ready for loan"', async () => {
    const errorsBefore = errors.length;
    for (const [n, who] of people.entries()) {
      await minutes(h.ownerUrl, 3);
      const p = await as('manager', '/verification/new');
      await consentAnd(p);
      if (who.how === 'hand') {
        await p.getByRole('button', { name: 'Type the details instead' }).click();
        await p.getByLabel(/^Full name/).fill(who.name);
        await p.getByLabel(/^Date of birth/).fill(`${1980 + n}-06-15`);
        await p.getByRole('combobox', { name: /^Gender/ }).selectOption('female');
        await p.getByLabel(/^Door/).fill('12');
        await p.getByLabel(/^Street/).fill('DUMMY Street');
        await p.getByLabel(/^State/).fill('Tamil Nadu');
        await p.getByLabel(/^PIN/).fill('641009');
        for (const side of ['front', 'back'] as const) { await p.getByLabel(`Photo of the ${side}`).setInputFiles(await picture(`card ${side}`)); await seen(p, new RegExp(`${side} added`, 'i')); }
        await register(p, who);
        await p.getByRole('button', { name: 'Save and continue' }).click();
        await seen(p, 'Type the rest of the address on the card');
        await p.getByLabel(/^City or town/).fill('Coimbatore');
        await p.getByRole('button', { name: 'Save and continue' }).click();
        await p.waitForURL(/\/verification\/[0-9a-f-]{36}/);
        const at = new URL(p.url()).pathname;
        await seen(p, 'Waiting for the Admin to look at the card.');
        const a = await as('admin', at);
        await a.getByLabel(/Remarks/).fill('DUMMY: card compared');
        await a.getByLabel(/Last four digits on the card/).fill(`86${40 + n}`);
        await a.getByRole('button', { name: 'Accept' }).click();
        await seen(a, /Checked by hand/);
        await as('manager', at);
      } else {
        const qr = await qrOf(who, n);
        if (who.how === 'scan') {
          await film(qr);
          await p.getByRole('button', { name: /SCAN AADHAAR QR/ }).click();
        } else await p.getByLabel('Aadhaar photo or e-Aadhaar PDF').setInputFiles({ name: 'back.png', mimeType: 'image/png', buffer: await cardBack(qr, `2345 6789 ${4300 + n}`) });
        await p.getByText(who.name).first().waitFor({ timeout: 30_000 });
        await register(p, who);
        await seen(p, '✓ Matches Aadhaar');
        await p.getByLabel('The photo is this person').check();
        await p.getByRole('button', { name: 'Save and continue' }).click();
      }
      await p.getByRole('button', { name: 'Register now' }).click();
      await p.getByRole('button', { name: /^Register as customer$/ }).click();
      await parts(p, who, n);
      who.code = (await ownerQuery(h, 'SELECT customer_code FROM customers WHERE id = $1', [who.id]))[0].customer_code;
      if (n === 0) await shot(p, 'A5-03-ready');
    }
    const list = await as('admin', '/customers');
    await seen(list, people[15]!.name);
    await shot(list, 'A5-03-customers');
    expect(errors.slice(errorsBefore)).toEqual([]);
  }, W);

  it('a girl of 17, the same person twice and a changed QR are refused with clear words', async () => {
    const p = await as('manager', '/verification/new');
    const load = async (qr: string) => {
      await p.goto('/verification/new');
      await consentAnd(p);
      await p.getByLabel('Aadhaar photo or e-Aadhaar PDF').setInputFiles({ name: 'back.png', mimeType: 'image/png', buffer: await cardBack(qr, '2345 6789 4399') });
    };
    await load(await qrOf({ name: 'DUMMY Young Girl', mobile: '9840000300' }, 70, { dob: '15-06-2009' }));
    await seen(p, 'Date of birth: The person must be at least 18 years old today');
    await shot(p, 'A5-04-seventeen');
    await load(await qrOf(people[3]!, 3));
    await seen(p, /already/i);
    await shot(p, 'A5-04-twice');
    await load(await secureQrText(signer.privatePem, { tamper: true, fields: { name: 'DUMMY Changed Card', referenceId: '447120240615103000123' } }));
    await seen(p, /changed|not genuine|signature/i);
    await shot(p, 'A5-04-changed');
    expect((await ownerQuery(h, 'SELECT count(*)::int AS n FROM customers'))[0].n).toBe(16);
  }, W);
});

// ---------- Loans ----------

/** One loan as this test expects it. Worked out by hand rules: flat interest rounded down to the rupee,
 *  the instalment rounded down, the last one takes the rest; due dates counted from the payout; a
 *  holiday moves its date one day earlier. Counted in paise, so plain integers are exact: every
 *  instalment is a whole rupee, the interest inside it is shared out in paise, rounded down. */
interface Loan { who: Person; way: 'week' | 'fortnight' | 'month'; amount: number; times: number; how: 'cash' | 'bank_transfer' | 'upi'; id: string; no: string; rows: { due: string; principal: number; interest: number; paid: number }[]; savings: number; returned: number }
const PER_YEAR = { week: 52, fortnight: 26, month: 12 };
const plan = (n: number, way: Loan['way'], amount: number, times: number, how: Loan['how'] = 'cash'): Loan => {
  const interest = Math.floor((amount * 12 * times) / (100 * PER_YEAR[way])) * 100;
  const each = Math.floor((amount * 100 + interest) / times / 100) * 100;
  const each_interest = Math.floor(interest / times);
  const rows = Array.from({ length: times }, (_x, i) => {
    const [y, m, d] = START.split('-').map(Number) as [number, number, number];
    let due = way === 'month' ? new Date(Date.UTC(y, m + i, d)).toISOString().slice(0, 10) : addDays(START, (i + 1) * (way === 'week' ? 7 : 14));
    if (due === HOLIDAY) due = addDays(due, -1);
    const last = i === times - 1;
    const int = last ? interest - each_interest * (times - 1) : each_interest;
    return { due, interest: int, principal: last ? amount * 100 - (each - each_interest) * (times - 1) : each - each_interest, paid: 0 };
  });
  return { who: people[n]!, way, amount, times, how, id: '', no: '', rows, savings: 0, returned: 0 };
};
const A = [plan(0, 'week', 10000, 10), plan(1, 'week', 10000, 10, 'upi'), plan(2, 'week', 10000, 10), plan(3, 'week', 10000, 10), plan(4, 'week', 10000, 10)];
const B = [plan(5, 'week', 12000, 12), plan(6, 'week', 15000, 10, 'bank_transfer'), plan(7, 'week', 10000, 12), plan(8, 'week', 12000, 10), plan(9, 'week', 15000, 12)];
const refused = plan(10, 'week', 10000, 10);
const single = plan(11, 'fortnight', 12000, 6);
const shop = plan(12, 'month', 12000, 3);
const loans = [...A, ...B, single, shop];
/** Paise as the screens write them: ₹1,027 or ₹999.34. */
const inr = (n: number): string => n < 0 ? `-${inr(-n)}` : `₹${Math.trunc(n / 100).toLocaleString('en-IN')}${n % 100 ? `.${String(n % 100).padStart(2, '0')}` : ''}`;
const item = (p: Page, name: string) => p.getByRole('listitem', { name, exact: true });
const saved = async (p: Page) => { await p.waitForTimeout(700); await p.getByText(/^Saved /).waitFor(); };

async function groupForm(p: Page, name: string, center: string, list: Loan[], first: boolean) {
  await p.getByRole('combobox', { name: /^Branch/ }).selectOption({ label: 'Gandhipuram' });
  await p.getByRole('combobox', { name: /^Field Executive/ }).selectOption({ label: STAFF.field.name });
  if (first) {
    await p.getByRole('combobox', { name: /^Center/ }).selectOption('+');
    const box = p.getByRole('dialog', { name: /^New center/ });
    await box.getByRole('textbox', { name: /^Center name/ }).fill(center);
    await box.getByLabel(/^Meeting day/).selectOption({ label: 'Monday' }).catch(() => undefined);
    await box.getByLabel(/^Meeting time/).fill('10:30');
    await box.getByRole('button', { name: 'Pin this place' }).click();
    await box.getByText('11.030100, 76.940200').waitFor();
    await box.getByRole('button', { name: 'Add center' }).click();
    await box.waitFor({ state: 'detached' });
  } else await p.getByRole('combobox', { name: /^Center/ }).selectOption({ label: await p.getByRole('combobox', { name: /^Center/ }).locator('option', { hasText: center }).first().innerText() });
  await p.getByRole('combobox', { name: /^CGT name/ }).fill('DUMMY Trainer Selvi');
  await p.getByRole('textbox', { name: /^Group name/ }).fill(name);
  await p.getByRole('combobox', { name: /^Product/ }).selectOption({ label: await p.getByRole('combobox', { name: /^Product/ }).locator('option', { hasText: 'DUMMY Group weekly' }).innerText() });
  const add = async (some: Loan[]) => {
    await p.getByRole('button', { name: '+ Add member' }).click();
    const d = p.getByRole('dialog', { name: 'Add members' });
    for (const l of some) await d.getByRole('checkbox', { name: new RegExp(l.who.name) }).check();
    await d.getByRole('button', { name: new RegExp(`^Add ${some.length} member`) }).click();
    await d.waitFor({ state: 'detached' });
  };
  await add(list.slice(0, 4));
  await p.getByLabel(/^CGT date/).fill(START);
  await p.getByLabel(/^CGT time/).fill('09:45');
  await p.getByText('4 added, 1 more needed').waitFor();
  if (first) {
    // 6: a group of four is refused.
    await saved(p);
    await p.getByRole('button', { name: 'Submit application' }).click();
    await seen(p, /1 more needed|at least 5/);
    await shot(p, 'A5-06-four');
    expect((await ownerQuery(h, "SELECT count(*)::int AS n FROM loan_applications WHERE status <> 'draft'"))[0].n).toBe(0);
  }
  await add(list.slice(4));
  for (const [i, l] of list.entries()) {
    const m = p.getByTestId(`member-${i + 1}`);
    await m.getByRole('combobox', { name: /^Loan amount/ }).fill(String(l.amount));
    await m.getByRole('combobox', { name: /^Weeks/ }).selectOption(String(l.times));
    await m.getByRole('combobox', { name: /^Purpose/ }).selectOption('Tailoring');
  }
  await p.getByTestId('member-1').getByRole('button', { name: /the group leader$/ }).click();
  if (first) await p.getByTestId('member-2').getByRole('button', { name: /the center leader$/ }).click();
  await saved(p);
  await p.getByText('Everything needed is here.').waitFor();
  await p.getByRole('button', { name: 'Submit application' }).click();
  await p.getByRole('heading', { name: `${name} is submitted` }).waitFor();
  await p.getByRole('button', { name: 'Open the group' }).click();
  await p.waitForURL(/\/sales\/groups\//);
  return p.url().split('/').at(-1)!;
}
async function oneForm(p: Page, kind: 'individual' | 'business', l: Loan, product: string, times: RegExp) {
  await p.goto(`/sales/new/${kind}?customer=${l.who.id}`);
  await item(p, l.who.name).waitFor();
  const fe = p.getByRole('combobox', { name: /^Field Executive/ });
  if (await fe.count()) await fe.selectOption({ label: STAFF.field.name });
  if (kind === 'business') {
    await p.getByRole('textbox', { name: /^Business name/ }).fill('DUMMY Stores');
    await p.getByRole('combobox', { name: /^Kind of business/ }).selectOption({ index: 1 });
    await p.getByRole('textbox', { name: /^Business address/ }).fill('DUMMY 4 Market Road');
  }
  await p.getByRole('combobox', { name: /^Product/ }).selectOption({ label: await p.getByRole('combobox', { name: /^Product/ }).locator('option', { hasText: product }).innerText() });
  const m = p.getByTestId('member-1');
  await m.getByRole('combobox', { name: /^Loan amount/ }).fill(String(l.amount));
  await m.getByRole('combobox', { name: times }).selectOption(String(l.times));
  await m.getByRole('combobox', { name: /^Purpose/ }).selectOption('Tailoring');
  await saved(p);
  await p.getByRole('button', { name: 'Submit application' }).click();
  await p.getByRole('heading', { name: /is submitted$/ }).waitFor();
}

describe('5 to 8: the loans', () => {
  const groups: { name: string; id: string; list: Loan[] }[] = [];
  it('two groups in one new center, one individual and one business loan are asked for; a group of four is refused', async () => {
    await goTo(h.ownerUrl, `${START}T09:40:00+05:30`);
    const p = await as('manager', '/sales/new/group');
    groups.push({ name: 'DUMMY Malligai', id: await groupForm(p, 'DUMMY Malligai', 'DUMMY Kamarajar Street', A, true), list: A });
    await p.goto('/sales/new/group');
    groups.push({ name: 'DUMMY Thamarai', id: await groupForm(p, 'DUMMY Thamarai', 'DUMMY Kamarajar Street', [...B, refused], false), list: [...B, refused] });
    await seen(p, 'DUMMY Thamarai');
    await shot(p, 'A5-05-group-b');
    await oneForm(p, 'individual', single, 'DUMMY Individual fortnight', /^(Payments|How many|Number|Times|Weeks)/);
    await shot(p, 'A5-05-individual');
    await oneForm(p, 'business', shop, 'DUMMY Business monthly', /^(Payments|How many|Number|Times|Weeks|Months)/);
  }, W);

  it('no approval before the GRT; then CGT, and the GRT with every house, the meeting place and the photos', async () => {
    const a = await as('admin', '/approval');
    await seen(a, single.who.name);
    expect(await a.getByText('DUMMY Malligai').count(), 'a group is not in Loan Approval before its GRT').toBe(0);
    for (const g of groups) {
      const app = (await ownerQuery(h, 'SELECT id FROM loan_applications WHERE group_id = $1', [g.id]))[0].id;
      const q = await as('admin', `/approval/${app}`);
      await seen(q, 'The CGT and then the GRT of this group come first.');
      expect(await q.getByRole('button', { name: 'Start review' }).count()).toBe(0);
      const p = await as('manager', `/sales/groups/${g.id}`);
      await p.getByRole('button', { name: 'CGT done' }).click();
      await seen(p, 'GRT planned');
      await p.goto('/grt?when=coming');
      await p.getByRole('link', { name: new RegExp(g.name) }).first().click();
      await p.getByRole('button', { name: 'New date' }).click();
      const box = p.getByRole('dialog', { name: 'New date for the GRT' });
      await box.getByLabel(/^GRT date/).fill(START);
      await box.getByRole('textbox', { name: /^Why/ }).fill('DUMMY held on the same day');
      await box.getByRole('button', { name: 'Save' }).click();
      await box.waitFor({ state: 'detached' });
      for (const l of g.list) {
        const m = item(p, l.who.name);
        await m.getByRole('checkbox', { name: `${l.who.name} came` }).check();
        await m.getByRole('button', { name: 'Pin this house' }).first().click();
        const agree = m.getByRole('checkbox', { name: /The customer agreed/ });
        if (await agree.count()) await agree.check();
        await m.getByRole('button', { name: 'Pin this house' }).last().click();
        await m.getByRole('button', { name: 'Save this place' }).click();
        await m.getByText('House pinned').waitFor();
      }
      for (const label of ['Group photo, all members together', 'Photo of the training']) {
        await p.getByLabel(`${label}: choose a file`).setInputFiles(await picture(label, 640, 400));
        await p.getByRole('img', { name: label }).waitFor();
      }
      await shot(p, `A5-07-grt-${g.name.split(' ')[1]}`);
      await p.getByRole('button', { name: 'GRT done' }).click();
      await seen(p, /It is in Loan Approval now/);
    }
  }, W);

  it('the Admin approves most, rejects one member and sends one application back, which is corrected', async () => {
    const decide = async (what: string) => {
      const a = await as('admin', '/approval');
      await seen(a, what);
      await a.locator('tr', { hasText: what }).getByRole('link').first().click();
      const start = a.getByRole('button', { name: 'Start review' });
      await start.or(a.getByRole('button', { name: 'Approve and sanction' })).first().waitFor();
      if (await start.count()) await start.click();
      await a.getByRole('button', { name: 'Approve and sanction' }).waitFor();
      return a;
    };
    const yes = async (a: Page) => { await a.getByRole('button', { name: 'Approve and sanction' }).click(); await seen(a, /^Sanctioned\./); };
    await yes(await decide('DUMMY Malligai'));
    let a = await decide('DUMMY Thamarai');
    await a.getByRole('combobox', { name: `Decision for ${refused.who.name}` }).selectOption('reject');
    await a.getByRole('textbox', { name: `Reason for rejecting ${refused.who.name}` }).fill('DUMMY: too many other loans');
    await yes(a);
    await shot(a, 'A5-07-approved');
    a = await decide(single.who.name);
    await a.getByRole('checkbox', { name: /Purpose/ }).check();
    await a.getByRole('textbox', { name: /^What must be put right/ }).fill('DUMMY: the purpose is another one');
    await a.getByRole('button', { name: 'Send back' }).click();
    await a.getByRole('button', { name: 'Send back' }).waitFor({ state: 'detached' });
    const p = await as('manager', '/sales?stage=sent_back');
    await p.getByRole('link', { name: /DUMMY Latha|NWA|APP|Open/ }).locator('visible=true').first().click();
    await p.getByTestId('member-1').getByRole('combobox', { name: /^Purpose/ }).selectOption('Animals');
    await saved(p);
    await p.getByRole('button', { name: /^(Submit|Send)/ }).last().click();
    await p.getByRole('heading', { name: /is (submitted|sent)/ }).waitFor();
    await yes(await decide(single.who.name));
    await yes(await decide(shop.who.name));
    for (const l of loans) {
      const r = (await ownerQuery(h, 'SELECT id, loan_no FROM loans WHERE customer_id = $1', [l.who.id]))[0];
      l.id = r.id;
      l.no = r.loan_no;
    }
    expect((await ownerQuery(h, 'SELECT count(*)::int AS n FROM loans WHERE customer_id = $1', [refused.who.id]))[0].n).toBe(0);
  }, W);

  it('the signed papers are given, and the money goes by cash, bank and UPI; a transfer that failed is tried again', async () => {
    const paper = await picture('signed page', 800, 1100);
    for (const l of loans) {
      const app = (await ownerQuery(h, 'SELECT m.application_id AS id FROM application_members m JOIN loans l ON l.application_member_id = m.id WHERE l.id = $1', [l.id]))[0].id;
      const p = await as('credit', `/disbursement/applications/${app}`);
      const m = item(p, l.who.name);
      await m.getByRole('button', { name: `Upload the signed papers of ${l.who.name}` }).click();
      const d = p.getByRole('dialog', { name: `Signed papers of ${l.who.name}` });
      for (const what of ['Loan application', 'Terms and loan form (Tamil)']) {
        await d.getByRole('button', { name: `Upload the signed ${what} of ${l.who.name}` }).click();
        await d.getByLabel('Photo or PDF of the signed page').setInputFiles(paper);
        await d.getByRole('button', { name: 'Save signed copy' }).click();
        await d.getByRole('button', { name: 'Save signed copy' }).waitFor({ state: 'detached' });
      }
      await d.getByRole('button', { name: 'Close' }).click();
      const give = async (end = 'Money given') => {
        await m.getByRole('combobox').selectOption(l.how);
        await m.getByRole('button', { name: /^(Give money|Try again)$/ }).click();
        const g = p.getByRole('dialog', { name: 'Give money' });
        await g.getByText(l.who.name, { exact: true }).waitFor();
        if (l.how === 'upi') await g.getByRole('textbox', { name: /^UPI ID/ }).fill('one@dummy');
        if (l.how === 'bank_transfer') {
          await g.getByRole('textbox', { name: /^Name on the account/ }).fill(l.who.name);
          await g.getByRole('textbox', { name: /^Account number/ }).fill('000111222333');
          await g.getByRole('textbox', { name: /^IFSC/ }).fill('DUMM0000001');
          await g.getByRole('textbox', { name: /^Bank/ }).fill('DUMMY Bank');
        }
        if (end !== 'Money given') {
          await g.getByRole('button', { name: 'Did not go through' }).click();
          await g.getByRole('textbox', { name: /^Why did it not go through/ }).fill('DUMMY: the bank returned it');
        } else if (l.how !== 'cash') await g.getByRole('textbox', { name: /^Reference number/ }).fill(`DUMMY-OUT-${l.who.code}`);
        if (l === shop) await g.getByRole('combobox', { name: /charges received by/ }).selectOption('cash');
        const text = (await g.innerText()).replace(/\s+/g, ' ');
        expect(text, l.who.name).toContain(inr(l.amount * 100));
        expect(text, l.who.name).toContain(inr(l.rows[0]!.principal + l.rows[0]!.interest));
        await g.getByRole('button', { name: end }).dblclick();
        await g.waitFor({ state: 'detached' });
      };
      if (l.how === 'upi') { await give('Save: did not go through'); await m.getByText('DUMMY: the bank returned it').waitFor(); }
      await give();
      await m.getByText(/^Paid /).first().waitFor();
      says(await printed(p, m.getByRole('button', { name: `Payout receipt of ${l.who.name}` }), `payout receipt ${l.who.name}`), `payout receipt of ${l.who.name}`, [l.who.name, l.who.code, `Amount given ${inr(l.amount * 100)}`, 'DUMMY']);
      const rows = await ownerQuery(h, 'SELECT i.due_date::text AS due, (i.principal_due * 100)::int AS principal, (i.interest_due * 100)::int AS interest FROM repayment_instalments i JOIN repayment_schedules s ON s.id = i.schedule_id WHERE s.loan_id = $1 ORDER BY i.instalment_no', [l.id]);
      expect(rows, `${l.who.name}: the dates and amounts`).toEqual(l.rows.map(({ due, principal, interest }) => ({ due, principal, interest })));
    }
    // 6: a member with a running loan is refused another one.
    const p = await as('manager', '/sales/new/group');
    await p.getByRole('combobox', { name: /^Branch/ }).selectOption({ label: 'Gandhipuram' });
    await p.getByRole('button', { name: '+ Add member' }).click();
    const d = p.getByRole('dialog', { name: 'Add members' });
    await d.getByText('Has a running loan').first().waitFor();
    for (const l of [single, A[0]!]) {
      await d.getByText(l.who.name).waitFor();
      expect(await d.getByRole('checkbox', { name: new RegExp(l.who.name) }).count(), l.who.name).toBe(0);
    }
    // The member whose loan was refused can be in another group.
    await d.getByRole('checkbox', { name: new RegExp(refused.who.name) }).waitFor();
    await shot(p, 'A5-06-running-loan');
  }, W);
});

// ---------- The papers ----------

/** Presses a button that opens a paper and reads the words on it. */
async function printed(p: Page, button: ReturnType<Page['getByRole']>, name: string) {
  const { tab, file: paper } = await inNewTab(p, () => button.click());
  const file = join(process.env.SCREENSHOTS ?? dir, `${name.replace(/\W+/g, '-')}.pdf`);
  await paper.saveAs(file);
  await tab.close().catch(() => undefined);
  return execFileSync('pdftotext', ['-layout', file, '-']).toString().replace(/\s+/g, ' ');
}
const says = (paper: string, what: string, words: string[]) => {
  for (const w of words) { compared += 1; if (!paper.includes(w)) differences.push(`${what}: the paper has no ${w}`); }
  if (/undefined|\bnull\b|NaN|\{\{/.test(paper)) differences.push(`${what}: a computer word`);
};

describe('8: every form of every member', () => {
  it('opens on the customer page, with the right name, amounts and dates', async () => {
    const wrong: string[] = [];
    const dmy = (d: string) => d.split('-').reverse().join('-');
    for (const l of loans) {
      const p = await as('credit', `/customers/${l.who.id}`);
      const set = p.getByRole('button', { name: new RegExp(`^View the .* of ${l.who.name}$`) });
      await set.first().waitFor();
      const names = await set.evaluateAll((all) => all.map((b) => (b as unknown as { ariaLabel: string }).ariaLabel));
      expect(names.length, l.who.name).toBeGreaterThanOrEqual(4);
      for (const name of names) {
        const flat = await printed(p, p.getByRole('button', { name, exact: true }), name);
        const must = [l.who.name, l.who.code];
        // On the loan application the amount is a box with a tick; it is looked at in the picture.
        if (!/loan application/i.test(name)) must.push(inr(l.amount * 100).slice(1));
        if (/loan card/i.test(name)) must.push(...l.rows.map((r) => dmy(r.due)), ...l.rows.map((r) => inr(r.principal + r.interest).slice(1)));
        for (const m of must) if (!flat.includes(m)) wrong.push(`${name}: no ${m}`);
        if (/undefined|\bnull\b|NaN|\{\{/.test(flat)) wrong.push(`${name}: a computer word`);
      }
    }
    expect(wrong.slice(0, 40)).toEqual([]);
  }, W);
});

// ---------- Collection, until every loan is closed ----------

const total = (r: Loan['rows'][number]) => r.principal + r.interest;
const left = (l: Loan) => l.rows.reduce((t, r) => t + total(r) - r.paid, 0);
/** Inside an instalment the interest is paid first. */
const principalLeft = (l: Loan) => l.rows.reduce((t, r) => t + r.principal - Math.max(0, r.paid - r.interest), 0);
const dueBy = (l: Loan, day: string) => l.rows.filter((r) => r.due <= day).reduce((t, r) => t + total(r) - r.paid, 0);
const lateBy = (l: Loan, day: string) => l.rows.filter((r) => r.due < day).reduce((t, r) => t + total(r) - r.paid, 0);
const paise = (v: unknown) => Math.round(Number(v ?? 0) * 100);
const add = (rows: Record<string, string>[], k: string) => rows.reduce((t, r) => t + paise(r[k]), 0) / 100;
const book = { day: '', loan: 0, savings: 0 };
const interestOf = (l: Loan) => l.rows.reduce((x, r) => x + Math.min(r.paid, r.interest), 0);
/** Interest received in each month, in paise. */
const earned: Record<string, number> = {};
const earn = (l: Loan, before: number) => { const m = today().slice(0, 7); earned[m] = (earned[m] ?? 0) + interestOf(l) - before; };
let payments = 0;
let compared = 0;
/** Every difference of the whole run, so that one run shows them all. It must end empty. */
const differences: string[] = [];
/** The money half way, and at the end: what, the app in paise, by hand in paise. */
type Side = [string, number, number];
let half: { day: string; rows: Side[] } | null = null;

/** Read as the Admin's own browser reads it. */
async function read(p: Page, path: string) {
  const r = await p.evaluate(async (u) => { const x = await fetch(`/api/v1${u}`); return { status: x.status, body: await x.json() }; }, path);
  expect(r.status, `${path} ${JSON.stringify(r.body).slice(0, 200)}`).toBe(200);
  return r.body.data;
}
/** 10: every place that shows this money, against the hand calculation. */
async function sameEverywhere(l: Loan, step: string, receipt?: string) {
  const day = today();
  const a = await as('admin', `/customers/${l.who.id}`);
  const all = { principal: loans.reduce((t, x) => t + principalLeft(x), 0), late: loans.reduce((t, x) => t + lateBy(x, day), 0), savings: loans.reduce((t, x) => t + x.savings - x.returned, 0) };
  const due = loans.reduce((t, x) => t + x.rows.filter((r) => r.due === day).reduce((y, r) => y + total(r), 0), 0);
  const q = `?from=${day}&to=${day}`;
  const [loan, card, saved, summary, desk, daily, active, group, savings, overdue, center, money] = await Promise.all([
    read(a, `/loans/${l.id}`), read(a, `/loans/${l.id}/card`), read(a, `/savings/customers/${l.who.id}`), read(a, '/dashboard/summary'), read(a, '/collections/desk'),
    read(a, `/reports/daily_collection${q}`), read(a, `/reports/active_loan${q}`), read(a, '/reports/group_report'), read(a, `/reports/savings${q}`), read(a, '/reports/overdue'), read(a, `/reports/collection_by_center${q}`), read(a, `/reports/financial_summary${q}`),
  ]);
  const [ledger] = await ownerQuery(h, `SELECT (SELECT principal_outstanding::text FROM v_loan_balances WHERE loan_id = $1) AS principal, (SELECT coalesce(sum(credit - debit), 0)::text FROM savings_ledger WHERE loan_id = $1) AS savings`, [l.id]);
  const list = A.includes(l) ? A : B.includes(l) ? B : null;
  const mine = active.rows.find((r: { loan_no: string }) => r.loan_no === l.no);
  const kept = savings.rows.find((r: { loan_no: string }) => r.loan_no === l.no);
  const places: Record<string, [unknown, number]> = {
    'loan page: principal': [loan.balances.principal_outstanding, principalLeft(l)],
    'loan card: paid so far': [card.paid_so_far, l.rows.reduce((t, r) => t + r.paid, 0)],
    'loan card: still to pay': [card.still_to_pay, left(l)],
    'customer page: savings': [saved.balance, l.savings - l.returned],
    'ledger: principal': [ledger.principal, principalLeft(l)],
    'ledger: savings': [ledger.savings, l.savings - l.returned],
    'dashboard: to collect today': [summary.day.collection, due],
    'dashboard: collected today': [summary.day.collected, book.loan],
    'dashboard: savings today': [summary.day.savings_collected, book.savings],
    'dashboard: overall today': [summary.day.overall, book.loan + book.savings],
    'dashboard: principal': [summary.left.principal_outstanding, all.principal],
    'dashboard: overdue': [summary.left.overdue.amount, all.late],
    'Collection: collected': [desk.boxes.collected, book.loan],
    'Collection: savings': [desk.boxes.savings_collected, book.savings],
    'report Daily Collection: loans': [daily.totals.net_collected, book.loan],
    'report Daily Collection: savings': [daily.totals.savings_collected, book.savings],
    'report by Center: loans': [add(center.rows, 'collected'), book.loan],
    'report Active Loan: this loan': [mine?.principal_outstanding, principalLeft(l)],
    'report Active Loan: all': [active.totals.principal_outstanding, all.principal],
    'report Savings: this loan': [kept?.closing, l.savings - l.returned],
    'report Savings: all': [add(savings.rows, 'closing'), all.savings],
    'report Overdue: all': [overdue.totals.overdue_amount, all.late],
    'report Financial Summary: principal': [money.totals.principal_closing, all.principal],
    'principal check: difference': [money.reconciliation.difference, 0],
  };
  if (list) {
    const g = group.rows.find((r: { group: string }) => r.group === (list === A ? 'DUMMY Malligai' : 'DUMMY Thamarai'));
    places['report Group: principal'] = [g?.principal_outstanding ?? g?.principal, list.reduce((t, x) => t + principalLeft(x), 0)];
  }
  if (receipt) {
    const r = await read(a, `/receipts/${receipt}`);
    places['receipt: principal'] = [r.balance_after.principal, principalLeft(l)];
    places['receipt: savings total'] = [r.split.savings_total, l.savings];
  }
  const wrong = Object.entries(places).filter(([, [got, want]]) => paise(got) !== want).map(([k, [got, want]]) => `${k}: app ${String(got)}, by hand ${want / 100}`);
  compared += Object.keys(places).length;
  if (payments === 55) half = { day, rows: [['Still owed, principal', paise(summary.left.principal_outstanding), all.principal], ['Savings held', paise(add(savings.rows, 'closing')), all.savings], ['Overdue', paise(overdue.totals.overdue_amount), all.late]] };
  differences.push(...wrong.map((w) => `${day} ${l.who.name}, ${step}: ${w}`));
  // The loan card, row by row, and the page itself.
  const rows = card.rows.map((r: { status: string; paid?: string }) => r.status);
  const say = l.rows.map((r) => (r.paid === total(r) ? 'paid' : r.paid ? 'part' : r.due < day ? 'overdue' : 'open'));
  const shown = rows.map((x: string) => (x === 'paid' ? 'paid' : x.startsWith('part') ? 'part' : x === 'overdue' ? 'overdue' : 'open'));
  if (shown.join() !== say.join()) differences.push(`${day} ${l.who.name}, ${step}: loan card shows ${rows.join()}, by hand ${say.join()}`);
  const text = (await a.locator('main').innerText()).replace(/\s+/g, ' ');
  expect(text).not.toMatch(/undefined|\bnull\b|NaN/);
  if (l.savings) await seen(a, inr(l.savings - l.returned));
}

const person = (p: Page, l: Loan) => p.getByRole('listitem', { name: new RegExp(`^${l.who.name}`) });
interface How { amount?: number; ahead?: number; by?: string; tab?: string; confirm?: boolean }
async function collect(l: Loan, o: How = {}): Promise<{ receipt: string; id: string }> {
  await minutes(h.ownerUrl, 2);
  const day = today();
  if (book.day !== day) Object.assign(book, { day, loan: 0, savings: 0 });
  const p = await as('credit', `/collection${o.tab ? `?tab=${o.tab}` : ''}`);
  const row = person(p, l).first();
  await row.getByRole('button', { name: 'Collect' }).click();
  const d = p.getByRole('dialog', { name: `Collect from ${l.who.name}` });
  const box = d.getByRole('textbox', { name: /^Amount/ });
  await box.waitFor();
  let loanPart = dueBy(l, day);
  if (o.ahead) { await d.getByRole('checkbox', { name: /^Next (week|payment) too/ }).check(); loanPart += l.rows.filter((r) => r.due > day).slice(0, o.ahead).reduce((t, r) => t + total(r) - r.paid, 0); }
  const amount = o.amount ?? loanPart;
  if (o.amount === undefined) await expect.poll(async () => paise((await box.inputValue()).replace(/,/g, ''))).toBe(amount);
  else await box.fill(String(amount / 100));
  if (l.how !== 'cash') {
    await d.getByRole('radio', { name: l.how === 'upi' ? 'UPI' : 'Bank' }).click();
    await d.getByRole('textbox', { name: /^Reference number/ }).fill(`DUMMY-IN-${++payments}`);
  } else payments += 1;
  if (o.by) { await d.getByRole('button', { name: /^Paid by another person/ }).click(); await d.getByRole('textbox', { name: /^Paid by/ }).fill(o.by); }
  const toLoan = Math.min(amount, loanPart);
  await expect.poll(async () => (await d.locator('dl').innerText()).replace(/\s+/g, ' ')).toContain(inr(toLoan));
  await d.getByRole('button', { name: `Save ${inr(amount)}` }).dblclick();
  await seen(p, `${l.who.name} paid ${inr(amount)}`);
  if (l.how !== 'cash') {
    const a = await as('admin', '/collection?tab=collected');
    await person(a, l).getByRole('button', { name: 'Money received' }).click();
    await person(a, l).getByRole('button', { name: 'Money received' }).waitFor({ state: 'detached' });
  }
  const interest = interestOf(l);
  let rest = toLoan;
  for (const r of l.rows) { const x = Math.min(rest, total(r) - r.paid); r.paid += x; rest -= x; }
  earn(l, interest);
  l.savings += amount - toLoan;
  book.loan += toLoan;
  book.savings += amount - toLoan;
  const [saved] = await ownerQuery(h, "SELECT p.id, r.receipt_no, count(*) OVER () ::int AS n FROM payments p LEFT JOIN collection_receipts r ON r.payment_id = p.id WHERE p.loan_id = $1 ORDER BY p.payment_no DESC LIMIT 1", [l.id]);
  await sameEverywhere(l, `paid ${inr(amount)}`, saved.receipt_no);
  // The paper receipt of the first payments, of each unusual one, and of every tenth.
  if (payments <= 12 || o.by || o.ahead || o.amount !== undefined || payments % 10 === 0) {
    const shown = l.how === 'cash' ? p : await as('credit', '/collection?tab=collected');
    const button = (l.how === 'cash' ? p.getByRole('status') : person(shown, l)).getByRole('button', { name: 'Print receipt' }).first();
    says(await printed(shown, button, `receipt ${saved.receipt_no}`), `receipt ${saved.receipt_no}`, [
      l.who.name, l.who.code, saved.receipt_no, `Amount received ${inr(amount)}`, `To the loan ${inr(toLoan)}`, `To savings ${inr(amount - toLoan)}`, `Savings total ${inr(l.savings)}`,
      `Total balance after this payment ${inr(principalLeft(l) + l.rows.filter((r) => r.due <= day).reduce((t, r) => t + Math.max(0, r.interest - r.paid), 0))}`, ...(o.by ? [o.by] : []),
    ]);
  }
  return { receipt: saved.receipt_no, id: saved.id };
}
async function didNotPay(l: Loan, promise?: string) {
  const p = await as('credit', '/collection');
  await person(p, l).getByRole('button', { name: 'Did not pay' }).click();
  const d = p.getByRole('dialog', { name: `${l.who.name} did not pay` });
  await d.getByRole('combobox', { name: /^Why/ }).selectOption(promise ? 'promise_to_pay' : 'not_available');
  if (promise) { await d.getByLabel(/^Promised date/).fill(promise); await d.getByRole('textbox', { name: /^Promised amount/ }).fill(String(dueBy(l, today()) / 100)); }
  await d.getByRole('button', { name: 'Save' }).click();
  await person(p, l).waitFor({ state: 'detached' });
}
async function night(day: string) {
  await goTo(h.ownerUrl, `${day}T00:20:00+05:30`);
  const pool = new pg.Pool({ connectionString: h.ownerUrl });
  await runInterestDemand(pool, day).finally(() => pool.end());
  await goTo(h.ownerUrl, `${day}T10:15:00+05:30`);
}

describe('9 to 11: collection until every loan is closed', () => {
  it('each week full, part, promised, missed, ahead, savings, a wrong entry and one member for another; ₹0.00 difference after every payment', async () => {
    const promised: { l: Loan; on: string; kept: boolean }[] = [];
    const days = new Set(loans.flatMap((l) => l.rows.map((r) => r.due)));
    const p2 = addDays(START, 16);
    days.add(p2);
    for (const day of [...days].sort()) {
      await night(day);
      for (const x of promised.filter((y) => y.kept && y.on === day)) await collect(x.l, { tab: 'promises' });
      for (const l of loans) {
        const n = l.rows.findIndex((r) => r.due === day) + 1;
        if (!n || !dueBy(l, day)) continue;
        if (l === A[2] && n === 2) await collect(l, { amount: 50000 });
        else if (l === A[3] && n === 2) { await didNotPay(l, addDays(day, 2)); promised.push({ l, on: addDays(day, 2), kept: true }); }
        else if (l === A[4] && n === 3) { await didNotPay(l, addDays(day, 2)); promised.push({ l, on: addDays(day, 2), kept: false }); }
        else if (l === B[0] && n >= 5 && n <= 7) await didNotPay(l);
        else if (l === B[1] && n === 2) await collect(l, { ahead: 1 });
        else if (l === B[2]) await collect(l, { amount: dueBy(l, day) + 10000 });
        else if (l === B[3] && n === 3) {
          const was = l.rows.map((r) => r.paid);
          const got = dueBy(l, day);
          const bad = await collect(l);
          const p = await as('credit', '/collection?tab=collected');
          await person(p, l).getByRole('button', { name: 'Wrong entry' }).click();
          const d = p.getByRole('dialog', { name: /^Wrong entry/ });
          await d.getByRole('textbox', { name: /^What is wrong/ }).fill('DUMMY: typed for the wrong person');
          await d.getByRole('button', { name: 'Send to the Admin' }).click();
          await d.waitFor({ state: 'detached' });
          const a = await as('admin', '/collection?tab=collected');
          await person(a, l).getByRole('button', { name: 'Cancel this payment' }).click();
          await person(a, l).locator('s').first().waitFor();
          const interest = interestOf(l);
          l.rows.forEach((r, i) => { r.paid = was[i]!; });
          earn(l, interest);
          book.loan -= got;
          await shot(a, 'A5-09-cancelled');
          await sameEverywhere(l, 'the wrong entry is cancelled');
          await p.goto(`/collection/receipts/${bad.receipt}`);
          says(await printed(p, p.getByRole('button', { name: 'Print, marked VOID' }), `void ${bad.receipt}`), 'a cancelled receipt', [bad.receipt, 'VOID']);
          await collect(l);
        } else if (l === B[4] && n === 4) await collect(l, { by: A[0]!.who.name });
        else await collect(l);
      }
      if (day === B[0]!.rows[6]!.due) {
        const p = await as('credit', '/collection?tab=overdue');
        await seen(p, B[0]!.who.name);
        await shot(p, 'A5-09-overdue');
      }
      // Once each collection day the five boxes are looked at on the screen too.
      const p = await as('manager', '/');
      await expect.poll(async () => (await p.locator('main').innerText()).replace(/\s+/g, ' '), { message: day }).toContain(inr(book.loan));
    }
    expect(differences.slice(0, 40)).toEqual([]);
    for (const l of loans) expect([l.who.name, left(l), principalLeft(l)]).toEqual([l.who.name, 0, 0]);
    expect((await ownerQuery(h, "SELECT DISTINCT status FROM loans"))).toEqual([{ status: 'closed' }]);
    console.log(`[working month] ${payments} payments, ${compared} figures compared, difference ₹0.00`);
  }, 1_800_000);

  it('savings are asked for, approved and given back; everything ends at exactly 0', async () => {
    for (const l of loans.filter((x) => x.savings)) {
      const c = await as('credit', '/collection');
      await item(c, l.who.name).getByRole('button', { name: 'Ask to give back' }).click();
      const a = await as('admin', '/collection');
      await item(a, l.who.name).getByRole('button', { name: 'Approve', exact: true }).click();
      await item(a, l.who.name).getByText('Approved, to give back').waitFor();
      await c.reload();
      await item(c, l.who.name).getByRole('button', { name: 'Give back' }).click();
      await c.getByRole('dialog').getByRole('button', { name: 'Money given back' }).dblclick();
      await c.getByRole('dialog').waitFor({ state: 'detached' });
      l.returned = l.savings;
      const [t] = await ownerQuery(h, 'SELECT sum(credit - debit)::text AS left_over FROM savings_ledger');
      expect(paise(t.left_over)).toBe(0);
    }
    const [z] = await ownerQuery(h, 'SELECT sum(principal_outstanding)::text AS principal, sum(interest_due_unpaid)::text AS interest, sum(fees_due_unpaid)::text AS fees, sum(penalty_due_unpaid)::text AS penalty, sum(advance_held)::text AS advance FROM v_loan_balances');
    expect(Object.fromEntries(Object.entries(z as Record<string, string>).map(([k, v]) => [k, paise(v)]))).toEqual({ principal: 0, interest: 0, fees: 0, penalty: 0, advance: 0 });
    const p = await as('admin', '/');
    await shot(p, 'A5-11-all-closed');
  }, W);
});

describe('12: expenses, salaries, pay slips and the profit', () => {
  const PAID = { manager: [30000, 28], credit: [28000, 25], field: [18250, 26.5], cashier: [15000, 20] } as const;
  const costs = [['Rent', 12000], ['Electricity', 1850], ['Water', 640.5]] as const;
  let expense = 0;
  it('expenses are entered, and salaries for February are prepared, paid and printed', async () => {
    const p = await as('credit', '/expenses');
    for (const [what, amount] of costs) {
      await p.getByRole('button', { name: '+ Add expense' }).click();
      const d = p.getByRole('dialog');
      await d.getByRole('combobox', { name: /^Category/ }).selectOption({ label: what });
      await d.getByRole('textbox', { name: /^Amount/ }).fill(String(amount));
      await d.getByRole('textbox', { name: /^Paid to/ }).fill(`DUMMY ${what}`);
      await d.getByRole('combobox', { name: /^Branch/ }).selectOption({ label: 'Gandhipuram' });
      await d.getByRole('combobox', { name: /^Paid by/ }).selectOption({ label: 'Cash' });
      await d.getByRole('textbox', { name: /^Note/ }).fill(`DUMMY ${what} of May`);
      await d.getByRole('button', { name: 'Save expense' }).dblclick();
      await d.waitFor({ state: 'detached' });
      expense += paise(amount);
    }
    // What the Credit Manager entered counts only after the Admin's OK.
    const a = await as('admin', '/expenses');
    for (const [what] of costs) {
      const waits = a.getByRole('listitem').filter({ hasText: `DUMMY ${what} of May` });
      await waits.getByRole('button', { name: 'OK', exact: true }).click();
      await waits.waitFor({ state: 'detached' });
    }
    for (const [who, [pay]] of Object.entries(PAID)) {
      const name = STAFF[who as keyof typeof PAID].name;
      await a.goto('/salary?tab=people');
      await a.getByRole('button', { name: `Open ${name}` }).locator('visible=true').first().click();
      const d = a.getByRole('dialog');
      await d.getByRole('button', { name: 'Set salary' }).click();
      await d.getByLabel(/^From month/).fill('2027-02');
      await d.getByRole('textbox', { name: /^Monthly salary/ }).fill(String(pay));
      await d.getByRole('button', { name: 'Save salary' }).click();
      await d.getByText(`${inr(pay * 100)} a month`).waitFor();
    }
    await a.goto('/salary?month=2027-02');
    for (const [who, [pay, days]] of Object.entries(PAID)) {
      const name = STAFF[who as keyof typeof PAID].name;
      await a.getByRole('button', { name: `Change ${name}` }).click();
      const d = a.getByRole('dialog');
      await d.getByRole('textbox', { name: /^Paid days/ }).fill(String(days));
      await d.getByRole('textbox', { name: /^Reason|^Why/ }).fill('DUMMY days from the office book');
      await d.getByRole('button', { name: 'Save', exact: true }).click();
      await d.waitFor({ state: 'detached' });
      const net = Math.round((pay * days) / 28) * 100;
      await seen(a, inr(net));
      expense += net;
    }
    await shot(a, 'A5-12-salaries');
    await a.getByRole('button', { name: 'Mark as paid' }).click();
    const d = a.getByRole('dialog');
    await d.getByRole('combobox', { name: /^Paid by/ }).selectOption('cash');
    await d.getByRole('combobox', { name: /^Branch/ }).selectOption({ label: 'Gandhipuram' });
    await d.getByRole('button', { name: 'Mark as paid' }).dblclick();
    await seen(a, 'Paid and locked');
    for (const who of Object.keys(PAID)) {
      const [slip] = await Promise.all([a.waitForResponse((r) => r.url().endsWith('/pdf')), a.getByRole('button', { name: `Pay slip of ${STAFF[who as keyof typeof PAID].name}` }).locator('visible=true').first().click()]);
      expect(slip.status(), who).toBe(200);
    }
  }, W);

  it('the profit of each month equals interest and charges less expenses, worked out separately', async () => {
    const a = await as('admin', '/expenses');
    const now = today().slice(0, 7);
    const table: string[] = [];
    for (const m of ['2027-02', '2027-03', '2027-04', '2027-05']) {
      const last = addDays(`${m === '2027-05' ? '2027-06' : `2027-0${Number(m.slice(6)) + 1}`}-01`, -1);
      const income = (earned[m] ?? 0) + (m === '2027-02' ? 15000 : 0);
      const spent = m === now ? expense : 0;
      const r = await read(a, `/reports/income_expenses?from=${m}-01&to=${last}`);
      const got = { income: paise(add(r.rows, 'income')), spent: paise(add(r.rows, 'expense')) };
      table.push(`${m}: income ${inr(income)}, expenses ${inr(spent)}, profit ${inr(income - spent)}`);
      expect(got, m).toEqual({ income, spent });
    }
    await a.goto('/expenses');
    const profit = (earned[now] ?? 0) - expense;
    await expect.poll(async () => (await a.locator('main').innerText()).replace(/\s+/g, ' ')).toContain(inr(Math.abs(profit)));
    await shot(a, 'A5-12-profit');
    // The whole period in one table: the app's own reports beside the sums of this file.
    const all = '?from=2027-02-01&to=2027-05-31';
    const [given, got, saved, books, owed] = await Promise.all([read(a, `/reports/disbursement${all}`), read(a, `/reports/daily_collection${all}`), read(a, `/reports/savings${all}`), read(a, `/reports/income_expenses${all}`), read(a, '/dashboard/summary')]);
    const sum = (f: (l: Loan) => number) => loans.reduce((t, l) => t + f(l), 0);
    const earnedAll = Object.values(earned).reduce((t, x) => t + x, 0) + 15000;
    const sides: Side[] = [
      ['Given', paise(given.totals.net_disbursed), sum((l) => l.amount * 100)],
      ['Collected for loans', paise(got.totals.net_collected), sum((l) => l.rows.reduce((t, r) => t + r.paid, 0))],
      ['Savings collected', paise(add(saved.rows, 'collected')), sum((l) => l.savings)],
      ['Savings given back', paise(add(saved.rows, 'returned')), sum((l) => l.returned)],
      ['Income', paise(add(books.rows, 'income')), earnedAll],
      ['Expenses', paise(add(books.rows, 'expense')), expense],
      ['Profit', paise(add(books.rows, 'income')) - paise(add(books.rows, 'expense')), earnedAll - expense],
      ['Still owed, principal', paise(owed.left.principal_outstanding), sum(principalLeft)],
    ];
    const line = ([what, app, hand]: Side) => `${what}: app ${inr(app)}, by hand ${inr(hand)}`;
    const words = `${table.join('\n')}\nAfter 55 payments, ${half?.day}\n${(half?.rows ?? []).map(line).join('\n')}\nThe whole period\n${sides.map(line).join('\n')}`;
    console.log(`[working month]\n${words}`);
    if (process.env.SCREENSHOTS) writeFileSync(join(process.env.SCREENSHOTS, 'money.txt'), words);
    for (const [what, app, hand] of [...(half?.rows ?? []), ...sides]) expect([what, app]).toEqual([what, hand]);
    expect(half).not.toBeNull();
  }, W);
});
