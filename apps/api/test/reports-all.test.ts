/**
 * NEWWIN_FINAL C-30: every report runs, is filtered and exported; every total is compared with the rows
 * added up here and with a query written here. Daily Collection equals the boxes of the dashboard. DUMMY data only.
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REPORT_CODES, REPORT_NEEDS, REPORT_TITLES, REPORTS, type ReportCode, type ReportResult } from '@newwin/contracts';
import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Principal } from '../src/common/access';
import type { AppConfig } from '../src/config/config';
import { FiguresService } from '../src/modules/collections/figures.service';
import { ExportsService } from '../src/modules/reports/exports.service';
import { adminSession, agentSession, officeSession, ownerQuery, startHarness, startPdfService, type Harness, type Session } from './harness';
import { csrf } from './loan-fixtures';
import { addDays, istToday, reportData, type ReportData } from './report-fixtures';

let h: Harness;
let pdf: Awaited<ReturnType<typeof startPdfService>>;
let [admin, credit, manager, agentA, agentB]: Session[] = [];
let data: ReportData;
const today = istToday();
const from = addDays(today, -21);
const dir = mkdtempSync(join(tmpdir(), 'newwin-reports-'));

const get = (s: Session, path: string) => s.agent.get(`/api/v1${path}`);
async function report(s: Session, code: string, q: Record<string, string> = {}): Promise<ReportResult> {
  const r = await get(s, `/reports/${code}?${new URLSearchParams({ from, to: today, ...q })}`);
  expect(r.status, `${code} ${r.text.slice(0, 300)}`).toBe(200);
  return r.body.data;
}
/** Adds up in paise, without the code under test. */
const paise = (v: unknown) => BigInt(String(v ?? '0').includes('.') ? String(v).replace('.', '') : `${v ?? 0}00`);
const text = (n: bigint) => `${n < 0n ? '-' : ''}${String(n < 0n ? -n : n).padStart(3, '0').replace(/(\d\d)$/, '.$1')}`;
const addUp = (rows: Record<string, unknown>[], key: string) => text(rows.reduce((t, x) => t + paise(x[key]), 0n));
const one = async (sql: string, params: unknown[] = []) => String((await ownerQuery(h, `SELECT (${sql})::text AS v`, params))[0].v);
const everyone = () => ({ userId: h.ids.adminId, seesAll: true, permissions: new Set() }) as unknown as Principal;

async function exported(s: Session, code: string, format: 'xlsx' | 'pdf', filters: object = { from, to: today }) {
  const r = await s.agent.post(`/api/v1/reports/${code}/export`).set(csrf(s)).send({ format, filters });
  expect(r.status, `${code} ${r.text}`).toBe(202);
  await h.built.app.get(ExportsService).drain();
  const job = (await get(s, `/jobs/${r.body.data.job_id}`)).body.data;
  expect(job.status, `${code} ${JSON.stringify(job)}`).toBe('ready');
  const f = await s.agent.get(job.download_url).buffer(true).parse((res, done) => { const parts: Buffer[] = []; res.on('data', (c: Buffer) => parts.push(c)); res.on('end', () => done(null, Buffer.concat(parts))); });
  expect(f.status).toBe(200);
  return f.body as Buffer;
}
const sheetOf = async (bytes: Buffer) => {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(bytes as unknown as ArrayBuffer);
  return wb;
};
function pdfOf(bytes: Buffer, name: string) {
  const file = join(dir, `${name}.pdf`);
  writeFileSync(file, bytes);
  if (process.env.SCREENSHOTS) { mkdirSync(process.env.SCREENSHOTS, { recursive: true }); writeFileSync(join(process.env.SCREENSHOTS, `${name}.pdf`), bytes); }
  const info = execFileSync('pdfinfo', [file], { encoding: 'utf8', maxBuffer: 1e9 });
  return {
    pages: Number(/Pages:\s+(\d+)/.exec(info)![1]),
    size: /Page size:\s+([\d.]+) x ([\d.]+)/.exec(info)!.slice(1).map((n) => Math.round(Number(n))),
    text: execFileSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8', maxBuffer: 1e9 }),
    /** Right edge of the last word of each page, in points. */
    right: Math.max(...[...execFileSync('pdftotext', ['-bbox', file, '-'], { encoding: 'utf8', maxBuffer: 1e9 }).matchAll(/xMax="([\d.]+)"/g)].map((x) => Number(x[1]))),
  };
}

beforeAll(async () => {
  pdf = await startPdfService();
  h = await startHarness('api_reports_all', { pdf: { url: pdf.url, timeoutMs: 30000 } } as Partial<AppConfig>);
  [admin, credit, manager, agentA, agentB] = [await adminSession(h), await officeSession(h, 'credit'), await officeSession(h, 'manager'), await agentSession(h, 'agentA'), await agentSession(h, 'agentB')];
  data = await reportData(h, { admin, credit, agentA });
}, 300_000);
afterAll(async () => {
  await h?.built.app.get(ExportsService).drain();
  await h?.close();
  await pdf?.close();
  rmSync(dir, { recursive: true, force: true });
});

const DUE = "repayment_instalments i JOIN repayment_schedules s ON s.id = i.schedule_id AND s.is_current JOIN loans l ON l.id = i.loan_id";
/** Column → the same figure from a query of its own. $1 and $2 are the dates. */
const BY_HAND: Record<ReportCode, Record<string, string>> = {
  daily_collection: {
    amount: "SELECT coalesce(sum(p.amount) FILTER (WHERE p.status IN ('posted','reversed')), 0) - (SELECT coalesce(sum(q.amount), 0) FROM payment_reversals x JOIN payments q ON q.id = x.payment_id WHERE x.status = 'approved' AND (x.decided_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1 AND $2) FROM payments p WHERE (p.collected_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1 AND $2",
    to_check: "SELECT sum(amount) FROM payments WHERE status = 'pending_confirmation' AND (collected_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1 AND $2",
    savings: "SELECT sum(credit - debit) FROM savings_ledger WHERE entry_type LIKE 'collected%' AND value_date BETWEEN $1 AND $2",
  },
  weekly_collection: {},
  collection_by_agent: { collection: `SELECT sum(i.total_due) FROM ${DUE} WHERE i.due_date BETWEEN $1 AND $2 AND l.status IN ('active','closed')`, savings_collection: `SELECT sum(l.usual_savings) FROM ${DUE} WHERE i.due_date BETWEEN $1 AND $2 AND l.status IN ('active','closed')` },
  collection_by_center: { collected: "SELECT sum(credit - debit) FROM loan_ledger WHERE entry_type IN ('payment','payment_reversal') AND value_date BETWEEN $1 AND $2" },
  part_paid: { part_left: `SELECT sum(i.total_due - i.principal_paid - i.interest_paid) FROM ${DUE} WHERE l.status = 'active' AND i.due_date <= $2 AND $1 < $2 AND i.principal_paid + i.interest_paid > 0 AND i.principal_paid + i.interest_paid < i.total_due` },
  promise_to_pay: { promised_amount: "SELECT sum(promised_amount) FROM followups WHERE outcome = 'promise_to_pay' AND $1 < $2" },
  advance: { ahead: `SELECT coalesce(sum(i.principal_paid + i.interest_paid), 0) FROM ${DUE} WHERE l.status = 'active' AND i.due_date > $2 AND $1 < $2` },
  sales: { requested: "SELECT sum(m.requested_amount) FROM application_members m JOIN loan_applications a ON a.id = m.application_id WHERE a.status <> 'draft' AND (a.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1 AND $2" },
  disbursement: { amount: "SELECT sum(debit - credit) FROM loan_ledger WHERE component = 'principal' AND entry_type IN ('disbursement','disbursement_reversal') AND value_date BETWEEN $1 AND $2" },
  active_loan: { principal_outstanding: "SELECT sum(g.debit - g.credit) FROM loan_ledger g JOIN loans l ON l.id = g.loan_id WHERE l.status = 'active' AND g.component = 'principal' AND $1 < $2" },
  closed_loan: { principal_paid: "SELECT sum(g.credit) FROM loan_ledger g JOIN loans l ON l.id = g.loan_id WHERE l.status = 'closed' AND g.component = 'principal' AND g.entry_type = 'payment' AND $1 < $2" },
  loans_by_product: { principal_outstanding: "SELECT sum(debit - credit) FROM loan_ledger WHERE component = 'principal' AND value_date <= $2 AND $1 < $2", disbursed: "SELECT sum(debit - credit) FROM loan_ledger WHERE component = 'principal' AND entry_type IN ('disbursement','disbursement_reversal') AND value_date BETWEEN $1 AND $2" },
  group_report: { principal_outstanding: "SELECT sum(g.debit - g.credit) FROM loan_ledger g JOIN loans l ON l.id = g.loan_id WHERE l.group_id IS NOT NULL AND g.component = 'principal' AND $1 < $2" },
  // A UPI payment that waits to be checked and covers all that is late keeps the loan off the list (C-28).
  overdue: { overdue_amount: `SELECT sum(late) FROM (SELECT l.id, sum(i.total_due - i.principal_paid - i.interest_paid) AS late FROM ${DUE} WHERE l.status = 'active' AND i.due_date < $2 AND $1 < $2 GROUP BY l.id) x WHERE late > coalesce((SELECT sum(amount) FROM payments p WHERE p.loan_id = x.id AND p.status = 'pending_confirmation'), 0)` },
  followup: { promised_amount: "SELECT sum(promised_amount) FROM followups WHERE (contacted_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1 AND $2" },
  savings: { closing: 'SELECT sum(credit - debit) FROM savings_ledger WHERE value_date <= $2 AND $1 < $2' },
  financial_summary: { closing: "SELECT sum(debit - credit) FROM loan_ledger WHERE value_date <= $2 AND $1 < $2" },
  income_expenses: { income: "SELECT sum(credit - debit) FROM loan_ledger WHERE (component = 'interest' AND entry_type LIKE 'payment%' OR component = 'fee' AND entry_type IN ('fee_netted','fee_received','fee_received_reversal')) AND value_date BETWEEN $1 AND $2", expense: "SELECT sum(amount) FROM expenses WHERE expense_date BETWEEN $1 AND $2" },
  expenses_by_category: { amount: "SELECT sum(amount) FROM expenses WHERE expense_date BETWEEN $1 AND $2" },
  charges: { amount: "SELECT sum(credit - debit) FROM loan_ledger WHERE component = 'fee' AND entry_type IN ('fee_netted','fee_received','fee_received_reversal') AND value_date BETWEEN $1 AND $2" },
  expenses: { amount: "SELECT sum(amount) FROM expenses WHERE expense_date BETWEEN $1 AND $2" },
  customers: { principal_outstanding: "SELECT sum(debit - credit) FROM loan_ledger WHERE component = 'principal' AND $1 < $2" },
  enrolment: {},
  attendance: {},
  salary: {},
};

describe('every report', () => {
  it.each(REPORT_CODES)('%s: runs, and its total row is the rows added up and the query written here', async (code) => {
    const r = await report(admin!, code);
    expect(r.title).toBe(REPORT_TITLES[code]);
    expect(r.rows.length, 'the DUMMY data has something for each report').toBeGreaterThan(0);
    expect(r.rows).toHaveLength(r.row_count);
    expect(r.figures.length).toBeGreaterThanOrEqual(code === 'advance' ? 2 : 1);
    for (const c of r.columns) for (const x of r.rows) expect(x, `${code}.${c.key}`).toHaveProperty(c.key);
    for (const c of r.columns.filter((x) => x.sum)) {
      const byRows = addUp(r.rows, c.key);
      expect(c.type === 'money' ? r.column_totals[c.key] : `${r.column_totals[c.key]}.00`, `${code}.${c.key}`).toBe(byRows);
    }
    for (const [key, sql] of Object.entries(BY_HAND[code])) expect(r.column_totals[key], `${code}.${key}`).toBe(text(paise(await one(`SELECT coalesce((${sql}), 0)::numeric(14,2)`, [from, today]))));
    // What the page shows is for people: no code, no empty label.
    expect(r.filter_words.length).toBeGreaterThan(0);
    for (const [k, v] of r.filter_words) expect(`${k}${v}`).not.toMatch(/_|null|undefined/);
    if (r.chart) for (const p of r.chart.points) expect(p.label).not.toMatch(/_|null/);
  });

  it('counts people as the lists do', async () => {
    const n = (code: string, sql: string) => Promise.all([report(admin!, code), one(sql)]).then(([r, v]) => expect(r.row_count, code).toBe(Number(v)));
    await n('customers', "SELECT count(*) FROM customers WHERE status IN ('active','inactive')");
    await n('enrolment', "SELECT count(*) FROM customers WHERE status <> 'merged'");
    await n('group_report', 'SELECT count(*) FROM groups');
    await n('closed_loan', "SELECT count(*) FROM loans WHERE status = 'closed'");
    const salary = await report(admin!, 'salary');
    expect(salary.rows).toHaveLength(1);
    const attendance = await report(admin!, 'attendance', { from: addDays(today, -1), to: today });
    expect(attendance.rows.some((x) => Object.values(x).includes(1))).toBe(true);
  });
});

describe('Daily Collection is the dashboard', () => {
  const FIVE = [['collection', 'due_on_date'], ['collected', 'net_collected'], ['savings_collection', 'savings_due'], ['savings_collected', 'savings_collected'], ['overall', 'overall_collected']] as const;
  it('in all five figures, for one day, for many days and for each filter', async () => {
    const service = h.built.app.get(FiguresService);
    const sets: [string, string, string, Record<string, string>][] = [
      ['today', today, today, {}], ['yesterday', addDays(today, -1), addDays(today, -1), {}], ['three weeks', from, today, {}],
      ['branch 1', from, today, { branch_id: h.ids.branch1 }], ['branch 2', from, today, { branch_id: h.ids.branch2 }], ['the group', from, today, { group_id: data.groupId }],
      ['Field Executive A', from, today, { agent_id: h.ids.agentA }], ['alone', from, today, { loan_type: 'individual' }],
    ];
    for (const [name, a, b, f] of sets) {
      const days = await service.days(everyone(), f, a, b);
      const r = await report(admin!, 'daily_collection', { from: a, to: b, ...f });
      const agents = await report(admin!, 'collection_by_agent', { from: a, to: b, ...f });
      const centers = await report(admin!, 'collection_by_center', { from: a, to: b, ...f });
      for (const [k, total] of FIVE) {
        const want = addUp(days as never, k);
        expect(r.totals[total], `${name} ${k}`).toBe(want);
        expect(agents.column_totals[k], `${name} by Field Executive ${k}`).toBe(want);
        expect(centers.column_totals[k], `${name} by center ${k}`).toBe(want);
      }
      // …and the rows of the table add up to the same.
      expect([addUp(r.rows, 'loan_part'), addUp(r.rows, 'savings'), addUp(r.rows, 'amount')], name).toEqual([r.totals.net_collected, r.totals.savings_collected, r.totals.overall_collected]);
      console.log(`[gate] C-30 ${name}: ${FIVE.map(([, t]) => `${t} ${r.totals[t]}`).join(', ')}`);
    }
    const boxes = (await get(admin!, '/collections/desk')).body.data.boxes;
    const r = await report(admin!, 'daily_collection', { from: today, to: today });
    expect(FIVE.map(([, t]) => r.totals[t])).toEqual([boxes.collection, boxes.collected, boxes.savings_collection, boxes.savings_collected, boxes.overall]);
  });

  it('takes a wrong entry off on the day it was cancelled, and leaves out what is not checked', async () => {
    const yesterday = await report(admin!, 'daily_collection', { from: addDays(today, -1), to: addDays(today, -1) });
    expect(yesterday.totals.overall_collected).toBe('4469.00'); // 2146 + 1300 + 1023: the wrong entry still counts here
    const now = await report(admin!, 'daily_collection', { from: today, to: today });
    expect(now.totals.overall_collected).toBe('14895.25'); // 2096 + 3069 + 500.25 + 200 + 10330 - 1300
    expect(now.totals.pending_confirmation).toBe('1100.00');
    expect(now.rows.find((x) => x.status === 'pending_confirmation')).toMatchObject({ amount: null, to_check: '1100.00' });
  });

  it('keeps money with the branch that took it, after the customer moved', async () => {
    const of = async (branch_id: string) => (await report(admin!, 'daily_collection', { from: addDays(today, -1), to: today, branch_id })).rows.filter((x) => x.loan_id === data.alone.id).map((x) => x.amount);
    expect(await of(h.ids.branch1)).toEqual(['1023.00']);
    expect(await of(h.ids.branch2)).toEqual(['200.00']);
  });

  it('the chart, the boxes and the rows agree when only one way of paying is chosen', async () => {
    const r = await report(admin!, 'daily_collection', { payment_mode: 'upi' });
    expect(r.totals.net_collected).toBe('500.25');
    expect(text(r.chart!.points.reduce((t, p) => t + paise(p.values[1]), 0n))).toBe(r.totals.net_collected);
    expect(r.totals.due_on_date).toBe((await report(admin!, 'daily_collection')).totals.due_on_date);
    expect(r.notes.join(' ')).toContain('What was to be collected is for all payments');
  });

  it('UPI taken yesterday and checked today is on the same day here and on the dashboard', async () => {
    const yesterday = addDays(today, -1);
    const body = { client_uuid: randomUUID(), loan_id: data.loans[0]!.id, amount: '75.50', payment_mode: 'upi', transaction_reference: 'DUMMY-RP-LATE', collected_at: `${yesterday}T07:00:00Z` };
    const p = await agentA!.agent.post('/api/v1/collections').set(csrf(agentA!)).set('Idempotency-Key', randomUUID()).send(body);
    expect(p.status, p.text).toBe(201);
    const ok = await credit!.agent.post(`/api/v1/collections/${p.body.data.payment_id}/confirm`).set(csrf(credit!)).send({ decision: 'posted' });
    expect(ok.status, ok.text).toBe(200);
    const [saved] = await ownerQuery(h, 'SELECT count(*)::int AS n FROM savings_ledger WHERE payment_id = $1', [p.body.data.payment_id]);
    expect(saved.n, 'this payment has savings in it').toBe(1);
    for (const day of [yesterday, today]) {
      const [d] = await h.built.app.get(FiguresService).days(everyone(), {}, day, day);
      const r = await report(admin!, 'daily_collection', { from: day, to: day });
      expect(FIVE.map(([, t]) => r.totals[t]), day).toEqual(FIVE.map(([k]) => d![k]));
      expect(addUp(r.rows, 'amount'), day).toBe(d!.overall);
    }
  });

  it('the week report is the week of the dashboard, Sunday to Saturday', async () => {
    const week = (await report(admin!, 'weekly_collection', { from: today, to: today }));
    expect(new Date(`${week.range.from}T00:00:00Z`).getUTCDay()).toBe(0);
    const w = await h.built.app.get(FiguresService).week(everyone(), {}, today);
    expect(week.rows).toEqual([{ week_from: w.from, week_to: w.to, ...w.total }]);
  });
});

describe('order, parts and filters', () => {
  it('sorts the whole report, not only the rows shown, and says how many there are', async () => {
    const all = await report(admin!, 'daily_collection');
    const top = await report(admin!, 'daily_collection', { sort: 'amount', dir: 'desc', limit: '2' });
    expect(top.rows.map((x) => x.amount)).toEqual(['10330.00', '3069.00']);
    expect([top.row_count, top.column_totals, top.totals]).toEqual([all.row_count, all.column_totals, all.totals]);
    const second = await report(admin!, 'daily_collection', { sort: 'amount', dir: 'desc', limit: '2', offset: '2' });
    expect(second.rows.map((x) => x.amount)).toEqual(['2146.00', '2096.00']);
    // What is empty stays at the end in both orders.
    for (const d of ['asc', 'desc']) expect((await report(admin!, 'daily_collection', { sort: 'amount', dir: d })).rows.at(-1)!.amount).toBeNull();
    expect((await get(admin!, '/reports/daily_collection?sort=nothing')).status).toBe(422);
    expect((await get(admin!, '/reports/daily_collection?limit=501')).status).toBe(422);
  });
  it('filters by branch, center, group, Field Executive and loan type', async () => {
    const n = async (q: Record<string, string>) => (await report(admin!, 'active_loan', q)).rows.filter((x) => String(x.borrower).startsWith('DUMMY ') && /Asha|Banu|Chitra|Souza|Eswari|Farida/.test(String(x.borrower))).length;
    expect([await n({}), await n({ group_id: data.groupId }), await n({ branch_id: h.ids.branch2 }), await n({ loan_type: 'individual' })]).toEqual([6, 5, 1, 1]);
    const words = (await report(admin!, 'active_loan', { group_id: data.groupId, branch_id: h.ids.branch1 })).filter_words;
    expect(words).toContainEqual(['Group', 'DUMMY Lotus Group']);
    expect(words).toContainEqual(['Loan type', 'All']);
  });
});

describe('who sees what', () => {
  it('only the reports of the pages a person may open; the rest is refused, also as a file', async () => {
    const company = REPORT_CODES.filter((c) => REPORTS[c].company);
    expect(company).toEqual(['financial_summary', 'income_expenses', 'expenses_by_category', 'charges']);
    const out: string[] = [];
    for (const [who, s] of [['Branch Manager', manager!], ['Branch Credit Manager', credit!], ['Field Executive', agentA!]] as const) {
      const session = (await get(s, '/auth/session')).body.data;
      let open = 0;
      for (const code of REPORT_CODES) {
        const ok = session.permissions.includes(REPORT_NEEDS[code]) && (session.sees_all || !REPORTS[code].company);
        expect((await get(s, `/reports/${code}?from=${from}&to=${today}`)).status, `${who} ${code}`).toBe(ok ? 200 : 403);
        if (!ok) expect((await s.agent.post(`/api/v1/reports/${code}/export`).set(csrf(s)).send({ format: 'pdf', filters: {} })).status, `${who} ${code} file`).toBe(403);
        open += ok ? 1 : 0;
      }
      expect((await get(s, '/reports/salary')).status).toBe(403);
      out.push(`${who} ${open} of ${REPORT_CODES.length}`);
    }
    for (const code of company) expect((await get(agentA!, `/reports/${code}`)).status).toBe(403);
    console.log('[gate] C-30 reports open:', out.join(', '));
    expect((await get(admin!, '/reports/nothing')).status).toBe(404);
  });
  it('a Field Executive sees only their own customers, and no name of another', async () => {
    const session = (await get(agentB!, '/auth/session')).body.data;
    for (const code of REPORT_CODES.filter((c) => session.permissions.includes(REPORT_NEEDS[c]) && !REPORTS[c].company)) {
      const r = await get(agentB!, `/reports/${code}?from=${from}&to=${today}&group_id=${data.groupId}`);
      expect(r.text, code).not.toMatch(/Lotus|DUMMY (Asha|Banu|Chitra|D'Souza|Eswari|Farida)|Gowri/);
    }
  });
  it('making a file needs the right to export', async () => {
    const [had] = await ownerQuery(h, "DELETE FROM role_permissions rp USING roles r WHERE r.id = rp.role_id AND r.code = 'FIELD_AGENT' AND rp.permission_code = 'report.export' RETURNING rp.role_id");
    expect(had).toBeTruthy();
    const again = await agentSession(h, 'agentA');
    expect((await again.agent.post('/api/v1/reports/overdue/export').set(csrf(again)).send({ format: 'pdf', filters: {} })).status).toBe(403);
    expect((await get(again, '/reports/overdue')).status).toBe(200);
    await ownerQuery(h, "INSERT INTO role_permissions (role_id, permission_code) VALUES ($1, 'report.export')", [had.role_id]);
  });
});

describe('the files', () => {
  it('Excel: numbers are numbers, dates are dates, the heading stays, the total is a formula, text never runs', async () => {
    for (const code of REPORT_CODES) {
      const r = await report(admin!, code);
      const wb = await sheetOf(await exported(admin!, code, 'xlsx'));
      const sheet = wb.getWorksheet('Data')!;
      expect(sheet.views[0], code).toMatchObject({ state: 'frozen', ySplit: 1 });
      expect((sheet.getRow(1).values as string[]).slice(1), code).toEqual(r.columns.map((c) => c.label));
      const summed = r.columns.some((c) => c.sum);
      expect(sheet.rowCount, code).toBe(1 + r.row_count + (summed ? 1 : 0));
      r.columns.forEach((c, i) => {
        for (let n = 2; n <= r.row_count + 1; n++) {
          const v = sheet.getRow(n).getCell(i + 1).value;
          if (v === null) continue;
          if (c.type === 'money' || c.type === 'int') expect(typeof v, `${code}.${c.key}`).toBe('number');
          else if (c.type === 'date' || c.type === 'month') expect(v, `${code}.${c.key}`).toBeInstanceOf(Date);
          else { expect(typeof v, `${code}.${c.key}`).toBe('string'); expect(v).not.toMatch(/^[=+@-]/); }
        }
        if (c.sum) {
          const at = sheet.getColumn(i + 1).letter;
          const total = sheet.getRow(sheet.rowCount).getCell(i + 1).value as { formula: string; result?: number };
          // ExcelJS leaves a result of 0 out of the file; Excel works it out when it opens.
          expect([total.formula, total.result ?? 0], `${code}.${c.key}`).toEqual([`SUM(${at}2:${at}${r.row_count + 1})`, Number(r.column_totals[c.key])]);
        }
      });
      expect(wb.getWorksheet('Filters')!.rowCount, code).toBeGreaterThan(5);
    }
    const names = (await sheetOf(await exported(admin!, 'closed_loan', 'xlsx'))).getWorksheet('Data')!.getColumn(2).values;
    expect(names).toContain("'=DUMMY Gowri");
  }, 120_000);

  it('PDF: A4, name, filters, "Page 1 of n", who and when, nothing cut off', async () => {
    for (const code of REPORT_CODES) {
      const r = await report(admin!, code);
      const p = pdfOf(await exported(admin!, code, 'pdf'), `pdf-${code}`);
      const wide = r.columns.length > 7;
      expect(p.size, code).toEqual(wide ? [842, 595] : [595, 842]);
      expect(p.right, `${code}: the last word is inside the margin`).toBeLessThanOrEqual(p.size[0]! - 28 + 1);
      expect(p.text, code).toContain('NEWWIN Microfinance');
      expect(p.text, code).toContain(REPORT_TITLES[code]);
      expect(p.text, code).toMatch(/Printed by .+ on \d+ \w{3} \d{4}, \d\d:\d\d/);
      expect(p.text, code).toContain(`Page ${p.pages} of ${p.pages}`);
      expect(p.text, code).not.toMatch(/undefined|null|\d{4}-\d\d-\d\d/);
      const flat = p.text.replace(/\s+/g, '');
      for (const [k, v] of r.filter_words) expect(flat, code).toContain(`${k}:${v}`.replace(/\s+/g, ''));
    }
  }, 180_000);

  it('have the address of the company when it is filled in, and none when it is not', async () => {
    const before = pdfOf(await exported(admin!, 'overdue', 'pdf'), 'pdf-no-address').text;
    expect(before).not.toMatch(/TBD|Address/);
    await ownerQuery(h, "UPDATE organizations SET registered_address = 'DUMMY 12 Temple Street, Coimbatore 641001'");
    expect(pdfOf(await exported(admin!, 'overdue', 'pdf'), 'pdf-address').text).toContain('DUMMY 12 Temple Street, Coimbatore 641001');
  });

  it('are written in the audit log, each one', async () => {
    const n = Number(await one("SELECT count(*) FROM audit_logs WHERE action = 'report.export'"));
    expect(n).toBe(Number(await one('SELECT count(*) FROM report_exports')));
    expect(n).toBe(REPORT_CODES.length * 2 + 3);
  });
});

describe('5,000 loans', () => {
  beforeAll(async () => {
    // Copies of one loan with all its rows, straight into the test database. Triggers are off for this: the copies are as valid as the first.
    const src = data.loans[3]!.id; // part paid and late, with one checked UPI payment
    const cols = async (t: string) => (await ownerQuery(h, "SELECT column_name AS c FROM information_schema.columns WHERE table_name = $1 AND is_generated = 'NEVER' AND is_identity = 'NO' ORDER BY ordinal_position", [t])).map((x) => x.c as string);
    const copy = async (table: string, where: string, change: Record<string, string>) => {
      const c = (await cols(table)).filter((x) => change[x] !== 'skip');
      return `INSERT INTO ${table} (${c.join(', ')}) OVERRIDING USER VALUE SELECT ${c.map((x) => change[x] ?? `t.${x}`).join(', ')} FROM ${table} t CROSS JOIN generate_series(1, 5000) n WHERE ${where}`;
    };
    // The same new ID for the same old ID and copy, so that the rows still point at each other.
    const id = (x: string) => `CASE WHEN t.${x} IS NULL THEN NULL ELSE md5(t.${x}::text || n)::uuid END`;
    const steps = [
      'BEGIN', 'SET LOCAL session_replication_role = replica',
      await copy('loans', `t.id = '${src}'`, { id: id('id'), loan_no: "'DUMMY-' || lpad(n::text, 5, '0')", application_member_id: id('application_member_id') }),
      await copy('repayment_schedules', `t.loan_id = '${src}'`, { id: id('id'), loan_id: id('loan_id') }),
      await copy('repayment_instalments', `t.loan_id = '${src}'`, { id: id('id'), loan_id: id('loan_id'), schedule_id: id('schedule_id') }),
      await copy('payments', `t.loan_id = '${src}'`, { id: id('id'), loan_id: id('loan_id'), payment_no: "t.payment_no || '-' || n", client_uuid: id('client_uuid') }),
      await copy('payment_allocations', `t.payment_id IN (SELECT id FROM payments WHERE loan_id = '${src}')`, { id: id('id'), payment_id: id('payment_id'), instalment_id: id('instalment_id') }),
      await copy('loan_ledger', `t.loan_id = '${src}'`, { id: 'skip', loan_id: id('loan_id'), posting_id: id('posting_id'), payment_id: id('payment_id'), instalment_id: id('instalment_id') }),
      await copy('collection_assignments', `t.loan_id = '${src}'`, { id: id('id'), loan_id: id('loan_id') }),
      'COMMIT', 'ANALYZE',
    ];
    await ownerQuery(h, steps.join(';\n'));
  }, 180_000);

  it('open in less than 3 seconds, in parts, in any order, with the right total', async () => {
    const times: string[] = [];
    for (const code of ['overdue', 'active_loan', 'daily_collection', 'part_paid', 'collection_by_agent', 'savings', 'customers'] as const) {
      const t = performance.now();
      const r = await report(admin!, code, { limit: '100', sort: { overdue: 'days', active_loan: 'loan_no', daily_collection: 'amount', part_paid: 'part_left', collection_by_agent: 'collected', savings: 'closing', customers: 'borrower' }[code] });
      const ms = performance.now() - t;
      times.push(`${code} ${r.row_count} rows ${Math.round(ms)} ms`);
      expect(ms, code).toBeLessThan(3000);
      if (['overdue', 'active_loan', 'daily_collection', 'part_paid'].includes(code)) { expect(r.row_count).toBeGreaterThan(5000); expect(r.rows).toHaveLength(100); }
    }
    console.log('[gate] C-30 5,000 loans:', times.join('; '));
    const big = await report(admin!, 'overdue');
    expect(big.column_totals.overdue_amount).toBe(await one(`SELECT (${BY_HAND.overdue.overdue_amount})::numeric(14,2)`, [from, today]));
  }, 60_000);

  it('come out as a file with every row and the heading on each page', async () => {
    const r = await report(admin!, 'overdue');
    const t = performance.now();
    const p = pdfOf(await exported(admin!, 'overdue', 'pdf'), 'pdf-5000');
    const ms = Math.round(performance.now() - t);
    console.log(`[gate] C-30 PDF of ${r.row_count} rows: ${p.pages} pages in ${ms} ms`);
    expect(new Set(p.text.match(/DUMMY-\d{5}/g)).size).toBe(5000);
    expect(p.text.match(/Late group/g)!.length).toBeGreaterThanOrEqual(p.pages - 1);
    expect(p.right).toBeLessThanOrEqual(p.size[0]! - 28 + 1);
    const sheet = (await sheetOf(await exported(admin!, 'overdue', 'xlsx'))).getWorksheet('Data')!;
    expect(sheet.rowCount).toBe(r.row_count + 2);
  }, 120_000);
});
