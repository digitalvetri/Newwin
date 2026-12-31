/**
 * The Phase 3 gate (docs/NEW_WIN_FIX_ALL.md, A7): one test for every row of the roles table, in the
 * order the work is done. The same DUMMY person goes from walk-in to a closed loan, with one person in
 * each role: a Branch Manager, an Admin and a Branch Credit Manager. At each step the others are refused
 * by the server first, so a refusal cannot be only a hidden button.
 */
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { VerificationsService } from '../src/modules/verifications/verifications.service';
import { adminSession, agentSession, officeSession, ownerQuery, startHarness, type Harness, type Session } from './harness';
import { cleanFile, reauth } from './loan-fixtures';
import { cardBack, dummySigner, secureQrText } from './secure-qr';

const signer = dummySigner();
const reason = 'DUMMY: roles table';
let h: Harness;
let admin: Session;
let manager: Session;
let credit: Session;
let agent: Session;
let blank: Buffer;
const me: { walkIn: string; customer: string; app: string; loan: string; payout: string; upi: string } = {} as never;

type Method = 'get' | 'post' | 'put' | 'patch';
const call = (s: Session, m: Method, path: string, body?: object | Buffer) => {
  const r = s.agent[m](`/api/v1${path}`).set('X-CSRF-Token', s.csrf).set('Idempotency-Key', randomUUID());
  if (Buffer.isBuffer(body)) return r.set('Content-Type', 'application/octet-stream').send(body);
  return body ? r.send(body) : r;
};
/** The others are refused with 403 first, then the right person's own request works. */
async function only(who: Session, others: Session[], m: Method, path: string, body?: object | Buffer) {
  for (const o of others) {
    const no = await call(o, m, path, body);
    expect([no.status, no.body.code], `${m} ${path}: ${no.text}`).toEqual([403, 'forbidden']);
  }
  const ok = await call(who, m, path, body);
  expect(ok.status, `${m} ${path}: ${ok.text}`).toBeLessThan(300);
  return ok.body.data;
}
const sees = async (people: Session[], path: string) => {
  for (const p of people) expect((await call(p, 'get', path)).status, path).toBe(200);
};
const version = async (table: string, id: string) => (await ownerQuery(h, `SELECT version FROM ${table} WHERE id = $1`, [id]))[0].version;
const walkIn = (name: string, primary_mobile: string) => ({
  full_name: name, date_of_birth: '1989-06-15', gender: 'female', primary_mobile, branch_id: h.ids.branch1, center_id: h.ids.center1,
  consent: { notice_version: 'DUMMY-v1', language: 'ta', method: 'in_app' },
});
const daysAgo = (n: number) => new Date(Date.now() + 330 * 60_000 - n * 86_400_000).toISOString().slice(0, 10);

beforeAll(async () => {
  h = await startHarness('api_a7_table', { aadhaarQr: { testSignerPem: signer.publicPem } });
  admin = await adminSession(h);
  manager = await officeSession(h, 'manager');
  credit = await officeSession(h, 'credit');
  agent = await agentSession(h, 'agentA');
  blank = await sharp({ create: { width: 800, height: 500, channels: 3, background: '#ffffff' } }).png().toBuffer();
  // As in every loan test: DUMMY-FLAT is approved, and no signed paper is asked for.
  await ownerQuery(h, "UPDATE settings SET value = '[]'::jsonb WHERE key = 'disbursement_required_signed_documents'");
  const [policy] = await ownerQuery(h, "SELECT id FROM interest_policies WHERE code = 'DUMMY-FLAT' AND version = 1");
  await reauth(admin);
  await only(admin, [], 'post', `/policies/${policy.id}/approve`, { approval_document_file_id: await cleanFile(h, admin.userId, 'financial', 'application/pdf'), effective_from: '2026-01-01' });
}, 120_000);
afterAll(async () => h?.close());

describe('A7: every row of the table, on one loan from walk-in to closed', () => {
  it('Walk-in, Aadhaar, PAN: the Branch Manager does it; Admin and Credit Manager view', async () => {
    me.walkIn = (await only(manager, [admin, credit], 'post', '/walk-ins', walkIn('DUMMY Meena Kumari', '9820000001'))).id;
    await only(manager, [admin, credit], 'put', `/walk-ins/${me.walkIn}/aadhaar?part=front`, blank);
    await only(manager, [admin, credit], 'put', `/walk-ins/${me.walkIn}/aadhaar?part=back`, await cardBack(await secureQrText(signer.privatePem)));
    expect((await only(manager, [admin, credit], 'post', `/walk-ins/${me.walkIn}/aadhaar/submit`, { photo_matches: true })).walk_in_status).toBe('verified');
    await only(manager, [admin, credit], 'put', `/walk-ins/${me.walkIn}/pan`, { pan_number: 'ABCPD1234F' });
    await sees([admin, credit], `/walk-ins/${me.walkIn}`);
    me.customer = (await only(manager, [admin, credit], 'post', `/walk-ins/${me.walkIn}/convert`, {})).customer_id;
    const consent = await only(manager, [admin, credit], 'post', '/consents', { customer_id: me.customer, purpose: 'pan_verification', notice_version: 'DUMMY-v1', language: 'ta', method: 'in_app' });
    await only(manager, [admin, credit], 'post', '/verifications', { customer_id: me.customer, verification_type: 'pan', consent_id: consent.id });
    await h.built.app.get(VerificationsService).drain();
    await sees([admin, credit], `/verifications?customer_id=${me.customer}`);
  });

  it('Accept an Aadhaar whose QR was not read: the Admin only', async () => {
    const other = (await only(manager, [], 'post', '/walk-ins', walkIn('DUMMY Unread Card', '9820000002'))).id;
    for (const part of ['front', 'back']) await only(manager, [], 'put', `/walk-ins/${other}/aadhaar?part=${part}`, blank);
    expect((await only(manager, [], 'post', `/walk-ins/${other}/aadhaar/submit`, { photo_matches: true })).status).toBe('manual_review');
    await only(admin, [manager, credit], 'post', `/walk-ins/${other}/aadhaar/review`, { decision: 'accept', remarks: reason, aadhaar_last4: '8642' });
  });

  it('Customers, groups, documents: the Branch Manager adds and edits; the others view', async () => {
    await only(manager, [admin, credit], 'post', '/customers', { full_name: 'DUMMY Added', date_of_birth: '1990-01-01', primary_mobile: '9820000003', branch_id: h.ids.branch1, center_id: h.ids.center1 });
    const photo = await cleanFile(h, manager.userId, 'photo');
    await only(manager, [admin, credit], 'patch', `/customers/${me.customer}`, { marital_status: 'married', occupation: 'DUMMY tailoring', photo_file_id: photo, version: await version('customers', me.customer) });
    await only(manager, [admin, credit], 'put', `/customers/${me.customer}/address`, { address_type: 'present', door_number: '7', street: 'DUMMY Street', city: 'DUMMY Town', district: 'DUMMY', state: 'Tamil Nadu', pin_code: '600001', residence_years: 5, ownership_status: 'rented' });
    await only(manager, [admin, credit], 'post', `/customers/${me.customer}/nominees`, { full_name: 'DUMMY Nominee', relationship: 'Son', age: 20 });
    await only(manager, [admin, credit], 'post', `/customers/${me.customer}/income-assessments`, { area_type: 'urban', family_size: 4, earning_members: 2, dependent_members: 2, customer_monthly_income: '9000.00', household_annual_income: '180000.00', existing_loans: [], no_existing_loans: true, existing_monthly_obligations: '0.00' });
    await only(manager, [admin, credit], 'post', `/customers/${me.customer}/documents`, { document_type: 'pan', file_id: await cleanFile(h, manager.userId, 'identity') });
    const group = await only(manager, [admin, credit], 'post', '/groups', { name: 'DUMMY Roles Group', branch_id: h.ids.branch1, center_id: h.ids.center1, main_location: 'DUMMY', formed_on: daysAgo(1), agent_id: h.ids.agentA });
    await only(manager, [admin, credit], 'patch', `/groups/${group.id}`, { version: await version('groups', group.id), main_location: 'DUMMY renamed' });
    await sees([admin, credit], `/customers/${me.customer}`);
    await sees([admin, credit], `/customers/${me.customer}/documents`);
    await sees([admin, credit], `/groups/${group.id}`);
  });

  it('Loan application: the Branch Manager creates and submits; the others view', async () => {
    const [product] = await ownerQuery(h, "SELECT id FROM loan_products WHERE loan_type = 'individual' AND is_active");
    await only(manager, [admin, credit], 'post', '/consents', { customer_id: me.customer, purpose: 'loan_processing', notice_version: 'DUMMY-v1', language: 'ta', method: 'in_app' });
    me.app = (await only(manager, [admin, credit], 'post', '/applications', { product_id: product.id, customer_id: me.customer, requested_total: '10000', tenure_weeks: 10, purpose: 'DUMMY loan' })).id;
    await ownerQuery(h, "UPDATE files SET scan_status = 'clean' WHERE scan_status = 'pending'"); // the worker's virus scan does not run here
    const sent = await only(manager, [admin, credit], 'post', `/applications/${me.app}/submit`, { version: await version('loan_applications', me.app) });
    expect(sent.status).toBe('verification_completed');
    await sees([admin, credit], `/applications/${me.app}`);
  });

  it('Approve or reject a loan: the Admin only', async () => {
    await only(admin, [manager, credit], 'post', `/applications/${me.app}/start-review`, { version: await version('loan_applications', me.app) });
    for (const s of [manager, credit]) expect((await call(s, 'post', `/applications/${me.app}/reject`, { reason, version: await version('loan_applications', me.app) })).status).toBe(403);
    const [m] = await ownerQuery(h, 'SELECT id FROM application_members WHERE application_id = $1', [me.app]);
    const [policy] = await ownerQuery(h, "SELECT id FROM interest_policies WHERE code = 'DUMMY-FLAT' AND version = 1");
    await reauth(admin);
    await only(admin, [manager, credit], 'post', `/applications/${me.app}/approve`, { interest_policy_id: policy.id, tenure_weeks: 10, members: [{ application_member_id: m.id, decision: 'approved', sanctioned_amount: '10000.00' }], version: await version('loan_applications', me.app) });
    me.loan = (await ownerQuery(h, 'SELECT id FROM loans WHERE application_id = $1', [me.app]))[0].id;
  });

  it('Give the money and record it: the Credit Manager; Admin views, the Branch Manager does not see payouts', async () => {
    const pay = (net_amount: string) => ({ loan_id: me.loan, net_amount, deductions: [], payment_method: 'cash', beneficiary_name: 'DUMMY Meena Kumari' });
    await reauth(credit);
    const other = await call(credit, 'post', '/disbursements', pay('9999.00'));
    expect(other.status, other.text).toBeGreaterThanOrEqual(400);
    me.payout = (await only(credit, [admin, manager], 'post', '/disbursements', pay('10000.00'))).id;
    expect((await call(credit, 'post', '/disbursements', pay('10000.00'))).status).toBe(409);
    const given = { result: 'successful', transaction_reference: 'DUMMY-A7', evidence_file_id: await cleanFile(h, credit.userId, 'financial', 'application/pdf'), occurred_at: `${daysAgo(78)}T10:00:00+05:30` };
    expect((await only(credit, [admin, manager], 'post', `/disbursements/${me.payout}/result`, given)).loan_status).toBe('active');
    expect((await call(credit, 'post', '/disbursements', pay('10000.00'))).status).toBe(409);
    await sees([admin], `/disbursements/${me.payout}`);
    expect((await call(manager, 'get', `/disbursements/${me.payout}`)).status).toBe(403);
    // Three people: who applied, who approved and who paid.
    const [who] = await ownerQuery(h, 'SELECT a.created_by, v.decided_by, d.prepared_by FROM loan_applications a JOIN approvals v ON v.application_id = a.id JOIN loans l ON l.application_id = a.id JOIN disbursements d ON d.loan_id = l.id WHERE l.id = $1', [me.loan]);
    expect(Object.values(who)).toEqual([manager.userId, admin.userId, credit.userId]);
  });

  const collect = (amount: string, mode: 'cash' | 'upi') => ({ client_uuid: randomUUID(), loan_id: me.loan, amount, payment_mode: mode, collected_at: new Date().toISOString(), ...(mode === 'upi' ? { transaction_reference: `DUMMY-A7-${randomUUID().slice(0, 8)}` } : {}) });

  it('Record collections, print receipts: the Credit Manager; the others view', async () => {
    const p = await only(credit, [admin, manager], 'post', '/collections', collect('1023.00', 'cash'));
    // No receipt layout is switched on here (decision 0014), so the right person gets as far as that.
    for (const s of [admin, manager]) expect((await call(s, 'post', `/receipts/${p.receipt_no}/print-link`, {})).status).toBe(403);
    expect((await call(credit, 'post', `/receipts/${p.receipt_no}/print-link`, {})).body.code).toBe('template_not_active');
    await sees([admin, manager], `/collections/${p.payment_id}`);
    await sees([admin, manager], `/receipts/${p.receipt_no}`);
  });

  it('Confirm UPI and bank payments: the Admin those of the Credit Manager, the Credit Manager those of field agents', async () => {
    // The field agent works on this borrower for the Credit Manager.
    await only(admin, [manager, credit], 'post', '/assignments', { agent_id: h.ids.agentA, targets: [{ type: 'customer', id: me.customer }], reason });
    const byAgent = (await only(agent, [], 'post', '/collections', collect('1023.00', 'upi'))).payment_id;
    const byCredit = (await only(credit, [], 'post', '/collections', collect('1023.00', 'upi'))).payment_id;
    const post = { decision: 'posted' };
    const no = async (s: Session, id: string) => expect((await call(s, 'post', `/collections/${id}/confirm`, post)).status).toBe(403);
    for (const s of [manager, agent, admin]) await no(s, byAgent);
    for (const s of [manager, agent, credit]) await no(s, byCredit);
    await only(credit, [], 'post', `/collections/${byAgent}/confirm`, post);
    await only(admin, [], 'post', `/collections/${byCredit}/confirm`, post);
    me.upi = byCredit;
  });

  it('Ask for a payment reversal: the Credit Manager only. Approve it: the Admin only', async () => {
    const ask = await only(credit, [admin, manager], 'post', `/collections/${me.upi}/reversal-requests`, { reason });
    await reauth(admin);
    expect((await only(admin, [manager, credit], 'post', `/reversal-requests/${ask.id}/decide`, { decision: 'approved' })).payment_status).toBe('reversed');
  });

  it('Overdue follow-up: the Credit Manager does it; the others view', async () => {
    await sees([admin, manager, credit], '/overdue');
    await only(credit, [admin, manager], 'post', '/followups', { loan_id: me.loan, channel: 'phone', contacted_at: new Date().toISOString(), outcome: 'promise_to_pay', promised_date: daysAgo(-2), promised_amount: '1023.00', outside_hours_reason: reason });
    await sees([admin, manager], `/loans/${me.loan}/followups`);
  });

  it('the last payment closes the loan, and every balance is zero', async () => {
    const [owed] = await ownerQuery(h, 'SELECT sum(i.total_due - i.principal_paid - i.interest_paid)::text AS n FROM repayment_instalments i JOIN repayment_schedules s ON s.id = i.schedule_id AND s.is_current WHERE i.loan_id = $1', [me.loan]);
    expect(owed.n).toBe('8184.00'); // 10,230 less two payments of 1,023; the third was reversed
    expect((await only(credit, [admin, manager], 'post', '/collections', collect(owed.n, 'cash'))).loan_status).toBe('closed');
    const loan = (await call(admin, 'get', `/loans/${me.loan}`)).body.data;
    expect(loan.status).toBe('closed');
    expect(new Set(Object.values(loan.balances))).toEqual(new Set(['0.00']));
  });

  it('Expenses: the Credit Manager adds, the Admin views and corrects, the Branch Manager views', async () => {
    const c = await only(admin, [manager, credit], 'post', '/expense-categories', { name: 'DUMMY Travel' });
    const e = await only(credit, [admin, manager], 'post', '/expenses', { branch_id: h.ids.branch1, category_id: c.id, expense_date: daysAgo(0), amount: '10.00' });
    await sees([admin, manager, credit], `/expenses?month=${daysAgo(0).slice(0, 7)}`);
    await only(admin, [manager, credit], 'post', `/expenses/${e.id}/reverse`, { reason });
  });

  it('Reports: both managers and the Admin every branch; who sees only their own customers, only those (C-12)', async () => {
    const at = (s: Session, branch: string) => call(s, 'get', `/reports/sales?from=${daysAgo(90)}&to=${daysAgo(0)}&branch_id=${branch}`);
    const count = async (s: Session, branch: string) => (await at(s, branch)).body.data?.rows?.length ?? 0;
    const other = await officeSession(h, 'credit', 'own');
    for (const s of [manager, credit, admin]) expect(await count(s, h.ids.branch1)).toBeGreaterThan(0);
    expect(await count(other, h.ids.branch1)).toBe(0);
    expect((await at(admin, h.ids.branch2)).status).toBe(200);
  });

  it('Users, loan products, interest, settings, audit log: the Admin only', async () => {
    const [role] = await ownerQuery(h, "SELECT id FROM roles WHERE code = 'ADMIN'");
    const [product] = await ownerQuery(h, "SELECT id, name FROM loan_products WHERE loan_type = 'individual'");
    const [policy] = await ownerQuery(h, "SELECT id FROM interest_policies WHERE status = 'approved' LIMIT 1");
    await only(admin, [manager, credit], 'post', '/users', { full_name: 'DUMMY Admin Three', phone: '9820000009', role_ids: [role.id] });
    await only(admin, [manager, credit], 'patch', `/products/${product.id}`, { name: product.name });
    await only(admin, [manager, credit], 'get', `/policies/${policy.id}`);
    await only(admin, [manager, credit], 'put', '/settings/integration_aadhaar_qr_enabled', { value: true, is_confirmed: false, reason });
    // C-15: no other system value can be seen or changed through the API, not even by the Admin.
    expect((await call(admin, 'put', '/settings/expected_branch_count', { value: 3, is_confirmed: false, reason })).status).toBe(404);
    expect((await call(admin, 'get', '/settings')).body.data.filter((x: { key: string }) => !x.key.startsWith('integration_'))).toEqual([]);
    await only(admin, [manager, credit], 'get', '/audit-logs');
  });

  it('rule 7: every refusal above is in the audit log, for each of the three people', async () => {
    const rows = await ownerQuery(h, "SELECT actor_id, count(*)::int AS n FROM audit_logs WHERE action = 'access.refused' GROUP BY 1");
    for (const s of [admin, manager, credit]) expect(rows.find((r) => r.actor_id === s.userId)?.n).toBeGreaterThan(5);
  });
});
