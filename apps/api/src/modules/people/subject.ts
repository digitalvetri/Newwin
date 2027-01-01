import type { Executor } from '../../db/database';

/** A registered customer, or a walk-in who is not one yet (decision 0022). */
export type Subject = { kind: 'customer' | 'walk_in'; id: string };

export const columnOf = (s: Subject) => (s.kind === 'customer' ? ('customer_id' as const) : ('walk_in_id' as const));
export const keyOf = (s: Subject) => (s.kind === 'customer' ? { customer_id: s.id } : { walk_in_id: s.id });

/** The name and date of birth from the Aadhaar, to compare a card or a statement with. */
export async function personOf(db: Executor, s: Subject): Promise<{ full_name: string; date_of_birth: string; status: string }> {
  const r = await db.selectFrom(s.kind === 'customer' ? 'customers' : 'walk_ins').select(['full_name', 'date_of_birth', 'status']).where('id', '=', s.id).executeTakeFirstOrThrow();
  return { ...r, date_of_birth: String(r.date_of_birth).slice(0, 10) };
}
