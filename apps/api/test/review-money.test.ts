/** Faults found by the money review of the 31 December branch (docs/NEW_WIN_FIX_LOG.md, Phase 4). DUMMY data only. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminSession, agentSession, officeSession, ownerQuery, startHarness, type Harness, type Session } from './harness';
import { activeGroupLoans, activeIndividualLoan, cleanFile, csrf, reauth } from './loan-fixtures';

let h: Harness;
let admin: Session;
let agentA: Session;
let credit: Session;
const day = (n: number) => new Date(Date.now() + 330 * 60_000 - n * 86_400_000).toISOString().slice(0, 10);
const get = async (s: Session, path: string) => {
  const r = await s.agent.get(`/api/v1${path}`);
  expect(r.status, `${path} ${r.text}`).toBe(200);
  return r.body.data;
};

beforeAll(async () => {
  h = await startHarness('api_review_money');
  [admin, agentA, credit] = [await adminSession(h), await agentSession(h, 'agentA'), await officeSession(h, 'credit')];
});
afterAll(async () => { await h?.close(); });

describe('money given some days ago and entered today', () => {
  it('posts the interest already due at once, so the loan page and the dashboard agree', async () => {
    const { loan } = await activeIndividualLoan(h, { admin, agentA }, { name: 'DUMMY Late Entry', amount: '10000.00', weeks: 10, disbursedAt: `${day(15)}T10:00:00+05:30`, prefix: 'RMA' });
    // Two instalments of ₹1,000 + ₹23 were due 8 days and 1 day ago. The nightly job has not run.
    expect((await get(admin, `/loans/${loan.id}`)).balances.interest_due_unpaid).toBe('46.00');
    expect((await get(admin, '/dashboard/summary')).interest_outstanding_due).toBe('46.00');
    expect(await ownerQuery(h, "SELECT count(*)::int AS n FROM loan_ledger WHERE loan_id = $1 AND entry_type = 'interest_demand'", [loan.id])).toEqual([{ n: 2 }]);
  });
});

describe('the last instalment is due today and is paid today', () => {
  it('stays in what was due today after the loan closes', async () => {
    const g = await activeGroupLoans(h, { admin, agentA }, { names: ['DUMMY Closer', 'DUMMY Two', 'DUMMY Three', 'DUMMY Four', 'DUMMY Five'], amount: '10000.00', weeks: 10, disbursedAt: `${day(70)}T10:00:00+05:30`, groupName: 'DUMMY Closing Group', prefix: 'RMB' });
    const loan = g.loans[0]!;
    const figures = async () => {
      const [dash, own, daily, sheet] = [await get(admin, '/dashboard/summary'), await get(agentA, '/dashboard/agent'), await get(admin, `/reports/daily_collection?from=${day(0)}&to=${day(0)}`), await get(credit, `/collections/groups/${g.groupId}/sheet?date=${day(0)}`)];
      const row = sheet.members.find((m: { loan_id: string }) => m.loan_id === loan.id);
      return { dashboard: dash.collection_target_today, agent: own.collection_target_today, report: daily.totals.due_on_date, sheet: row?.due, members: sheet.members.length, week: dash.week.find((d: { date: string }) => d.date === day(0)).due };
    };
    const before = await figures();
    expect(before).toEqual({ dashboard: '5115.00', agent: '5115.00', report: '5115.00', week: '5115.00', sheet: '10230.00', members: 5 });
    const p = await agentA.agent.post('/api/v1/collections').set(csrf(agentA)).set('Idempotency-Key', randomUUID()).send({ client_uuid: randomUUID(), loan_id: loan.id, amount: '10230.00', payment_mode: 'cash', collected_at: new Date().toISOString() });
    expect(p.body.data?.loan_status, p.text).toBe('closed');
    expect(await figures()).toEqual(before);
  });
});

describe('an approved loan whose weekly plan cannot be made in whole rupees', () => {
  it('is refused before the money is given, not when it is recorded', async () => {
    const { loan } = await activeIndividualLoan(h, { admin, agentA }, { name: 'DUMMY Old Approval', amount: '10000.00', weeks: 10, disbursedAt: new Date().toISOString(), prefix: 'RMC', payLater: true });
    // As if it had been approved before the whole-rupee rule.
    await ownerQuery(h, "UPDATE loans SET sanctioned_amount = 9999.50 WHERE id = $1", [loan.id]);
    await reauth(credit);
    const r = await credit.agent.post('/api/v1/disbursements').set(csrf(credit)).send({ loan_id: loan.id, net_amount: '9999.50', deductions: [], payment_method: 'cash', beneficiary_name: loan.name });
    expect([r.status, r.body.code], r.text).toEqual([422, 'validation_failed']);
    expect(await ownerQuery(h, 'SELECT count(*)::int AS n FROM disbursements WHERE loan_id = $1', [loan.id])).toEqual([{ n: 0 }]);
  });
});

it('the dashboard lists payouts for the Admin and the Credit Manager, not for the Branch Manager', async () => {
  const manager = await officeSession(h, 'manager');
  const seen = async (s: Session) => (await get(s, '/dashboard/widgets')).recent_disbursements.length > 0;
  expect([await seen(admin), await seen(credit), await seen(manager)]).toEqual([true, true, false]);
});

it('a signed form opens for the managers of the loan’s branch, whoever uploaded it, and closes with the branch', async () => {
  const manager = await officeSession(h, 'manager');
  const [m] = await ownerQuery(h, 'SELECT id, application_id, customer_id FROM application_members LIMIT 1');
  const [t] = await ownerQuery(h, "INSERT INTO document_templates (code, version, name, language, html_body, field_schema, page_setup, created_by) VALUES ('DUMMY_FORM', 1, 'DUMMY form', 'en', '<p>DUMMY</p>', '{}', '{}', $1) RETURNING id", [h.ids.adminId]);
  const [g] = await ownerQuery(h, "INSERT INTO generated_documents (document_no, template_id, application_id, application_member_id, data_snapshot, generated_by) VALUES ('DUMMY-DOC-1', $1, $2, $3, '{}', $4) RETURNING id", [t!.id, m!.application_id, m!.id, h.ids.adminId]);
  const d = { file_id: await cleanFile(h, h.ids.adminId, 'signed_document'), customer_id: m!.customer_id };
  await ownerQuery(h, "INSERT INTO signed_documents (generated_document_id, signer_role, signer_name, signature_method, file_id, signed_on, uploaded_by) VALUES ($1, 'borrower', 'DUMMY Signer', 'ink', $2, $3, $4)", [g!.id, d.file_id, day(0), h.ids.adminId]);
  const open = async (s: Session) => (await s.agent.post(`/api/v1/files/${d.file_id}/view-link`).set(csrf(s)).send({ purpose: 'DUMMY look' })).status;
  expect([await open(manager), await open(credit)]).toEqual([200, 200]);
  const [c] = await ownerQuery(h, 'SELECT branch_id FROM customers WHERE id = $1', [d.customer_id]);
  await ownerQuery(h, 'UPDATE customers SET branch_id = $2 WHERE id = $1', [d.customer_id, h.ids.branch2]);
  expect([await open(manager), await open(credit)]).toEqual([404, 404]);
  await ownerQuery(h, 'UPDATE customers SET branch_id = $2 WHERE id = $1', [d.customer_id, c!.branch_id]);
});
