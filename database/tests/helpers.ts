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
