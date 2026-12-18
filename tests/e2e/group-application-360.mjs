// Slice 5 gate, browser side, at 360 px: a DUMMY field agent builds a group of five with
// different amounts, closes the browser on step 3 of 5, signs in again and resumes, then submits.
// The DUMMY admin starts the review and returns one member's amount; the agent sees only that
// field open, corrects it and resubmits. Complete DUMMY customers are made first through the
// same API the registration screens use (in-page calls, so the browser holds the session).
// Runs against the local Compose stack from a fresh start (the admin has not set up TOTP yet).
// Usage: node tests/e2e/group-application-360.mjs [baseUrl] [screenshotDir]
import { createRequire } from 'node:module';
import { createHmac } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const here = dirname(fileURLToPath(import.meta.url));
const base = process.argv[2] ?? 'http://127.0.0.1:8080';
const shots = process.argv[3] ?? join(here, 'screenshots-slice5');
const fixtures = join(here, '..', '..', 'apps', 'api', 'test', 'fixtures');
mkdirSync(shots, { recursive: true });

const AGENT = { phone: '9000000002', password: 'Dummy-Passw0rd-2026' }; // DUMMY demo logins
const ADMIN = { identifier: '9000000001', password: 'Dummy-Passw0rd-2026' };
const VIEWPORT = { width: 360, height: 740 };
const RUN = Date.now().toString().slice(-5);
const GROUP = `DUMMY Jasmine ${RUN}`;
const AMOUNTS = ['10000', '15000', '20000', '25000', '30000'];
const log = (m) => console.log(`[slice5] ${m}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let n = 0;
async function shot(page, name, width = 360) {
  const file = join(shots, `${String(++n).padStart(2, '0')}-${name}.png`);
  await page.screenshot({ path: file, fullPage: true });
  const overflow = await page.evaluate(() => document.scrollingElement.scrollWidth - window.innerWidth);
  if (overflow > 0) throw new Error(`${name}: page is ${overflow}px wider than the ${width}px screen`);
  log(`screenshot ${file} (no horizontal overflow)`);
}

function base32Decode(s) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const c of s.replace(/=+$/, '').toUpperCase()) bits += alphabet.indexOf(c).toString(2).padStart(5, '0');
  const out = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(out);
}
function totp(secret) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const mac = createHmac('sha1', secret).update(msg).digest();
  const o = mac[mac.length - 1] & 0x0f;
  return String((((mac[o] & 0x7f) << 24) | (mac[o + 1] << 16) | (mac[o + 2] << 8) | mac[o + 3]) % 1_000_000).padStart(6, '0');
}

/** Calls the API from inside the page, so the browser keeps the session cookie as it would for a user. */
async function api(page, method, path, body) {
  const r = await page.evaluate(async ([method, url, body]) => {
    const csrf = window.__csrf ?? null;
    const res = await fetch(url, { method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json', ...(csrf ? { 'X-CSRF-Token': csrf } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, text: await res.text() };
  }, [method, `/api/v1${path}`, body]);
  if (r.status >= 300) throw new Error(`${method} ${path}: ${r.status} ${r.text}`);
  return r.text ? JSON.parse(r.text).data : null;
}
/** Two-step upload (§27.11) from inside the page. */
async function upload(page, file, classification) {
  const bytes = [...readFileSync(join(fixtures, file))];
  return page.evaluate(async ([bytes, classification]) => {
    const csrf = window.__csrf;
    const blob = new Blob([new Uint8Array(bytes)], { type: 'image/png' });
    const link = await fetch('/api/v1/files/upload-url', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }, body: JSON.stringify({ file_name: 'card.png', mime_type: 'image/png', size_bytes: blob.size, classification }) });
    if (!link.ok) throw new Error(`upload-url ${link.status} ${await link.text()}`);
    const { data } = await link.json();
    const put = await fetch(data.upload_url, { method: 'PUT', credentials: 'same-origin', headers: { 'X-CSRF-Token': csrf, 'Content-Type': 'application/octet-stream' }, body: blob });
    if (!put.ok) throw new Error(`upload ${put.status} ${await put.text()}`);
    return (await put.json()).data.file_id;
  }, [bytes, classification]);
}

/** Signs in through the sign-in screen; keeps the CSRF token for in-page calls. */
async function signInAgent(browser, storageState) {
  const ctx = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 2, isMobile: true, hasTouch: true, ...(storageState ? { storageState } : {}) });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => { throw e; });
  await page.goto(`${base}/login`);
  const loginResponse = page.waitForResponse((r) => r.url().endsWith('/api/v1/auth/login'));
  await page.getByLabel('Mobile number or email').fill(AGENT.phone);
  await page.getByLabel('Password').fill(AGENT.password);
  await page.getByRole('button', { name: /sign in/i }).click();
  const body = await (await loginResponse).json();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
  await page.evaluate((t) => { window.__csrf = t; }, body.data.csrf_token);
  return { ctx, page, csrf: body.data.csrf_token };
}

/** A complete DUMMY customer (§15.3), registered through the API by the agent. */
async function completeCustomer(page, i, center) {
  const name = `DUMMY E2E ${RUN} Member ${i + 1}`;
  const c = await api(page, 'POST', '/customers', { full_name: name, date_of_birth: `198${i}-0${i + 1}-1${i}`, primary_mobile: `84${RUN}${String(i).padStart(3, '0')}`, branch_id: center.branch_id, center_id: center.id });
  const photo = await upload(page, 'card-masked.png', 'photo');
  await api(page, 'PATCH', `/customers/${c.id}`, { version: 1, gender: 'female', marital_status: 'married', occupation: 'DUMMY tailoring', photo_file_id: photo });
  for (const purpose of ['loan_processing', 'pan_verification']) await api(page, 'POST', '/consents', { customer_id: c.id, purpose, notice_version: 'DUMMY-v1', language: 'en', method: 'in_app' });
  await api(page, 'PUT', `/customers/${c.id}/address`, { street: 'DUMMY Street', city: 'DUMMY Town', state: 'Tamil Nadu', pin_code: '641001', residence_years: 5, ownership_status: 'rented' });
  for (const [type, file] of [['aadhaar_front', 'card-masked.png'], ['aadhaar_back', 'card-masked-x.png'], ['pan', 'card-masked-x.png']]) {
    const f = await upload(page, file, 'identity');
    await api(page, 'POST', `/customers/${c.id}/documents`, { document_type: type, file_id: f });
  }
  await api(page, 'POST', `/customers/${c.id}/income-assessments`, { area_type: 'rural', family_size: 4, earning_members: 2, dependent_members: 2, customer_monthly_income: '9000.00', household_annual_income: '180000.00', existing_loans: [], no_existing_loans: true, existing_monthly_obligations: '0.00' });
  await api(page, 'POST', `/customers/${c.id}/nominees`, { full_name: 'DUMMY Nominee', relationship: 'spouse', age: 40 });
  return { id: c.id, name };
}

function psql(sql) {
  return execFileSync('docker', ['exec', 'newwin-db-1', 'psql', '-U', 'postgres', '-d', 'newwin', '-At', '-F', ' | ', '-c', sql], { encoding: 'utf8' }).trim();
}

const browser = await chromium.launch();
try {
  // ---- Session 1: DUMMY customers, the group, the loan, three of five amounts ----
  let { ctx, page } = await signInAgent(browser);
  const centers = (await api(page, 'GET', '/centers?limit=200')).filter((c) => c.status === 'active');
  const center = centers[0];
  const people = [];
  for (let i = 0; i < 5; i++) people.push(await completeCustomer(page, i, center));
  log(`5 complete DUMMY customers registered in ${center.name}`);
  // PAN checks (required by the DUMMY product); the labelled mock answers "match".
  for (const p of people) {
    const prof = await api(page, 'GET', `/customers/${p.id}`);
    const consent = prof.consents.find((x) => x.purpose === 'pan_verification');
    await api(page, 'POST', '/verifications', { customer_id: p.id, verification_type: 'pan', consent_id: consent.id });
  }
  log('PAN checks started (MOCK provider)');

  await page.goto(`${base}/sales`);
  await page.getByRole('link', { name: /Group loan/ }).click();
  await page.getByRole('button', { name: 'New group' }).click();
  await page.getByLabel('Group name').fill(GROUP);
  await page.getByLabel('Center').selectOption(center.id);
  await page.getByLabel('Main location').fill('DUMMY Temple Street');
  await page.getByRole('button', { name: 'Create group' }).click();
  await page.getByRole('heading', { name: GROUP }).waitFor();
  for (const p of people) {
    await page.getByLabel('Find customer').fill(p.name);
    await page.getByRole('button', { name: 'Find' }).click();
    await page.getByRole('button', { name: 'Add', exact: true }).first().click();
    await page.getByText(p.name).first().waitFor();
  }
  await page.getByRole('button', { name: 'Make leader' }).first().click();
  await page.getByText('leader', { exact: true }).first().waitFor();
  await page.locator('input[type=file]').setInputFiles(join(fixtures, 'card-masked.png'));
  await page.getByText('Photo saved ✓').waitFor();
  await shot(page, 'step1-group-five-members-leader');
  await page.getByRole('button', { name: 'Continue' }).click();

  await page.getByLabel('Group total amount').fill('100000');
  await page.getByLabel('Duration').selectOption('25');
  await page.getByLabel('Purpose').fill('DUMMY working capital');
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await page.waitForURL(/\/sales\/applications\/[0-9a-f-]+\?step=members/);
  const appId = page.url().match(/applications\/([0-9a-f-]+)/)[1];
  log(`draft application ${appId} created`);
  for (let i = 0; i < 3; i++) {
    await page.getByLabel(`Amount for ${people[i].name}`).selectOption(`${AMOUNTS[i]}.00`);
    await page.getByText('All changes saved').waitFor();
  }
  await sleep(300);
  await shot(page, 'step3-three-of-five-saved');
  const state = await ctx.storageState();
  await ctx.close();
  log('browser closed on step 3 with 3 of 5 amounts entered');

  // ---- Session 2: sign in again (the phone kept its local storage), resume ----
  ({ ctx, page } = await signInAgent(browser, { cookies: [], origins: state.origins }));
  await page.goto(`${base}/sales?tab=draft`);
  await page.getByRole('link', { name: /^NWA-/ }).first().click();
  await page.waitForURL(new RegExp(`/sales/applications/${appId}`));
  const current = await page.locator('[aria-current="step"]').innerText();
  if (!current.includes('Members')) throw new Error(`resumed at "${current}", expected Members`);
  for (let i = 0; i < 3; i++) {
    const v = await page.getByLabel(`Amount for ${people[i].name}`).inputValue();
    if (v !== `${AMOUNTS[i]}.00`) throw new Error(`member ${i + 1} amount not kept: "${v}"`);
  }
  log(`resumed at "${current}" with the 3 saved amounts in place`);
  await shot(page, 'resumed-step3');
  for (let i = 3; i < 5; i++) {
    await page.getByLabel(`Amount for ${people[i].name}`).selectOption(`${AMOUNTS[i]}.00`);
    await page.getByText('All changes saved').waitFor();
  }
  await page.getByText('Amounts match the group total').waitFor();
  await page.getByRole('button', { name: 'Continue' }).click();
  // Virus scans run in the worker; wait until the checks list is clean.
  for (let tries = 0; ; tries++) {
    await page.getByRole('heading', { name: 'Before submitting' }).waitFor();
    await page.locator('[aria-label="Problems to fix"], :text("Everything needed is in place.")').first().waitFor();
    if (await page.getByText('Everything needed is in place.').isVisible()) break;
    if (tries > 30) throw new Error(`problems remain: ${await page.getByLabel('Problems to fix').innerText()}`);
    await sleep(2000);
    await page.reload();
  }
  await shot(page, 'step4-checks-clear');
  await page.getByRole('button', { name: 'Continue' }).click();
  await shot(page, 'step5-member-numbers');
  await page.getByRole('button', { name: 'Submit application' }).click();
  await page.getByText('Submitted. Each borrower').waitFor();
  await shot(page, 'submitted');
  const rows = psql(`SELECT a.application_no, m.member_application_no, m.requested_amount, a.status FROM application_members m JOIN loan_applications a ON a.id = m.application_id WHERE a.id = '${appId}' ORDER BY 2`);
  console.log(`[gate] submitted group of five (application_no | member_application_no | amount | status):\n${rows}`);
  if (rows.split('\n').length !== 5) throw new Error('expected 5 member rows');

  // ---- Admin: start review, return member 2's amount ----
  const admin = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const ap = await admin.newPage();
  await ap.goto(`${base}/login`);
  const s = await ap.evaluate(async (b) => (await (await fetch('/api/v1/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) })).json()).data, ADMIN);
  await ap.evaluate((t) => { window.__csrf = t; }, s.csrf_token);
  const setup = await api(ap, 'POST', '/auth/mfa/setup', {});
  await api(ap, 'POST', '/auth/mfa/setup', { code: totp(base32Decode(setup.secret)) });
  await ap.goto(`${base}/sales/applications/${appId}`);
  await ap.getByRole('button', { name: 'Start review' }).click();
  await ap.getByText('Return for correction').waitFor();
  await ap.getByLabel(`${people[1].name} Amount`).check();
  await ap.getByLabel('Reason the agent will see').fill('DUMMY: member 2 amount is too high for the income');
  await ap.getByRole('button', { name: 'Return to agent' }).click();
  await ap.getByText('Returned for correction').waitFor();
  log('admin returned the application with one flagged item');
  await admin.close();

  // ---- Agent: only the flagged field is open ----
  await page.goto(`${base}/sales/applications/${appId}?step=members`);
  await page.getByText('Returned for correction').waitFor();
  const flaggedSelect = page.getByLabel(`Amount for ${people[1].name}`);
  const lockedSelect = page.getByLabel(`Amount for ${people[2].name}`);
  if (await flaggedSelect.isDisabled()) throw new Error('flagged amount is locked');
  if (!(await lockedSelect.isDisabled())) throw new Error('unflagged amount is open');
  await shot(page, 'returned-only-flagged-open');
  await page.goto(`${base}/sales/applications/${appId}?step=loan`);
  if (!(await page.getByLabel('Duration').isDisabled())) throw new Error('unflagged duration is open');
  if (await page.getByLabel('Group total amount').isDisabled()) throw new Error('total (depends on the flagged amount) is locked');
  await shot(page, 'returned-loan-step-duration-locked');
  await page.getByLabel('Group total amount').fill('95000');
  await page.getByLabel('Group total amount').blur(); // leaving the field saves it
  await page.getByText('All changes saved').waitFor();
  await page.goto(`${base}/sales/applications/${appId}?step=members`);
  await page.getByLabel(`Amount for ${people[1].name}`).selectOption('10000.00');
  await page.getByText('All changes saved').waitFor();
  await page.getByText('Amounts match the group total').waitFor();
  await page.goto(`${base}/sales/applications/${appId}?step=submit`);
  await page.getByRole('button', { name: 'Resubmit application' }).click();
  await page.getByText('Submitted. Each borrower').waitFor();
  await shot(page, 'resubmitted');
  console.log(`[gate] history after resubmit:\n${psql(`SELECT action, from_status, to_status FROM approval_history WHERE application_id = '${appId}' ORDER BY id`)}`);
  await ctx.close();
  log('done');
} catch (e) {
  for (const c of browser.contexts()) for (const pg of c.pages()) await pg.screenshot({ path: join(shots, 'FAILED.png'), fullPage: true }).catch(() => undefined);
  throw e;
} finally {
  await browser.close();
}
