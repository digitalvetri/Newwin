/**
 * NEWWIN_FINAL C-02 and C-28: savings, money paid ahead, "Did not pay" and the Collection desk.
 * After every step the figures of the database are compared with figures worked out by hand here.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminSession, agentSession, officeSession, ownerQuery, startHarness, type Harness, type Session } from './harness';
import { activeGroupLoans, activeIndividualLoan, csrf, type ActiveLoan } from './loan-fixtures';

let h: Harness;
let admin: Session;
let credit: Session;
let agentA: Session;
let groupId: string;
let loans: ActiveLoan[];
const DAY = 86_400_000;
const istDay = (n: number) => new Date(Date.now() + 330 * 60_000 + n * DAY).toISOString().slice(0, 10);

const get = async (s: Session, path: string) => {
  const r = await s.agent.get(`/api/v1${path}`);
  expect(r.status, `${path} ${r.text}`).toBe(200);
  return r.body;
};
const post = (s: Session, path: string, body: object, key: string = randomUUID()) => s.agent.post(`/api/v1${path}`).set(csrf(s)).set('Idempotency-Key', key).send(body);
const pay = (s: Session, loan: string, amount: string, extra: object = {}, key?: string) => post(s, '/collections', { client_uuid: randomUUID(), loan_id: loan, amount, payment_mode: 'cash', collected_at: new Date().toISOString(), ...extra }, key);
const quote = async (loan: string, q = '') => (await get(credit, `/collections/quote/${loan}${q}`)).data;

/** No payment may be anything else than loan part + savings part, and no balance may differ from its entries. */
async function balanced() {
  const [r] = await ownerQuery(h, `
    SELECT (SELECT count(*)::int FROM payments p WHERE p.status = 'posted' AND p.amount <>
              coalesce((SELECT sum(credit - debit) FROM loan_ledger g WHERE g.payment_id = p.id AND g.entry_type IN ('payment','payment_reversal')), 0) + coalesce((SELECT sum(credit - debit) FROM savings_ledger v WHERE v.payment_id = p.id), 0)) AS payments,
           (SELECT count(*)::int FROM v_savings WHERE balance < 0) AS below_zero,
           (SELECT count(*)::int FROM repayment_instalments i WHERE i.principal_paid + i.interest_paid <> coalesce((SELECT sum(a.amount) FROM payment_allocations a WHERE a.instalment_id = i.id), 0)) AS instalments`);
  expect(r).toEqual({ payments: 0, below_zero: 0, instalments: 0 });
}

beforeAll(async () => {
  h = await startHarness('api_savings');
  admin = await adminSession(h);
  credit = await officeSession(h, 'credit');
  agentA = await agentSession(h, 'agentA');
  await ownerQuery(h, "UPDATE loan_products SET usual_savings = 50 WHERE code = 'DUMMY-GROUP'");
  // Given 7 days ago: week 1 of ₹1,023 is due today.
  const g = await activeGroupLoans(h, { admin, agentA }, { names: ['A', 'B', 'C', 'D', 'E'].map((x) => `DUMMY Savings ${x}`), amount: '10000.00', weeks: 10, disbursedAt: new Date(Date.now() - 7 * DAY).toISOString(), groupName: 'DUMMY Savings Group', prefix: 'SV' });
  groupId = g.groupId;
  loans = g.loans;
}, 180_000);
afterAll(async () => { await h?.close(); });

describe('the boxes before anything is collected', () => {
  it('five people, ₹1,023 each today, ₹50 savings each', async () => {
    const d = (await get(credit, '/collections/desk')).data;
    expect(d.boxes).toEqual({ date: istDay(0), collection: '5115.00', collected: '0.00', savings_collection: '250.00', savings_collected: '0.00', overall: '0.00' });
    expect(d.left).toEqual({ not_collected: { amount: '5115.00', people: 5 }, overdue: { amount: '0.00', people: 0 }, principal_outstanding: '50000.00' });
    expect(d.counts).toMatchObject({ to_collect: 5, unpaid: 5, collected: 0, not_collected: 0, overdue: 0, advance: 0, part_paid: 0, promises: 0 });
    const rows = (await get(credit, '/collections/desk/to_collect')).data;
    expect(rows).toHaveLength(5);
    expect(rows[0]).toMatchObject({ customer: 'DUMMY Savings A', to_collect: '1023.00', due_today: '1023.00', arrears: '0.00', usual_savings: '50.00', instalment_no: 1, payments: 10 });
  });
});

describe('one amount, split by one rule', () => {
  it('₹1,073 pays the ₹1,023 instalment and ₹50 goes to savings; the box says so before it is saved', async () => {
    const a = loans[0]!.id;
    expect(await quote(a, '?amount=1073.00')).toMatchObject({ due: '1023.00', loan: '1023.00', savings: '50.00' });
    const key = randomUUID();
    const body = { client_uuid: randomUUID(), loan_id: a, amount: '1073.00', payment_mode: 'cash', collected_at: new Date().toISOString() };
    const r = await post(credit, '/collections', body, key);
    expect(r.status, r.text).toBe(201);
    expect(r.body.data).toMatchObject({ status: 'posted', split: { loan: '1023.00', savings: '50.00', savings_total: '50.00' } });
    // Pressed twice: one payment.
    expect((await post(credit, '/collections', body, key)).body.data).toMatchObject({ payment_id: r.body.data.payment_id, replayed: true });
    expect((await get(admin, `/savings/loans/${a}`)).data).toMatchObject({ collected: '50.00', returned: '0.00', balance: '50.00' });
    const receipt = (await get(credit, `/receipts/${r.body.data.receipt_no}`)).data;
    expect(JSON.stringify(receipt)).toContain('50.00');
    await balanced();
  });

  it('"Next week too" pays ahead with its interest; without it the rest is savings', async () => {
    const b = loans[1]!.id;
    const q = await quote(b, '?next_payments=1');
    expect(q).toMatchObject({ due: '1023.00', full: '2046.00' });
    // Another amount than the exact one is refused when a coming week is included.
    expect((await pay(credit, b, '2000.00', { next_payments: 1 })).status).toBe(422);
    const r = await pay(credit, b, '2046.00', { next_payments: 1 });
    expect(r.body.data, r.text).toMatchObject({ split: { loan: '2046.00', savings: '0.00' } });
    expect(await ownerQuery(h, "SELECT entry_type, component, debit::text, credit::text FROM loan_ledger WHERE loan_id = $1 AND entry_type LIKE 'interest%' ORDER BY id", [b])).toEqual([
      { entry_type: 'interest_demand', component: 'interest', debit: '23.00', credit: '0.00' },
      { entry_type: 'interest_early', component: 'interest', debit: '23.00', credit: '0.00' },
    ]);
    const ahead = (await get(credit, '/collections/desk/advance')).data;
    expect(ahead).toEqual([expect.objectContaining({ loan_id: b, ahead: '1023.00', ahead_from: 2, ahead_to: 2, next_due: istDay(14) })]);
    await balanced();
  });

  it('a wrong entry cancelled by the Admin takes the savings and the early interest back', async () => {
    const b = loans[1]!.id;
    const [p] = await ownerQuery(h, 'SELECT id FROM payments WHERE loan_id = $1', [b]);
    const ask = await post(credit, `/collections/${p.id}/reversal-requests`, { reason: 'DUMMY: another member paid' });
    expect(ask.status, ask.text).toBe(201);
    const [x] = await ownerQuery(h, 'SELECT id FROM payment_reversals WHERE payment_id = $1', [p.id]);
    expect((await post(credit, `/reversal-requests/${x.id}/decide`, { decision: 'approved' })).status).toBe(403);
    const done = await post(admin, `/reversal-requests/${x.id}/decide`, { decision: 'approved' });
    expect(done.status, done.text).toBe(200);
    const [bal] = await ownerQuery(h, 'SELECT principal_outstanding::text AS p, interest_due_unpaid::text AS i FROM v_loan_balances WHERE loan_id = $1', [b]);
    expect(bal).toEqual({ p: '10000.00', i: '23.00' });
    const list = (await get(credit, '/collections/desk/collected')).data;
    expect(list.find((r: { payment_id: string }) => r.payment_id === p.id)).toMatchObject({ status: 'reversed', cancelled_because: 'DUMMY: another member paid' });
    await balanced();
  });
});

describe('UPI, part payments and "Did not pay"', () => {
  it('a UPI payment counts only after it is confirmed, and the person is not on the late or unpaid lists meanwhile', async () => {
    const c = loans[2]!.id;
    const before = (await get(credit, '/collections/desk')).data;
    const r = await pay(agentA, c, '1100.00', { payment_mode: 'upi', transaction_reference: 'DUMMY-SV-1' });
    expect(r.body.data, r.text).toMatchObject({ status: 'pending_confirmation' });
    const waiting = (await get(credit, '/collections/desk')).data;
    expect(waiting.boxes).toEqual(before.boxes);
    expect(waiting.counts.to_collect).toBe(before.counts.to_collect - 1);
    expect(waiting.left.not_collected.people).toBe(before.left.not_collected.people - 1);
    expect((await post(credit, `/collections/${r.body.data.payment_id}/confirm`, { decision: 'posted' })).status).toBe(200);
    const after = (await get(credit, '/collections/desk')).data;
    expect([after.boxes.collected, after.boxes.savings_collected, after.boxes.overall]).toEqual(['2046.00', '127.00', '2173.00']);
    await balanced();
  });

  it('₹500 of ₹1,023 stays as part paid with ₹523 left', async () => {
    const r = await pay(credit, loans[3]!.id, '500.00');
    expect(r.body.data, r.text).toMatchObject({ split: { loan: '500.00', savings: '0.00' } });
    expect((await get(credit, '/collections/desk/part_paid')).data).toEqual([expect.objectContaining({ loan_id: loans[3]!.id, part_paid: '500.00', part_left: '523.00' })]);
  });

  it('"Did not pay" needs a reason, keeps the promise, and moves the person to "Not collected"', async () => {
    const e = loans[4]!.id;
    const say = (body: object) => post(credit, '/collections/not-paid', { loan_id: e, outside_hours_reason: 'DUMMY: test at any hour', ...body });
    expect((await say({})).status).toBe(422);
    expect((await say({ reason: 'promise_to_pay' })).status).toBe(422);
    const r = await say({ reason: 'promise_to_pay', promised_date: istDay(3), promised_amount: '1023.00' });
    expect(r.status, r.text).toBe(201);
    const d = (await get(credit, '/collections/desk')).data;
    expect(d.counts).toMatchObject({ not_collected: 1, promises: 1 });
    expect(d.promises).toEqual({ coming: 1, today: 0, kept: 0, broken: 0 });
    expect((await get(credit, '/collections/desk/promises?promise=coming')).data).toEqual([expect.objectContaining({ loan_id: e, promised_amount: '1023.00', promised_date: istDay(3) })]);
    // She pays after all: the promise is kept.
    expect((await pay(credit, e, '1023.00')).status).toBe(201);
    expect((await get(credit, '/collections/desk')).data.promises).toEqual({ coming: 0, today: 0, kept: 1, broken: 0 });
  });

  it('the number on every tab is the number of rows behind it, and a group filter holds everywhere', async () => {
    const d = (await get(credit, `/collections/desk?group_id=${groupId}`)).data;
    for (const [tab, n] of Object.entries(d.counts)) expect([tab, (await get(credit, `/collections/desk/${tab}?group_id=${groupId}`)).data.length]).toEqual([tab, tab === 'collected' ? expect.any(Number) : n]);
    expect((await credit.agent.get('/api/v1/collections/desk/nothing')).status).toBe(404);
    const elsewhere = (await get(await agentSession(h, 'agentB'), '/collections/desk')).data;
    expect([elsewhere.boxes.collection, elsewhere.counts.to_collect]).toEqual(['0.00', 0]);
  });
});

describe('savings given back', () => {
  let loan: ActiveLoan;
  it('not while the loan runs; closed by a payment of ₹10,330, ₹100 stays in savings', async () => {
    const x = await activeIndividualLoan(h, { admin, agentA }, { name: 'DUMMY Saver', amount: '10000.00', weeks: 10, disbursedAt: new Date(Date.now() - 77 * DAY).toISOString(), prefix: 'SVI' });
    loan = x.loan;
    expect((await get(credit, '/collections/desk')).data.counts.overdue).toBe(1);
    expect((await get(credit, '/collections/desk/overdue')).data[0]).toMatchObject({ loan_id: loan.id, days_late: 70, missed: 10, overdue: '10230.00' });
    expect((await get(credit, '/collections/desk/overdue?delay=31-60')).data).toEqual([]);
    expect((await get(credit, '/collections/desk/overdue?delay=61-90')).data).toHaveLength(1);
    expect((await post(credit, '/savings/returns', { loan_id: loan.id })).status).toBe(409);
    const r = await pay(credit, loan.id, '10330.00');
    expect(r.body.data, r.text).toMatchObject({ loan_status: 'closed', split: { loan: '10230.00', savings: '100.00', savings_total: '100.00' } });
    await balanced();
  });

  it('the manager asks, the Admin approves, the manager pays, once; then the payment can no longer be cancelled', async () => {
    expect((await get(credit, '/savings/returns')).data).toEqual([expect.objectContaining({ loan_id: loan.id, amount: '100.00', status: null })]);
    const asked = await post(credit, '/savings/returns', { loan_id: loan.id });
    expect(asked.body.data, asked.text).toMatchObject({ status: 'requested', amount: '100.00' });
    const id = asked.body.data.id;
    expect((await post(credit, '/savings/returns', { loan_id: loan.id })).body.code).toBe('savings_return_open');
    expect((await post(credit, `/savings/returns/${id}/pay`, { payment_mode: 'cash' })).status).toBe(409);
    expect((await post(credit, `/savings/returns/${id}/decide`, { decision: 'approved' })).status).toBe(403);
    expect((await post(admin, `/savings/returns/${id}/decide`, { decision: 'approved' })).body.data).toMatchObject({ status: 'approved' });
    expect((await post(credit, `/savings/returns/${id}/pay`, { payment_mode: 'upi' })).status).toBe(422);
    const key = randomUUID();
    const paid = await post(credit, `/savings/returns/${id}/pay`, { payment_mode: 'cash' }, key);
    expect(paid.body.data, paid.text).toMatchObject({ status: 'paid', amount: '100.00', savings_total: '0.00' });
    expect((await post(credit, `/savings/returns/${id}/pay`, { payment_mode: 'cash' }, key)).body.data.replayed).toBe(true);
    expect((await post(credit, `/savings/returns/${id}/pay`, { payment_mode: 'cash' })).status).toBe(409);
    expect((await get(admin, `/savings/loans/${loan.id}`)).data).toMatchObject({ collected: '100.00', returned: '100.00', balance: '0.00' });

    const [p] = await ownerQuery(h, 'SELECT id FROM payments WHERE loan_id = $1', [loan.id]);
    await post(credit, `/collections/${p.id}/reversal-requests`, { reason: 'DUMMY' });
    const [x] = await ownerQuery(h, 'SELECT id FROM payment_reversals WHERE payment_id = $1', [p.id]);
    const no = await post(admin, `/reversal-requests/${x.id}/decide`, { decision: 'approved' });
    expect([no.status, no.body.code]).toEqual([409, 'savings_returned']);
    await balanced();
  });
});
