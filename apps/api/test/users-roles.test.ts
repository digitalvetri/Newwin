/** Users, staff codes and roles made of ticks (docs/NEWWIN_FINAL.md C-12, C-13, C-16). DUMMY data only. */
import { randomUUID } from 'node:crypto';
import { codesOfTicks, START_TICKS, TICK_KEYS } from '@newwin/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminSession, agentSession, DEMO, DEMO_PASSWORD, FIELD_WITH_SALES, login, officeSession, ownerQuery, startHarness, type Harness, type Session } from './harness';
import { activeIndividualLoan, cleanFile } from './loan-fixtures';

let h: Harness;
let admin: Session;
let agentA: Session;
let agentB: Session;
const call = (s: Session, method: 'get' | 'post' | 'patch' | 'delete', path: string, body?: object) => {
  const r = s.agent[method](`/api/v1${path}`).set({ 'X-CSRF-Token': s.csrf, 'Idempotency-Key': randomUUID() });
  return body ? r.send(body) : r;
};
const roleId = async (code: string) => (await ownerQuery(h, 'SELECT id FROM roles WHERE code = $1', [code]))[0]!.id as string;
/** Makes a user, sets a password with the one-time code as the person does, and signs in. */
async function person(name: string, phone: string, role: string): Promise<Session> {
  const made = await call(admin, 'post', '/users', { full_name: name, phone, role_ids: [role] });
  expect(made.status, made.text).toBe(201);
  // Messages are MOCK here, so the test puts the password in as the person would with the code.
  await ownerQuery(h, "UPDATE users SET status = 'active', password_hash = (SELECT password_hash FROM users WHERE id = $2) WHERE id = $1", [made.body.data.id, h.ids.adminId]);
  const r = await login(h, phone);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return { agent: r.agent, csrf: r.body.data.csrf_token, userId: made.body.data.id };
}

beforeAll(async () => {
  h = await startHarness('api_users_roles');
  admin = await adminSession(h);
  agentA = await agentSession(h, 'agentA');
  agentB = await agentSession(h, 'agentB');
}, 120_000);
afterAll(async () => { await h?.close(); });

describe('one list of users', () => {
  it('holds everybody with a staff code of their own, and finds a person by name, mobile and staff code', async () => {
    const all = (await call(admin, 'get', '/users?limit=100')).body.data as { full_name: string; staff_code: string; phone: string; role_name: string }[];
    expect(all.map((u) => u.role_name)).toEqual(expect.arrayContaining(['Admin', 'Branch Manager', 'Branch Credit Manager', 'Field Executive']));
    expect(new Set(all.map((u) => u.staff_code)).size).toBe(all.length);
    for (const u of all) expect(u.staff_code).toMatch(/^NWE-\d{3,}$/);
    const me = all.find((u) => u.full_name === DEMO.manager.name)!;
    for (const q of [me.staff_code, me.phone.slice(-6), 'Branch Manager']) {
      const found = (await call(admin, 'get', `/users?q=${encodeURIComponent(q)}`)).body.data as { staff_code: string }[];
      expect(found.map((u) => u.staff_code), q).toContain(me.staff_code);
    }
    const field = await roleId('FIELD_AGENT');
    expect((await call(admin, 'get', `/users?role_id=${field}`)).body.data).toHaveLength(2);
  });

  it('a new user needs a name, a mobile and one role; the staff code is the app’s and never changes', async () => {
    const field = await roleId('FIELD_AGENT');
    for (const bad of [{ phone: '9820000001', role_ids: [field] }, { full_name: 'DUMMY', role_ids: [field] }, { full_name: 'DUMMY', phone: '9820000001' }, { full_name: 'DUMMY', phone: '12', role_ids: [field] }, { full_name: 'DUMMY', phone: '9820000001', role_ids: [field, field] }]) {
      expect((await call(admin, 'post', '/users', bad)).status).toBe(422);
    }
    const made = await call(admin, 'post', '/users', { full_name: 'DUMMY New Person', phone: '9820000001', role_ids: [field] });
    expect(made.status, made.text).toBe(201);
    expect(made.body.data.staff_code).toMatch(/^NWE-\d+$/);
    expect((await call(admin, 'post', '/users', { full_name: 'DUMMY Same Phone', phone: '9820000001', role_ids: [field] })).body.code).toBe('phone_in_use');
    await expect(ownerQuery(h, "UPDATE users SET staff_code = 'NWE-1' WHERE id = $1", [made.body.data.id])).rejects.toThrow();
  });
});

describe('roles', () => {
  it('Admin is fixed; the others start as New Win described', async () => {
    const roles = (await call(admin, 'get', '/roles')).body.data as { code: string; name: string; fixed: boolean; ticks: string[]; sees_all: boolean; people: number; id: string }[];
    const by = (c: string) => roles.find((r) => r.code === c)!;
    expect(by('ADMIN').fixed).toBe(true);
    expect((await call(admin, 'patch', `/roles/${by('ADMIN').id}`, { name: 'x', ticks: ['dashboard.see'], sees_all: true })).body.code).toBe('role_fixed');
    expect((await call(admin, 'delete', `/roles/${by('ADMIN').id}`)).body.code).toBe('role_fixed');
    expect(by('FIELD_AGENT').sees_all).toBe(false);
    // The Field Executive starts with collections of their own customers and nothing about sales, payouts or approval.
    const codes = codesOfTicks(START_TICKS.FIELD_AGENT, false);
    expect(codes).toContain('collection.record');
    for (const c of ['application.write', 'customer.write', 'approval.read', 'disbursement.read', 'expense.read', 'report.run', 'user.manage', 'collection.confirm', 'reversal.decide'] as const) expect(codes, c).not.toContain(c);
  });

  it('a role with only Collection ticked opens Collection and is refused everything else, by address too', async () => {
    const made = await call(admin, 'post', '/roles', { name: 'DUMMY Collector', ticks: ['collection.see'], sees_all: true });
    expect(made.status, made.text).toBe(201);
    const s = await person('DUMMY Only Collection', '9820000011', made.body.data.id);
    const session = (await call(s, 'get', '/auth/session')).body.data;
    expect([session.user?.role_name ?? session.role_name, session.user?.sees_all ?? session.sees_all]).toEqual(['DUMMY Collector', true]);
    expect((await call(s, 'get', '/collections')).status).toBe(200);
    const open: string[] = [];
    for (const path of ['/customers', '/applications', '/groups', '/verifications', '/walk-ins', `/approvals/${randomUUID()}`, '/disbursements', '/expenses', '/reports/daily_collection', '/overdue', '/users', '/roles', '/audit-logs', '/settings', `/customers/${h.ids.customers.direct}`]) {
      const r = await call(s, 'get', path);
      if (r.status !== 403) open.push(`${path} -> ${r.status}`);
    }
    expect(open).toEqual([]);
    expect((await call(s, 'post', '/collections', { client_uuid: randomUUID() })).status).toBe(403);

    // A tick given by the Admin works on the person's next click, without signing in again; so does one taken away.
    const save = (ticks: string[]) => call(admin, 'patch', `/roles/${made.body.data.id}`, { name: 'DUMMY Collector', ticks, sees_all: true });
    expect((await save(['collection.see', 'expenses.see'])).status).toBe(200);
    expect((await call(s, 'get', '/expenses?month=2027-01')).status).toBe(200);
    expect((await save(['collection.see'])).status).toBe(200);
    expect((await call(s, 'get', '/expenses?month=2027-01')).status).toBe(403);
    const [log] = await ownerQuery(h, "SELECT before_data, after_data FROM audit_logs WHERE action = 'role.update' AND entity_id = $1 ORDER BY id LIMIT 1", [made.body.data.id]);
    expect([log.before_data.ticks, log.after_data.ticks]).toEqual([['collection.see'], ['expenses.see', 'collection.see'].sort((a, b) => TICK_KEYS.indexOf(a) - TICK_KEYS.indexOf(b))]);

    // In use: it cannot be removed. Once nobody has it, it can, and nobody can be given it again.
    expect((await call(admin, 'delete', `/roles/${made.body.data.id}`)).body.code).toBe('role_in_use');
    expect((await call(admin, 'patch', `/users/${s.userId}`, { role_ids: [await roleId('CREDIT_MANAGER')] })).status).toBe(200);
    expect((await call(s, 'get', '/customers')).status).toBe(200);
    expect((await call(admin, 'delete', `/roles/${made.body.data.id}`)).status).toBe(200);
    expect((await call(admin, 'patch', `/users/${s.userId}`, { role_ids: [made.body.data.id] })).status).toBe(422);
    // The name is free again.
    expect((await call(admin, 'post', '/roles', { name: 'DUMMY Collector', ticks: ['collection.see'], sees_all: true })).status).toBe(201);
    expect((await call(admin, 'post', '/roles', { name: 'dummy collector', ticks: ['collection.see'], sees_all: true })).body.code).toBe('role_name_in_use');
  });

  it('a tick brings the ones it cannot work without', async () => {
    const r = await call(admin, 'post', '/roles', { name: 'DUMMY Payer', ticks: ['disbursement.pay'], sees_all: true });
    const role = ((await call(admin, 'get', '/roles')).body.data as { id: string; ticks: string[] }[]).find((x) => x.id === r.body.data.id)!;
    expect(role.ticks).toEqual(['disbursement.see', 'disbursement.edit', 'disbursement.pay']);
    for (const bad of [{ name: 'x', ticks: ['nothing.here'], sees_all: true }, { name: '', ticks: ['collection.see'], sees_all: true }, { name: 'DUMMY None', ticks: [], sees_all: true }]) expect((await call(admin, 'post', '/roles', bad)).status).toBe(422);
  });

  it('even with both ticks nobody confirms a payment they recorded, or decides their own reversal', async () => {
    const all = await call(admin, 'post', '/roles', { name: 'DUMMY Everything', ticks: [...TICK_KEYS], sees_all: true });
    const s = await person('DUMMY Does Everything', '9820000012', all.body.data.id);
    const loan = (await activeIndividualLoan(h, { admin, agentA }, { name: 'DUMMY Self Check', amount: '10000.00', weeks: 10, disbursedAt: new Date(Date.now() - 8 * 86_400_000).toISOString(), prefix: 'UR' })).loan;
    const pay = await call(s, 'post', '/collections', { client_uuid: randomUUID(), loan_id: loan.id, amount: '100.00', payment_mode: 'upi', transaction_reference: 'DUMMY-UR-1', collected_at: new Date().toISOString() });
    expect(pay.status, pay.text).toBe(201);
    expect((await call(s, 'post', `/collections/${pay.body.data.payment_id}/confirm`, { decision: 'posted' })).status).toBe(403);
    expect((await call(admin, 'post', `/collections/${pay.body.data.payment_id}/confirm`, { decision: 'posted' })).status).toBe(200);
    const ask = await call(s, 'post', `/collections/${pay.body.data.payment_id}/reversal-requests`, { reason: 'DUMMY wrong amount' });
    expect(ask.status, ask.text).toBeLessThan(300);
    const own = await s.agent.post('/api/v1/auth/reauth').set('X-CSRF-Token', s.csrf).send({ password: DEMO_PASSWORD });
    expect(own.status, own.text).toBe(200);
    const decide = await call(s, 'post', `/reversal-requests/${ask.body.data.id}/decide`, { decision: 'approved' });
    expect(decide.status, decide.text).toBe(403);
  });

  it('nobody changes their own role, and the last Admin stays', async () => {
    const credit = await roleId('CREDIT_MANAGER');
    expect((await call(admin, 'patch', `/users/${admin.userId}`, { role_ids: [credit] })).body.code).toBe('self_role_change');
    expect((await call(admin, 'post', `/users/${admin.userId}/deactivate`, { reason: 'DUMMY' })).status).toBe(403);
  });
});

describe('stop login', () => {
  it('asks who takes over, moves the open work, signs the person out and keeps the past', async () => {
    const [before] = await ownerQuery(h, 'SELECT count(*)::int AS n FROM agent_assignments WHERE agent_id = $1 AND effective_to IS NULL', [agentA.userId]);
    const page = (await call(admin, 'get', `/users/${agentA.userId}`)).body.data;
    expect(page.given.assignments).toBe(before.n);
    const ask = await call(admin, 'post', `/users/${agentA.userId}/deactivate`, { reason: 'DUMMY left' });
    expect([ask.status, ask.body.code]).toEqual([409, 'work_to_hand_over']);
    for (const wrong of [agentA.userId, admin.userId, randomUUID()]) expect((await call(admin, 'post', `/users/${agentA.userId}/deactivate`, { reason: 'DUMMY left', take_over_id: wrong })).status, wrong).toBe(422);
    expect((await call(agentB, 'get', `/customers/${h.ids.customers.direct}`)).status).toBe(404);
    const done = await call(admin, 'post', `/users/${agentA.userId}/deactivate`, { reason: 'DUMMY left', take_over_id: agentB.userId });
    expect(done.status, done.text).toBe(200);
    expect((await call(agentA, 'get', '/auth/session')).status).toBe(401);
    expect((await login(h, DEMO.agentA.phone)).status).toBeGreaterThanOrEqual(400);
    expect((await call(agentB, 'get', `/customers/${h.ids.customers.direct}`)).status).toBe(200);
    // The closed rows of the first person stay as the history.
    expect((await ownerQuery(h, 'SELECT count(*)::int AS n FROM agent_assignments WHERE agent_id = $1', [agentA.userId]))[0]!.n).toBe(before.n);
    // A new login code opens the login again.
    const code = await call(admin, 'post', `/users/${agentA.userId}/login-code`);
    expect([code.status, code.body.data?.status], code.text).toEqual([200, 'invited']);
  });
});

describe('own details (Profile)', () => {
  it('a person changes their own name, address and photo, not their role, mobile, staff code or joining date', async () => {
    const m = await officeSession(h, 'manager');
    const photo = await cleanFile(h, m.userId, 'photo');
    const ok = await call(m, 'patch', '/users/me', { full_name: 'DUMMY Manager Renamed', address: 'DUMMY 1, Gandhi Street', emergency_contact_name: 'DUMMY Spouse', emergency_contact_phone: '9820000099', photo_file_id: photo });
    expect(ok.status, ok.text).toBe(200);
    expect((await call(m, 'get', '/users/me')).body.data).toMatchObject({ full_name: 'DUMMY Manager Renamed', photo_file_id: photo });
    for (const no of [{ phone: '9820000098' }, { role_ids: [await roleId('ADMIN')] }, { staff_code: 'NWE-1' }, { joining_date: '2020-01-01' }]) expect((await call(m, 'patch', '/users/me', no)).status, JSON.stringify(no)).toBe(422);
    // Somebody else's upload cannot be put in.
    expect((await call(m, 'patch', '/users/me', { photo_file_id: await cleanFile(h, admin.userId, 'photo') })).status).toBe(422);
    const [log] = await ownerQuery(h, "SELECT before_data, after_data FROM audit_logs WHERE action = 'user.update' AND entity_id = $1 ORDER BY id DESC LIMIT 1", [m.userId]);
    expect([log.before_data.full_name, log.after_data.full_name]).toEqual([DEMO.manager.name, 'DUMMY Manager Renamed']);
  });
  it('the wider Field Executive of the other tests is still one that sees only its own customers', () => {
    expect(codesOfTicks(FIELD_WITH_SALES, false)).not.toContain('collection.confirm');
  });
});
