/**
 * NEWWIN_FINAL A5 step 14: two presses, a request that never arrives and an answer that gets lost, on every
 * button that saves money, in the real browser. The money must be in the books once, the page says plainly what
 * happened, and what was typed stays, so pressing again works. DUMMY people only.
 *
 * Proved elsewhere and not repeated: the same key or client ID on /collections, also at the same moment
 * (collections.test.ts), payout and savings with the same key (loans, savings), confirm, repeat month and salary
 * month at the same moment (collections, expenses, salary).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { adminSession, agentSession, DEMO, officeSession, ownerQuery, setSetting, startHarness, type Harness, type Session } from './harness';
import { activeGroupLoans, activeIndividualLoan, csrf, type ActiveLoan } from './loan-fixtures';
import { shot, startScreens, type Page, type Screens } from './screens';

const DAY = 86_400_000;
let h: Harness;
let ui: Screens;
let admin: Session;
let credit: Session;
let agentA: Session;
let loans: ActiveLoan[];
let closing: ActiveLoan;
let unpaid: { applicationId: string; loan: ActiveLoan };
let now: Page | null = null;
const errors: string[] = [];

const one = async (sql: string, params: unknown[] = []) => Number(Object.values((await ownerQuery(h, sql, params))[0]!)[0]);
const rows = (table: string, where = 'true', params: unknown[] = []) => () => one(`SELECT count(*)::int FROM ${table} WHERE ${where}`, params);
const post = (s: Session, path: string, body: object, key?: string) => {
  const r = s.agent.post(`/api/v1${path}`).set(csrf(s));
  return (key ? r.set('Idempotency-Key', key) : r).send(body);
};
const pay = (loan: string, amount: string, extra: object = {}) => post(credit, '/collections', { client_uuid: randomUUID(), loan_id: loan, amount, payment_mode: 'cash', collected_at: new Date().toISOString(), ...extra }, randomUUID());
const open = async (who: string, path: string, width?: number) => {
  now = await ui.open(who, path, width);
  now.on('pageerror', (e) => errors.push(e.message));
  return now;
};
const lost = 'Cannot reach the server. Check the connection and try again.';

/** The line drops once: before the request arrives, or after the server did the work. */
const drop = (p: Page, url: RegExp, when: 'before' | 'after') => p.route(url, async (r) => {
  if (when === 'after') await r.fetch();
  await r.abort();
}, { times: 1 });

/** No request arrives, then an answer is lost, then two quick presses: saved once. */
async function survives(p: Page, o: { button: () => ReturnType<Page['getByRole']>; url: RegExp; saved: () => Promise<number>; kept?: () => Promise<void>; done: () => Promise<unknown>; name: string }) {
  const start = await o.saved();
  await drop(p, o.url, 'before');
  await o.button().click();
  await p.getByText(lost).first().waitFor();
  expect(await o.saved(), `${o.name}: nothing arrived`).toBe(start);
  await o.kept?.();
  await shot(p, `break-lost-${o.name}`);
  await drop(p, o.url, 'after');
  await o.button().click();
  await expect.poll(o.saved, { message: `${o.name}: arrived` }).toBe(start + 1);
  await p.getByText(lost).first().waitFor();
  await o.kept?.();
  await o.button().dblclick();
  await o.done();
  expect(await o.saved(), `${o.name}: pressed again`).toBe(start + 1);
}

/** Every posted payment is loan part + savings part, and the paid columns equal the allocations. */
async function balanced() {
  expect((await ownerQuery(h, `
    SELECT (SELECT count(*)::int FROM payments p WHERE p.status = 'posted' AND p.amount <>
              coalesce((SELECT sum(credit - debit) FROM loan_ledger g WHERE g.payment_id = p.id AND g.entry_type IN ('payment','payment_reversal')), 0) + coalesce((SELECT sum(credit - debit) FROM savings_ledger v WHERE v.payment_id = p.id), 0)) AS payments,
           (SELECT count(*)::int FROM v_savings WHERE balance < 0) AS below_zero,
           (SELECT count(*)::int FROM repayment_instalments i WHERE i.principal_paid + i.interest_paid <> coalesce((SELECT sum(a.amount) FROM payment_allocations a WHERE a.instalment_id = i.id), 0)) AS instalments`))[0]).toEqual({ payments: 0, below_zero: 0, instalments: 0 });
}

beforeAll(async () => {
  h = await startHarness('api_break_double');
  admin = await adminSession(h);
  credit = await officeSession(h, 'credit');
  agentA = await agentSession(h, 'agentA');
  // The test may run at night.
  await setSetting(h, 'contact_hours', { from: '00:00', to: '23:59' });
  const s = { admin, credit, agentA };
  const given = new Date(Date.now() - 7 * DAY).toISOString();
  loans = (await activeGroupLoans(h, s, { names: ['Anbu', 'Bala', 'Chitra', 'Devi', 'Ezhil'].map((x) => `DUMMY Twice ${x}`), amount: '10000.00', weeks: 10, disbursedAt: given, groupName: 'DUMMY Twice', prefix: 'BD' })).loans;
  closing = (await activeIndividualLoan(h, s, { name: 'DUMMY Twice Closing', amount: '10000.00', weeks: 10, disbursedAt: given, prefix: 'BE' })).loan;
  unpaid = await activeIndividualLoan(h, s, { name: 'DUMMY Twice Unpaid', amount: '10000.00', weeks: 10, disbursedAt: given, prefix: 'BF', payLater: true });
  ui = await startScreens(h);
}, 240_000);
afterEach(async (t) => { if (t.task.result?.state === 'fail' && now) await shot(now, `FAILED-${t.task.name.slice(0, 40)}`); });
afterAll(async () => { await ui?.close(); await h?.close(); });

const person = (p: Page, name: string) => p.getByRole('listitem', { name });
const dialog = (p: Page) => p.getByRole('dialog');

describe('Collect', () => {
  it('two presses, a lost request and a lost answer: one payment', async () => {
    const p = await open(DEMO.credit.phone, '/collection?q=Twice Anbu');
    await person(p, 'DUMMY Twice Anbu').getByRole('button', { name: 'Collect' }).click();
    const amount = dialog(p).getByRole('textbox', { name: /^Amount/ });
    await amount.fill('500');
    await survives(p, { name: 'collect', url: /\/collections$/, button: () => dialog(p).getByRole('button', { name: 'Save ₹500' }), saved: rows('payments', 'loan_id = $1', [loans[0]!.id]), kept: async () => expect(await amount.inputValue()).toBe('500'), done: () => p.getByText('DUMMY Twice Anbu paid ₹500').waitFor() });
    await balanced();
    await p.context().close();
  });

  it('after a lost answer, another amount or the box opened again does not hide the first payment', async () => {
    const p = await open(DEMO.credit.phone, '/collection?q=Twice Bala');
    const saved = rows('payments', 'loan_id = $1', [loans[1]!.id]);
    await person(p, 'DUMMY Twice Bala').getByRole('button', { name: 'Collect' }).click();
    const amount = dialog(p).getByRole('textbox', { name: /^Amount/ });
    await amount.fill('1023');
    await drop(p, /\/collections$/, 'after');
    await dialog(p).getByRole('button', { name: 'Save ₹1,023' }).click();
    await p.getByText(lost).waitFor();
    await amount.fill('1000');
    await dialog(p).getByRole('button', { name: 'Save ₹1,000' }).click();
    await dialog(p).getByText(/₹1,023 was entered by DUMMY .* at \d\d:\d\d/).waitFor();
    expect(await saved()).toBe(1);
    await shot(p, 'break-collect-told');
    await p.keyboard.press('Escape');
    // The list behind was read again: this person has paid.
    await person(p, 'DUMMY Twice Bala').waitFor({ state: 'detached' });
    await p.goto(`/collection?collect=${loans[1]!.id}`);
    await dialog(p).getByText(/₹1,023 was already entered today at \d\d:\d\d by/).waitFor();
    expect(await dialog(p).getByRole('button', { name: 'Save' }).isDisabled()).toBe(true);
    expect(await saved()).toBe(1);
    await p.context().close();
  });

  it('one loan on two screens at once: the second is told and saves only when more was really paid', async () => {
    const saved = rows('payments', 'loan_id = $1', [loans[2]!.id]);
    const [a, b] = [await open(DEMO.credit.phone, '/collection?q=Twice Chitra'), await open(DEMO.agentA.phone, '/collection?q=Twice Chitra', 375)];
    for (const p of [a, b]) {
      await person(p, 'DUMMY Twice Chitra').getByRole('button', { name: 'Collect' }).click();
      await dialog(p).getByRole('button', { name: 'Save ₹1,023' }).waitFor();
    }
    await Promise.all([a, b].map((p) => dialog(p).getByRole('button', { name: 'Save ₹1,023' }).click()));
    await expect.poll(saved).toBe(1);
    const told = (p: Page) => dialog(p).getByText(/₹1,023 was entered by DUMMY/);
    const second = await Promise.race([a, b].map((p) => told(p).waitFor().then(() => p)));
    await dialog(second).getByText(/₹1,023 was already entered today/).waitFor();
    expect(await saved()).toBe(1);
    expect(await second.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth')).toBeLessThanOrEqual(1);
    await shot(second, 'break-two-screens');
    // More was really paid: typed again, it is saved, and goes to savings.
    await dialog(second).getByRole('textbox', { name: /^Amount/ }).fill('50');
    await dialog(second).getByRole('button', { name: 'Save ₹50' }).click();
    await second.getByText('DUMMY Twice Chitra paid ₹50').waitFor();
    expect(await saved()).toBe(2);
    expect(await one('SELECT balance FROM v_savings WHERE loan_id = $1', [loans[2]!.id])).toBe(50);
    await balanced();
    await Promise.all([a, b].map((p) => p.context().close()));
  });

  it('the same press sent again is answered with the first result, although the loan has one payment more by now', async () => {
    const key = randomUUID();
    const body = { client_uuid: randomUUID(), loan_id: loans[2]!.id, amount: '10.00', payment_mode: 'cash', collected_at: new Date().toISOString(), payments_before: 2 };
    const first = await post(credit, '/collections', body, key);
    expect(first.status, first.text).toBe(201);
    expect((await post(credit, '/collections', body, key)).body.data).toMatchObject({ payment_id: first.body.data.payment_id, replayed: true });
    expect((await post(credit, '/collections', { ...body, client_uuid: randomUUID() }, randomUUID())).body).toMatchObject({ code: 'loan_changed', status: 409 });
    expect(await rows('payments', 'loan_id = $1', [loans[2]!.id])()).toBe(3);
  });
});

describe('Did not pay, and follow-up', () => {
  it('"Did not pay" is kept once', async () => {
    const p = await open(DEMO.agentA.phone, '/collection?q=Twice Devi', 375);
    await person(p, 'DUMMY Twice Devi').getByRole('button', { name: 'Did not pay' }).click();
    await dialog(p).getByRole('combobox', { name: /^Why/ }).selectOption('hardship');
    const note = dialog(p).getByRole('textbox', { name: 'Note' });
    await note.fill('DUMMY rain, no work');
    await survives(p, { name: 'not-paid', url: /\/not-paid$/, button: () => dialog(p).getByRole('button', { name: 'Save' }), saved: rows('followups', 'loan_id = $1', [loans[3]!.id]), kept: async () => expect(await note.inputValue()).toBe('DUMMY rain, no work'), done: () => dialog(p).waitFor({ state: 'detached' }) });
    await p.context().close();
  });

  it('a follow-up is kept once, and the same words typed again are a new one', async () => {
    const p = await open(DEMO.credit.phone, `/collection?followup=${loans[4]!.id}`);
    const saved = rows('followups', 'loan_id = $1', [loans[4]!.id]);
    const said = dialog(p).getByRole('textbox', { name: 'What was said' });
    const type = async () => { await dialog(p).getByRole('combobox', { name: /^Result/ }).selectOption('not_available'); await said.fill('DUMMY no answer'); };
    await type();
    const button = () => dialog(p).getByRole('button', { name: 'Save follow-up' });
    await survives(p, { name: 'follow-up', url: /\/followups$/, button, saved, kept: async () => expect(await said.inputValue()).toBe('DUMMY no answer'), done: () => dialog(p).getByText('Saved', { exact: true }).waitFor() });
    await type();
    await button().dblclick();
    await expect.poll(saved).toBe(2);
    await dialog(p).getByText('Saved', { exact: true }).waitFor();
    expect(await saved()).toBe(2);
    await p.context().close();
  });
});

describe('Bank or UPI money, and a wrong entry', () => {
  it('"Money received" posts it once; pressed again after a lost answer the page shows it as received', async () => {
    const r = await pay(loans[3]!.id, '1023.00', { payment_mode: 'upi', transaction_reference: 'DUMMYUPI1' });
    expect(r.status, r.text).toBe(201);
    const p = await open(DEMO.admin.phone, '/collection?tab=collected&q=Twice Devi');
    const row = p.getByRole('listitem', { name: /^DUMMY Twice Devi/ });
    await survives(p, { name: 'money-received', url: /\/confirm$/, button: () => row.getByRole('button', { name: 'Money received' }), saved: rows('payment_confirmations', 'payment_id = $1', [r.body.data.payment_id]), done: () => row.getByText('Loan ₹1,023, savings ₹0').waitFor() });
    expect(await row.getByRole('button', { name: 'Money received' }).count()).toBe(0);
    expect(await rows('collection_receipts', 'payment_id = $1', [r.body.data.payment_id])()).toBe(1);
    await balanced();
    await p.context().close();
  });

  it('a wrong entry is reported once and the payment is cancelled once', async () => {
    const [pmt] = await ownerQuery(h, "SELECT id FROM payments WHERE loan_id = $1 AND transaction_reference = 'DUMMYUPI1'", [loans[3]!.id]);
    let p = await open(DEMO.credit.phone, '/collection?tab=collected&q=Twice Devi');
    await p.getByRole('listitem', { name: /^DUMMY Twice Devi/ }).getByRole('button', { name: 'Wrong entry' }).click();
    const reason = dialog(p).getByRole('textbox', { name: /^What is wrong/ });
    await reason.fill('DUMMY another person');
    await survives(p, { name: 'wrong-entry', url: /\/reversal-requests$/, button: () => dialog(p).getByRole('button', { name: 'Send to the Admin' }), saved: rows('payment_reversals', 'payment_id = $1', [pmt!.id]), kept: async () => expect(await reason.inputValue()).toBe('DUMMY another person'), done: () => dialog(p).getByRole('alert').getByText(/already/).waitFor() });
    await p.keyboard.press('Escape');
    await p.getByText(/Wrong entry, with the Admin: DUMMY another person/).waitFor();
    await p.context().close();

    p = await open(DEMO.admin.phone, '/collection?tab=collected&q=Twice Devi');
    const row = p.getByRole('listitem', { name: /^DUMMY Twice Devi/ });
    await survives(p, { name: 'cancel-payment', url: /\/decide$/, button: () => row.getByRole('button', { name: 'Cancel this payment' }), saved: rows('payment_reversals', "payment_id = $1 AND status = 'approved'", [pmt!.id]), done: () => row.getByText('Cancelled: DUMMY another person').waitFor() });
    expect(await one("SELECT coalesce(sum(credit - debit), 0) FROM loan_ledger WHERE payment_id = $1 AND entry_type IN ('payment', 'payment_reversal')", [pmt!.id])).toBe(0);
    await balanced();
    await p.context().close();
  });
});

describe('Payout', () => {
  it('"Money given" pays once', async () => {
    const p = await open(DEMO.credit.phone, `/disbursement/applications/${unpaid.applicationId}`);
    await p.getByRole('button', { name: 'Give money' }).click();
    const charges = dialog(p).getByRole('combobox', { name: /received by/ });
    await dialog(p).getByRole('button', { name: 'Money given' }).waitFor();
    if (await charges.count()) await charges.selectOption('cash');
    await survives(p, { name: 'payout', url: /\/disbursements$/, button: () => dialog(p).getByRole('button', { name: 'Money given' }), saved: rows('disbursements', "loan_id = $1 AND status = 'successful'", [unpaid.loan.id]), done: () => p.getByText('Paid 1 of 1').waitFor() });
    expect(await one("SELECT sum(debit) FROM loan_ledger WHERE loan_id = $1 AND entry_type = 'disbursement'", [unpaid.loan.id])).toBe(10000);
    await p.context().close();
  });
});

describe('Savings', () => {
  it('ask, approve and give back: each once', async () => {
    const r = await pay(closing.id, '10330.00', { next_payments: 9 });
    expect(r.body.data, r.text).toMatchObject({ loan_status: 'closed', split: { savings: '100.00' } });
    const saved = (status: string) => rows('savings_returns', 'loan_id = $1 AND status = $2', [closing.id, status]);
    const row = (p: Page) => p.getByRole('listitem', { name: 'DUMMY Twice Closing' });

    let p = await open(DEMO.credit.phone, '/collection');
    await survives(p, { name: 'savings-ask', url: /\/savings\/returns$/, button: () => row(p).getByRole('button', { name: 'Ask to give back' }), saved: saved('requested'), done: () => row(p).getByText('With the Admin').waitFor() });
    await p.context().close();

    p = await open(DEMO.admin.phone, '/collection');
    await survives(p, { name: 'savings-approve', url: /\/decide$/, button: () => row(p).getByRole('button', { name: 'Approve', exact: true }), saved: saved('approved'), done: () => row(p).getByText('Approved, to give back').waitFor() });
    await p.context().close();

    p = await open(DEMO.credit.phone, '/collection');
    await row(p).getByRole('button', { name: 'Give back' }).click();
    await dialog(p).getByRole('combobox', { name: /^How/ }).selectOption('upi');
    const ref = dialog(p).getByRole('textbox', { name: /^Reference/ });
    await ref.fill('DUMMYBACK1');
    await survives(p, { name: 'savings-pay', url: /\/pay$/, button: () => dialog(p).getByRole('button', { name: 'Money given back' }), saved: rows('savings_ledger', "loan_id = $1 AND entry_type = 'returned'", [closing.id]), kept: async () => expect(await ref.inputValue()).toBe('DUMMYBACK1'), done: () => row(p).waitFor({ state: 'detached' }) });
    expect(await one('SELECT balance FROM v_savings WHERE loan_id = $1', [closing.id])).toBe(0);
    await balanced();
    await p.context().close();
  });
});

describe('Expenses', () => {
  it('an expense is saved once and its OK counts once', async () => {
    let p = await open(DEMO.credit.phone, '/expenses');
    const saved = rows('expenses', "paid_to = 'DUMMY Shop Twice'");
    await p.getByRole('button', { name: '+ Add expense' }).click();
    await dialog(p).getByRole('combobox', { name: /^Category/ }).selectOption({ index: 1 });
    await dialog(p).getByRole('textbox', { name: /^Amount/ }).fill('9,000');
    const to = dialog(p).getByRole('textbox', { name: /^Paid to/ });
    await to.fill('DUMMY Shop Twice');
    await dialog(p).getByRole('combobox', { name: /^Branch/ }).selectOption({ index: 1 });
    await dialog(p).getByRole('combobox', { name: /^Paid by/ }).selectOption({ index: 1 });
    await survives(p, { name: 'expense', url: /\/expenses$/, button: () => dialog(p).getByRole('button', { name: 'Save expense' }), saved, kept: async () => expect(await to.inputValue()).toBe('DUMMY Shop Twice'), done: () => p.getByText('Saved. It waits for the Admin’s OK').waitFor() });
    await p.context().close();

    p = await open(DEMO.admin.phone, '/expenses');
    const [e] = await ownerQuery(h, "SELECT id FROM expenses WHERE paid_to = 'DUMMY Shop Twice'");
    await survives(p, { name: 'expense-ok', url: /\/decide$/, button: () => p.getByRole('button', { name: 'OK', exact: true }), saved: rows('expense_decisions', 'expense_id = $1', [e!.id]), done: () => p.getByRole('button', { name: 'OK', exact: true }).waitFor({ state: 'detached' }) });
    // "Wrong entry": one correction.
    await p.getByRole('button', { name: /^Wrong entry|^Correct/ }).filter({ visible: true }).first().click();
    await dialog(p).getByRole('textbox', { name: /^Reason/ }).fill('DUMMY typed wrongly');
    await survives(p, { name: 'expense-wrong', url: /\/reverse$/, button: () => dialog(p).getByRole('button', { name: 'Mark as wrong entry' }), saved: rows('expenses', 'reverses_expense_id = $1', [e!.id]), done: () => dialog(p).getByText('This entry has already been corrected').waitFor() });
    expect(await one("SELECT sum(amount) FROM expenses WHERE paid_to = 'DUMMY Shop Twice'")).toBe(0);
    await p.context().close();
  });

  it('a repeating expense is added once, and its month is confirmed once', async () => {
    const p = await open(DEMO.admin.phone, '/expenses');
    await p.getByRole('button', { name: 'Repeating expenses' }).click();
    const form = dialog(p);
    await form.getByRole('combobox', { name: /^Category/ }).selectOption({ index: 1 });
    await form.getByRole('textbox', { name: /^Amount/ }).fill('1200');
    await form.getByRole('textbox', { name: /^Paid to/ }).fill('DUMMY Owner Twice');
    await form.getByRole('combobox', { name: /^Branch/ }).selectOption({ index: 1 });
    await form.getByRole('combobox', { name: /^Paid by/ }).selectOption({ index: 1 });
    await survives(p, { name: 'repeat', url: /\/expense-repeats$/, button: () => form.getByRole('button', { name: 'Add repeating expense' }), saved: rows('expense_repeats', "paid_to = 'DUMMY Owner Twice'"), kept: async () => expect(await form.getByRole('textbox', { name: /^Paid to/ }).inputValue()).toBe('DUMMY Owner Twice'), done: () => form.getByText('DUMMY Owner Twice').waitFor() });
    await p.keyboard.press('Escape');
    await p.getByRole('button', { name: 'Confirm', exact: true }).click();
    await survives(p, { name: 'repeat-confirm', url: /\/confirm$/, button: () => dialog(p).getByRole('button', { name: 'Confirm', exact: true }), saved: rows('expenses', "paid_to = 'DUMMY Owner Twice'"), done: () => dialog(p).getByText('This month is already entered or skipped').waitFor() });
    await p.context().close();
  });
});

describe('Salary', () => {
  it('an advance is saved once, cancelled once, and the month is paid once', async () => {
    const month = '2026-11';
    await ownerQuery(h, "UPDATE users SET joining_date = '2026-01-01'");
    await ownerQuery(h, "INSERT INTO attendance_rules (valid_from, office_start, late_minutes, full_day_hours, half_day_hours, weekly_off, set_by) VALUES ('2026-10-01','09:30',15,8,4,'{0}',$1)", [h.ids.adminId]);
    await ownerQuery(h, `INSERT INTO attendance_days (user_id, work_date, check_in_at, check_out_at)
      SELECT $1, d::date, (d::date + time '04:00') AT TIME ZONE 'UTC', (d::date + time '12:30') AT TIME ZONE 'UTC' FROM generate_series('2026-11-01'::date, '2026-11-30'::date, '1 day') d WHERE extract(dow FROM d) <> 0`, [h.ids.agentA]);
    const rate = await post(admin, `/salary/people/${h.ids.agentA}/rates`, { from_month: month, monthly_salary: '18000.00', allowances: '0', deductions: '0', pf: null, esi: null, professional_tax: null, leave_paid: false });
    expect(rate.status, rate.text).toBe(201);
    const p = await open(DEMO.admin.phone, `/salary?person=${h.ids.agentA}`);
    const saved = rows('salary_advances', 'user_id = $1 AND cancels_id IS NULL', [h.ids.agentA]);
    const add = async () => {
      await dialog(p).getByRole('button', { name: 'Add advance' }).click();
      await dialog(p).getByLabel(/^Given on/).fill('2026-11-20');
      await dialog(p).getByRole('textbox', { name: /^Amount/ }).fill('2000');
      await dialog(p).getByRole('combobox', { name: /^Given by/ }).selectOption('cash');
    };
    await add();
    await survives(p, { name: 'advance', url: /\/advances$/, button: () => dialog(p).getByRole('button', { name: 'Save advance' }), saved, kept: async () => expect(await dialog(p).getByRole('textbox', { name: /^Amount/ }).inputValue()).toBe('2000'), done: () => dialog(p).getByText('Advances, ₹2,000 open').waitFor() });
    // The form opened again is a new advance, also with the same words. Two quick presses are one.
    await add();
    await dialog(p).getByRole('button', { name: 'Save advance' }).dblclick();
    await dialog(p).getByText('Advances, ₹4,000 open').waitFor();
    expect(await saved()).toBe(2);
    await dialog(p).getByRole('button', { name: /^Wrong entry, ₹2,000/ }).first().click();
    await dialog(p).getByRole('textbox', { name: /^Reason/ }).fill('DUMMY entered twice');
    await survives(p, { name: 'advance-cancel', url: /\/cancel$/, button: () => dialog(p).getByRole('button', { name: 'Cancel this advance' }), saved: rows('salary_advances', 'user_id = $1 AND cancels_id IS NOT NULL', [h.ids.agentA]), done: () => dialog(p).getByText('This entry has already been corrected').waitFor() });

    await p.goto(`/salary?month=${month}`);
    await p.getByRole('button', { name: 'Mark as paid' }).click();
    await dialog(p).getByRole('combobox', { name: /^Paid by/ }).selectOption('bank');
    await dialog(p).getByRole('combobox', { name: /^Branch/ }).selectOption({ index: 1 });
    await survives(p, { name: 'salary', url: /\/pay$/, button: () => dialog(p).getByRole('button', { name: 'Mark as paid' }), saved: rows('salary_months'), done: () => dialog(p).getByText(/The salaries of this month are paid and locked/).waitFor() });
    expect(await rows('expenses', "source = 'salary'")()).toBe(1);
    await p.keyboard.press('Escape');
    await p.getByText('Paid and locked').waitFor();
    await p.context().close();
  });
});

describe('without the browser', () => {
  it('the new keys: the same key again saves nothing, another content is refused, a wrong key is refused', async () => {
    const [c] = await ownerQuery(h, "SELECT id FROM expense_categories WHERE code = 'other'");
    const cases: [Session, string, Record<string, unknown>, Record<string, unknown>, string][] = [
      [credit, '/expenses', { expense_date: '2026-12-01', category_id: c!.id, amount: '10.00', paid_to: 'DUMMY Key', branch_id: h.ids.branch1, payment_mode: 'cash' }, { amount: '11.00' }, 'expenses'],
      [admin, '/expense-repeats', { category_id: c!.id, branch_id: h.ids.branch1, amount: '10.00', paid_to: 'DUMMY Key', payment_mode: 'cash', day_of_month: 1, first_month: '2026-12' }, { amount: '11.00' }, 'expense_repeats'],
      [admin, `/salary/people/${h.ids.agentB}/advances`, { given_on: '2026-12-01', amount: '10.00', mode: 'cash', note: '' }, { amount: '11.00' }, 'salary_advances'],
      [credit, '/collections/not-paid', { loan_id: loans[4]!.id, reason: 'other' }, { reason: 'dispute' }, 'followups'],
      [credit, '/followups', { loan_id: loans[4]!.id, channel: 'phone', outcome: 'other', contacted_at: new Date().toISOString() }, { channel: 'visit' }, 'followups'],
    ];
    for (const [s, path, body, change, table] of cases) {
      const key = randomUUID();
      const n = await rows(table)();
      const [a, b] = await Promise.all([post(s, path, body, key), post(s, path, body, key)]);
      expect([a.status, b.status], `${path} ${a.text} ${b.text}`).toEqual([201, 201]);
      expect(b.body.data.id, path).toBe(a.body.data.id);
      expect(await rows(table)(), path).toBe(n + 1);
      expect((await post(s, path, { ...body, ...change }, key)).body, path).toMatchObject({ code: 'idempotency_mismatch' });
      expect((await post(s, path, body, 'x')).status, path).toBe(400);
      expect(await rows(table)(), path).toBe(n + 1);
    }
  });

  it('no page threw an error', () => { expect(errors).toEqual([]); });
});
