import { sql } from 'kysely';
import type { Executor } from '../../db/database';

/** SQL: instalment `i` was paid before its day and that payment stands, so its interest is charged already. */
const chargedEarly = sql`EXISTS (SELECT 1 FROM loan_ledger e WHERE e.instalment_id = i.id AND e.entry_type = 'interest_early' AND NOT EXISTS (SELECT 1 FROM loan_ledger r WHERE r.reverses_entry_id = e.id))`;

/** Posts the interest of every instalment due by this date. The nightly job posts it too; ON CONFLICT makes either order safe (T-15). */
export async function postInterestDemands(trx: Executor, loanId: string, asOf: string, why: string, postedBy: string) {
  await sql`
    INSERT INTO loan_ledger (loan_id, posting_id, entry_type, component, debit, value_date, instalment_id, narration, posted_by)
    SELECT i.loan_id, gen_random_uuid(), 'interest_demand', 'interest', i.interest_due, i.due_date, i.id,
           'Interest due, instalment ' || i.instalment_no || ' (' || ${why}::text || ')', ${postedBy}
      FROM repayment_instalments i JOIN repayment_schedules s ON s.id = i.schedule_id AND s.is_current
     WHERE i.loan_id = ${loanId} AND i.due_date <= ${asOf} AND i.interest_due > 0 AND NOT ${chargedEarly}
     ORDER BY i.instalment_no
    ON CONFLICT (instalment_id) WHERE entry_type = 'interest_demand' DO NOTHING`.execute(trx);
}

/** C-28 "Next week too": the interest of instalments paid before their day, once each. Nothing is added or cut for paying early. */
export async function postInterestEarly(trx: Executor, loanId: string, instalmentIds: string[], on: string, paymentId: string, paymentNo: string, postedBy: string) {
  await sql`
    INSERT INTO loan_ledger (loan_id, posting_id, entry_type, component, debit, value_date, instalment_id, payment_id, narration, posted_by)
    SELECT i.loan_id, gen_random_uuid(), 'interest_early', 'interest', i.interest_due, ${on}::date, i.id, ${paymentId},
           'Interest of instalment ' || i.instalment_no || ', paid early with ' || ${paymentNo}::text, ${postedBy}
      FROM repayment_instalments i
     WHERE i.loan_id = ${loanId} AND i.id = ANY(${instalmentIds}::uuid[]) AND i.interest_due > 0 AND NOT ${chargedEarly}
       AND NOT EXISTS (SELECT 1 FROM loan_ledger d WHERE d.instalment_id = i.id AND d.entry_type = 'interest_demand')
     ORDER BY i.instalment_no`.execute(trx);
}

/** The payment was a wrong entry: interest charged early with it is taken back, unless something else is paid on that instalment. What is due by now is charged as usual. */
export async function takeBackEarlyInterest(trx: Executor, loanId: string, paymentId: string, on: string, postedBy: string) {
  await sql`
    INSERT INTO loan_ledger (loan_id, posting_id, entry_type, component, credit, value_date, instalment_id, payment_id, reverses_entry_id, narration, posted_by)
    SELECT e.loan_id, gen_random_uuid(), 'interest_early_reversal', 'interest', e.debit, ${on}::date, e.instalment_id, e.payment_id, e.id, 'Wrong entry: ' || e.narration, ${postedBy}
      FROM loan_ledger e JOIN repayment_instalments i ON i.id = e.instalment_id
     WHERE e.payment_id = ${paymentId} AND e.entry_type = 'interest_early' AND i.principal_paid + i.interest_paid = 0
       AND NOT EXISTS (SELECT 1 FROM loan_ledger r WHERE r.reverses_entry_id = e.id)`.execute(trx);
  await postInterestDemands(trx, loanId, on, 'after a wrong entry', postedBy);
}
