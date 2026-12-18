// Slice 7 gate, browser side. Five DUMMY borrowers (₹10,000 each, 10 weeks, DUMMY-FLAT) are set
// up through the API as in Slices 5 and 6, with the first instalment due today. Then a DUMMY field
// agent on a 360 px phone opens today's list and the group sheet, enters 1,023 / 1,023 / 600 /
// nothing / 1,023 with a counted total, and saves: four payments, four receipts and one follow-up.
// Also: the same request sent twice, 20 payments at once, a reversal refused to the requester and
// approved by another admin, a UPI payment confirmed by an admin, and a payment while the pdf
// service is stopped whose receipt appears once it is back.
// Runs against the local Compose stack from a fresh start (the admins have not set up TOTP yet).
// Usage: node tests/e2e/collection-360.mjs [baseUrl] [screenshotDir]
import { createRequire } from 'node:module';
import { createHmac, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const here = dirname(fileURLToPath(import.meta.url));
const base = process.argv[2] ?? 'http://127.0.0.1:8080';
const shots = process.argv[3] ?? join(here, 'screenshots-slice7');
const fixtures = join(here, '..', '..', 'apps', 'api', 'test', 'fixtures');
mkdirSync(shots, { recursive: true });

const PASSWORD = 'Dummy-Passw0rd-2026'; // DUMMY demo logins
const AGENT = '9000000002';
const ADMIN = '9000000001';
const ADMIN2 = '9000000004';
const DESKTOP = { width: 1280, height: 900 };
const PHONE = { width: 360, height: 780 };
const RUN = Date.now().toString().slice(-5);
const log = (m) => console.log(`[slice7] ${m}`);
const gate = (m) => console.log(`[gate] ${m}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const istDate = (offsetDays = 0) => new Date(Date.now() + 330 * 60_000 + offsetDays * 86_400_000).toISOString().slice(0, 10);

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
const tokens = new WeakMap();
async function api(page, method, path, body, { allow = [], headers = {} } = {}) {
  const r = await page.evaluate(async ([method, url, body, csrf, headers]) => {
    const res = await fetch(url, { method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json', ...(csrf ? { 'X-CSRF-Token': csrf } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, text: await res.text() };
  }, [method, `/api/v1${path}`, body, tokens.get(page) ?? null, headers]);
  if (r.status >= 300 && !allow.includes(r.status)) throw new Error(`${method} ${path}: ${r.status} ${r.text}`);
  const parsed = r.text ? JSON.parse(r.text) : null;
  return r.status >= 300 ? { failed: true, ...parsed, status: r.status } : { ...(parsed?.data ?? {}), _status: r.status, _list: Array.isArray(parsed?.data) ? parsed.data : undefined };
}
const list = async (page, path) => (await api(page, 'GET', path))._list;
/** Retries while an uploaded file is still being virus-checked. */
async function whenScanned(act) {
  for (let i = 0; i < 30; i++) {
    const r = await act();
    if (!r?.failed || !/file|scan/i.test(`${r.code} ${r.detail}`)) return r;
    await sleep(1500);
  }
  throw new Error('file never became ready');
}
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

async function signIn(browser, identifier, { mfa = false, viewport = DESKTOP } = {}) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2 });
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

async function completeCustomer(page, i, center) {
  const name = `DUMMY S7 ${RUN} Member ${i + 1}`;
  const c = await api(page, 'POST', '/customers', { full_name: name, date_of_birth: `198${i}-0${i + 1}-1${i}`, primary_mobile: `86${RUN}${String(i).padStart(3, '0')}`, branch_id: center.branch_id, center_id: center.id });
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

const balance = (loanId) => psql(`SELECT coalesce(sum(i.principal_paid + i.interest_paid),0) || ' paid, ' || coalesce(sum(i.total_due - i.principal_paid - i.interest_paid),0) || ' still owed' FROM repayment_instalments i JOIN repayment_schedules s ON s.id = i.schedule_id AND s.is_current WHERE i.loan_id='${loanId}'`);
const reconcile = (loanId) => psql(`SELECT (SELECT coalesce(sum(amount),0) FROM payments WHERE loan_id='${loanId}' AND status='posted') || ' posted | ' || (SELECT coalesce(sum(a.amount),0) FROM payment_allocations a JOIN payments p ON p.id=a.payment_id WHERE p.loan_id='${loanId}' AND p.status='posted') || ' allocated | ' || (SELECT coalesce(sum(credit-debit),0) FROM loan_ledger WHERE loan_id='${loanId}' AND entry_type IN ('payment','payment_reversal')) || ' ledger | ' || (SELECT coalesce(sum(principal_paid+interest_paid),0) FROM repayment_instalments i JOIN repayment_schedules s ON s.id=i.schedule_id AND s.is_current WHERE i.loan_id='${loanId}') || ' instalments'`);

const browser = await chromium.launch();
try {
  const today = istDate();
  // ---- Setup (Slices 5 and 6 through the API): five DUMMY borrowers, sanctioned and disbursed ----
  const agentSetup = await signIn(browser, AGENT);
  const ap = agentSetup.page;
  const center = (await list(ap, '/centers?limit=200')).filter((c) => c.status === 'active')[0];
  const people = [];
  for (let i = 0; i < 5; i++) people.push(await completeCustomer(ap, i, center));
  for (const p of people) {
    const prof = await api(ap, 'GET', `/customers/${p.id}`);
    await api(ap, 'POST', '/verifications', { customer_id: p.id, verification_type: 'pan', consent_id: prof.consents.find((x) => x.purpose === 'pan_verification').id });
  }
  const group = await api(ap, 'POST', '/groups', { name: `DUMMY S7 Group ${RUN}`, branch_id: center.branch_id, center_id: center.id, main_location: 'DUMMY Temple Street', formed_on: today });
  const gm = [];
  for (const p of people) gm.push(await api(ap, 'POST', `/groups/${group.id}/members`, { customer_id: p.id, joined_on: today }));
  const gv = await api(ap, 'GET', `/groups/${group.id}`);
  await api(ap, 'PATCH', `/groups/${group.id}`, { version: gv.version, photo_file_id: await upload(ap, 'card-masked.png', 'photo') });
  await api(ap, 'PUT', `/groups/${group.id}/leader`, { group_member_id: gm[0].id });
  const product = (await list(ap, '/products')).find((p) => p.code === 'DUMMY-GROUP');
  const app = await api(ap, 'POST', '/applications', { product_id: product.id, group_id: group.id, requested_total: '50000.00', tenure_weeks: 10, purpose: 'DUMMY working capital' });
  await api(ap, 'PUT', `/applications/${app.id}/members`, { members: people.map((p) => ({ customer_id: p.id, requested_amount: '10000.00' })) });
  for (let tries = 0; ; tries++) {
    const cur = await api(ap, 'GET', `/applications/${app.id}`);
    const r = await api(ap, 'POST', `/applications/${app.id}/submit`, { version: cur.version }, { allow: [409, 422] });
    if (!r?.failed) break;
    if (tries > 30) throw new Error(`submit refused: ${JSON.stringify(r)}`);
    await sleep(2000);
  }
  await agentSetup.ctx.close();

  const adm = await signIn(browser, ADMIN, { mfa: true });
  const page = adm.page;
  for (let tries = 0; ; tries++) {
    const cur = await api(page, 'GET', `/applications/${app.id}`);
    if (cur.status === 'verification_completed') { await api(page, 'POST', `/applications/${app.id}/start-review`, { version: cur.version }); break; }
    if (tries > 30) throw new Error(`application is ${cur.status}`);
    await sleep(2000);
  }
  // The receipt template is a draft on a fresh stack; an admin activates it (as a company would after checking it).
  const receiptTemplate = (await list(page, '/templates')).find((x) => x.code === 'WEEKLY_RECEIPT' && x.status === 'draft');
  if (receiptTemplate) await api(page, 'POST', `/templates/${receiptTemplate.id}/activate`, {});
  const policyId = psql("SELECT id FROM interest_policies WHERE code='DUMMY-FLAT' AND version=1");
  if (psql(`SELECT status FROM interest_policies WHERE id='${policyId}'`) !== 'approved') {
    await api(page, 'POST', '/auth/reauth', { password: PASSWORD });
    const doc = await upload(page, 'card-masked.png', 'financial');
    await whenScanned(() => api(page, 'POST', `/policies/${policyId}/approve`, { approval_document_file_id: doc, effective_from: '2026-01-01' }, { allow: [409, 422] }));
  }
  const review = await api(page, 'GET', `/approvals/${app.id}`);
  await api(page, 'POST', `/applications/${app.id}/approve`, { interest_policy_id: policyId, tenure_weeks: 10, members: review.members.map((m) => ({ application_member_id: m.application_member_id ?? m.id, decision: 'approved', sanctioned_amount: '10000.00' })), remarks: 'DUMMY e2e approval', version: (await api(page, 'GET', `/applications/${app.id}`)).version });
  // Signed documents before disbursement are switched off for this run only; the Slice 6 gate covers that rule.
  psql("UPDATE settings SET value = '[]'::jsonb WHERE key = 'disbursement_required_signed_documents'");
  const adm2 = await signIn(browser, ADMIN2, { mfa: true });
  const p2 = adm2.page;
  await api(p2, 'POST', '/auth/reauth', { password: PASSWORD });
  const loans = psql(`SELECT l.id || ' | ' || l.loan_no || ' | ' || c.full_name FROM loans l JOIN customers c ON c.id = l.customer_id WHERE l.application_id='${app.id}' ORDER BY c.full_name`).split('\n').map((r) => { const [id, loan_no, name] = r.split(' | '); return { id, loan_no, name }; });
  for (const [k, l] of loans.entries()) {
    const d = await api(page, 'POST', '/disbursements', { loan_id: l.id, net_amount: '10000.00', deductions: [], payment_method: 'cash', beneficiary_name: l.name });
    await api(p2, 'POST', `/disbursements/${d.id}/authorise`, { confirm_amount: '10000.00' });
    const ev = await upload(page, 'card-masked.png', 'financial');
    const key = randomUUID();
    const r = await whenScanned(() => api(page, 'POST', `/disbursements/${d.id}/result`, { result: 'successful', transaction_reference: `DUMMY-UTR-S7-${RUN}-${k}`, evidence_file_id: ev, occurred_at: `${istDate(-7)}T10:00:00+05:30`, first_due_date: today }, { allow: [409, 422], headers: { 'Idempotency-Key': key } }));
    if (r.failed) throw new Error(JSON.stringify(r));
  }
  log(`setup: five DUMMY loans active, first instalment due today ${today}: ${loans.map((l) => l.loan_no).join(', ')}`);
  gate(`instalment 1 due today per loan:\n${psql(`SELECT l.loan_no || ' | ' || i.due_date || ' | ' || i.total_due FROM repayment_instalments i JOIN repayment_schedules s ON s.id=i.schedule_id AND s.is_current JOIN loans l ON l.id=i.loan_id WHERE l.application_id='${app.id}' AND i.instalment_no=1 ORDER BY l.loan_no`)}`);

  // ---- Gate 2: the agent's group sheet at 360 px: 1,023 / 1,023 / 600 / nothing / 1,023 ----
  const agent = await signIn(browser, AGENT, { viewport: PHONE });
  const a = agent.page;
  await a.goto(`${base}/collection`);
  await a.getByText(`DUMMY S7 Group ${RUN}`).first().waitFor();
  await shot(a, 'agent-today-360');
  await a.getByRole('link', { name: 'Open sheet' }).first().click();
  await a.getByText('Due today').first().waitFor();
  await shot(a, 'group-sheet-before-360');
  const amounts = ['1023', '1023', '600', null, '1023'];
  for (const [i, l] of loans.entries()) {
    if (amounts[i]) await a.getByLabel(`Amount ${l.name}`, { exact: true }).fill(amounts[i]);
  }
  await a.getByLabel(`Reason ${loans[3].name}`, { exact: true }).selectOption('promise_to_pay');
  await a.getByLabel('Promised date').fill(istDate(3));
  await a.getByLabel('Counted total').fill('3669.00');
  await shot(a, 'group-sheet-filled-360');
  await a.getByRole('button', { name: 'Save sheet' }).click();
  await a.getByText('Saved: 4 posted').waitFor();
  await a.getByText('₹3,669.00').first().waitFor(); // the sheet reloads with what was collected
  await shot(a, 'group-sheet-saved-360');
  const ids = loans.map((l) => `'${l.id}'`).join(',');
  gate(`payments (loan | amount | mode | status):\n${psql(`SELECT l.loan_no || ' | ' || p.amount || ' | ' || p.payment_mode || ' | ' || p.status FROM payments p JOIN loans l ON l.id=p.loan_id WHERE p.loan_id IN (${ids}) ORDER BY l.loan_no`)}`);
  gate(`counts: payments ${psql(`SELECT count(*) FROM payments WHERE loan_id IN (${ids})`)}, receipts ${psql(`SELECT count(*) FROM collection_receipts r JOIN payments p ON p.id=r.payment_id WHERE p.loan_id IN (${ids})`)}, follow-ups ${psql(`SELECT count(*) || ' (' || string_agg(outcome || ' ' || coalesce(promised_date::text,''), ', ') || ')' FROM followups WHERE loan_id IN (${ids})`)}`);
  for (let i = 0; i < 40 && psql(`SELECT count(*) FROM generated_documents d JOIN payments p ON p.id=d.payment_id WHERE p.loan_id IN (${ids}) AND d.status='ready'`) !== '4'; i++) await sleep(1000);
  gate(`receipt PDFs (receipt | document status):\n${psql(`SELECT r.receipt_no || ' | ' || d.status FROM collection_receipts r JOIN payments p ON p.id=r.payment_id JOIN generated_documents d ON d.id=r.generated_document_id WHERE p.loan_id IN (${ids}) ORDER BY r.receipt_no`)}`);
  const firstReceipt = psql(`SELECT r.receipt_no FROM collection_receipts r JOIN payments p ON p.id=r.payment_id WHERE p.loan_id='${loans[0].id}'`);
  await a.getByRole('link', { name: firstReceipt }).click();
  await a.getByText('Balance after').waitFor();
  const [popup] = await Promise.all([a.waitForEvent('popup'), a.getByRole('button', { name: 'Print receipt' }).click()]);
  gate(`receipt ${firstReceipt} print opened: ${popup.url().slice(0, 5)}… (blob URL of the PDF)`);
  await popup.close();
  await shot(a, 'receipt-360');

  // ---- Gate 3a: the same request sent twice creates one payment ----
  const l4 = loans[3];
  const body = { client_uuid: randomUUID(), loan_id: l4.id, amount: '100.00', payment_mode: 'cash', collected_at: new Date().toISOString() };
  const key = randomUUID();
  const first = await api(a, 'POST', '/collections', body, { headers: { 'Idempotency-Key': key } });
  const again = await api(a, 'POST', '/collections', body, { headers: { 'Idempotency-Key': key } });
  gate(`same request twice: ${first._status} ${first.payment_no}, then ${again._status} ${again.payment_no}; payments with that client_uuid: ${psql(`SELECT count(*) FROM payments WHERE client_uuid='${body.client_uuid}'`)}`);

  // ---- Gate 3b: 20 payments at once leave a correct balance ----
  const before = balance(l4.id);
  const results = await a.evaluate(async ([loanId, csrf]) => {
    const one = () => fetch('/api/v1/collections', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf, 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify({ client_uuid: crypto.randomUUID(), loan_id: loanId, amount: '20.00', payment_mode: 'cash', collected_at: new Date().toISOString() }) }).then((r) => r.status);
    return Promise.all(Array.from({ length: 20 }, one));
  }, [l4.id, tokens.get(a)]);
  gate(`20 parallel ₹20.00 payments: statuses ${JSON.stringify(results.reduce((m, s) => ({ ...m, [s]: (m[s] ?? 0) + 1 }), {}))}`);
  gate(`member 4 balance before ${before}; after ${balance(l4.id)}`);
  gate(`member 4 reconciliation: ${reconcile(l4.id)}`);

  // ---- Gate 5: a payment while the pdf service is stopped; the receipt appears later ----
  const l3 = loans[2];
  execFileSync('docker', ['stop', 'newwin-pdf-1']);
  log('pdf service stopped');
  await a.goto(`${base}/collection/loans/${l3.id}`);
  await a.getByLabel('Amount received').fill('100');
  await a.getByRole('button', { name: 'Save payment' }).click();
  await a.getByText('Payment posted').waitFor();
  await shot(a, 'payment-posted-pdf-down-360');
  const downReceipt = psql(`SELECT r.receipt_no FROM collection_receipts r JOIN payments p ON p.id=r.payment_id WHERE p.loan_id='${l3.id}' ORDER BY r.issued_at DESC LIMIT 1`);
  const docRow = () => psql(`SELECT d.status || ' | attempts ' || d.attempts || ' | ' || coalesce(d.error_message,'') FROM generated_documents d JOIN collection_receipts r ON r.generated_document_id=d.id WHERE r.receipt_no='${downReceipt}'`);
  await sleep(2000);
  gate(`pdf stopped: payment ${psql(`SELECT p.payment_no || ' ' || p.status FROM payments p JOIN collection_receipts r ON r.payment_id=p.id WHERE r.receipt_no='${downReceipt}'`)}; receipt ${downReceipt}: ${docRow()}`);
  execFileSync('docker', ['start', 'newwin-pdf-1']);
  const started = Date.now();
  log('pdf service started again');
  while (!docRow().startsWith('ready')) {
    if (Date.now() - started > 120_000) throw new Error(`receipt still ${docRow()}`);
    await sleep(2000);
  }
  gate(`receipt ${downReceipt} after the pdf service came back (${Math.round((Date.now() - started) / 1000)} s): ${docRow()}`);

  // ---- UPI: waits for an admin who has seen the money; confirmed on the payment screen ----
  await a.goto(`${base}/collection/loans/${l3.id}`);
  await a.getByLabel('Amount received').fill('323');
  await a.getByLabel('Mode').selectOption('upi');
  await a.getByLabel('UTR or reference').fill(`DUMMY-UPI-${RUN}`);
  await a.getByRole('button', { name: 'Save payment' }).click();
  await a.getByText('waiting for an admin').first().waitFor();
  await shot(a, 'upi-waiting-360');
  const upiId = psql(`SELECT id FROM payments WHERE transaction_reference='DUMMY-UPI-${RUN}'`);
  await page.goto(`${base}/collection/payments?tab=pending`);
  await page.getByText(`DUMMY-UPI-${RUN}`).first().waitFor();
  await shot(page, 'admin-waiting-confirmation');
  await page.goto(`${base}/collection/payments/${upiId}`);
  await clickWithRecheck(page, 'Money received: post');
  await page.getByText(/^Confirmed$/).first().waitFor();
  gate(`UPI payment after confirmation: ${psql(`SELECT p.status || ' | receipt ' || coalesce(r.receipt_no,'-') || ' | confirmed by ' || u.full_name FROM payments p LEFT JOIN collection_receipts r ON r.payment_id=p.id JOIN payment_confirmations k ON k.payment_id=p.id JOIN users u ON u.id=k.decided_by WHERE p.id='${upiId}'`)}`);
  await shot(page, 'admin-upi-confirmed');

  // ---- Gate 4: reversal refused to the requester, approved by another admin ----
  const l1 = loans[0];
  const pay1 = psql(`SELECT id FROM payments WHERE loan_id='${l1.id}'`);
  const bal1 = balance(l1.id);
  await page.goto(`${base}/collection/payments/${pay1}`);
  await page.getByLabel('Reason for a reversal').fill('DUMMY: entered against the wrong member');
  await page.getByRole('button', { name: 'Ask for a reversal' }).click();
  await page.getByText('You asked for this reversal').waitFor();
  await shot(page, 'reversal-asked-requester-view');
  const revId = psql(`SELECT id FROM payment_reversals WHERE payment_id='${pay1}'`);
  const self = await api(page, 'POST', `/reversal-requests/${revId}/decide`, { decision: 'approved' }, { allow: [403] });
  gate(`requester decides own reversal: ${self.status} ${self.code} "${self.detail}"`);
  await p2.goto(`${base}/collection/payments/${pay1}`);
  await clickWithRecheck(p2, 'Approve reversal');
  await p2.getByText('VOID').first().waitFor();
  await shot(p2, 'reversal-approved-receipt-void');
  gate(`member 1 balance before reversal ${bal1}; after ${balance(l1.id)}`);
  gate(`member 1 payment ${psql(`SELECT p.status || ' | receipt ' || r.receipt_no || ' voided ' || (r.voided_at IS NOT NULL) FROM payments p JOIN collection_receipts r ON r.payment_id=p.id WHERE p.id='${pay1}'`)}`);
  gate(`member 1 ledger (entry | credit | debit):\n${psql(`SELECT entry_type || ' | ' || credit || ' | ' || debit FROM loan_ledger WHERE loan_id='${l1.id}' AND entry_type IN ('payment','payment_reversal') ORDER BY id`)}`);
  gate(`member 1 reconciliation: ${reconcile(l1.id)}`);

  // ---- Overdue and follow-up screens ----
  await a.goto(`${base}/overdue`);
  await a.getByText(/days/).first().waitFor();
  await shot(a, 'overdue-360');
  await a.goto(`${base}/overdue/loans/${l4.id}`);
  await a.getByText('Promised to pay · Group meeting').first().waitFor();
  await shot(a, 'followup-history-360');
  await page.goto(`${base}/overdue?group_by=agent`);
  await page.getByText('Split by').waitFor();
  await shot(page, 'admin-overdue-by-agent');
  await agent.ctx.close();
  await adm2.ctx.close();
  log('done');
} catch (e) {
  try { execFileSync('docker', ['start', 'newwin-pdf-1']); } catch { /* already running */ }
  for (const c of browser.contexts()) for (const pg of c.pages()) await pg.screenshot({ path: join(shots, 'FAILED.png'), fullPage: true }).catch(() => undefined);
  throw e;
} finally {
  await browser.close();
}
