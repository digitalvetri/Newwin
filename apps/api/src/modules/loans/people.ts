import type { Executor } from '../../db/database';

export interface LoanPeople {
  creator: string | null;
  /** Everyone who submitted or submitted again. */
  submitters: string[];
  approver: { id: string; full_name: string; at: Date | null } | null;
}

/** Who did what on one application. The one place that answers "is this the same person?" (A6 R-02, A7). */
export async function loanPeople(db: Executor, applicationId: string): Promise<LoanPeople> {
  const a = await db.selectFrom('loan_applications').select('created_by').where('id', '=', applicationId).executeTakeFirstOrThrow();
  const sent = await db.selectFrom('approval_history').select('actor_id').distinct().where('application_id', '=', applicationId).where('action', 'in', ['submitted', 'resubmitted']).execute();
  const ap = await db.selectFrom('approvals as x').innerJoin('users as u', 'u.id', 'x.decided_by').select(['u.id', 'u.full_name', 'x.decided_at']).where('x.application_id', '=', applicationId).where('x.decision', '=', 'approved').executeTakeFirst();
  return { creator: a.created_by, submitters: sent.map((x) => x.actor_id), approver: ap ? { id: ap.id, full_name: ap.full_name, at: ap.decided_at } : null };
}

/** A6 R-02: nobody approves or rejects a loan they created or submitted. */
export function whyNotDecide(p: LoanPeople, userId: string): string | null {
  if (p.creator === userId) return 'You created this application, so another person must decide it';
  if (p.submitters.includes(userId)) return 'You submitted this application, so another person must decide it';
  return null;
}

/** A7 rules 2 and 5: nobody pays a loan they applied for or approved. */
export function whyNotPay(p: LoanPeople, userId: string): string | null {
  if (p.approver?.id === userId) return 'You approved this loan, so another person must give the money';
  if (p.creator === userId || p.submitters.includes(userId)) return 'You applied for this loan, so another person must give the money';
  return null;
}
