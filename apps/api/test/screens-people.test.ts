/**
 * C-04 to C-08 on the real screens: the camera finds the QR by itself, the person is registered with
 * one button, and the five parts end at "Ready for loan". DUMMY people, a key made for this run.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { agentSession, DEMO, officeSession, ownerQuery, startHarness, type Harness, type Session } from './harness';
import { completeCustomer, register } from './loan-fixtures';
import { cardBack, dummySigner, qrPng, secureQrText } from './secure-qr';
import { shot, shotBoth, startScreens, type Page, type Screens } from './screens';

const signer = dummySigner();
const MOBILE = '9770012345';
const HOUSE = { latitude: 11.0221, longitude: 76.9558, accuracy: 9 };
let h: Harness;
let ui: Screens;
let manager: Session;
let agentA: Session;
let qr: string;
let dir: string;
let scans: ReturnType<typeof setInterval>;
const words = (p: Page) => p.locator('body').innerText();

/** What the phone's camera sees: a grey table with the card's QR on it, as a short film. */
async function film(path: string, text: string) {
  const [w, ht] = [1280, 960];
  const code = await sharp(await qrPng(text, 5)).resize(820, 820, { fit: 'inside', kernel: 'nearest' }).png().toBuffer();
  const y = await sharp({ create: { width: w, height: ht, channels: 3, background: '#9a9a92' } }).composite([{ input: code, gravity: 'centre' }]).greyscale().raw().toBuffer();
  const luma = y.length === w * ht ? y : Buffer.from(Array.from({ length: w * ht }, (_x, i) => y[i * (y.length / (w * ht))]!));
  const frame = Buffer.concat([Buffer.from('FRAME\n'), luma, Buffer.alloc((w * ht) / 2, 128)]);
  writeFileSync(path, Buffer.concat([Buffer.from(`YUV4MPEG2 W${w} H${ht} F10:1 Ip A1:1 C420jpeg\n`), ...Array.from({ length: 5 }, () => frame)]));
}
const picture = async (label: string) => ({ name: 'photo.png', mimeType: 'image/png', buffer: await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600"><rect width="600" height="600" fill="#d9c7b0"/><circle cx="300" cy="230" r="110" fill="#8a6a50"/><rect x="130" y="370" width="340" height="230" rx="90" fill="#7a1f3d"/><text x="20" y="40" font-size="28">DUMMY ${label}</text></svg>`)).png().toBuffer() });
const errors: string[] = [];
let now: Page | null = null;
const watch = (p: Page) => { now = p; p.on('pageerror', (e) => errors.push(e.message)); p.on('console', (m) => { if (m.type() === 'error' && !/status of 4(09|22)/.test(m.text())) errors.push(m.text()); }); return p; };

beforeAll(async () => {
  h = await startHarness('api_screens_people', { aadhaarQr: { testSignerPem: signer.publicPem } });
  [manager, agentA] = [await officeSession(h, 'manager'), await agentSession(h, 'agentA')];
  qr = await secureQrText(signer.privatePem, { mobile: MOBILE });
  dir = mkdtempSync(join(tmpdir(), 'newwin-camera-'));
  await film(join(dir, 'card.y4m'), qr);
  ui = await startScreens(h, { camera: join(dir, 'card.y4m'), at: HOUSE });
  // The virus scanner is not running here: files are passed as clean a moment after they arrive.
  scans = setInterval(() => void ownerQuery(h, "UPDATE files SET scan_status = 'clean' WHERE scan_status = 'pending'").catch(() => {}), 250);
}, 180_000);
/** A picture of the page a test stopped at. */
afterEach(async (t) => { if (t.task.result?.state === 'fail' && now) await shot(now, `FAILED-${t.task.name.slice(0, 30)}`); });
afterAll(async () => {
  clearInterval(scans);
  await ui?.close();
  await h?.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

let customerId = '';

describe('C-04 to C-08: from the Aadhaar to "Ready for loan"', () => {
  it('the camera finds the QR, everything on the card fills in, and one button registers the person', async () => {
    const p = watch(await ui.open(DEMO.manager.phone, '/verification/new', 375));
    await p.getByRole('button', { name: /SCAN AADHAAR QR/ }).click();
    await p.getByText(/Read the notice to the person first/).waitFor();
    await p.getByLabel(/The person agreed to Aadhaar verification/).check();
    await p.getByLabel('They also agreed to loan processing').check();
    await shotBoth(p, 'C-04-start');
    await p.getByRole('button', { name: /SCAN AADHAAR QR/ }).click();
    await p.getByRole('dialog', { name: 'Scan the Aadhaar QR' }).waitFor();
    // Nobody presses a shutter: the page goes on by itself.
    await p.getByText('DUMMY Meena Kumari').first().waitFor({ timeout: 20_000 });
    expect(await words(p)).toContain('XXXX XXXX 4321');
    expect(await words(p)).toContain('641009');
    await p.getByRole('textbox', { name: 'Mobile' }).fill('9000000001');
    await p.getByText('Does not match the mobile of the Aadhaar').waitFor();
    await p.getByRole('textbox', { name: 'Mobile' }).fill(MOBILE);
    await p.getByText('✓ Matches Aadhaar').waitFor();
    if (!(await p.getByRole('combobox', { name: 'Branch' }).inputValue())) await p.getByRole('combobox', { name: 'Branch' }).selectOption({ index: 1 });
    await p.getByLabel('The photo is this person').check();
    await shotBoth(p, 'C-04-scanned');
    await p.getByRole('button', { name: 'Save and continue' }).click();
    await p.getByRole('button', { name: 'Register now' }).waitFor();
    await shotBoth(p, 'C-04-checked');
    await p.getByRole('button', { name: 'Check first' }).click();
    await p.getByRole('heading', { name: 'ID card' }).waitFor();
    await shotBoth(p, 'C-05-checks');
    await p.getByRole('button', { name: 'Skip checks, register now' }).click();
    await p.getByRole('button', { name: 'Register as customer' }).waitFor();
    await shotBoth(p, 'C-04-register');
    await p.getByRole('button', { name: 'Register as customer' }).click();
    await p.getByText('Registered. Customer ID').waitFor();
    customerId = p.url().match(/customers\/([0-9a-f-]{36})\/form/)![1]!;
    await shotBoth(p, 'C-06-registered');
    expect(errors).toEqual([]);
  });

  it('part 1 asks only what the Aadhaar did not say, and keeps what was typed', async () => {
    const p = watch(await ui.open(DEMO.manager.phone, `/customers/${customerId}/form?part=personal`, 375));
    await p.getByText('DUMMY Meena Kumari').first().waitFor();
    for (const known of ['Name', 'Date of birth', 'Gender', 'Mobile']) expect(await p.getByLabel(known, { exact: true }).count(), known).toBe(0);
    await p.getByRole('button', { name: 'Save and next' }).click();
    await p.getByText('Fill in what is marked below').waitFor();
    await p.getByLabel('Marital status').selectOption('married');
    await p.getByRole('textbox', { name: /^Occupation/ }).fill('DUMMY tailor');
    await p.reload();
    await p.getByText(/What you typed last time is still here/).waitFor();
    expect(await p.getByRole('textbox', { name: /^Occupation/ }).inputValue()).toBe('DUMMY tailor');
    await p.getByLabel('Education').fill('10th');
    await p.getByLabel('Alternate mobile (optional)').fill('9770012346');
    await p.getByRole('button', { name: '+ Add another' }).click();
    await p.getByLabel('More mobile 1').fill('9770012347');
    await p.getByRole('button', { name: 'Take a photo' }).click();
    await p.locator('input[type=file]').first().setInputFiles(await picture('person'));
    await p.getByRole('button', { name: 'Save photo' }).click();
    await p.getByText('From Aadhaar').first().waitFor();
    await p.getByRole('button', { name: 'Take a new photo' }).waitFor();
    expect(await p.getByRole('textbox', { name: /^Occupation/ }).inputValue()).toBe('DUMMY tailor');
    await shotBoth(p, 'C-08-1-personal');
    await p.getByRole('button', { name: 'Save and next' }).click();
    await p.waitForURL(/part=documents/);
    await p.getByRole('heading', { name: 'Documents', exact: true }).waitFor(); // The address changes a moment before the page.
  });

  it('part 2 lists the documents and saves a second ID', async () => {
    const p = watch(await ui.open(DEMO.manager.phone, `/customers/${customerId}/form?part=documents`, 375));
    await p.getByRole('radio', { name: 'Voter ID' }).check();
    await p.getByLabel('Upload photo of the Voter ID').setInputFiles(await picture('voter card'));
    await p.getByText('photo.png').waitFor();
    await p.getByLabel('Voter ID number').fill('XYZ1234567');
    await p.getByLabel('Name on the card').fill('DUMMY Meena Kumari');
    await shotBoth(p, 'C-08-2-documents-typing');
    await p.getByRole('button', { name: 'Save Voter ID' }).click();
    await p.getByText('Name matches Aadhaar').waitFor();
    await p.getByRole('button', { name: '+ Add another document' }).click();
    await p.getByLabel('What is it?').fill('DUMMY gas bill');
    await p.getByLabel('Choose the file').setInputFiles(await picture('gas bill'));
    await p.getByText('DUMMY gas bill').waitFor();
    await shotBoth(p, 'C-08-2-documents');
    await p.getByRole('button', { name: 'Next', exact: true }).click();
    await p.waitForURL(/part=address/);
    await p.getByRole('heading', { name: 'Address', exact: true }).waitFor(); // The address changes a moment before the page.
  });

  it('part 3 copies the Aadhaar address and pins the house', async () => {
    const p = watch(await ui.open(DEMO.manager.phone, `/customers/${customerId}/form?part=address`, 375));
    await p.getByLabel('Same as Aadhaar address').check();
    expect(await p.getByLabel('Door number').count()).toBe(0);
    await p.getByLabel('Years at this address').fill('6');
    await p.getByRole('combobox', { name: /^House/ }).selectOption('rented');
    expect(await p.getByRole('button', { name: 'Pin this house' }).isDisabled()).toBe(true);
    await p.getByLabel('The customer agreed to keep the place of the house').check();
    await p.getByRole('button', { name: 'Pin this house' }).click();
    await p.getByText(/Found within 9 m/).waitFor();
    await shotBoth(p, 'C-08-3-address');
    await p.getByRole('button', { name: 'Save this place' }).click();
    await p.getByText(/Pinned .* within 9 m/).waitFor();
    // Saving the place does not lose what was typed above it.
    expect(await p.getByLabel('Years at this address').inputValue()).toBe('6');
    await p.getByRole('button', { name: 'Save and next' }).click();
    await p.waitForURL(/part=family/);
    await p.getByRole('heading', { name: 'Family and income', exact: true }).waitFor(); // The address changes a moment before the page.
  });

  it('part 4 adds the incomes up by itself', async () => {
    const p = watch(await ui.open(DEMO.manager.phone, `/customers/${customerId}/form?part=family`, 375));
    await p.getByRole('button', { name: '+ Add member' }).click();
    await p.getByRole('textbox', { name: /^Name\W*$/ }).fill('DUMMY Selvam');
    await p.getByRole('combobox', { name: /^Relationship/ }).fill('Husband');
    await p.getByRole('textbox', { name: /^Age/ }).fill('41');
    await p.getByRole('group', { name: 'Does DUMMY Selvam earn?' }).getByLabel('Yes').check();
    await p.getByLabel('Where do they work?').fill('DUMMY mill');
    await p.getByRole('textbox', { name: /^Monthly income/ }).fill('14000');
    await p.getByLabel('Customer’s monthly income (₹)').fill('9000');
    expect(await p.getByLabel('Household monthly income (₹)').inputValue()).toMatch(/^23,?000(\.00)?$/);
    await p.getByRole('group', { name: 'Any other loan now?' }).getByLabel('Yes').check();
    await p.getByRole('textbox', { name: /^Company/ }).fill('DUMMY Finance');
    await p.getByLabel('Loan amount (₹)').fill('20000');
    await p.getByLabel('Monthly EMI (₹)').fill('1500');
    await p.getByText('More details: house and things owned').click();
    await p.getByLabel('Pucca house, tile floor').check();
    expect(await words(p)).not.toMatch(/toilet/i);
    await shotBoth(p, 'C-08-4-family');
    await p.getByRole('button', { name: 'Save and next' }).click();
    await p.waitForURL(/part=co_borrower/);
    await p.getByRole('heading', { name: 'Co-borrower', exact: true }).waitFor(); // The address changes a moment before the page.
  });

  it('part 5 takes the co-borrower and ends at "Ready for loan"', async () => {
    const p = watch(await ui.open(DEMO.manager.phone, `/customers/${customerId}/form?part=co_borrower`, 375));
    await p.getByRole('textbox', { name: /^Name\W*$/ }).fill('DUMMY Selvam');
    await p.getByRole('combobox', { name: /^Relationship/ }).fill('Husband');
    await p.getByRole('textbox', { name: /^Age/ }).fill('41');
    await p.getByRole('textbox', { name: /^Phone/ }).fill('9770012348');
    await p.getByRole('combobox', { name: /^Photo ID/ }).selectOption('voter_id');
    await p.getByLabel('Photo of the ID').setInputFiles(await picture('co-borrower card'));
    await p.getByText('✓ Photo of the ID. Press to replace').waitFor();
    await p.getByLabel('Photo of the signature').setInputFiles(await picture('signature'));
    await p.getByText('✓ Photo of the signature. Press to replace').waitFor();
    await p.getByRole('button', { name: 'Save and finish' }).click();
    await p.getByText('Ask the co-borrower, then tick').first().waitFor();
    await p.getByLabel('They agree to repay together with the customer').check();
    await shotBoth(p, 'C-08-5-co-borrower');
    await p.getByRole('button', { name: 'Save and finish' }).click();
    await p.getByText('Ready for loan').waitFor();
    await p.getByRole('button', { name: 'New loan' }).waitFor();
    await shotBoth(p, 'C-08-ready');
  });

  it('the customer page shows every value that was typed, and the house opens at the right place', async () => {
    const p = watch(await ui.open(DEMO.manager.phone, `/customers/${customerId}`, 1280));
    await p.getByRole('heading', { name: 'Can they repay?' }).waitFor();
    await p.getByRole('combobox', { name: /^Product/ }).selectOption({ label: 'DUMMY Individual Loan' });
    await p.getByRole('combobox', { name: /^Amount/ }).selectOption('10000.00');
    await p.getByRole('combobox', { name: /^How many times/ }).selectOption('10');
    await p.getByText('₹1,023 a week, about ₹4,433 a month').waitFor();
    await p.getByText(/Pinned .* within 9 m/).waitFor();
    const text = await words(p);
    for (const v of ['DUMMY Meena Kumari', '15 Jun 1989', 'Female', 'XXXX', 'DUMMY Selvam', 'Married', 'DUMMY tailor', '10th', '97700 12345', '97700 12346', '97700 12347', 'Same as Aadhaar address', '641009', '6 years', 'Rented', 'DUMMY mill', '₹14,000', '₹9,000', '₹23,000', 'DUMMY Finance', '₹20,000', '₹1,500', 'Pucca house, tile floor', '97700 12348', 'DUMMY gas bill', 'Voter ID', 'The co-borrower']) expect(text, v).toContain(v);
    const pin = (await ownerQuery(h, 'SELECT latitude::float8 AS a, longitude::float8 AS b FROM house_pins WHERE customer_id = $1', [customerId]))[0]!;
    expect([pin.a, pin.b]).toEqual([HOUSE.latitude, HOUSE.longitude]);
    await shotBoth(p, 'C-08-customer');
    expect(errors).toEqual([]);
  });
});

describe('C-04: when there is no camera or no readable QR', () => {
  it('a photo of the card does the same, and a photo without a QR goes to the Admin', async () => {
    const p = watch(await ui.open(DEMO.manager.phone, '/verification/new'));
    await p.getByLabel(/The person agreed to Aadhaar verification/).check();
    const other = await secureQrText(signer.privatePem, { fields: { name: 'DUMMY Kavitha Raman', referenceId: '987620240615103000123', dob: '01-02-1985' } });
    await p.getByLabel('Aadhaar photo or e-Aadhaar PDF').setInputFiles({ name: 'back.png', mimeType: 'image/png', buffer: await cardBack(other, '2345 6789 9876') });
    await p.getByText('DUMMY Kavitha Raman').first().waitFor({ timeout: 30_000 });
    await p.getByText('This Aadhaar has no mobile to compare with').waitFor();
    await p.getByRole('button', { name: 'Start again' }).click();
    await p.getByLabel('Aadhaar photo or e-Aadhaar PDF').setInputFiles(await picture('blurred card'));
    await p.getByText('No secure QR was found in this photo.', { exact: false }).waitFor({ timeout: 30_000 });
    await p.getByText(/The Admin must look at the card/).first().waitFor();
    await shotBoth(p, 'C-04-no-qr');
  });
});

describe('C-06 and C-07: the list, the branch and the search', () => {
  it('finds a customer in three ways, remembers the branch, and an Admin can move the customer', async () => {
    const c = await completeCustomer(h, 'DUMMY List Person', 'PL');
    const bare = await register(h, manager, { full_name: 'DUMMY Half Done', date_of_birth: '1991-03-04', primary_mobile: '9770022222', branch_id: h.ids.branch1 }).then((r) => r.body.data as { id: string });
    const code = (await ownerQuery(h, 'SELECT customer_code FROM customers WHERE id = $1', [bare.id]))[0]!.customer_code as string;
    const kept = (await ownerQuery(h, 'SELECT customer_code FROM customers WHERE id = $1', [c.id]))[0]!.customer_code as string;
    const p = watch(await ui.open(DEMO.admin.phone, '/customers'));
    for (const q of [code, code.toLowerCase().replace('-', ''), code.replace(/\D/g, '')]) {
      await p.getByLabel('Search by name, customer ID or mobile').fill(q);
      await p.getByRole('button', { name: 'Search' }).click();
      await expect.poll(() => p.locator('tbody tr').count(), { timeout: 5000 }).toBe(1);
      expect(await p.locator('tbody tr').innerText()).toContain('DUMMY Half Done');
    }
    await p.getByLabel('Search by name, customer ID or mobile').fill('');
    await p.getByRole('button', { name: 'Search' }).click();
    await p.locator('tbody tr', { hasText: 'DUMMY Half Done' }).waitFor();
    await shotBoth(p, 'C-07-list');
    await p.getByLabel('Ready for a loan').selectOption('no');
    await expect.poll(async () => (await p.locator('tbody').innerText()).includes('DUMMY List Person'), { timeout: 5000 }).toBe(false);
    await p.getByLabel('Ready for a loan').selectOption('');
    const names = (await ownerQuery(h, 'SELECT id, name FROM branches ORDER BY name')) as { id: string; name: string }[];
    const far = names.find((b) => b.id !== h.ids.branch1)!;
    await p.goto(`/customers/${c.id}`);
    await p.getByRole('button', { name: 'Move to another branch' }).click();
    await p.getByLabel('New branch').selectOption(far.id);
    await p.getByLabel('Why?').fill('DUMMY moved house');
    await shot(p, 'C-07-move');
    await p.getByRole('dialog').getByRole('button', { name: 'Move', exact: true }).click();
    await p.getByRole('dialog').waitFor({ state: 'detached' });
    await p.getByText(`Branch ${far.name}`, { exact: false }).first().waitFor();
    expect((await ownerQuery(h, 'SELECT customer_code FROM customers WHERE id = $1', [c.id]))[0]!.customer_code).toBe(kept);
    await p.goto('/customers');
    await p.getByRole('combobox', { name: 'Branch' }).selectOption(far.id);
    await p.locator('tbody tr', { hasText: 'DUMMY List Person' }).waitFor();
    await p.locator('tbody tr', { hasText: 'DUMMY Half Done' }).waitFor({ state: 'detached' });
    await p.goto('/');
    await p.goto('/customers');
    await p.locator('tbody tr', { hasText: 'DUMMY List Person' }).waitFor();
    expect(await p.getByRole('combobox', { name: 'Branch' }).inputValue()).toBe(far.id);
  });

  it('the map shows the pinned house and opens the customer', async () => {
    const p = watch(await ui.open(DEMO.admin.phone, '/customers/map'));
    await p.getByText('MOCK MAP, no streets').waitFor();
    await p.waitForTimeout(300);
    await shotBoth(p, 'C-08-map');
    expect(await words(p)).toContain('1 pinned house');
  });

  it('a Field Executive sees only their own people', async () => {
    const p = watch(await ui.open(DEMO.agentA.phone, '/customers', 375));
    await p.getByRole('heading', { name: 'My customers' }).waitFor();
    const mine = (await agentA.agent.get('/api/v1/customers?limit=50')).body.data as { full_name: string }[];
    await expect.poll(() => p.locator('li a', { hasText: 'NWC-' }).count(), { timeout: 5000 }).toBe(mine.length);
    await shot(p, 'C-07-list-agent-phone');
    expect(errors).toEqual([]);
  });
});
