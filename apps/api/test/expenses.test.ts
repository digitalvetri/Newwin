/**
 * C-29: expenses and the monthly profit or loss. DUMMY categories and amounts only.
 * Covers: the credit manager adds, the admin gives the OK and corrects, money kept to 2 decimals, append-only rows corrected by reversal,
 * one correction per entry, month and branch filters, receipt attachment, the audit trail, repeating and automatic
 * expenses, monthly limits, income from the loan ledger, and the same total on the page, in the report and by hand.
 */
import ExcelJS from 'exceljs';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminSession, agentSession, officeSession, ownerQuery, startHarness, startPdfService, type Harness, type Session, uploadFile } from './harness';
import type { AppConfig } from '../src/config/config';
import { DATABASE, type Database } from '../src/db/database';
import { addAutomaticExpense } from '../src/modules/expenses/expenses.queries';
import { ExportsService } from '../src/modules/reports/exports.service';
import { activeIndividualLoan, reauth } from './loan-fixtures';

let h: Harness;
let admin: Session;
let credit: Session;
let agent: Session;
/** Repeating expenses start at most a year back, so the full month tested here is always last month. */
const monthsAgo = (n: number) => { const [y, m] = new Date(Date.now() + 330 * 60_000).toISOString().split('-').map(Number); return new Date(Date.UTC(y!, m! - 1 - n, 1)).toISOString().slice(0, 7); };
const [NOW, M, BEFORE] = [monthsAgo(0), monthsAgo(1), monthsAgo(2)];
const END = new Date(Date.UTC(Number(M.slice(0, 4)), Number(M.slice(5)), 0)).toISOString().slice(0, 10);
let pdf: Awaited<ReturnType<typeof startPdfService>>;
const post = (s: Session, path: string, body: object = {}) => s.agent.post(path).set('X-CSRF-Token', s.csrf).send(body);
const patch = (s: Session, path: string, body: object) => s.agent.patch(path).set('X-CSRF-Token', s.csrf).send(body);
const read = async (s: Session, path: string) => {
  const r = await s.agent.get(`/api/v1${path}`);
  expect(r.status, r.text).toBe(200);
  return r.body.data;
};
/** The Credit Manager adds, the Admin says OK. */
async function counted(body: object): Promise<string> {
  const r = await post(credit, '/api/v1/expenses', body);
  expect(r.status, r.text).toBe(201);
  const ok = await post(admin, `/api/v1/expenses/${r.body.data.id}/decide`, { decision: 'approved' });
  expect(ok.status, ok.text).toBe(200);
  return r.body.data.id;
}

beforeAll(async () => {
  pdf = await startPdfService();
  h = await startHarness('api_expenses', { pdf: { url: pdf.url, timeoutMs: 30000 } } as Partial<AppConfig>);
  admin = await adminSession(h);
  credit = await officeSession(h, 'credit');
  agent = await agentSession(h, 'agentA');
}, 120_000);
afterAll(async () => { await h?.close(); await pdf?.close(); });

describe('expenses and monthly profit and loss (decision 0014)', () => {
  let rent: string;

  it('field agents cannot see or record expenses', async () => {
    expect((await agent.agent.get('/api/v1/expenses?month=2024-01')).status).toBe(403);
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
    const a = await post(credit, '/api/v1/expenses', { branch_id: h.ids.branch1, category_id: rent, expense_date: '2024-01-05', amount: '15000', note: 'DUMMY January rent' });
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    expect(a.body.data.amount).toBe('15000.00');
    expect(a.body.data.status).toBe('waiting');
    // Nothing counts before the Admin's OK.
    expect((await read(admin, '/expenses?month=2024-01')).expenses.total).toBe('0.00');
    expect((await post(admin, `/api/v1/expenses/${a.body.data.id}/decide`, { decision: 'approved' })).status).toBe(200);
    await counted({ branch_id: h.ids.branch2, category_id: rent, expense_date: '2024-01-20', amount: '0.10' });
    await counted({ branch_id: h.ids.branch1, category_id: rent, expense_date: '2024-02-01', amount: '999' });

    const all = await admin.agent.get('/api/v1/expenses?month=2024-01');
    expect(all.status).toBe(200);
    expect(all.body.data.expenses.total).toBe('15000.10');
    expect(all.body.data.entries).toHaveLength(2);
    expect(all.body.data.income.total).toBe('0.00');
    expect(all.body.data.profit).toBe('-15000.10');

    const one = await admin.agent.get(`/api/v1/expenses?month=2024-01&branch_id=${h.ids.branch1}`);
    expect(one.body.data.expenses.total).toBe('15000.00');
  });

  it('refuses a bad amount, an unknown category and a malformed month', async () => {
    expect((await post(credit, '/api/v1/expenses', { branch_id: h.ids.branch1, category_id: rent, expense_date: '2024-01-05', amount: '0' })).status).toBe(422);
    expect((await post(credit, '/api/v1/expenses', { branch_id: h.ids.branch1, category_id: rent, expense_date: '2024-01-05', amount: '10.555' })).status).toBe(422);
    expect((await post(credit, '/api/v1/expenses', { branch_id: h.ids.branch1, category_id: h.ids.branch1, expense_date: '2024-01-05', amount: '10' })).status).toBe(422);
    expect((await admin.agent.get('/api/v1/expenses?month=2027-13')).status).toBe(422);
  });

  it('a mistake is corrected once by a reversing row; rows are never edited or deleted', async () => {
    const id = await counted({ branch_id: h.ids.branch1, category_id: rent, expense_date: '2024-03-10', amount: '500' });
    expect((await post(admin, `/api/v1/expenses/${id}/reverse`, {})).status).toBe(422);
    const r = await post(admin, `/api/v1/expenses/${id}/reverse`, { reason: 'DUMMY entered twice' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.data.amount).toBe('-500.00');
    expect((await post(admin, `/api/v1/expenses/${id}/reverse`, { reason: 'again' })).status).toBe(409);
    expect((await post(admin, `/api/v1/expenses/${r.body.data.id}/reverse`, { reason: 'undo' })).status).toBe(409);

    const march = await admin.agent.get('/api/v1/expenses?month=2024-03');
    expect(march.body.data.expenses.total).toBe('0.00');
    expect(march.body.data.entries.find((x: { id: string }) => x.id === id).is_reversed).toBe(true);

    await expect(ownerQuery(h, "UPDATE expenses SET amount = 1 WHERE id = $1", [id])).rejects.toThrow(/append-only/);
    await expect(ownerQuery(h, 'DELETE FROM expenses WHERE id = $1', [id])).rejects.toThrow(/append-only/);
    const audit = await ownerQuery(h, "SELECT action FROM audit_logs WHERE entity_type = 'expense' AND entity_id = $1 ORDER BY id", [id]);
    expect(audit.map((a) => a.action)).toEqual(['expense.create', 'expense.approve', 'expense.reverse']);
  });

  it('attaches a receipt photo; an unknown file is refused', async () => {
    const png = await sharp({ create: { width: 300, height: 200, channels: 3, background: '#ffffff' } }).png().toBuffer();
    const up = await uploadFile(credit, png, { name: 'receipt.png', classification: 'financial' });
    expect(up.put?.status, JSON.stringify(up.put?.body)).toBe(200);
    const fileId = up.link.body.data.file_id;
    const ok = await post(credit, '/api/v1/expenses', { branch_id: h.ids.branch1, category_id: rent, expense_date: '2024-04-01', amount: '75.50', receipt_file_id: fileId });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    const bad = await post(credit, '/api/v1/expenses', { branch_id: h.ids.branch1, category_id: rent, expense_date: '2024-04-01', amount: '75.50', receipt_file_id: '00000000-0000-4000-8000-000000000000' });
    expect(bad.status).toBe(404);
  });

  it('a deactivated category cannot take new expenses', async () => {
    const c = await post(admin, '/api/v1/expense-categories', { name: 'DUMMY Travel' });
    const off = await admin.agent.patch(`/api/v1/expense-categories/${c.body.data.id}`).set('X-CSRF-Token', admin.csrf).send({ is_active: false });
    expect(off.status).toBe(200);
    expect((await post(credit, '/api/v1/expenses', { branch_id: h.ids.branch1, category_id: c.body.data.id, expense_date: '2024-04-02', amount: '10' })).status).toBe(422);
  });
});

const category = async (code: string): Promise<string> => (await ownerQuery(h, 'SELECT id FROM expense_categories WHERE code = $1', [code]))[0]!.id;
const automatic = (x: Partial<Parameters<typeof addAutomaticExpense>[1]>) =>
  h.built.app.get<Database>(DATABASE).transaction().execute((trx) =>
    addAutomaticExpense(trx, { source: 'salary', source_id: randomUUID(), branch_id: h.ids.branch1, category_code: 'salary', amount: '12000.00', date: END, note: 'DUMMY salary', created_by: admin.userId, ...x }));

describe('C-29: categories', () => {
  it('has the 16 categories from the start; the Admin renames, hides and limits them; one in use cannot be deleted', async () => {
    const list = await read(credit, '/expense-categories');
    const ready = list.filter((c: { code: string | null }) => c.code).map((c: { name: string }) => c.name);
    expect(ready.sort()).toEqual(['Bank charges', 'Credit check charges', 'Electricity', 'Food', 'Internet and phone', 'Legal and licence', 'Marketing', 'Office repair', 'Other', 'Rent', 'Salary', 'Software', 'Staff welfare', 'Stationery and printing', 'Travel and fuel', 'Water']);
    const water = await category('water');
    expect((await patch(admin, `/api/v1/expense-categories/${water}`, { name: 'rent' })).status).toBe(409);
    expect((await patch(admin, `/api/v1/expense-categories/${water}`, { name: 'Water cans' })).body.data).toMatchObject({ name: 'Water cans', code: 'water', is_active: true });
    expect((await patch(credit, `/api/v1/expense-categories/${water}`, { name: 'No' })).status).toBe(403);
    const del = (id: string) => admin.agent.delete(`/api/v1/expense-categories/${id}`).set('X-CSRF-Token', admin.csrf);
    expect((await del(water)).status).toBe(204);
    const used = await category('food');
    await counted({ branch_id: h.ids.branch1, category_id: used, expense_date: '2024-06-02', amount: '40' });
    expect((await del(used)).body.code).toBe('category_in_use');
    expect((await del(await category('salary'))).body.code).toBe('category_in_use');
  });
});

describe('C-29: the OK of the Admin', () => {
  it('a date that has not come yet is refused', async () => {
    const r = await post(credit, '/api/v1/expenses', { branch_id: h.ids.branch1, category_id: await category('other'), expense_date: new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10), amount: '10' });
    expect(r.status).toBe(422);
    expect(r.body.errors).toEqual([expect.objectContaining({ field: 'expense_date', message: 'Cannot be in the future' })]);
  });

  it('counts after OK, never after a no; each entry is answered once; only the Admin answers', async () => {
    // The bill of the test above still waits; it is answered first.
    for (const e of (await read(admin, '/expenses?month=2024-07')).waiting.entries) expect((await post(admin, `/api/v1/expenses/${e.id}/decide`, { decision: 'approved' })).status).toBe(200);
    const add = async (amount: string) => (await post(credit, '/api/v1/expenses', { branch_id: h.ids.branch1, category_id: await category('other'), expense_date: '2024-07-03', amount })).body.data.id as string;
    const [yes, no] = [await add('100'), await add('30')];
    const page = () => read(admin, '/expenses?month=2024-07');
    expect(await page()).toMatchObject({ expenses: { total: '0.00' }, waiting: { count: 2, total: '130.00' } });
    const todo = async () => (await read(admin, '/dashboard/work')).other.find((x: { key: string }) => x.key === 'expenses_to_approve').count;
    expect(await todo()).toBe(2);
    expect((await read(credit, '/dashboard/work')).other.map((x: { key: string }) => x.key)).not.toContain('expenses_to_approve');
    expect((await post(credit, `/api/v1/expenses/${yes}/decide`, { decision: 'approved' })).status).toBe(403);
    // Not counted yet, so there is nothing to correct.
    expect((await post(admin, `/api/v1/expenses/${yes}/reverse`, { reason: 'DUMMY early' })).body.code).toBe('expense_waiting');
    const both = await Promise.all([1, 2].map(() => post(admin, `/api/v1/expenses/${yes}/decide`, { decision: 'approved' })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await post(admin, `/api/v1/expenses/${no}/decide`, { decision: 'rejected' })).status).toBe(422);
    expect((await post(admin, `/api/v1/expenses/${no}/decide`, { decision: 'rejected', reason: 'DUMMY private bill' })).status).toBe(200);
    const m = await page();
    expect(m).toMatchObject({ expenses: { total: '100.00' }, waiting: { count: 0, total: '0.00' }, entries_total: '100.00' });
    expect(m.entries.map((e: { status: string }) => e.status).sort()).toEqual(['counted', 'rejected']);
    expect(await todo()).toBe(0);
  });
});

describe('C-29: monthly limit', () => {
  it('warns at 80% and at 100%, for all branches together, and never blocks', async () => {
    const fuel = await category('travel_fuel');
    expect((await patch(admin, `/api/v1/expense-categories/${fuel}`, { monthly_limit: '1000' })).body.data.monthly_limit).toBe('1000.00');
    const add = async (branch: string, amount: string) => (await post(credit, '/api/v1/expenses', { branch_id: branch, category_id: fuel, expense_date: '2024-08-04', amount })).body.data;
    expect((await add(h.ids.branch1, '799.99')).limit).toBeNull();
    expect((await add(h.ids.branch2, '0.01')).limit).toMatchObject({ level: 'near', percent: 80, used: '800.00' });
    expect((await add(h.ids.branch1, '199.99')).limit).toMatchObject({ level: 'near', percent: 99 });
    const over = await add(h.ids.branch1, '50');
    expect(over).toMatchObject({ status: 'waiting', limit: { level: 'over', percent: 104, used: '1049.99', limit: '1000.00' } });
    expect((await read(admin, `/expenses?month=2024-08&branch_id=${h.ids.branch2}`)).limits).toMatchObject([{ category: 'Travel and fuel', level: 'over' }]);
    expect((await read(admin, '/expenses?month=2024-09')).limits).toEqual([]);
    expect((await patch(admin, `/api/v1/expense-categories/${fuel}`, { monthly_limit: null })).body.data.monthly_limit).toBeNull();
  });
});

describe('C-29: a month with rent, salary and ten other entries', () => {
  const others = ['120.10', '35.00', '999.99', '4.05', '250.00', '18.75', '600.00', '71.20', '1500.00', '0.01'];
  let water: string;

  it('a repeating expense is prepared each month and counts only when the Admin confirms it', async () => {
    const thisMonth = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 7);
    const made = await post(admin, '/api/v1/expense-repeats', { branch_id: h.ids.branch1, category_id: await category('rent'), amount: '15000', paid_to: 'DUMMY Owner', payment_mode: 'bank_transfer', day_of_month: 31, first_month: M });
    expect(made.status, made.text).toBe(201);
    const id = made.body.data.id;
    const prepared = async () => (await read(admin, `/expenses?month=${M}`)).waiting.prepared as { month: string; due_on: string }[];
    const before = await prepared();
    expect(before[0]).toMatchObject({ month: M, due_on: END, amount: '15000.00' });
    expect(before.at(-1)!.month).toBe(thisMonth);
    expect((await read(admin, `/expenses?month=${M}`)).expenses.total).toBe('0.00');
    const confirm = { month: M, expense_date: `${M}-28`, amount: '15250.50', payment_mode: 'bank_transfer' };
    expect((await post(credit, `/api/v1/expense-repeats/${id}/confirm`, confirm)).status).toBe(403);
    const twice = await Promise.all([1, 2].map(() => post(admin, `/api/v1/expense-repeats/${id}/confirm`, confirm)));
    expect(twice.map((r) => r.status).sort(), twice.map((r) => r.text).join()).toEqual([201, 409]);
    expect((await prepared()).map((p) => p.month)).not.toContain(M);
    expect((await post(admin, `/api/v1/expense-repeats/${id}/confirm`, { ...confirm, month: BEFORE })).status).toBe(409);
    expect((await post(admin, `/api/v1/expense-repeats/${id}/skip`, { month: NOW, reason: 'DUMMY free month' })).status).toBe(201);
    expect((await prepared()).map((p) => p.month)).not.toContain(NOW);
    // Stopped: nothing more is prepared. Started again: only from this month on.
    expect((await patch(admin, `/api/v1/expense-repeats/${id}`, { is_active: false })).status).toBe(200);
    expect(await prepared()).toEqual([]);
    expect((await patch(admin, `/api/v1/expense-repeats/${id}`, { is_active: true })).status).toBe(200);
    expect((await prepared()).every((p) => p.month === thisMonth)).toBe(true);
    await patch(admin, `/api/v1/expense-repeats/${id}`, { is_active: false });
  });

  it('a paid salary comes in once, counted, and is not corrected here', async () => {
    const paid = randomUUID();
    const first = await automatic({ source_id: paid });
    const again = await automatic({ source_id: paid });
    expect([first.added, again.added, again.id]).toEqual([true, false, first.id]);
    await expect(automatic({ amount: '0' })).rejects.toThrow(/above zero/);
    expect((await post(admin, `/api/v1/expenses/${first.id}/reverse`, { reason: 'DUMMY no' })).body.code).toBe('expense_salary');
    const row = (await read(admin, `/expenses?month=${M}`)).entries.find((e: { id: string }) => e.id === first.id);
    expect(row).toMatchObject({ source: 'salary', status: 'counted', category: 'Salary', amount: '12000.00' });
  });

  it('gives the same total on the page, in the Excel and PDF report, and added by hand; what waits is in none of them', async () => {
    water = (await post(admin, '/api/v1/expense-categories', { name: 'DUMMY Water' })).body.data.id;
    for (const [i, amount] of others.entries()) await counted({ branch_id: i % 2 ? h.ids.branch1 : h.ids.branch2, category_id: i < 4 ? water : await category('other'), expense_date: `${M}-${String(i + 1).padStart(2, '0')}`, amount, paid_to: 'DUMMY Shop', payment_mode: i % 3 ? 'cash' : 'upi' });
    // An eleventh is a wrong entry, a twelfth still waits: neither changes the total.
    const wrong = await counted({ branch_id: h.ids.branch1, category_id: water, expense_date: `${M}-20`, amount: '777.77' });
    expect((await post(admin, `/api/v1/expenses/${wrong}/reverse`, { reason: 'DUMMY wrong shop' })).status).toBe(201);
    expect((await post(credit, '/api/v1/expenses', { branch_id: h.ids.branch1, category_id: water, expense_date: `${M}-21`, amount: '5000' })).status).toBe(201);
    const paise = ['15250.50', '12000.00', ...others].reduce((t, a) => t + BigInt(a.replace('.', '')), 0n).toString();
    const byHand = `${paise.slice(0, -2)}.${paise.slice(-2)}`;
    expect(byHand).toBe('30849.60');

    const page = await read(admin, `/expenses?month=${M}`);
    expect(page.expenses.total).toBe(byHand);
    expect(page.entries_total).toBe(byHand);
    expect(page.expenses.by_category.map((c: { total: string }) => c.total)).toEqual(['15250.50', '12000.00', '2439.96', '1159.14']);
    const report = await read(admin, `/reports/expenses?from=${M}-01&to=${END}`);
    expect(report.totals).toEqual({ counted: byHand, waiting: '5000.00' });
    expect(report.rows).toHaveLength(14);
    const year = await read(admin, `/expenses/months?to=${NOW}`);
    expect(year).toHaveLength(12);
    expect(year.find((x: { month: string }) => x.month === M).expenses).toBe(byHand);

    const file = async (format: string) => {
      const r = await post(admin, '/api/v1/reports/expenses/export', { format, filters: { from: `${M}-01`, to: END } });
      expect(r.status, r.text).toBe(202);
      await h.built.app.get(ExportsService).drain();
      const job = await read(admin, `/jobs/${r.body.data.job_id}`);
      expect(job.status, JSON.stringify(job)).toBe('ready');
      return (await admin.agent.get(job.download_url).buffer(true).parse((res, done) => { const parts: Buffer[] = []; res.on('data', (c: Buffer) => parts.push(c)); res.on('end', () => done(null, Buffer.concat(parts))); })).body as Buffer;
    };
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await file('xlsx')) as unknown as ArrayBuffer);
    const sheet = wb.getWorksheet('Data')!;
    const column = (sheet.getRow(1).values as string[]).indexOf('Amount');
    let inExcel = 0n;
    // The last row is the total: a formula over the rows above it (C-30).
    const last = sheet.rowCount;
    expect(sheet.getRow(last).getCell(column).value).toMatchObject({ formula: `SUM(${sheet.getColumn(column).letter}2:${sheet.getColumn(column).letter}${last - 1})`, result: Number(byHand) });
    sheet.eachRow((row, n) => { if (n > 1 && n < last) inExcel += BigInt(Math.round(Number(row.getCell(column).value) * 100)); });
    expect(inExcel.toString()).toBe(paise);
    expect((await file('pdf')).subarray(0, 5).toString()).toBe('%PDF-');
    console.log(`[gate] C-29 page ${page.expenses.total} = report ${report.totals.counted} = Excel column ${inExcel} paise = by hand ${byHand}; waiting ${report.totals.waiting} in none`);
  });

  it('filters by date, branch, category, person, mode and status', async () => {
    const at = (q: string) => read(admin, `/expenses?${q}`);
    expect((await at(`from=${M}-01&to=${M}-02`)).entries_total).toBe('155.10');
    expect((await at(`month=${M}&category_id=${water}`)).entries_total).toBe('1159.14');
    expect((await at(`month=${M}&payment_mode=upi`)).entries_total).toBe('724.16');
    expect((await at(`month=${M}&spent_by=${credit.userId}`)).entries_total).toBe('3599.10');
    expect((await at(`month=${M}&expense_status=waiting`)).entries.map((e: { amount: string }) => e.amount)).toEqual(['5000.00']);
    const branch = await at(`month=${M}&branch_id=${h.ids.branch2}`);
    expect(branch.expenses.total).toBe('3470.09');
    // A filter narrows the list, not the boxes: profit is of the whole month.
    expect((await at(`month=${M}&category_id=${water}`)).expenses.total).toBe('30849.60');
    for (const bad of ['', `from=${M}-01`, `month=${M}&from=${M}-01&to=${M}-02`, `from=${M}-05&to=${M}-01`, `from=2020-01-01&to=${M}-01`]) expect((await admin.agent.get(`/api/v1/expenses?${bad}`)).status, bad).toBe(422);
  });
});

describe('C-29: income is money received only', () => {
  it('counts interest and charges from the ledger, less what was taken back; never principal', async () => {
    const manager = await officeSession(h, 'manager');
    const paidOn = new Date(Date.now() + 330 * 60_000 - 8 * 86_400_000).toISOString().slice(0, 10);
    const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
    const { loan } = await activeIndividualLoan(h, { admin, agentA: manager }, { name: 'DUMMY Income Person', amount: '10000.00', weeks: 10, disbursedAt: `${paidOn}T10:00:00+05:30`, prefix: 'EX' });
    const range = `from=${paidOn}&to=${today}`;
    expect((await read(admin, `/expenses?${range}`)).income.total).toBe('0.00');
    const pay = await credit.agent.post('/api/v1/collections').set({ 'X-CSRF-Token': credit.csrf, 'Idempotency-Key': randomUUID() }).send({ client_uuid: randomUUID(), loan_id: loan.id, amount: '1023.00', payment_mode: 'cash', collected_at: new Date().toISOString() });
    expect(pay.status, pay.text).toBe(201);
    const [split] = await ownerQuery(h, "SELECT sum(amount) FILTER (WHERE component = 'interest')::text AS interest, sum(amount)::text AS all FROM payment_allocations WHERE payment_id = $1", [pay.body.data.payment_id]);
    expect(Number(split.interest)).toBeGreaterThan(0);
    expect(split.all).toBe('1023.00');
    expect((await read(admin, `/expenses?${range}`)).income).toMatchObject({ total: split.interest, interest: split.interest, processing: '0.00', document: '0.00', other: '0.00' });

    // Charges cut from the loan, told apart by their words.
    const [d] = await ownerQuery(h, 'SELECT id FROM disbursements WHERE loan_id = $1', [loan.id]);
    for (const [narration, credited] of [['Processing charge taken at payout', '50.00'], ['Document charge taken at payout', '20.50']]) {
      for (const [type, column] of [['fee_demand', 'debit'], ['fee_netted', 'credit']]) await ownerQuery(h, `INSERT INTO loan_ledger (loan_id, posting_id, entry_type, component, ${column}, value_date, disbursement_id, narration, posted_by) VALUES ($1, gen_random_uuid(), $2, 'fee', $3, $4, $5, $6, $7)`, [loan.id, type, credited, today, d.id, narration, credit.userId]);
    }
    const all = await read(admin, `/expenses?${range}`);
    const sum = (Math.round(Number(split.interest) * 100) + 7050) / 100;
    expect(all.income).toMatchObject({ processing: '50.00', document: '20.50', total: sum.toFixed(2) });
    expect(JSON.stringify(all)).not.toMatch(/penalt/i);
    const entries = await read(admin, `/expenses/income?${range}`);
    expect(entries.map((e: { part: string }) => e.part).sort()).toEqual(['document', 'interest', 'processing']);
    // Someone who sees only their own customers does not get this loan.
    expect(await read(await officeSession(h, 'credit', 'own'), `/expenses/income?${range}`)).toEqual([]);
    expect((await read(admin, `/expenses/months?to=${today.slice(0, 7)}&branch_id=${h.ids.branch2}`)).at(-1).income).toBe('0.00');

    // A payment taken back takes its interest back.
    const ask = await post(credit, `/api/v1/collections/${pay.body.data.payment_id}/reversal-requests`, { reason: 'DUMMY wrong loan' });
    expect(ask.status, ask.text).toBe(201);
    await reauth(admin);
    expect((await post(admin, `/api/v1/reversal-requests/${ask.body.data.id}/decide`, { decision: 'approved' })).status).toBe(200);
    expect((await read(admin, `/expenses?${range}`)).income).toMatchObject({ interest: '0.00', total: '70.50' });
  });
});
