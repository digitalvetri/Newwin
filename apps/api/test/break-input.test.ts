/**
 * NEWWIN_FINAL A5 step 15: odd input in every form. Each box of each form gets the same list of odd things. Every
 * answer must be "saved, and shown back as typed" or "refused, with plain words at that box": never a 500, never
 * a cut-off value, never the words of a program. The second part does it on the screens. DUMMY people only.
 */
import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RateLimiter } from '../src/common/rate-limit';
import { adminSession, agentSession, officeSession, ownerQuery, setSetting, startHarness, type Harness, type Session } from './harness';
import { activeGroupLoans, activeIndividualLoan, cleanFile, completeCustomer, csrf, familyIncome, makeSale, reauth } from './loan-fixtures';

const LONG = 'அ long word '.repeat(420).slice(0, 5000).replace(/ $/, 'x');
const TAMIL = 'மீனாட்சி சுந்தரம்';
const EMOJI = 'Meena 🙏🏽👩‍👩‍👧';
/** Made up: twelve digits with a right check digit. */
const AADHAAR = '999999990019';
const ODD: Record<string, unknown> = {
  empty: '', spaces: '   ', 'very long': LONG, Tamil: TAMIL, emoji: EMOJI, '9000': '9000', '9,000': '9,000', '-5': '-5', '0': '0', '1e5': '1e5', 'twelve nines': '999999999999', 'an Aadhaar number': AADHAAR,
  '29 Feb 2027': '2027-02-29', '29 Feb 2028': '2028-02-29', 'month end': '2026-11-30', 'date 31 April': '2026-04-31', 'year 0001': '0001-01-01',
};
const ODD_NUMBERS: Record<string, unknown> = { ...ODD, nothing: null, 'number 9000': 9000, 'minus five': -5, zero: 0, '1e5 number': 1e5, half: 1.5, huge: 1e15 };
/** The words of a program, or of a form nobody sees. */
const NOT_PLAIN = /invalid (input|type|value|string|option)|undefined|\bnull\b|\bNaN\b|\[object|expected|regex|YYYY|\bJSON\b|\bUUID\b|constraint|syntax|enum|^\s*$/i;

let h: Harness;
let who: Record<'admin' | 'manager' | 'credit' | 'agentA', Session>;
const made: Record<string, string> = {};
let n = 0;
const next = () => String(++n);

interface Form {
  as: keyof typeof who;
  send: (id: string) => string;
  body: () => object | Promise<object>;
  /** Something new to press on each time, for a button that works once. Gives its ID. */
  fresh?: () => Promise<string>;
  /** Where the saved form is read again. */
  read?: (res: any) => string | null;
  /** Boxes that are not typed: chosen, or made by the page. Only "refused in plain words" is asked of them. */
  key?: boolean;
  /** Boxes whose text is kept in another form or not shown again, and why. */
  other?: Record<string, string>;
}
const COMPACT = { number: 'kept without the spaces and dashes' };
/** One box that is wrong because of another: said at the other one, in words that name both. */
const OF_ANOTHER_BOX = /Lines total ₹|The household earns at least|Must be less than a full day|The charges must be less than|Must be on or after the first day/;
const today = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const people = async () => (await completeCustomer(h, `DUMMY Input ${next()}`, 'IN')).id;
const card = (id_type: string, over: object) => ({ id_type, name_on_card: 'DUMMY Card', ...over });
const loanOf = async (disbursedAt = '2026-12-10T10:00:00+05:30') => (await activeIndividualLoan(h, who, { name: `DUMMY Input Loan ${next()}`, amount: '10000.00', weeks: 10, disbursedAt, prefix: `L${n}` })).loan.id;

const FORMS: Record<string, Form> = {
  'Verification: new walk-in': {
    as: 'manager', send: () => 'POST /walk-ins', read: (r) => `/walk-ins/${r.data.id}`,
    body: () => ({ full_name: 'DUMMY Walk', date_of_birth: '1990-01-01', gender: 'female', primary_mobile: `98765${String(10000 + Number(next()))}`, branch_id: h.ids.branch1, father_name: 'DUMMY Father', spouse_name: 'DUMMY Spouse', address: { door_number: '1', street: 'DUMMY Street', area: 'DUMMY Area', village: 'DUMMY Village', city: 'Coimbatore', district: 'Coimbatore', state: 'Tamil Nadu', pin_code: '641001', landmark: 'DUMMY Temple' }, consent: { notice_version: 'DUMMY-v1', language: 'ta', method: 'in_app' } }),
  },
  'Verification: answer of a check': { as: 'admin', send: () => `POST /walk-ins/${made.walkIn}/aadhaar/review`, body: () => ({ decision: 'accept', remarks: 'DUMMY looked at the card' }) },
  'Verification: second ID, PAN': { as: 'manager', send: () => `PUT /walk-ins/${made.walkIn}/id-card`, read: () => `/walk-ins/${made.walkIn}`, body: () => card('pan', { number: 'ABCPD1234F', relative_name: 'DUMMY Father', date_of_birth: '1990-01-01' }) },
  'Verification: second ID, driving licence': { as: 'manager', send: () => `PUT /walk-ins/${made.walkIn}/id-card`, read: () => `/walk-ins/${made.walkIn}`, body: () => card('driving_licence', { number: 'TN3720200001234', date_of_birth: '1990-01-01', address: 'DUMMY Street', valid_until: '2030-01-31' }) },
  'Customer: second ID, voter ID': { as: 'manager', send: () => `PUT /customers/${made.customer}/id-card`, read: () => `/customers/${made.customer}`, body: () => card('voter_id', { number: 'ABC1234567', relative_name: 'DUMMY Father', age_on_card: 36, address: 'DUMMY Street' }), other: COMPACT },
  'Customer: second ID, ration card': { as: 'manager', send: () => `PUT /customers/${made.customer}/id-card`, read: () => `/customers/${made.customer}`, body: () => card('ration_card', { number: 'DUMMY123456', address: 'DUMMY Street', family: [{ full_name: 'DUMMY Child', relationship: 'Son', age: 9 }] }), other: COMPACT },
  'Customer: second ID, passport': { as: 'manager', send: () => `PUT /customers/${made.customer}/id-card`, read: () => `/customers/${made.customer}`, body: () => card('passport', { number: 'A1234567', date_of_birth: '1990-01-01', valid_until: '2030-01-31' }) },
  'Customer: personal': {
    as: 'manager', send: () => `PATCH /customers/${made.customer}`, read: () => `/customers/${made.customer}`,
    body: async () => ({ version: (await ownerQuery(h, 'SELECT version FROM customers WHERE id = $1', [made.customer]))[0].version, full_name: 'DUMMY Input', full_name_ta: TAMIL, date_of_birth: '1990-01-01', father_name: 'DUMMY Father', father_dob: '1960-01-01', spouse_name: 'DUMMY Spouse', spouse_dob: '1988-01-01', occupation: 'DUMMY tailoring', education: 'DUMMY 10th', primary_mobile: '9876512345', alternate_mobile: '9876512346', extra_mobiles: ['9876512347'], email: 'dummy@dummy.test', correction_reason: 'DUMMY typed wrong' }), other: { correction_reason: 'goes to the audit log' },
  },
  'Customer: address': { as: 'manager', send: () => `PUT /customers/${made.customer}/address`, read: () => `/customers/${made.customer}`, body: () => ({ same_as_aadhaar: false, door_number: '1', street: 'DUMMY Street', area: 'DUMMY Area', village: 'DUMMY Village', city: 'Coimbatore', district: 'Coimbatore', state: 'Tamil Nadu', pin_code: '641001', landmark: 'DUMMY Temple', residence_years: 5, ownership_status: 'rented' }) },
  'Customer: address on the card': { as: 'manager', send: () => `PUT /customers/${made.customer}/aadhaar-address`, read: () => `/customers/${made.customer}`, body: () => ({ door_number: '1', street: 'DUMMY Street', area: 'DUMMY Area', city: 'Coimbatore', state: 'Tamil Nadu', pin_code: '641001', correction_reason: 'DUMMY typed wrong' }), other: { correction_reason: 'goes to the audit log' } },
  'Customer: last four digits': { as: 'manager', send: () => `PUT /customers/${made.customer}/identifiers`, body: () => ({ id_type: 'aadhaar', value: '1234' }), read: () => `/customers/${made.customer}` },
  'Customer: family and income': { as: 'manager', send: () => `PUT /customers/${made.customer}/family-income`, read: () => `/customers/${made.customer}`, body: () => familyIncome({ other_income_sources: 'DUMMY goats', has_existing_loans: true, existing_loans: [{ lender: 'DUMMY Bank', loan_amount: '20000.00', instalment: '500.00' }], assets: [{ asset_type: 'land', size_sqft: 1200, description: 'DUMMY field' }] }) },
  'Customer: co-borrower': { as: 'manager', send: () => `PUT /customers/${made.customer}/co-borrower`, read: () => `/customers/${made.customer}`, body: () => ({ full_name: 'DUMMY Selvam', relationship: 'Husband', age: 42, phone: '9000000012', agreed: true, id_type: null, id_file_id: null, signature_file_id: null, is_nominee: false, nominee: { full_name: 'DUMMY Nominee', relationship: 'Son', age: 20, phone: '9000000013' } }) },
  'Customer: another branch': { as: 'admin', send: () => `POST /customers/${made.moving}/branch`, body: async () => ({ branch_id: (await ownerQuery(h, 'SELECT branch_id FROM customers WHERE id = $1', [made.moving]))[0].branch_id === h.ids.branch1 ? h.ids.branch2 : h.ids.branch1, center_id: null, reason: 'DUMMY moved house' }), other: { reason: 'goes to the audit log' } },
  'Customer: another document': { as: 'manager', send: () => `POST /customers/${made.customer}/documents`, read: () => `/customers/${made.customer}/documents`, body: async () => ({ document_type: 'other', file_id: await cleanFile(h, who.manager.userId, 'identity'), name: 'DUMMY paper' }) },
  'Sales: group, individual or business form': {
    as: 'agentA', send: () => `PUT /sales/${made.sale}`, read: () => `/sales/${made.sale}`,
    body: async () => ({ version: (await who.agentA.agent.get(`/api/v1/sales/${made.sale}`)).body.data.version, data: { name: 'DUMMY Input Group', created_on: today(), cgt: { user_id: null, name: 'DUMMY Trainer', date: today(), time: '10:00' }, members: [{ customer_id: made.ready, amount: '10000', times: 10, purpose: 'Other', purpose_other: 'DUMMY goats' }], business: { name: 'DUMMY Shop', business_type: 'other', business_type_other: 'DUMMY kind', address: 'DUMMY Street' } } }),
  },
  'Group: name and date': { as: 'manager', send: () => `PATCH /groups/${made.group}`, read: () => `/groups/${made.group}`, body: async () => ({ version: (await ownerQuery(h, 'SELECT version FROM groups WHERE id = $1', [made.group]))[0].version, name: 'DUMMY Input Again', formed_on: '2026-12-01' }) },
  'Group: CGT': { as: 'manager', send: () => `PUT /groups/${made.group}/cgt`, read: () => `/groups/${made.group}`, body: () => ({ user_id: null, name: 'DUMMY Trainer', date: today(), time: '11:00' }) },
  'GRT: notes and place': { as: 'manager', fresh: cgtDone, read: () => `/grt/${made.group}`, send: () => `PUT /grt/${made.group}`, body: () => ({ notes: 'DUMMY notes', meets: { at: 'other', words: 'DUMMY hall', no_pin_reason: 'DUMMY no signal' } }) },
  'GRT: new date': { as: 'manager', fresh: cgtDone, read: () => `/grt/${made.group}`, send: () => `POST /grt/${made.group}/date`, body: () => ({ date: today(), time: '10:00', reason: 'DUMMY rain' }) },
  'Approval: remark': { as: 'admin', send: () => `POST /applications/${made.app}/remarks`, read: () => `/applications/${made.app}/history`, body: () => ({ text: 'DUMMY remark' }) },
  'Approval: reject': { as: 'admin', send: () => `POST /applications/${made.app}/reject`, body: () => ({ reason: 'DUMMY income is too low', version: 99 }) },
  'Approval: send back': { as: 'admin', send: () => `POST /applications/${made.app}/request-correction`, body: () => ({ reason: 'DUMMY amount', items: [{ field: 'members' }], version: 99 }) },
  'Approval: approve': { as: 'admin', send: () => `POST /applications/${made.app}/approve`, body: async () => ({ members: [{ application_member_id: made.member, decision: 'approved', sanctioned_amount: '10000.00', tenure_weeks: 10 }], remarks: 'DUMMY fine', version: 99 }) },
  'Payout: UPI that did not go through': { as: 'credit', key: true, send: () => 'POST /disbursements/failed', body: () => ({ loan_id: made.unpaid, payment_method: 'upi', upi_id: 'dummy@upi', reason: 'DUMMY bank refused' }), read: () => `/disbursements/applications/${made.unpaidApp}` },
  'Payout: bank account': { as: 'credit', key: true, send: () => 'POST /disbursements', body: () => ({ loan_id: made.unpaid, payment_method: 'bank_transfer', bank: { holder: 'DUMMY Holder', number: '123456789012', ifsc: 'SBIN0001234', bank_name: 'DUMMY Bank' }, reference: 'DUMMY-UTR-1', given_at: '2020-01-01T10:00:00+05:30' }) },
  'Payout: wrong entry': { as: 'credit', fresh: async () => { for (const x of (await who.admin.agent.get('/api/v1/disbursements/requests')).body.data) await post(who.admin, `/disbursements/requests/${x.id}/decide`, { decision: 'rejected' }); return ''; }, read: () => '/disbursements/requests', send: () => 'POST /disbursements/requests', body: () => ({ kind: 'wrong_payout', loan_id: made.neverPaid, reason: 'DUMMY wrong person' }) },
  'Collect': { as: 'credit', key: true, send: () => 'POST /collections', read: (r) => `/collections/${r.data.payment_id}`, body: async () => ({ client_uuid: randomUUID(), loan_id: await fresh(), amount: '10.00', payment_mode: 'upi', transaction_reference: `DUMMY-${next()}`, paid_by_name: 'DUMMY Payer', remarks: 'DUMMY remark', collected_at: new Date().toISOString() }) },
  'Collect: a group': { as: 'credit', key: true, send: () => 'POST /collections/group', body: () => ({ batch_id: randomUUID(), group_id: made.runningGroup, collected_at: new Date().toISOString(), confirmed_total: '10.00', lines: [{ client_uuid: randomUUID(), loan_id: made.groupLoan, amount: '10.00', payment_mode: 'cash' }], unpaid: [] }) },
  'Did not pay': { as: 'credit', key: true, send: () => 'POST /collections/not-paid', read: () => `/loans/${made.loan}/followups`, body: () => ({ loan_id: made.loan, reason: 'promise_to_pay', promised_date: '2027-03-31', promised_amount: '100.00', notes: 'DUMMY notes', outside_hours_reason: 'DUMMY asked to call' }) },
  'Follow-up': { as: 'credit', key: true, send: () => 'POST /followups', read: () => `/loans/${made.loan}/followups`, body: () => ({ loan_id: made.loan, channel: 'phone', outcome: 'promise_to_pay', contacted_at: new Date(Date.now() - 60_000).toISOString(), promised_date: '2027-03-31', promised_amount: '100.00', notes: 'DUMMY notes', outside_hours_reason: 'DUMMY asked to call' }) },
  'Cancel a payment': { as: 'credit', fresh: async () => (made.payment = (await post(who.credit, '/collections', { client_uuid: randomUUID(), loan_id: made.loan, amount: '1.00', payment_mode: 'cash', collected_at: new Date().toISOString() })).payment_id), read: () => `/collections/${made.payment}`, send: (id) => `POST /collections/${id}/reversal-requests`, body: () => ({ reason: 'DUMMY typed twice' }) },
  'Savings: answer': { as: 'admin', fresh: async () => (await who.admin.agent.get('/api/v1/savings/returns?status=requested')).body.data[0]?.id ?? (await post(who.credit, '/savings/returns', { loan_id: made.closed })).id, read: () => `/savings/loans/${made.closed}`, send: (id) => `POST /savings/returns/${id}/decide`, body: () => ({ decision: 'rejected', note: 'DUMMY not yet' }) },
  'Savings: give back': { as: 'credit', key: true, send: () => `POST /savings/returns/${made.approvedReturn}/pay`, body: () => ({ payment_mode: 'upi', reference: 'DUMMY-REF-1' }) },
  'Expense': { as: 'credit', key: true, send: () => 'POST /expenses', read: () => `/expenses?from=2026-11-01&to=2026-12-31&limit=200`, body: () => ({ branch_id: h.ids.branch1, category_id: made.category, expense_date: '2026-12-15', amount: '10.00', paid_to: 'DUMMY Shop', payment_mode: 'cash', note: 'DUMMY note' }) },
  'Expense: not accepted': { as: 'admin', fresh: () => expense(), send: (id) => `POST /expenses/${id}/decide`, read: () => '/expenses?from=2026-11-01&to=2026-12-31&limit=200', body: () => ({ decision: 'rejected', reason: 'DUMMY no bill' }) },
  'Expense: correction': { as: 'admin', fresh: async () => { const id = await expense(); await post(who.admin, `/expenses/${id}/decide`, { decision: 'approved' }); return id; }, send: (id) => `POST /expenses/${id}/reverse`, read: () => '/expenses?from=2026-11-01&to=2026-12-31&limit=200', body: () => ({ reason: 'DUMMY typed twice' }) },
  'Expense category': { as: 'admin', send: () => 'POST /expense-categories', read: () => '/expense-categories', body: () => ({ name: `DUMMY Category ${next()}`, monthly_limit: '5000.00' }) },
  'Repeating expense': { as: 'admin', key: true, send: () => 'POST /expense-repeats', read: () => '/expense-repeats', body: () => ({ branch_id: h.ids.branch1, category_id: made.category, amount: '10.00', paid_to: 'DUMMY Owner', payment_mode: 'cash', day_of_month: 5, first_month: '2027-01', note: 'DUMMY rent' }) },
  'Salary': { as: 'admin', send: () => `POST /salary/people/${h.ids.agentA}/rates`, read: () => `/salary/people/${h.ids.agentA}`, body: () => ({ from_month: '2026-12', monthly_salary: '20000', allowances: '0', deductions: '0', pf: '100', esi: '100', professional_tax: '100', leave_paid: true }) },
  'Salary: advance': { as: 'admin', key: true, send: () => `POST /salary/people/${h.ids.agentA}/advances`, read: () => `/salary/people/${h.ids.agentA}`, body: () => ({ given_on: '2026-12-15', amount: '1.00', mode: 'cash', note: 'DUMMY note' }) },
  'Salary: change in a month': { as: 'admin', send: () => `PUT /salary/months/2026-12/people/${h.ids.agentB}`, read: () => '/salary?month=2026-12', body: () => ({ paid_days: 10, advance: '0', correction: '0', reason: 'DUMMY half month' }) },
  'Attendance and leave': { as: 'admin', send: () => `PUT /attendance/${h.ids.agentA}/2026-12-01`, read: () => '/attendance?month=2026-12', body: () => ({ marked_as: null, check_in: '09:00', check_out: '18:00', reason: 'DUMMY forgot' }), other: { reason: 'goes to the audit log' } },
  'Office times': { as: 'admin', send: () => 'PUT /attendance/rules', read: () => '/attendance/rules', body: () => ({ office_start: '09:30', late_minutes: 15, full_day_hours: 8, half_day_hours: 4, weekly_off: [0] }) },
  'Holiday': { as: 'admin', send: () => 'POST /attendance/holidays', read: (r) => `/attendance?month=${String(r.sent.holiday_date).slice(0, 7)}`, body: () => ({ holiday_date: `2029-${String(1 + (Number(next()) % 12)).padStart(2, '0')}-${String(1 + (n % 28)).padStart(2, '0')}`, name: 'DUMMY Holiday' }) },
  'Center': { as: 'manager', send: () => 'POST /centers', read: (r) => `/centers/${r.data.id}`, body: () => ({ branch_id: h.ids.branch1, name: `DUMMY Center ${next()}`, meeting_place: 'DUMMY Temple hall', first_meeting_on: '2026-12-07', meeting_time: '10:00', location: { latitude: 11, longitude: 77, accuracy_m: 10, address: 'DUMMY Street' } }) },
  'Branch': { as: 'admin', send: () => 'POST /branches', read: (r) => `/branches/${r.data.id}`, body: () => ({ code: `B${next()}`, name: `DUMMY Branch ${n}`, city: 'Coimbatore', district: 'Coimbatore', address: 'DUMMY Street', phone: '9876543210' }) },
  'User': { as: 'admin', send: () => 'POST /users', read: (r) => `/users/${r.data.user?.id ?? r.data.id}`, body: () => ({ full_name: 'DUMMY Worker', phone: `91234${String(10000 + Number(next()))}`, email: `dummy${n}@dummy.test`, role_ids: [made.role] }) },
  'User: details': { as: 'admin', send: () => `PATCH /users/${h.ids.agentB}`, read: () => `/users/${h.ids.agentB}`, body: () => ({ full_name: 'DUMMY Agent B', email: 'dummyb@dummy.test', address: 'DUMMY Street', date_of_birth: '1990-01-01', joining_date: '2026-01-01', emergency_contact_name: 'DUMMY Contact', emergency_contact_phone: '9000000019' }) },
  'User: temporary role': { as: 'admin', send: () => `POST /users/${h.ids.managerId}/covers`, read: () => `/users/${h.ids.managerId}`, body: async () => ({ role_id: (await ownerQuery(h, "SELECT id FROM roles WHERE code = 'CREDIT_MANAGER'"))[0].id, from_date: '2099-01-01', to_date: '2099-01-02', reason: 'DUMMY on leave' }) },
  'User: stop the login': { as: 'admin', fresh: async () => (await post(who.admin, '/users', await FORMS.User!.body())).id, send: (id) => `POST /users/${id}/deactivate`, body: () => ({ reason: 'DUMMY left' }), other: { reason: 'goes to the audit log' } },
  'Role': { as: 'admin', send: () => 'POST /roles', read: () => '/roles', body: () => ({ name: `DUMMY Role ${next()}`, ticks: ['collection.see'], sees_all: false }) },
  'Loan product': { as: 'admin', send: () => 'POST /products', read: () => '/products', body: () => ({ name: `DUMMY Product ${next()}`, loan_type: 'business', amounts: ['10000'], times: [10], annual_rate_pct: '12', way: 'weekly', processing_charge: '0', document_charge: '0', usual_savings: '0' }) },
  'Loan product: what it costs': { as: 'admin', send: () => 'POST /products/preview', body: () => ({ annual_rate_pct: '12', way: 'weekly', processing_charge: '0', document_charge: '0', loans: [{ amount: '10000', times: 10 }] }) },
  'My profile': { as: 'agentA', send: () => 'PATCH /users/me', read: () => '/users/me', body: () => ({ full_name: 'DUMMY Agent A', email: 'dummya@dummy.test', address: 'DUMMY Street', date_of_birth: '1990-01-01', emergency_contact_name: 'DUMMY Contact', emergency_contact_phone: '9000000018' }) },
  'Company details': {
    as: 'admin', send: () => 'PUT /company', read: () => '/company',
    body: () => ({ display_name: 'DUMMY Company', legal_name: 'DUMMY Company Trust', entity_type: 'trust', registration_no: 'DUMMY 1', registered_on: '2020-01-01', rbi_registration_no: 'DUMMY 2', rbi_registered_on: '2020-01-01', tn_mle_registration_no: 'DUMMY 3', tn_mle_registered_on: '2020-01-01', tn_mle_valid_until: '2030-01-01', other_licence_name: 'DUMMY Licence', other_licence_no: 'DUMMY 4', other_licence_valid_until: '2030-01-01', registered_address: 'DUMMY 1, Test Street', office_address: 'DUMMY 2, Test Street', phone: '0422 1234567', whatsapp: '9876543210', email: 'dummy@dummy.test', website: 'www.dummy.test', grievance_name: 'DUMMY Officer', grievance_phone: '9820000088', grievance_email: 'dummy2@dummy.test', gst_no: '33ABCDE1234F1Z5', pan_no: 'ABCDE1234F', receipt_note: 'DUMMY note' }),
  },
  'Change password': { as: 'agentA', send: () => 'POST /auth/password/change', body: () => ({ current_password: 'wrong-current-1', new_password: 'Another-long-passphrase-9' }) },
  'Forgot password': { as: 'agentA', send: () => 'POST /auth/password/reset-request', body: () => ({ identifier: '9111111111' }), other: { identifier: 'the answer is the same for everybody, so nobody can try out names' } },
};

async function post(s: Session, path: string, body: object = {}) {
  const r = await s.agent.post(`/api/v1${path}`).set(csrf(s)).set('Idempotency-Key', randomUUID()).send(body);
  expect(r.status, `${path} ${r.text}`).toBeLessThan(300);
  return r.body.data;
}
const expense = async () => (await post(who.credit, '/expenses', await FORMS.Expense!.body())).id as string;
let trained = false;
/** GRT opens once the CGT is held on its day. */
async function cgtDone() {
  if (!trained) { await post(who.manager, `/groups/${made.group}/cgt-done`); trained = true; }
  return '';
}
/** A loan that can still take a payment; a new one when the last is nearly paid. */
let used = 0;
async function fresh() {
  if (used++ % 6 === 0) made.collect = await loanOf();
  return made.collect!;
}

beforeAll(async () => {
  RateLimiter.prototype.hit = () => undefined;
  h = await startHarness('api_break_input');
  who = { admin: await adminSession(h), manager: await officeSession(h, 'manager'), credit: await officeSession(h, 'credit'), agentA: await agentSession(h, 'agentA') };
  await setSetting(h, 'contact_hours', { from: '00:00', to: '23:59' });
  for (const k of ['customer', 'moving', 'ready'] as const) made[k] = await people();
  made.walkIn = (await post(who.manager, '/walk-ins', await FORMS['Verification: new walk-in']!.body())).id;
  const product = (await ownerQuery(h, "SELECT id FROM loan_products WHERE loan_type = 'group' AND is_active"))[0].id;
  const five: { id: string; amount: string; times: number }[] = [];
  for (let i = 0; i < 5; i++) five.push({ id: await people(), amount: '10000.00', times: 10 });
  const g = await makeSale(h, who.agentA, { productId: product, members: five, name: 'DUMMY Input Sent' });
  Object.assign(made, { app: g.appId, group: g.groupId, member: g.memberIds[0]! });
  made.loan = await loanOf();
  const running = await activeGroupLoans(h, who, { names: ['A', 'B', 'C', 'D', 'E'].map((x) => `DUMMY Input Run ${x}`), amount: '10000.00', weeks: 10, disbursedAt: '2026-12-10T10:00:00+05:30', groupName: 'DUMMY Input Run', prefix: 'IR' });
  made.groupLoan = running.loans[0]!.id;
  made.neverPaid = running.loans[1]!.id;
  // Two loans paid off with something over, so their savings can be given back.
  const over = '2026-10-01T10:00:00+05:30';
  made.closed = await loanOf(over);
  const second = await loanOf(over);
  for (const loan of [made.closed, second]) expect((await post(who.credit, '/collections', { client_uuid: randomUUID(), loan_id: loan, amount: '10400.00', payment_mode: 'cash', collected_at: new Date().toISOString() })).loan_status).toBe('closed');
  made.approvedReturn = (await post(who.credit, '/savings/returns', { loan_id: second })).id;
  await post(who.admin, `/savings/returns/${made.approvedReturn}/decide`, { decision: 'approved' });
  await ownerQuery(h, "UPDATE users SET joining_date = '2026-01-01', created_at = '2026-01-01'");
  await post(who.admin, `/salary/people/${h.ids.agentB}/rates`, { from_month: '2026-12', monthly_salary: '20000', allowances: '0', deductions: '0', pf: null, esi: null, professional_tax: null, leave_paid: true });
  made.runningGroup = (await ownerQuery(h, 'SELECT group_id FROM loans WHERE id = $1', [made.groupLoan]))[0].group_id;
  const unpaid = await activeIndividualLoan(h, who, { name: 'DUMMY Input Unpaid', amount: '10000.00', weeks: 10, disbursedAt: '2026-12-10T10:00:00+05:30', prefix: 'IU', payLater: true });
  Object.assign(made, { unpaid: unpaid.loan.id, unpaidApp: unpaid.applicationId });
  made.category = (await post(who.admin, '/expense-categories', { name: 'DUMMY Input' })).id;
  made.role = (await ownerQuery(h, "SELECT id FROM roles WHERE code = 'FIELD_AGENT'"))[0].id;
  made.sale = (await post(who.agentA, '/sales', { kind: 'group' })).id;
}, 180_000);
afterAll(async () => { await h?.close(); });

type Path = (string | number)[];
/** Every box of a form, as the way to it. */
const boxes = (v: unknown, at: Path = []): Path[] => (v !== null && typeof v === 'object' ? Object.entries(v).flatMap(([k, x]) => boxes(x, [...at, Array.isArray(v) ? Number(k) : k])) : [at]);
const get = (o: any, p: Path) => p.reduce((x, k) => x?.[k], o);
function put(o: object, p: Path, v: unknown) {
  const copy = structuredClone(o) as any;
  get(copy, p.slice(0, -1))[p.at(-1)!] = v;
  return copy as object;
}
async function send(f: Form, body: object) {
  const [method, path] = f.send((await f.fresh?.()) ?? '').split(' ') as [string, string];
  const s = who[f.as];
  let r = s.agent[method.toLowerCase() as 'post'](`/api/v1${path}`).set(csrf(s));
  if (f.key) r = r.set('Idempotency-Key', randomUUID());
  return r.send(body);
}
/** The value is somewhere in what the page is given again: as typed, without the spaces around it, in capitals, or as money. */
function shown(json: string, v: unknown): boolean {
  const t = String(v).trim();
  const money = /^[\d,]+$/.test(t) ? [`${t.replace(/,/g, '')}.00`] : [];
  return [t, t.toUpperCase(), t.toLowerCase(), ...money].some((x) => json.includes(typeof v === 'number' ? String(v) : JSON.stringify(x).slice(1, -1)));
}

describe('every box of every form over the API', () => {
  for (const [name, f] of Object.entries(FORMS)) {
    it(name, async () => {
      if (f.as === 'admin') await reauth(who.admin);
      if (f.as === 'credit') await reauth(who.credit);
      const good = await send(f, await f.body());
      const wrong: string[] = [];
      const counts = { saved: 0, refused: 0 };
      const report = (line: string) => { wrong.push(line); if (process.env.TIMINGS) appendFileSync(process.env.TIMINGS, `${name} | ${line}\n`); };
      if (process.env.TIMINGS && good.status > 299) appendFileSync(process.env.TIMINGS, `GOOD ${name}: ${good.text.slice(0, 400)}\n`);
      if (good.status >= 500 || good.status === 422) report(`the good form: ${good.status} ${good.text.slice(0, 300)}`);
      for (const p of boxes(await f.body())) {
        const base = get(await f.body(), p);
        for (const [what, v] of Object.entries(typeof base === 'number' || base === null || typeof base === 'boolean' ? ODD_NUMBERS : ODD)) {
          const body = put(await f.body(), p, v);
          const res = await send(f, body);
          const box = p.join('.');
          const words: { field: string; message: string }[] = res.body?.errors ?? [];
          const say = [res.body?.title, res.body?.detail, ...words.map((w) => w.message)].filter(Boolean) as string[];
          if (res.status >= 500) report(`${box} = ${what}: ${res.status}`);
          else if (res.status >= 400) {
            counts.refused += 1;
            if (say.some((w) => NOT_PLAIN.test(w)) || !say.length) report(`${box} = ${what}: not plain: ${say.join(' / ').slice(0, 200)}`);
            if (res.status === 422 && words.length && !words.some((w) => OF_ANOTHER_BOX.test(w.message)) && !words.some((w) => w.field === box || box.startsWith(`${w.field}.`) || w.field.startsWith(`${box}.`) || w.field.split('.').at(-1) === p.at(-1))) report(`${box} = ${what}: said at another box: ${words.map((w) => `${w.field}: ${w.message}`).join(' / ').slice(0, 200)}`);
          } else {
            counts.saved += 1;
            const text = String(v ?? '').trim();
            if (text === '' || f.other?.[String(p.at(-1))]) continue;
            const path = f.read?.({ ...res.body, sent: body });
            const again = path ? await who[f.as === 'agentA' ? 'agentA' : 'admin'].agent.get(`/api/v1${path}`) : res;
            if (!shown(again.text, v)) report(`${box} = ${what}: saved (${res.status}) but not shown again${path ? ` at ${path} (${again.status})` : ''}`);
            if (v === AADHAAR && !/number|_no$|reference|phone|mobile|amount|charge|income|instalment|limit|salary|allowances|deductions|pf|esi|professional_tax|advance|correction$|usual_savings/.test(box)) report(`${box}: a full Aadhaar number was kept`);
            if (v === LONG) report(`${box}: 5,000 letters saved`);
          }
        }
      }
      console.log(`[gate] step 15 ${name}: good ${good.status}, ${counts.saved} saved, ${counts.refused} refused`);
      if (process.env.TIMINGS) appendFileSync(process.env.TIMINGS, `OK ${name}: good ${good.status}, ${counts.saved} saved, ${counts.refused} refused\n`);
      expect(wrong).toEqual([]);
    }, 120_000);
  }
});
