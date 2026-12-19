// Slice 3 gate (Appendix C): "Registration is completed on a 360 px screen, with the draft closed
// and resumed." Runs against the local Compose stack (infra/docker/dev-up.sh) as DUMMY Agent A.
// Usage: node tests/e2e/registration-360.mjs [baseUrl] [screenshotDir]
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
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

async function saveStep(page, nextStep, button = 'Save and continue') {
  await page.getByRole('button', { name: button }).click();
  if (nextStep) await page.waitForURL(new RegExp(`step=${nextStep}`));
}

/** Draws a black box on the uploader's canvas, from (x0,y0) to (x1,y1) as fractions of its size. */
async function drawBox(page, label, [x0, y0, x1, y1]) {
  const canvas = page.locator(`input[aria-label="Choose ${label}"] ~ canvas`);
  await canvas.scrollIntoViewIfNeeded();
  const b = await canvas.boundingBox();
  await page.mouse.move(b.x + b.width * x0, b.y + b.height * y0);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width * x1, b.y + b.height * y1, { steps: 4 });
  await page.mouse.up();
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
  // Decision 0012: step 1 reads the Aadhaar (consent first), step 2 is the filled form to check.
  await page.getByLabel('The person agreed to Aadhaar verification').check();
  await page.getByLabel('Front photo').setInputFiles(join(fixtures, 'card-masked.png'));
  await page.getByLabel('Back photo (with the QR)').setInputFiles(join(fixtures, 'card-masked-x.png'));
  await shot(page, 'step1-read-aadhaar');
  await page.getByRole('button', { name: 'Read Aadhaar' }).click();
  await page.getByText('Step 2 of 2').waitFor();
  await page.getByLabel('Full name (as on Aadhaar)').fill(NAME);
  await page.getByLabel('Date of birth').fill('1989-06-15');
  await page.getByLabel('Mobile').fill(`8${Date.now().toString().slice(-9)}`);
  await page.locator('select').nth(2).locator('option').first().waitFor({ state: 'attached' });
  await shot(page, 'step2-check-details');
  await page.getByRole('button', { name: 'Save walk-in and upload Aadhaar' }).click();
  await page.waitForURL(/\/verification\/[0-9a-f-]{36}$/);
  const walkInId = page.url().split('/').pop();
  await page.getByRole('button', { name: 'Verify Aadhaar' }).click();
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
  await page.waitForURL(/customers\/[0-9a-f-]{36}\/register/);
  const customerId = page.url().match(/customers\/([0-9a-f-]{36})/)[1];
  log(`walk-in registered: customer ${customerId}`);

  await page.getByLabel('Gender').selectOption('female');
  await page.getByLabel('Marital status').selectOption('married');
  await page.getByLabel('Occupation').fill('DUMMY Tailoring');
  await shot(page, 'step2-personal');
  await saveStep(page, 'consent');

  await page.getByText('DUMMY NOTICE – NOT LEGAL TEXT').waitFor();
  await page.getByText('Location (GPS) at the home').click();
  await shot(page, 'step3-consent');
  await saveStep(page, 'address');

  await page.getByRole('button', { name: 'Save and close' }).click();
  await page.waitForURL(`${base}/customers`);
  await shot(page, 'draft-closed');
  await ctx.close();
  log('draft closed and the browser session ended');

  // ---- Session 2: sign in again, find the draft, resume where it stopped ----
  ({ ctx, page } = await signIn(browser));
  await page.goto(`${base}/customers`);
  await page.getByLabel('Search by name, customer ID or mobile').fill(NAME);
  await page.getByRole('button', { name: 'Search' }).click();
  await page.getByRole('link', { name: /^NWC-/ }).first().click();
  await page.getByRole('button', { name: 'Continue registration' }).click();
  await page.waitForURL(new RegExp(`/customers/${customerId}/register`));
  const current = await page.locator('[aria-current="step"]').innerText();
  if (!current.includes('Address')) throw new Error(`resumed at "${current}", expected the Address step`);
  log(`resumed at the first unfinished step: "${current}"`);
  await shot(page, 'resumed-at-address');

  await page.getByLabel('Street').fill('DUMMY Street');
  await page.getByLabel('City').fill('Coimbatore');
  await page.getByLabel('PIN code').fill('641001');
  await page.getByLabel('Years at this address').fill('5');
  await page.getByLabel('Ownership').selectOption('rented');
  await saveStep(page, 'identity');

  // Identity: an unmasked card is refused by the server even with a box drawn in the wrong place.
  await page.getByLabel('Aadhaar: last four digits only').fill('0124');
  await page.getByLabel('Choose Aadhaar front').setInputFiles(join(fixtures, 'card-unmasked.png'));
  await drawBox(page, 'Aadhaar front', [0.02, 0.02, 0.1, 0.1]);
  await page.getByRole('button', { name: 'Upload masked image' }).first().click();
  await page.getByText('Mask the first eight Aadhaar digits before uploading').waitFor();
  log('server refused the unmasked Aadhaar front (unmasked_aadhaar)');
  await shot(page, 'step5-unmasked-refused');
  await page.getByLabel('Choose Aadhaar front').setInputFiles(join(fixtures, 'card-masked.png'));
  await drawBox(page, 'Aadhaar front', [0.05, 0.55, 0.12, 0.6]);
  await page.getByRole('button', { name: 'Upload masked image' }).first().click();
  await page.getByText('Aadhaar front saved.').waitFor();
  await page.getByLabel('Choose Aadhaar back').setInputFiles(join(fixtures, 'card-masked-x.png'));
  await drawBox(page, 'Aadhaar back', [0.05, 0.55, 0.12, 0.6]);
  await page.getByRole('button', { name: 'Upload masked image' }).first().click();
  await page.getByText('Aadhaar back saved.').waitFor();
  await page.getByLabel('Choose Customer photograph').setInputFiles(join(fixtures, 'card-masked.png'));
  await page.getByRole('button', { name: 'Upload', exact: true }).last().click();
  await page.getByText('Photograph saved.').waitFor();
  await shot(page, 'step5-identity');
  await saveStep(page, 'household');

  await page.getByLabel('Member 1 name').fill('DUMMY Murugan');
  await page.getByLabel('Member 1 relationship').fill('Husband');
  await page.getByLabel('Member 1 age').fill('38');
  await page.getByText('Earns', { exact: true }).click();
  await page.getByText('Pucca with slab').click();
  await page.getByText('gas cylinder').click();
  await page.getByLabel("Customer's monthly income").fill('9000.00');
  await page.getByLabel('Household annual income').fill('180000.00');
  await shot(page, 'step6-household');
  await saveStep(page, 'nominee');

  await page.getByLabel('Nominee name').fill('DUMMY Nominee Son');
  await page.getByLabel('Relationship').fill('Son');
  await page.getByRole('textbox', { name: 'Age *', exact: true }).fill('19');
  await shot(page, 'step7-nominee');
  await page.getByRole('button', { name: 'Save and finish' }).click();
  await page.waitForURL(`${base}/customers/${customerId}`);
  await page.getByText('Complete', { exact: true }).waitFor();
  await shot(page, 'profile-complete');
  log(`registration complete for ${customerId}; profile shows "Registration: Complete"`);
  await ctx.close();
} finally {
  await browser.close();
}
