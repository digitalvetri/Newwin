import pg from 'pg';
import { migrate } from '../src/migrate.js';
import { seed } from '../seeds/seed.js';

/**
 * Creates a fresh, empty database on the test server, migrates and seeds it.
 * TEST_PG_URL points at the server's maintenance database, e.g.
 * postgres://postgres:testpass@localhost:55432/postgres
 */
export async function freshDatabase(prefix: string): Promise<{ url: string; drop: () => Promise<void> }> {
  const admin = process.env.TEST_PG_URL;
  if (!admin) throw new Error('TEST_PG_URL is not set. Start a PostgreSQL 16 server and point TEST_PG_URL at it.');
  const name = `${prefix}_${process.pid}_${Date.now()}`.toLowerCase();
  const server = new pg.Client({ connectionString: admin });
  await server.connect();
  await server.query(`CREATE DATABASE ${name}`);
  // Roles are server-wide. Packages run their tests in parallel, and two migrations creating
  // newwin_app or newwin_backup at once collide on pg_authid even with IF NOT EXISTS. Create them here, once,
  // under an advisory lock on the maintenance database; migrations 0002 and 0008 then find them.
  await server.query('SELECT pg_advisory_lock(424242)');
  try {
    await server.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'newwin_app') THEN
        CREATE ROLE newwin_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'newwin_backup') THEN
        CREATE ROLE newwin_backup LOGIN REPLICATION NOSUPERUSER NOCREATEDB NOCREATEROLE;
      END IF; END $$`);
  } finally {
    await server.query('SELECT pg_advisory_unlock(424242)');
  }
  await server.end();
  const url = new URL(admin);
  url.pathname = `/${name}`;
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  await migrate(client, () => undefined);
  await seed(client, () => undefined);
  await client.end();
  return {
    url: url.toString(),
    drop: async () => {
      const s = new pg.Client({ connectionString: admin });
      await s.connect();
      await s.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await s.end();
    },
  };
}
