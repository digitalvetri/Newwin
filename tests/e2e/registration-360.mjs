// Slice 3 gate (Appendix C): "Registration is completed on a 360 px screen, with the draft closed
// and resumed." Runs against the local Compose stack (infra/docker/dev-up.sh) as DUMMY Agent A.
// Usage: node tests/e2e/registration-360.mjs [baseUrl] [screenshotDir]
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const here = dirname(fileURLToPath(import.meta.url));
const base = process.argv[2] ?? 'http://127.0.0.1:8080';
const shots = process.argv[3] ?? join(here, 'screenshots');
const fixtures = join(here, '..', '..', 'apps', 'api', 'test', 'fixtures');
mkdirSync(shots, { recursive: true });

const AGENT = { phone: '9000000002', password: 'Dummy-Passw0rd-2026' }; // DUMMY demo login
const ADMIN = { phone: '9000000001', password: 'Dummy-Passw0rd-2026' }; // DUMMY demo login
const NAME = `DUMMY Selvi ${Date.now().toString().slice(-5)}`;
const VIEWPORT = { width: 360, height: 740 };
const log = (m) => console.log(`[360px] ${m}`);

let n = 0;
async function shot(page, name) {
  const file = join(shots, `${String(++n).padStart(2, '0')}-${name}.png`);
  await page.screenshot({ path: file, fullPage: true });
  const overflow = await page.evaluate(() => document.scrollingElement.scrollWidth - window.innerWidth);
  if (overflow > 0) throw new Error(`${name}: page is ${overflow}px wider than the 360px screen`);
  log(`screenshot ${file} (no horizontal overflow)`);
}

async function signIn(browser) {
  const ctx = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => { throw e; });
  await page.goto(`${base}/login`);
  await page.getByLabel('Mobile number or email').fill(AGENT.phone);
  await page.getByLabel('Password').fill(AGENT.password);
  await page.getByRole('button', { name: /sign in/i }).click();
  const refused = page.getByRole('alert').first();
  await Promise.race([page.waitForURL((u) => !u.pathname.startsWith('/login')), refused.waitFor()]);
  if (page.url().includes('/login')) throw new Error(`sign-in refused: ${await refused.innerText()} (5 sign-ins per account per 15 minutes, §4.4)`);
  return { ctx, page };
}

const browser = await chromium.launch();
try {
  // ---- Session 1: start, then close the draft half-way ----
  let { ctx, page } = await signIn(browser);
  await page.goto(`${base}/customers`);
  await shot(page, 'customers-list');
  // Decision 0011: a person is verified as a walk-in first, then registered.
  await page.getByRole('button', { name: '+ New walk-in' }).click();
  await page.waitForURL(`${base}/verification/new`);
  // Decision 0022: reading the Aadhaar fills the form. These DUMMY cards have no Aadhaar QR, so an admin checks.
  await page.getByLabel('The person agreed to Aadhaar verification').check();
  await page.getByLabel('Front photo').setInputFiles(join(fixtures, 'card-masked.png'));
  await page.getByLabel('Back photo (with the QR)').setInputFiles(join(fixtures, 'card-masked-x.png'));
  await shot(page, 'step1-read-aadhaar');
  await page.getByRole('button', { name: 'Read Aadhaar' }).click();
  await page.getByLabel('Full name (as on Aadhaar)').fill(NAME);
  await page.getByLabel('Date of birth').fill('1989-06-15');
  await page.getByLabel('Gender').selectOption('female');
  await page.getByLabel('Street').fill('DUMMY Street');
  await page.getByLabel('City').fill('Coimbatore');
  await page.getByLabel('State').fill('Tamil Nadu');
  await page.getByLabel('PIN code').fill('641001');
  await page.getByRole('textbox', { name: /^Mobile/ }).fill(`8${Date.now().toString().slice(-9)}`);
  await page.getByLabel('Center').locator('option').first().waitFor({ state: 'attached' });
  await shot(page, 'step1-check-details');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForURL(/\/verification\/[0-9a-f-]{36}$/);
  const walkInId = page.url().split('/').pop();
  await page.getByText('Waiting for an admin to review the Aadhaar.').waitFor();
  await shot(page, 'walk-in-in-review');

  // DUMMY Admin accepts the manual review in its own browser.
  const adminCtx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const ap = await adminCtx.newPage();
  await ap.goto(`${base}/login`);
  await ap.getByLabel('Mobile number or email').fill(ADMIN.phone);
  await ap.getByLabel('Password').fill(ADMIN.password);
  await ap.getByRole('button', { name: /sign in/i }).click();
  await ap.waitForURL((u) => !u.pathname.startsWith('/login'));
  await ap.goto(`${base}/verification/${walkInId}`);
  await ap.getByLabel('Remarks').fill('DUMMY: name, DOB and photo match');
  await ap.getByRole('button', { name: 'Accept' }).click();
  await ap.getByText('Aadhaar verified').waitFor();
  await adminCtx.close();
  log('admin accepted the walk-in Aadhaar');

  await page.reload();
  await page.getByRole('button', { name: 'Register as customer →' }).click();
  await page.waitForURL(/customers\/[0-9a-f-]{36}\/complete/);
  const customerId = page.url().match(/customers\/([0-9a-f-]{36})/)[1];
  log(`walk-in registered: customer ${customerId}`);
  await page.getByText('Only these are left').waitFor();

  // The photo is the one thing this card could not give. Save it, then close the draft half-way.
  await page.getByLabel('Choose Customer photograph').setInputFiles(join(fixtures, 'card-masked.png'));
  await page.getByRole('button', { name: 'Upload', exact: true }).click();
  await page.getByLabel('Choose Customer photograph').waitFor({ state: 'detached' });
  await ctx.close();
  log('draft closed and the browser session ended');

  // ---- Session 2: sign in again, find the draft, finish it ----
  ({ ctx, page } = await signIn(browser));
  await page.goto(`${base}/customers`);
  await page.getByLabel('Search by name, customer ID or mobile').fill(NAME);
  await page.getByRole('button', { name: 'Search' }).click();
  await page.getByRole('link', { name: /^NWC-/ }).first().click();
  await page.getByRole('button', { name: 'Complete registration' }).click();
  await page.waitForURL(new RegExp(`/customers/${customerId}/complete`));
  const last4 = page.getByLabel('Aadhaar: last four digits only');
  await page.getByText('Photo saved').or(last4).first().waitFor();
  if ((await page.getByLabel('Choose Customer photograph').count()) > 0) throw new Error('the saved photo is asked for again');
  log('resumed: the photo is saved and only the missing details are asked');
  // Left for this section: the PAN, and the last four digits when they could not be read from the card.
  if (await last4.isVisible()) {
    const panFile = page.getByLabel(/^PAN card/);
    if (await panFile.isVisible()) {
      await panFile.setInputFiles({ name: 'dummy-pan.png', mimeType: 'image/png', buffer: readFileSync(join(fixtures, 'card-masked.png')) });
      await panFile.waitFor({ state: 'detached' });
    }
    if (await page.getByText('Never type the full number').isVisible()) await last4.fill('1234');
    await page.getByRole('textbox', { name: /^PAN/ }).fill(`ABCPD${Date.now().toString().slice(-4)}F`);
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await page.getByText('Photo saved').waitFor();
  }
  const field = (name) => page.getByLabel(name).first();
  await field('Marital status').selectOption('married');
  await field('Occupation').fill('DUMMY Tailoring');
  await field('Years at this address').fill('5');
  await field('The house is').selectOption('rented');
  await field('House type').selectOption('pucca_with_slab');
  await field('Area').selectOption('rural');
  await field('Family size').fill('4');
  await field('How many of them earn').fill('2');
  await field('Own income a month').fill('9000');
  await field('Whole family’s income a year').fill('180000');
  await field('Any other loan now?').selectOption('no');
  await field('Nominee name').fill('DUMMY Nominee Son');
  await field('Relationship').fill('Son');
  await field('Nominee age').fill('19');
  for (const box of await page.getByRole('group', { name: 'Consent' }).getByRole('checkbox').all()) await box.check();
  await shot(page, 'quick-form-filled');
  await page.getByRole('button', { name: 'Save and finish' }).click();
  await page.getByText('Only these are left').waitFor({ state: 'detached' });
  await page.goto(`${base}/customers/${customerId}`);
  await page.getByText('Complete', { exact: true }).waitFor();
  await shot(page, 'profile-complete');
  log(`registration complete for ${customerId}; profile shows "Registration: Complete"`);
  await ctx.close();
} finally {
  await browser.close();
}
