import { sql } from 'kysely';
import type { Executor } from '../../db/database';

/** C-02: the loan part, the savings part and the savings after one posted payment. The figures stay the same on a receipt opened later. */
export async function splitOf(db: Executor, loanId: string, paymentId: string) {
  const r = await sql<{ loan: string; savings: string; total: string }>`
    SELECT (SELECT coalesce(sum(a.amount), 0) FROM payment_allocations a WHERE a.payment_id = ${paymentId} AND a.amount > 0)::numeric(14,2)::text AS loan,
           (SELECT coalesce(sum(s.credit), 0) FROM savings_ledger s WHERE s.payment_id = ${paymentId})::numeric(14,2)::text AS savings,
           (SELECT coalesce(sum(s.credit - s.debit), 0) FROM savings_ledger s WHERE s.loan_id = ${loanId} AND s.id <= coalesce(
              (SELECT min(m.id) FROM savings_ledger m WHERE m.payment_id = ${paymentId}),
              (SELECT max(x.id) FROM savings_ledger x WHERE x.loan_id = ${loanId} AND x.posted_at <= (SELECT r.issued_at FROM collection_receipts r WHERE r.payment_id = ${paymentId}))))::numeric(14,2)::text AS total`.execute(db);
  const x = r.rows[0]!;
  return { loan: x.loan, savings: x.savings, savings_total: x.total };
}
