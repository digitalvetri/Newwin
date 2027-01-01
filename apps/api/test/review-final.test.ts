/** What the two independent reviews of 1 January 2027 found, each replayed the way it goes wrong. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminSession, agentSession, officeSession, ownerQuery, startHarness, uploadFile, type Harness, type Session } from './harness';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { Browser } from '../../pdf/node_modules/playwright-core';
import sharp from 'sharp';
import { AadhaarMaskCheck } from '../src/modules/files/aadhaar-check';
import { FileStorage } from '../src/modules/files/file-storage';
import { activeIndividualLoan, csrf, familyIncome } from './loan-fixtures';

const { chromium } = createRequire(join(__dirname, '..', '..', 'pdf', 'package.json'))('playwright-core') as { chromium: { launch: (o?: object) => Promise<Browser> } };

let h: Harness;
let admin: Session;
let manager: Session;
let credit: Session;
let agentA: Session;
const DAY = 86_400_000;
const at = (n: number) => new Date(Date.now() + n * DAY).toISOString();
const day = (n: number) => new Date(Date.now() + 330 * 60_000 + n * DAY).toISOString().slice(0, 10);
const get = async (s: Session, path: string) => { const r = await s.agent.get(`/api/v1${path}`); expect(r.status, `${path} ${r.text}`).toBe(200); return r.body.data; };
const post = (s: Session, path: string, body: object) => s.agent.post(`/api/v1${path}`).set(csrf(s)).set('Idempotency-Key', randomUUID()).send(body);
const pay = (s: Session, loan: string, amount: string, when: string, extra: object = {}) => post(s, '/collections', { client_uuid: randomUUID(), loan_id: loan, amount, payment_mode: 'cash', collected_at: when, ...extra });
const upi = (loan: string, amount: string, when: string, extra: object = {}) => pay(agentA, loan, amount, when, { payment_mode: 'upi', transaction_reference: `DUMMY-${randomUUID().slice(0, 8)}`, ...extra });
const confirm = async (id: string) => { const r = await post(credit, `/collections/${id}/confirm`, { decision: 'posted' }); expect(r.status, r.text).toBe(200); };
/** What is paid on the first instalments, and the savings. */
const paid = async (loan: string) => {
  const rows = await ownerQuery(h, 'SELECT (principal_paid + interest_paid)::text AS n FROM repayment_instalments WHERE loan_id = $1 ORDER BY instalment_no LIMIT 3', [loan]);
  const [v] = await ownerQuery(h, 'SELECT balance::text AS n FROM v_savings WHERE loan_id = $1', [loan]);
  const [bad] = await ownerQuery(h, `SELECT count(*)::int AS n FROM payments p WHERE p.loan_id = $1 AND p.status = 'posted' AND p.amount <>
    coalesce((SELECT sum(credit - debit) FROM loan_ledger g WHERE g.payment_id = p.id AND g.entry_type = 'payment'), 0) + coalesce((SELECT sum(credit - debit) FROM savings_ledger s WHERE s.payment_id = p.id), 0)`, [loan]);
  expect(bad.n).toBe(0);
  return [...rows.map((r) => r.n), `savings ${v.n}`];
};
let n = 0;
/** ₹10,000 in 10 weeks of ₹1,023, given two weeks ago: week 1 was due 7 days ago, week 2 is due today. */
const loanOf = async (daysAgo = 14) => (await activeIndividualLoan(h, { admin, agentA }, { name: `DUMMY Review ${'ABCDEFGHIJ'[n]}`, amount: '10000.00', weeks: 10, disbursedAt: at(-daysAgo), prefix: `RV${n++}` })).loan.id;

beforeAll(async () => {
  h = await startHarness('api_review_final');
  [admin, manager, credit, agentA] = [await adminSession(h), await officeSession(h, 'manager'), await officeSession(h, 'credit'), await agentSession(h, 'agentA')];
}, 180_000);
afterAll(async () => { await h?.close(); });

describe('a payment that is counted later than it was made', () => {
  it('UPI of last week, cash today, then the UPI is confirmed: both weeks are paid and nothing is in savings', async () => {
    const loan = await loanOf();
    const u = (await upi(loan, '1023.00', at(-7))).body.data.payment_id;
    expect(await get(credit, `/collections/quote/${loan}`)).toMatchObject({ due: '2046.00', full: '1023.00', pending_confirmation: '1023.00' });
    expect((await pay(credit, loan, '1023.00', at(0))).status).toBe(201);
    await confirm(u);
    expect(await paid(loan)).toEqual(['1023.00', '1023.00', '0.00', 'savings 0.00']);
  });
  it('the savings given with that UPI stay savings', async () => {
    const loan = await loanOf();
    const u = (await upi(loan, '1123.00', at(-7))).body.data.payment_id;
    await pay(credit, loan, '1023.00', at(0));
    await confirm(u);
    expect(await paid(loan)).toEqual(['1023.00', '1023.00', '0.00', 'savings 100.00']);
  });
  it('without a payment in between nothing changes: week 1 and ₹100 savings, week 2 still to pay', async () => {
    const loan = await loanOf();
    await confirm((await upi(loan, '1123.00', at(-7))).body.data.payment_id);
    expect(await paid(loan)).toEqual(['1023.00', '0.00', '0.00', 'savings 100.00']);
  });
  it('forgotten cash of last week, typed in after the cash of today; the box says the same before it is saved', async () => {
    const loan = await loanOf();
    await pay(credit, loan, '1023.00', at(0));
    expect(await get(credit, `/collections/quote/${loan}?date=${day(-7)}`)).toMatchObject({ due: '1023.00', full: '1023.00', loan: '1023.00', savings: '0.00' });
    expect((await pay(credit, loan, '1023.00', at(-7))).status).toBe(201);
    expect(await paid(loan)).toEqual(['1023.00', '1023.00', '0.00', 'savings 0.00']);
  });
  it('the week after next is never paid without being asked: what is over goes to savings', async () => {
    const loan = await loanOf();
    await pay(credit, loan, '2046.00', at(0));
    await pay(credit, loan, '1023.00', at(-7));
    expect(await paid(loan)).toEqual(['1023.00', '1023.00', '0.00', 'savings 1023.00']);
  });
  it('"Next week too" in a UPI payment still pays the next week; while money waits it cannot be chosen', async () => {
    const loan = await loanOf();
    const u = (await upi(loan, '2046.00', at(-7), { next_payments: 1 })).body.data.payment_id;
    const no = await pay(credit, loan, '1023.00', at(0), { next_payments: 1 });
    expect([no.status, no.body.errors?.[0]]).toEqual([422, { field: 'next_payments', message: '₹2,046 still waits to be checked. Check it first, then pay ahead' }]);
    await pay(credit, loan, '1023.00', at(0));
    await confirm(u);
    expect(await paid(loan)).toEqual(['1023.00', '1023.00', '1023.00', 'savings 0.00']);
  });
});

describe('savings of a loan that runs again', () => {
  it('are not given back, also when the return was approved before', async () => {
    const loan = await loanOf(77);
    const wrong = (await pay(credit, loan, '1023.00', at(-1))).body.data.payment_id;
    expect((await pay(credit, loan, '9307.00', at(0))).body.data).toMatchObject({ loan_status: 'closed', split: { savings: '100.00' } });
    const id = (await post(credit, '/savings/returns', { loan_id: loan })).body.data.id;
    expect((await post(admin, `/savings/returns/${id}/decide`, { decision: 'approved' })).status).toBe(200);
    await post(credit, `/collections/${wrong}/reversal-requests`, { reason: 'DUMMY: another person' });
    const [x] = await ownerQuery(h, 'SELECT id FROM payment_reversals WHERE payment_id = $1', [wrong]);
    expect((await post(admin, `/reversal-requests/${x.id}/decide`, { decision: 'approved' })).status).toBe(200);
    expect((await ownerQuery(h, 'SELECT status FROM loans WHERE id = $1', [loan]))[0].status).toBe('active');
    const no = await post(credit, `/savings/returns/${id}/pay`, { payment_mode: 'cash' });
    expect([no.status, no.body.detail]).toEqual([409, 'The loan is open again, so its savings stay until it is closed']);
    // Paid again, closed again: now they can be given.
    expect((await pay(credit, loan, '1023.00', at(0))).body.data.loan_status).toBe('closed');
    expect((await post(credit, `/savings/returns/${id}/pay`, { payment_mode: 'cash' })).status).toBe(200);
    expect((await get(admin, `/savings/loans/${loan}`)).balance).toBe('0.00');
  });
});

describe('two people in one form', () => {
  it('the second save of "Family and income" is refused, and what the form does not ask for stays', async () => {
    const id = h.ids.customers.direct;
    const put = (s: Session, body: object) => s.agent.put(`/api/v1/customers/${id}/family-income`).set(csrf(s)).send(body);
    const base = (await get(manager, `/customers/${id}`)).income_assessments[0]?.id ?? null;
    const first = await put(agentA, familyIncome({ based_on: base, assets: [{ asset_type: 'land', size_sqft: 1200, description: 'DUMMY field' }] }));
    expect(first.status, first.text).toBe(200);
    const late = await put(manager, familyIncome({ based_on: base, family: [] }));
    expect([late.status, late.body.code]).toEqual([409, 'version_conflict']);
    const now = (await get(manager, `/customers/${id}`)).income_assessments[0].id;
    expect((await put(manager, familyIncome({ based_on: now, assets: [{ asset_type: 'land' }] }))).status).toBe(200);
    expect(await ownerQuery(h, 'SELECT asset_type, size_sqft::float AS size, description FROM customer_assets WHERE customer_id = $1', [id])).toEqual([{ asset_type: 'land', size: 1200, description: 'DUMMY field' }]);
  });
});

describe('a full Aadhaar number in "another document"', () => {
  const page = (text: string) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="600"><rect width="1000" height="600" fill="white"/><text x="80" y="200" font-size="40" font-family="Arial">DUMMY paper of 01/01/2026, 1023 1023</text><text x="80" y="340" font-size="56" font-family="Arial">${text}</text></svg>`)).png().toBuffer();
  const pdf = async (...texts: string[]) => {
    const browser = await chromium.launch({ chromiumSandbox: false });
    const p = await browser.newPage();
    const pictures = await Promise.all(texts.map(page));
    await p.setContent(pictures.map((b) => `<img style="width:100%;page-break-after:always" src="data:image/png;base64,${b.toString('base64')}">`).join(''));
    const out = await p.pdf();
    await browser.close();
    return out;
  };
  const up = async (bytes: Buffer, mime: string) => (await uploadFile(manager, bytes, { mime, name: mime === 'application/pdf' ? 'a.pdf' : 'a.png', classification: 'general' })).put!;
  it('a photo is covered before it is kept', async () => {
    const r = await up(await page('2345 6789 0124'), 'image/png');
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
    const [f] = await ownerQuery(h, 'SELECT id, storage_key, is_encrypted FROM files ORDER BY created_at DESC LIMIT 1');
    await h.built.app.get(AadhaarMaskCheck).assertPaper(await h.built.app.get(FileStorage).open(f), 'image/png', 'test');
  });
  it('a scanned PDF is refused, also when the number is on its second page; other papers pass', async () => {
    expect((await up(await pdf('DUMMY page', '2345 6789 0124'), 'application/pdf')).body.code).toBe('unmasked_aadhaar');
    const fine = await up(await pdf('DUMMY page', 'XXXX XXXX 0124'), 'application/pdf');
    expect(fine.status, JSON.stringify(fine.body)).toBeLessThan(300);
  }, 60_000);
});

describe('rights', () => {
  const custom = async (phone: string, ticks: string[], sees_all: boolean) => {
    const r = await post(admin, '/roles', { name: `DUMMY ${phone}`, ticks, sees_all });
    return r;
  };
  it('a role that sees only its own customers cannot have the Expenses page of the whole company', async () => {
    const r = await custom('own', ['expenses.see'], false);
    expect([r.status, r.body.errors?.[0]?.field]).toEqual([422, 'sees_all']);
    expect((await custom('all', ['expenses.see'], true)).status).toBe(201);
  });
  it('nobody corrects their own attendance, and nobody accepts the Aadhaar of a person they added', async () => {
    await ownerQuery(h, "INSERT INTO role_permissions (role_id, permission_code) SELECT r.id, p.code FROM roles r, permissions p WHERE r.name = 'Branch Manager' AND p.code IN ('attendance.correct','verification.review') ON CONFLICT DO NOTHING");
    const s = await officeSession(h, 'manager');
    const [me] = await ownerQuery(h, "SELECT id FROM users WHERE full_name = 'DUMMY Branch Manager'");
    const own = await s.agent.put(`/api/v1/attendance/${me.id}/${day(0)}`).set(csrf(s)).send({ check_in: '09:00', check_out: null, marked_as: null, reason: 'DUMMY' });
    expect([own.status, own.body.code], own.text).toEqual([403, 'same_person']);
    const w = await post(s, '/walk-ins', { full_name: 'DUMMY Own Walk In', date_of_birth: '1990-01-01', primary_mobile: '9000000777', branch_id: h.ids.branch1, consent: { notice_version: 'DUMMY-v1', language: 'ta', method: 'in_app' } });
    expect(w.status, w.text).toBe(201);
    const mine = await post(s, `/walk-ins/${w.body.data.id}/aadhaar/review`, { decision: 'accept', remarks: 'DUMMY: looks right' });
    expect([mine.status, mine.body.code], mine.text).toEqual([403, 'same_person']);
  });
  it('a masked mobile number cannot be found by trying a part of it', async () => {
    const find = async (q: string) => (await get(credit, `/customers?q=${q}`)).length;
    const [c] = await ownerQuery(h, 'SELECT primary_mobile AS m FROM customers WHERE id = $1', [h.ids.customers.direct]);
    const whole = c.m.slice(-10);
    expect(await find(whole.slice(3, 9))).toBeGreaterThan(0);
    await ownerQuery(h, "DELETE FROM role_permissions WHERE permission_code = 'customer.mobile' AND role_id = (SELECT id FROM roles WHERE name = 'Branch Credit Manager')");
    credit = await officeSession(h, 'credit');
    expect([await find(whole.slice(3, 9)), await find(whole)]).toEqual([0, 1]);
  });
});
