import type pg from 'pg';

export interface InterestDemandResult {
  asOf: string;
  posted: number;
  alreadyPosted: number;
}

/**
 * §18.6 interest demand: for every instalment of an active loan's current schedule that falls due
 * on or before `asOf`, post one `interest_demand` debit for its interest. The partial unique index
 * ux_interest_demand makes a rerun post nothing new (ON CONFLICT DO NOTHING), so running the job
 * twice, or after a missed night, is safe.
 *
 * The posting is attributed to the admin who created the schedule (the ledger needs a user; a
 * separate system account is listed in docs/later.md).
 */
export async function runInterestDemand(pool: pg.Pool, asOf: string): Promise<InterestDemandResult> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const due = await client.query<{ n: string }>(
      `SELECT count(*) AS n
         FROM repayment_instalments i
         JOIN repayment_schedules s ON s.id = i.schedule_id AND s.is_current
         JOIN loans l ON l.id = i.loan_id AND l.status = 'active'
        WHERE i.due_date <= $1 AND i.interest_due > 0`,
      [asOf],
    );
    const ins = await client.query(
      `INSERT INTO loan_ledger (loan_id, posting_id, entry_type, component, debit, value_date, instalment_id, narration, posted_by)
       SELECT i.loan_id, gen_random_uuid(), 'interest_demand', 'interest', i.interest_due, i.due_date, i.id,
              'Interest due, instalment ' || i.instalment_no || ' (nightly job)', s.created_by
         FROM repayment_instalments i
         JOIN repayment_schedules s ON s.id = i.schedule_id AND s.is_current
         JOIN loans l ON l.id = i.loan_id AND l.status = 'active'
        WHERE i.due_date <= $1 AND i.interest_due > 0
          -- Paid before its day: its interest was charged with that payment (C-28).
          AND NOT EXISTS (SELECT 1 FROM loan_ledger e WHERE e.instalment_id = i.id AND e.entry_type = 'interest_early' AND NOT EXISTS (SELECT 1 FROM loan_ledger r WHERE r.reverses_entry_id = e.id))
        ORDER BY i.loan_id, i.instalment_no
       ON CONFLICT (instalment_id) WHERE entry_type = 'interest_demand' DO NOTHING`,
      [asOf],
    );
    await client.query('COMMIT');
    const posted = ins.rowCount ?? 0;
    return { asOf, posted, alreadyPosted: Number(due.rows[0]!.n) - posted };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
