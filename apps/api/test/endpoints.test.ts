/**
 * Slices 1, 3 to 7 gate: every endpoint tested against every role (§29.2, §32.4, and A7 of docs/NEW_WIN_FIX_ALL.md).
 * The CASES table must list every route in the catalogue; a new route without a case fails here.
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { adminSession, agentSession, loadShippedTemplates, officeSession, ownerQuery, startHarness, uploadFile, type Harness, type Session } from './harness';
import { completeCustomer, familyIncome, makeSale } from './loan-fixtures';

let h: Harness;
let admin: Session;
let office: Record<Office, Session>;
let agentA: Session;
let agentB: Session;
const made: Record<string, string> = {};

type Req = { path: string; body?: unknown };
type Office = 'manager' | 'manager2' | 'credit';
interface Case {
  /** Who in the office does this step when it is not the admin; the admin is then refused with 403 (A7). 2 = branch 2. */
  by?: Office;
  /** What the office sends, built when the case runs (so it can use rows made by earlier cases). */
  admin: () => Req | Promise<Req>;
  adminStatus: number;
  /** Field agent's expected status: 403 for admin-only routes; otherwise the scoped answer. */
  agent: () => Req;
  agentStatus: number;
}

const reason = 'Slice 1 endpoint test';
const NONE = '00000000-0000-4000-8000-000000000000';
const productBody = { name: 'DUMMY Endpoint Product', loan_type: 'business', amounts: ['10000'], times: [10], annual_rate_pct: '12', way: 'weekly', processing_charge: '0', document_charge: '0' };
const previewBody = { annual_rate_pct: '12', way: 'weekly', processing_charge: '0', document_charge: '0', loans: [{ amount: '10000', times: 10 }] };
const payBody = { loan_id: NONE, payment_method: 'cash' };
const signedBody = { signer_role: 'borrower', signer_name: 'DUMMY', signature_method: 'ink', file_id: NONE, signed_on: '2026-01-01' };
const paymentBody = { client_uuid: NONE, loan_id: NONE, amount: '100.00', payment_mode: 'cash', collected_at: '2026-01-05T10:00:00+05:30' };
const groupBody = { batch_id: NONE, group_id: NONE, collected_at: '2026-01-05T10:00:00+05:30', confirmed_total: '100.00', lines: [{ client_uuid: NONE, loan_id: NONE, amount: '100.00', payment_mode: 'cash' }] };
const followupBody = { loan_id: NONE, channel: 'phone', contacted_at: '2026-01-05T10:00:00+05:30', outcome: 'other' };
const istToday = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const unique = () => String(Date.now()).slice(-6) + Math.floor(Math.random() * 10);

const DUMMY_COMPANY = {
  display_name: 'DUMMY Company', legal_name: 'DUMMY Company Trust', entity_type: 'trust', registered_address: 'DUMMY 1, Test Street, Coimbatore', phone: '0422 1234567', grievance_name: 'DUMMY Officer', grievance_phone: '9820000088',
};
const officeTimes = { office_start: '09:30', late_minutes: 15, full_day_hours: 8, half_day_hours: 4, weekly_off: [0] };

const CASES: Record<string, Case> = {
  'GET /api/v1/healthz': { admin: () => ({ path: '/api/v1/healthz' }), adminStatus: 200, agent: () => ({ path: '/api/v1/healthz' }), agentStatus: 200 },
  'GET /api/v1/auth/session': { admin: () => ({ path: '/api/v1/auth/session' }), adminStatus: 200, agent: () => ({ path: '/api/v1/auth/session' }), agentStatus: 200 },
  'GET /api/v1/auth/sessions': { admin: () => ({ path: '/api/v1/auth/sessions' }), adminStatus: 200, agent: () => ({ path: '/api/v1/auth/sessions' }), agentStatus: 200 },
  // Another user's session id is answered as not found, never revoked.
  'DELETE /api/v1/auth/sessions/:id': {
    admin: async () => ({ path: `/api/v1/auth/sessions/${(await ownerQuery(h, 'SELECT id FROM user_sessions WHERE user_id=$1 LIMIT 1', [agentB.userId]))[0].id}` }),
    adminStatus: 404,
    agent: () => ({ path: `/api/v1/auth/sessions/${made.adminSessionId}` }),
    agentStatus: 404,
  },
  'POST /api/v1/auth/login': { admin: () => ({ path: '/api/v1/auth/login', body: { identifier: '9111111111', password: 'not-it-at-all' } }), adminStatus: 401, agent: () => ({ path: '/api/v1/auth/login', body: { identifier: '9111111111', password: 'not-it-at-all' } }), agentStatus: 401 },
  'POST /api/v1/auth/password/change': { admin: () => ({ path: '/api/v1/auth/password/change', body: { current_password: 'wrong-current-1', new_password: 'Another-long-passphrase-9' } }), adminStatus: 401, agent: () => ({ path: '/api/v1/auth/password/change', body: { current_password: 'wrong-current-1', new_password: 'Another-long-passphrase-9' } }), agentStatus: 401 },
  'POST /api/v1/auth/password/reset-request': { admin: () => ({ path: '/api/v1/auth/password/reset-request', body: { identifier: '9111111111' } }), adminStatus: 200, agent: () => ({ path: '/api/v1/auth/password/reset-request', body: { identifier: '9111111111' } }), agentStatus: 200 },
  'POST /api/v1/auth/password/reset': { admin: () => ({ path: '/api/v1/auth/password/reset', body: { token: 'y'.repeat(43), new_password: 'Another-long-passphrase-9' } }), adminStatus: 410, agent: () => ({ path: '/api/v1/auth/password/reset', body: { token: 'y'.repeat(43), new_password: 'Another-long-passphrase-9' } }), agentStatus: 410 },

  'GET /api/v1/branches': { admin: () => ({ path: '/api/v1/branches' }), adminStatus: 200, agent: () => ({ path: '/api/v1/branches' }), agentStatus: 200 },
  'POST /api/v1/branches': {
    admin: () => ({ path: '/api/v1/branches', body: { code: `BT-${unique()}`, name: 'DUMMY Test Branch', city: 'Erode' } }),
    adminStatus: 201,
    agent: () => ({ path: '/api/v1/branches', body: { code: 'BT-AGENT', name: 'x' } }),
    agentStatus: 403,
  },
  'GET /api/v1/branches/:id': { admin: () => ({ path: `/api/v1/branches/${h.ids.branch2}` }), adminStatus: 200, agent: () => ({ path: `/api/v1/branches/${h.ids.branch1}` }), agentStatus: 200 },
  'PATCH /api/v1/branches/:id': { admin: () => ({ path: `/api/v1/branches/${h.ids.branch2}`, body: { district: 'Tiruppur' } }), adminStatus: 200, agent: () => ({ path: `/api/v1/branches/${h.ids.branch1}`, body: { district: 'x' } }), agentStatus: 403 },
  'GET /api/v1/centers': { admin: () => ({ path: '/api/v1/centers' }), adminStatus: 200, agent: () => ({ path: '/api/v1/centers' }), agentStatus: 200 },
  'POST /api/v1/centers': {
    admin: () => ({ path: '/api/v1/centers', body: { branch_id: h.ids.branch2, code: `CT-${unique()}`, name: 'DUMMY Test Center', meeting_weekday: 2, meeting_time: '09:30' } }),
    adminStatus: 201,
    agent: () => ({ path: '/api/v1/centers', body: { branch_id: h.ids.branch1, name: 'DUMMY Agent Center' } }),
    agentStatus: 201,
  },
  'GET /api/v1/centers/:id': { admin: () => ({ path: `/api/v1/centers/${h.ids.center3}` }), adminStatus: 200, agent: () => ({ path: `/api/v1/centers/${h.ids.center2}` }), agentStatus: 200 },
  'PATCH /api/v1/centers/:id': { admin: () => ({ path: `/api/v1/centers/${h.ids.center3}`, body: { meeting_place: 'DUMMY Temple hall' } }), adminStatus: 200, agent: () => ({ path: `/api/v1/centers/${h.ids.center2}`, body: { meeting_place: 'x' } }), agentStatus: 200 },

  'GET /api/v1/agents': { admin: () => ({ path: '/api/v1/agents' }), adminStatus: 200, agent: () => ({ path: '/api/v1/agents' }), agentStatus: 200 },
  'GET /api/v1/assignments': { admin: () => ({ path: `/api/v1/assignments?agent_id=${h.ids.agentA}` }), adminStatus: 200, agent: () => ({ path: '/api/v1/assignments' }), agentStatus: 403 },
  'POST /api/v1/assignments': {
    admin: () => ({ path: '/api/v1/assignments', body: { agent_id: h.ids.agentB, targets: [{ type: 'center', id: h.ids.center3 }], reason } }),
    adminStatus: 200,
    agent: () => ({ path: '/api/v1/assignments', body: { agent_id: h.ids.agentA, targets: [{ type: 'center', id: h.ids.center3 }], reason } }),
    agentStatus: 403,
  },

  'GET /api/v1/users': { admin: () => ({ path: '/api/v1/users' }), adminStatus: 200, agent: () => ({ path: '/api/v1/users' }), agentStatus: 403 },
  'POST /api/v1/users': {
    admin: async () => ({ path: '/api/v1/users', body: { full_name: 'DUMMY Admin Two', phone: `96${unique().padEnd(8, '2').slice(0, 8)}`, role_ids: [(await ownerQuery(h, "SELECT id FROM roles WHERE code='ADMIN'"))[0].id] } }),
    adminStatus: 201,
    agent: () => ({ path: '/api/v1/users', body: { full_name: 'x', phone: '9600000000', role_ids: [h.ids.adminId] } }),
    agentStatus: 403,
  },
  'PATCH /api/v1/users/:id': { admin: () => ({ path: `/api/v1/users/${made.user2}`, body: { email: 'user2-renamed@dummy.test' } }), adminStatus: 200, agent: () => ({ path: `/api/v1/users/${h.ids.agentA}`, body: { email: 'a@dummy.test' } }), agentStatus: 403 },
  'POST /api/v1/users/:id/deactivate': { admin: () => ({ path: `/api/v1/users/${made.user2}/deactivate`, body: { reason } }), adminStatus: 200, agent: () => ({ path: `/api/v1/users/${h.ids.adminId}/deactivate`, body: { reason } }), agentStatus: 403 },
  'GET /api/v1/users/me': { admin: () => ({ path: '/api/v1/users/me' }), adminStatus: 200, agent: () => ({ path: '/api/v1/users/me' }), agentStatus: 200 },
  'PATCH /api/v1/users/me': { admin: () => ({ path: '/api/v1/users/me', body: { address: 'DUMMY Street' } }), adminStatus: 200, agent: () => ({ path: '/api/v1/users/me', body: { address: 'DUMMY Street' } }), agentStatus: 200 },
  'GET /api/v1/users/:id': { admin: () => ({ path: `/api/v1/users/${h.ids.agentA}` }), adminStatus: 200, agent: () => ({ path: `/api/v1/users/${h.ids.agentA}` }), agentStatus: 403 },
  'POST /api/v1/users/:id/login-code': { admin: () => ({ path: `/api/v1/users/${made.user2}/login-code` }), adminStatus: 200, agent: () => ({ path: `/api/v1/users/${h.ids.adminId}/login-code` }), agentStatus: 403 },
  'POST /api/v1/roles': { admin: () => ({ path: '/api/v1/roles', body: { name: `DUMMY Role ${unique()}`, ticks: ['collection.see'], sees_all: false } }), adminStatus: 201, agent: () => ({ path: '/api/v1/roles', body: { name: 'x', ticks: [], sees_all: true } }), agentStatus: 403 },
  'PATCH /api/v1/roles/:id': { admin: () => ({ path: `/api/v1/roles/${made.role}`, body: { name: 'DUMMY Role renamed', ticks: ['collection.see', 'reports.see'], sees_all: false } }), adminStatus: 200, agent: () => ({ path: `/api/v1/roles/${made.role}`, body: { name: 'x', ticks: [], sees_all: true } }), agentStatus: 403 },
  'DELETE /api/v1/roles/:id': { admin: () => ({ path: `/api/v1/roles/${made.role}` }), adminStatus: 200, agent: () => ({ path: `/api/v1/roles/${made.role}` }), agentStatus: 403 },
  'POST /api/v1/users/:id/covers': {
    admin: async () => ({ path: `/api/v1/users/${h.ids.managerId}/covers`, body: { role_id: (await ownerQuery(h, "SELECT id FROM roles WHERE code='CREDIT_MANAGER'"))[0].id, from_date: '2099-01-01', to_date: '2099-01-02', reason } }),
    adminStatus: 201,
    agent: () => ({ path: `/api/v1/users/${h.ids.managerId}/covers`, body: { role_id: NONE, from_date: '2099-01-01', to_date: '2099-01-02', reason } }),
    agentStatus: 403,
  },
  'POST /api/v1/users/:id/covers/:coverId/end': { admin: () => ({ path: `/api/v1/users/${h.ids.managerId}/covers/${NONE}/end`, body: { reason } }), adminStatus: 404, agent: () => ({ path: `/api/v1/users/${h.ids.managerId}/covers/${NONE}/end`, body: { reason } }), agentStatus: 403 },
  'GET /api/v1/roles': { admin: () => ({ path: '/api/v1/roles' }), adminStatus: 200, agent: () => ({ path: '/api/v1/roles' }), agentStatus: 403 },

  'GET /api/v1/company': { admin: () => ({ path: '/api/v1/company' }), adminStatus: 200, agent: () => ({ path: '/api/v1/company' }), agentStatus: 200 },
  'PUT /api/v1/company': { admin: () => ({ path: '/api/v1/company', body: DUMMY_COMPANY }), adminStatus: 200, agent: () => ({ path: '/api/v1/company', body: DUMMY_COMPANY }), agentStatus: 403 },
  'GET /api/v1/branches/:id/centers': { admin: () => ({ path: `/api/v1/branches/${h.ids.branch1}/centers` }), adminStatus: 200, agent: () => ({ path: `/api/v1/branches/${h.ids.branch1}/centers` }), agentStatus: 403 },
  'GET /api/v1/users/:id/photo': { admin: () => ({ path: `/api/v1/users/${h.ids.agentA}/photo` }), adminStatus: 404, agent: () => ({ path: `/api/v1/users/${h.ids.agentA}/photo` }), agentStatus: 404 },
  'GET /api/v1/attendance': { admin: () => ({ path: '/api/v1/attendance' }), adminStatus: 200, agent: () => ({ path: '/api/v1/attendance' }), agentStatus: 200 },
  'GET /api/v1/attendance/me': { admin: () => ({ path: '/api/v1/attendance/me' }), adminStatus: 403, agent: () => ({ path: '/api/v1/attendance/me' }), agentStatus: 200 },
  'GET /api/v1/attendance/today': { admin: () => ({ path: '/api/v1/attendance/today' }), adminStatus: 200, agent: () => ({ path: '/api/v1/attendance/today' }), agentStatus: 403 },
  'GET /api/v1/attendance/export': { admin: () => ({ path: '/api/v1/attendance/export' }), adminStatus: 200, agent: () => ({ path: '/api/v1/attendance/export' }), agentStatus: 403 },
  'GET /api/v1/attendance/rules': { admin: () => ({ path: '/api/v1/attendance/rules' }), adminStatus: 200, agent: () => ({ path: '/api/v1/attendance/rules' }), agentStatus: 200 },
  'PUT /api/v1/attendance/rules': { admin: () => ({ path: '/api/v1/attendance/rules', body: officeTimes }), adminStatus: 200, agent: () => ({ path: '/api/v1/attendance/rules', body: officeTimes }), agentStatus: 403 },
  'POST /api/v1/attendance/check-in': { admin: () => ({ path: '/api/v1/attendance/check-in', body: {} }), adminStatus: 403, agent: () => ({ path: '/api/v1/attendance/check-in', body: {} }), agentStatus: 200 },
  // The routes run in the order of their names, so nobody has checked in yet.
  'POST /api/v1/attendance/check-out': { admin: () => ({ path: '/api/v1/attendance/check-out', body: {} }), adminStatus: 403, agent: () => ({ path: '/api/v1/attendance/check-out', body: {} }), agentStatus: 200 },
  'POST /api/v1/attendance/holidays': { admin: () => ({ path: '/api/v1/attendance/holidays', body: { holiday_date: '2099-01-26', name: 'DUMMY Holiday' } }), adminStatus: 201, agent: () => ({ path: '/api/v1/attendance/holidays', body: { holiday_date: '2099-01-27', name: 'x' } }), agentStatus: 403 },
  'DELETE /api/v1/attendance/holidays/:id': { admin: () => ({ path: `/api/v1/attendance/holidays/${NONE}` }), adminStatus: 404, agent: () => ({ path: `/api/v1/attendance/holidays/${NONE}` }), agentStatus: 403 },
  'PUT /api/v1/attendance/:userId/:date': { admin: () => ({ path: `/api/v1/attendance/${h.ids.agentA}/2026-12-01`, body: { marked_as: 'leave', check_in: null, check_out: null, reason } }), adminStatus: 200, agent: () => ({ path: `/api/v1/attendance/${h.ids.agentA}/2026-12-01`, body: { marked_as: 'leave', check_in: null, check_out: null, reason } }), agentStatus: 403 },
  'GET /api/v1/settings': { admin: () => ({ path: '/api/v1/settings' }), adminStatus: 200, agent: () => ({ path: '/api/v1/settings' }), agentStatus: 403 },
  'PUT /api/v1/settings/:key': { admin: () => ({ path: '/api/v1/settings/integration_aadhaar_qr_enabled', body: { value: true, is_confirmed: false, reason } }), adminStatus: 200, agent: () => ({ path: '/api/v1/settings/integration_aadhaar_qr_enabled', body: { value: true, is_confirmed: false, reason } }), agentStatus: 403 },
  'GET /api/v1/system/health': { admin: () => ({ path: '/api/v1/system/health' }), adminStatus: 200, agent: () => ({ path: '/api/v1/system/health' }), agentStatus: 403 },
  'GET /api/v1/audit-logs': { admin: () => ({ path: '/api/v1/audit-logs' }), adminStatus: 200, agent: () => ({ path: '/api/v1/audit-logs' }), agentStatus: 403 },
  // ----- Slice 3: customers (§27.9), consents (§27.10), files (§27.11). Agent A probes Agent B's customer: 404. -----
  'GET /api/v1/customers': { admin: () => ({ path: '/api/v1/customers?q=DUMMY' }), adminStatus: 200, agent: () => ({ path: '/api/v1/customers' }), agentStatus: 200 },
  'GET /api/v1/customers/map': { admin: () => ({ path: '/api/v1/customers/map' }), adminStatus: 200, agent: () => ({ path: '/api/v1/customers/map' }), agentStatus: 200 },
  'GET /api/v1/customers/:id/try-loan': { admin: () => ({ path: `/api/v1/customers/${h.ids.customers.agentB}/try-loan?product_id=${NONE}&amount=10000&times=10` }), adminStatus: 404, agent: () => ({ path: `/api/v1/customers/${h.ids.customers.agentB}/try-loan?product_id=${NONE}&amount=10000&times=10` }), agentStatus: 404 },
  'GET /api/v1/customers/:id': { admin: () => ({ path: `/api/v1/customers/${h.ids.customers.agentB}` }), adminStatus: 200, agent: () => ({ path: `/api/v1/customers/${h.ids.customers.agentB}` }), agentStatus: 404 },
  'PATCH /api/v1/customers/:id': { by: 'manager',
    admin: () => ({ path: `/api/v1/customers/${h.ids.customers.nobody}`, body: { occupation: 'DUMMY Tailoring', version: 1 } }),
    adminStatus: 200,
    agent: () => ({ path: `/api/v1/customers/${h.ids.customers.agentB}`, body: { occupation: 'x', version: 1 } }),
    agentStatus: 404,
  },
  'PUT /api/v1/customers/:id/address': { by: 'manager',
    admin: () => ({ path: `/api/v1/customers/${h.ids.customers.nobody}/address`, body: { same_as_aadhaar: false, street: 'DUMMY Street', city: 'Coimbatore', state: 'Tamil Nadu', pin_code: '641001', residence_years: 5, ownership_status: 'rented' } }),
    adminStatus: 200,
    agent: () => ({ path: `/api/v1/customers/${h.ids.customers.agentB}/address`, body: { same_as_aadhaar: false, street: 'x', city: 'x', state: 'x', pin_code: '641001', residence_years: 1, ownership_status: 'rented' } }),
    agentStatus: 404,
  },
  'PUT /api/v1/customers/:id/identifiers': { by: 'manager',
    admin: () => ({ path: `/api/v1/customers/${h.ids.customers.nobody}/identifiers`, body: { id_type: 'aadhaar', value: '1234' } }),
    adminStatus: 200,
    agent: () => ({ path: `/api/v1/customers/${h.ids.customers.agentB}/identifiers`, body: { id_type: 'aadhaar', value: '1234' } }),
    agentStatus: 404,
  },
  'PUT /api/v1/customers/:id/aadhaar-address': { by: 'manager', admin: () => ({ path: `/api/v1/customers/${h.ids.customers.nobody}/aadhaar-address`, body: { street: 'DUMMY Street', city: 'Coimbatore', state: 'Tamil Nadu', pin_code: '641001', correction_reason: reason } }), adminStatus: 200, agent: () => ({ path: `/api/v1/customers/${h.ids.customers.agentB}/aadhaar-address`, body: { street: 'DUMMY Street', city: 'Coimbatore', state: 'Tamil Nadu', pin_code: '641001', correction_reason: reason } }), agentStatus: 404 },
  'POST /api/v1/customers/:id/house-pin': { by: 'manager', admin: () => ({ path: `/api/v1/customers/${h.ids.customers.nobody}/house-pin`, body: { latitude: 11.01, longitude: 76.95, accuracy_m: 9, consent: { notice_version: 'DUMMY-v1', language: 'ta' } } }), adminStatus: 201, agent: () => ({ path: `/api/v1/customers/${h.ids.customers.agentB}/house-pin`, body: { latitude: 11.01, longitude: 76.95, accuracy_m: 9, consent: { notice_version: 'DUMMY-v1', language: 'ta' } } }), agentStatus: 404 },
  'POST /api/v1/customers/:id/branch': { admin: () => ({ path: `/api/v1/customers/${h.ids.customers.nobody}/branch`, body: { branch_id: h.ids.branch2, center_id: null, reason } }), adminStatus: 201, agent: () => ({ path: `/api/v1/customers/${h.ids.customers.agentB}/branch`, body: { branch_id: h.ids.branch2, center_id: null, reason } }), agentStatus: 403 },
  'PUT /api/v1/customers/:id/id-card': { by: 'manager', admin: () => ({ path: `/api/v1/customers/${h.ids.customers.nobody}/id-card`, body: { id_type: 'ration_card', number: 'DUMMY123456' } }), adminStatus: 200, agent: () => ({ path: `/api/v1/customers/${h.ids.customers.agentB}/id-card`, body: { id_type: 'ration_card', number: 'DUMMY123456' } }), agentStatus: 404 },
  // No file bytes: 400. Reading a statement is covered in people.test.ts.
  'POST /api/v1/customers/:id/bank-statement': { by: 'manager', admin: () => ({ path: `/api/v1/customers/${h.ids.customers.nobody}/bank-statement` }), adminStatus: 400, agent: () => ({ path: `/api/v1/customers/${h.ids.customers.agentB}/bank-statement` }), agentStatus: 404 },
  'POST /api/v1/bank-statements/:id/review': { admin: () => ({ path: `/api/v1/bank-statements/${NONE}/review`, body: { remarks: reason } }), adminStatus: 404, agent: () => ({ path: `/api/v1/bank-statements/${NONE}/review`, body: { remarks: reason } }), agentStatus: 403 },
  'POST /api/v1/id-cards/read': { admin: () => ({ path: '/api/v1/id-cards/read', body: { id_type: 'pan', file_id: NONE } }), adminStatus: 422, agent: () => ({ path: '/api/v1/id-cards/read', body: { id_type: 'pan', file_id: NONE } }), agentStatus: 422 },
  'GET /api/v1/paid-checks': { admin: () => ({ path: '/api/v1/paid-checks?month=2027-01' }), adminStatus: 200, agent: () => ({ path: '/api/v1/paid-checks?month=2027-01' }), agentStatus: 403 },
  'PUT /api/v1/customers/:id/family-income': { by: 'manager', admin: () => ({ path: `/api/v1/customers/${h.ids.customers.nobody}/family-income`, body: familyIncome() }), adminStatus: 200, agent: () => ({ path: `/api/v1/customers/${h.ids.customers.agentB}/family-income`, body: familyIncome() }), agentStatus: 404 },
  'PUT /api/v1/customers/:id/co-borrower': { by: 'manager', admin: () => ({ path: `/api/v1/customers/${h.ids.customers.nobody}/co-borrower`, body: { full_name: 'DUMMY Selvam', relationship: 'Husband', age: 42, phone: '9000000012', agreed: true, id_type: null, id_file_id: null, signature_file_id: null, is_nominee: true } }), adminStatus: 200, agent: () => ({ path: `/api/v1/customers/${h.ids.customers.agentB}/co-borrower`, body: { full_name: 'DUMMY Selvam', relationship: 'Husband', age: 42, phone: '9000000012', agreed: true, id_type: null, id_file_id: null, signature_file_id: null, is_nominee: true } }), agentStatus: 404 },
  'GET /api/v1/customers/:id/history': { admin: () => ({ path: `/api/v1/customers/${h.ids.customers.agentB}/history` }), adminStatus: 200, agent: () => ({ path: `/api/v1/customers/${h.ids.customers.agentB}/history` }), agentStatus: 404 },
  // ----- Walk-ins (decision 0011). Agents probe an ID outside their scope: 404. -----
  'GET /api/v1/walk-ins': { admin: () => ({ path: '/api/v1/walk-ins' }), adminStatus: 200, agent: () => ({ path: '/api/v1/walk-ins' }), agentStatus: 200 },
  'POST /api/v1/walk-ins': { by: 'manager',
    admin: () => ({ path: '/api/v1/walk-ins', body: { full_name: 'DUMMY Walk In', date_of_birth: '1990-01-01', primary_mobile: '9876500001', branch_id: h.ids.branch1, consent: { notice_version: 'DUMMY-v1', language: 'ta', method: 'in_app' } } }),
    adminStatus: 201,
    agent: () => ({ path: '/api/v1/walk-ins', body: { full_name: 'DUMMY Walk In', date_of_birth: '1990-01-01', primary_mobile: '9876500002', branch_id: NONE, consent: { notice_version: 'DUMMY-v1', language: 'ta', method: 'in_app' } } }),
    agentStatus: 422,
  },
  // No consent header: 422 before any file is read. Reading itself is covered in walk-ins.test.ts.
  'GET /api/v1/salary': { admin: () => ({ path: `/api/v1/salary?month=2026-11` }), adminStatus: 200, agent: () => ({ path: `/api/v1/salary?month=2026-11` }), agentStatus: 403 },
  'GET /api/v1/salary/people': { admin: () => ({ path: `/api/v1/salary/people` }), adminStatus: 200, agent: () => ({ path: `/api/v1/salary/people` }), agentStatus: 403 },
  'GET /api/v1/salary/people/:userId': { admin: () => ({ path: `/api/v1/salary/people/${h.ids.agentA}` }), adminStatus: 200, agent: () => ({ path: `/api/v1/salary/people/${h.ids.agentA}` }), agentStatus: 403 },
  'POST /api/v1/salary/people/:userId/rates': { admin: () => ({ path: `/api/v1/salary/people/${h.ids.agentA}/rates`, body: { from_month: '2026-12', monthly_salary: '20000', allowances: '0', deductions: '0', pf: null, esi: null, professional_tax: null, leave_paid: false } }), adminStatus: 201, agent: () => ({ path: `/api/v1/salary/people/${h.ids.agentA}/rates`, body: { from_month: '2026-12', monthly_salary: '20000', allowances: '0', deductions: '0', pf: null, esi: null, professional_tax: null, leave_paid: false } }), agentStatus: 403 },
  'POST /api/v1/salary/people/:userId/advances': { admin: () => ({ path: `/api/v1/salary/people/${h.ids.agentA}/advances`, body: { given_on: '2026-12-01', amount: '100', mode: 'cash' } }), adminStatus: 201, agent: () => ({ path: `/api/v1/salary/people/${h.ids.agentA}/advances`, body: { given_on: '2026-12-01', amount: '100', mode: 'cash' } }), agentStatus: 403 },
  'POST /api/v1/salary/advances/:id/cancel': { admin: () => ({ path: `/api/v1/salary/advances/${NONE}/cancel`, body: { reason } }), adminStatus: 404, agent: () => ({ path: `/api/v1/salary/advances/${NONE}/cancel`, body: { reason } }), agentStatus: 403 },
  'PUT /api/v1/salary/months/:month/people/:userId': { admin: () => ({ path: `/api/v1/salary/months/2026-11/people/${NONE}`, body: { paid_days: 10, advance: null, correction: '0', reason } }), adminStatus: 404, agent: () => ({ path: `/api/v1/salary/months/2026-11/people/${NONE}`, body: { paid_days: 10, advance: null, correction: '0', reason } }), agentStatus: 403 },
  'POST /api/v1/salary/months/:month/pay': { admin: () => ({ path: `/api/v1/salary/months/2026-11/pay`, body: { paid_on: '2026-12-01', mode: 'bank', branch_id: h.ids.branch1, net_total: '0' } }), adminStatus: 409, agent: () => ({ path: `/api/v1/salary/months/2026-11/pay`, body: { paid_on: '2026-12-01', mode: 'bank', branch_id: h.ids.branch1, net_total: '0' } }), agentStatus: 403 },
  'GET /api/v1/salary/slips': { admin: () => ({ path: `/api/v1/salary/slips` }), adminStatus: 200, agent: () => ({ path: `/api/v1/salary/slips` }), agentStatus: 200 },
  'GET /api/v1/salary/slips/:id/pdf': { admin: () => ({ path: `/api/v1/salary/slips/${NONE}/pdf` }), adminStatus: 404, agent: () => ({ path: `/api/v1/salary/slips/${NONE}/pdf` }), agentStatus: 404 },
  'GET /api/v1/expense-categories': { admin: () => ({ path: '/api/v1/expense-categories' }), adminStatus: 200, agent: () => ({ path: '/api/v1/expense-categories' }), agentStatus: 403 },
  'POST /api/v1/expense-categories': { admin: () => ({ path: '/api/v1/expense-categories', body: { name: `DUMMY Cat ${unique()}` } }), adminStatus: 201, agent: () => ({ path: '/api/v1/expense-categories', body: { name: 'DUMMY X' } }), agentStatus: 403 },
  'PATCH /api/v1/expense-categories/:id': { admin: () => ({ path: `/api/v1/expense-categories/${made.expenseCategory}`, body: { is_active: true } }), adminStatus: 200, agent: () => ({ path: `/api/v1/expense-categories/${made.expenseCategory}`, body: { is_active: false } }), agentStatus: 403 },
  'DELETE /api/v1/expense-categories/:id': { admin: () => ({ path: `/api/v1/expense-categories/${made.spareCategory}` }), adminStatus: 204, agent: () => ({ path: `/api/v1/expense-categories/${made.expenseCategory}` }), agentStatus: 403 },
  'GET /api/v1/expenses/people': { admin: () => ({ path: '/api/v1/expenses/people' }), adminStatus: 200, agent: () => ({ path: '/api/v1/expenses/people' }), agentStatus: 403 },
  'GET /api/v1/expenses/income': { admin: () => ({ path: '/api/v1/expenses/income?from=2027-01-01&to=2027-01-31' }), adminStatus: 200, agent: () => ({ path: '/api/v1/expenses/income?from=2027-01-01&to=2027-01-31' }), agentStatus: 403 },
  'GET /api/v1/expenses/months': { admin: () => ({ path: '/api/v1/expenses/months?to=2027-01' }), adminStatus: 200, agent: () => ({ path: '/api/v1/expenses/months?to=2027-01' }), agentStatus: 403 },
  'POST /api/v1/expenses/:id/decide': { admin: () => ({ path: `/api/v1/expenses/${made.waitingExpense}/decide`, body: { decision: 'approved' } }), adminStatus: 200, agent: () => ({ path: `/api/v1/expenses/${made.waitingExpense}/decide`, body: { decision: 'approved' } }), agentStatus: 403 },
  'GET /api/v1/expense-repeats': { admin: () => ({ path: '/api/v1/expense-repeats' }), adminStatus: 200, agent: () => ({ path: '/api/v1/expense-repeats' }), agentStatus: 403 },
  'POST /api/v1/expense-repeats': { admin: () => ({ path: '/api/v1/expense-repeats', body: { branch_id: h.ids.branch1, category_id: made.expenseCategory, amount: '10.00', payment_mode: 'cash', day_of_month: 1, first_month: new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 7) } }), adminStatus: 201, agent: () => ({ path: '/api/v1/expense-repeats', body: { branch_id: h.ids.branch1, category_id: made.expenseCategory, amount: '10.00', payment_mode: 'cash', day_of_month: 1, first_month: new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 7) } }), agentStatus: 403 },
  'PATCH /api/v1/expense-repeats/:id': { admin: () => ({ path: `/api/v1/expense-repeats/${made.repeat}`, body: { amount: '11.00' } }), adminStatus: 200, agent: () => ({ path: `/api/v1/expense-repeats/${made.repeat}`, body: { amount: '1.00' } }), agentStatus: 403 },
  'POST /api/v1/expense-repeats/:id/confirm': { admin: () => ({ path: `/api/v1/expense-repeats/${made.repeat}/confirm`, body: { month: '2026-11', expense_date: '2026-11-05', amount: '10.00', payment_mode: 'cash' } }), adminStatus: 201, agent: () => ({ path: `/api/v1/expense-repeats/${made.repeat}/confirm`, body: { month: '2026-11', expense_date: '2026-11-05', amount: '10.00', payment_mode: 'cash' } }), agentStatus: 403 },
  'POST /api/v1/expense-repeats/:id/skip': { admin: () => ({ path: `/api/v1/expense-repeats/${made.repeat}/skip`, body: { month: '2026-12', reason: 'DUMMY not paid' } }), adminStatus: 201, agent: () => ({ path: `/api/v1/expense-repeats/${made.repeat}/skip`, body: { month: '2026-12', reason: 'DUMMY not paid' } }), agentStatus: 403 },
  'GET /api/v1/expenses': { admin: () => ({ path: '/api/v1/expenses?month=2027-01' }), adminStatus: 200, agent: () => ({ path: '/api/v1/expenses?month=2027-01' }), agentStatus: 403 },
  'POST /api/v1/expenses': { by: 'credit', admin: () => ({ path: '/api/v1/expenses', body: { branch_id: h.ids.branch1, category_id: made.expenseCategory, expense_date: '2026-12-31', amount: '10.00' } }), adminStatus: 201, agent: () => ({ path: '/api/v1/expenses', body: { branch_id: h.ids.branch1, category_id: made.expenseCategory, expense_date: '2027-01-02', amount: '10.00' } }), agentStatus: 403 },
  'POST /api/v1/expenses/:id/reverse': { admin: () => ({ path: `/api/v1/expenses/${made.expense}/reverse`, body: { reason: 'DUMMY mistake' } }), adminStatus: 201, agent: () => ({ path: `/api/v1/expenses/${made.expense}/reverse`, body: { reason: 'DUMMY mistake' } }), agentStatus: 403 },
  'POST /api/v1/walk-ins/read-aadhaar': { by: 'manager', admin: () => ({ path: '/api/v1/walk-ins/read-aadhaar?part=front' }), adminStatus: 422, agent: () => ({ path: '/api/v1/walk-ins/read-aadhaar?part=front' }), agentStatus: 422 },
  'GET /api/v1/walk-ins/:id/try-loan': { admin: () => ({ path: `/api/v1/walk-ins/${made.walkIn}/try-loan?product_id=${NONE}&amount=10000&times=10` }), adminStatus: 404, agent: () => ({ path: `/api/v1/walk-ins/${NONE}/try-loan?product_id=${NONE}&amount=10000&times=10` }), agentStatus: 404 },
  'GET /api/v1/walk-ins/:id': { admin: () => ({ path: `/api/v1/walk-ins/${made.walkIn}` }), adminStatus: 200, agent: () => ({ path: `/api/v1/walk-ins/${NONE}` }), agentStatus: 404 },
  // No file bytes: 400. The upload itself is covered in walk-ins.test.ts.
  'PUT /api/v1/walk-ins/:id/aadhaar': { by: 'manager', admin: () => ({ path: `/api/v1/walk-ins/${made.walkIn}/aadhaar?part=front` }), adminStatus: 400, agent: () => ({ path: `/api/v1/walk-ins/${NONE}/aadhaar?part=front` }), agentStatus: 404 },
  'POST /api/v1/walk-ins/:id/aadhaar/submit': { by: 'manager', admin: () => ({ path: `/api/v1/walk-ins/${made.walkIn}/aadhaar/submit` }), adminStatus: 422, agent: () => ({ path: `/api/v1/walk-ins/${NONE}/aadhaar/submit` }), agentStatus: 404 },
  'POST /api/v1/walk-ins/:id/aadhaar/review': { admin: () => ({ path: `/api/v1/walk-ins/${made.walkIn}/aadhaar/review`, body: { decision: 'accept', remarks: 'Endpoint test' } }), adminStatus: 409, agent: () => ({ path: `/api/v1/walk-ins/${NONE}/aadhaar/review`, body: { decision: 'accept', remarks: 'Endpoint test' } }), agentStatus: 403 },
  'POST /api/v1/walk-ins/scan': { by: 'manager', admin: () => ({ path: '/api/v1/walk-ins/scan', body: { qr_text: '123' } }), adminStatus: 422, agent: () => ({ path: '/api/v1/walk-ins/scan', body: { qr_text: '123' } }), agentStatus: 422 },
  'POST /api/v1/walk-ins/mobile-match': { by: 'manager', admin: () => ({ path: '/api/v1/walk-ins/mobile-match', body: { check: 'bogus', mobile: '9876500001' } }), adminStatus: 422, agent: () => ({ path: '/api/v1/walk-ins/mobile-match', body: { check: 'bogus', mobile: '9876500001' } }), agentStatus: 422 },
  'PUT /api/v1/walk-ins/:id/id-card': { by: 'manager', admin: () => ({ path: `/api/v1/walk-ins/${made.walkIn}/id-card`, body: { id_type: 'pan', number: 'ABCPD1234F' } }), adminStatus: 200, agent: () => ({ path: `/api/v1/walk-ins/${NONE}/id-card`, body: { id_type: 'pan', number: 'ABCPD1234F' } }), agentStatus: 404 },
  'POST /api/v1/walk-ins/:id/bank-statement': { by: 'manager', admin: () => ({ path: `/api/v1/walk-ins/${made.walkIn}/bank-statement` }), adminStatus: 400, agent: () => ({ path: `/api/v1/walk-ins/${NONE}/bank-statement` }), agentStatus: 404 },
  // The provider is off by default: 503 once the PAN is there.
  'POST /api/v1/walk-ins/:id/credit-report/pull': { by: 'manager', admin: () => ({ path: `/api/v1/walk-ins/${made.walkIn}/credit-report/pull`, body: { request_key: randomUUID(), buy_new: false } }), adminStatus: 503, agent: () => ({ path: `/api/v1/walk-ins/${NONE}/credit-report/pull`, body: { request_key: randomUUID(), buy_new: false } }), agentStatus: 404 },
  'POST /api/v1/walk-ins/:id/convert': { by: 'manager', admin: () => ({ path: `/api/v1/walk-ins/${made.walkIn}/convert`, body: {} }), adminStatus: 422, agent: () => ({ path: `/api/v1/walk-ins/${NONE}/convert`, body: {} }), agentStatus: 404 },

  'GET /api/v1/consents/notices': { admin: () => ({ path: '/api/v1/consents/notices' }), adminStatus: 200, agent: () => ({ path: '/api/v1/consents/notices' }), agentStatus: 200 },
  'POST /api/v1/consents': { by: 'manager',
    admin: () => ({ path: '/api/v1/consents', body: { customer_id: h.ids.customers.nobody, purpose: 'loan_processing', notice_version: 'DUMMY-v1', language: 'ta', method: 'in_app' } }),
    adminStatus: 201,
    agent: () => ({ path: '/api/v1/consents', body: { customer_id: h.ids.customers.agentB, purpose: 'loan_processing', notice_version: 'DUMMY-v1', language: 'ta', method: 'in_app' } }),
    agentStatus: 404,
  },
  'POST /api/v1/consents/:id/withdraw': { by: 'manager', admin: () => ({ path: `/api/v1/consents/${made.consent}/withdraw`, body: { reason } }), adminStatus: 200, agent: () => ({ path: `/api/v1/consents/${made.consent}/withdraw`, body: { reason } }), agentStatus: 404 },
  'POST /api/v1/files/upload-url': {
    admin: () => ({ path: '/api/v1/files/upload-url', body: { file_name: 'pan.jpg', mime_type: 'image/jpeg', size_bytes: 200000, classification: 'identity' } }),
    adminStatus: 200,
    agent: () => ({ path: '/api/v1/files/upload-url', body: { file_name: 'pan.jpg', mime_type: 'image/jpeg', size_bytes: 200000, classification: 'identity' } }),
    agentStatus: 200,
  },
  // A link that was never issued reads as expired, for every caller.
  'PUT /api/v1/files/upload/:token': { admin: () => ({ path: '/api/v1/files/upload/bogus.token' }), adminStatus: 410, agent: () => ({ path: '/api/v1/files/upload/bogus.token' }), agentStatus: 410 },
  'POST /api/v1/customers/:id/documents': { by: 'manager',
    admin: () => ({ path: `/api/v1/customers/${h.ids.customers.nobody}/documents`, body: { document_type: 'aadhaar_front', file_id: made.file } }),
    adminStatus: 201,
    agent: () => ({ path: `/api/v1/customers/${h.ids.customers.agentB}/documents`, body: { document_type: 'aadhaar_front', file_id: made.file } }),
    agentStatus: 404,
  },
  'GET /api/v1/customers/:id/documents/application-form.pdf': { admin: () => ({ path: `/api/v1/customers/${NONE}/documents/application-form.pdf` }), adminStatus: 404, agent: () => ({ path: `/api/v1/customers/${h.ids.customers.agentB}/documents/application-form.pdf` }), agentStatus: 404 },
  'GET /api/v1/customers/:id/credit-report': { admin: () => ({ path: `/api/v1/customers/${NONE}/credit-report` }), adminStatus: 404, agent: () => ({ path: `/api/v1/customers/${NONE}/credit-report` }), agentStatus: 404 },
  'POST /api/v1/customers/:id/credit-report/pull': { by: 'manager', admin: () => ({ path: `/api/v1/customers/${NONE}/credit-report/pull`, body: { request_key: randomUUID(), buy_new: false } }), adminStatus: 404, agent: () => ({ path: `/api/v1/customers/${NONE}/credit-report/pull`, body: { request_key: randomUUID(), buy_new: false } }), agentStatus: 404 },
  'GET /api/v1/customers/:id/documents': { admin: () => ({ path: `/api/v1/customers/${h.ids.customers.nobody}/documents` }), adminStatus: 200, agent: () => ({ path: `/api/v1/customers/${h.ids.customers.agentB}/documents` }), agentStatus: 404 },
  // The admin's file belongs to a customer outside Agent A's scope.
  'POST /api/v1/files/:id/view-link': { admin: () => ({ path: `/api/v1/files/${made.file}/view-link`, body: { purpose: 'Endpoint test' } }), adminStatus: 200, agent: () => ({ path: `/api/v1/files/${made.file}/view-link`, body: { purpose: 'Endpoint test' } }), agentStatus: 404 },
  'GET /api/v1/files/content/:token': { admin: () => ({ path: '/api/v1/files/content/bogus.token' }), adminStatus: 410, agent: () => ({ path: '/api/v1/files/content/bogus.token' }), agentStatus: 410 },
  // ----- Slice 4: templates (§27.26), admin only. -----
  'GET /api/v1/templates': { admin: () => ({ path: '/api/v1/templates?status=draft' }), adminStatus: 200, agent: () => ({ path: '/api/v1/templates' }), agentStatus: 403 },
  'POST /api/v1/templates': {
    admin: () => ({ path: '/api/v1/templates', body: { code: 'ENDPOINT_TEST', name: 'DUMMY endpoint test', language: 'en', html_body: '<p>{{customer.full_name}}</p>', css_body: '', field_schema: { fields: { 'customer.full_name': { label: 'Name' } } }, page_setup: { size: 'A4' } } }),
    adminStatus: 201,
    agent: () => ({ path: '/api/v1/templates', body: {} }),
    agentStatus: 403,
  },
  'POST /api/v1/templates/:id/preview': { admin: () => ({ path: `/api/v1/templates/${made.template}/preview`, body: {} }), adminStatus: 200, agent: () => ({ path: `/api/v1/templates/${made.template}/preview`, body: {} }), agentStatus: 403 },
  'GET /api/v1/templates/:id/preview-frame': { admin: () => ({ path: `/api/v1/templates/${made.template}/preview-frame` }), adminStatus: 200, agent: () => ({ path: `/api/v1/templates/${made.template}/preview-frame` }), agentStatus: 403 },
  'POST /api/v1/templates/:id/activate': { admin: () => ({ path: `/api/v1/templates/${made.template}/activate`, body: {} }), adminStatus: 200, agent: () => ({ path: `/api/v1/templates/${made.template}/activate`, body: {} }), agentStatus: 403 },

  // ----- Slice 5: groups (§27.12, §27.13), applications (§27.16, two §27.18 actions), verification (§27.17). -----
  // The admin works on a group in Agent B's center; Agent A probing it gets 404.
  'GET /api/v1/products': { admin: () => ({ path: '/api/v1/products' }), adminStatus: 200, agent: () => ({ path: '/api/v1/products' }), agentStatus: 200 },
  'POST /api/v1/products': { admin: () => ({ path: '/api/v1/products', body: productBody }), adminStatus: 201, agent: () => ({ path: '/api/v1/products', body: productBody }), agentStatus: 403 },
  'PUT /api/v1/products/:id': { admin: () => ({ path: `/api/v1/products/${made.businessProduct}`, body: productBody }), adminStatus: 200, agent: () => ({ path: `/api/v1/products/${made.businessProduct}`, body: productBody }), agentStatus: 403 },
  'PATCH /api/v1/products/:id': { admin: () => ({ path: `/api/v1/products/${made.businessProduct}`, body: { is_active: false } }), adminStatus: 200, agent: () => ({ path: `/api/v1/products/${made.businessProduct}`, body: { is_active: false } }), agentStatus: 403 },
  'POST /api/v1/products/preview': { admin: () => ({ path: '/api/v1/products/preview', body: previewBody }), adminStatus: 200, agent: () => ({ path: '/api/v1/products/preview', body: previewBody }), agentStatus: 200 },
  'GET /api/v1/groups': { admin: () => ({ path: '/api/v1/groups' }), adminStatus: 200, agent: () => ({ path: '/api/v1/groups' }), agentStatus: 200 },
  'GET /api/v1/groups/:id': { admin: () => ({ path: `/api/v1/groups/${made.group}` }), adminStatus: 200, agent: () => ({ path: `/api/v1/groups/${made.group}` }), agentStatus: 404 },
  'PATCH /api/v1/groups/:id': { by: 'manager',
    admin: async () => ({ path: `/api/v1/groups/${made.group}`, body: { version: (await ownerQuery(h, 'SELECT version FROM groups WHERE id = $1', [made.group]))[0].version, name: 'DUMMY Endpoint Renamed' } }),
    adminStatus: 200,
    agent: () => ({ path: `/api/v1/groups/${made.group}`, body: { version: 1, name: 'x' } }),
    agentStatus: 404,
  },
  'PUT /api/v1/groups/:id/leader': { by: 'manager',
    admin: () => ({ path: `/api/v1/groups/${made.group}/leader`, body: { customer_id: made.groupMember } }), adminStatus: 200,
    agent: () => ({ path: `/api/v1/groups/${made.group}/leader`, body: { customer_id: made.groupMember } }), agentStatus: 404,
  },
  'PUT /api/v1/groups/:id/center-leader': { by: 'manager',
    admin: () => ({ path: `/api/v1/groups/${made.group}/center-leader`, body: { customer_id: made.groupMember } }), adminStatus: 200,
    agent: () => ({ path: `/api/v1/groups/${made.group}/center-leader`, body: { customer_id: made.groupMember } }), agentStatus: 404,
  },
  'PUT /api/v1/groups/:id/cgt': { by: 'manager',
    admin: () => ({ path: `/api/v1/groups/${made.group}/cgt`, body: { user_id: null, name: 'DUMMY Trainer', date: istToday(), time: '11:00' } }), adminStatus: 200,
    agent: () => ({ path: `/api/v1/groups/${made.group}/cgt`, body: { user_id: null, name: 'x', date: istToday(), time: '11:00' } }), agentStatus: 403,
  },
  // The Field Executive of the DUMMY data has a role without CGT and GRT.
  'POST /api/v1/groups/:id/cgt-done': { by: 'manager', admin: () => ({ path: `/api/v1/groups/${NONE}/cgt-done` }), adminStatus: 404, agent: () => ({ path: `/api/v1/groups/${made.group}/cgt-done` }), agentStatus: 403 },
  'GET /api/v1/grt': { admin: () => ({ path: '/api/v1/grt?when=today' }), adminStatus: 200, agent: () => ({ path: '/api/v1/grt?when=today' }), agentStatus: 403 },
  'GET /api/v1/grt/:groupId': { admin: () => ({ path: `/api/v1/grt/${made.group}` }), adminStatus: 404, agent: () => ({ path: `/api/v1/grt/${made.group}` }), agentStatus: 403 },
  'PUT /api/v1/grt/:groupId': { by: 'manager', admin: () => ({ path: `/api/v1/grt/${made.group}`, body: { notes: 'DUMMY' } }), adminStatus: 409, agent: () => ({ path: `/api/v1/grt/${made.group}`, body: { notes: 'x' } }), agentStatus: 403 },
  'POST /api/v1/grt/:groupId/house/:customerId': { by: 'manager', admin: () => ({ path: `/api/v1/grt/${NONE}/house/${NONE}`, body: { latitude: 11, longitude: 77, accuracy_m: 10 } }), adminStatus: 404, agent: () => ({ path: `/api/v1/grt/${made.group}/house/${NONE}`, body: { latitude: 11, longitude: 77, accuracy_m: 10 } }), agentStatus: 403 },
  'POST /api/v1/grt/:groupId/date': { by: 'manager', admin: () => ({ path: `/api/v1/grt/${made.group}/date`, body: { date: istToday(), time: '10:00', reason } }), adminStatus: 409, agent: () => ({ path: `/api/v1/grt/${made.group}/date`, body: { date: istToday(), time: '10:00', reason } }), agentStatus: 403 },
  'POST /api/v1/grt/:groupId/done': { by: 'manager', admin: () => ({ path: `/api/v1/grt/${made.group}/done` }), adminStatus: 409, agent: () => ({ path: `/api/v1/grt/${made.group}/done` }), agentStatus: 403 },
  'GET /api/v1/sales': { admin: () => ({ path: '/api/v1/sales' }), adminStatus: 200, agent: () => ({ path: '/api/v1/sales' }), agentStatus: 200 },
  'POST /api/v1/sales': { by: 'manager', admin: () => ({ path: '/api/v1/sales', body: { kind: 'group' } }), adminStatus: 201, agent: () => ({ path: '/api/v1/sales', body: { kind: 'group' } }), agentStatus: 201 },
  'GET /api/v1/sales/:id': { admin: () => ({ path: `/api/v1/sales/${made.sale}` }), adminStatus: 200, agent: () => ({ path: `/api/v1/sales/${made.sale}` }), agentStatus: 404 },
  'GET /api/v1/sales/:id/people': { by: 'manager', admin: () => ({ path: `/api/v1/sales/${made.sale}/people` }), adminStatus: 200, agent: () => ({ path: `/api/v1/sales/${made.sale}/people` }), agentStatus: 404 },
  'PUT /api/v1/sales/:id': { by: 'manager', admin: () => ({ path: `/api/v1/sales/${made.sale}`, body: { version: 1, data: { name: 'DUMMY Endpoint Two' } } }), adminStatus: 200, agent: () => ({ path: `/api/v1/sales/${made.sale}`, body: { version: 1, data: { name: 'x' } } }), agentStatus: 404 },
  // Nothing but a name is filled in: the submission is refused.
  'POST /api/v1/sales/:id/submit': { by: 'manager', admin: () => ({ path: `/api/v1/sales/${made.sale}/submit`, body: { version: 2 } }), adminStatus: 422, agent: () => ({ path: `/api/v1/sales/${made.sale}/submit`, body: { version: 2 } }), agentStatus: 404 },
  'DELETE /api/v1/sales/:id': { by: 'manager', admin: () => ({ path: `/api/v1/sales/${NONE}` }), adminStatus: 404, agent: () => ({ path: `/api/v1/sales/${made.sale}` }), agentStatus: 404 },
  'POST /api/v1/customers/:id/nothing-changed': { by: 'manager', admin: () => ({ path: `/api/v1/customers/${NONE}/nothing-changed` }), adminStatus: 404, agent: () => ({ path: `/api/v1/customers/${h.ids.customers.agentB}/nothing-changed` }), agentStatus: 404 },
  'GET /api/v1/applications': { admin: () => ({ path: '/api/v1/applications' }), adminStatus: 200, agent: () => ({ path: '/api/v1/applications' }), agentStatus: 200 },
  'GET /api/v1/applications/:id': { admin: () => ({ path: `/api/v1/applications/${made.app}` }), adminStatus: 200, agent: () => ({ path: `/api/v1/applications/${made.app}` }), agentStatus: 404 },
  'GET /api/v1/applications/:id/history': { admin: () => ({ path: `/api/v1/applications/${made.app}/history` }), adminStatus: 200, agent: () => ({ path: `/api/v1/applications/${made.app}/history` }), agentStatus: 404 },
  // A draft cannot be reviewed or returned.
  'POST /api/v1/applications/:id/start-review': {
    admin: async () => ({ path: `/api/v1/applications/${made.app}/start-review`, body: { version: await appVersion() } }),
    adminStatus: 409,
    agent: () => ({ path: `/api/v1/applications/${made.app}/start-review`, body: { version: 1 } }),
    agentStatus: 403,
  },
  'POST /api/v1/applications/:id/request-correction': {
    admin: async () => ({ path: `/api/v1/applications/${made.app}/request-correction`, body: { reason, items: [{ field: 'purpose' }], version: await appVersion() } }),
    adminStatus: 409,
    agent: () => ({ path: `/api/v1/applications/${made.app}/request-correction`, body: { reason, items: [{ field: 'purpose' }], version: 1 } }),
    agentStatus: 403,
  },
  'GET /api/v1/verifications': { admin: () => ({ path: '/api/v1/verifications' }), adminStatus: 200, agent: () => ({ path: '/api/v1/verifications' }), agentStatus: 200 },
  'POST /api/v1/verifications': { by: 'manager',
    admin: () => ({ path: '/api/v1/verifications', body: { customer_id: h.ids.customers.nobody, verification_type: 'pan', consent_id: made.panConsent } }),
    adminStatus: 202,
    agent: () => ({ path: '/api/v1/verifications', body: { customer_id: h.ids.customers.agentB, verification_type: 'pan', consent_id: made.panConsent } }),
    agentStatus: 404,
  },
  'GET /api/v1/verifications/:id': { admin: () => ({ path: `/api/v1/verifications/${made.verification}` }), adminStatus: 200, agent: () => ({ path: `/api/v1/verifications/${made.verification}` }), agentStatus: 404 },
  // Running or verified: neither can be retried.
  'POST /api/v1/verifications/:id/retry': { by: 'manager', admin: () => ({ path: `/api/v1/verifications/${made.verification}/retry`, body: {} }), adminStatus: 409, agent: () => ({ path: `/api/v1/verifications/${made.verification}/retry`, body: {} }), agentStatus: 404 },
  'POST /api/v1/verifications/:id/review': {
    admin: () => ({ path: `/api/v1/verifications/${made.verification}/review`, body: { decision: 'verified', remarks: 'DUMMY' } }),
    adminStatus: 409,
    agent: () => ({ path: `/api/v1/verifications/${made.verification}/review`, body: { decision: 'verified', remarks: 'DUMMY' } }),
    agentStatus: 403,
  },

  // ----- Slice 6 -----
  'POST /api/v1/auth/reauth': { admin: () => ({ path: '/api/v1/auth/reauth', body: { password: 'not-the-password-1' } }), adminStatus: 401, agent: () => ({ path: '/api/v1/auth/reauth', body: { password: 'not-the-password-1' } }), agentStatus: 401 },
  'GET /api/v1/approvals/queue': { admin: () => ({ path: '/api/v1/approvals/queue' }), adminStatus: 200, agent: () => ({ path: '/api/v1/approvals/queue' }), agentStatus: 403 },
  'GET /api/v1/approvals/:applicationId': { admin: () => ({ path: `/api/v1/approvals/${made.app}` }), adminStatus: 200, agent: () => ({ path: `/api/v1/approvals/${NONE}` }), agentStatus: 403 },
  'POST /api/v1/approvals/:applicationId/preview': {
    admin: () => ({ path: `/api/v1/approvals/${made.app}/preview`, body: { members: [{ application_member_id: NONE, amount: '10000', tenure_weeks: 10 }] } }),
    adminStatus: 200,
    agent: () => ({ path: `/api/v1/approvals/${NONE}/preview`, body: { members: [{ application_member_id: NONE, amount: '10000', tenure_weeks: 10 }] } }),
    agentStatus: 403,
  },
  // Not under review yet: approval is refused (invalid_transition).
  'POST /api/v1/applications/:id/approve': {
    admin: async () => ({ path: `/api/v1/applications/${made.app}/approve`, body: { members: [{ application_member_id: NONE, decision: 'approved', tenure_weeks: 52, sanctioned_amount: '100.00' }], version: await appVersion() } }),
    adminStatus: 409,
    agent: () => ({ path: `/api/v1/applications/${NONE}/approve`, body: { members: [{ application_member_id: NONE, decision: 'approved', tenure_weeks: 52, sanctioned_amount: '100.00' }], version: 1 } }),
    agentStatus: 403,
  },
  'POST /api/v1/applications/:id/reject': {
    admin: async () => ({ path: `/api/v1/applications/${made.app}/reject`, body: { reason, version: await appVersion() } }),
    adminStatus: 409,
    agent: () => ({ path: `/api/v1/applications/${NONE}/reject`, body: { reason, version: 1 } }),
    agentStatus: 403,
  },
  'POST /api/v1/applications/:id/remarks': { admin: () => ({ path: `/api/v1/applications/${made.app}/remarks`, body: { text: 'DUMMY remark' } }), adminStatus: 201, agent: () => ({ path: `/api/v1/applications/${NONE}/remarks`, body: { text: 'DUMMY remark' } }), agentStatus: 403 },
  'GET /api/v1/loans': { admin: () => ({ path: '/api/v1/loans' }), adminStatus: 200, agent: () => ({ path: '/api/v1/loans' }), agentStatus: 200 },
  'GET /api/v1/loans/:id': { admin: () => ({ path: `/api/v1/loans/${NONE}` }), adminStatus: 404, agent: () => ({ path: `/api/v1/loans/${NONE}` }), agentStatus: 404 },
  'GET /api/v1/loans/:id/documents/loan-card.pdf': { admin: () => ({ path: `/api/v1/loans/${NONE}/documents/loan-card.pdf` }), adminStatus: 404, agent: () => ({ path: `/api/v1/loans/${NONE}/documents/loan-card.pdf` }), agentStatus: 404 },
  'GET /api/v1/loans/:id/card': { admin: () => ({ path: `/api/v1/loans/${NONE}/card` }), adminStatus: 404, agent: () => ({ path: `/api/v1/loans/${NONE}/card` }), agentStatus: 404 },
  'GET /api/v1/applications/:id/forms': { admin: () => ({ path: `/api/v1/applications/${NONE}/forms` }), adminStatus: 404, agent: () => ({ path: `/api/v1/applications/${NONE}/forms` }), agentStatus: 404 },
  'POST /api/v1/applications/:id/forms': { admin: () => ({ path: `/api/v1/applications/${NONE}/forms`, body: {} }), adminStatus: 404, agent: () => ({ path: `/api/v1/applications/${NONE}/forms`, body: {} }), agentStatus: 404 },
  'GET /api/v1/applications/:id/forms/all.pdf': { admin: () => ({ path: `/api/v1/applications/${NONE}/forms/all.pdf` }), adminStatus: 404, agent: () => ({ path: `/api/v1/applications/${NONE}/forms/all.pdf` }), agentStatus: 404 },
  'GET /api/v1/applications/:id/members/:memberId/loan-card.pdf': { admin: () => ({ path: `/api/v1/applications/${NONE}/members/${NONE}/loan-card.pdf` }), adminStatus: 404, agent: () => ({ path: `/api/v1/applications/${NONE}/members/${NONE}/loan-card.pdf` }), agentStatus: 404 },
  'GET /api/v1/documents/generated/:id/paper.pdf': { admin: () => ({ path: `/api/v1/documents/generated/${NONE}/paper.pdf` }), adminStatus: 404, agent: () => ({ path: `/api/v1/documents/generated/${NONE}/paper.pdf` }), agentStatus: 404 },
  'GET /api/v1/loans/:id/ledger': { admin: () => ({ path: `/api/v1/loans/${NONE}/ledger` }), adminStatus: 404, agent: () => ({ path: `/api/v1/loans/${NONE}/ledger` }), agentStatus: 404 },
  'GET /api/v1/loans/:id/first-due': { admin: () => ({ path: `/api/v1/loans/${NONE}/first-due?given_on=2026-12-15` }), adminStatus: 404, agent: () => ({ path: `/api/v1/loans/${NONE}/first-due?given_on=2026-12-15` }), agentStatus: 404 },
  'GET /api/v1/loans/:id/schedule': { admin: () => ({ path: `/api/v1/loans/${NONE}/schedule` }), adminStatus: 404, agent: () => ({ path: `/api/v1/loans/${NONE}/schedule` }), agentStatus: 404 },
  'GET /api/v1/loans/:id/closure-quote': { admin: () => ({ path: `/api/v1/loans/${NONE}/closure-quote` }), adminStatus: 404, agent: () => ({ path: `/api/v1/loans/${NONE}/closure-quote` }), agentStatus: 404 },
  'GET /api/v1/disbursements': { admin: () => ({ path: '/api/v1/disbursements' }), adminStatus: 200, agent: () => ({ path: '/api/v1/disbursements' }), agentStatus: 403 },
  'GET /api/v1/disbursements/readiness': { admin: () => ({ path: `/api/v1/disbursements/readiness?loan_id=${NONE}` }), adminStatus: 404, agent: () => ({ path: `/api/v1/disbursements/readiness?loan_id=${NONE}` }), agentStatus: 403 },
  'GET /api/v1/disbursements/desk': { admin: () => ({ path: `/api/v1/disbursements/desk` }), adminStatus: 200, agent: () => ({ path: `/api/v1/disbursements/desk` }), agentStatus: 403 },
  'GET /api/v1/disbursements/applications/:id': { admin: () => ({ path: `/api/v1/disbursements/applications/${NONE}` }), adminStatus: 404, agent: () => ({ path: `/api/v1/disbursements/applications/${NONE}` }), agentStatus: 403 },
  // Money endpoints without an Idempotency-Key header.
  'POST /api/v1/disbursements': { admin: () => ({ path: `/api/v1/disbursements`, body: payBody }), adminStatus: 400, agent: () => ({ path: `/api/v1/disbursements`, body: payBody }), agentStatus: 403 },
  'POST /api/v1/disbursements/failed': { admin: () => ({ path: `/api/v1/disbursements/failed`, body: { loan_id: NONE, payment_method: 'upi', upi_id: 'dummy@upi', reason } }), adminStatus: 400, agent: () => ({ path: `/api/v1/disbursements/failed`, body: { loan_id: NONE, payment_method: 'upi', upi_id: 'dummy@upi', reason } }), agentStatus: 403 },
  'GET /api/v1/disbursements/requests': { admin: () => ({ path: `/api/v1/disbursements/requests` }), adminStatus: 200, agent: () => ({ path: `/api/v1/disbursements/requests` }), agentStatus: 403 },
  'POST /api/v1/disbursements/requests': { admin: () => ({ path: `/api/v1/disbursements/requests`, body: { kind: 'send_back', loan_id: NONE, reason } }), adminStatus: 404, agent: () => ({ path: `/api/v1/disbursements/requests`, body: { kind: 'send_back', loan_id: NONE, reason } }), agentStatus: 403 },
  'POST /api/v1/disbursements/requests/:id/decide': { admin: () => ({ path: `/api/v1/disbursements/requests/${NONE}/decide`, body: { decision: 'rejected' } }), adminStatus: 404, agent: () => ({ path: `/api/v1/disbursements/requests/${NONE}/decide`, body: { decision: 'rejected' } }), agentStatus: 403 },
  'GET /api/v1/collections/desk': { admin: () => ({ path: `/api/v1/collections/desk` }), adminStatus: 200, agent: () => ({ path: `/api/v1/collections/desk` }), agentStatus: 200 },
  'GET /api/v1/collections/desk/:tab': { admin: () => ({ path: `/api/v1/collections/desk/to_collect` }), adminStatus: 200, agent: () => ({ path: `/api/v1/collections/desk/to_collect` }), agentStatus: 200 },
  'GET /api/v1/collections/desk/:tab/export': { admin: () => ({ path: `/api/v1/collections/desk/to_collect/export` }), adminStatus: 200, agent: () => ({ path: `/api/v1/collections/desk/to_collect/export` }), agentStatus: 200 },
  'GET /api/v1/collections/quote/:loanId': { by: 'credit', admin: () => ({ path: `/api/v1/collections/quote/${NONE}` }), adminStatus: 404, agent: () => ({ path: `/api/v1/collections/quote/${NONE}` }), agentStatus: 404 },
  'POST /api/v1/collections/not-paid': { by: 'credit', admin: () => ({ path: `/api/v1/collections/not-paid`, body: { loan_id: NONE, reason: 'not_available' } }), adminStatus: 404, agent: () => ({ path: `/api/v1/collections/not-paid`, body: { loan_id: NONE, reason: 'not_available' } }), agentStatus: 404 },
  'GET /api/v1/savings/loans/:id': { admin: () => ({ path: `/api/v1/savings/loans/${NONE}` }), adminStatus: 404, agent: () => ({ path: `/api/v1/savings/loans/${NONE}` }), agentStatus: 404 },
  'GET /api/v1/savings/customers/:id': { admin: () => ({ path: `/api/v1/savings/customers/${NONE}` }), adminStatus: 404, agent: () => ({ path: `/api/v1/savings/customers/${NONE}` }), agentStatus: 404 },
  'GET /api/v1/savings/returns': { admin: () => ({ path: `/api/v1/savings/returns` }), adminStatus: 200, agent: () => ({ path: `/api/v1/savings/returns` }), agentStatus: 200 },
  'POST /api/v1/savings/returns': { by: 'credit', admin: () => ({ path: `/api/v1/savings/returns`, body: { loan_id: NONE } }), adminStatus: 404, agent: () => ({ path: `/api/v1/savings/returns`, body: { loan_id: NONE } }), agentStatus: 403 },
  'POST /api/v1/savings/returns/:id/decide': { admin: () => ({ path: `/api/v1/savings/returns/${NONE}/decide`, body: { decision: 'approved' } }), adminStatus: 404, agent: () => ({ path: `/api/v1/savings/returns/${NONE}/decide`, body: { decision: 'approved' } }), agentStatus: 403 },
  'POST /api/v1/savings/returns/:id/pay': { by: 'credit', admin: () => ({ path: `/api/v1/savings/returns/${NONE}/pay`, body: { payment_mode: 'cash' } }), adminStatus: 400, agent: () => ({ path: `/api/v1/savings/returns/${NONE}/pay`, body: { payment_mode: 'cash' } }), agentStatus: 403 },
  'POST /api/v1/documents/generate': { admin: () => ({ path: '/api/v1/documents/generate', body: { template_code: 'SANCTION_LETTER', loan_id: NONE } }), adminStatus: 404, agent: () => ({ path: '/api/v1/documents/generate', body: { template_code: 'SANCTION_LETTER', loan_id: NONE } }), agentStatus: 404 },
  'GET /api/v1/documents/generated': { admin: () => ({ path: `/api/v1/documents/generated?loan_id=${NONE}` }), adminStatus: 404, agent: () => ({ path: `/api/v1/documents/generated?loan_id=${NONE}` }), agentStatus: 404 },
  'POST /api/v1/documents/generated/:id/signed-copies': {
    admin: () => ({ path: `/api/v1/documents/generated/${NONE}/signed-copies`, body: signedBody }),
    adminStatus: 404,
    agent: () => ({ path: `/api/v1/documents/generated/${NONE}/signed-copies`, body: signedBody }),
    agentStatus: 404,
  },
  'GET /api/v1/reconciliation/runs': { admin: () => ({ path: '/api/v1/reconciliation/runs' }), adminStatus: 200, agent: () => ({ path: '/api/v1/reconciliation/runs' }), agentStatus: 403 },
  'GET /api/v1/reconciliation/runs/:id': { admin: () => ({ path: `/api/v1/reconciliation/runs/${NONE}` }), adminStatus: 404, agent: () => ({ path: `/api/v1/reconciliation/runs/${NONE}` }), agentStatus: 403 },

  // Slice 7: collections, reversals, receipts, overdue, follow-ups.
  'GET /api/v1/collections/due': { admin: () => ({ path: '/api/v1/collections/due' }), adminStatus: 200, agent: () => ({ path: '/api/v1/collections/due' }), agentStatus: 200 },
  'GET /api/v1/collections/groups/:groupId/sheet': { admin: () => ({ path: `/api/v1/collections/groups/${NONE}/sheet` }), adminStatus: 404, agent: () => ({ path: `/api/v1/collections/groups/${NONE}/sheet` }), agentStatus: 404 },
  // Money endpoint without an Idempotency-Key header.
  'POST /api/v1/collections': { by: 'credit', admin: () => ({ path: '/api/v1/collections', body: paymentBody }), adminStatus: 400, agent: () => ({ path: '/api/v1/collections', body: paymentBody }), agentStatus: 400 },
  'POST /api/v1/collections/group': { by: 'credit', admin: () => ({ path: '/api/v1/collections/group', body: groupBody }), adminStatus: 404, agent: () => ({ path: '/api/v1/collections/group', body: groupBody }), agentStatus: 404 },
  'GET /api/v1/collections': { admin: () => ({ path: '/api/v1/collections' }), adminStatus: 200, agent: () => ({ path: '/api/v1/collections' }), agentStatus: 200 },
  'GET /api/v1/collections/:id': { admin: () => ({ path: `/api/v1/collections/${NONE}` }), adminStatus: 404, agent: () => ({ path: `/api/v1/collections/${NONE}` }), agentStatus: 404 },
  'POST /api/v1/collections/:id/confirm': { admin: () => ({ path: `/api/v1/collections/${NONE}/confirm`, body: { decision: 'posted' } }), adminStatus: 404, agent: () => ({ path: `/api/v1/collections/${NONE}/confirm`, body: { decision: 'posted' } }), agentStatus: 403 },
  'POST /api/v1/collections/:id/reversal-requests': { by: 'credit', admin: () => ({ path: `/api/v1/collections/${NONE}/reversal-requests`, body: { reason } }), adminStatus: 404, agent: () => ({ path: `/api/v1/collections/${NONE}/reversal-requests`, body: { reason } }), agentStatus: 404 },
  'GET /api/v1/reversal-requests': { admin: () => ({ path: '/api/v1/reversal-requests' }), adminStatus: 200, agent: () => ({ path: '/api/v1/reversal-requests' }), agentStatus: 200 },
  'POST /api/v1/reversal-requests/:id/decide': { admin: () => ({ path: `/api/v1/reversal-requests/${NONE}/decide`, body: { decision: 'approved' } }), adminStatus: 404, agent: () => ({ path: `/api/v1/reversal-requests/${NONE}/decide`, body: { decision: 'approved' } }), agentStatus: 403 },
  'GET /api/v1/receipts/:receiptNo': { admin: () => ({ path: '/api/v1/receipts/NWR-BR01-2026-000999' }), adminStatus: 404, agent: () => ({ path: '/api/v1/receipts/NWR-BR01-2026-000999' }), agentStatus: 404 },
  'POST /api/v1/receipts/:receiptNo/print-link': { by: 'credit', admin: () => ({ path: '/api/v1/receipts/NWR-BR01-2026-000999/print-link', body: {} }), adminStatus: 404, agent: () => ({ path: '/api/v1/receipts/NWR-BR01-2026-000999/print-link', body: {} }), agentStatus: 404 },
  'GET /api/v1/overdue': { admin: () => ({ path: '/api/v1/overdue' }), adminStatus: 200, agent: () => ({ path: '/api/v1/overdue' }), agentStatus: 200 },
  'GET /api/v1/overdue/summary': { admin: () => ({ path: '/api/v1/overdue/summary?group_by=agent' }), adminStatus: 200, agent: () => ({ path: '/api/v1/overdue/summary' }), agentStatus: 200 },
  'GET /api/v1/loans/:id/followups': { admin: () => ({ path: `/api/v1/loans/${NONE}/followups` }), adminStatus: 404, agent: () => ({ path: `/api/v1/loans/${NONE}/followups` }), agentStatus: 404 },
  'POST /api/v1/followups': { by: 'credit', admin: () => ({ path: '/api/v1/followups', body: followupBody }), adminStatus: 404, agent: () => ({ path: '/api/v1/followups', body: followupBody }), agentStatus: 404 },

  // Slice 8: dashboards, reports, exports, jobs.
  'GET /api/v1/dashboard/summary': { admin: () => ({ path: '/api/v1/dashboard/summary' }), adminStatus: 200, agent: () => ({ path: '/api/v1/dashboard/summary' }), agentStatus: 200 },
  'GET /api/v1/dashboard/work': { admin: () => ({ path: '/api/v1/dashboard/work' }), adminStatus: 200, agent: () => ({ path: '/api/v1/dashboard/work' }), agentStatus: 200 },
  'GET /api/v1/reports/:code': { admin: () => ({ path: '/api/v1/reports/financial_summary' }), adminStatus: 200, agent: () => ({ path: '/api/v1/reports/sales' }), agentStatus: 200 },
  'POST /api/v1/reports/:code/export': { admin: () => ({ path: '/api/v1/reports/sales/export', body: { format: 'xlsx' } }), adminStatus: 202, agent: () => ({ path: '/api/v1/reports/sales/export', body: { format: 'xlsx' } }), agentStatus: 202 },
  'GET /api/v1/jobs/:id': { admin: () => ({ path: `/api/v1/jobs/${NONE}` }), adminStatus: 404, agent: () => ({ path: `/api/v1/jobs/${NONE}` }), agentStatus: 404 },

  // Signing out is checked last for each role so the sessions above stay valid.
  'POST /api/v1/auth/logout': { admin: () => ({ path: '/api/v1/auth/logout', body: {} }), adminStatus: 204, agent: () => ({ path: '/api/v1/auth/logout', body: {} }), agentStatus: 204 },
};

async function send(s: Session | null, method: string, r: Req) {
  const target = s ? s.agent : request(h.built.app.getHttpServer());
  const m = method.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete';
  let req = target[m](r.path);
  if (s && method !== 'GET') req = req.set('X-CSRF-Token', s.csrf);
  return r.body === undefined ? req : req.send(r.body as object);
}

beforeAll(async () => {
  h = await startHarness('api_endpoints');
  admin = await adminSession(h);
  office = { manager: await officeSession(h, 'manager'), manager2: await officeSession(h, 'manager', 'own'), credit: await officeSession(h, 'credit') };
  agentA = await agentSession(h, 'agentA');
  agentB = await agentSession(h, 'agentB');
  made.adminSessionId = (await ownerQuery(h, 'SELECT id FROM user_sessions WHERE user_id=$1 LIMIT 1', [admin.userId]))[0].id;
  // A masked DUMMY card uploaded by the manager, marked clean as the scanner would (worker tested separately).
  const up = await uploadFile(office.manager, readFileSync(join(__dirname, 'fixtures', 'card-masked-x.png')));
  if (up.put?.status !== 200) throw new Error(`fixture upload failed: ${JSON.stringify(up.put?.body ?? up.link.body)}`);
  made.file = up.put.body.data.file_id;
  await ownerQuery(h, "UPDATE files SET scan_status = 'clean' WHERE id = $1", [made.file]);
  await loadShippedTemplates(h);
  made.template = (await ownerQuery(h, "SELECT id FROM document_templates WHERE code = 'SANCTION_LETTER'"))[0].id;
  made.groupProduct = (await ownerQuery(h, "SELECT id FROM loan_products WHERE code = 'DUMMY-GROUP'"))[0].id;
  made.businessProduct = (await ownerQuery(h, "SELECT id FROM loan_products WHERE code = 'BUSINESS'"))[0].id;
  made.expenseCategory = (await ownerQuery(h, "INSERT INTO expense_categories (name, created_by) VALUES ('DUMMY Endpoint category', $1) RETURNING id", [admin.userId]))[0].id;
  made.expense = (await ownerQuery(h, "INSERT INTO expenses (branch_id, category_id, expense_date, amount, needs_ok, created_by) VALUES ($1, $2, '2027-01-01', 5, false, $3) RETURNING id", [h.ids.branch1, made.expenseCategory, admin.userId]))[0].id;
  made.waitingExpense = (await ownerQuery(h, "INSERT INTO expenses (branch_id, category_id, expense_date, amount, created_by) VALUES ($1, $2, '2027-01-01', 6, $3) RETURNING id", [h.ids.branch1, made.expenseCategory, office.credit.userId]))[0].id;
  made.spareCategory = (await ownerQuery(h, "INSERT INTO expense_categories (name, created_by) VALUES ('DUMMY Never used', $1) RETURNING id", [admin.userId]))[0].id;
  made.repeat = (await ownerQuery(h, "INSERT INTO expense_repeats (branch_id, category_id, amount, payment_mode, day_of_month, first_month, created_by) VALUES ($1, $2, 10, 'cash', 5, '2026-11-01', $3) RETURNING id", [h.ids.branch1, made.expenseCategory, admin.userId]))[0].id;
  made.panConsent = (
    await ownerQuery(h, "INSERT INTO consent_records (customer_id, purpose, notice_version, language, method, captured_by) VALUES ($1,'pan_verification','DUMMY-1','en','in_app',$2) RETURNING id", [h.ids.customers.nobody, h.ids.adminId])
  )[0].id;
  // A group of branch 2, submitted and waiting for its CGT: nothing of it is Agent A's.
  const people = [];
  for (let i = 1; i <= 5; i++) people.push((await completeCustomer(h, `DUMMY Endpoint Member ${i}`, 'EP')).id);
  await ownerQuery(h, 'UPDATE customers SET branch_id = $2, center_id = $3, created_by = $4 WHERE id = ANY($1)', [people, h.ids.branch2, h.ids.center3, h.ids.agentB]);
  const sale = await makeSale(h, office.manager, { productId: made.groupProduct!, name: 'DUMMY Endpoint Group', branch: h.ids.branch2, center: h.ids.center3, members: people.map((id) => ({ id, amount: '10,000', times: 10 })), over: { agent_id: h.ids.agentB } });
  Object.assign(made, { group: sale.groupId, app: sale.appId, groupMember: people[1] });
});
afterAll(async () => h?.close());

describe('route catalogue', () => {
  it('has a test case for every route, and no case for a route that does not exist', () => {
    const routes = h.built.routes.map((r) => `${r.method} ${r.path}`).sort();
    expect(Object.keys(CASES).sort()).toEqual(routes);
  });

  it('every route declares an access rule (§29.2)', () => {
    expect(h.built.routes.filter((r) => !r.access)).toEqual([]);
  });
});

describe('anonymous', () => {
  it('every route that is not public answers 401 without a session', async () => {
    const results: string[] = [];
    for (const r of h.built.routes) {
      if (r.access?.kind === 'public') continue;
      const key = `${r.method} ${r.path}`;
      const res = await send(null, r.method, await CASES[key]!.agent());
      if (res.status !== 401) results.push(`${key} -> ${res.status}`);
    }
    expect(results).toEqual([]);
  });
});

describe('the office', () => {
  it('gets the expected answer from every route, and the admin is refused the steps that belong to a manager', async () => {
    const wrong: string[] = [];
    // Run creates before the patch/deactivate cases that use their rows; logout last.
    const order = Object.keys(CASES).sort((a, b) => rank(a) - rank(b));
    for (const key of order) {
      const c = CASES[key]!;
      const r = await c.admin();
      if (c.by && !ADMIN_TOO.has(key)) {
        const no = await send(admin, key.split(' ')[0]!, r);
        if (no.status !== 403 || no.body.code !== 'forbidden') wrong.push(`${key}: the admin should be refused, got ${no.status}`);
      }
      const res = await send(c.by ? office[c.by] : admin, key.split(' ')[0]!, r);
      if (res.status !== c.adminStatus) wrong.push(`${key} ${r.path} -> ${res.status} ${JSON.stringify(res.body).slice(0, 200)}`);
      if (key === 'POST /api/v1/roles' && res.status === 201) made.role = res.body.data.id;
      if (key === 'POST /api/v1/users' && res.status === 201) made.user2 = res.body.data.id;
      if (key === 'POST /api/v1/consents' && res.status === 201) made.consent = res.body.data.id;
      if (key === 'POST /api/v1/walk-ins' && res.status === 201) made.walkIn = res.body.data.id;
      if (key === 'POST /api/v1/sales' && res.status === 201) made.sale = res.body.data.id;
      if (key === 'POST /api/v1/verifications' && res.status === 202) made.verification = res.body.data.id;
    }
    expect(wrong).toEqual([]);
  });
});

describe('field agent', () => {
  it('gets the expected answer from every route (403 on admin-only routes)', async () => {
    const wrong: string[] = [];
    const order = Object.keys(CASES).sort((a, b) => rank(a) - rank(b));
    for (const key of order) {
      const c = CASES[key]!;
      const r = c.agent();
      const res = await send(agentA, key.split(' ')[0]!, r);
      if (res.status !== c.agentStatus) wrong.push(`${key} ${r.path} -> ${res.status} ${JSON.stringify(res.body).slice(0, 200)}`);
    }
    expect(wrong).toEqual([]);
  });
});

/**
 * A7 of docs/NEW_WIN_FIX_ALL.md as routes, written by hand from its table. It is not read from the
 * permission catalogue, so a wrong tick there fails here. Every route not listed must be refused.
 */
const EVERYONE = `
  GET healthz | GET auth/session | GET auth/sessions | DELETE auth/sessions/:id | POST auth/login | POST auth/password/change
  POST auth/password/reset-request | POST auth/password/reset | POST auth/reauth | POST auth/logout
  GET branches | GET branches/:id | GET centers | GET centers/:id | GET agents
  GET users/me | PATCH users/me | GET users/:id/photo | GET company
  GET attendance | GET attendance/me | GET attendance/rules | POST attendance/check-in | POST attendance/check-out
  GET salary/slips | GET salary/slips/:id/pdf
  GET customers | GET customers/:id | GET customers/:id/try-loan | GET customers/map | GET customers/:id/history | GET customers/:id/credit-report | GET customers/:id/documents | GET customers/:id/documents/application-form.pdf
  POST id-cards/read | GET walk-ins | GET walk-ins/:id | GET walk-ins/:id/try-loan | GET consents/notices | GET verifications | GET verifications/:id
  POST files/upload-url | PUT files/upload/:token | POST files/:id/view-link | GET files/content/:token
  GET products | POST products/preview | GET groups | GET groups/:id | GET sales | GET sales/:id | GET grt | GET grt/:groupId | GET applications | GET applications/:id | GET applications/:id/history
  GET loans | GET loans/:id | GET loans/:id/documents/loan-card.pdf | GET loans/:id/ledger | GET loans/:id/schedule | GET loans/:id/first-due | GET loans/:id/closure-quote
  POST documents/generate | GET documents/generated | POST documents/generated/:id/signed-copies
  GET loans/:id/card | GET applications/:id/forms | POST applications/:id/forms | GET applications/:id/forms/all.pdf | GET applications/:id/members/:memberId/loan-card.pdf | GET documents/generated/:id/paper.pdf
  GET collections/desk | GET collections/desk/:tab | GET collections/desk/:tab/export | GET savings/loans/:id | GET savings/customers/:id | GET savings/returns
  GET collections | GET collections/due | GET collections/:id | GET collections/groups/:groupId/sheet | GET reversal-requests | GET receipts/:receiptNo
  GET overdue | GET overdue/summary | GET loans/:id/followups
  GET expenses | GET expense-categories | GET expenses/people | GET expenses/income | GET expenses/months | GET expense-repeats
  GET dashboard/summary | GET dashboard/work | GET reports/:code | POST reports/:code/export | GET jobs/:id`;
const MAY: Record<'BRANCH_MANAGER' | 'CREDIT_MANAGER', string> = {
  // Walk-in, Aadhaar and PAN; customers, groups and documents; applying for a loan.
  BRANCH_MANAGER: `
  POST centers | PATCH centers/:id
  POST walk-ins | POST walk-ins/read-aadhaar | PUT walk-ins/:id/aadhaar | POST walk-ins/:id/aadhaar/submit | PUT walk-ins/:id/id-card | POST walk-ins/scan | POST walk-ins/mobile-match | POST walk-ins/:id/bank-statement | POST walk-ins/:id/credit-report/pull | POST walk-ins/:id/convert
  POST verifications | POST verifications/:id/retry | POST customers/:id/credit-report/pull
  PATCH customers/:id | PUT customers/:id/address | PUT customers/:id/aadhaar-address | POST customers/:id/house-pin | PUT customers/:id/identifiers | PUT customers/:id/id-card
  PUT customers/:id/family-income | PUT customers/:id/co-borrower | POST customers/:id/documents | POST customers/:id/bank-statement
  POST consents | POST consents/:id/withdraw
  PATCH groups/:id | PUT groups/:id/leader | PUT groups/:id/center-leader | PUT groups/:id/cgt | POST groups/:id/cgt-done
  PUT grt/:groupId | POST grt/:groupId/house/:customerId | POST grt/:groupId/date | POST grt/:groupId/done
  POST sales | GET sales/:id/people | PUT sales/:id | POST sales/:id/submit | DELETE sales/:id | POST customers/:id/nothing-changed`,
  // Giving money; collecting, confirming and asking for a reversal; follow-up; adding expenses.
  CREDIT_MANAGER: `
  GET disbursements | GET disbursements/desk | GET disbursements/readiness | GET disbursements/applications/:id | POST disbursements | POST disbursements/failed | GET disbursements/requests | POST disbursements/requests
  GET collections/quote/:loanId | POST collections/not-paid | POST savings/returns | POST savings/returns/:id/pay
  POST collections | POST collections/group | POST collections/:id/reversal-requests | POST receipts/:receiptNo/print-link
  POST followups | POST expenses`,
};
/** Routes of a written table. */
const routesIn = (text: string) => text.split(/[|\n]/).map((x) => x.trim()).filter(Boolean).map((x) => x.replace(' ', ' /api/v1/'));
/** Of the manager's routes, the ones the Admin has too, by hand like the table: not the CGT, the GRT, nor any step of the Credit Manager. */
const ADMIN_TOO = new Set(routesIn(`
  POST walk-ins | POST walk-ins/read-aadhaar | PUT walk-ins/:id/aadhaar | POST walk-ins/:id/aadhaar/submit | PUT walk-ins/:id/id-card | POST walk-ins/scan | POST walk-ins/mobile-match | POST walk-ins/:id/bank-statement | POST walk-ins/:id/credit-report/pull | POST walk-ins/:id/convert
  POST verifications | POST verifications/:id/retry | POST customers/:id/credit-report/pull
  PATCH customers/:id | PUT customers/:id/address | PUT customers/:id/aadhaar-address | POST customers/:id/house-pin | PUT customers/:id/identifiers | PUT customers/:id/id-card
  PUT customers/:id/family-income | PUT customers/:id/co-borrower | POST customers/:id/documents | POST customers/:id/bank-statement
  POST consents | POST consents/:id/withdraw
  PATCH groups/:id | PUT groups/:id/leader | PUT groups/:id/center-leader
  POST sales | GET sales/:id/people | PUT sales/:id | POST sales/:id/submit | DELETE sales/:id | POST customers/:id/nothing-changed`));

describe('A7: each branch role reaches its own routes and is refused every other one', () => {
  it.each(['BRANCH_MANAGER', 'CREDIT_MANAGER'] as const)('%s', async (role) => {
    const may = new Set([...routesIn(EVERYONE), ...routesIn(MAY[role])]);
    expect([...may].filter((k) => !CASES[k])).toEqual([]);
    // The one who sees only center 3: the rows other cases made are out of scope and nothing is changed.
    // Confirming UPI payments needs a role that sees all customers; a7-table.test.ts covers it.
    const who = role === 'BRANCH_MANAGER' ? 'manager' : 'credit';
    const s = await officeSession(h, who, 'own');
    // These two show the money of the whole company: the real role may, the one who sees only center 3 may not.
    for (const key of ['GET /api/v1/expenses', 'GET /api/v1/expenses/months']) {
      expect([key, (await send(await officeSession(h, who), 'GET', CASES[key]!.agent())).status]).toEqual([key, 200]);
      expect(may.delete(key)).toBe(true);
    }
    const wrong: string[] = [];
    for (const key of Object.keys(CASES).sort((a, b) => rank(a) - rank(b))) {
      const res = await send(s, key.split(' ')[0]!, CASES[key]!.agent());
      const refused = res.status === 403 && res.body.code === 'forbidden';
      if (refused === may.has(key)) wrong.push(`${key} -> ${res.status} ${JSON.stringify(res.body).slice(0, 120)}`);
    }
    expect(wrong).toEqual([]);
  });

  it('writes every refused attempt to the audit log', async () => {
    const rows = await ownerQuery(h, "SELECT DISTINCT u.full_name AS who FROM audit_logs a JOIN users u ON u.id = a.actor_id WHERE a.action = 'access.refused' ORDER BY 1");
    expect(rows.map((r) => r.who)).toEqual(['DUMMY Admin', 'DUMMY Branch Manager Own', 'DUMMY Credit Manager Own', 'DUMMY Executive A']);
  });
});

describe('agent scope: outside scope is 404 (§4.3, rule 4)', () => {
  it("Agent B asking for Agent A's customer and center records gets 404", async () => {
    for (const path of [`/api/v1/customers/${h.ids.customers.direct}`, `/api/v1/centers/${h.ids.center1}`, `/api/v1/centers/${h.ids.center2}`]) {
      const res = await agentB.agent.get(path);
      expect([path, res.status, res.body.code]).toEqual([path, 404, 'not_found']);
    }
  });

  it('Agent B sees its own records', async () => {
    expect((await agentB.agent.get(`/api/v1/customers/${h.ids.customers.agentB}`)).status).toBe(200);
    expect((await agentB.agent.get(`/api/v1/branches/${h.ids.branch2}`)).status).toBe(200);
  });

  it('lists hold only in-scope rows', async () => {
    const agents = (await agentB.agent.get('/api/v1/agents')).body.data.map((a: { id?: string; user_id?: string }) => a.id ?? a.user_id);
    expect(agents).toContain(h.ids.agentB);
    const branches = (await agentB.agent.get('/api/v1/branches')).body.data.map((b: { id: string }) => b.id);
    // Branches are one list for everybody since C-12.
    expect(branches).toEqual(expect.arrayContaining([h.ids.branch1, h.ids.branch2]));
    const centers = (await agentB.agent.get('/api/v1/centers')).body.data.map((c: { id: string }) => c.id);
    expect(centers).not.toContain(h.ids.center1);
    expect(centers).not.toContain(h.ids.center2);
  });

  it('a 404 for out of scope looks the same as a 404 for a row that does not exist', async () => {
    const out = await agentB.agent.get(`/api/v1/customers/${h.ids.customers.direct}`);
    const none = await agentB.agent.get('/api/v1/customers/00000000-0000-4000-8000-000000000000');
    const bad = await agentB.agent.get('/api/v1/customers/not-a-uuid');
    for (const r of [out, none, bad]) {
      expect(r.status).toBe(404);
      expect(r.body.title).toBe(out.body.title);
    }
  });
});

describe('audit', () => {
  it('writes an audit row for each admin change, with masked values', async () => {
    const expected = ['assignment.bulk', 'branch.create', 'branch.update', 'center.create', 'center.update', 'organization.update', 'role.create', 'role.remove', 'role.update', 'user.create', 'user.deactivate'];
    const rows = await ownerQuery(h, 'SELECT DISTINCT action FROM audit_logs WHERE action = ANY($1)', [expected]);
    expect(rows.map((r) => r.action).sort()).toEqual([...expected].sort());
    // Masking: no audit row holds a raw session token, password or TOTP secret.
    const leaks = await ownerQuery(h, "SELECT count(*)::int AS n FROM audit_logs WHERE (coalesce(before_data::text,'') || coalesce(after_data::text,'')) ~* '(password|token_hash|mfa_secret)\\\":\\s*\\\"[^*]'");
    expect(leaks[0].n).toBe(0);
  });
});

async function appVersion(): Promise<number> {
  return (await ownerQuery(h, 'SELECT version FROM loan_applications WHERE id = $1', [made.app]))[0].version;
}

function rank(key: string): number {
  if (key.endsWith('/auth/logout')) return 9;
  if (key.startsWith('POST') && !key.includes(':id') && !key.includes('/auth/')) return 0;
  if (key.includes('deactivate')) return 2;
  return 1;
}

// Last, as it may change the rows other cases made.
describe('the Admin in the steps of the Branch Manager', () => {
  it('lets the Admin do the customer, check and loan steps of the Branch Manager too (decision 0027), and no other step of a manager', async () => {
    expect([...ADMIN_TOO].filter((k) => !CASES[k]?.by)).toEqual([]);
    const again = await adminSession(h); // the first one signed out above
    const wrong: string[] = [];
    for (const key of ADMIN_TOO) {
      const res = await send(again, key.split(' ')[0]!, CASES[key]!.agent());
      if (res.status === 401 || res.status >= 500 || (res.status === 403 && res.body.code === 'forbidden')) wrong.push(`${key} -> ${res.status} ${JSON.stringify(res.body).slice(0, 120)}`);
    }
    expect(wrong).toEqual([]);
  });
});
