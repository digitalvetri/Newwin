/**
 * Slice 7 gate (Appendix C), API side, on five DUMMY-FLAT loans of ₹10,000 for 10 weeks
 * (§18.4 Example 1: instalment 1 is ₹1,023.00), disbursed five weeks ago so instalments are due:
 *   - the group sheet example: 1,023 / 1,023 / 600 / 0 / 1,023 → four payments, four receipts,
 *     no payment row for member 4, whose reason is kept as a follow-up;
 *   - the same request twice creates one payment; 20 parallel payments leave a correct balance (T-19);
 *   - a reversal asked by the credit manager is refused to that person, even while they stand in for
 *     the admin, and restores the balance when an admin approves it (T-13); reversing an older payment rebuilds the instalments (T-14);
 *   - payments at 23:59 and 00:01 IST fall on their own business dates (T-20);
 *   - the interest job twice posts one demand per instalment (T-15);
 *   - with the pdf service unreachable the payment still posts and the receipt renders later.
 */
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runInterestDemand } from '../../worker/src/jobs/interest-demand';
import { CONFIG, type AppConfig } from '../src/config/config';
import { DocumentsService } from '../src/modules/documents/documents.service';
import { adminSession, agentSession, DEMO, loadShippedTemplates, officeSession, ownerQuery, startHarness, startPdfService, type Harness, type Session } from './harness';
import { activeGroupLoans, reauth, type ActiveLoan } from './loan-fixtures';

const csrf = (s: Session) => ({ 'X-CSRF-Token': s.csrf });
const istToday = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

let h: Harness;
let pdf: { url: string; close: () => Promise<void> };
let admin: Session;
let credit: Session;
let agentA: Session;
let agentB: Session;
let groupId: string;
let loans: ActiveLoan[];
let due: string[] = [];

const drainDocs = () => h.built.app.get(DocumentsService).drain();

async function pay(s: Session, loanId: string, amount: string, collectedAt: string, extra: Record<string, unknown> = {}, key = randomUUID()) {
  return s.agent
    .post('/api/v1/collections')
    .set(csrf(s))
    .set('Idempotency-Key', key)
    .send({ client_uuid: randomUUID(), loan_id: loanId, amount, payment_mode: 'cash', collected_at: collectedAt, ...extra });
}

async function balances(loanId: string) {
  const [b] = await ownerQuery(h, 'SELECT principal_outstanding::text AS principal, interest_due_unpaid::text AS interest FROM v_loan_balances WHERE loan_id = $1', [loanId]);
  const inst = await ownerQuery(h, 'SELECT instalment_no, principal_paid::text, interest_paid::text FROM repayment_instalments WHERE loan_id = $1 ORDER BY instalment_no', [loanId]);
  return { ...b, paid: inst.map((i) => `${i.instalment_no}:${i.principal_paid}+${i.interest_paid}`).join(' ') };
}

/** Ledger, allocations and instalment cache agree for a loan (what reconciliation checks). */
async function consistent(loanId: string) {
  const [r] = await ownerQuery(
    h,
    `SELECT
       (SELECT coalesce(sum(credit - debit), 0) FROM loan_ledger WHERE loan_id = $1 AND entry_type IN ('payment','payment_reversal'))::text AS ledger,
       (SELECT coalesce(sum(a.amount), 0) FROM payment_allocations a JOIN payments p ON p.id = a.payment_id WHERE p.loan_id = $1)::text AS allocations,
       (SELECT coalesce(sum(principal_paid + interest_paid), 0) FROM repayment_instalments WHERE loan_id = $1)::text AS cache,
       (SELECT coalesce(sum(amount), 0) FROM payments WHERE loan_id = $1 AND status = 'posted')::text AS posted`,
    [loanId],
  );
  return r as { ledger: string; allocations: string; cache: string; posted: string };
}

beforeAll(async () => {
  pdf = await startPdfService();
  h = await startHarness('api_collect', { pdf: { url: pdf.url, timeoutMs: 30000 } } as Partial<AppConfig>);
  admin = await adminSession(h);
  credit = await officeSession(h, 'credit');
  agentA = await agentSession(h, 'agentA');
  agentB = await agentSession(h, 'agentB');
  await loadShippedTemplates(h);
  for (const code of ['WEEKLY_RECEIPT', 'INDIVIDUAL_RECEIPT']) {
    const [t] = await ownerQuery(h, "SELECT id FROM document_templates WHERE code = $1 AND status = 'draft'", [code]);
    const r = await admin.agent.post(`/api/v1/templates/${t.id}/activate`).set(csrf(admin)).send({});
    expect(r.status, `${code} ${JSON.stringify(r.body)}`).toBe(200);
  }
  // First due date five weeks back, on a weekday, so five or six instalments are due today.
  let first = addDays(istToday(), -35);
  while ([0, 6].includes(new Date(`${first}T00:00:00Z`).getUTCDay())) first = addDays(first, -1);
  const f = await activeGroupLoans(
    h,
    { admin, agentA },
    { names: [1, 2, 3, 4, 5].map((n) => `DUMMY Gate7 Member 0${n}`), amount: '10000.00', weeks: 10, disbursedAt: `${addDays(first, -7)}T10:00:00+05:30`, groupName: 'DUMMY Gate7 Group', prefix: 'T7' },
  );
  groupId = f.groupId;
  loans = f.loans;
  due = (await ownerQuery(h, 'SELECT due_date::text AS d FROM repayment_instalments WHERE loan_id = $1 ORDER BY instalment_no', [loans[0]!.id])).map((r) => r.d);
}, 300_000);
afterAll(async () => {
  if (h) await drainDocs();
  await h?.close();
  await pdf?.close();
});

describe('gate: the five-member group sheet', () => {
  it('saves four payments and four receipts; member 4 gets no payment, only a follow-up', async () => {
    const at = `${due[0]}T10:30:00+05:30`;
    const sheet = await agentA.agent.get(`/api/v1/collections/groups/${groupId}/sheet?date=${due[0]}`);
    expect(sheet.status, JSON.stringify(sheet.body)).toBe(200);
    console.log('[gate] sheet before:', JSON.stringify({ week: sheet.body.data.week, total_due: sheet.body.data.total_due, members: sheet.body.data.members.map((m: { name: string; due: string; status: string }) => `${m.name} ${m.due} ${m.status}`) }));
    expect(sheet.body.data.members.map((m: { due: string }) => m.due)).toEqual(['1023.00', '1023.00', '1023.00', '1023.00', '1023.00']);
    expect(sheet.body.data.total_due).toBe('5115.00');

    const amounts = ['1023.00', '1023.00', '600.00', null, '1023.00'];
    const lines = loans.flatMap((l, i) => (amounts[i] ? [{ client_uuid: randomUUID(), loan_id: l.id, amount: amounts[i], payment_mode: 'cash' }] : []));
    const body = { batch_id: randomUUID(), group_id: groupId, collected_at: at, confirmed_total: '3669.00', lines, unpaid: [{ loan_id: loans[3]!.id, reason: 'not_available', notes: 'DUMMY: away at the market' }] };
    const wrong = await agentA.agent.post('/api/v1/collections/group').set(csrf(agentA)).send({ ...body, confirmed_total: '3700.00' });
    console.log('[gate] counted total does not match:', wrong.status, wrong.body.code, wrong.body.detail);
    expect([wrong.status, wrong.body.code]).toEqual([422, 'total_mismatch']);

    const r = await agentA.agent.post('/api/v1/collections/group').set(csrf(agentA)).send(body);
    console.log('[gate] group sheet saved:', r.status, JSON.stringify({ posted: r.body.data?.posted, failed: r.body.data?.failed, results: r.body.data?.results?.map((x: { status: string; receipt_no: string }) => `${x.status} ${x.receipt_no}`), unpaid: r.body.data?.unpaid?.map((u: { status: string }) => u.status) }));
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body.data).toMatchObject({ posted: 4, failed: 0 });
    const again = await agentA.agent.post('/api/v1/collections/group').set(csrf(agentA)).send(body);
    expect(again.body.data.results.every((x: { replayed: boolean }) => x.replayed)).toBe(true);

    await drainDocs();
    const [c] = await ownerQuery(
      h,
      `SELECT (SELECT count(*)::int FROM payments WHERE collection_batch_id = $1) AS payments,
              (SELECT count(*)::int FROM collection_receipts r JOIN payments p ON p.id = r.payment_id WHERE p.collection_batch_id = $1) AS receipts,
              (SELECT count(*)::int FROM generated_documents g JOIN payments p ON p.id = g.payment_id WHERE p.collection_batch_id = $1 AND g.status = 'ready') AS receipt_pdfs,
              (SELECT count(*)::int FROM payments WHERE loan_id = $2) AS member4_payments,
              (SELECT count(*)::int FROM followups WHERE loan_id = $2 AND outcome = 'not_available') AS member4_followups`,
      [body.batch_id, loans[3]!.id],
    );
    console.log('[gate] database after the sheet:', JSON.stringify(c));
    expect(c).toEqual({ payments: 4, receipts: 4, receipt_pdfs: 4, member4_payments: 0, member4_followups: 1 });
    const after = await agentA.agent.get(`/api/v1/collections/groups/${groupId}/sheet?date=${due[0]}`);
    console.log('[gate] sheet after:', JSON.stringify({ collected: after.body.data.collected, short: after.body.data.short, members: after.body.data.members.map((m: { name: string; paid: string; status: string }) => `${m.name} ${m.paid} ${m.status}`) }));
    expect(after.body.data.members.map((m: { status: string }) => m.status)).toEqual(['paid', 'paid', 'partially_paid', 'due_today', 'paid']);
    expect([after.body.data.collected, after.body.data.short]).toEqual(['3669.00', '1446.00']);
    const alloc = await ownerQuery(h, "SELECT a.component, a.amount::text FROM payment_allocations a JOIN payments p ON p.id = a.payment_id WHERE p.loan_id = $1 ORDER BY a.component", [loans[0]!.id]);
    expect(alloc).toEqual([
      { component: 'interest', amount: '23.00' },
      { component: 'principal', amount: '1000.00' },
    ]);
  });
});

describe('gate: retries and parallel payments', () => {
  it('creates one payment when the same request is sent twice (same key, then same entry under a new key)', async () => {
    const key = randomUUID();
    const client = randomUUID();
    const body = { client_uuid: client, loan_id: loans[0]!.id, amount: '1023.00', payment_mode: 'cash', collected_at: `${due[1]}T10:30:00+05:30` };
    const a = await agentA.agent.post('/api/v1/collections').set(csrf(agentA)).set('Idempotency-Key', key).send(body);
    const b = await agentA.agent.post('/api/v1/collections').set(csrf(agentA)).set('Idempotency-Key', key).send(body);
    const c = await agentA.agent.post('/api/v1/collections').set(csrf(agentA)).set('Idempotency-Key', randomUUID()).send(body);
    console.log('[gate] same request three times:', [a, b, c].map((r) => `${r.status} ${r.body.data?.payment_no} replayed=${r.body.data?.replayed}`).join(' | '));
    expect([a.status, b.status, c.status]).toEqual([201, 201, 201]);
    expect(new Set([a, b, c].map((r) => r.body.data.payment_id)).size).toBe(1);
    expect([a.body.data.replayed, b.body.data.replayed, c.body.data.replayed]).toEqual([false, true, true]);
    const [n] = await ownerQuery(h, 'SELECT count(*)::int AS n FROM payments WHERE client_uuid = $1', [client]);
    expect(n.n).toBe(1);
  });

  it('posts two payments sent at the same moment in turn (T-19)', async () => {
    const at = `${due[2]}T10:30:00+05:30`;
    const [x, y] = await Promise.all([pay(credit, loans[1]!.id, '1023.00', at), pay(credit, loans[1]!.id, '1023.00', at)]);
    console.log('[gate] T-19 two at once:', x.status, x.body.data?.payment_no, y.status, y.body.data?.payment_no);
    expect([x.status, y.status]).toEqual([201, 201]);
    const b = await balances(loans[1]!.id);
    console.log('[gate] T-19 instalments after:', b.paid);
    expect(b.paid.split(' ').slice(0, 3)).toEqual(['1:1000.00+23.00', '2:1000.00+23.00', '3:1000.00+23.00']);
    const k = await consistent(loans[1]!.id);
    expect(k).toEqual({ ledger: '3069.00', allocations: '3069.00', cache: '3069.00', posted: '3069.00' });
  });

  it('leaves a correct balance after 20 parallel payments', async () => {
    const id = loans[4]!.id;
    const before = await consistent(id);
    const now = new Date().toISOString();
    const results = await Promise.all(Array.from({ length: 20 }, () => pay(agentA, id, '100.00', now)));
    const statuses = results.map((r) => r.status);
    console.log('[gate] 20 parallel payments, statuses:', JSON.stringify(statuses.reduce<Record<number, number>>((t, s) => ({ ...t, [s]: (t[s] ?? 0) + 1 }), {})));
    expect(statuses.every((s) => s === 201)).toBe(true);
    expect(new Set(results.map((r) => r.body.data.receipt_no)).size).toBe(20);
    const after = await consistent(id);
    const [bal] = await ownerQuery(h, 'SELECT principal_outstanding::text AS p FROM v_loan_balances WHERE loan_id = $1', [id]);
    const [alloc] = await ownerQuery(h, "SELECT coalesce(sum(a.amount),0)::text AS principal FROM payment_allocations a JOIN payments p ON p.id = a.payment_id WHERE p.loan_id = $1 AND a.component = 'principal'", [id]);
    console.log('[gate] after 20 parallel payments:', JSON.stringify({ before, after, principal_outstanding: bal.p, principal_paid: alloc.principal }));
    expect(after).toEqual({ ledger: '3023.00', allocations: '3023.00', cache: '3023.00', posted: '3023.00' });
    expect(Number(before.posted) + 2000).toBe(Number(after.posted));
    expect((10000 - Number(alloc.principal)).toFixed(2)).toBe(bal.p);
  });
});

describe('gate: rules on the amount and the mode', () => {
  it('refuses more than is due (Q-45), a partial when switched off (Q-39), payment through the leader (Q-38) and a loan that is not active', async () => {
    // C-02: money above what is due goes to savings; with savings switched off it is refused as before.
    await ownerQuery(h, "UPDATE settings SET value = 'false'::jsonb WHERE key = 'savings_enabled'");
    const big = await pay(credit, loans[0]!.id, '99999.00', new Date().toISOString());
    await ownerQuery(h, "UPDATE settings SET value = 'true'::jsonb WHERE key = 'savings_enabled'");
    console.log('[gate] more than due:', big.status, big.body.code, big.body.detail);
    expect([big.status, big.body.code]).toEqual([422, 'amount_exceeds_due']);
    await ownerQuery(h, "UPDATE settings SET value = 'false'::jsonb WHERE key = 'partial_payment_allowed'");
    const part = await pay(credit, loans[0]!.id, '10.00', new Date().toISOString());
    await ownerQuery(h, "UPDATE settings SET value = 'true'::jsonb WHERE key = 'partial_payment_allowed'");
    expect([part.status, part.body.code]).toEqual([422, 'partial_not_allowed']);
    const leader = await agentA.agent.post('/api/v1/collections/group').set(csrf(agentA)).send({ batch_id: randomUUID(), group_id: groupId, collected_at: new Date().toISOString(), confirmed_total: '10.00', lines: [{ client_uuid: randomUUID(), loan_id: loans[0]!.id, amount: '10.00', payment_mode: 'cash', paid_through_leader: true }] });
    console.log('[gate] paid through leader while Q-38 is open:', leader.status, JSON.stringify(leader.body.data.results[0]));
    expect(leader.status).toBe(207);
    expect(leader.body.data.results[0]).toMatchObject({ status: 'failed', code: 'validation_failed' });
    const [demo] = await ownerQuery(h, "SELECT id FROM loans WHERE loan_no = 'DUMMY-LN-0001'");
    const inactive = await pay(credit, demo.id, '10.00', new Date().toISOString());
    expect([inactive.status, inactive.body.code]).toEqual([409, 'loan_not_active']);
    const noRef = await pay(credit, loans[2]!.id, '10.00', new Date().toISOString(), { payment_mode: 'upi' });
    expect([noRef.status, noRef.body.code]).toEqual([422, 'reference_required']);
  });

  it("keeps a field agent's UPI waiting for the Credit Manager: rejected leaves the balance unchanged; confirmed posts with a receipt", async () => {
    const now = new Date().toISOString();
    const before = await balances(loans[2]!.id);
    const upi = await pay(agentA, loans[2]!.id, '200.00', now, { payment_mode: 'upi', transaction_reference: 'DUMMY-UPI-7001' });
    expect(upi.body.data, JSON.stringify(upi.body)).toMatchObject({ status: 'pending_confirmation', receipt_no: null });
    const dup = await pay(agentA, loans[2]!.id, '100.00', now, { payment_mode: 'upi', transaction_reference: 'DUMMY-UPI-7001' });
    expect([dup.status, dup.body.code]).toEqual([409, 'reference_in_use']);
    const shared = await pay(agentA, loans[4]!.id, '150.00', now, { payment_mode: 'upi', transaction_reference: 'DUMMY-UPI-7001' });
    expect(shared.body.data.status).toBe('pending_confirmation');
    const list = await admin.agent.get('/api/v1/collections?status=pending_confirmation');
    console.log('[gate] waiting confirmation:', JSON.stringify(list.body.data.map((p: { payment_no: string; amount: string; same_reference: unknown }) => `${p.payment_no} ${p.amount} same_ref=${JSON.stringify(p.same_reference)}`)));
    expect(list.body.data.find((p: { id: string }) => p.id === upi.body.data.payment_id).same_reference).toEqual({ count: 2, total: '350.00' });

    expect((await agentA.agent.post(`/api/v1/collections/${upi.body.data.payment_id}/confirm`).set(csrf(agentA)).send({ decision: 'posted' })).status).toBe(403);
    // R-06: a field agent's payment is the Credit Manager's to confirm, not the Admin's.
    const byAdmin = await admin.agent.post(`/api/v1/collections/${upi.body.data.payment_id}/confirm`).set(csrf(admin)).send({ decision: 'posted' });
    expect([byAdmin.status, byAdmin.body.code, byAdmin.body.detail]).toEqual([403, 'forbidden', 'This payment is confirmed by the Branch Credit Manager']);
    const rej = await credit.agent.post(`/api/v1/collections/${upi.body.data.payment_id}/confirm`).set(csrf(credit)).send({ decision: 'rejected', remarks: 'DUMMY: not on the statement' });
    expect(rej.body.data).toMatchObject({ status: 'rejected' });
    const afterReject = await balances(loans[2]!.id);
    console.log('[gate] UPI rejected, balance before/after:', JSON.stringify(before), JSON.stringify(afterReject));
    expect(afterReject).toEqual(before);
    const twice = await credit.agent.post(`/api/v1/collections/${upi.body.data.payment_id}/confirm`).set(csrf(credit)).send({ decision: 'posted' });
    expect([twice.status, twice.body.code]).toEqual([409, 'not_pending']);
    const ok = await credit.agent.post(`/api/v1/collections/${shared.body.data.payment_id}/confirm`).set(csrf(credit)).send({ decision: 'posted', remarks: 'DUMMY: seen on statement' });
    console.log('[gate] UPI confirmed:', ok.status, JSON.stringify(ok.body.data));
    expect(ok.body.data).toMatchObject({ status: 'posted' });
    expect(ok.body.data.receipt_no).toMatch(/^NWR-BR-01-\d{4}-\d{6}$/);
  });

  it("R-06: a Credit Manager's UPI is confirmed by the Admin, never by who recorded it", async () => {
    const mine = await pay(credit, loans[4]!.id, '10.00', new Date().toISOString(), { payment_mode: 'upi', transaction_reference: 'DUMMY-UPI-7002' });
    const id = mine.body.data.payment_id as string;
    const send = (s: Session, decision: string) => s.agent.post(`/api/v1/collections/${id}/confirm`).set(csrf(s)).send({ decision });
    const before = await balances(loans[4]!.id);
    for (const decision of ['posted', 'rejected']) {
      const r = await send(credit, decision);
      expect([r.status, r.body.code]).toEqual([403, 'same_person']);
    }
    // The branch's Admin of today: even with the Admin's role for the day, the recorder stays refused.
    await ownerQuery(h, "INSERT INTO role_covers (user_id, role_id, from_date, to_date, reason, granted_by) SELECT $1, r.id, (now() AT TIME ZONE 'Asia/Kolkata')::date, (now() AT TIME ZONE 'Asia/Kolkata')::date, 'DUMMY leave', $2 FROM roles r WHERE r.code = 'ADMIN'", [credit.userId, admin.userId]);
    const covering = await send(credit, 'posted');
    expect([covering.status, covering.body.code]).toEqual([403, 'same_person']);
    await ownerQuery(h, 'UPDATE role_covers SET ended_at = now(), ended_by = $2 WHERE user_id = $1', [credit.userId, admin.userId]);
    expect(await balances(loans[4]!.id)).toEqual(before);
    const seen = async (s: Session) => (await s.agent.get('/api/v1/collections?status=pending_confirmation')).body.data.find((p: { id: string }) => p.id === id).cannot_confirm;
    expect([await seen(credit), await seen(admin)]).toEqual(['You recorded this payment, so another person must confirm it', null]);
    const refused = await ownerQuery(h, "SELECT count(*)::int AS n FROM audit_logs WHERE action = 'access.refused' AND actor_id = $1 AND entity_id LIKE '%confirm%'", [credit.userId]);
    expect(refused[0].n).toBe(3);
    expect((await send(admin, 'posted')).body.data).toMatchObject({ status: 'posted' });
  });
});

describe('gate: business dates (T-20)', () => {
  it('puts a payment at 23:59 IST on that day and one at 00:01 IST on the next', async () => {
    const day = addDays(due[1]!, -1);
    const late = await pay(credit, loans[2]!.id, '50.00', `${day}T23:59:00+05:30`);
    const early = await pay(credit, loans[2]!.id, '50.00', `${due[1]}T00:01:00+05:30`);
    const rows = await ownerQuery(h, "SELECT p.payment_no, p.collected_at AT TIME ZONE 'UTC' AS utc, g.value_date::text FROM payments p JOIN loan_ledger g ON g.payment_id = p.id WHERE p.id IN ($1,$2) ORDER BY p.collected_at", [late.body.data.payment_id, early.body.data.payment_id]);
    console.log('[gate] T-20:', JSON.stringify(rows.map((r) => ({ payment: r.payment_no, utc: (r.utc as Date).toISOString?.() ?? r.utc, value_date: r.value_date }))));
    expect([late.body.data.value_date, early.body.data.value_date]).toEqual([day, due[1]]);
    expect(rows.map((r) => r.value_date)).toEqual([day, due[1]]);
  });
});

describe('gate: interest job and reversal', () => {
  it('posts one demand per instalment when run twice (T-15)', async () => {
    const pool = new pg.Pool({ connectionString: h.ownerUrl, max: 2 });
    try {
      const a = await runInterestDemand(pool, istToday());
      const b = await runInterestDemand(pool, istToday());
      console.log('[gate] T-15 interest job run 1:', JSON.stringify(a), 'run 2:', JSON.stringify(b));
      expect(b.posted).toBe(0);
      const [d] = await ownerQuery(h, "SELECT count(*)::int AS demands, count(DISTINCT instalment_id)::int AS instalments FROM loan_ledger WHERE entry_type = 'interest_demand'");
      expect(d.demands).toBe(d.instalments);
    } finally {
      await pool.end();
    }
  });

  it('refuses the requester and restores the balance when an admin approves (T-13)', async () => {
    const id = loans[0]!.id;
    const before = await balances(id);
    const p = await pay(agentA, id, '1023.00', new Date().toISOString());
    expect(p.status, JSON.stringify(p.body)).toBe(201);
    const mid = await balances(id);
    const req = await credit.agent.post(`/api/v1/collections/${p.body.data.payment_id}/reversal-requests`).set(csrf(credit)).send({ reason: 'DUMMY: entered on the wrong loan' });
    expect(req.status, JSON.stringify(req.body)).toBe(201);
    const open = await agentA.agent.post(`/api/v1/collections/${p.body.data.payment_id}/reversal-requests`).set(csrf(agentA)).send({ reason: 'DUMMY: again' });
    expect([open.status, open.body.code]).toEqual([409, 'reversal_open']);
    await reauth(credit);
    const decide = () => credit.agent.post(`/api/v1/reversal-requests/${req.body.data.id}/decide`).set(csrf(credit)).send({ decision: 'approved' });
    expect((await decide()).body.code).toBe('forbidden');
    // Standing in for the admin does not let them approve their own request (A7 rule 5).
    const [cover] = await ownerQuery(h, "INSERT INTO role_covers (user_id, role_id, from_date, to_date, reason, granted_by) SELECT $1, id, (now() AT TIME ZONE 'Asia/Kolkata')::date, (now() AT TIME ZONE 'Asia/Kolkata')::date, 'DUMMY leave', $2 FROM roles WHERE code = 'ADMIN' RETURNING id", [credit.userId, admin.userId]);
    const self = await decide();
    await ownerQuery(h, 'UPDATE role_covers SET ended_at = now(), ended_by = $2 WHERE id = $1', [cover.id, admin.userId]);
    console.log('[gate] reversal decided by the requester:', self.status, self.body.code, self.body.detail);
    expect([self.status, self.body.code]).toEqual([403, 'same_person']);
    await reauth(admin);
    const ok = await admin.agent.post(`/api/v1/reversal-requests/${req.body.data.id}/decide`).set(csrf(admin)).send({ decision: 'approved', remarks: 'DUMMY: checked' });
    expect(ok.body.data, JSON.stringify(ok.body)).toMatchObject({ status: 'approved', payment_status: 'reversed' });
    const after = await balances(id);
    console.log('[gate] T-13 balance before payment:', JSON.stringify(before), '\n        after payment:', JSON.stringify(mid), '\n        after reversal:', JSON.stringify(after));
    expect(after).toEqual(before);
    expect(mid).not.toEqual(before);
    const [r] = await ownerQuery(h, 'SELECT r.receipt_no, r.voided_at IS NOT NULL AS voided, r.void_reason FROM collection_receipts r WHERE r.payment_id = $1', [p.body.data.payment_id]);
    expect(r.voided).toBe(true);
    const k = await consistent(id);
    expect([k.ledger, k.allocations, k.cache]).toEqual([k.posted, k.posted, k.posted]);
  });

  it('reverses an older payment after a newer one: ledger correct, instalments rebuilt, loan overdue (T-14)', async () => {
    const id = loans[3]!.id;
    const older = await pay(credit, id, '1023.00', `${due[0]}T11:00:00+05:30`);
    const newer = await pay(credit, id, '1023.00', `${due[1]}T11:00:00+05:30`);
    expect([older.status, newer.status]).toEqual([201, 201]);
    const req = await agentA.agent.post(`/api/v1/collections/${older.body.data.payment_id}/reversal-requests`).set(csrf(agentA)).send({ reason: 'DUMMY: cash was counterfeit' });
    expect(req.status, JSON.stringify(req.body)).toBe(201);
    await reauth(admin);
    const ok = await admin.agent.post(`/api/v1/reversal-requests/${req.body.data.id}/decide`).set(csrf(admin)).send({ decision: 'approved' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const b = await balances(id);
    const k = await consistent(id);
    const [o] = await ownerQuery(h, 'SELECT oldest_unpaid_due_date::text AS d, days_overdue FROM v_overdue_loans WHERE loan_id = $1', [id]);
    console.log('[gate] T-14 instalments:', b.paid, '\n        ledger/allocations/cache/posted:', JSON.stringify(k), '\n        overdue from', o?.d, 'days', o?.days_overdue);
    expect(b.paid.split(' ').slice(0, 2)).toEqual(['1:0.00+0.00', '2:1000.00+23.00']);
    expect(k).toEqual({ ledger: '1023.00', allocations: '1023.00', cache: '1023.00', posted: '1023.00' });
    expect(o.d).toBe(due[0]);
  });
});

describe('gate: receipts survive the pdf service being down', () => {
  it('posts the payment, keeps the receipt queued, and renders it once the service is back', async () => {
    const config = h.built.app.get<symbol, AppConfig>(CONFIG);
    const url = config.pdf.url;
    config.pdf.url = 'http://127.0.0.1:9';
    let p;
    try {
      p = await pay(agentA, loans[1]!.id, '100.00', new Date().toISOString());
      await drainDocs();
    } finally {
      config.pdf.url = url;
    }
    expect(p.body.data, JSON.stringify(p.body)).toMatchObject({ status: 'posted' });
    const [q] = await ownerQuery(h, 'SELECT status, attempts, error_message FROM generated_documents WHERE payment_id = $1', [p.body.data.payment_id]);
    console.log('[gate] pdf down: payment', p.body.data.payment_no, p.body.data.status, 'receipt', p.body.data.receipt_no, 'document', JSON.stringify(q));
    expect(q).toMatchObject({ status: 'queued', attempts: 1 });
    const link = await agentA.agent.post(`/api/v1/receipts/${p.body.data.receipt_no}/print-link`).set(csrf(agentA)).send({});
    expect([link.status, link.body.code]).toEqual([409, 'document_not_ready']);
    const picked = await h.built.app.get(DocumentsService).retryQueued(0);
    // The step of a restart: a paper that was started is finished before the database closes.
    await h.built.app.get(DocumentsService).onModuleDestroy();
    const [r] = await ownerQuery(h, 'SELECT status, attempts, error_message FROM generated_documents WHERE payment_id = $1', [p.body.data.payment_id]);
    console.log('[gate] pdf back: retry picked', picked, 'document', JSON.stringify(r));
    expect(r).toMatchObject({ status: 'ready', attempts: 2, error_message: null });
    const ok = await agentA.agent.post(`/api/v1/receipts/${p.body.data.receipt_no}/print-link`).set(csrf(agentA)).send({});
    expect(ok.body.data).toMatchObject({ copy: 'original' });
    const dup = await agentA.agent.post(`/api/v1/receipts/${p.body.data.receipt_no}/print-link`).set(csrf(agentA)).send({ duplicate: true });
    expect([dup.status, dup.body.code]).toEqual([409, 'document_not_ready']);
    await drainDocs();
    const dup2 = await agentA.agent.post(`/api/v1/receipts/${p.body.data.receipt_no}/print-link`).set(csrf(agentA)).send({ duplicate: true });
    expect(dup2.body.data, JSON.stringify(dup2.body)).toMatchObject({ copy: 'duplicate' });
    const detail = await agentA.agent.get(`/api/v1/receipts/${p.body.data.receipt_no}`);
    expect(detail.body.data).toMatchObject({ receipt_no: p.body.data.receipt_no, amount: '100.00', voided_at: null });
    expect((await agentB.agent.get(`/api/v1/receipts/${p.body.data.receipt_no}`)).status).toBe(404);
    expect((await agentB.agent.get(`/api/v1/collections/${p.body.data.payment_id}`)).status).toBe(404);
  });
});

describe('overdue and follow-ups', () => {
  it('lists overdue loans with their band and totals by band', async () => {
    const list = await admin.agent.get('/api/v1/overdue');
    console.log('[gate] overdue:', JSON.stringify(list.body.data.map((o: { loan_no: string; days_overdue: number; band: string; overdue_amount: string; outstanding: string }) => `${o.loan_no} ${o.days_overdue}d ${o.band} overdue ${o.overdue_amount} outstanding ${o.outstanding}`)));
    const mine = list.body.data.filter((o: { loan_id: string }) => loans.some((l) => l.id === o.loan_id));
    expect(mine.length).toBeGreaterThan(0);
    const l4 = mine.find((o: { loan_id: string }) => o.loan_id === loans[3]!.id);
    expect(l4.due_date).toBe(due[0]);
    const s = await admin.agent.get('/api/v1/overdue/summary?group_by=agent');
    console.log('[gate] overdue summary:', JSON.stringify(s.body.data));
    expect(s.body.data.map((b: { band: string }) => b.band)).toEqual(['1-7', '8-14', '15-30', '31-60', '61-90', '91+']);
    const total = s.body.data.reduce((t: number, b: { loans: number }) => t + b.loans, 0);
    expect(total).toBe(list.body.meta.total);
    expect((await agentB.agent.get('/api/v1/overdue')).body.data.some((o: { loan_id: string }) => loans.some((l) => l.id === o.loan_id))).toBe(false);
  });

  it('needs a reason outside 9:00–18:00 IST and alerts admins; a promise needs a date', async () => {
    const day = istToday();
    const late = { loan_id: loans[3]!.id, channel: 'phone', contacted_at: `${addDays(day, -1)}T19:30:00+05:30`, outcome: 'not_available' };
    const r1 = await agentA.agent.post('/api/v1/followups').set(csrf(agentA)).send(late);
    console.log('[gate] follow-up at 19:30 IST without a reason:', r1.status, r1.body.code, r1.body.detail);
    expect([r1.status, r1.body.code]).toEqual([422, 'outside_contact_hours']);
    const r2 = await agentA.agent.post('/api/v1/followups').set(csrf(agentA)).send({ ...late, outside_hours_reason: 'DUMMY: borrower called back' });
    expect(r2.status, JSON.stringify(r2.body)).toBe(201);
    const [n] = await ownerQuery(h, "SELECT count(*)::int AS n FROM notifications WHERE template_code = 'contact_outside_hours'");
    expect(n.n).toBeGreaterThan(0);
    const noDate = await agentA.agent.post('/api/v1/followups').set(csrf(agentA)).send({ loan_id: loans[3]!.id, channel: 'meeting', contacted_at: `${day}T03:30:00Z`, outcome: 'promise_to_pay' });
    expect([noDate.status, noDate.body.code]).toEqual([422, 'validation_failed']);
    const noDay = await agentA.agent.post('/api/v1/collections/not-paid').set(csrf(agentA)).send({ loan_id: loans[3]!.id, reason: 'not_available', promised_amount: '500.00' });
    expect(noDay.body.errors, JSON.stringify(noDay.body)).toEqual([expect.objectContaining({ field: 'promised_date' })]);
    const promise = await agentA.agent.post('/api/v1/followups').set(csrf(agentA)).send({ loan_id: loans[3]!.id, channel: 'meeting', contacted_at: `${addDays(day, -1)}T05:30:00Z`, outcome: 'promise_to_pay', promised_amount: '1023.00', promised_date: addDays(day, 3) });
    expect(promise.status, JSON.stringify(promise.body)).toBe(201);
    const hist = await agentA.agent.get(`/api/v1/loans/${loans[3]!.id}/followups`);
    expect(hist.body.data.map((f: { outcome: string }) => f.outcome)).toEqual(['not_available', 'promise_to_pay', 'not_available']);
    expect((await agentB.agent.get(`/api/v1/loans/${loans[3]!.id}/followups`)).status).toBe(404);
  });

  it('thirty follow-ups at the same moment are all answered', async () => {
    const at = `${addDays(istToday(), -1)}T05:30:00Z`;
    const all = await Promise.all(Array.from({ length: 30 }, () => agentA.agent.post('/api/v1/followups').set(csrf(agentA)).set('Idempotency-Key', randomUUID()).send({ loan_id: loans[2]!.id, channel: 'phone', contacted_at: at, outcome: 'not_available' })));
    expect(all.map((r) => r.status)).toEqual(Array(30).fill(201));
  }, 30_000);
});
