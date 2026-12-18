import { readFileSync } from 'node:fs';
import pg from 'pg';

/**
 * Owner connection used by migrations, seeds and demo data. Never used by the API, which connects
 * as the limited newwin_app user (§34.3).
 *
 * Accepts either DATABASE_OWNER_URL, or the standard PG* variables with the password in a Docker
 * secret file (PGPASSWORD_FILE). Missing configuration is an error, never a silent default.
 */
export function ownerConfig(): pg.PoolConfig {
  const url = process.env.DATABASE_OWNER_URL;
  if (url) return { connectionString: url, max: 2 };
  const host = required('PGHOST');
  const passwordFile = required('PGPASSWORD_FILE');
  return {
    host,
    port: Number(process.env.PGPORT ?? 5432),
    database: process.env.PGDATABASE ?? 'newwin',
    user: process.env.PGUSER ?? 'postgres',
    password: readSecret(passwordFile),
    max: 2,
  };
}

export function readSecret(path: string): string {
  const value = readFileSync(path, 'utf8').trim();
  if (!value) throw new Error(`Secret file ${path} is empty`);
  return value;
}

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set (or set DATABASE_OWNER_URL)`);
  return v;
}

export function appEnv(): 'development' | 'test' | 'staging' | 'production' {
  const v = process.env.APP_ENV;
  if (v === 'development' || v === 'test' || v === 'staging' || v === 'production') return v;
  throw new Error(`APP_ENV must be development, test, staging or production; got ${JSON.stringify(v)}`);
}
