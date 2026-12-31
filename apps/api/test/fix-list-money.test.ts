/**
 * The 31 December fix list, money and loans (docs/NEW_WIN_FIX_ALL.md). Every test here failed on
 * the code it was written against; docs/NEW_WIN_FIX_LOG.md records the before and after.
 */
import { randomUUID } from 'node:crypto';
import Decimal from 'decimal.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminSession, agentSession, DEMO, loadShippedTemplates, ownerQuery, startHarness, type Harness, type Session } from './harness';
import { activeIndividualLoan, reauth } from './loan-fixtures';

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
