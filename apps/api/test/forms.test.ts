/**
 * C-24 and C-26: the forms make themselves at the submission and the approval, the payout needs both
 * signed papers of the member, and the loan card follows the payments. All people are DUMMY.
 */
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import Decimal from 'decimal.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AppConfig } from '../src/config/config';
import { DocumentsService } from '../src/modules/documents/documents.service';
import { adminSession, agentSession, officeSession, ownerQuery, startHarness, startPdfService, type Harness, type Session } from './harness';
import { activeGroupLoans, approveAndDisburse, cleanFile, completeCustomer, csrf, holdTraining, makeSale, reauth, saveSale, startReview } from './loan-fixtures';

let h: Harness;
let pdf: Awaited<ReturnType<typeof startPdfService>>;
let admin: Session, credit: Session, agentA: Session, agentB: Session;
let app: { appId: string; groupId: string; memberIds: string[]; saleId: string };
const BOTH = ['INCOME_GEN_APPLICATION', 'TAMIL_LOAN_FORM'];

const get = (s: Session, path: string) => s.agent.get(`/api/v1${path}`);
const post = (s: Session, path: string, body: object = {}) => s.agent.post(`/api/v1${path}`).set(csrf(s)).set('Idempotency-Key', randomUUID()).send(body);
const drain = () => h.built.app.get(DocumentsService).drain();
const today = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
const forms = async (s: Session = agentA, id = app.appId) => (await get(s, `/applications/${id}/forms`)).body.data;
const snapshot = async (id: string) => (await ownerQuery(h, 'SELECT data_snapshot AS d FROM generated_documents WHERE id = $1', [id]))[0].d;
const isPdf = async (s: Session, path: string) => {
  const r = await get(s, path).buffer(true).parse((res, cb) => {
    const parts: Buffer[] = [];
    res.on('data', (c: Buffer) => parts.push(c));
    res.on('end', () => cb(null, Buffer.concat(parts)));
  });
  expect(r.status, path).toBe(200);
  expect(r.headers['content-type']).toBe('application/pdf');
  // FORMS_PROOF=<folder> keeps the papers, to look at them.
  if (process.env.FORMS_PROOF) writeFileSync(`${process.env.FORMS_PROOF}/${path.split('/').slice(-2).join('-')}`, r.body as Buffer);
  return (r.body as Buffer).subarray(0, 5).toString() === '%PDF-';
};
const sign = async (id: string) => {
  const r = await post(agentA, `/documents/generated/${id}/signed-copies`, { signer_role: 'borrower', signer_name: 'DUMMY Borrower', signature_method: 'ink', file_id: await cleanFile(h, agentA.userId, 'signed_document'), signed_on: today() });
  expect(r.status, r.text).toBe(201);
};
/** "Money given", by the Branch Credit Manager. */
const give = (loanId: string, at?: string) => post(credit, '/disbursements', { loan_id: loanId, payment_method: 'cash', charges_mode: 'cash', ...(at ? { given_at: at } : {}) });
const sum = (rows: Record<string, string>[], key: string) => rows.reduce((s, r) => s.plus(r[key]!), new Decimal(0)).toFixed(2);

beforeAll(async () => {
  pdf = await startPdfService();
  h = await startHarness('api_forms', { pdf: { url: pdf.url, timeoutMs: 30000 } } as Partial<AppConfig>);
  [admin, credit, agentA, agentB] = [await adminSession(h), await officeSession(h, 'credit'), await agentSession(h, 'agentA'), await agentSession(h, 'agentB')];
  const people = [];
  for (const n of ['One', 'Two', 'Three', 'Four', 'Five']) people.push(await completeCustomer(h, `DUMMY Form ${n}`, 'FRM'));
  const [p] = await ownerQuery(h, "SELECT id FROM loan_products WHERE code = 'DUMMY-GROUP'");
  app = await makeSale(h, agentA, { productId: p.id, name: 'DUMMY Forms Group', members: people.map((x, i) => ({ id: x.id, amount: i === 1 ? '8000.00' : '10000.00', times: 20 })) });
  await drain();
}, 240_000);
afterAll(async () => {
  if (h) await drain();
  await h?.close();
  await pdf?.close();
});

describe('at the submission (C-24)', () => {
  it('makes the full set at once, with the right names and amounts, and nobody switches anything on', async () => {
    const v = await forms();
    expect(v.members.map((m: any) => m.full_name)).toEqual(['One', 'Two', 'Three', 'Four', 'Five'].map((n) => `DUMMY Form ${n}`));
    for (const m of v.members) {
      expect(m.forms.map((f: any) => [f.code, f.status])).toEqual([['INCOME_GEN_APPLICATION', 'ready'], ['TAMIL_LOAN_FORM', 'ready'], ['LOAN_TERMS_SHEET', 'after_approval']]);
    }
    expect(v.group_form.status).toBe('ready');
    const [one, two] = v.members;
    const page1 = await snapshot(two.forms[0].id);
    expect(page1.customer).toMatchObject({ full_name: 'DUMMY Form Two', customer_code: two.customer_code });
    expect(page1.loan).toEqual({ amount_applied: '8000.00', amount_other: true, amount_label: '₹ 8000' });
    expect(page1.ids.aadhaar).toMatch(/^XXXX XXXX \d{4}$/);
    expect(page1.bank).toEqual({});
    // The photo is kept as its file, not copied into the record.
    expect(JSON.stringify(page1)).not.toContain('base64');
    const tamil = await snapshot(one.forms[1].id);
    expect(tamil.form).toMatchObject({ name: 'DUMMY Form One', amount: '10000.00', count: 20, leader: 'DUMMY Form One', sample: false });
    const group = await snapshot(v.group_form.id);
    expect([group.group.total, group.members.map((m: any) => m.amount)]).toEqual(['48000.00', ['10000.00', '8000.00', '10000.00', '10000.00', '10000.00']]);
    const templates = await ownerQuery(h, "SELECT code, status, built_in FROM document_templates WHERE built_in ORDER BY code");
    expect(templates.every((t: any) => t.status === 'active')).toBe(true);
  });

  it('opens each paper, each card and the whole set as PDF', async () => {
    const v = await forms();
    for (const f of [...v.members[0].forms.slice(0, 2), v.group_form]) expect(await isPdf(agentA, `/documents/generated/${f.id}/paper.pdf`)).toBe(true);
    expect(await isPdf(agentA, `/applications/${app.appId}/members/${app.memberIds[0]}/loan-card.pdf`)).toBe(true);
    expect(await isPdf(agentA, `/applications/${app.appId}/forms/all.pdf`)).toBe(true);
  });

  it('is 404 for someone who may not see these people', async () => {
    const v = await forms();
    for (const p of [`/applications/${app.appId}/forms`, `/applications/${app.appId}/forms/all.pdf`, `/applications/${app.appId}/members/${app.memberIds[0]}/loan-card.pdf`, `/documents/generated/${v.members[0].forms[0].id}/paper.pdf`, `/documents/generated/${v.group_form.id}/paper.pdf`]) {
      expect([p, (await get(agentB, p)).status]).toEqual([p, 404]);
    }
    expect((await post(agentB, `/applications/${app.appId}/forms`)).status).toBe(404);
    // A member of another application is not found through this one.
    expect((await get(admin, `/applications/${app.appId}/members/${randomUUID()}/loan-card.pdf`)).status).toBe(404);
  });

  it('asking again makes nothing new', async () => {
    const before = await forms();
    expect((await post(agentA, `/applications/${app.appId}/forms`)).status).toBe(201);
    expect((await forms()).members.map((m: any) => m.forms.map((f: any) => f.document_no))).toEqual(before.members.map((m: any) => m.forms.map((f: any) => f.document_no)));
  });
});

describe('at the approval and the payout', () => {
  let loans: { id: string; name: string }[];
  it('a lower approved amount makes a new Tamil page and keeps the signed old one', async () => {
    const v = await forms();
    for (const m of v.members) for (const f of m.forms.slice(0, 2)) await sign(f.id);
    expect((await forms()).members.every((m: any) => m.forms.slice(0, 2).every((f: any) => f.signed))).toBe(true);
    await holdTraining(h, app.groupId);
    await startReview(h, admin, app.appId);
    loans = await approveAndDisburse(h, { admin }, app.appId, { amount: '10000.00', amounts: ['9000.00', '8000.00'], weeks: 20, disbursedAt: daysAgo(0), prefix: 'FRM', payLater: true });
    await drain();
    const after = await forms();
    const [one, two] = after.members;
    expect(one.forms.map((f: any) => [f.code, f.status, !!f.signed, f.earlier.length])).toEqual([['INCOME_GEN_APPLICATION', 'ready', true, 0], ['TAMIL_LOAN_FORM', 'ready', false, 1], ['LOAN_TERMS_SHEET', 'ready', false, 0]]);
    expect(one.forms[1].earlier[0].signed).not.toBeNull();
    expect((await snapshot(one.forms[1].id)).form.amount).toBe('9000.00');
    // Nothing changed for the second member, so the signed paper stays the one in force.
    expect([two.forms[1].id, !!two.forms[1].signed]).toEqual([v.members[1].forms[1].id, true]);
    expect(after.group_form.document_no).not.toBe(v.group_form.document_no);
    const terms = (await snapshot(one.forms[2].id)).loan;
    expect(new Decimal(terms.amount).plus(terms.interest).toFixed(2)).toBe(terms.to_pay);
    expect(new Decimal(terms.interest).plus(terms.processing_charges).plus(terms.document_charges).toFixed(2)).toBe(terms.all_costs);
  });

  it('refuses the money until both papers of that member are signed, in plain words', async () => {
    await ownerQuery(h, "UPDATE settings SET value = $1::jsonb WHERE key = 'disbursement_required_signed_documents'", [JSON.stringify(BOTH)]);
    await reauth(credit);
    const no = await give(loans[0]!.id);
    expect([no.status, no.body.code]).toEqual([409, 'documents_unsigned']);
    expect(no.text).not.toMatch(/template/i);
    expect((await get(credit, `/disbursements/readiness?loan_id=${loans[0]!.id}`)).body.data.unsigned).toEqual(['TAMIL_LOAN_FORM']);
    await sign((await forms()).members[0].forms[1].id);
    expect((await give(loans[0]!.id)).status).toBe(200);
    expect((await give(loans[1]!.id)).status).toBe(200);
  });
});

describe('the loan card (C-26)', () => {
  it.each([20, 30])('a card of %i weeks adds up exactly and follows the payments', async (weeks) => {
    const { loans, applicationId } = await activeGroupLoans(h, { admin, agentA }, { names: ['A', 'B', 'C', 'D', 'E'].map((n) => `DUMMY Card ${n} ${weeks}`), amount: '10000.00', weeks, disbursedAt: daysAgo(15), groupName: `DUMMY Card Group ${weeks}`, prefix: `CRD${weeks}`, payLater: true });
    const id = loans[0]!.id;
    await reauth(credit);
    await ownerQuery(h, "UPDATE settings SET value = '[]'::jsonb WHERE key = 'disbursement_required_signed_documents'");
    const paidOut = await give(id, daysAgo(15));
    expect(paidOut.status, paidOut.text).toBe(200);
    const card = async () => (await get(agentA, `/loans/${id}/card`)).body.data;
    const c = await card();
    expect(c.rows).toHaveLength(weeks);
    expect(sum(c.rows, 'principal')).toBe('10000.00');
    expect(new Decimal(sum(c.rows, 'principal')).plus(sum(c.rows, 'interest')).toFixed(2)).toBe(sum(c.rows, 'total'));
    expect([c.paid_so_far, c.still_to_pay]).toEqual(['0.00', sum(c.rows, 'total')]);
    // Each row starts with what the row before left.
    c.rows.slice(1).forEach((r: any, i: number) => expect(r.before).toBe(new Decimal(c.rows[i].before).minus(c.rows[i].principal).toFixed(2)));
    const status = (x: any) => x.rows.slice(0, 4).map((r: any) => r.status);
    expect(status(c)).toEqual(['overdue', 'overdue', 'next', 'upcoming']);

    const pay = async (amount: string) => {
      const r = await post(agentA, '/collections', { client_uuid: randomUUID(), loan_id: id, amount, payment_mode: 'cash', collected_at: new Date().toISOString() });
      expect(r.status, r.text).toBe(201);
      return r.body.data.payment_id as string;
    };
    // One payment for the whole first week and 100 of the second.
    const first = new Decimal(c.rows[0].total);
    const both = await pay(first.plus(100).toFixed(2));
    const paid = await card();
    expect(status(paid)).toEqual(['paid', 'part_paid', 'next', 'upcoming']);
    expect(paid.rows[0]).toMatchObject({ paid_on: today(), paid: c.rows[0].total, left: '0.00' });
    expect(paid.rows[0].collected_by).toMatch(/DUMMY/);
    expect([paid.rows[1].paid, paid.rows[1].left]).toEqual(['100.00', new Decimal(c.rows[1].total).minus(100).toFixed(2)]);
    expect(paid.paid_so_far).toBe(first.plus(100).toFixed(2));

    const ask = await post(credit, `/collections/${both}/reversal-requests`, { reason: 'DUMMY: wrong loan' });
    expect(ask.status, ask.text).toBeLessThan(300);
    await reauth(admin);
    const done = await post(admin, `/reversal-requests/${ask.body.data.id}/decide`, { decision: 'approved' });
    expect(done.status, done.text).toBeLessThan(300);
    const back = await card();
    expect(back.rows).toEqual(c.rows);
    expect(back.paid_so_far).toBe('0.00');
    await pay(first.plus(100).toFixed(2));

    expect(await isPdf(agentA, `/loans/${id}/documents/loan-card.pdf`)).toBe(true);
    expect((await get(agentB, `/loans/${id}/card`)).status).toBe(404);
    expect((await forms(agentA, applicationId)).members[0].forms.map((f: any) => f.status)).toEqual(['ready', 'ready', 'ready']);
  });
});

describe('a loan the Tamil wording is not for', () => {
  it('marks the page of an individual loan as a sample and leaves the leader empty', async () => {
    const who = await completeCustomer(h, 'DUMMY Form Alone', 'FRI');
    const [p] = await ownerQuery(h, "SELECT id FROM loan_products WHERE code LIKE 'DUMMY-IND%' LIMIT 1");
    const sale = await makeSale(h, agentA, { kind: 'individual', productId: p.id, members: [{ id: who.id, amount: '10000.00', times: 10 }] });
    await drain();
    const v = await forms(agentA, sale.appId);
    expect([v.group_form, v.members[0].forms[1].sample]).toEqual([null, true]);
    expect((await snapshot(v.members[0].forms[1].id)).form).toMatchObject({ leader: null, sample: true });
    // Nobody may change a sent application, so its papers stay as they are.
    expect((await saveSale(agentA, sale.saleId, { remarks: 'x' })).status).toBeGreaterThanOrEqual(400);
  });
});
