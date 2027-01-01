import { assertNoMocksInProduction } from '@newwin/integrations';
import { sql } from 'kysely';
import type { Database } from '../db/database';
import type { RouteInfo } from '../common/route-catalog';
import type { AppConfig } from './config';

export class StartupRefusal extends Error {}

/**
 * Checks that run before the API listens. The database must answer in every environment. Any failure stops the process (rule 8: no silent failure).
 * - every route declares an access rule (§29.2)
 * - production: no mock provider (rule 6), no unconfirmed start-up policy (rule 1), no DUMMY data
 */
export async function runStartupChecks(config: AppConfig, db: Database, routes: RouteInfo[], unconfirmedKeys: () => Promise<string[]>): Promise<void> {
  const undeclared = routes.filter((r) => !r.access);
  if (undeclared.length) throw new StartupRefusal(`Routes without an access rule: ${undeclared.map((r) => `${r.method} ${r.path}`).join(', ')}`);

  try {
    await sql`SELECT 1`.execute(db);
  } catch (err) {
    throw new StartupRefusal(`Cannot reach the database as the application user: ${(err as Error).message}`);
  }

  if (config.env !== 'production') return;
  try {
    assertNoMocksInProduction(config.env, config.providers);
  } catch (err) {
    throw new StartupRefusal((err as Error).message);
  }
  const unconfirmed = await unconfirmedKeys();
  if (unconfirmed.length) throw new StartupRefusal(`Refusing to start in production with unconfirmed settings: ${unconfirmed.join(', ')}. Confirm them with the server command "setting" (docs/NEWWIN_REPORT.md lists every value).`);
  const dummy = await db.selectFrom('users').select('id').where('full_name', 'like', 'DUMMY%').limit(1).executeTakeFirst();
  if (dummy) throw new StartupRefusal('Refusing to start in production: DUMMY demo users exist in this database');
}
