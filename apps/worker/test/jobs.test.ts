/**
 * Slice 6 gate 4 and 5, worker side: the interest demand job posts one demand per due instalment
 * however often it runs, and reconciliation (§33.3 checks 1, 2 and 5) is clean on correct books and
 * reports a deliberately broken copy. Jobs connect as the limited newwin_app role, as in Compose.
 */
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setAppRolePassword } from '../../../database/src/migrate.js';
import { freshDatabase } from '../../../database/tests/helpers.js';
import { runInterestDemand } from '../src/jobs/interest-demand.js';
import { runReconciliation } from '../src/jobs/reconciliation.js';
import { makeScheduler } from '../src/schedule.js';

// newwin_app is a server-wide role: one password for every database this file creates.
const pw = randomBytes(12).toString('hex');

interface Books {
  db: { url: string; drop: () => Promise<void> };
  owner: pg.Client;
  app: pg.Pool;
  loanId: string;
  instalments: string[];
}

/** A DUMMY active loan posted the way the API posts it: ₹10,000, three weekly instalments with ₹23.08 interest each. */
async function books(prefix: string): Promise<Books> {
  const db = await freshDatabase(prefix);
  const owner = new pg.Client({ connectionString: db.url });
  await owner.connect();
  await setAppRolePassword(owner, pw);
  const one = async (sql: string, params: unknown[] = []) => (await owner.query(sql, params)).rows[0].id as string;
  const org = await one('SELECT id FROM organizations LIMIT 1');
  const branch = await one(`INSERT INTO branches (organization_id, code, name, city) VALUES ($1,'BR-W','DUMMY','Coimbatore') RETURNING id`, [org]);
  const center = await one(`INSERT INTO centers (branch_id, code, name) VALUES ($1,'C-W','DUMMY') RETURNING id`, [branch]);
  const admin = await one(`INSERT INTO users (organization_id, full_name, phone, password_hash) VALUES ($1,'DUMMY Admin','9000000951','x') RETURNING id`, [org]);
  const admin2 = await one(`INSERT INTO users (organization_id, full_name, phone, password_hash) VALUES ($1,'DUMMY Admin 2','9000000952','x') RETURNING id`, [org]);
  const agent = await one(`INSERT INTO users (organization_id, full_name, phone, password_hash) VALUES ($1,'DUMMY Agent','9000000953','x') RETURNING id`, [org]);
  await owner.query(`INSERT INTO agent_profiles (user_id, agent_code, branch_id) VALUES ($1,'AG-W',$2)`, [agent, branch]);
  const customer = await one(
    `INSERT INTO customers (customer_code, organization_id, branch_id, center_id, full_name, date_of_birth, primary_mobile, created_by) VALUES ('W-1',$1,$2,$3,'DUMMY','1990-01-01','9000000961',$4) RETURNING id`,
    [org, branch, center, admin],
  );
  const product = await one(`INSERT INTO loan_products (organization_id, code, name, loan_type) VALUES ($1,'P-W','DUMMY','individual') RETURNING id`, [org]);
  const appId = await one(
    `INSERT INTO loan_applications (application_no, product_id, loan_type, branch_id, agent_id, requested_total, tenure_weeks, purpose, status) VALUES ('A-W',$1,'individual',$2,$3,10000.00,3,'DUMMY','approved') RETURNING id`,
    [product, branch, agent],
  );
  const member = await one(
    `INSERT INTO application_members (application_id, customer_id, member_application_no, requested_amount, sanctioned_amount, member_status, cycle_type, tenure_weeks, purpose) VALUES ($1,$2,'A-W-1',10000.00,10000.00,'approved','first',10,'DUMMY purpose') RETURNING id`,
    [appId, customer],
  );
  const evidence = await one(`INSERT INTO files (storage_key, original_name, mime_type, size_bytes, sha256, classification, scan_status) VALUES ('k-w','dummy.pdf','application/pdf',10,repeat('a',64),'financial','clean') RETURNING id`);

  await owner.query('BEGIN');
  const loanId = await one(
    `INSERT INTO loans (loan_no, application_id, application_member_id, customer_id, branch_id, loan_type, sanctioned_amount, disbursed_amount, status, sanctioned_at, activated_at) VALUES ('NWL-W-1',$1,$2,$3,$4,'individual',10000.00,10000.00,'active',now(),now()) RETURNING id`,
    [appId, member, customer, branch],
  );
  const d = await one(
    `INSERT INTO disbursements (disbursement_no, loan_id, approved_amount, net_amount, payment_method, beneficiary_name, status, prepared_by, authorised_by, disbursed_on) VALUES ('D-W-1',$1,10000.00,10000.00,'cash','DUMMY','successful',$2,$3,'2027-01-04') RETURNING id`,
    [loanId, admin, admin2],
  );
  await owner.query(`INSERT INTO disbursement_transactions (disbursement_id, attempt_no, amount, result, transaction_reference, evidence_file_id, occurred_at, recorded_by) VALUES ($1,1,10000.00,'successful','UTR-W-1',$2,now(),$3)`, [d, evidence, admin]);
  await owner.query(`INSERT INTO loan_ledger (loan_id, posting_id, entry_type, component, debit, value_date, disbursement_id, narration, posted_by) VALUES ($1,gen_random_uuid(),'disbursement','principal',10000.00,'2027-01-04',$2,'DUMMY',$3)`, [loanId, d, admin]);
  const schedule = await one(`INSERT INTO repayment_schedules (loan_id, version_no, principal_total, interest_total, instalment_count, reason, engine_version, created_by) VALUES ($1,1,10000.00,69.24,3,'disbursement','test',$2) RETURNING id`, [loanId, admin]);
  const instalments: string[] = [];
  for (const [no, due, p] of [
    [1, '2027-01-11', '3333.33'],
    [2, '2027-01-18', '3333.33'],
    [3, '2027-01-25', '3333.34'],
  ] as const) {
    instalments.push(await one(`INSERT INTO repayment_instalments (schedule_id, loan_id, instalment_no, due_date, principal_due, interest_due) VALUES ($1,$2,$3,$4,$5,23.08) RETURNING id`, [schedule, loanId, no, due, p]));
  }
  await owner.query('COMMIT');

  const url = new URL(db.url);
  url.username = 'newwin_app';
  url.password = pw;
  return { db, owner, app: new pg.Pool({ connectionString: url.toString(), max: 2 }), loanId, instalments };
}

let clean: Books;
let broken: Books;

beforeAll(async () => {
  clean = await books('worker_jobs_clean');
  broken = await books('worker_jobs_broken');
}, 120_000);
afterAll(async () => {
  for (const b of [clean, broken]) {
    if (!b) continue;
    await b.app.end();
    await b.owner.end();
    await b.db.drop();
  }
});

const demandsPerInstalment = async (b: Books) =>
  (
    await b.owner.query(
      `SELECT i.instalment_no, count(g.id)::int AS demands, coalesce(sum(g.debit),0)::numeric(14,2)::text AS amount
         FROM repayment_instalments i LEFT JOIN loan_ledger g ON g.instalment_id = i.id AND g.entry_type = 'interest_demand'
        WHERE i.loan_id = $1 GROUP BY i.instalment_no ORDER BY i.instalment_no`,
      [b.loanId],
    )
  ).rows;

describe('gate 4: the interest demand job posts one demand per instalment, however often it runs', () => {
  it('posts the due instalments once; a rerun posts nothing; a later date adds only the new one', async () => {
    const first = await runInterestDemand(clean.app, '2027-01-18');
    const second = await runInterestDemand(clean.app, '2027-01-18');
    console.log('[gate] interest demand, run 1:', JSON.stringify(first));
    console.log('[gate] interest demand, run 2:', JSON.stringify(second));
    expect(first).toEqual({ asOf: '2027-01-18', posted: 2, alreadyPosted: 0 });
    expect(second).toEqual({ asOf: '2027-01-18', posted: 0, alreadyPosted: 2 });
    const third = await runInterestDemand(clean.app, '2027-01-25');
    expect(third).toEqual({ asOf: '2027-01-25', posted: 1, alreadyPosted: 2 });
    const rows = await demandsPerInstalment(clean);
    console.log('[gate] demands per instalment:', JSON.stringify(rows));
    expect(rows).toEqual([
      { instalment_no: 1, demands: 1, amount: '23.08' },
      { instalment_no: 2, demands: 1, amount: '23.08' },
      { instalment_no: 3, demands: 1, amount: '23.08' },
    ]);
  });

  it('runs both jobs from the minute tick only once they are due in IST', async () => {
    const logs: string[] = [];
    const tick = makeScheduler(clean.app, (_l, msg) => logs.push(msg));
    await tick(new Date('2027-01-25T18:32:00Z')); // 00:02 IST on 26 Jan: nothing due yet
    expect(logs).toEqual([]);
    await tick(new Date('2027-01-25T18:36:00Z')); // 00:06 IST: interest, then verification expiry (Slice 9)
    await tick(new Date('2027-01-25T18:40:00Z')); // same day: not again
    expect(logs).toEqual(['interest demand posted', 'verification expiry checked']);
    await tick(new Date('2027-01-25T19:31:00Z')); // 01:01 IST: reconciliation
    await tick(new Date('2027-01-25T19:45:00Z')); // already stored for this date
    expect(logs).toEqual(['interest demand posted', 'verification expiry checked', 'reconciliation clean']);
  });
});

describe('gate 5: reconciliation is clean on correct books and reports a broken copy', () => {
  it('stores a clean run with zero findings', async () => {
    await runInterestDemand(clean.app, '2027-01-25');
    const r = await runReconciliation(clean.app, '2027-01-26', 'manual');
    console.log('[gate] reconciliation, correct books:', JSON.stringify({ loans_checked: r.loansChecked, findings: r.findings }));
    expect(r.findings).toEqual([]);
    const stored = await clean.owner.query('SELECT finding_count, checks FROM reconciliation_runs WHERE id = $1', [r.runId]);
    expect(stored.rows[0]).toEqual({ finding_count: 0, checks: ['ledger_principal', 'instalment_paid', 'active_loan_disbursement', 'active_loan_schedule', 'payment_split', 'savings_balance'] });
  });

  it('reports each difference in a deliberately broken copy', async () => {
    // Break the copy as a direct database edit would: a paid amount with no payment behind it, and
    // an active loan whose disbursement row is no longer successful.
    await broken.owner.query(`UPDATE repayment_instalments SET principal_paid = 50.00 WHERE id = $1`, [broken.instalments[0]]);
    await broken.owner.query(`ALTER TABLE disbursements DISABLE TRIGGER USER`);
    await broken.owner.query(`UPDATE disbursements SET status = 'processing' WHERE loan_id = $1`, [broken.loanId]);
    await broken.owner.query(`ALTER TABLE disbursements ENABLE TRIGGER USER`);
    const r = await runReconciliation(broken.app, '2027-01-26', 'manual');
    console.log('[gate] reconciliation, broken copy:\n' + r.findings.map((f) => `  ${f.check_code}: ${f.detail} (expected ${f.expected}, actual ${f.actual})`).join('\n'));
    expect(r.findings.map((f) => f.check_code).sort()).toEqual(['active_loan_disbursement', 'instalment_paid', 'ledger_principal']);
    const stored = await broken.owner.query('SELECT count(*)::int AS n FROM reconciliation_findings WHERE run_id = $1', [r.runId]);
    expect(stored.rows[0].n).toBe(3);
    const err = await broken.owner.query('DELETE FROM reconciliation_findings').catch((e: Error) => e.message);
    expect(String(err)).toMatch(/append-only/);
  });
});
