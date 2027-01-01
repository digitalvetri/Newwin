import type { Executor } from '../db/database';

/**
 * Puts an in-app note to everyone who is an Admin today, a temporary Admin included, except the
 * person who caused it.
 */
export async function notifyAdmins(trx: Executor, template: string, payload: Record<string, unknown>, except: string | null = null): Promise<void> {
  const rows = await trx
    .selectFrom('users as u')
    .innerJoin('v_user_access as a', 'a.user_id', 'u.id')
    .select('u.id')
    .distinct()
    .where('a.base_role', '=', 'ADMIN')
    .where('u.status', '=', 'active')
    .execute();
  const to = rows.filter((r) => r.id !== except);
  if (to.length) await trx.insertInto('notifications').values(to.map((r) => ({ user_id: r.id, channel: 'in_app', template_code: template, payload: JSON.stringify(payload) }))).execute();
}
