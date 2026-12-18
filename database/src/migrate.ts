import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type pg from 'pg';

export const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');

export interface MigrationFile {
  version: string;
  name: string;
  sql: string;
  sha256: string;
}

export function loadMigrations(dir = MIGRATIONS_DIR): MigrationFile[] {
  const files = readdirSync(dir)
    .filter((f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f))
    .sort();
  const seen = new Set<string>();
  return files.map((file) => {
    const version = file.slice(0, 4);
    if (seen.has(version)) throw new Error(`Two migrations share number ${version}`);
    seen.add(version);
    const sql = readFileSync(join(dir, file), 'utf8');
    return { version, name: file, sql, sha256: createHash('sha256').update(sql).digest('hex') };
  });
}

/**
 * Applies numbered SQL files in order (§24.10). The bookkeeping table lives in its own schema
 * so `public` holds exactly the application tables.
 *
 * - Each file runs in one transaction with its bookkeeping row.
 * - A file that was already applied and has since changed stops the run: migrations are never
 *   edited after merging.
 * - An advisory lock stops two runners racing.
 */
export async function migrate(
  client: pg.ClientBase,
  log: (m: string) => void = console.log,
  dir: string = MIGRATIONS_DIR,
): Promise<string[]> {
  await client.query('CREATE SCHEMA IF NOT EXISTS migrations');
  await client.query(`CREATE TABLE IF NOT EXISTS migrations.applied (
    version text PRIMARY KEY,
    name text NOT NULL,
    sha256 char(64) NOT NULL,
    applied_at timestamptz NOT NULL DEFAULT now()
  )`);
  await client.query('SELECT pg_advisory_lock(hashtext($1))', ['newwin.migrations']);
  try {
    const { rows } = await client.query<{ version: string; name: string; sha256: string }>(
      'SELECT version, name, sha256 FROM migrations.applied ORDER BY version',
    );
    const applied = new Map(rows.map((r) => [r.version, r]));
    const ran: string[] = [];
    for (const m of loadMigrations(dir)) {
      const prior = applied.get(m.version);
      if (prior) {
        if (prior.sha256 !== m.sha256) {
          throw new Error(
            `Migration ${m.name} was changed after it was applied (stored ${prior.sha256.slice(0, 12)}, file ${m.sha256.slice(0, 12)}). ` +
              'Write a new migration instead (§24.10).',
          );
        }
        continue;
      }
      log(`applying ${m.name}`);
      await client.query('BEGIN');
      try {
        await client.query(m.sql);
        await client.query('INSERT INTO migrations.applied (version, name, sha256) VALUES ($1, $2, $3)', [
          m.version,
          m.name,
          m.sha256,
        ]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${m.name} failed: ${(err as Error).message}`);
      }
      ran.push(m.name);
    }
    if (ran.length === 0) log('database is up to date');
    return ran;
  } finally {
    await client.query('SELECT pg_advisory_unlock(hashtext($1))', ['newwin.migrations']);
  }
}

/** Sets the newwin_app password from its secret. Run as the owner after migrating. */
export async function setAppRolePassword(client: pg.ClientBase, password: string): Promise<void> {
  await setRolePassword(client, 'newwin_app', 'app_db_password', password);
}

/** Sets the newwin_backup password (§34.4) from the backup_db_password secret. */
export async function setBackupRolePassword(client: pg.ClientBase, password: string): Promise<void> {
  await setRolePassword(client, 'newwin_backup', 'backup_db_password', password);
}

async function setRolePassword(client: pg.ClientBase, role: 'newwin_app' | 'newwin_backup', secret: string, password: string): Promise<void> {
  if (password.length < 16) throw new Error(`${secret} must be at least 16 characters`);
  // ALTER ROLE cannot take a bind parameter; escapeLiteral quotes it safely.
  await client.query(`ALTER ROLE ${role} WITH LOGIN PASSWORD ${(client as pg.Client).escapeLiteral(password)}`);
}
