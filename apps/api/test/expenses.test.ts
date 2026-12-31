/**
 * Decision 0014: expenses and the monthly profit and loss. DUMMY categories and amounts only.
 * Covers: the credit manager adds, the admin corrects, money kept to 2 decimals, append-only rows corrected by reversal,
 * one correction per entry, month and branch filters, receipt attachment, and the audit trail.
 */
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminSession, agentSession, officeSession, ownerQuery, startHarness, type Harness, type Session, uploadFile } from './harness';

let h: Harness;
let admin: Session;
let credit: Session;
let credit2: Session;
let agent: Session;
const post = (s: Session, path: string, body: object = {}) => s.agent.post(path).set('X-CSRF-Token', s.csrf).send(body);

beforeAll(async () => {
  h = await startHarness('api_expenses');
  admin = await adminSession(h);
  credit = await officeSession(h, 'credit');
  credit2 = await officeSession(h, 'credit', 2);
  agent = await agentSession(h, 'agentA');
}, 120_000);
afterAll(async () => h?.close());

describe('expenses and monthly profit and loss (decision 0014)', () => {
  let rent: string;

  it('field agents cannot see or record expenses', async () => {
    expect((await agent.agent.get('/api/v1/expenses?month=2027-01')).status).toBe(403);
    expect((await post(agent, '/api/v1/expense-categories', { name: 'DUMMY Rent' })).status).toBe(403);
  });

  it('admin adds categories; names are unique ignoring case', async () => {
    const r = await post(admin, '/api/v1/expense-categories', { name: 'DUMMY Rent' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    rent = r.body.data.id;
    expect((await post(admin, '/api/v1/expense-categories', { name: ' dummy rent ' })).status).toBe(409);
    const list = await admin.agent.get('/api/v1/expense-categories');
    expect(list.body.data.map((c: { name: string }) => c.name)).toContain('DUMMY Rent');
  });

  it('records expenses, totals them per month and branch, and computes profit', async () => {
    const a = await post(credit, '/api/v1/expenses', { branch_id: h.ids.branch1, category_id: rent, expense_date: '2027-01-05', amount: '15000', note: 'DUMMY January rent' });
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    expect(a.body.data.amount).toBe('15000.00');
    expect((await post(credit2, '/api/v1/expenses', { branch_id: h.ids.branch2, category_id: rent, expense_date: '2027-01-20', amount: '0.10' })).status).toBe(201);
    expect((await post(credit, '/api/v1/expenses', { branch_id: h.ids.branch1, category_id: rent, expense_date: '2027-02-01', amount: '999' })).status).toBe(201);

    const all = await admin.agent.get('/api/v1/expenses?month=2027-01');
    expect(all.status).toBe(200);
    expect(all.body.data.expenses.total).toBe('15000.10');
    expect(all.body.data.entries).toHaveLength(2);
    expect(all.body.data.income.total).toBe('0.00');
    expect(all.body.data.profit).toBe('-15000.10');

    const one = await admin.agent.get(`/api/v1/expenses?month=2027-01&branch_id=${h.ids.branch1}`);
    expect(one.body.data.expenses.total).toBe('15000.00');
  });

  it('refuses a bad amount, an unknown category and a malformed month', async () => {
    expect((await post(credit, '/api/v1/expenses', { branch_id: h.ids.branch1, category_id: rent, expense_date: '2027-01-05', amount: '0' })).status).toBe(422);
    expect((await post(credit, '/api/v1/expenses', { branch_id: h.ids.branch1, category_id: rent, expense_date: '2027-01-05', amount: '10.555' })).status).toBe(422);
    expect((await post(credit, '/api/v1/expenses', { branch_id: h.ids.branch1, category_id: h.ids.branch1, expense_date: '2027-01-05', amount: '10' })).status).toBe(422);
    expect((await admin.agent.get('/api/v1/expenses?month=2027-13')).status).toBe(422);
  });

  it('a mistake is corrected once by a reversing row; rows are never edited or deleted', async () => {
    const e = await post(credit, '/api/v1/expenses', { branch_id: h.ids.branch1, category_id: rent, expense_date: '2027-03-10', amount: '500' });
    const id = e.body.data.id;
    expect((await post(admin, `/api/v1/expenses/${id}/reverse`, {})).status).toBe(422);
    const r = await post(admin, `/api/v1/expenses/${id}/reverse`, { reason: 'DUMMY entered twice' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.data.amount).toBe('-500.00');
    expect((await post(admin, `/api/v1/expenses/${id}/reverse`, { reason: 'again' })).status).toBe(409);
    expect((await post(admin, `/api/v1/expenses/${r.body.data.id}/reverse`, { reason: 'undo' })).status).toBe(409);

    const march = await admin.agent.get('/api/v1/expenses?month=2027-03');
    expect(march.body.data.expenses.total).toBe('0.00');
    expect(march.body.data.entries.find((x: { id: string }) => x.id === id).is_reversed).toBe(true);

    await expect(ownerQuery(h, "UPDATE expenses SET amount = 1 WHERE id = $1", [id])).rejects.toThrow(/append-only/);
    await expect(ownerQuery(h, 'DELETE FROM expenses WHERE id = $1', [id])).rejects.toThrow(/append-only/);
    const audit = await ownerQuery(h, "SELECT action FROM audit_logs WHERE entity_type = 'expense' AND entity_id = $1 ORDER BY id", [id]);
    expect(audit.map((a) => a.action)).toEqual(['expense.create', 'expense.reverse']);
  });

  it('attaches a receipt photo; an unknown file is refused', async () => {
    const png = await sharp({ create: { width: 300, height: 200, channels: 3, background: '#ffffff' } }).png().toBuffer();
    const up = await uploadFile(credit, png, { name: 'receipt.png', classification: 'financial' });
    expect(up.put?.status, JSON.stringify(up.put?.body)).toBe(200);
    const fileId = up.link.body.data.file_id;
    const ok = await post(credit, '/api/v1/expenses', { branch_id: h.ids.branch1, category_id: rent, expense_date: '2027-04-01', amount: '75.50', receipt_file_id: fileId });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    const bad = await post(credit, '/api/v1/expenses', { branch_id: h.ids.branch1, category_id: rent, expense_date: '2027-04-01', amount: '75.50', receipt_file_id: '00000000-0000-4000-8000-000000000000' });
    expect(bad.status).toBe(404);
  });

  it('a deactivated category cannot take new expenses', async () => {
    const c = await post(admin, '/api/v1/expense-categories', { name: 'DUMMY Travel' });
    const off = await admin.agent.patch(`/api/v1/expense-categories/${c.body.data.id}`).set('X-CSRF-Token', admin.csrf).send({ is_active: false });
    expect(off.status).toBe(200);
    expect((await post(credit, '/api/v1/expenses', { branch_id: h.ids.branch1, category_id: c.body.data.id, expense_date: '2027-04-02', amount: '10' })).status).toBe(422);
  });
});
