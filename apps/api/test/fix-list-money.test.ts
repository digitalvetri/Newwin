/**
 * The 31 December fix list, money and loans (docs/NEW_WIN_FIX_ALL.md). Every test here failed on
 * the code it was written against; docs/NEW_WIN_FIX_LOG.md records the before and after.
 */
import { randomUUID } from 'node:crypto';
import Decimal from 'decimal.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminSession, agentSession, DEMO, loadShippedTemplates, ownerQuery, startHarness, type Harness, type Session } from './harness';
import { activeIndividualLoan, cleanFile, reauth } from './loan-fixtures';

let h: Harness;
let admin: Session;
const get = (s: Session, path: string) => s.agent.get(`/api/v1${path}`);
const post = (s: Session, path: string, body: object = {}) => s.agent.post(`/api/v1${path}`).set('X-CSRF-Token', s.csrf).send(body);

beforeAll(async () => {
  h = await startHarness('api_fix_money');
  await loadShippedTemplates(h);
  admin = await adminSession(h);
  await ownerQuery(h, "UPDATE document_templates SET status = 'active', approved_by = $1, approved_at = now() WHERE code = 'INCOME_GEN_APPLICATION'", [admin.userId]);
}, 120_000);
afterAll(async () => h?.close());

describe('F-01: a loan with no approved terms', () => {
  it('opens, and says the terms are missing', async () => {
    const r = await get(admin, `/loans/${h.ids.loanViaCollection}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.data).toMatchObject({ terms_missing: true, policy_code: null, tenure_weeks: null, is_dummy_policy: false });
    expect(r.body.data.balances.principal_outstanding).toBe('0.00');
  });

  it('every step that needs the terms answers with that reason, never "Something went wrong"', async () => {
    const id = h.ids.loanViaCollection;
    const answers = [
      await get(admin, `/disbursements/readiness?loan_id=${id}`),
      await post(admin, '/disbursements', { loan_id: id, net_amount: '10000.00', deductions: [], payment_method: 'cash', beneficiary_name: 'DUMMY' }),
      await get(admin, `/loans/${id}/closure-quote`),
      await post(admin, '/documents/generate', { template_code: 'INCOME_GEN_APPLICATION', loan_id: id }),
    ];
    for (const r of answers) {
      expect(r.status, JSON.stringify(r.body)).toBe(409);
      expect(r.body.code).toBe('terms_missing');
      expect(r.body.title).toBe('This loan has no approved terms');
      expect(r.body.detail).toContain('interest rate and number of weeks were never approved');
    }
  });

  it('a loan with terms still opens as before', async () => {
    const list = (await get(admin, '/loans?limit=100')).body.data as { id: string }[];
    for (const l of list) expect((await get(admin, `/loans/${l.id}`)).status).toBe(200);
  });
});

describe('F-03: the balance on a receipt says what it includes', () => {
  it('the parts add up to the stored total, and stay the same after a later payment', async () => {
    const paidOn = new Date(Date.now() + 330 * 60_000 - 15 * 86_400_000).toISOString().slice(0, 10);
    const first = new Date(Date.parse(`${paidOn}T00:00:00Z`) + 7 * 86_400_000).toISOString().slice(0, 10);
    const s = { admin, admin2: await adminSession(h, DEMO.admin2.phone), agentA: await agentSession(h, 'agentA') };
    const { loan } = await activeIndividualLoan(h, s, { name: 'DUMMY Receipt Borrower', amount: '10000.00', weeks: 10, firstDueDate: first, disbursedAt: `${paidOn}T10:00:00+05:30`, prefix: 'F3' });
    const pay = (amount: string) =>
      admin.agent.post('/api/v1/collections').set('X-CSRF-Token', admin.csrf).set('Idempotency-Key', randomUUID()).send({ client_uuid: randomUUID(), loan_id: loan.id, amount, payment_mode: 'cash', collected_at: new Date().toISOString() });
    // Weeks 1 and 2 are due. Paying week 1 in full leaves week 2's interest unpaid, as in the fault report.
    const a = await pay('1023.00');
    expect(a.status, a.text).toBe(201);
    const one = (await get(admin, `/receipts/${a.body.data.receipt_no}`)).body.data;
    const add = (b: Record<string, string>) => new Decimal(b.principal!).plus(b.interest_due!).plus(b.fees_and_penalties!).toFixed(2);
    expect(one.balance_after.total).toBe(one.outstanding_after);
    expect(add(one.balance_after)).toBe(one.outstanding_after);
    expect(new Decimal(one.balance_after.interest_due).gt(0)).toBe(true);
    expect(one.balance_after.principal).toBe((await get(admin, `/loans/${loan.id}`)).body.data.balances.principal_outstanding);
    expect(a.body.data.balance_after).toEqual(one.balance_after);
    const b = await pay('500.00');
    expect(b.status, b.text).toBe(201);
    expect((await get(admin, `/receipts/${a.body.data.receipt_no}`)).body.data.balance_after).toEqual(one.balance_after);
    expect(b.body.data.balance_after.total).toBe(new Decimal(one.outstanding_after).minus('500.00').toFixed(2));
  });
});

describe('F-06: a product that is on has an approved interest policy', () => {
  it('no demo product is on without one, and a loan cannot start on a product that lost its policy', async () => {
    const products = (await get(admin, '/products')).body.data as { id: string; code: string; loan_type: string; is_active: boolean; missing: unknown[] }[];
    for (const p of products.filter((x) => x.is_active)) expect(p.missing, p.code).toEqual([]);
    const ind = products.find((p) => p.loan_type === 'individual' && p.is_active)!;
    const [kept] = await ownerQuery(h, 'SELECT default_interest_policy_id AS id FROM loan_products WHERE id = $1', [ind.id]);
    await ownerQuery(h, 'UPDATE loan_products SET default_interest_policy_id = NULL WHERE id = $1', [ind.id]);
    const r = await post(admin, '/applications', { product_id: ind.id, customer_id: h.ids.customers.direct, agent_id: h.ids.agentA, requested_total: '10000', tenure_weeks: 10, purpose: 'DUMMY' });
    expect(r.status, r.text).toBe(422);
    expect(r.body).toMatchObject({ code: 'product_inactive', detail: expect.stringContaining('No approved interest rate') });
    await ownerQuery(h, 'UPDATE loan_products SET default_interest_policy_id = $2 WHERE id = $1', [ind.id, kept!.id]);
  });

  it('approving a new version of a policy moves the products that used the old one', async () => {
    const [old] = await ownerQuery(h, "SELECT p.id FROM interest_policies p JOIN loan_products l ON l.default_interest_policy_id = p.id WHERE l.code = 'DUMMY-GROUP'");
    const made = await post(admin, '/policies', { code: 'DUMMY-PRODUCT', method: 'flat', annual_rate_pct: '12', periods_per_year: 52, processing_fee_type: 'none', processing_fee_value: null, processing_fee_collection: null, allocation_order: ['penalty', 'fee', 'interest', 'principal'], rounding_unit: '1', rounding_mode: 'half_up', holiday_rule: 'no_shift' });
    expect(made.status, made.text).toBe(201);
    await reauth(admin);
    expect((await post(admin, `/policies/${made.body.data.id}/approve`, { effective_from: '2026-01-01' })).status).toBe(200);
    const [now] = await ownerQuery(h, "SELECT default_interest_policy_id AS id FROM loan_products WHERE code = 'DUMMY-GROUP'");
    expect(now!.id).toBe(made.body.data.id);
    expect(now!.id).not.toBe(old!.id);
  });
});

describe('F-08: every instalment of a new loan is a whole rupee; an old schedule is never touched', () => {
  // Figures worked out by hand, not by the engine.
  it('₹10,000 for 10 weeks at 12% flat is 10 x ₹1,023.00, ₹10,230.00 in all', async () => {
    const paidOn = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
    const s = { admin, admin2: await adminSession(h, DEMO.admin2.phone), agentA: await agentSession(h, 'agentA') };
    // An old loan: the schedule the CRM built before this rule, with ₹1,023.77 in the last week.
    const old = await oldRuleLoan(h, admin.userId, s.admin2.userId);
    const rowsOf = (loanId: string) => ownerQuery(h, 'SELECT i.id, i.schedule_id, i.instalment_no, i.due_date, i.principal_due, i.interest_due, i.total_due, s.version_no, s.engine_version, s.interest_total, s.principal_total, s.is_current FROM repayment_instalments i JOIN repayment_schedules s ON s.id = i.schedule_id WHERE i.loan_id = $1 ORDER BY i.instalment_no', [loanId]);
    const before = JSON.stringify(await rowsOf(old));

    const { loan } = await activeIndividualLoan(h, s, { name: 'DUMMY Whole Rupee', amount: '10000.00', weeks: 10, firstDueDate: new Date(Date.parse(`${paidOn}T00:00:00Z`) + 7 * 86_400_000).toISOString().slice(0, 10), disbursedAt: new Date().toISOString(), prefix: 'F8' });
    const sched = (await get(admin, `/loans/${loan.id}/schedule`)).body.data;
    expect(sched.instalments.map((i: { total_due: string }) => i.total_due)).toEqual(Array(10).fill('1023.00'));
    expect(sched.schedule.interest_total).toBe('230.00');

    // Use the old loan in every way that reads its schedule, then compare every scheduled figure of every week.
    const oldSched = (await get(admin, `/loans/${old}/schedule`)).body.data;
    expect(oldSched.instalments.at(-1)).toMatchObject({ principal_due: '1000.72', interest_due: '23.05', total_due: '1023.77' });
    const pay = await admin.agent.post('/api/v1/collections').set('X-CSRF-Token', admin.csrf).set('Idempotency-Key', randomUUID()).send({ client_uuid: randomUUID(), loan_id: old, amount: '1023.00', payment_mode: 'cash', collected_at: new Date().toISOString() });
    expect(pay.status, pay.text).toBe(201);
    expect(pay.body.data.allocations).toEqual(expect.arrayContaining([expect.objectContaining({ component: 'interest', amount: '23.08' }), expect.objectContaining({ component: 'principal', amount: '999.92' })]));
    expect(JSON.stringify(await rowsOf(old))).toBe(before);
    expect(await ownerQuery(h, 'SELECT instalment_no, principal_paid, interest_paid FROM repayment_instalments WHERE loan_id = $1 AND principal_paid + interest_paid > 0', [old])).toEqual([{ instalment_no: 1, principal_paid: '999.92', interest_paid: '23.08' }]);
  });
});

describe('F-09: the first instalment is due 7 days after the money is given, then every 7 days', () => {
  it('the CRM works out the dates; another first date is refused and nothing is saved', async () => {
    const s = { admin, admin2: await adminSession(h, DEMO.admin2.phone), agentA: await agentSession(h, 'agentA') };
    // Given at 01:30 IST on 15 Dec 2026, which is still 14 Dec in UTC. By hand: 22 Dec, 29 Dec, 5 Jan, ... 23 Feb.
    const { loan } = await activeIndividualLoan(h, s, { name: 'DUMMY First Due', amount: '10000.00', weeks: 10, disbursedAt: '2026-12-15T01:30:00+05:30', prefix: 'F9' });
    const sched = (await get(admin, `/loans/${loan.id}/schedule`)).body.data;
    expect(sched.instalments.map((i: { due_date: string }) => i.due_date)).toEqual(['2026-12-22', '2026-12-29', '2027-01-05', '2027-01-12', '2027-01-19', '2027-01-26', '2027-02-02', '2027-02-09', '2027-02-16', '2027-02-23']);
    const [n] = await ownerQuery(h, "SELECT narration FROM loan_ledger WHERE loan_id = $1 AND entry_type = 'disbursement'", [loan.id]);
    expect(n!.narration).not.toContain('undefined');

    const other = await activeIndividualLoan(h, s, { name: 'DUMMY Wrong Date', amount: '10000.00', weeks: 10, disbursedAt: '2026-12-15T10:00:00+05:30', prefix: 'F9X', failTransfer: [0] });
    const [d] = await ownerQuery(h, "SELECT id FROM disbursements WHERE loan_id = $1", [other.loan.id]);
    expect((await post(admin, `/disbursements/${d!.id}/retry`, { reason: 'DUMMY: again' })).status).toBeLessThan(300);
    await reauth(s.admin2);
    expect((await post(s.admin2, `/disbursements/${d!.id}/authorise`, { confirm_amount: '10000.00' })).status).toBe(200);
    const send = (body: object) => admin.agent.post(`/api/v1/disbursements/${d!.id}/result`).set('X-CSRF-Token', admin.csrf).set('Idempotency-Key', randomUUID()).send({ result: 'successful', without_proof: true, occurred_at: '2026-12-15T10:00:00+05:30', ...body });
    const wrong = await send({ first_due_date: '2026-12-15' });
    expect([wrong.status, wrong.body.errors?.[0]?.message]).toEqual([422, 'The first instalment is due 7 days after the money is given: 22-12-2026']);
    expect(await ownerQuery(h, 'SELECT id FROM repayment_instalments WHERE loan_id = $1', [other.loan.id])).toEqual([]);
    // Paid with no bank reference: the ledger line names the payment's own number, not "undefined".
    expect((await send({})).status).toBe(200);
    const [own] = await ownerQuery(h, "SELECT g.narration = 'Disbursed ' || d.disbursement_no || ' (reference ' || d.disbursement_no || ')' AS ok FROM loan_ledger g JOIN disbursements d ON d.id = g.disbursement_id WHERE g.loan_id = $1", [other.loan.id]);
    expect(own!.ok).toBe(true);
  });
});

/** A paid-out loan exactly as the CRM saved it before 31 Dec 2026 (finance-engine 0.1.0): ₹230.77 interest, last week ₹1,023.77. */
async function oldRuleLoan(h: Harness, preparer: string, authoriser: string): Promise<string> {
  const day = (n: number) => new Date(Date.now() + 330 * 60_000 + n * 86_400_000).toISOString().slice(0, 10);
  const id = h.ids.loanViaCollection;
  await ownerQuery(h, "UPDATE loans SET status = 'active', disbursed_amount = 10000.00, activated_at = now() - interval '7 days' WHERE id = $1", [id]);
  await ownerQuery(h, `INSERT INTO loan_terms (loan_id, interest_policy_id, method, annual_rate_pct, periods_per_year, tenure_weeks, processing_fee, effective_annual_rate_pct, allocation_order, rounding_unit, rounding_mode, holiday_rule, policy_snapshot)
    SELECT $1, id, method, annual_rate_pct, periods_per_year, 10, 0, 21.6000, allocation_order, rounding_unit, rounding_mode, holiday_rule, '{}'::jsonb FROM interest_policies WHERE code = 'DUMMY-FLAT'`, [id]);
  const evidence = await cleanFile(h, preparer, 'financial', 'application/pdf');
  await ownerQuery(h, `WITH d AS (INSERT INTO disbursements (disbursement_no, loan_id, approved_amount, net_amount, payment_method, beneficiary_name, status, prepared_by, authorised_by, disbursed_on) VALUES ('D-OLD-1',$1,10000.00,10000.00,'cash','DUMMY','successful',$2,$3,$4) RETURNING id),
    t AS (INSERT INTO disbursement_transactions (disbursement_id, attempt_no, amount, result, transaction_reference, evidence_file_id, occurred_at, recorded_by) SELECT id,1,10000.00,'successful','DUMMY-UTR-OLD',$5,now(),$2 FROM d)
    INSERT INTO loan_ledger (loan_id, posting_id, entry_type, component, debit, value_date, disbursement_id, narration, posted_by) SELECT $1,gen_random_uuid(),'disbursement','principal',10000.00,$4,id,'DUMMY',$2 FROM d`, [id, preparer, authoriser, day(-7), evidence]);
  const [s] = await ownerQuery(h, `INSERT INTO repayment_schedules (loan_id, version_no, principal_total, interest_total, instalment_count, reason, engine_version, created_by) VALUES ($1,1,10000.00,230.77,10,'disbursement','finance-engine@0.1.0',$2) RETURNING id`, [id, preparer]);
  for (let n = 1; n <= 10; n++) {
    await ownerQuery(h, 'INSERT INTO repayment_instalments (schedule_id, loan_id, instalment_no, due_date, principal_due, interest_due) VALUES ($1,$2,$3,$4,$5,$6)', [s!.id, id, n, day(7 * (n - 1)), n < 10 ? '999.92' : '1000.72', n < 10 ? '23.08' : '23.05']);
  }
  return id;
}
