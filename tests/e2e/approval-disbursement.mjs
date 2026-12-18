// Slice 6 gate, browser side. A DUMMY field agent sends a group of five (₹10,000 each, 10 weeks)
// through the Slice 5 flow by in-page API calls. Then the DUMMY admin works through the screens:
// approves DUMMY policy DUMMY-FLAT v1 with a re-check, sanctions four members and rejects the
// fifth, generates and uploads the signed documents, prepares the payment, is refused as the
// authoriser (Q-64), records a failed transfer, retries, is refused success without evidence,
// and records attempt #2 as successful. A second DUMMY admin authorises both attempts.
// Runs against the local Compose stack from a fresh start (the admins have not set up TOTP yet).
// Usage: node tests/e2e/approval-disbursement.mjs [baseUrl] [screenshotDir]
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
const shots = process.argv[3] ?? join(here, 'screenshots-slice6');
const fixtures = join(here, '..', '..', 'apps', 'api', 'test', 'fixtures');
mkdirSync(shots, { recursive: true });

const PASSWORD = 'Dummy-Passw0rd-2026'; // DUMMY demo logins
const AGENT = '9000000002';
const ADMIN = '9000000001';
const ADMIN2 = '9000000004';
const DESKTOP = { width: 1280, height: 900 };
const RUN = Date.now().toString().slice(-5);
const log = (m) => console.log(`[slice6] ${m}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let n = 0;
async function shot(page, name) {
  const file = join(shots, `${String(++n).padStart(2, '0')}-${name}.png`);
  await page.screenshot({ path: file, fullPage: true });
  log(`screenshot ${file}`);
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
const tokens = new WeakMap(); // page → CSRF token (a navigation clears window state)
async function api(page, method, path, body, { allow = [] } = {}) {
  const r = await page.evaluate(async ([method, url, body, csrf]) => {
    const res = await fetch(url, { method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json', ...(csrf ? { 'X-CSRF-Token': csrf } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, text: await res.text() };
  }, [method, `/api/v1${path}`, body, tokens.get(page) ?? null]);
  if (r.status >= 300 && !allow.includes(r.status)) throw new Error(`${method} ${path}: ${r.status} ${r.text}`);
  const parsed = r.text ? JSON.parse(r.text) : null;
  return r.status >= 300 ? { failed: true, ...parsed, status: r.status } : parsed?.data ?? null;
}
/** Two-step upload (§27.11) from inside the page. */
async function upload(page, file, classification) {
  const bytes = [...readFileSync(join(fixtures, file))];
  return page.evaluate(async ([bytes, classification, csrf]) => {
    const blob = new Blob([new Uint8Array(bytes)], { type: 'image/png' });
    const link = await fetch('/api/v1/files/upload-url', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }, body: JSON.stringify({ file_name: 'card.png', mime_type: 'image/png', size_bytes: blob.size, classification }) });
    if (!link.ok) throw new Error(`upload-url ${link.status} ${await link.text()}`);
    const { data } = await link.json();
    const put = await fetch(data.upload_url, { method: 'PUT', credentials: 'same-origin', headers: { 'X-CSRF-Token': csrf, 'Content-Type': 'application/octet-stream' }, body: blob });
    if (!put.ok) throw new Error(`upload ${put.status} ${await put.text()}`);
    return (await put.json()).data.file_id;
  }, [bytes, classification, tokens.get(page)]);
}

function psql(sql) {
  return execFileSync('docker', ['exec', 'newwin-db-1', 'psql', '-U', 'postgres', '-d', 'newwin', '-At', '-F', ' | ', '-c', sql], { encoding: 'utf8' }).trim();
}

/** Signs in by API inside a page (sets the session cookie); admins set up TOTP on first sign-in. */
async function signIn(browser, identifier, { mfa = false } = {}) {
  const ctx = await browser.newContext({ viewport: DESKTOP, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => { throw e; });
  await page.goto(`${base}/login`);
  const s = await page.evaluate(async (b) => (await (await fetch('/api/v1/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) })).json()).data, { identifier, password: PASSWORD });
  tokens.set(page, s.csrf_token);
  if (mfa) {
    const setup = await api(page, 'POST', '/auth/mfa/setup', {});
    await api(page, 'POST', '/auth/mfa/setup', { code: totp(base32Decode(setup.secret)) });
  }
  return { ctx, page };
}

/** A complete DUMMY customer (§15.3), registered through the API by the agent. */
async function completeCustomer(page, i, center) {
  const name = `DUMMY S6 ${RUN} Member ${i + 1}`;
  const c = await api(page, 'POST', '/customers', { full_name: name, date_of_birth: `198${i}-0${i + 1}-1${i}`, primary_mobile: `85${RUN}${String(i).padStart(3, '0')}`, branch_id: center.branch_id, center_id: center.id });
  const photo = await upload(page, 'card-masked.png', 'photo');
  await api(page, 'PATCH', `/customers/${c.id}`, { version: 1, gender: 'female', marital_status: 'married', occupation: 'DUMMY tailoring', photo_file_id: photo });
  for (const purpose of ['loan_processing', 'pan_verification']) await api(page, 'POST', '/consents', { customer_id: c.id, purpose, notice_version: 'DUMMY-v1', language: 'en', method: 'in_app' });
  await api(page, 'PUT', `/customers/${c.id}/address`, { door_number: String(i + 1), street: `DUMMY Street ${i + 1}`, city: 'DUMMY Town', state: 'Tamil Nadu', pin_code: '641001', residence_years: 5, ownership_status: 'rented' });
  for (const [type, file] of [['aadhaar_front', 'card-masked.png'], ['aadhaar_back', 'card-masked-x.png'], ['pan', 'card-masked-x.png']]) {
    const f = await upload(page, file, 'identity');
    await api(page, 'POST', `/customers/${c.id}/documents`, { document_type: type, file_id: f });
  }
  await api(page, 'POST', `/customers/${c.id}/income-assessments`, { area_type: 'rural', family_size: 4, earning_members: 2, dependent_members: 2, customer_monthly_income: '9000.00', household_annual_income: '180000.00', existing_loans: [], no_existing_loans: true, existing_monthly_obligations: '0.00' });
  await api(page, 'POST', `/customers/${c.id}/nominees`, { full_name: 'DUMMY Nominee', relationship: 'spouse', age: 40 });
  return { id: c.id, name };
}

/** Clicks a button and answers the re-check prompt with the password when it appears. */
async function clickWithRecheck(page, name) {
  await page.getByRole('button', { name, exact: true }).click();
  const prompt = page.getByLabel('Password or authenticator code');
  let shown = false;
  for (let i = 0; i < 16 && !shown; i++) { await sleep(250); shown = await prompt.isVisible(); }
  if (shown) {
    await prompt.fill(PASSWORD);
    await page.getByRole('button', { name: 'Confirm and continue' }).click();
    await prompt.waitFor({ state: 'detached' });
  }
}

/** Repeats an action while the uploaded file is still being virus-checked (409 file_not_ready). */
async function untilScanned(page, act) {
  for (let i = 0; i < 20; i++) {
    await act();
    await sleep(1200);
    const err = page.getByRole('alert').filter({ hasText: /not ready|being checked|virus/i });
    if (!(await err.count())) return;
    await sleep(1500);
  }
  throw new Error('file never became ready');
}

const browser = await chromium.launch();
try {
  // ---- Agent: five DUMMY borrowers, a group, the application, submitted (Slice 5 flow) ----
  const agent = await signIn(browser, AGENT);
  const ap = agent.page;
  const center = (await api(ap, 'GET', '/centers?limit=200')).filter((c) => c.status === 'active')[0];
  const people = [];
  for (let i = 0; i < 5; i++) people.push(await completeCustomer(ap, i, center));
  for (const p of people) {
    const prof = await api(ap, 'GET', `/customers/${p.id}`);
    await api(ap, 'POST', '/verifications', { customer_id: p.id, verification_type: 'pan', consent_id: prof.consents.find((x) => x.purpose === 'pan_verification').id });
  }
  const group = await api(ap, 'POST', '/groups', { name: `DUMMY S6 Group ${RUN}`, branch_id: center.branch_id, center_id: center.id, main_location: 'DUMMY Temple Street', formed_on: new Date().toISOString().slice(0, 10) });
  const gm = [];
  for (const p of people) gm.push(await api(ap, 'POST', `/groups/${group.id}/members`, { customer_id: p.id, joined_on: new Date().toISOString().slice(0, 10) }));
  const gv = await api(ap, 'GET', `/groups/${group.id}`);
  await api(ap, 'PATCH', `/groups/${group.id}`, { version: gv.version, photo_file_id: await upload(ap, 'card-masked.png', 'photo') });
  await api(ap, 'PUT', `/groups/${group.id}/leader`, { group_member_id: gm[0].id });
  const products = await api(ap, 'GET', '/products');
  const product = products.find((p) => p.code === 'DUMMY-GROUP');
  const app = await api(ap, 'POST', '/applications', { product_id: product.id, group_id: group.id, requested_total: '50000.00', tenure_weeks: 10, purpose: 'DUMMY working capital' });
  await api(ap, 'PUT', `/applications/${app.id}/members`, { members: people.map((p) => ({ customer_id: p.id, requested_amount: '10000.00' })) });
  for (let tries = 0; ; tries++) {
    const cur = await api(ap, 'GET', `/applications/${app.id}`);
    const r = await api(ap, 'POST', `/applications/${app.id}/submit`, { version: cur.version }, { allow: [409, 422] });
    if (!r?.failed) break;
    if (tries > 30) throw new Error(`submit refused: ${JSON.stringify(r)}`);
    await sleep(2000); // files are virus-checked by the worker; PAN mock answers in the background
  }
  log(`agent submitted ${app.application_no}: five DUMMY borrowers at ₹10,000, 10 weeks`);
  await agent.ctx.close();

  // ---- Admin: start the review, activate the four loan templates (as a company would after checking them) ----
  const adm = await signIn(browser, ADMIN, { mfa: true });
  const page = adm.page;
  for (let tries = 0; ; tries++) {
    const cur = await api(page, 'GET', `/applications/${app.id}`);
    if (cur.status === 'verification_completed') { await api(page, 'POST', `/applications/${app.id}/start-review`, { version: cur.version }); break; }
    if (tries > 30) throw new Error(`application is ${cur.status}`);
    await sleep(2000);
  }
  const templates = await api(page, 'GET', '/templates');
  for (const code of ['SANCTION_LETTER', 'TERMS_STATEMENT', 'INCOME_GEN_APPLICATION', 'DISBURSEMENT_ACK']) {
    const t = templates.find((x) => x.code === code && x.status === 'draft');
    if (t) await api(page, 'POST', `/templates/${t.id}/activate`, {});
  }
  log('review started; the four DUMMY loan templates are active');

  // ---- Gate 1 (screen): approval refused while the policy is a draft ----
  await page.goto(`${base}/approval`);
  await page.getByRole('link', { name: app.application_no }).click();
  await page.getByRole('heading', { name: /Terms/ }).waitFor();
  await shot(page, 'workspace-no-approved-policy');
  const draftTry = await api(page, 'POST', `/applications/${app.id}/approve`, { interest_policy_id: psql("SELECT id FROM interest_policies WHERE code='DUMMY-FLAT' AND version=1"), tenure_weeks: 10, members: (await api(page, 'GET', `/approvals/${app.id}`)).members.map((m) => ({ application_member_id: m.application_member_id ?? m.id, decision: 'approved', sanctioned_amount: '10000.00' })), version: (await api(page, 'GET', `/applications/${app.id}`)).version }, { allow: [409] });
  console.log(`[gate] approve with the draft policy: ${draftTry.status} ${draftTry.code} "${draftTry.detail}"`);
  if (draftTry.code !== 'policy_not_approved') throw new Error('expected policy_not_approved');

  // ---- The DUMMY policy approved on the policies screen, with the signed document and a re-check ----
  await page.goto(`${base}/approval/policies`);
  await page.getByRole('button', { name: 'Approve…' }).click();
  await page.getByLabel(/Signed approval document/).setInputFiles(join(fixtures, 'card-masked.png'));
  await page.getByText(/Uploaded card-masked.png/).first().waitFor();
  await page.getByLabel('Effective from').fill('2026-01-01');
  await untilScanned(page, () => clickWithRecheck(page, 'Approve policy'));
  await page.getByText('from 2026-01-01').first().waitFor();
  await shot(page, 'policy-approved');
  log('DUMMY-FLAT v1 approved from 2026-01-01 after a re-check');

  // ---- Gate 2: five borrowers, the fifth rejected → four sanctioned loans ----
  await page.goto(`${base}/approval/${app.id}`);
  await page.getByLabel(`Decision for ${people[4].name}`).selectOption('reject');
  await page.getByLabel(`Reason for rejecting ${people[4].name}`).fill('DUMMY: income proof unclear');
  await page.getByLabel('Interest policy').selectOption(psql("SELECT id FROM interest_policies WHERE code='DUMMY-FLAT' AND version=1"));
  await page.getByLabel('Duration (weeks)').selectOption('10');
  await page.getByRole('button', { name: 'Preview terms' }).click();
  await page.getByText('Weekly instalment').first().waitFor();
  await shot(page, 'workspace-decisions-preview');
  await page.getByRole('button', { name: 'Approve and sanction' }).click();
  await page.getByText(/approved/i).first().waitFor();
  await page.getByText('Sanctioned ₹10,000.00').first().waitFor();
  await shot(page, 'sanctioned-four-of-five');
  console.log(`[gate] database after approval (loan_no | status | sanctioned):\n${psql(`SELECT loan_no, status, sanctioned_amount FROM loans WHERE application_id='${app.id}' ORDER BY loan_no`)}`);
  console.log(`[gate] ledger rows for these loans | principal: ${psql(`SELECT count(*), coalesce(sum(debit-credit),0) FROM loan_ledger WHERE loan_id IN (SELECT id FROM loans WHERE application_id='${app.id}')`)}`);
  console.log(`[gate] rejected member: ${psql(`SELECT member_application_no || ' ' || member_status FROM application_members WHERE application_id='${app.id}' AND member_status='rejected'`)}`);

  // ---- Signed documents before disbursement (setting disbursement_required_signed_documents, DUMMY) ----
  const loanId = psql(`SELECT id FROM loans WHERE application_id='${app.id}' ORDER BY loan_no LIMIT 1`);
  const loanNo = psql(`SELECT loan_no FROM loans WHERE id='${loanId}'`);
  await page.goto(`${base}/disbursement/loans/${loanId}?tab=disbursement`);
  await page.getByRole('button', { name: 'Prepare' }).click();
  await page.getByText(/documents_unsigned|not signed|Unsigned|signed copies/i).first().waitFor();
  await shot(page, 'prepare-refused-documents-unsigned');
  await page.goto(`${base}/disbursement/loans/${loanId}?tab=documents`);
  for (const label of ['income gen application', 'terms statement']) {
    await page.getByRole('button', { name: `Generate ${label}` }).click();
    const row = page.getByRole('row').filter({ hasText: label });
    await row.getByText('ready').first().waitFor({ timeout: 60_000 });
    await row.getByRole('button', { name: 'Upload signed copy' }).click();
    await page.getByLabel(/Scan or photo of the signed page/).setInputFiles(join(fixtures, 'card-masked.png'));
    await page.getByText(/Uploaded card-masked.png/).first().waitFor();
    await page.getByLabel('Signer’s name').fill(people[0].name);
    await page.getByLabel('Signed with').selectOption('thumb_impression');
    await untilScanned(page, () => page.getByRole('button', { name: 'Save signed copy' }).click());
    await row.getByText(/borrower \(thumb impression/).waitFor();
  }
  await shot(page, 'documents-signed');

  // ---- Prepare, then authorise: the preparer is refused (Q-64) ----
  await page.goto(`${base}/disbursement/loans/${loanId}?tab=disbursement`);
  await page.getByLabel('Method').selectOption('cash');
  await page.getByRole('button', { name: 'Prepare' }).click();
  await page.getByRole('link', { name: /^NWDB-/ }).click();
  const disbUrl = page.url();
  await page.getByLabel(/Type the net amount/).fill('10000.00');
  await clickWithRecheck(page, 'Authorise');
  await page.getByText(/Another admin must authorise|another admin/i).first().waitFor();
  await shot(page, 'authorise-refused-same-person');

  const adm2 = await signIn(browser, ADMIN2, { mfa: true });
  const p2 = adm2.page;
  const authorise = async () => {
    await p2.goto(disbUrl);
    await p2.getByLabel(/Type the net amount/).fill('10000.00');
    await clickWithRecheck(p2, 'Authorise');
    await p2.getByText('Record the bank’s answer').first().waitFor();
  };
  await authorise();
  log('second DUMMY admin authorised attempt #1');

  // ---- Attempt #1 fails ----
  await page.goto(disbUrl);
  await page.getByLabel('Result').selectOption('failed');
  await page.getByLabel('Failure reason').fill('DUMMY: beneficiary bank offline');
  await page.getByRole('button', { name: 'Record failed' }).click();
  await page.getByText('Retry as the next attempt').first().waitFor();
  await page.getByLabel('What changed').fill('DUMMY: bank back online');
  await page.getByRole('button', { name: 'Retry' }).click();
  await page.getByText('Authorise the payment').first().waitFor();
  await authorise();
  log('attempt #1 failed, retried, authorised again by the second admin');

  // ---- Gate 3: success without evidence refused; attempt #2 succeeds with evidence ----
  await page.goto(disbUrl);
  await page.getByLabel('UTR or receipt number').fill(`DUMMY-UTR-${RUN}`);
  await page.getByRole('button', { name: 'Record successful' }).click();
  await page.getByRole('alert').filter({ hasText: /evidence/i }).first().waitFor();
  await shot(page, 'success-without-evidence-refused');
  await page.getByLabel(/Evidence: bank confirmation/).setInputFiles(join(fixtures, 'card-masked.png'));
  await page.getByText(/Uploaded card-masked.png/).first().waitFor();
  await untilScanned(page, () => page.getByRole('button', { name: 'Record successful' }).click());
  await page.getByText('Reverse this disbursement…').first().waitFor();
  await page.getByText(`UTR DUMMY-UTR-${RUN}`).first().waitFor();
  await shot(page, 'attempts-1-failed-2-successful');
  console.log(`[gate] attempts (attempt_no | result | reference | failure_reason):\n${psql(`SELECT x.attempt_no, x.result, coalesce(x.transaction_reference,'-'), coalesce(x.failure_reason,'-') FROM disbursement_transactions x JOIN disbursements d ON d.id = x.disbursement_id WHERE d.loan_id='${loanId}' ORDER BY 1`)}`);
  console.log(`[gate] ledger for ${loanNo} (entry | component | debit | credit):\n${psql(`SELECT entry_type, component, debit, credit FROM loan_ledger WHERE loan_id='${loanId}' ORDER BY id`)}`);
  await page.goto(`${base}/disbursement/loans/${loanId}?tab=schedule`);
  await page.getByText('Version 1').first().waitFor();
  await shot(page, 'loan-active-schedule');
  await page.goto(`${base}/disbursement?tab=successful`);
  await shot(page, 'disbursements-successful');
  await adm2.ctx.close();
  log('done');
} catch (e) {
  for (const c of browser.contexts()) for (const pg of c.pages()) await pg.screenshot({ path: join(shots, 'FAILED.png'), fullPage: true }).catch(() => undefined);
  throw e;
} finally {
  await browser.close();
}
