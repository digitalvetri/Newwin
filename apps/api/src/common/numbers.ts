import { sql } from 'kysely';
import type { Executor } from '../db/database';
import { yearIst } from './dates';

/**
 * Human-readable numbers such as NWL-2027-000001 (§7.5). One counter row per kind and IST year,
 * locked by the UPDATE, so a rolled-back transaction leaves no gap. §24.9: lock the loan first,
 * then the sequence.
 */
export async function nextYearlyNumber(trx: Executor, kind: string, prefix: string): Promise<string> {
  const year = yearIst();
  const scope = `${kind}:${year}`;
  await trx.insertInto('number_sequences').values({ scope, prefix: `${prefix}-${year}-`, last_value: 0, pad_length: 6 }).onConflict((oc) => oc.column('scope').doNothing()).execute();
  const seq = await trx
    .updateTable('number_sequences')
    .set({ last_value: sql<string>`last_value + 1` })
    .where('scope', '=', scope)
    .returning(['prefix', 'last_value', 'pad_length'])
    .executeTakeFirstOrThrow();
  return `${seq.prefix}${String(seq.last_value).padStart(seq.pad_length, '0')}`;
}
