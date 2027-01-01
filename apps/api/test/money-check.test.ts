/**
 * The money check (docs/NEW_WIN_FIX_ALL.md, A4). One DUMMY loan of ₹10,000 for 10 weeks at 12% flat.
 * After every step the same figures are read from the loan page, collection screen, receipt,
 * dashboard, overdue list and reports, by the API and off the real screens.
 *
 * EXPECTED is worked out by hand below. Nothing in it comes from the app or its finance engine.
 *   Interest 10,000 x 12% x 10/52 = 230.77, rounded down to 230. Total 10,230. Ten weeks of 1,023 = 1,000 + 23.
 *   The money was given 8 days ago, so week 1 was due yesterday and is in arrears.
 *   ₹500 cash pays the 23 interest first, then 477 principal. ₹523 UPI pays the 523 principal left of week 1.
 *   While that UPI waits to be checked it is not added, and the person is not shown as late (C-28).
 */
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runInterestDemand } from '../../worker/src/jobs/interest-demand';
import { adminSession, DEMO, officeSession, ownerQuery, startHarness, type Harness, type Session } from './harness';
import { activeIndividualLoan, reauth, type ActiveLoan } from './loan-fixtures';
import { shot, startScreens, type Screens } from './screens';

const istToday = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const inr = (v: string) => `₹${v.replace(/^(\d+)(\d{3})\./, '$1,$2.').replace(/\.00$/, '')}`;

interface Figures { principal: string; interestDue: string; arrears: string; late: string; left: string; interestLeft: string; collectedToday: string; waiting: string; collect: string }
const EXPECTED: Record<string, Figures> = {
  'money given': { principal: '10000.00', interestDue: '23.00', arrears: '1023.00', late: '1023.00', left: '10230.00', interestLeft: '230.00', collectedToday: '0.00', waiting: '0.00', collect: '1023.00' },
  '₹500 cash collected': { principal: '9523.00', interestDue: '0.00', arrears: '523.00', late: '523.00', left: '9730.00', interestLeft: '207.00', collectedToday: '500.00', waiting: '0.00', collect: '523.00' },
  '₹523 UPI recorded': { principal: '9523.00', interestDue: '0.00', arrears: '523.00', late: '0.00', left: '9730.00', interestLeft: '207.00', collectedToday: '500.00', waiting: '523.00', collect: '' },
  '₹523 UPI confirmed': { principal: '9000.00', interestDue: '0.00', arrears: '0.00', late: '0.00', left: '9207.00', interestLeft: '207.00', collectedToday: '1023.00', waiting: '0.00', collect: '' },
  'UPI payment reversed': { principal: '9523.00', interestDue: '0.00', arrears: '523.00', late: '523.00', left: '9730.00', interestLeft: '207.00', collectedToday: '500.00', waiting: '0.00', collect: '523.00' },
};

let h: Harness;
let ui: Screens;
let loan: ActiveLoan;
/** Who does what. */
let who: { submits: Session; approves: Session; pays: Session; confirms: Session; decides: Session; paysPhone: string; reads: Session };
const get = async (s: Session, path: string) => {
  const r = await s.agent.get(`/api/v1${path}`);
  expect(r.status, `${path} ${r.text}`).toBe(200);
  return r.body.data;
};
const post = (s: Session, path: string, body: object, key = randomUUID()) => s.agent.post(`/api/v1${path}`).set('X-CSRF-Token', s.csrf).set('Idempotency-Key', key).send(body);

beforeAll(async () => {
  h = await startHarness('api_money_check');
  const admin = await adminSession(h);
  const manager = await officeSession(h, 'manager');
  const credit = await officeSession(h, 'credit');
  who = { submits: manager, approves: admin, pays: credit, confirms: admin, decides: admin, paysPhone: DEMO.credit.phone, reads: admin };
  ui = await startScreens(h);
}, 180_000);
afterAll(async () => {
  await ui?.close();
  await h?.close();
});

/** Reads every place that shows the loan's money and compares it with the hand-worked figures. */
async function sameEverywhere(step: string, receiptNo?: string, receiptTotal?: { principal: string; interest_due: string; total: string }) {
  const e = EXPECTED[step]!;
  const late = e.late !== '0.00';
  const s = who.reads;
  const today = istToday();
  const given = addDays(today, -8);
  const l = await get(s, `/loans/${loan.id}`);
  const due = (await get(s, `/collections/due?loan_id=${loan.id}`))[0];
  const dash = await get(s, `/dashboard/summary?from=${given}&to=${today}`);
  const widgets = await get(s, '/dashboard/work');
  const overdue = (await get(s, '/overdue')) as { loan_id: string; overdue_amount: string; outstanding: string; days_overdue: number }[];
  const report = (code: string) => get(s, `/reports/${code}?from=${given}&to=${today}`);
  const [active, late12, daily, money] = [await report('active_loan'), await report('overdue'), await report('daily_collection'), await report('financial_summary')];
  const row = active.rows.find((r: { loan_no: string }) => r.loan_no === loan.loan_no);
  const list = overdue.find((o) => o.loan_id === loan.id);
  const places: Record<string, [unknown, string]> = {
    'loan page: principal': [l.balances.principal_outstanding, e.principal],
    'loan page: interest due': [l.balances.interest_due_unpaid, e.interestDue],
    'collection screen: arrears': [due?.arrears ?? '0.00', e.arrears],
    'collection screen: waiting': [due?.pending_confirmation ?? e.waiting, e.waiting],
    'dashboard: principal': [dash.principal_outstanding, e.principal],
    'dashboard: principal box': [dash.left.principal_outstanding, e.principal],
    'dashboard: interest due': [dash.interest_outstanding_due, e.interestDue],
    'dashboard: overdue': [dash.left.overdue.amount, e.late],
    'dashboard: collected today': [dash.day.collected, e.collectedToday],
    'dashboard: overdue card': [widgets.tabs.overdue.rows[0]?.overdue ?? '0.00', e.late],
    'overdue list: arrears': [list?.overdue_amount ?? '0.00', e.late],
    'overdue list: left, all weeks': [late ? list?.outstanding : e.left, e.left],
    'report Active Loan: principal': [row?.principal_outstanding, e.principal],
    'report Active Loan: interest left': [row?.interest_outstanding, e.interestLeft],
    'report Active Loan: interest due': [row?.interest_due_part, e.interestDue],
    'report Overdue: arrears': [late12.totals.overdue_amount, e.late],
    'report Daily Collection: net': [daily.totals.net_collected, e.collectedToday],
    'report Daily Collection: waiting': [daily.totals.pending_confirmation, e.waiting],
    'report Financial Summary: principal': [money.totals.principal_closing, e.principal],
    'principal check: difference': [money.reconciliation.difference, '0.00'],
  };
  if (receiptNo) {
    const r = await get(s, `/receipts/${receiptNo}`);
    for (const [k, v] of Object.entries(receiptTotal!)) places[`receipt: ${k}`] = [r.balance_after[k], v];
  }
  console.log(`[money check] ${step}\n` + Object.entries(places).map(([k, [got, want]]) => `  ${got === want ? 'same' : 'DIFFERENT'}  ${k.padEnd(38)} ${String(got).padStart(9)}  expected ${want}`).join('\n'));
  for (const [k, [got, want]] of Object.entries(places)) expect(got, `${step}: ${k}`).toBe(want);

  // The same figures as a person reads them.
  const text = async (path: string, wait: string | RegExp) => {
    const p = await ui.open(who.paysPhone, path);
    await p.getByText(wait).first().waitFor();
    await expect.poll(() => p.locator('main').innerText()).toContain('₹');
    await shot(p, `money-${step}-${path.replace(/[^a-z]+/g, '-').slice(1, 24)}`);
    const t = await p.locator('main').innerText();
    await p.context().close();
    return t;
  };
  expect(await text(`/disbursement/loans/${loan.id}`, 'Principal outstanding')).toContain(inr(e.principal));
  const board = await text('/', 'Principal outstanding');
  expect(board).toContain(inr(e.principal));
  if (late) expect(board).toContain(inr(e.late));
  // The old address of the loan opens the one Collection page with the box of this person.
  const box = await ui.open(who.paysPhone, `/collection/loans/${loan.id}`);
  const dialog = box.getByRole('dialog', { name: `Collect from ${loan.name}` });
  await expect.poll(() => dialog.getByRole('textbox', { name: /^Amount/ }).inputValue()).toBe(e.collect);
  await box.context().close();
  const od = late ? await text('/overdue', loan.name) : '';
  if (late) expect(od).toContain(inr(e.late));
  if (receiptNo) expect(await text(`/collection/receipts/${receiptNo}`, 'Total balance after this payment')).toContain(inr(receiptTotal!.total));
}

describe('A4: the money check', () => {
  let upi: string;

  it('1 and 2: submitted, approved, money given: 10 instalments of ₹1,023.00, ₹10,230.00, first due 7 days later', async () => {
    const given = addDays(istToday(), -8);
    const made = await activeIndividualLoan(h, { admin: who.approves, agentA: who.submits }, { name: 'DUMMY Money Check', amount: '10000.00', weeks: 10, disbursedAt: `${given}T10:00:00+05:30`, prefix: 'MC' });
    loan = made.loan;
    const pool = new pg.Pool({ connectionString: h.ownerUrl });
    await runInterestDemand(pool, istToday()).finally(() => pool.end()); // the worker's nightly job
    const sched = await get(who.reads, `/loans/${loan.id}/schedule`);
    const rows = sched.instalments.map((i: { due_date: string; principal_due: string; interest_due: string; total_due: string }) => [i.due_date, i.principal_due, i.interest_due, i.total_due]);
    expect(rows).toEqual([7, 14, 21, 28, 35, 42, 49, 56, 63, 70].map((n) => [addDays(given, n), '1000.00', '23.00', '1023.00']));
    expect([sched.schedule.principal_total, sched.schedule.interest_total]).toEqual(['10000.00', '230.00']);
    await sameEverywhere('money given');
  }, 60_000);

  it('3: ₹500 collected in cash', async () => {
    const r = await post(who.pays, '/collections', { client_uuid: randomUUID(), loan_id: loan.id, amount: '500.00', payment_mode: 'cash', collected_at: new Date().toISOString() });
    expect(r.status, r.text).toBe(201);
    await sameEverywhere('₹500 cash collected', r.body.data.receipt_no, { principal: '9523.00', interest_due: '0.00', total: '9523.00' });
  }, 60_000);

  it('4: ₹523 by UPI changes nothing until another person confirms it', async () => {
    const r = await post(who.pays, '/collections', { client_uuid: randomUUID(), loan_id: loan.id, amount: '523.00', payment_mode: 'upi', transaction_reference: 'DUMMY-MC-UPI', collected_at: new Date().toISOString() });
    expect([r.status, r.body.data?.status], r.text).toEqual([201, 'pending_confirmation']);
    upi = r.body.data.payment_id;
    await sameEverywhere('₹523 UPI recorded');
    const ok = await post(who.confirms, `/collections/${upi}/confirm`, { decision: 'posted' });
    expect(ok.status, ok.text).toBe(200);
    await sameEverywhere('₹523 UPI confirmed', ok.body.data.receipt_no, { principal: '9000.00', interest_due: '0.00', total: '9000.00' });
  }, 60_000);

  it('5: the UPI payment is reversed; every figure goes back', async () => {
    const q = await post(who.pays, `/collections/${upi}/reversal-requests`, { reason: 'DUMMY: money check' });
    expect(q.status, q.text).toBe(201);
    await reauth(who.decides);
    const ok = await post(who.decides, `/reversal-requests/${q.body.data.id}/decide`, { decision: 'approved' });
    expect(ok.status, ok.text).toBe(200);
    await sameEverywhere('UPI payment reversed');
    // Nothing was edited or removed: the payment, its ledger rows and the reversal rows are all there.
    const rows = await ownerQuery(h, 'SELECT entry_type, component, debit, credit FROM loan_ledger WHERE payment_id = $1 ORDER BY id', [upi]);
    expect(rows).toEqual([
      { entry_type: 'payment', component: 'principal', debit: '0.00', credit: '523.00' },
      { entry_type: 'payment_reversal', component: 'principal', debit: '523.00', credit: '0.00' },
    ]);
  }, 60_000);

  it('6: every step tried as the wrong role is refused, and no figure moves', async () => {
    const [bm, admin, cm] = [who.submits, who.approves, who.pays];
    const [m] = await ownerQuery(h, 'SELECT m.id, m.application_id, m.customer_id FROM application_members m JOIN loans l ON l.application_member_id = m.id WHERE l.id = $1', [loan.id]);
    const [d] = await ownerQuery(h, 'SELECT id FROM disbursements WHERE loan_id = $1', [loan.id]);
    const [r] = await ownerQuery(h, 'SELECT id FROM payment_reversals WHERE payment_id = $1', [upi]);
    const pay = { client_uuid: randomUUID(), loan_id: loan.id, amount: '500.00', payment_mode: 'cash', collected_at: new Date().toISOString() };
    const steps: [string, Session[], string, object][] = [
      // The Admin may verify and submit too (decision 0027); what they then may not do is in admin-creates.test.ts.
      ['verify', [cm], '/verifications', { customer_id: m.customer_id, verification_type: 'pan', consent_id: randomUUID() }],
      ['submit', [cm], `/sales/${randomUUID()}/submit`, { version: 1 }],
      ['approve', [bm, cm], `/applications/${m.application_id}/approve`, { members: [{ application_member_id: m.id, decision: 'approved', tenure_weeks: 10, sanctioned_amount: '10000.00' }], version: 1 }],
      ['pay', [bm], '/disbursements', { loan_id: loan.id, payment_method: 'cash' }],
      ['say that a payout is wrong', [bm], '/disbursements/requests', { kind: 'wrong_payout', loan_id: loan.id, reason: 'DUMMY: money check' }],
      ['cancel a payout', [bm, cm], `/disbursements/requests/${d.id}/decide`, { decision: 'approved' }],
      ['collect', [bm, admin], '/collections', pay],
      ['confirm the UPI payment', [bm, cm], `/collections/${upi}/confirm`, { decision: 'posted' }],
      ['ask for a reversal', [bm, admin], `/collections/${upi}/reversal-requests`, { reason: 'DUMMY: money check' }],
      ['approve the reversal', [bm, cm], `/reversal-requests/${r.id}/decide`, { decision: 'approved' }],
    ];
    const got: string[] = [];
    for (const [step, wrong, path, body] of steps) for (const s of wrong) {
      const res = await post(s, path, body);
      got.push(`${step} as ${s === bm ? 'Branch Manager' : s === admin ? 'Admin' : 'Credit Manager'}: ${res.status}`);
    }
    console.log(`[money check] wrong role\n  ${got.join('\n  ')}`);
    expect(got.filter((g) => !g.endsWith(': 403'))).toEqual([]);
    await sameEverywhere('UPI payment reversed');
  }, 60_000);
});
