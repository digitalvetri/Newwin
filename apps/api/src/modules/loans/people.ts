import { sql } from 'kysely';
import type { Executor } from '../../db/database';

export interface LoanPeople {
  creator: string | null;
  /** Everyone who submitted or submitted again. */
  submitters: string[];
  /** Everyone who changed what was typed in somebody else's loan form (`sale.edit` in the audit log). */
  editors: string[];
  approver: { id: string; full_name: string; at: Date | null } | null;
}

/** Who did what on one application. The one place that answers "is this the same person?" (A6 R-02, A7). */
export async function loanPeople(db: Executor, applicationId: string): Promise<LoanPeople> {
  const a = await db.selectFrom('loan_applications').select('created_by').where('id', '=', applicationId).executeTakeFirstOrThrow();
  const sent = await db.selectFrom('approval_history').select('actor_id').distinct().where('application_id', '=', applicationId).where('action', 'in', ['submitted', 'resubmitted']).execute();
  const changed = await db
    .selectFrom('audit_logs as l')
    .innerJoin('sales_drafts as d', (j) => j.on('l.entity_type', '=', 'sales_draft').on('l.entity_id', '=', sql<string>`d.id::text`))
    .select('l.actor_id')
    .distinct()
    .where('d.application_id', '=', applicationId)
    .where('l.action', '=', 'sale.edit')
    .execute();
  const ap = await db.selectFrom('approvals as x').innerJoin('users as u', 'u.id', 'x.decided_by').select(['u.id', 'u.full_name', 'x.decided_at']).where('x.application_id', '=', applicationId).where('x.decision', '=', 'approved').executeTakeFirst();
  return { creator: a.created_by, submitters: sent.map((x) => x.actor_id), editors: changed.flatMap((x) => x.actor_id ?? []), approver: ap ? { id: ap.id, full_name: ap.full_name, at: ap.decided_at } : null };
}

/** A6 R-02: nobody approves or rejects a loan they created, changed or submitted. */
export function whyNotDecide(p: LoanPeople, userId: string): string | null {
  if (p.creator === userId) return 'You created this application, so another person must decide it';
  if (p.submitters.includes(userId)) return 'You submitted this application, so another person must decide it';
  if (p.editors.includes(userId)) return 'You changed this application, so another person must decide it';
  return null;
}

/** C-27 and K3: nobody pays a loan they applied for, and the approver pays only as the Admin standing in for the manager. */
export function whyNotPay(p: LoanPeople, user: { userId: string; baseRole: string }): string | null {
  if (p.creator === user.userId || p.submitters.includes(user.userId) || p.editors.includes(user.userId)) return 'You applied for this loan, so another person must give the money';
  if (p.approver?.id === user.userId && user.baseRole !== 'ADMIN') return 'You approved this loan, so another person must give the money';
  return null;
}
