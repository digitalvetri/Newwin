/**
 * NEWWIN_FINAL C-31: salary, advances and pay slips. DUMMY people and amounts. November 2026 has 30
 * days, five Sundays (weekly off) and one holiday; the net pay is compared with a calculation by hand.
 */
import { execFileSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { countDays, withPaidDays, workOut } from '../src/modules/salary/salary.rules';
import type { AttendanceDay } from '../src/modules/attendance/attendance.service';
import { adminSession, agentSession, officeSession, ownerQuery, startHarness, startPdfService, type Harness, type Session } from './harness';

let h: Harness;
let pdf: Awaited<ReturnType<typeof startPdfService>>;
let [admin, credit, manager, agentA, agentB]: Session[] = [];
const MONTH = '2026-11';
const send = (s: Session, method: 'post' | 'put', path: string, body: object = {}) => s.agent[method](`/api/v1${path}`).set('X-CSRF-Token', s.csrf).send(body);
const get = (s: Session, path: string) => s.agent.get(`/api/v1${path}`);
const RATE = { from_month: MONTH, monthly_salary: '18,250', allowances: '1000', deductions: '250', pf: null, esi: null, professional_tax: null, leave_paid: false };
const month = async (m = MONTH) => (await get(admin!, `/salary?month=${m}`)).body.data;
const line = async (userId: string, m = MONTH) => (await month(m)).lines.find((l: { user_id: string }) => l.user_id === userId);
const pay = async (m: string, over: object = {}) => send(admin!, 'post', `/salary/months/${m}/pay`, { paid_on: '2026-12-02', mode: 'bank', branch_id: h.ids.branch1, net_total: (await month(m)).totals.net_pay, ...over });

/** Present from 09:30 to 18:00 on each working day, except the days given. */
async function worked(userId: string, m: string, except: Record<string, string | null> = {}) {
  await ownerQuery(h, `INSERT INTO attendance_days (user_id, work_date, check_in_at, check_out_at)
    SELECT $1, d::date, d + interval '4 hours', d + interval '12 hours 30 minutes' FROM generate_series($2::timestamp AT TIME ZONE 'UTC', ($2::timestamp + interval '1 month - 1 day') AT TIME ZONE 'UTC', interval '1 day') d
     WHERE extract(dow FROM (d AT TIME ZONE 'UTC')) <> 0 AND (d AT TIME ZONE 'UTC')::date::text <> ALL($3::text[])`, [userId, `${m}-01`, [...Object.keys(except), '2026-11-09']]);
  for (const [day, mark] of Object.entries(except)) if (mark) await ownerQuery(h, "INSERT INTO attendance_days (user_id, work_date, marked_as, corrected_by, corrected_at, correction_reason) VALUES ($1,$2,$3,$4,now(),'DUMMY')", [userId, day, mark, h.ids.adminId]);
}

beforeAll(async () => {
  pdf = await startPdfService();
  h = await startHarness('api_salary', { pdf: { url: pdf.url, timeoutMs: 30000 } });
  [admin, credit, manager, agentA, agentB] = [await adminSession(h), await officeSession(h, 'credit'), await officeSession(h, 'manager'), await agentSession(h, 'agentA'), await agentSession(h, 'agentB')];
  await ownerQuery(h, "UPDATE users SET joining_date = '2026-01-01'");
  await ownerQuery(h, "INSERT INTO attendance_rules (valid_from, office_start, late_minutes, full_day_hours, half_day_hours, weekly_off, set_by) VALUES ('2026-10-01','09:30',15,8,4,'{0}',$1)", [h.ids.adminId]);
  await ownerQuery(h, "INSERT INTO holidays (holiday_date, name) VALUES ('2026-11-09','DUMMY Festival')");
  await worked(h.ids.agentA, MONTH, { '2026-11-12': null, '2026-11-17': 'half_day' });
  await worked(h.ids.agentB, MONTH, { '2026-11-03': 'leave' });
}, 180_000);
afterAll(async () => { await h?.close(); await pdf?.close(); });

describe('the figures', () => {
  const rate = { monthly_salary: '10000.00', allowances: '0', deductions: '0', pf: null, esi: null, professional_tax: null };
  const of = (paidDays: number, daysInMonth: number, over: object = {}) => workOut({ ...rate, ...over }, { paidDays, daysInMonth, correction: '0', advanceOpen: '0', advance: null });
  it('rounds the salary to a whole rupee, half up', () => {
    expect(of(31, 31).salary).toBe('10000.00');
    expect(of(1, 31).salary).toBe('323.00'); // 322.58
    expect(of(2, 3).salary).toBe('6667.00');
    expect(of(0.5, 30, { monthly_salary: '18030.00' }).salary).toBe('301.00'); // 300.50
    expect(of(0, 28).net_pay).toBe('0.00');
  });
  it('takes back only as much advance as the pay allows, and says when more is taken off than earned', () => {
    expect(workOut({ ...rate, pf: '500.00' }, { paidDays: 3, daysInMonth: 30, correction: '-100', advanceOpen: '5000.00', advance: null })).toMatchObject({ salary: '1000.00', advance: '400.00', net_pay: '0.00', below_zero: false });
    expect(workOut(rate, { paidDays: 3, daysInMonth: 30, correction: '-1200', advanceOpen: '50.00', advance: null })).toMatchObject({ advance: '0.00', net_pay: '-200.00', below_zero: true });
  });
  it('counts no day before joining or after leaving, and leaves a missing check out to the Admin', () => {
    const d = (date: string, status: AttendanceDay['status']) => ({ date, status }) as AttendanceDay;
    const days = [d('2026-11-01', 'none'), d('2026-11-02', 'present'), d('2026-11-03', 'check_out_missing'), d('2026-11-04', 'leave'), d('2026-11-05', 'weekly_off')];
    expect(countDays(days, { joined: '2026-11-02', last: null, leavePaid: false })).toEqual({ paid: 2, leave: 1, absent: 0, to_check: ['2026-11-03'] });
    expect(countDays(days, { joined: '2026-11-02', last: '2026-11-04', leavePaid: true })).toEqual({ paid: 2, leave: 1, absent: 0, to_check: ['2026-11-03'] });
    // The Admin's own number: what is left over is absent, so the slip never says 28 of 28 paid and 23 absent.
    const seen = { paid: 5, leave: 2, absent: 20, to_check: ['2026-11-03'] };
    expect(withPaidDays(seen, 28, false)).toEqual({ paid: 28, leave: 0, absent: 0, to_check: [] });
    expect(withPaidDays(seen, 20, false)).toEqual({ paid: 20, leave: 2, absent: 6, to_check: [] });
    expect(withPaidDays(seen, 20, true)).toEqual({ paid: 20, leave: 2, absent: 6, to_check: [] });
  });
});

describe('one month: an absent day, a half day and an advance', () => {
  let slipA: string;
  let slipB: string;
  let advance: string;

  it('the Admin sets the salary and gives an advance; nobody else sees any of it', async () => {
    const r = await send(admin!, 'post', `/salary/people/${h.ids.agentA}/rates`, RATE);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    advance = (await send(admin!, 'post', `/salary/people/${h.ids.agentA}/advances`, { given_on: '2026-11-20', amount: '2000', mode: 'cash', note: 'DUMMY festival' })).body.data.id;
    for (const s of [credit!, manager!, agentA!]) {
      for (const path of [`/salary?month=${MONTH}`, '/salary/people', `/salary/people/${h.ids.agentA}`]) expect((await get(s, path)).status).toBe(403);
      expect((await send(s, 'post', `/salary/people/${h.ids.agentA}/rates`, RATE)).status).toBe(403);
    }
    expect((await send(admin!, 'post', `/salary/people/${h.ids.adminId}/rates`, RATE)).status).toBe(404);
  });

  it('the net pay matches the calculation by hand', async () => {
    // 30 days: 5 Sundays + 1 holiday + 22 full days + half a day = 28.5 paid, 1.5 absent.
    // 18,250 x 28.5 / 30 = 17,337.50 -> 17,338. + 1,000 allowances - 250 - 2,000 advance = 16,088.
    expect(await line(h.ids.agentA)).toMatchObject({ days_in_month: 30, paid_days: 28.5, absent_days: 1.5, leave_days: 0, salary: '17338.00', allowances: '1000.00', deductions: '250.00', advance: '2000.00', net_pay: '16088.00' });
    const m = await month();
    expect(m.no_salary.map((x: { user_id: string }) => x.user_id)).toContain(h.ids.agentB);
    expect(m.totals).toMatchObject({ net_pay: '16088.00', advance: '2000.00', expense: '18088.00' });
  });

  it('PF, ESI and professional tax are off until the Admin switches one on; an old salary is kept', async () => {
    await send(admin!, 'post', `/salary/people/${h.ids.agentB}/rates`, { ...RATE, monthly_salary: '15000', allowances: '0', deductions: '0' });
    expect(await line(h.ids.agentB)).toMatchObject({ paid_days: 29, leave_days: 1, absent_days: 0, salary: '14500.00', pf: '0.00', esi: '0.00', professional_tax: '0.00', net_pay: '14500.00' });
    await send(admin!, 'post', `/salary/people/${h.ids.agentB}/rates`, { ...RATE, monthly_salary: '15000', allowances: '0', deductions: '0', pf: '1800', professional_tax: '208.50', leave_paid: true });
    expect(await line(h.ids.agentB)).toMatchObject({ paid_days: 30, salary: '15000.00', pf: '1800.00', esi: '0.00', professional_tax: '208.50', net_pay: '12991.50' });
    expect((await get(admin!, `/salary/people/${h.ids.agentB}`)).body.data.rates).toHaveLength(2);
  });

  it('paid days and the advance change only with a reason, and bad values are refused', async () => {
    const put = (b: object) => send(admin!, 'put', `/salary/months/${MONTH}/people/${h.ids.agentA}`, { paid_days: null, advance: null, correction: '0', reason: 'DUMMY reason', ...b });
    expect((await put({ reason: '' })).status).toBe(422);
    expect((await put({ paid_days: 31 })).body.errors[0].field).toBe('paid_days');
    expect((await put({ paid_days: 28.3 })).status).toBe(422);
    expect((await put({ advance: '2000.01' })).body.errors[0].field).toBe('advance');
    expect((await put({ paid_days: 30, advance: '500', correction: '-88.50' })).status).toBe(200);
    expect(await line(h.ids.agentA)).toMatchObject({ paid_days: 30, salary: '18250.00', advance: '500.00', correction: '-88.50', net_pay: '18411.50', change_reason: 'DUMMY reason' });
    expect((await put({})).status).toBe(200);
    expect(await line(h.ids.agentA)).toMatchObject({ paid_days: 28.5, net_pay: '16088.00' });
  });

  it('is not paid while a day needs a check, or when the figures changed since the Admin saw them', async () => {
    const seen = (await month()).totals.net_pay;
    await ownerQuery(h, "UPDATE attendance_days SET check_out_at = NULL WHERE user_id = $1 AND work_date = '2026-11-05'", [h.ids.agentA]);
    expect((await line(h.ids.agentA)).open.days_to_check).toEqual(['2026-11-05']);
    const no = await pay(MONTH);
    expect([no.status, no.body.code]).toEqual([409, 'salary_not_ready']);
    // The Admin corrects the day in Attendance; the row follows by itself.
    expect((await send(admin!, 'put', `/attendance/${h.ids.agentA}/2026-11-05`, { marked_as: 'present', check_in: '09:30', check_out: null, reason: 'DUMMY forgot' })).status).toBe(200);
    expect((await line(h.ids.agentA)).net_pay).toBe('16088.00');
    expect((await pay(MONTH, { net_total: '1.00' })).body.code).toBe('salary_changed');
    expect((await pay(MONTH, { paid_on: '2026-10-31' })).body.errors[0].field).toBe('paid_on');
    expect((await month()).totals.net_pay).toBe(seen);
    expect((await ownerQuery(h, 'SELECT count(*)::int n FROM expenses'))[0].n).toBe(0);
  });

  it('marked as paid twice at once: one Salary expense a person, and the month is locked', async () => {
    const both = await Promise.all([pay(MONTH), pay(MONTH)]);
    expect(both.map((r) => r.status).sort(), JSON.stringify(both.map((r) => r.body))).toEqual([200, 409]);
    const e = await ownerQuery(h, "SELECT e.amount, c.name, e.expense_date::text d FROM expenses e JOIN expense_categories c ON c.id = e.category_id ORDER BY e.amount");
    expect(e).toEqual([{ amount: '12991.50', name: 'Salary', d: '2026-12-02' }, { amount: '18088.00', name: 'Salary', d: '2026-12-02' }]);
    const m = await month();
    expect(m.paid).toMatchObject({ paid_on: '2026-12-02', mode: 'bank' });
    slipA = m.lines.find((l: { user_id: string }) => l.user_id === h.ids.agentA).slip_id;
    slipB = m.lines.find((l: { user_id: string }) => l.user_id === h.ids.agentB).slip_id;
    const code = async (r: Promise<{ body: { code?: string } }> | { then: unknown }) => ((await r) as { body: { code?: string } }).body.code;
    expect(await code(send(admin!, 'put', `/salary/months/${MONTH}/people/${h.ids.agentA}`, { paid_days: 30, advance: null, correction: '0', reason: 'DUMMY late' }))).toBe('salary_paid');
    expect(await code(send(admin!, 'put', `/attendance/${h.ids.agentA}/2026-11-12`, { marked_as: 'present', check_in: null, check_out: null, reason: 'DUMMY late' }))).toBe('salary_paid');
    expect((await send(admin!, 'post', `/salary/people/${h.ids.agentA}/rates`, RATE)).body.errors[0].field).toBe('from_month');
    expect(await code(send(admin!, 'post', `/salary/advances/${advance}/cancel`, { reason: 'DUMMY wrong' }))).toBe('salary_paid');
    expect(await code(pay('2026-10'))).toBe('salary_later_paid');
    const row = (await ownerQuery(h, 'SELECT id FROM expenses LIMIT 1'))[0].id;
    expect(await code(send(admin!, 'post', `/expenses/${row}/reverse`, { reason: 'DUMMY wrong' }))).toBe('expense_salary');
  });

  it('in Expenses only the Admin sees what one person earns; the total is the same for all', async () => {
    const all = (await get(admin!, '/expenses?month=2026-12')).body.data;
    expect(all.entries).toHaveLength(2);
    for (const s of [credit!, manager!]) {
      const d = (await get(s, '/expenses?month=2026-12')).body.data;
      expect(d.expenses.total).toBe(all.expenses.total);
      expect(d.entries.map((x: { amount: string }) => x.amount)).toEqual(['31079.50']);
      expect(JSON.stringify(d)).not.toMatch(/Executive|18088|12991/);
    }
  });

  it('each person sees and opens only their own pay slip, also through the API', async () => {
    expect((await get(agentA!, '/salary/slips')).body.data).toEqual([{ id: slipA, month: MONTH, net_pay: '16088.00', paid_on: '2026-12-02' }]);
    expect((await get(credit!, '/salary/slips')).body.data).toEqual([]);
    for (const [s, id] of [[agentA!, slipB], [agentB!, slipA], [credit!, slipA], [manager!, slipA]] as const) expect((await get(s, `/salary/slips/${id}/pdf`)).status).toBe(404);
    for (const s of [agentA!, admin!]) {
      const r = await get(s, `/salary/slips/${slipA}/pdf`).buffer(true).parse((res, cb) => { const c: Buffer[] = []; res.on('data', (x: Buffer) => c.push(x)); res.on('end', () => cb(null, Buffer.concat(c))); });
      expect(r.status).toBe(200);
      const text = execFileSync('pdftotext', ['-layout', '-', '-'], { input: r.body as Buffer }).toString();
      for (const t of ['PAY SLIP', 'November 2026', 'DUMMY Executive A', '28.5', '₹17,338.00', '₹2,000.00', '₹16,088.00', 'Rupees Sixteen Thousand Eighty Eight Only']) expect(text).toContain(t);
      expect(text.split('\f').filter((x) => x.trim())).toHaveLength(1);
    }
  });

  it('a correction goes into the next month, and the advance is taken back once', async () => {
    await worked(h.ids.agentA, '2026-12', {});
    await ownerQuery(h, "DELETE FROM attendance_days WHERE work_date > '2026-12-31'");
    await send(admin!, 'put', `/salary/months/2026-12/people/${h.ids.agentA}`, { paid_days: 31, advance: null, correction: '608', reason: 'DUMMY 12 November was worked' });
    expect(await line(h.ids.agentA, '2026-12')).toMatchObject({ paid_days: 31, salary: '18250.00', correction: '608.00', advance: '0.00', net_pay: '19608.00' });
  });

  it('everything is in the audit log, and nothing can be edited in the database', async () => {
    const seen = (await ownerQuery(h, "SELECT DISTINCT action FROM audit_logs WHERE action LIKE 'salary.%' ORDER BY 1")).map((r) => r.action);
    expect(seen).toEqual(['salary.advance', 'salary.change', 'salary.pay', 'salary.set']);
    for (const t of ['salary_rates', 'salary_advances', 'salary_changes', 'salary_months', 'salary_lines']) {
      await expect(ownerQuery(h, `DELETE FROM ${t}`)).rejects.toThrow(/append-only/);
    }
  });
});
