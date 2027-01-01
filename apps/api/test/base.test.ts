/** Company details, branches, centers and attendance (docs/NEWWIN_FINAL.md C-09, C-10, C-13, C-15). DUMMY data only. */
import { randomUUID } from 'node:crypto';
import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CompanyService } from '../src/modules/organization/company.service';
import { adminSession, agentSession, officeSession, ownerQuery, startHarness, type Harness, type Session } from './harness';
import { activeIndividualLoan, cleanFile } from './loan-fixtures';

let h: Harness;
let admin: Session;
let manager: Session;
let agentA: Session;
let agentB: Session;
const call = (s: Session, method: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, body?: object) => {
  const r = s.agent[method](`/api/v1${path}`).set({ 'X-CSRF-Token': s.csrf, 'Idempotency-Key': randomUUID() });
  return body ? r.send(body) : r;
};
const istDay = (d = 0) => new Date(Date.now() + 330 * 60_000 + d * 86_400_000).toISOString().slice(0, 10);

beforeAll(async () => {
  h = await startHarness('api_base');
  admin = await adminSession(h);
  manager = await officeSession(h, 'manager');
  agentA = await agentSession(h, 'agentA');
  agentB = await agentSession(h, 'agentB');
}, 120_000);
afterAll(async () => { await h?.close(); });

describe('company details', () => {
  const full = { display_name: 'DUMMY Company', legal_name: 'DUMMY Company Trust', entity_type: 'trust', registered_address: 'DUMMY 1, Test Street, Coimbatore', phone: '0422 1234567', grievance_name: 'DUMMY Officer', grievance_phone: '9820000088' };

  it('only the Admin saves them; old and new stand in the audit log; the papers read them', async () => {
    const before = (await call(manager, 'get', '/company')).body.data;
    expect(before.filled_in_at).toBeNull();
    expect((await call(manager, 'put', '/company', full)).status).toBe(403);
    expect((await call(admin, 'put', '/company', { ...full, legal_name: '' })).status).toBe(422);
    const ok = await call(admin, 'put', '/company', { ...full, tn_mle_registration_no: 'DUMMY-MLE-1', tn_mle_valid_until: istDay(30), receipt_note: 'DUMMY note' });
    expect(ok.status, ok.text).toBe(200);
    const [log] = await ownerQuery(h, "SELECT before_data, after_data FROM audit_logs WHERE action = 'organization.update' ORDER BY id DESC LIMIT 1");
    expect(log.after_data.legal_name).toBe('DUMMY Company Trust');
    expect(log.before_data).toHaveProperty('legal_name');
    expect(await h.built.app.get(CompanyService).forPapers()).toMatchObject({ legal_name: 'DUMMY Company Trust', registration_no: 'DUMMY-MLE-1', grievance_contact: 'DUMMY Officer, 9820000088', receipt_note: 'DUMMY note' });
    // A licence that ends within 60 days is a reminder for the Admin only.
    expect((await call(admin, 'get', '/company')).body.data.reminders).toEqual([{ name: 'Tamil Nadu money-lending licence', valid_until: istDay(30), days_left: 30 }]);
    expect((await call(manager, 'get', '/company')).body.data.reminders).toEqual([]);
  });

  it('takes only pictures the Admin uploaded; the QR opens for everyone, a licence only for the Admin', async () => {
    const foreign = await cleanFile(h, manager.userId, 'general');
    expect((await call(admin, 'put', '/company', { ...full, payment_qr_file_id: foreign })).status).toBe(422);
    const [qr, paper] = [await cleanFile(h, h.ids.adminId, 'general'), await cleanFile(h, h.ids.adminId, 'general', 'application/pdf')];
    expect((await call(admin, 'put', '/company', { ...full, payment_qr_file_id: paper })).status).toBe(422);
    expect((await call(admin, 'put', '/company', { ...full, payment_qr_file_id: qr, rbi_file_id: paper })).status).toBe(200);
    const link = (s: Session, f: string) => call(s, 'post', `/files/${f}/view-link`, { purpose: 'DUMMY test' });
    expect((await link(agentA, qr)).status).toBe(200);
    expect((await link(agentA, paper)).status).toBe(404);
    expect((await link(admin, paper)).status).toBe(200);
  });
});

describe('branches', () => {
  it('names and codes are used once; the list counts; closing waits for running loans', async () => {
    const made = await call(admin, 'post', '/branches', { code: 'avn', name: 'DUMMY Avinashi' });
    expect([made.status, made.body.data?.code], made.text).toEqual([201, 'AVN']);
    expect((await call(admin, 'post', '/branches', { code: 'AVN', name: 'DUMMY Other' })).body.code).toBe('code_in_use');
    expect((await call(admin, 'post', '/branches', { code: 'AV2', name: 'dummy avinashi' })).body.code).toBe('branch_name_in_use');
    const list = (await call(admin, 'get', '/branches')).body.data as { id: string; centers: number; customers: number }[];
    const b1 = list.find((b) => b.id === h.ids.branch1)!;
    expect(b1.centers).toBeGreaterThan(0);
    expect(b1.customers).toBeGreaterThan(0);
    expect((await call(admin, 'patch', `/branches/${made.body.data.id}`, { status: 'inactive' })).status).toBe(200);
    expect((await call(admin, 'delete', `/branches/${made.body.data.id}`)).status).toBe(404);
    const inside = (await call(admin, 'get', `/branches/${h.ids.branch1}/centers`)).body.data as { name: string; groups: unknown[] }[];
    expect(inside).toHaveLength(b1.centers);
    expect((await call(manager, 'get', `/branches/${h.ids.branch1}/centers`)).status).toBe(403);
  });
});

describe('centers', () => {
  it('a new center gets the next number, its meeting day from the date, and its place with who pinned it', async () => {
    const r = await call(manager, 'post', '/centers', { branch_id: h.ids.branch1, name: 'DUMMY Lake Center', first_meeting_on: '2027-01-06', meeting_time: '10:30', agent_id: agentA.userId, location: { latitude: 11.0168, longitude: 76.9558, accuracy_m: 12, address: 'DUMMY near the lake' } });
    expect(r.status, r.text).toBe(201);
    expect(r.body.data.code).toMatch(/^CEN-\d{4}$/);
    const c = (await call(manager, 'get', `/centers/${r.body.data.id}`)).body.data;
    expect([c.meeting_weekday, c.latitude, c.location_by_name, c.executives.map((e: { id: string }) => e.id)]).toEqual([3, '11.016800', c.location_by_name, [agentA.userId]]);
    expect(c.location_by_name).toBeTruthy();
    expect((await call(manager, 'post', '/centers', { branch_id: h.ids.branch1, name: 'dummy lake center' })).body.code).toBe('center_name_in_use');
    // Moving the pin keeps the old one in the log.
    expect((await call(manager, 'patch', `/centers/${r.body.data.id}`, { location: null })).status).toBe(200);
    const [log] = await ownerQuery(h, "SELECT before_data FROM audit_logs WHERE action = 'center.update' AND entity_id = $1 ORDER BY id DESC LIMIT 1", [r.body.data.id]);
    expect(log.before_data.location.latitude).toBe('11.016800');
    // The Admin sees centers and does not make them in Sales (K3).
    expect((await call(agentB, 'get', `/centers/${r.body.data.id}`)).status).toBe(404);
  });

  it('changing the Field Executive moves the whole center to them; who collected before stays', async () => {
    const { loan } = await activeIndividualLoan(h, { admin, agentA }, { name: 'DUMMY Moves', amount: '10000.00', weeks: 10, disbursedAt: new Date(Date.now() - 8 * 86_400_000).toISOString(), prefix: 'CT' });
    const [{ customer_id: customer }] = await ownerQuery(h, 'SELECT customer_id FROM loans WHERE id = $1', [loan.id]);
    const paid = await call(agentA, 'post', '/collections', { client_uuid: randomUUID(), loan_id: loan.id, amount: '100.00', payment_mode: 'cash', collected_at: new Date().toISOString() });
    expect(paid.status, paid.text).toBe(201);
    expect((await call(agentB, 'get', `/customers/${customer}`)).status).toBe(404);
    const moved = await call(manager, 'patch', `/centers/${h.ids.center1}`, { agent_id: agentB.userId });
    expect(moved.status, moved.text).toBe(200);
    expect((await call(agentB, 'get', `/customers/${customer}`)).status).toBe(200);
    expect((await call(agentA, 'get', `/customers/${customer}`)).status).toBe(404);
    expect((await call(agentB, 'get', `/loans/${loan.id}`)).status).toBe(200);
    expect((await call(agentA, 'get', `/loans/${loan.id}`)).status).toBe(404);
    expect((await ownerQuery(h, 'SELECT count(*)::int AS n FROM agent_assignments WHERE center_id = $1 AND effective_to IS NULL', [h.ids.center1]))[0]!.n).toBe(1);
    expect((await ownerQuery(h, 'SELECT collected_by FROM payments WHERE id = $1', [paid.body.data.payment_id]))[0]!.collected_by).toBe(agentA.userId);
    // Someone who sees only their own customers does not give a center away, and the Admin is no Field Executive.
    expect((await call(agentB, 'patch', `/centers/${h.ids.center1}`, { agent_id: agentA.userId })).status).toBe(403);
    expect((await call(manager, 'patch', `/centers/${h.ids.center1}`, { agent_id: admin.userId })).status).toBe(422);
    // A center or branch with a running loan does not close.
    expect((await call(manager, 'patch', `/centers/${h.ids.center1}`, { status: 'inactive' })).body.code).toBe('center_in_use');
    expect((await call(admin, 'patch', `/branches/${h.ids.branch1}`, { status: 'inactive' })).body.code).toBe('branch_in_use');
  });
});

describe('attendance', () => {
  const today = istDay();

  it('check in and check out once a day, with or without a place, at the time of the server', async () => {
    expect((await call(agentA, 'post', '/attendance/check-out', {})).body.code).toBe('not_checked_in');
    const t0 = Date.now();
    const both = await Promise.all([0, 1].map(() => call(agentA, 'post', '/attendance/check-in', { place: { latitude: 11.0168, longitude: 76.9558, accuracy_m: 9.5 } })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    const at = new Date(both.find((r) => r.status === 200)!.body.data.check_in_at).getTime();
    expect(Math.abs(at - t0)).toBeLessThan(10_000);
    expect((await call(agentA, 'post', '/attendance/check-in', { check_in_at: '2020-01-01' })).status).toBe(422);
    expect((await call(agentA, 'post', '/attendance/check-out', {})).status).toBe(200);
    expect((await call(agentA, 'post', '/attendance/check-out', {})).body.code).toBe('already_checked_out');
    expect((await call(manager, 'post', '/attendance/check-in', {})).status).toBe(200);
    expect((await call(admin, 'post', '/attendance/check-in', {})).status).toBe(403);
  });

  it('each sees their own month; the Admin sees all, who is in, and the Excel file', async () => {
    const own = (await call(agentA, 'get', '/attendance')).body.data;
    expect(own.people.map((p: { id: string }) => p.id)).toEqual([agentA.userId]);
    expect((await call(agentA, 'get', `/attendance?user_id=${manager.userId}`)).status).toBe(404);
    const all = (await call(admin, 'get', '/attendance')).body.data;
    expect(all.people.map((p: { id: string }) => p.id)).toEqual(expect.arrayContaining([agentA.userId, agentB.userId, manager.userId]));
    expect(all.people.map((p: { id: string }) => p.id)).not.toContain(admin.userId);
    // Without office times only the times show.
    expect(all.rules_set).toBe(false);
    expect(all.people.every((p: { totals: { absent: number; late: number } }) => p.totals.absent === 0 && p.totals.late === 0)).toBe(true);
    const now = (await call(admin, 'get', '/attendance/today')).body.data;
    expect(now.in).toBe(2);
    expect(now.in + now.not_in + now.on_leave).toBe(now.people.length);
    const x = await admin.agent.get('/api/v1/attendance/export').buffer().parse((res, cb) => { const b: Buffer[] = []; res.on('data', (c: Buffer) => b.push(c)); res.on('end', () => cb(null, Buffer.concat(b))); });
    expect(x.status).toBe(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(x.body);
    expect(wb.worksheets.map((s) => s.name)).toEqual([`Attendance ${today.slice(0, 7)}`, 'Times']);
    expect(wb.worksheets[0]!.rowCount).toBe(all.people.length + 1);
  });

  it('the Admin corrects a day with a reason, sets the office times and the holidays', async () => {
    const day = istDay(-1);
    const fix = await call(admin, 'put', `/attendance/${agentA.userId}/${day}`, { marked_as: null, check_in: '09:30', check_out: '17:30', reason: 'DUMMY phone was off' });
    expect(fix.status, fix.text).toBe(200);
    expect((await call(admin, 'put', `/attendance/${agentA.userId}/${day}`, { marked_as: 'leave', check_in: '09:30', check_out: '17:30', reason: '' })).status).toBe(422);
    expect((await call(admin, 'put', `/attendance/${agentA.userId}/${istDay(1)}`, { marked_as: 'leave', check_in: null, check_out: null, reason: 'DUMMY' })).status).toBe(422);
    expect((await call(admin, 'put', `/attendance/${admin.userId}/${day}`, { marked_as: 'leave', check_in: null, check_out: null, reason: 'DUMMY' })).status).toBe(404);
    const [log] = await ownerQuery(h, "SELECT after_data, reason FROM audit_logs WHERE action = 'attendance.correct' AND entity_id = $1", [agentA.userId]);
    expect([log.after_data.check_in, log.reason]).toEqual(['09:30', 'DUMMY phone was off']);

    const rules = { office_start: '09:30', late_minutes: 15, full_day_hours: 8, half_day_hours: 4, weekly_off: [0] };
    expect((await call(admin, 'put', '/attendance/rules', rules)).status).toBe(200);
    if (day.slice(0, 7) === today.slice(0, 7)) {
      const [me] = (await call(agentA, 'get', '/attendance')).body.data.people;
      expect(me.days.find((d: { date: string }) => d.date === day)).toMatchObject({ status: 'present', late: false, minutes: 480 });
    }
    const added = await call(admin, 'post', '/attendance/holidays', { holiday_date: istDay(3), name: 'DUMMY Festival' });
    expect(added.status, added.text).toBe(201);
    expect((await call(admin, 'post', '/attendance/holidays', { holiday_date: istDay(3), name: 'DUMMY Again' })).body.code).toBe('holiday_exists');
    expect((await call(admin, 'delete', `/attendance/holidays/${added.body.data.id}`)).status).toBe(200);
  });

  it('a missing check in stops nobody from working', async () => {
    expect((await call(agentB, 'get', '/attendance/me')).body.data.check_in_at).toBeNull();
    expect((await call(agentB, 'get', '/collections')).status).toBe(200);
  });
});
