import { REAUTH_WINDOW_SECONDS } from '@newwin/contracts';
import type { Executor } from '../db/database';
import type { Principal } from './access';
import { AppError } from './errors';

/**
 * Sensitive money and policy actions need the password or TOTP confirmed in this session within
 * the last five minutes (§27.15 policy approval, §27.20 authorise and reverse). POST /auth/reauth
 * sets the time; this checks it.
 */
export async function requireRecentReauth(db: Executor, principal: Principal): Promise<void> {
  const s = await db.selectFrom('user_sessions').select('reauth_at').where('id', '=', principal.sessionId).executeTakeFirst();
  const at = s?.reauth_at ? new Date(s.reauth_at).getTime() : 0;
  if (!at || Date.now() - at > REAUTH_WINDOW_SECONDS * 1000) throw new AppError(403, 'reauth_required');
}
