import Decimal from 'decimal.js';
import { sql } from 'kysely';
import type { Executor } from '../../db/database';

export interface CrmLoan {
  loan_no: string;
  customer_id: string;
  application_member_id: string;
  status: string;
  /** What the loan takes from the household each month: weekly instalment × periods a year ÷ 12 (§16.3). */
  monthly: string;
  days_overdue: number;
  overdue_amount: string;
}

/**
 * A6 R-03: the loans these customers have in this CRM, with what each costs a month and how late it
 * is. An approved loan whose money is not given yet has no schedule, so it costs nothing so far.
 */
export async function crmLoans(db: Executor, customerIds: string[]): Promise<CrmLoan[]> {
  if (!customerIds.length) return [];
  const rows = await sql<{ loan_no: string; customer_id: string; application_member_id: string; status: string; instalment: string | null; periods: number | null; days: number | null; late: string | null }>`
    SELECT l.loan_no, l.customer_id, l.application_member_id, l.status, i.total_due::text AS instalment, t.periods_per_year AS periods, o.days_overdue AS days, o.overdue_amount::text AS late
      FROM loans l LEFT JOIN loan_terms t ON t.loan_id = l.id
      LEFT JOIN repayment_schedules s ON s.loan_id = l.id AND s.is_current AND l.status = 'active'
      LEFT JOIN repayment_instalments i ON i.schedule_id = s.id AND i.instalment_no = 1
      LEFT JOIN v_overdue_loans o ON o.loan_id = l.id
     WHERE l.status IN ('sanctioned','active') AND l.customer_id IN (${sql.join(customerIds)})
     ORDER BY l.loan_no`.execute(db);
  return rows.rows.map((r) => ({
    loan_no: r.loan_no,
    customer_id: r.customer_id,
    application_member_id: r.application_member_id,
    status: r.status,
    monthly: new Decimal(r.instalment ?? 0).mul(r.periods ?? 0).div(12).toFixed(2),
    days_overdue: Number(r.days ?? 0),
    overdue_amount: new Decimal(r.late ?? 0).toFixed(2),
  }));
}

export const monthlyTotal = (loans: CrmLoan[]) => loans.reduce((t, l) => t.plus(l.monthly), new Decimal(0));
