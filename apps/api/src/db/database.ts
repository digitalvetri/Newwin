import { Kysely, PostgresDialect, type Transaction } from 'kysely';
import pg from 'pg';
import type { AppConfig } from '../config/config';
import type { DB } from './schema';

export type Database = Kysely<DB>;
export type Tx = Transaction<DB>;
/** Either the root handle or an open transaction; services accept both so callers can compose. */
export type Executor = Database | Tx;

export const DATABASE = Symbol('DATABASE');

// Dates are business dates (due dates, holidays): keep them as 'YYYY-MM-DD' strings, never shift
// them through a JavaScript Date and a time zone.
pg.types.setTypeParser(pg.types.builtins.DATE, (v) => v);
// int8 (bigint identity ids) stays a string; numeric already does, so money is never a float.

export function createDatabase(config: AppConfig['database']): Database {
  const pool = new pg.Pool({
    connectionString: config.connectionString,
    host: config.host,
    port: config.port,
    database: config.database || undefined,
    user: config.user || undefined,
    password: config.password,
    ssl: config.ssl ? { rejectUnauthorized: true } : undefined,
    max: 10,
    // A question that gets no connection is answered with an error, never left waiting for ever.
    connectionTimeoutMillis: 15_000,
    application_name: 'newwin-api',
    // The questions here are short: compiling one first (JIT) took over a second, answering it took 0.1.
    options: '-c jit=off',
  });
  pool.on('error', (err) => {
    // An idle client failing is logged, not swallowed; the pool replaces the client.
    console.error(JSON.stringify({ level: 'error', msg: 'database pool error', error: err.message }));
  });
  return new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
}
