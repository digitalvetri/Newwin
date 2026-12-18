// Decision 0009, browser side: the DUMMY admin registers a borrower in a new center that no agent
// serves, opens a new individual loan and is asked to choose the field agent; saving without one is
// refused under the field; choosing Agent A creates the application. The admin then starts the PAN
// check from "Before submitting" and finds the borrower in the Verification queue. A second
// borrower in a center served by one agent gets that agent filled in. Screenshots at 1280 and 360.
// Runs against the local Compose stack from a fresh start (the admin has not set up TOTP yet).
// Usage: node tests/e2e/admin-application-agent.mjs [baseUrl] [screenshotDir]
import { createRequire } from 'node:module';
import { createHmac } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const here = dirname(fileURLToPath(import.meta.url));
const base = process.argv[2] ?? 'http://127.0.0.1:8080';
const shots = process.argv[3] ?? join(here, 'screenshots-0009');
const fixtures = join(here, '..', '..', 'apps', 'api', 'test', 'fixtures');
mkdirSync(shots, { recursive: true });

const ADMIN = { identifier: '9000000001', password: 'Dummy-Passw0rd-2026' }; // DUMMY demo login
const RUN = Date.now().toString().slice(-5);
const log = (m) => console.log(`[0009] ${m}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let n = 0;
async function shot(page, name) {
  const file = join(shots, `${String(++n).padStart(2, '0')}-${name}.png`);
  await page.screenshot({ path: file, fullPage: true });
  const width = page.viewportSize().width;
  const overflow = await page.evaluate(() => document.scrollingElement.scrollWidth - window.innerWidth);
  if (overflow > 0) throw new Error(`${name}: page is ${overflow}px wider than the ${width}px screen`);
  log(`screenshot ${file} (no horizontal overflow at ${width}px)`);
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

let csrf = null;
async function api(page, method, path, body) {
  // The token is kept here and put back on each call: a page change clears window.__csrf.
  if (csrf) await page.evaluate((t) => { window.__csrf = t; }, csrf);
  const r = await page.evaluate(async ([method, url, body]) => {
    const res = await fetch(url, { method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json', ...(window.__csrf ? { 'X-CSRF-Token': window.__csrf } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, text: await res.text() };
  }, [method, `/api/v1${path}`, body]);
  if (r.status >= 300) throw new Error(`${method} ${path}: ${r.status} ${r.text}`);
  return r.text ? JSON.parse(r.text).data : null;
}
async function upload(page, file, classification) {
  await page.evaluate((t) => { window.__csrf = t; }, csrf);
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

/** A complete DUMMY borrower (§15.3), registered by the admin through the same API the screens use. */
async function completeCustomer(page, i, center) {
  const name = `DUMMY 0009 ${RUN} Borrower ${i}`;
  const c = await api(page, 'POST', '/customers', { full_name: name, date_of_birth: `197${i}-0${i}-1${i}`, primary_mobile: `85${RUN}${String(i).padStart(3, '0')}`, branch_id: center.branch_id, center_id: center.id });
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

async function fillLoan(page) {
  const amount = page.getByLabel('Loan amount');
  await amount.selectOption({ index: 1 });
  await page.getByLabel('Duration').selectOption({ index: 1 });
  await page.getByLabel('Purpose').fill('DUMMY shop stock');
}

const browser = await chromium.launch();
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => { throw e; });
  await page.goto(`${base}/login`);
  const s = await page.evaluate(async (b) => (await (await fetch('/api/v1/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) })).json()).data, ADMIN);
  csrf = s.csrf_token;
  const setup = await api(page, 'POST', '/auth/mfa/setup', {});
  await api(page, 'POST', '/auth/mfa/setup', { code: totp(base32Decode(setup.secret)) });

  // A new center that no agent serves: the case the user hit.
  const branch = (await api(page, 'GET', '/branches'))[0];
  const lonelyName = `DUMMY Center No Agent ${RUN}`;
  const lonely = await api(page, 'POST', '/centers', { branch_id: branch.id, code: `C9-${RUN}`, name: lonelyName });
  const borrower = await completeCustomer(page, 1, { ...lonely, branch_id: branch.id });
  log(`admin registered ${borrower.name} in ${lonelyName}, which no agent serves`);

  await page.goto(`${base}/sales/new/individual?customer=${borrower.id}&step=loan`);
  const picker = page.getByLabel('Field agent');
  await picker.waitFor();
  if ((await picker.inputValue()) !== '') throw new Error('an agent was filled in for a borrower nobody serves');
  await page.getByText('No agent serves this borrower yet').waitFor();
  await fillLoan(page);
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await page.getByText('Choose the field agent this application belongs to').first().waitFor();
  console.log('[gate] save without an agent refused: "Choose the field agent this application belongs to"');
  await shot(page, 'loan-step-agent-required-1280');

  const agents = await api(page, 'GET', '/agents?status=active&limit=200');
  const agentA = agents.find((a) => a.full_name === 'DUMMY Agent A');
  await picker.selectOption(agentA.id);
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await page.waitForURL(/\/sales\/applications\/[0-9a-f-]+\?step=nominee/);
  const appId = page.url().match(/applications\/([0-9a-f-]+)/)[1];
  const app = await api(page, 'GET', `/applications/${appId}`);
  console.log(`[gate] application ${app.application_no} created; agent: ${app.agent_name}`);
  if (app.agent_name !== 'DUMMY Agent A') throw new Error(`wrong agent: ${app.agent_name}`);
  await page.goto(`${base}/sales/applications/${appId}?step=loan`);
  await page.getByText('Field agent').first().waitFor();
  if (await page.getByLabel('Field agent').count()) throw new Error('the agent can still be changed after creation');
  await shot(page, 'loan-step-agent-read-only-1280');

  // Start the PAN check from "Before submitting" (labelled MOCK provider) and find it in the queue.
  await page.goto(`${base}/sales/applications/${appId}?step=check`);
  await page.getByRole('heading', { name: 'Before submitting' }).waitFor();
  const panRow = page.locator('li', { hasText: `${borrower.name} · PAN` });
  await panRow.getByRole('button', { name: 'Start check' }).click();
  await page.locator('li', { hasText: `${borrower.name} · PAN` }).getByRole('button', { name: 'Start check' }).waitFor({ state: 'detached' });
  log('PAN check started from Before submitting');
  await page.goto(`${base}/verification?status=all`);
  const row = page.getByRole('link', { name: new RegExp(borrower.name) });
  await row.first().waitFor();
  const rowText = await page.locator('tr', { hasText: borrower.name }).first().innerText();
  console.log(`[gate] Verification queue (All) shows: ${rowText.replace(/\s+/g, ' ').trim()}`);
  await shot(page, 'verification-queue-1280');

  // A borrower in a center served by exactly one agent: that agent is filled in.
  const served = await api(page, 'POST', '/centers', { branch_id: branch.id, code: `C8-${RUN}`, name: `DUMMY Center Agent B ${RUN}` });
  const agentB = agents.find((a) => a.full_name === 'DUMMY Agent B');
  await api(page, 'POST', '/assignments', { agent_id: agentB.id, targets: [{ type: 'center', id: served.id }], reason: 'DUMMY 0009 e2e' });
  const second = await completeCustomer(page, 2, { ...served, branch_id: branch.id });
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto(`${base}/sales/new/individual?customer=${second.id}&step=loan`);
  await page.getByText('Filled in: DUMMY Agent B serves this borrower').waitFor();
  if ((await page.getByLabel('Field agent').inputValue()) !== agentB.id) throw new Error('Agent B was not filled in');
  console.log(`[gate] borrower in a center served by Agent B: Agent B filled in`);
  await sleep(200);
  await shot(page, 'loan-step-agent-filled-in-360');
  await ctx.close();
  log('PASSED');
} finally {
  await browser.close();
}
