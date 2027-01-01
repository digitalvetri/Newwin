/**
 * NEWWIN_FINAL C-14: loan products. One form, three types, three ways to pay. Saving turns the product on;
 * an edit reaches only new applications; a due date on a holiday is one day earlier (C-26 term 4).
 * Every figure below was worked out by hand. DUMMY names and rates only.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AppConfig } from '../src/config/config';
import { CONFIG } from '../src/config/config';
import { adminSession, agentSession, ownerQuery, startHarness, type Harness, type Session } from './harness';
import { approveAndDisburse, completeCustomer, fillSale, saveSale, sendSale } from './loan-fixtures';

let h: Harness;
let admin: Session;
let agent: Session;
type Row = { id: string; code: string; name: string; loan_type: string; is_active: boolean; ready: boolean; used: boolean; amounts: string[]; times: number[]; way: string; annual_rate_pct: string; processing_charge: string; document_charge: string };
const call = (s: Session, method: 'post' | 'put' | 'patch', path: string, body: object) => s.agent[method](`/api/v1${path}`).set('X-CSRF-Token', s.csrf).send(body);
const all = async (s: Session) => (await s.agent.get('/api/v1/products')).body as { data: Row[]; meta: { next_code: string | null } };
const one = async (id: string) => (await all(admin)).data.find((p) => p.id === id)!;
const form = (over: object = {}) => ({ name: 'DUMMY Weekly', loan_type: 'individual', amounts: ['12000'], times: [12], annual_rate_pct: '12', way: 'weekly', processing_charge: '0', document_charge: '0', ...over });
const field = (r: { status: number; body: { errors?: { field: string }[] } }) => [r.status, r.body.errors?.[0]?.field];
const made: Record<string, string> = {};

beforeAll(async () => {
  h = await startHarness('api_products');
  admin = await adminSession(h);
  agent = await agentSession(h, 'agentA');
}, 120_000);
afterAll(async () => h?.close());

/** The loan form of a new customer on one product, filled in and not sent yet. */
async function loanOn(product: string, prefix: string, given: string, o: { amount?: string; times?: number; kind?: 'individual' | 'business'; over?: Record<string, unknown> } = {}) {
  const c = await completeCustomer(h, `DUMMY ${prefix} Person`, prefix);
  const r = await fillSale(h, agent, { kind: o.kind ?? 'individual', productId: product, members: [{ id: c.id, amount: o.amount ?? '12000', times: o.times! }], over: o.over });
  expect(r.status, r.text).toBe(200);
  return { sale: r.id, customer: c.id as string, given };
}
const version = async (app: string) => (await ownerQuery(h, 'SELECT version FROM loan_applications WHERE id = $1', [app]))[0].version as number;
const submit = async (sale: string) => { const r = await sendSale(agent, sale); expect(r.status, r.text).toBe(200); return r.body.data.result.application_id as string; };
async function pay(app: string, prefix: string, times: number, given: string, amount = '12000') {
  expect((await call(admin, 'post', `/applications/${app}/start-review`, { version: await version(app) })).status).toBe(200);
  const [loan] = await approveAndDisburse(h, { admin }, app, { amount, weeks: times, disbursedAt: `${given}T10:00:00+05:30`, prefix });
  return loan!.id;
}
const schedule = (loan: string) => ownerQuery(h, 'SELECT i.due_date::text AS due, i.principal_due AS p, i.interest_due AS i, i.total_due AS t FROM repayment_instalments i JOIN repayment_schedules s ON s.id = i.schedule_id AND s.is_current WHERE i.loan_id = $1 ORDER BY i.instalment_no', [loan]) as Promise<{ due: string; p: string; i: string; t: string }[]>;
const cents = (list: string[]) => list.reduce((n, v) => n + BigInt(v.replace('.', '')), 0n);

describe('the form', () => {
  it('only the Admin makes, changes or switches a product', async () => {
    const [p] = (await all(admin)).data;
    expect((await call(agent, 'post', '/products', form())).status).toBe(403);
    expect((await call(agent, 'put', `/products/${p!.id}`, form())).status).toBe(403);
    expect((await call(agent, 'patch', `/products/${p!.id}`, { is_active: false })).status).toBe(403);
  });

  it('gives the next ID, takes another one typed before saving, and refuses one in use', async () => {
    expect((await all(admin)).meta.next_code).toBe('LP-001');
    expect((await all(agent)).meta.next_code).toBeNull();
    const w = await call(admin, 'post', '/products', form());
    expect([w.status, w.body.data?.code], w.text).toEqual([201, 'LP-001']);
    made.weekly = w.body.data.id;
    const t = await call(admin, 'post', '/products', form({ code: 'lp-007', name: 'DUMMY Two weekly', way: 'two_weekly', times: [6] }));
    expect([t.status, t.body.data?.code], t.text).toEqual([201, 'LP-007']);
    made.two = t.body.data.id;
    expect((await all(admin)).meta.next_code).toBe('LP-008');
    const again = await call(admin, 'post', '/products', form({ code: 'LP-007' }));
    expect([again.status, again.body.code, again.body.errors?.[0]?.field]).toEqual([409, 'duplicate_code', 'code']);
    const m = await call(admin, 'post', '/products', form({ name: 'DUMMY Monthly', loan_type: 'business', way: 'monthly', times: [3], amounts: ['12000', '50000'], processing_charge: '100', document_charge: '50' }));
    made.monthly = m.body.data.id;
    // Saving turned each one on, and sales staff see it at once.
    for (const id of Object.values(made)) expect(await one(id)).toMatchObject({ is_active: true, ready: true, used: false });
    expect((await all(agent)).data.map((p) => p.id)).toEqual(expect.arrayContaining(Object.values(made)));
  });

  it('refuses odd input beside the box it is in', async () => {
    const bad = async (over: object, name: string) => expect(field(await call(admin, 'post', '/products', form(over))), JSON.stringify(over)).toEqual([422, name]);
    await bad({ name: '' }, 'name');
    await bad({ loan_type: 'gold' }, 'loan_type');
    await bad({ way: 'daily' }, 'way');
    await bad({ amounts: [] }, 'amounts');
    await bad({ amounts: ['12000.50'] }, 'amounts.0');
    await bad({ amounts: ['-5'] }, 'amounts.0');
    await bad({ amounts: ['12000', '12000.00'] }, 'amounts');
    await bad({ times: [0] }, 'times.0');
    await bad({ times: [10.5] }, 'times.0');
    await bad({ times: [12, 12] }, 'times');
    await bad({ way: 'monthly', times: [121] }, 'times.0');
    await bad({ annual_rate_pct: '120' }, 'annual_rate_pct');
    await bad({ annual_rate_pct: '-1' }, 'annual_rate_pct');
    await bad({ processing_charge: '6000', document_charge: '6000' }, 'processing_charge');
    await bad({ amounts: ['5'], times: [12] }, 'times.0');
    await bad({ code: 'bad code!' }, 'code');
  });

  it('has nothing for a late fee, an early-closing fee or a deposit', async () => {
    for (const extra of [{ late_fee: '10' }, { penal_rule: {} }, { prepayment_rule: {} }, { deposit: '500' }]) expect((await call(admin, 'post', '/products', form(extra))).status).toBe(422);
    expect(await ownerQuery(h, 'SELECT count(*)::int AS n FROM interest_policies WHERE penal_rule IS NOT NULL OR prepayment_rule IS NOT NULL')).toEqual([{ n: 0 }]);
  });
});

describe('done when: ₹12,000 at 12% flat, one product for each way of paying', () => {
  const cases = [
    // 12,000 x 12% x 12/52 = 332.30 -> 332. 12,332 / 12 = 1,027 and 8 left for the last.
    { key: 'weekly', times: 12, interest: '332.00', each: '1027.00', last: '1035.00', total: '12332.00' },
    // 12,000 x 12% x (2 x 6)/52 = 332.30 -> 332. 12,332 / 6 = 2,055 and 2 left.
    { key: 'two', times: 6, interest: '332.00', each: '2055.00', last: '2057.00', total: '12332.00' },
    // 12,000 x 12% x 3/12 = 360. 12,360 / 3 = 4,120.
    { key: 'monthly', times: 3, interest: '360.00', each: '4120.00', last: '4120.00', total: '12360.00' },
  ];
  it.each(cases)('$key: interest $interest, total $total', async (c) => {
    const r = await call(agent, 'post', '/products/preview', { product_id: made[c.key], loans: [{ amount: '12000', times: c.times }] });
    expect(r.status, r.text).toBe(200);
    expect(r.body.data[0]).toMatchObject({ interest: c.interest, each: c.each, last: c.last, total: c.total });
  });

  it('says the yearly cost, which counts both charges', async () => {
    const terms = { annual_rate_pct: '12', way: 'monthly', processing_charge: '0', document_charge: '0', loans: [{ amount: '12000', times: 3 }] };
    const cost = async (over: object) => Number((await call(admin, 'post', '/products/preview', { ...terms, ...over })).body.data[0].effective_annual_rate_pct);
    // Three payments of 4,120 a month apart: monthly rate r with 4,120 x (1/(1+r) + 1/(1+r)^2 + 1/(1+r)^3) = 12,000 (or less the charges).
    const check = (yearly: number, received: number) => { const r = yearly / 1200; expect(Math.abs(4120 * (1 / (1 + r) + 1 / (1 + r) ** 2 + 1 / (1 + r) ** 3) - received)).toBeLessThan(1); };
    check(await cost({}), 12000);
    check(await cost({ processing_charge: '100', document_charge: '50' }), 11850);
  });
});

describe('from the product to the last due date', () => {
  it('weekly: 7 days after the money, a day earlier for each holiday in the way, and the count of days never drifts', async () => {
    await ownerQuery(h, "INSERT INTO holidays (holiday_date, name) VALUES ('2026-12-22','DUMMY Holiday'), ('2026-12-28','DUMMY Holiday 2'), ('2026-12-29','DUMMY Holiday 3')");
    const { sale } = await loanOn(made.weekly!, 'PWA', '2026-12-15', { times: 12 });
    const app = await submit(sale);
    const loan = await pay(app, 'PWA', 12, '2026-12-15');
    const rows = await schedule(loan);
    // 22 Dec is a holiday -> 21 Dec. 28 and 29 Dec are holidays -> 27 Dec. Then 5 Jan again, 21 days after the money.
    expect(rows.slice(0, 4).map((r) => r.due)).toEqual(['2026-12-21', '2026-12-27', '2027-01-05', '2027-01-12']);
    expect(rows.map((r) => r.t)).toEqual([...Array(11).fill('1027.00'), '1035.00']);
    expect([cents(rows.map((r) => r.p)), cents(rows.map((r) => r.i))]).toEqual([1_200_000n, 33_200n]);
    made.weeklyLoan = loan;
  }, 60_000);

  it('every 2 weeks: 14 days apart', async () => {
    const { sale } = await loanOn(made.two!, 'PWB', '2026-12-15', { times: 6 });
    const app = await submit(sale);
    const rows = await schedule(await pay(app, 'PWB', 6, '2026-12-15'));
    // The second falls on 12 Jan. The holiday of 29 Dec moves the first to 27 Dec.
    expect(rows.map((r) => r.due)).toEqual(['2026-12-27', '2027-01-12', '2027-01-26', '2027-02-09', '2027-02-23', '2027-03-09']);
    expect(rows.map((r) => r.t)).toEqual([...Array(5).fill('2055.00'), '2057.00']);
    expect([cents(rows.map((r) => r.p)), cents(rows.map((r) => r.i))]).toEqual([1_200_000n, 33_200n]);
  }, 60_000);

  it('monthly business loan: asks the business, same date each month, both charges kept with the loan', async () => {
    const { sale } = await loanOn(made.monthly!, 'PWC', '2026-11-30', { times: 3, kind: 'business' });
    const none = await sendSale(agent, sale);
    expect([none.status, none.body.errors.map((e: { message: string }) => e.message)], none.text).toEqual([422, ['Needed: the business name', 'Needed: the kind of business', 'Needed: the business address']]);
    const told = await saveSale(agent, sale, { business: { name: 'DUMMY Tea Shop', business_type: 'retail_shop', address: '12, DUMMY Street, Coimbatore' } });
    expect(told.status, told.text).toBe(200);
    const app = await submit(sale);
    const loan = await pay(app, 'PWC', 3, '2026-11-30');
    const rows = await schedule(loan);
    // Given on 30 November: 30 December, 30 January, and February has no 30th, so its last day.
    expect(rows.map((x) => [x.due, x.p, x.i, x.t])).toEqual([['2026-12-30', '4000.00', '120.00', '4120.00'], ['2027-01-30', '4000.00', '120.00', '4120.00'], ['2027-02-28', '4000.00', '120.00', '4120.00']]);
    const [t] = await ownerQuery(h, 'SELECT t.processing_fee, t.document_charge, l.disbursed_amount, b.name AS shop FROM loan_terms t JOIN loans l ON l.id = t.loan_id JOIN businesses b ON b.id = l.business_id WHERE l.id = $1', [loan]);
    // The whole loan reached the borrower: no charge was cut from it.
    expect(t).toEqual({ processing_fee: '100.00', document_charge: '50.00', disbursed_amount: '12000.00', shop: 'DUMMY Tea Shop' });
  }, 60_000);
});

describe('an edit reaches only new loans', () => {
  it('a running loan and a sent application keep their terms; the next application gets the new ones', async () => {
    const before = JSON.stringify(await schedule(made.weeklyLoan!));
    const sent = await loanOn(made.weekly!, 'PWD', '2026-12-30', { times: 12 });
    const sentApp = await submit(sent.sale);
    const draft = await loanOn(made.weekly!, 'PWE', '2026-12-30', { times: 12 });
    const r = await call(admin, 'put', `/products/${made.weekly}`, form({ name: 'DUMMY Weekly New', amounts: ['12000', '15000'], times: [12, 20], annual_rate_pct: '24' }));
    expect(r.status, r.text).toBe(200);
    expect(await one(made.weekly!)).toMatchObject({ name: 'DUMMY Weekly New', amounts: ['12000.00', '15000.00'], times: [12, 20], annual_rate_pct: '24', used: true });
    expect(JSON.stringify(await schedule(made.weeklyLoan!))).toBe(before);
    const rate = async (app: string) => (await admin.agent.get(`/api/v1/approvals/${app}`)).body.data.terms.annual_rate_pct;
    expect(await rate(sentApp)).toBe('12');
    const sentLoan = await pay(sentApp, 'PWD', 12, '2026-12-30');
    expect(cents((await schedule(sentLoan)).map((x) => x.i))).toBe(33_200n);
    // The draft was never sent, so it goes out on today's terms: 12,000 x 24% x 12/52 = 664.61 -> 664.
    const draftApp = await submit(draft.sale);
    expect(await rate(draftApp)).toBe('24');
    const draftLoan = await pay(draftApp, 'PWE', 12, '2026-12-30');
    expect(cents((await schedule(draftLoan)).map((x) => x.i))).toBe(66_400n);
  }, 90_000);

  it('saving again with nothing changed makes no new terms; the type of a used product stays; there is no delete', async () => {
    const count = () => ownerQuery(h, "SELECT count(*)::int AS n FROM interest_policies WHERE code = 'LP-001'");
    const was = await count();
    const p = await one(made.weekly!);
    const same = { name: p.name, loan_type: p.loan_type, amounts: p.amounts, times: p.times, annual_rate_pct: p.annual_rate_pct, way: p.way, processing_charge: p.processing_charge, document_charge: p.document_charge };
    expect((await call(admin, 'put', `/products/${made.weekly}`, same)).status).toBe(200);
    expect(await count()).toEqual(was);
    expect(field(await call(admin, 'put', `/products/${made.weekly}`, { ...same, loan_type: 'business' }))).toEqual([422, 'loan_type']);
    expect((await admin.agent.delete(`/api/v1/products/${made.weekly}`).set('X-CSRF-Token', admin.csrf)).status).toBe(404);
  });

  it('the switch hides it from new sales; a sent application goes on', async () => {
    const sent = await loanOn(made.weekly!, 'PWF', '2026-12-30', { times: 12 });
    const sentApp = await submit(sent.sale);
    expect((await call(admin, 'patch', `/products/${made.weekly}`, { is_active: false })).body.data).toEqual({ id: made.weekly, is_active: false });
    expect((await all(agent)).data.map((p) => p.id)).not.toContain(made.weekly);
    const c = await completeCustomer(h, 'DUMMY PWG Person', 'PWG');
    const r = await fillSale(h, agent, { kind: 'individual', productId: made.weekly!, members: [{ id: c.id, amount: '12000', times: 12 }] });
    expect(r.body.data?.needs, r.text).toEqual([expect.objectContaining({ field: 'product_id', text: 'This product is turned off', wrong: true })]);
    expect(field(await sendSale(agent, r.id))).toEqual([422, 'product_id']);
    await pay(sentApp, 'PWF', 12, '2026-12-30');
    expect((await call(admin, 'patch', `/products/${made.weekly}`, { is_active: true })).body.data.is_active).toBe(true);
  }, 60_000);

  it('a product that has no rate yet cannot be switched on, and says what to do', async () => {
    const seeded = (await all(admin)).data.find((p) => p.code === 'GROUP')!;
    const r = await call(admin, 'patch', `/products/${seeded.id}`, { is_active: true });
    expect([r.status, r.body.code, r.body.detail]).toEqual([409, 'product_incomplete', 'Open the product, check its rate and charges, and save it']);
    expect((await call(admin, 'patch', '/products/00000000-0000-4000-8000-000000000000', { is_active: true })).status).toBe(404);
  });

  it('DUMMY terms are refused in production, from the list to the application', async () => {
    const config = h.built.app.get<AppConfig>(CONFIG);
    const env = config.env;
    const c = await completeCustomer(h, 'DUMMY PWH Person', 'PWH');
    const dummy = (await all(admin)).data.find((p) => p.code === 'DUMMY-IND')!;
    await ownerQuery(h, "UPDATE settings SET is_confirmed = true WHERE key = 'minimum_customer_age_years'"); // so only the product stands in the way
    try {
      config.env = 'production';
      expect((await all(agent)).data.map((p) => p.code)).not.toContain('DUMMY-IND');
      const r = await fillSale(h, agent, { kind: 'individual', productId: dummy.id, members: [{ id: c.id, amount: '10000', times: 10 }] });
      expect(r.body.data?.needs.map((n: { field: string }) => n.field), r.text).toContain('product_id');
      expect((await sendSale(agent, r.id)).status).toBe(422);
    } finally {
      config.env = env;
      await ownerQuery(h, "UPDATE settings SET is_confirmed = false WHERE key = 'minimum_customer_age_years'");
    }
  });

  it('writes every change to the audit log with the terms used', async () => {
    const rows = await ownerQuery(h, "SELECT action, after_data->>'terms' AS terms FROM audit_logs WHERE entity_type = 'loan_product' AND entity_id = $1 ORDER BY id", [made.weekly]);
    expect(rows).toEqual([
      { action: 'product.create', terms: 'LP-001 v1' }, { action: 'product.update', terms: 'LP-001 v2' }, { action: 'product.update', terms: 'LP-001 v2' }, { action: 'product.deactivate', terms: null }, { action: 'product.activate', terms: null },
    ]);
  });
});
