// Slice 8 gate, browser side. Five DUMMY borrowers (₹10,000 each, 10 weeks, DUMMY-FLAT) are set
// up through the API as in Slices 5 to 7, disbursed three weeks ago with the first instalment due
// two weeks ago, then partly paid, with one payment reversed today. Then:
//  - the admin dashboard (desktop) and its filters kept in the URL; every money KPI against its report;
//  - the reports, with PDF and Excel downloads;
//  - one allocation changed by ₹0.01 straight in this throwaway stack's database: the red
//    "Does not reconcile" banner, final export refused (409), draft export allowed; then put back;
//  - the field agent dashboard and reports at 360 px; Agent B sees only the loans they collect.
// Runs against the local Compose stack from a fresh start (the admins have not set up TOTP yet).
// Usage: node tests/e2e/reports.mjs [baseUrl] [screenshotDir]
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
const shots = process.argv[3] ?? join(here, 'screenshots-slice8');
const fixtures = join(here, '..', '..', 'apps', 'api', 'test', 'fixtures');
mkdirSync(shots, { recursive: true });

const PASSWORD = 'Dummy-Passw0rd-2026'; // DUMMY demo logins
const AGENT = '9000000002';
const ADMIN = '9000000001';
const ADMIN2 = '9000000004';
const DESKTOP = { width: 1280, height: 900 };
const PHONE = { width: 360, height: 780 };
const RUN = Date.now().toString().slice(-5);
const log = (m) => console.log(`[slice8] ${m}`);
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
  const name = `DUMMY S8 ${RUN} Member ${i + 1}`;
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

const money = (s) => s.replace(/[₹,]/g, '');

const browser = await chromium.launch();
try {
  const today = istDate();
  const firstDue = istDate(-14);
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
  const group = await api(ap, 'POST', '/groups', { name: `DUMMY S8 Group ${RUN}`, branch_id: center.branch_id, center_id: center.id, main_location: 'DUMMY Temple Street', formed_on: today });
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
    const r = await whenScanned(() => api(page, 'POST', `/disbursements/${d.id}/result`, { result: 'successful', transaction_reference: `DUMMY-UTR-S8-${RUN}-${k}`, evidence_file_id: ev, occurred_at: `${istDate(-21)}T10:00:00+05:30`, first_due_date: firstDue }, { allow: [409, 422], headers: { 'Idempotency-Key': randomUUID() } }));
    if (r.failed) throw new Error(JSON.stringify(r));
  }
  // Payments: week 1 for four borrowers, week 2 for two, two today; one of today's is reversed.
  const pay = (p, l, amount, at) => api(p, 'POST', '/collections', { client_uuid: randomUUID(), loan_id: l.id, amount, payment_mode: 'cash', collected_at: at }, { headers: { 'Idempotency-Key': randomUUID() } });
  for (const l of loans.slice(0, 4)) await pay(page, l, '1023.00', `${firstDue}T11:00:00+05:30`);
  for (const l of loans.slice(0, 2)) await pay(page, l, '1023.00', `${istDate(-7)}T11:00:00+05:30`);
  await pay(page, loans[0], '500.00', new Date().toISOString());
  const wrong = await pay(page, loans[1], '700.00', new Date().toISOString());
  const rq = await api(page, 'POST', `/collections/${wrong.payment_id}/reversal-requests`, { reason: 'DUMMY: entered on the wrong loan' });
  await api(p2, 'POST', '/auth/reauth', { password: PASSWORD });
  await api(p2, 'POST', `/reversal-requests/${rq.id}/decide`, { decision: 'approved' });
  // Agent B collects loans 4 and 5 from today (history kept).
  const agentB = psql("SELECT u.id FROM users u WHERE u.phone = '9000000003'");
  for (const l of loans.slice(3)) {
    psql(`UPDATE collection_assignments SET effective_to = '${today}' WHERE loan_id = '${l.id}' AND effective_to IS NULL`);
    psql(`INSERT INTO collection_assignments (loan_id, agent_id, effective_from, assigned_by, reason) VALUES ('${l.id}', '${agentB}', '${today}', (SELECT id FROM users WHERE phone = '${ADMIN}'), 'DUMMY: e2e split')`);
  }
  log(`setup: five DUMMY loans ${loans.map((l) => l.loan_no).join(', ')}; disbursed ${istDate(-21)}; first due ${firstDue}`);

  // ---- Gate 1: the admin dashboard, and each money KPI against its report ----
  const from = istDate(-21);
  await page.goto(`${base}/?from=${from}&to=${today}`);
  await page.getByText('Principal outstanding').first().waitFor();
  await page.getByText('Agent ranking').waitFor();
  await shot(page, 'admin-dashboard');
  const card = async (label) => {
    const link = page.locator('main a[title]').filter({ hasText: new RegExp(`^${label}`) }).first();
    return { shown: money(await link.locator('[data-value]').innerText()), title: await link.getAttribute('title') };
  };
  const k = {
    collection_target_today: await card('Due today'),
    collected_today: await card('Collected today'),
    total_overdue: await card('Overdue'),
    principal_outstanding: await card('Principal outstanding'),
    total_disbursed: await card('Disbursed in range'),
    interest_outstanding: await card('Interest outstanding'),
  };
  gate(`dashboard cards (shown | hover title): ${Object.entries(k).map(([n, v]) => `\n        ${n.padEnd(24)} ${v.shown.padStart(10)} | ${v.title}`).join('')}`);
  const filtersFor = (code) => (code === 'daily_collection' ? `from=${today}&to=${today}` : `from=${from}&to=${today}`);
  const report = async (p, code, q) => api(p, 'GET', `/reports/${code}?${q ?? filtersFor(code)}`);
  const daily = await report(page, 'daily_collection');
  const active = await report(page, 'active_loan');
  const disb = await report(page, 'disbursement');
  const over = await report(page, 'overdue');
  const fin = await report(page, 'financial_summary');
  const pairs = [
    ['collection_target_today', daily.totals.due_on_date, 'Daily Collection: due on the date'],
    ['collected_today', daily.totals.net_collected, 'Daily Collection: net collected'],
    ['total_disbursed', disb.totals.net_disbursed, 'Disbursement: net disbursed'],
    ['principal_outstanding', active.totals.principal_outstanding, 'Active Loan: principal outstanding'],
    ['principal_outstanding', fin.totals.principal_closing, 'Financial Summary: principal closing'],
    ['interest_outstanding', active.totals.interest_outstanding, 'Active Loan: interest outstanding'],
    ['total_overdue', over.totals.overdue_amount, 'Overdue: overdue amount'],
  ];
  let bad = 0;
  for (const [kn, rv, rn] of pairs) {
    const kv = Number(k[kn].shown).toFixed(2);
    const diff = ((Math.round(Number(kv) * 100) - Math.round(Number(rv) * 100)) / 100).toFixed(2);
    if (diff !== '0.00') bad += 1;
    gate(`KPI ${kn.padEnd(24)} ${kv.padStart(10)} = ${rn.padEnd(38)} ${rv.padStart(10)}  difference ${diff}`);
  }
  if (bad) throw new Error(`${bad} KPIs differ from their reports`);
  gate(`reconciliation: daily ${daily.reconciliation.difference}, active ${active.reconciliation.difference}, disbursement ${disb.reconciliation.difference}, financial ${fin.reconciliation.difference}`);
  // The filters live in the URL: choosing an agent changes the address and the figures.
  await page.getByLabel('Field agent').selectOption({ label: psql("SELECT full_name FROM users WHERE phone = '9000000003'") });
  await page.waitForURL(/agent_id=[0-9a-f-]{36}/);
  const agentBId = new URL(page.url()).searchParams.get('agent_id');
  const bActive = await report(page, 'active_loan', `from=${from}&to=${today}&agent_id=${agentBId}`);
  await page.locator('main a[title]').filter({ hasText: new RegExp(`^Principal outstanding.*${Number(bActive.totals.principal_outstanding).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`) }).first().waitFor();
  const bCard = await card('Principal outstanding');
  gate(`filtered URL: ${page.url().replace(base, '')}`);
  gate(`Agent B filter: principal outstanding card ${bCard.shown} = Active Loan report for Agent B ${bActive.totals.principal_outstanding}`);
  if (Number(bCard.shown).toFixed(2) !== bActive.totals.principal_outstanding) throw new Error('filtered card differs');
  await shot(page, 'admin-dashboard-agent-b');

  // ---- Reports, with downloads ----
  await page.goto(`${base}/reports`);
  await page.getByText('Financial Summary').first().waitFor();
  await shot(page, 'reports-list');
  await page.goto(`${base}/reports/daily_collection?from=${from}&to=${today}`);
  await page.getByText('Principal check (§22.3)').waitFor();
  await shot(page, 'report-daily-collection');
  for (const [name, ext] of [['PDF', 'pdf'], ['Excel', 'xlsx']]) {
    const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.getByRole('button', { name, exact: true }).click()]);
    const file = join(shots, `export-daily-collection.${ext}`);
    await dl.saveAs(file);
    const head = readFileSync(file).subarray(0, 4);
    gate(`${name} export downloaded: ${dl.suggestedFilename()} ${readFileSync(file).length} bytes, starts ${JSON.stringify(head.toString('latin1'))}`);
  }
  await page.goto(`${base}/reports/financial_summary?from=${from}&to=${today}`);
  await page.getByText('Principal check (§22.3)').waitFor();
  await shot(page, 'report-financial-summary');
  gate(`exports recorded:\n${psql("SELECT e.report_code || ' | ' || e.format || ' | final ' || e.final || ' | ' || coalesce(r.status, 'queued') || ' | rows ' || coalesce(r.row_count::text, '-') || ' | ' || coalesce(f.classification, '-') || ' | drive ' || coalesce(f.drive_allowed::text, '-') FROM report_exports e LEFT JOIN report_export_results r ON r.export_id = e.id LEFT JOIN files f ON f.id = r.file_id ORDER BY e.requested_at")}`);

  // ---- Gate 2: a broken total (this throwaway stack only) ----
  const alloc = psql(`SELECT a.id || ' | ' || a.amount FROM payment_allocations a JOIN payments p ON p.id = a.payment_id WHERE p.loan_id = '${loans[2].id}' AND a.component = 'principal' AND a.amount > 0 ORDER BY p.collected_at LIMIT 1`).split(' | ');
  const tamper = (sql) => psql(`BEGIN; ALTER TABLE payment_allocations DISABLE TRIGGER trg_payment_allocations_append_only; ${sql}; ALTER TABLE payment_allocations ENABLE TRIGGER trg_payment_allocations_append_only; COMMIT;`);
  tamper(`UPDATE payment_allocations SET amount = amount + 0.01 WHERE id = '${alloc[0]}'`);
  gate(`throwaway stack: allocation ${alloc[0]} changed from ${alloc[1]} to ${psql(`SELECT amount FROM payment_allocations WHERE id = '${alloc[0]}'`)} with the append-only trigger disabled`);
  try {
    await page.goto(`${base}/reports/daily_collection?from=${from}&to=${today}`);
    await page.getByRole('alert').filter({ hasText: 'Does not reconcile' }).waitFor();
    gate(`banner: ${(await page.getByRole('alert').filter({ hasText: 'Does not reconcile' }).innerText()).replace(/\s+/g, ' ')}`);
    gate(`final PDF button disabled: ${await page.getByRole('button', { name: 'PDF', exact: true }).isDisabled()}; Excel disabled: ${await page.getByRole('button', { name: 'Excel', exact: true }).isDisabled()}`);
    await shot(page, 'report-does-not-reconcile');
    const refused = await api(page, 'POST', '/reports/daily_collection/export', { format: 'pdf', filters: { from, to: today } }, { allow: [409] });
    gate(`final export through the API: ${refused.status} ${refused.code}: ${refused.detail}`);
    if (refused.status !== 409) throw new Error('final export was not refused');
    const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), page.getByRole('button', { name: 'Draft PDF' }).click()]);
    const file = join(shots, 'export-daily-collection-DRAFT.pdf');
    await dl.saveAs(file);
    gate(`draft export downloaded: ${dl.suggestedFilename()} ${readFileSync(file).length} bytes`);
  } finally {
    tamper(`UPDATE payment_allocations SET amount = ${alloc[1]} WHERE id = '${alloc[0]}'`);
  }
  const back = await report(page, 'daily_collection', `from=${from}&to=${today}`);
  gate(`allocation put back: ${psql(`SELECT amount FROM payment_allocations WHERE id = '${alloc[0]}'`)}; reconciliation difference ${back.reconciliation.difference}, matches ${back.reconciliation.matches}`);

  // ---- Gate 3: agents at 360 px; each sees only their own loans ----
  for (const [who, phone] of [['Agent A', AGENT], ['Agent B', '9000000003']]) {
    const s = await signIn(browser, phone, { viewport: PHONE });
    const a = s.page;
    await a.goto(`${base}/`);
    await a.getByText('Collected today').waitFor();
    await sleep(500);
    await shot(a, `${who.toLowerCase().replace(' ', '-')}-dashboard-360`);
    const agentId = psql(`SELECT id FROM users WHERE phone = '${phone}'`);
    const scope = psql(`SELECT string_agg(l.loan_no, ',' ORDER BY l.loan_no) FROM loans l WHERE l.id IN (SELECT loan_id FROM collection_assignments WHERE agent_id = '${agentId}' AND effective_to IS NULL) OR l.customer_id IN (SELECT id FROM customers WHERE created_by = '${agentId}')`);
    gate(`${who}: loans they collect or whose customers they registered (psql): ${scope}`);
    for (const code of ['daily_collection', 'active_loan', 'overdue', 'sales']) {
      const r = await report(a, code, `from=${from}&to=${today}`);
      const seen = [...new Set(r.rows.map((x) => x.loan_no).filter(Boolean))].sort();
      const foreign = seen.filter((n) => !scope.split(',').includes(n));
      gate(`${who} ${code.padEnd(17)} rows ${String(r.row_count).padStart(2)}  loans ${seen.join(',') || '-'}  foreign ${foreign.length}`);
      if (foreign.length) throw new Error(`${who} sees ${foreign}`);
    }
    const dash = await api(a, 'GET', '/dashboard/agent');
    const dueToday = await report(a, 'daily_collection', `from=${today}&to=${today}`);
    gate(`${who} dashboard: target ${dash.collection_target_today} = Daily Collection due ${dueToday.totals.due_on_date}; remaining ${dash.remaining_target} from ${dash.remaining_people}; overdue ${dash.overdue.amount}`);
    if (dash.collection_target_today !== dueToday.totals.due_on_date) throw new Error('agent target differs from report');
    for (const code of ['disbursement', 'financial_summary']) {
      const r = await api(a, 'GET', `/reports/${code}?from=${from}&to=${today}`, undefined, { allow: [403] });
      gate(`${who} ${code}: ${r.status} ${r.code}`);
    }
    if (who === 'Agent B') {
      await a.goto(`${base}/reports/active_loan?from=${from}&to=${today}`);
      await a.getByText('Totals').waitFor();
      await shot(a, 'agent-b-active-loan-360');
    }
    await s.ctx.close();
  }
  log('done');
} finally {
  await browser.close();
}
