import { sql } from 'kysely';
import type { Executor } from '../../db/database';

/** Posts the interest of every instalment due by this date. The nightly job posts it too; ON CONFLICT makes either order safe (T-15). */
export async function postInterestDemands(trx: Executor, loanId: string, asOf: string, why: string, postedBy: string) {
  await sql`
    INSERT INTO loan_ledger (loan_id, posting_id, entry_type, component, debit, value_date, instalment_id, narration, posted_by)
    SELECT i.loan_id, gen_random_uuid(), 'interest_demand', 'interest', i.interest_due, i.due_date, i.id,
           'Interest due, instalment ' || i.instalment_no || ' (' || ${why}::text || ')', ${postedBy}
      FROM repayment_instalments i JOIN repayment_schedules s ON s.id = i.schedule_id AND s.is_current
     WHERE i.loan_id = ${loanId} AND i.due_date <= ${asOf} AND i.interest_due > 0
     ORDER BY i.instalment_no
    ON CONFLICT (instalment_id) WHERE entry_type = 'interest_demand' DO NOTHING`.execute(trx);
}
