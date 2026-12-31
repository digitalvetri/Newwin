/**
 * The working month at New Win (A5 of docs/NEWWIN_FINAL.md, steps 1 to 12), from an empty database
 * with one Admin until every loan is closed. Everything is pressed and typed on the real screens;
 * the figures expected are worked out here by hand rules, never by the app's own code.
 * The clock is a test clock (clock.ts); the app has none. DUMMY people and money only.
 */
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createAdmin } from '../../../database/src/create-admin';
import { setAppRolePassword } from '../../../database/src/migrate';
import { loadTemplates } from '../../../database/src/templates';
import { freshDatabase } from '../../../database/tests/helpers';
import { buildApp } from '../src/app.factory';
import type { AppConfig } from '../src/config/config';
import { addDays, browserClock, goTo, installClock, minutes, restoreClock, today } from './clock';
import { ownerQuery, startPdfService, testConfig, type Harness } from './harness';
import { cardBack, dummySigner, qrPng, secureQrText } from './secure-qr';
import { shot, startScreens, type Page, type Screens } from './screens';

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
      await p.getByRole('button', { name: '+ New branch' }).click();
      await p.getByLabel(/^Branch name/).fill(name);
      await p.getByLabel(/^Short code/).fill(code);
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

  const same = p.getByLabel('Same as Aadhaar address');
  await same.check();
  await p.getByLabel('Years at this address').fill('6');
  await p.getByRole('combobox', { name: /^House/ }).selectOption('rented');
  await p.getByRole('button', { name: 'Save and next' }).click();
  await p.waitForURL(/part=family/);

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
 *  holiday moves its date one day earlier. Whole rupees, so plain integers are exact. */
interface Loan { who: Person; way: 'week' | 'fortnight' | 'month'; amount: number; times: number; how: 'cash' | 'bank_transfer' | 'upi'; id: string; no: string; rows: { due: string; principal: number; interest: number; paid: number }[]; savings: number; returned: number }
const PER_YEAR = { week: 52, fortnight: 26, month: 12 };
const plan = (n: number, way: Loan['way'], amount: number, times: number, how: Loan['how'] = 'cash'): Loan => {
  const interest = Math.floor((amount * 12 * times) / (100 * PER_YEAR[way]));
  const each = Math.floor((amount + interest) / times);
  const each_interest = Math.floor(interest / times);
  const rows = Array.from({ length: times }, (_x, i) => {
    const [y, m, d] = START.split('-').map(Number) as [number, number, number];
    let due = way === 'month' ? new Date(Date.UTC(y, m + i, d)).toISOString().slice(0, 10) : addDays(START, (i + 1) * (way === 'week' ? 7 : 14));
    if (due === HOLIDAY) due = addDays(due, -1);
    const last = i === times - 1;
    const int = last ? interest - each_interest * (times - 1) : each_interest;
    return { due, interest: int, principal: last ? amount - (each - each_interest) * (times - 1) : each - each_interest, paid: 0 };
  });
  return { who: people[n]!, way, amount, times, how, id: '', no: '', rows, savings: 0, returned: 0 };
};
const A = [plan(0, 'week', 10000, 10), plan(1, 'week', 10000, 10, 'upi'), plan(2, 'week', 10000, 10), plan(3, 'week', 10000, 10), plan(4, 'week', 10000, 10)];
const B = [plan(5, 'week', 12000, 12), plan(6, 'week', 15000, 10, 'bank_transfer'), plan(7, 'week', 10000, 12), plan(8, 'week', 12000, 10), plan(9, 'week', 15000, 12)];
const refused = plan(10, 'week', 10000, 10);
const single = plan(11, 'fortnight', 12000, 6);
const shop = plan(12, 'month', 12000, 3);
const loans = [...A, ...B, single, shop];
const inr = (n: number) => `₹${n.toLocaleString('en-IN')}`;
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
    await p.getByRole('button', { name: 'Correct it' }).click();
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
        expect(text, l.who.name).toContain(inr(l.amount));
        expect(text, l.who.name).toContain(inr(l.rows[0]!.principal + l.rows[0]!.interest));
        await g.getByRole('button', { name: end }).dblclick();
        await g.waitFor({ state: 'detached' });
      };
      if (l.how === 'upi') { await give('Save: did not go through'); await m.getByText('DUMMY: the bank returned it').waitFor(); }
      await give();
      await m.getByText(/^Paid /).first().waitFor();
      const rows = await ownerQuery(h, 'SELECT i.due_date::text AS due, i.principal_due::numeric::int AS principal, i.interest_due::numeric::int AS interest FROM repayment_instalments i JOIN repayment_schedules s ON s.id = i.schedule_id WHERE s.loan_id = $1 ORDER BY i.instalment_no', [l.id]);
      expect(rows, `${l.who.name}: the dates and amounts`).toEqual(l.rows.map(({ due, principal, interest }) => ({ due, principal, interest })));
    }
    // 6: a member with a running loan is refused another one.
    const p = await as('manager', `/sales/new/individual?customer=${A[0]!.who.id}`);
    await seen(p, /running loan|loan is still running|already has a loan/i);
    await shot(p, 'A5-06-running-loan');
  }, W);
});
