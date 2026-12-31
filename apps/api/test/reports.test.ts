/**
 * Slice 8 gate (§6, §22, §27.25):
 *  1. Every money KPI equals its report total, difference 0.00, for three filter sets.
 *  2. A deliberately broken total (one allocation changed by ₹0.01 on this test database) shows
 *     "does not reconcile" and refuses the final export with 409; a draft export still works.
 *  3. Agent reports hold only the agent's loans.
 * Plus: exports (PDF and Excel) are built after the response and read back.
 */
import ExcelJS from 'exceljs';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { ScopeService } from '../src/common/scope.service';
import type { AppConfig } from '../src/config/config';
import { DATABASE, type Database } from '../src/db/database';
import { DocumentsService } from '../src/modules/documents/documents.service';
import { ExportsService, safeCell } from '../src/modules/reports/exports.service';
import { PdfUnavailable } from '../src/modules/templates/pdf.client';
import { adminSession, agentSession, DEMO, loadShippedTemplates, officeSession, ownerQuery, startHarness, startPdfService, type Harness, type Session } from './harness';
import { activeGroupLoans, reauth, type ActiveLoan } from './loan-fixtures';

const csrf = (s: Session) => ({ 'X-CSRF-Token': s.csrf });
const istToday = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

let h: Harness;
let pdf: { url: string; close: () => Promise<void> };
let admin: Session;
let admin2: Session;
let credit: Session;
let agentA: Session;
let agentB: Session;
let loans: ActiveLoan[];
let due: string[] = [];
let from: string;
const today = istToday();

const drain = async () => {
  await h.built.app.get(ExportsService).drain();
  await h.built.app.get(DocumentsService).drain();
};

async function pay(s: Session, loanId: string, amount: string, collectedAt: string) {
  const r = await s.agent
    .post('/api/v1/collections')
    .set(csrf(s))
    .set('Idempotency-Key', randomUUID())
    .send({ client_uuid: randomUUID(), loan_id: loanId, amount, payment_mode: 'cash', collected_at: collectedAt });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.data.payment_id as string;
}

const qs = (f: Record<string, string | undefined>) => new URLSearchParams(Object.entries(f).filter(([, v]) => v !== undefined) as [string, string][]).toString();
async function report(s: Session, code: string, f: Record<string, string | undefined>) {
  const r = await s.agent.get(`/api/v1/reports/${code}?${qs(f)}`);
  expect(r.status, `${code} ${JSON.stringify(r.body)}`).toBe(200);
  return r.body.data;
}
async function kpis(s: Session, f: Record<string, string | undefined>) {
  const r = await s.agent.get(`/api/v1/dashboard/summary?${qs(f)}`);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.data;
}
async function exportJob(s: Session, code: string, body: Record<string, unknown>) {
  const r = await s.agent.post(`/api/v1/reports/${code}/export`).set(csrf(s)).send(body);
  if (r.status !== 202) return { status: r.status, body: r.body, job: null };
  await drain();
  const j = await s.agent.get(`/api/v1/jobs/${r.body.data.job_id}`);
  return { status: r.status, body: r.body, job: j.body.data, jobStatus: j.status };
}
async function download(s: Session, url: string) {
  const r = await s.agent.get(url).buffer(true).parse((res, cb) => {
    const chunks: Buffer[] = [];
    res.on('data', (c: Buffer) => chunks.push(c));
    res.on('end', () => cb(null, Buffer.concat(chunks)));
  });
  expect(r.status).toBe(200);
  return r.body as Buffer;
}

beforeAll(async () => {
  pdf = await startPdfService();
  h = await startHarness('api_reports', { pdf: { url: pdf.url, timeoutMs: 30000 } } as Partial<AppConfig>);
  admin = await adminSession(h);
  admin2 = await adminSession(h, DEMO.admin2.phone);
  credit = await officeSession(h, 'credit');
  agentA = await agentSession(h, 'agentA');
  agentB = await agentSession(h, 'agentB');
  await loadShippedTemplates(h);
  for (const code of ['WEEKLY_RECEIPT', 'INDIVIDUAL_RECEIPT']) {
    const [t] = await ownerQuery(h, "SELECT id FROM document_templates WHERE code = $1 AND status = 'draft'", [code]);
    const r = await admin.agent.post(`/api/v1/templates/${t.id}/activate`).set(csrf(admin)).send({});
    expect(r.status, `${code} ${JSON.stringify(r.body)}`).toBe(200);
  }
  let first = addDays(today, -21);
  while ([0, 6].includes(new Date(`${first}T00:00:00Z`).getUTCDay())) first = addDays(first, -1);
  from = addDays(first, -7);
  const f = await activeGroupLoans(
    h,
    { admin, agentA },
    { names: [1, 2, 3, 4, 5].map((n) => `DUMMY Gate8 Member 0${n}`), amount: '10000.00', weeks: 10, firstDueDate: first, disbursedAt: `${from}T10:00:00+05:30`, groupName: 'DUMMY Gate8 Group', prefix: 'T8' },
  );
  loans = f.loans;
  due = (await ownerQuery(h, 'SELECT due_date::text AS d FROM repayment_instalments WHERE loan_id = $1 ORDER BY instalment_no', [loans[0]!.id])).map((r) => r.d);

  // Collections over three weeks, two today, one reversed today: every report has something to add up.
  for (const l of loans.slice(0, 4)) await pay(credit, l.id, '1023.00', `${due[0]}T11:00:00+05:30`);
  for (const l of loans.slice(0, 2)) await pay(credit, l.id, '1023.00', `${due[1]}T11:00:00+05:30`);
  await pay(agentA, loans[0]!.id, '500.00', new Date().toISOString());
  const wrong = await pay(agentA, loans[1]!.id, '700.00', new Date().toISOString());
  const req = await credit.agent.post(`/api/v1/collections/${wrong}/reversal-requests`).set(csrf(credit)).send({ reason: 'DUMMY: wrong loan' });
  expect(req.status, JSON.stringify(req.body)).toBe(201);
  await reauth(admin2);
  const ok = await admin2.agent.post(`/api/v1/reversal-requests/${req.body.data.id}/decide`).set(csrf(admin2)).send({ decision: 'approved' });
  expect(ok.status, JSON.stringify(ok.body)).toBe(200);

  // Agent B collects loans 4 and 5 from now on (the assignment history is kept).
  for (const l of loans.slice(3)) {
    await ownerQuery(h, 'UPDATE collection_assignments SET effective_to = $2 WHERE loan_id = $1 AND effective_to IS NULL', [l.id, today]);
    await ownerQuery(h, "INSERT INTO collection_assignments (loan_id, agent_id, effective_from, assigned_by, reason) VALUES ($1, $2, $3, $4, 'DUMMY: gate 8 split')", [l.id, h.ids.agentB, today, h.ids.adminId]);
  }
  await drain();
}, 300_000);
afterAll(async () => {
  if (h) await drain();
  await h?.close();
  await pdf?.close();
});

describe('gate 1: every money KPI equals its report', () => {
  const sets = () => [
    { name: 'all loans', f: { from, to: today } },
    { name: 'agent B only', f: { from, to: today, agent_id: h.ids.agentB } },
    { name: 'branch 1, group loans', f: { from, to: today, branch_id: h.ids.branch1, loan_type: 'group' } },
  ];
  it('matches to the paisa for three filter sets', async () => {
    for (const { name, f } of sets()) {
      const k = await kpis(admin, f);
      const daily = await report(admin, 'daily_collection', { ...f, from: today, to: today });
      const disb = await report(admin, 'disbursement', f);
      const active = await report(admin, 'active_loan', f);
      const overdue = await report(admin, 'overdue', f);
      const fin = await report(admin, 'financial_summary', f);
      const pairs: [string, string, string, string][] = [
        ['collection_target_today', k.collection_target_today, 'daily_collection.due_on_date', daily.totals.due_on_date],
        ['collected_today', k.collected_today, 'daily_collection.net_collected', daily.totals.net_collected],
        ['total_disbursed', k.total_disbursed, 'disbursement.net_disbursed', disb.totals.net_disbursed],
        ['principal_outstanding', k.principal_outstanding, 'active_loan.principal_outstanding', active.totals.principal_outstanding],
        ['principal_outstanding', k.principal_outstanding, 'financial_summary.principal_closing', fin.totals.principal_closing],
        ['interest_outstanding', k.interest_outstanding, 'active_loan.interest_outstanding', active.totals.interest_outstanding],
        ['total_overdue', k.total_overdue, 'overdue.overdue_amount', overdue.totals.overdue_amount],
      ];
      console.log(`[gate] KPI = report, ${name}:`);
      for (const [kn, kv, rn, rv] of pairs) {
        const diff = (Number(kv) * 100 - Number(rv) * 100) / 100;
        console.log(`        ${kn.padEnd(24)} ${kv.padStart(10)}  ${rn.padEnd(36)} ${rv.padStart(10)}  difference ${diff.toFixed(2)}`);
        expect(rv, `${name}: ${kn} vs ${rn}`).toBe(kv);
      }
      for (const r of [daily, disb, active, fin]) expect(r.reconciliation, `${name}: ${r.code}`).toMatchObject({ matches: true, difference: '0.00' });
    }
    const all = await kpis(admin, { from, to: today });
    expect(all.total_disbursed).toBe('50000.00');
    expect(all.collected_today).toBe('500.00');
    expect(Number(all.total_overdue)).toBeGreaterThan(0);
  });

  it("weekly chart: each past day equals that day's daily collection report; today equals the KPIs", async () => {
    for (const { name, f } of sets()) {
      const k = await kpis(admin, f);
      expect(k.week, name).toHaveLength(7);
      expect(new Date(`${k.week[0].date}T00:00:00Z`).getUTCDay(), 'week starts on Monday').toBe(1);
      const t = k.week.find((d: { date: string }) => d.date === today);
      expect(t.collected, `${name}: today collected`).toBe(k.collected_today);
      for (const d of k.week as { date: string; due: string; collected: string | null; future: boolean }[]) {
        if (d.future) {
          expect(d.collected).toBeNull();
          continue;
        }
        const daily = await report(admin, 'daily_collection', { ...f, from: d.date, to: d.date });
        console.log(`[gate] week ${name.padEnd(22)} ${d.date} collected ${String(d.collected).padStart(9)} = report ${daily.totals.net_collected.padStart(9)}; due ${d.due}`);
        expect(d.collected, `${name} ${d.date}`).toBe(daily.totals.net_collected);
      }
    }
    for (const s of [agentA, agentB]) {
      const d = (await s.agent.get('/api/v1/dashboard/agent')).body.data;
      expect(d.week).toHaveLength(7);
      expect(d.week.find((x: { date: string }) => x.date === today).collected).toBe(d.collected_today);
    }
  });
});

describe('gate 3: agent reports hold only the agent’s loans', () => {
  it('Agent B sees loans 4 and 5 only; Agent A never sees a loan outside their scope', async () => {
    // The agent's loans per the §4.3 scope rules; the demo data adds loans of other agents.
    const scope = h.built.app.get(ScopeService);
    const db = h.built.app.get<Database>(DATABASE);
    const scoped = async (id: string) => (await sql<{ loan_no: string }>`SELECT loan_no FROM loans WHERE id IN (${scope.loansOf(id)})`.execute(db)).rows.map((r) => r.loan_no);
    const mine = { agentA: await scoped(h.ids.agentA), agentB: await scoped(h.ids.agentB) };
    const [all] = await ownerQuery(h, 'SELECT count(*)::int AS n FROM loans');
    console.log(`[gate] loans in the database ${all.n}; Agent A scope ${mine.agentA.length}; Agent B scope ${mine.agentB.length}: ${mine.agentB.sort().join(',')}`);
    for (const l of loans.slice(3)) expect(mine.agentB).toContain(l.loan_no);
    for (const l of loans.slice(0, 3)) expect(mine.agentB).not.toContain(l.loan_no);
    for (const [who, s] of [['agentA', agentA], ['agentB', agentB]] as const) {
      const seen = new Set<string>();
      for (const code of ['daily_collection', 'active_loan', 'overdue', 'sales']) {
        const r = await report(s, code, { from, to: today });
        const nos = r.rows.map((x: Record<string, string>) => x.loan_no).filter(Boolean);
        nos.forEach((n: string) => seen.add(n));
        console.log(`[gate] ${who} ${code.padEnd(17)} rows ${String(r.row_count).padStart(2)} loans ${[...new Set(nos)].sort().join(',') || '-'}`);
        for (const n of nos) expect(mine[who], `${who} ${code} ${n}`).toContain(n);
      }
      expect(seen.size).toBeGreaterThan(0);
      for (const code of ['disbursement', 'financial_summary']) {
        const r = await s.agent.get(`/api/v1/reports/${code}?from=${from}&to=${today}`);
        expect(r.status, `${who} ${code}`).toBe(403);
      }
    }
    const b = await report(agentB, 'active_loan', { from, to: today });
    for (const l of loans.slice(3)) expect(b.rows.map((x: Record<string, string>) => x.loan_no)).toContain(l.loan_no);
    // Asking for another agent's data with a filter still returns only one's own.
    const sneaky = await report(agentB, 'active_loan', { from, to: today, agent_id: h.ids.agentA });
    expect(sneaky.rows.every((x: Record<string, string>) => mine.agentB.includes(x.loan_no!))).toBe(true);
    // §6.4 figures cover the same loans as the agent's reports (an agent reached through their customers counts too).
    for (const [who, s] of [['agentA', agentA], ['agentB', agentB]] as const) {
      const d = (await s.agent.get('/api/v1/dashboard/agent')).body.data;
      const daily = await report(s, 'daily_collection', { from: today, to: today });
      const od = await report(s, 'overdue', { from, to: today });
      console.log(`[gate] ${who} dashboard target ${d.collection_target_today} = report ${daily.totals.due_on_date}; overdue ${d.overdue.amount} = report ${od.totals.overdue_amount}`);
      expect(d.collection_target_today).toBe(daily.totals.due_on_date);
      expect(d.overdue.amount).toBe(od.totals.overdue_amount);
      // The test loans are due on a weekday, so nothing falls due on a Saturday or Sunday.
      if (due.includes(today)) expect(Number(d.collection_target_today)).toBeGreaterThan(0);
    }
    const ranking = (await admin.agent.get(`/api/v1/dashboard/widgets?from=${from}&to=${today}`)).body.data.agent_ranking;
    console.log('[gate] ranking due:', ranking.map((x: Record<string, string>) => `${x.agent} ${x.due}`).join(', '));
    for (const x of ranking) expect(Number(x.due)).toBeGreaterThan(0);
    const kb = await kpis(agentB, { from, to: today });
    expect(kb.principal_outstanding).toBe(b.totals.principal_outstanding);
  });
});

describe('exports', () => {
  it('builds a final Excel file with numbers as numbers, a filters sheet, and escapes formulas', async () => {
    const e = await exportJob(admin, 'daily_collection', { format: 'xlsx', filters: { from, to: today } });
    expect(e.status, JSON.stringify(e.body)).toBe(202);
    expect(e.job, JSON.stringify(e.job)).toMatchObject({ status: 'ready', final: true });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await download(admin, e.job.download_url)) as unknown as ArrayBuffer);
    const data = wb.getWorksheet('Data')!;
    const amountCol = (data.getRow(1).values as string[]).indexOf('Amount');
    expect(typeof data.getRow(2).getCell(amountCol).value).toBe('number');
    expect(data.getRow(2).getCell(1).value).toBeInstanceOf(Date);
    expect(wb.getWorksheet('Filters')).toBeTruthy();
    expect(['=1+1', '+9', '-3', '@x', 'ok'].map(safeCell)).toEqual(["'=1+1", "'+9", "'-3", "'@x", 'ok']);
    const [f] = await ownerQuery(h, 'SELECT f.classification, f.drive_allowed, r.row_count FROM report_export_results r JOIN files f ON f.id = r.file_id WHERE r.export_id = $1', [e.job.id]);
    console.log('[gate] Excel export:', e.job.status, 'rows', f.row_count, 'classification', f.classification, 'drive_allowed', f.drive_allowed);
    expect(f).toMatchObject({ classification: 'financial', drive_allowed: false });
    // Another person's job is not found.
    expect((await admin2.agent.get(`/api/v1/jobs/${e.job.id}`)).status).toBe(404);
  });

  it('builds a PDF through the pdf service', async () => {
    const e = await exportJob(admin, 'financial_summary', { format: 'pdf', filters: { from, to: today } });
    expect(e.job, JSON.stringify(e.job)).toMatchObject({ status: 'ready' });
    const bytes = await download(admin, e.job.download_url);
    console.log('[gate] PDF export:', e.job.status, bytes.subarray(0, 5).toString(), bytes.length, 'bytes');
    expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
  });
});

describe('exports while the pdf service is down', () => {
  it('stay queued, then are built by the retry once the service answers', async () => {
    const svc = h.built.app.get(ExportsService);
    const client = (svc as unknown as { pdf: { render: (html: string) => Promise<Buffer> } }).pdf;
    const real = client.render.bind(client);
    client.render = async () => {
      throw new PdfUnavailable();
    };
    let id: string;
    try {
      const r = await admin.agent.post('/api/v1/reports/overdue/export').set(csrf(admin)).send({ format: 'pdf', filters: { from, to: today } });
      expect(r.status, JSON.stringify(r.body)).toBe(202);
      id = r.body.data.job_id;
      await drain();
      const q = await admin.agent.get(`/api/v1/jobs/${id}`);
      console.log('[gate] pdf down: job', q.body.data.status);
      expect(q.body.data.status).toBe('queued');
    } finally {
      client.render = real;
    }
    expect(await svc.retryQueued(0)).toBeGreaterThanOrEqual(1);
    await drain();
    const done = await admin.agent.get(`/api/v1/jobs/${id!}`);
    console.log('[gate] pdf back, after the retry: job', done.body.data.status);
    expect(done.body.data.status).toBe('ready');
  });
});

describe('gate 2: a broken total does not reconcile', () => {
  it('shows the difference and refuses the final export; a draft is allowed', async () => {
    // Test database only: change one principal allocation by ₹0.01 as the owner (the app role cannot).
    const [a] = await ownerQuery(h, "SELECT a.id, a.amount::text FROM payment_allocations a JOIN payments p ON p.id = a.payment_id WHERE p.loan_id = $1 AND a.component = 'principal' AND a.amount > 0 ORDER BY p.collected_at LIMIT 1", [loans[2]!.id]);
    const tamper = (stmt: string, params: unknown[]) =>
      ownerQuery(h, `BEGIN; ALTER TABLE payment_allocations DISABLE TRIGGER trg_payment_allocations_append_only; ${stmt}; ALTER TABLE payment_allocations ENABLE TRIGGER trg_payment_allocations_append_only; COMMIT;`.replace('$1', `'${a.id}'`).replace('$2', String(params[1] ?? '')), []);
    await tamper('UPDATE payment_allocations SET amount = amount + 0.01 WHERE id = $1', [a.id]);
    console.log('[gate] test database: allocation', a.id, 'changed from', a.amount, 'by +0.01 with the append-only trigger disabled');
    try {
      const r = await report(admin, 'daily_collection', { from, to: today });
      console.log('[gate] broken total: reconciliation', JSON.stringify(r.reconciliation));
      expect(r.reconciliation).toMatchObject({ matches: false, difference: '-0.01' });
      const fin = await exportJob(admin, 'daily_collection', { format: 'pdf', filters: { from, to: today } });
      console.log('[gate] final export:', fin.status, fin.body.code, fin.body.detail);
      expect([fin.status, fin.body.code]).toEqual([409, 'does_not_reconcile']);
      const draft = await exportJob(admin, 'daily_collection', { format: 'pdf', final: false, filters: { from, to: today } });
      console.log('[gate] draft export:', draft.status, draft.job?.status, 'final', draft.job?.final);
      expect(draft.job).toMatchObject({ status: 'ready', final: false });
      const [n] = await ownerQuery(h, "SELECT count(*)::int AS n FROM audit_logs WHERE action = 'report.export'");
      expect(n.n).toBe(4); // Excel, PDF, the PDF made after the outage, and the draft; the refused final export wrote nothing
    } finally {
      await tamper('UPDATE payment_allocations SET amount = $2 WHERE id = $1', [a.id, a.amount]);
    }
    expect((await report(admin, 'daily_collection', { from, to: today })).reconciliation.matches).toBe(true);
  });
});
