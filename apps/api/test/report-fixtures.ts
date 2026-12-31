/** C-30: made-up (DUMMY) data that gives every report something to add up. All through the real API, except where a comment says so. */
import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import { ownerQuery, type Harness, type Session } from './harness';
import { activeGroupLoans, activeIndividualLoan, csrf, type ActiveLoan } from './loan-fixtures';

export const istToday = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
export const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export interface ReportData { groupId: string; loans: ActiveLoan[]; alone: ActiveLoan; closed: ActiveLoan }

export async function reportData(h: Harness, s: { admin: Session; credit: Session; agentA: Session }): Promise<ReportData> {
  const { admin, credit, agentA } = s;
  const today = istToday();
  const now = new Date().toISOString();
  const yesterday = `${addDays(today, -1)}T06:00:00Z`;
  const send = async (who: Session, path: string, body: object) => {
    const r = await who.agent.post(`/api/v1${path}`).set(csrf(who)).set('Idempotency-Key', randomUUID()).send(body);
    expect([200, 201], `${path} ${r.text}`).toContain(r.status);
    return r.body.data;
  };
  const pay = async (who: Session, loan: string, amount: string, more: object = {}) => (await send(who, '/collections', { client_uuid: randomUUID(), loan_id: loan, amount, payment_mode: 'cash', collected_at: now, ...more })).payment_id as string;

  await ownerQuery(h, 'UPDATE loan_products SET usual_savings = 50 WHERE code = $1', ['DUMMY-GROUP']);
  // Given 14 days ago: week 2 of ₹1,023 is due today and week 1 is a week late.
  const names = ['Asha', 'Banu', 'Chitra', "D'Souza", 'Eswari'].map((x) => `DUMMY ${x}`);
  const g = await activeGroupLoans(h, { admin, agentA }, { names, amount: '10000.00', weeks: 10, disbursedAt: new Date(Date.now() - 14 * 86_400_000).toISOString(), groupName: 'DUMMY Lotus Group', prefix: 'RP' });
  const [a, b, c, d, e] = g.loans.map((l) => l.id) as [string, string, string, string, string];
  await pay(credit, a, '2096.00'); // ₹2,046 for the loan, ₹50 savings
  await pay(credit, b, '2146.00', { collected_at: yesterday }); // yesterday: more than was due, so savings too
  await pay(credit, e, '3069.00', { next_payments: 1 }); // next week too: ₹1,023 ahead
  const wrong = await pay(credit, c, '1300.00', { collected_at: yesterday });
  await send(credit, `/collections/${wrong}/reversal-requests`, { reason: 'DUMMY: another member paid' });
  const [x] = await ownerQuery(h, 'SELECT id FROM payment_reversals WHERE payment_id = $1', [wrong]);
  await send(admin, `/reversal-requests/${x.id}/decide`, { decision: 'approved' }); // taken off today, not yesterday
  await pay(agentA, c, '1100.00', { payment_mode: 'upi', transaction_reference: 'DUMMY-RP-WAITS' }); // not checked: counts nowhere
  const upi = await pay(agentA, d, '500.25', { payment_mode: 'upi', transaction_reference: 'DUMMY-RP-OK' });
  await send(credit, `/collections/${upi}/confirm`, { decision: 'posted' });
  await send(agentA, '/followups', { loan_id: d, channel: 'meeting', contacted_at: yesterday, outcome: 'promise_to_pay', promised_amount: '523.00', promised_date: addDays(today, 2), outside_hours_reason: 'DUMMY' });

  // One person alone who moves to branch 2 after a payment, and one whose loan closes today.
  const one = { amount: '10000.00', weeks: 10, disbursedAt: new Date(Date.now() - 7 * 86_400_000).toISOString() };
  const alone = await activeIndividualLoan(h, { admin, agentA }, { ...one, name: 'DUMMY Farida', prefix: 'RA' });
  await pay(credit, alone.loan.id, '1023.00', { collected_at: yesterday });
  await send(admin, `/customers/${alone.customerId}/branch`, { branch_id: h.ids.branch2, center_id: null, reason: 'DUMMY moved house' });
  await pay(credit, alone.loan.id, '200.00', { next_payments: 0 });
  const closed = await activeIndividualLoan(h, { admin, agentA }, { ...one, name: '=DUMMY Gowri', prefix: 'RC', disbursedAt: new Date(Date.now() - 77 * 86_400_000).toISOString() });
  await pay(credit, closed.loan.id, '10330.00');

  const [rent] = await ownerQuery(h, "SELECT id FROM expense_categories WHERE code = 'rent'");
  const [fuel] = await ownerQuery(h, "SELECT id FROM expense_categories WHERE code = 'travel_fuel'");
  for (const [category_id, amount] of [[rent.id, '1500.50'], [fuel.id, '320.25']]) {
    const x = await send(credit, '/expenses', { branch_id: h.ids.branch1, category_id, expense_date: today, amount, paid_to: 'DUMMY Shop', payment_mode: 'cash' });
    await send(admin, `/expenses/${x.id}/decide`, { decision: 'approved' });
  }
  await send(admin, `/salary/people/${h.ids.agentA}/rates`, { from_month: today.slice(0, 7), monthly_salary: '18250', allowances: '1000', deductions: '250', pf: null, esi: null, professional_tax: null, leave_paid: false });
  // Straight to the database: charges cut from a loan, as in the C-29 test. DUMMY amounts.
  const [paidOut] = await ownerQuery(h, 'SELECT id FROM disbursements WHERE loan_id = $1', [a]);
  for (const [words, amount] of [['Processing charge taken at payout', '50.00'], ['Document charge taken at payout', '20.50']]) {
    for (const [type, side] of [['fee_demand', 'debit'], ['fee_netted', 'credit']]) await ownerQuery(h, `INSERT INTO loan_ledger (loan_id, posting_id, entry_type, component, ${side}, value_date, disbursement_id, narration, posted_by) VALUES ($1, gen_random_uuid(), $2, 'fee', $3, $4, $5, $6, $7)`, [a, type, amount, today, paidOut.id, words, credit.userId]);
  }
  // Straight to the database: attendance is checked in by phone. DUMMY.
  await ownerQuery(h, "INSERT INTO attendance_days (user_id, work_date, check_in_at, check_out_at) VALUES ($1, $2, ($2::date + time '09:30') AT TIME ZONE 'Asia/Kolkata', ($2::date + time '18:00') AT TIME ZONE 'Asia/Kolkata') ON CONFLICT DO NOTHING", [h.ids.agentA, addDays(today, -1)]);
  return { groupId: g.groupId, loans: g.loans, alone: alone.loan, closed: closed.loan };
}
