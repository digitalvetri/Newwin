/** C-01 and C-03: the dashboard's rows add up, equal the reports, and each tab equals its page. DUMMY data only. */
import { randomUUID } from 'node:crypto';
import { addMoney } from '@newwin/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminSession, agentSession, DEMO, officeSession, ownerQuery, startHarness, type Harness, type Session } from './harness';
import { activeGroupLoans, activeIndividualLoan, reauth, type ActiveLoan } from './loan-fixtures';

const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const COLUMNS = ['collection', 'collected', 'savings_collection', 'savings_collected', 'overall'] as const;

let h: Harness;
let s: Record<'admin' | 'admin2' | 'manager' | 'credit' | 'agentA', Session>;
let loans: ActiveLoan[];

const get = async (who: Session, path: string) => {
  const r = await who.agent.get(`/api/v1${path}`);
  expect(r.status, `${path} ${r.text}`).toBe(200);
  return r.body;
};
const send = (who: Session, path: string, body: object) => who.agent.post(`/api/v1${path}`).set({ 'X-CSRF-Token': who.csrf, 'Idempotency-Key': randomUUID() }).send(body);
const pay = async (who: Session, loan_id: string, amount: string, more: object = {}) => {
  const r = await send(who, '/collections', { client_uuid: randomUUID(), loan_id, amount, payment_mode: 'cash', collected_at: new Date().toISOString(), ...more });
  expect(r.status, r.text).toBe(201);
  return r.body.data.payment_id as string;
};
const summary = async (who = s.admin, q = '') => (await get(who, `/dashboard/summary${q}`)).data;

beforeAll(async () => {
  h = await startHarness('api_dashboard');
  s = { admin: await adminSession(h), admin2: await adminSession(h, DEMO.admin2.phone), manager: await officeSession(h, 'manager'), credit: await officeSession(h, 'credit'), agentA: await agentSession(h, 'agentA') };
  // The second instalment falls due today, the first one a week ago.
  loans = (await activeGroupLoans(h, s, { names: ['A', 'B', 'C', 'D', 'E'].map((n) => `DUMMY Board ${n}`), amount: '10000.00', weeks: 10, disbursedAt: `${addDays(today, -14)}T10:00:00+05:30`, groupName: 'DUMMY Board Group', prefix: 'DB' })).loans;
  await activeIndividualLoan(h, s, { name: 'DUMMY Board Waiting', amount: '5000.00', weeks: 10, disbursedAt: new Date().toISOString(), prefix: 'DW', payLater: true });
  await pay(s.credit, loans[0]!.id, '1500.00');
  await pay(s.agentA, loans[1]!.id, '1023.00');
  await pay(s.credit, loans[2]!.id, '2146.00');
}, 300_000);
afterAll(async () => { await h?.close(); });

describe('C-01: the rows', () => {
  it('seven days from Sunday add up to the week in every column, and the fifth box is the second plus the fourth', async () => {
    const d = await summary();
    expect(d.week.days).toHaveLength(7);
    expect([new Date(`${d.week.from}T00:00:00Z`).getUTCDay(), addDays(d.week.from, 6)]).toEqual([0, d.week.to]);
    for (const c of COLUMNS) expect(addMoney(d.week.days.map((x: Record<string, string>) => x[c])), c).toBe(d.week.total[c]);
    for (const f of [d.day, d.week.total, ...d.week.days]) expect(f.overall).toBe(addMoney([f.collected, f.savings_collected]));
    expect(d.week.days.find((x: { date: string }) => x.date === today)).toEqual(d.day);
    expect(Number(d.day.collected)).toBeGreaterThan(0);
    expect(Number(d.day.savings_collected)).toBeGreaterThan(0);
  });

  it('equals the Daily Collection report for today and for the week', async () => {
    const d = await summary();
    for (const [name, from, to, f] of [['today', today, today, d.day], ['week', d.week.from, d.week.to, d.week.total]] as const) {
      const t = (await get(s.admin, `/reports/daily_collection?from=${from}&to=${to}`)).data.totals;
      console.log(`[gate] ${name}: due ${f.collection} = ${t.due_on_date}; collected ${f.collected} = ${t.net_collected}`);
      expect(t.net_collected, name).toBe(f.collected);
      if (name === 'today') expect(t.due_on_date).toBe(f.collection);
    }
  });

  it('keeps "Not collected" and "Overdue accounts" apart, each with its people', async () => {
    const d = await summary();
    // The last 100 of C went to savings. A paid 1,500: last week in full and 477 of today. B and nobody else paid last week only. C paid both. D and E paid nothing.
    expect(d.left.not_collected).toEqual({ amount: addMoney(['546.00', '1023.00', '1023.00', '1023.00']), people: 4 });
    expect(d.left.overdue).toEqual({ amount: '2046.00', people: 2 });
    expect(d.left.principal_outstanding).toBe((await get(s.admin, '/reports/active_loan')).data.totals.principal_outstanding);
  });

  it('a reversal changes today and the week together; a UPI payment counts only after it is confirmed', async () => {
    const before = await summary();
    const upi = await pay(s.agentA, loans[3]!.id, '100.00', { payment_mode: 'upi', transaction_reference: 'DUMMY-BOARD-1' });
    expect((await summary()).day).toEqual(before.day);
    expect((await get(s.credit, '/dashboard/work')).data.other).toContainEqual({ key: 'payments_to_confirm', count: 1 });
    expect((await send(s.credit, `/collections/${upi}/confirm`, { decision: 'posted' })).status).toBe(200);
    const after = await summary();
    expect(after.day.collected).toBe(addMoney([before.day.collected, '100.00']));
    expect(after.week.total.collected).toBe(addMoney([before.week.total.collected, '100.00']));

    const asked = await send(s.credit, `/collections/${upi}/reversal-requests`, { reason: 'DUMMY: wrong person' });
    expect(asked.status, asked.text).toBe(201);
    await reauth(s.admin2);
    const ok = await send(s.admin2, `/reversal-requests/${asked.body.data.id}/decide`, { decision: 'approved' });
    expect(ok.status, ok.text).toBe(200);
    const undone = await summary();
    expect([undone.day, undone.week, undone.left]).toEqual([before.day, before.week, before.left]);
  });

  it('holds one branch when a branch is chosen, and the branches add up to all of them', async () => {
    const all = await summary();
    const parts = await Promise.all((await ownerQuery(h, 'SELECT id FROM branches')).map((b) => summary(s.admin, `?branch_id=${b.id}`)));
    for (const c of COLUMNS) expect(addMoney(parts.map((x) => x.week.total[c])), c).toBe(all.week.total[c]);
    expect(addMoney(parts.map((x) => x.left.overdue.amount))).toBe(all.left.overdue.amount);
  });
});

describe('C-03: the work', () => {
  it('each tab number is the number of rows on its "View all" page, for all branches and for one', async () => {
    const PAGES: Record<string, [string, (r: { data: { status?: string }[]; counts?: Record<string, number> }) => number]> = {
      approvals: ['/approvals/queue?limit=100', (r) => r.data.length],
      verification: ['/walk-ins?limit=100', (r) => r.data.filter((x) => x.status !== 'converted').length],
      to_disburse: ['/disbursements/desk?tab=to_pay&limit=100', (r) => r.counts!.to_pay!],
      overdue: ['/collections/desk/overdue?limit=300', (r) => r.data.length],
      not_collected: ['/collections/desk/unpaid?limit=300', (r) => r.data.length],
    };
    for (const who of ['admin', 'manager', 'credit', 'agentA'] as const) for (const q of ['', `branch_id=${h.ids.branch1}`]) {
      const w = (await get(s[who], `/dashboard/work?${q}`)).data;
      const seen: Record<string, number> = {};
      for (const [tab, [path, count]] of Object.entries(PAGES)) if (w.tabs[tab]) {
        seen[tab] = count(await get(s[who], `${path}&${q}`));
        expect(w.tabs[tab].count, `${who} ${tab} ${q}`).toBe(seen[tab]);
        expect(w.tabs[tab].rows).toHaveLength(Math.min(5, seen[tab]!));
      }
      console.log(`[gate] ${who} ${q ? 'one branch' : 'all branches'}: ${JSON.stringify(seen)}`);
      const d = await summary(s[who], q && `?${q}`);
      expect([w.tabs.not_collected.count, w.tabs.overdue.count], who).toEqual([d.left.not_collected.people, d.left.overdue.people]);
      // A cancelled payment stays on the page with a line through it; the number on the page's tab leaves it out too.
      if (w.collected) expect(w.collected.count, who).toBe((await get(s[who], `/collections/desk/collected?limit=300&${q}`)).data.filter((p: { status: string }) => p.status !== 'reversed').length);
    }
  });

  it('puts the longest delay first, and shows only what a role may use', async () => {
    const w = (await get(s.admin, '/dashboard/work')).data;
    const late = w.tabs.overdue.rows.map((r: { days_late: number }) => r.days_late);
    expect(late).toEqual([...late].sort((a: number, b: number) => b - a));
    expect(w.tabs.overdue.rows[0].primary_mobile).toMatch(/^\d{10}$/);
    expect((await get(s.credit, '/dashboard/work')).data.tabs.approvals).toBeNull();
    expect((await get(s.manager, '/dashboard/work')).data.tabs.to_disburse).toBeNull();
  });

  it('says the days late in the customer page and on the loan card too (C-28)', async () => {
    const [l] = await ownerQuery(h, 'SELECT customer_id FROM loans WHERE id = $1', [loans[3]!.id]);
    expect((await get(s.credit, `/customers/${l!.customer_id}/history`)).data.loans[0].days_late).toBe(7);
    expect((await get(s.credit, `/loans/${loans[3]!.id}/card`)).data.days_late).toBe(7);
    expect((await get(s.credit, `/loans/${loans[0]!.id}/card`)).data.days_late).toBe(0);
  });

  it('shows the Admin a line when the check of last night found a difference, and nothing when it did not', async () => {
    const run = async (n: number) => (await ownerQuery(h, "INSERT INTO reconciliation_runs (run_date, checks, loans_checked, finding_count, started_at, finished_at, triggered_by) VALUES ($1, '{ledger_principal}', 5, $2, clock_timestamp(), clock_timestamp(), 'schedule') RETURNING id", [today, n]))[0]!.id;
    await ownerQuery(h, "INSERT INTO reconciliation_findings (run_id, check_code, loan_id, detail, expected, actual) VALUES ($1, 'ledger_principal', $2, 'DUMMY difference', '10.00', '9.00')", [await run(1), loans[0]!.id]);
    const line = async (who: Session) => (await get(who, '/dashboard/work')).data.differences;
    expect(await line(s.admin)).toMatchObject([{ loan_id: loans[0]!.id, detail: 'DUMMY difference', expected: '10.00', actual: '9.00' }]);
    expect(await line(s.credit)).toBeNull();
    await run(0);
    expect(await line(s.admin)).toEqual([]);
  });
});
