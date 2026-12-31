import type pg from 'pg';

/** §33.3 checks this slice can run: 1, 2 and 5. Checks 3 (cash handover) and 4 (receipts) arrive with collections. */
export const CHECKS = ['ledger_principal', 'instalment_paid', 'active_loan_disbursement', 'active_loan_schedule', 'payment_split', 'savings_balance'] as const;

interface Finding {
  check_code: (typeof CHECKS)[number];
  loan_id: string | null;
  instalment_id: string | null;
  detail: string;
  expected: string | null;
  actual: string | null;
}

export interface ReconciliationResult {
  runId: string;
  runDate: string;
  loansChecked: number;
  findings: Finding[];
}

/**
 * Compares the ledger with the rest of the books and stores every difference (decision 0004). The
 * run and its findings are append-only, so a later clean run never hides an earlier problem.
 */
export async function runReconciliation(pool: pg.Pool, runDate: string, triggeredBy: 'schedule' | 'manual'): Promise<ReconciliationResult> {
  const startedAt = new Date();
  const findings: Finding[] = [];

  // 1. Ledger principal = disbursed − principal paid − waived − written off.
  const p = await pool.query<{ loan_id: string; loan_no: string; expected: string; actual: string }>(
    `WITH g AS (
       SELECT loan_id,
              sum(debit - credit) FILTER (WHERE component = 'principal') AS actual,
              sum(credit) FILTER (WHERE component = 'principal' AND entry_type IN ('waiver','write_off')) AS waived
         FROM loan_ledger GROUP BY loan_id),
     paid AS (
       SELECT i.loan_id, sum(i.principal_paid) AS principal_paid
         FROM repayment_instalments i JOIN repayment_schedules s ON s.id = i.schedule_id AND s.is_current
        GROUP BY i.loan_id)
     SELECT l.id AS loan_id, l.loan_no,
            ((CASE WHEN l.status IN ('active','closed','written_off') THEN coalesce(l.disbursed_amount, 0) ELSE 0 END)
              - coalesce(paid.principal_paid, 0) - coalesce(g.waived, 0))::numeric(14,2)::text AS expected,
            coalesce(g.actual, 0)::numeric(14,2)::text AS actual
       FROM loans l LEFT JOIN g ON g.loan_id = l.id LEFT JOIN paid ON paid.loan_id = l.id`,
  );
  for (const r of p.rows) {
    if (r.expected !== r.actual) findings.push({ check_code: 'ledger_principal', loan_id: r.loan_id, instalment_id: null, detail: `${r.loan_no}: ledger principal differs from disbursed less paid, waived and written off`, expected: r.expected, actual: r.actual });
  }

  // 2. Instalment paid columns = sum of allocations.
  const a = await pool.query<{ loan_id: string; instalment_id: string; loan_no: string; instalment_no: number; expected: string; actual: string }>(
    `WITH al AS (
       SELECT instalment_id,
              sum(amount) FILTER (WHERE component = 'principal') AS principal,
              sum(amount) FILTER (WHERE component = 'interest') AS interest
         FROM payment_allocations WHERE instalment_id IS NOT NULL GROUP BY instalment_id)
     SELECT i.loan_id, i.id AS instalment_id, l.loan_no, i.instalment_no,
            (coalesce(al.principal,0)::numeric(14,2) || ' / ' || coalesce(al.interest,0)::numeric(14,2)) AS expected,
            (i.principal_paid::numeric(14,2) || ' / ' || i.interest_paid::numeric(14,2)) AS actual
       FROM repayment_instalments i JOIN loans l ON l.id = i.loan_id LEFT JOIN al ON al.instalment_id = i.id
      WHERE i.principal_paid <> coalesce(al.principal, 0) OR i.interest_paid <> coalesce(al.interest, 0)`,
  );
  for (const r of a.rows) {
    findings.push({ check_code: 'instalment_paid', loan_id: r.loan_id, instalment_id: r.instalment_id, detail: `${r.loan_no} instalment ${r.instalment_no}: paid columns (principal / interest) differ from the allocations`, expected: r.expected, actual: r.actual });
  }

  // 5. Each active loan: exactly one successful disbursement and one current schedule.
  const five = await pool.query<{ loan_id: string; loan_no: string; disbursements: number; schedules: number }>(
    `SELECT l.id AS loan_id, l.loan_no,
            (SELECT count(*)::int FROM disbursements d WHERE d.loan_id = l.id AND d.status = 'successful') AS disbursements,
            (SELECT count(*)::int FROM repayment_schedules s WHERE s.loan_id = l.id AND s.is_current) AS schedules
       FROM loans l WHERE l.status = 'active'`,
  );
  for (const r of five.rows) {
    if (r.disbursements !== 1) findings.push({ check_code: 'active_loan_disbursement', loan_id: r.loan_id, instalment_id: null, detail: `${r.loan_no}: active loan needs exactly one successful disbursement`, expected: '1', actual: String(r.disbursements) });
    if (r.schedules !== 1) findings.push({ check_code: 'active_loan_schedule', loan_id: r.loan_id, instalment_id: null, detail: `${r.loan_no}: active loan needs exactly one current schedule`, expected: '1', actual: String(r.schedules) });
  }

  // Each payment = what went to the loan + what went to savings, in the ledgers as on the payment.
  const split = await pool.query<{ loan_id: string; payment_no: string; expected: string; actual: string }>(
    `SELECT p.loan_id, p.payment_no, (CASE WHEN p.status = 'posted' THEN p.amount ELSE 0 END)::text AS expected, (coalesce(g.v, 0) + coalesce(v.v, 0))::numeric(14,2)::text AS actual
       FROM payments p
       LEFT JOIN (SELECT payment_id, sum(credit - debit) AS v FROM loan_ledger WHERE entry_type IN ('payment','payment_reversal') GROUP BY 1) g ON g.payment_id = p.id
       LEFT JOIN (SELECT payment_id, sum(credit - debit) AS v FROM savings_ledger WHERE payment_id IS NOT NULL GROUP BY 1) v ON v.payment_id = p.id
      WHERE coalesce(g.v, 0) + coalesce(v.v, 0) <> CASE WHEN p.status = 'posted' THEN p.amount ELSE 0 END`,
  );
  for (const r of split.rows) findings.push({ check_code: 'payment_split', loan_id: r.loan_id, instalment_id: null, detail: `Payment ${r.payment_no}: the loan part and the savings part do not add up to the payment`, expected: r.expected, actual: r.actual });

  // Savings given back = the returns that were paid, and no balance below zero.
  const savings = await pool.query<{ loan_id: string; loan_no: string; expected: string; actual: string }>(
    `SELECT l.id AS loan_id, l.loan_no, coalesce(r.v, 0)::numeric(14,2)::text AS expected, v.returned::text AS actual
       FROM v_savings v JOIN loans l ON l.id = v.loan_id LEFT JOIN (SELECT loan_id, sum(amount) AS v FROM savings_returns WHERE status = 'paid' GROUP BY 1) r ON r.loan_id = l.id
      WHERE v.returned <> coalesce(r.v, 0) OR v.balance < 0`,
  );
  for (const r of savings.rows) findings.push({ check_code: 'savings_balance', loan_id: r.loan_id, instalment_id: null, detail: `${r.loan_no}: savings given back differ from the returns paid`, expected: r.expected, actual: r.actual });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const run = await client.query<{ id: string }>(
      `INSERT INTO reconciliation_runs (run_date, checks, loans_checked, finding_count, started_at, finished_at, triggered_by)
       VALUES ($1, $2, $3, $4, $5, now(), $6) RETURNING id`,
      [runDate, [...CHECKS], p.rows.length, findings.length, startedAt, triggeredBy],
    );
    const runId = run.rows[0]!.id;
    for (const f of findings) {
      await client.query(
        `INSERT INTO reconciliation_findings (run_id, check_code, loan_id, instalment_id, detail, expected, actual) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [runId, f.check_code, f.loan_id, f.instalment_id, f.detail, f.expected, f.actual],
      );
    }
    await client.query('COMMIT');
    return { runId, runDate, loansChecked: p.rows.length, findings };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
