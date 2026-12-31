import type { BaseRole } from '@newwin/contracts';
import { sql, type RawBuilder } from 'kysely';

/**
 * A6 R-06: which role confirms the UPI or bank payment aliased `p`. A field agent's is confirmed by
 * the Credit Manager; a Credit Manager's by the Admin. Payments recorded before the three roles
 * existed have no role saved: one by a field agent goes to the Credit Manager, any other to the
 * Admin. The person who recorded it never confirms it, whatever role they have by then.
 */
export const confirmerOf: RawBuilder<BaseRole> = sql<BaseRole>`(CASE
  WHEN p.recorded_role = 'FIELD_AGENT' THEN 'CREDIT_MANAGER'
  WHEN p.recorded_role IS NULL AND EXISTS (SELECT 1 FROM agent_profiles ap WHERE ap.user_id = p.collected_by) THEN 'CREDIT_MANAGER'
  ELSE 'ADMIN' END)`;

const NAMES = { ADMIN: 'the Admin', CREDIT_MANAGER: 'the Branch Credit Manager' } as Record<BaseRole, string>;

export function whyNotConfirm(p: { collected_by: string; confirmer: BaseRole }, me: { userId: string; baseRole: BaseRole }): { code: 'same_person' | 'forbidden'; detail: string } | null {
  if (p.collected_by === me.userId) return { code: 'same_person', detail: 'You recorded this payment, so another person must confirm it' };
  if (p.confirmer !== me.baseRole) return { code: 'forbidden', detail: `This payment is confirmed by ${NAMES[p.confirmer]}` };
  return null;
}
