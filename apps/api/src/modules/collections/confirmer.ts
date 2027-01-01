import { sql, type RawBuilder } from 'kysely';
import type { Principal } from '../../common/access';

/**
 * A6 R-06: who confirms a UPI or bank payment. One recorded by a person who sees only their own
 * customers (a Field Executive) is confirmed by the office people who may record payments; one
 * recorded in the office is confirmed by the Admin. The person who recorded it never confirms it,
 * whatever role they have by then.
 */
export type Confirmer = 'ADMIN' | 'CREDIT_MANAGER';

/** What is saved with a payment about the role of the person who recorded it. */
export function recorderRole(me: Principal): 'BRANCH_MANAGER' | 'CREDIT_MANAGER' | 'FIELD_AGENT' | 'ADMIN' {
  if (!me.seesAll) return 'FIELD_AGENT';
  return me.baseRole === 'BRANCH_MANAGER' || me.baseRole === 'ADMIN' ? me.baseRole : 'CREDIT_MANAGER';
}

/**
 * Of the payment aliased `p`. Payments recorded before the three roles existed have no role saved:
 * one by a field agent of that time goes to the office, any other to the Admin.
 */
export const confirmerOf: RawBuilder<Confirmer> = sql<Confirmer>`(CASE
  WHEN p.recorded_role = 'FIELD_AGENT' THEN 'CREDIT_MANAGER'
  WHEN p.recorded_role IS NULL AND EXISTS (SELECT 1 FROM agent_profiles ap WHERE ap.user_id = p.collected_by) THEN 'CREDIT_MANAGER'
  ELSE 'ADMIN' END)`;

/** Which payments this person confirms. */
export const confirms = (me: Principal): Confirmer | null => (me.baseRole === 'ADMIN' ? 'ADMIN' : me.permissions.has('collection.confirm') ? 'CREDIT_MANAGER' : null);

const NAMES: Record<Confirmer, string> = { ADMIN: 'the Admin', CREDIT_MANAGER: 'the Branch Credit Manager' };

export function whyNotConfirm(p: { collected_by: string; confirmer: Confirmer }, me: Principal): { code: 'same_person' | 'forbidden'; detail: string } | null {
  if (p.collected_by === me.userId) return { code: 'same_person', detail: 'You recorded this payment, so another person must confirm it' };
  if (p.confirmer !== confirms(me)) return { code: 'forbidden', detail: `This payment is confirmed by ${NAMES[p.confirmer]}` };
  return null;
}
