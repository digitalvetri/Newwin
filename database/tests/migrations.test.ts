import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MIGRATIONS_DIR, migrate } from '../src/migrate.js';
import { seed } from '../seeds/seed.js';
import { DEMO_PASSWORD, addAdmins, addDemo, demoPassword, loadDemo } from '../demo/demo.js';
import { freshDatabase } from './helpers.js';

let db: { url: string; drop: () => Promise<void> };
let c: pg.Client;

beforeAll(async () => {
  db = await freshDatabase('nw_migr');
  c = new pg.Client({ connectionString: db.url });
  await c.connect();
}, 60_000);
afterAll(async () => {
  await c?.end();
  await db?.drop();
});

describe('migration 0001 matches the document', () => {
  it('is §24.3 verbatim', () => {
    const doc = readFileSync(join(MIGRATIONS_DIR, '..', '..', 'docs', 'NEW_WIN_MICROFINANCE_CRM.md'), 'utf8');
    const section = doc.slice(doc.indexOf('## 24.3 Complete SQL'), doc.indexOf('## 24.4'));
    const blocks = [...section.matchAll(/```sql\n([\s\S]*?)```/g)].map((m) => m[1]).join('');
    const file = readFileSync(join(MIGRATIONS_DIR, '0001_schema.sql'), 'utf8').split('\n').slice(2).join('\n');
    expect(file).toBe(blocks);
  });
});

describe('migration runner (§24.10)', () => {
  it('is a no-op when re-run', async () => {
    expect(await migrate(c, () => undefined)).toEqual([]);
  });

  it('refuses a migration that changed after it was applied', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nw-migr-'));
    try {
      cpSync(MIGRATIONS_DIR, dir, { recursive: true });
      writeFileSync(join(dir, '0002_app_role.sql'), readFileSync(join(dir, '0002_app_role.sql'), 'utf8') + '\n-- edited\n');
      await expect(migrate(c, () => undefined, dir)).rejects.toThrow(/changed after it was applied/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps its bookkeeping out of the public schema', async () => {
    const r = await c.query(`SELECT table_schema FROM information_schema.tables WHERE table_name = 'applied'`);
    expect(r.rows.map((x) => x.table_schema)).toEqual(['migrations']);
  });
});

describe('seeds', () => {
  it('seeds 68 permissions, 4 system roles and unconfirmed settings, idempotently', async () => {
    await seed(c, () => undefined);
    const n = async (sql: string) => (await c.query(sql)).rows[0].n as number;
    expect(await n('SELECT count(*)::int n FROM permissions')).toBe(68);
    expect(await n('SELECT count(*)::int n FROM roles WHERE is_system')).toBe(4);
    expect(await n('SELECT count(*)::int n FROM settings WHERE is_confirmed')).toBe(0);
    expect(await n(`SELECT count(*)::int n FROM role_permissions rp JOIN roles r ON r.id = rp.role_id WHERE r.code = 'FIELD_AGENT' AND rp.permission_code = 'disbursement.authorise'`)).toBe(0);
  });

  it('never overwrites a confirmed setting', async () => {
    await c.query(`UPDATE settings SET value = '45', is_confirmed = true WHERE key = 'session_admin_idle_minutes'`);
    await seed(c, () => undefined);
    const r = await c.query(`SELECT value, is_confirmed FROM settings WHERE key = 'session_admin_idle_minutes'`);
    expect(r.rows[0]).toEqual({ value: 45, is_confirmed: true });
  });
});

describe('demo data', () => {
  it('refuses to run in production', async () => {
    await expect(loadDemo(c, 'production', () => undefined)).rejects.toThrow(/cannot be loaded in production/);
    const r = await c.query(`SELECT count(*)::int n FROM branches`);
    expect(r.rows[0].n).toBe(0);
  });
  it('loads once and labels every person DUMMY', async () => {
    await loadDemo(c, 'test', () => undefined);
    await loadDemo(c, 'test', () => undefined);
    const r = await c.query(`SELECT count(*)::int n FROM users WHERE full_name NOT LIKE 'DUMMY%'`);
    expect(r.rows[0].n).toBe(0);
    const b = await c.query(`SELECT count(*)::int n FROM branches`);
    expect(b.rows[0].n).toBe(2);
  });
  it('a renamed DUMMY customer does not stop the next deploy', async () => {
    // The test site has the older name "Of Agent B"; people there can rename a customer too.
    await c.query(`UPDATE customers SET full_name = 'DUMMY Customer Of Agent B' WHERE full_name = 'DUMMY Customer Of Executive B'`);
    await addDemo(c, 'test', () => undefined);
    const r = await c.query(`SELECT count(*)::int n FROM customers WHERE full_name = 'DUMMY Customer Of Agent B'`);
    expect(r.rows[0].n).toBe(1);
  });
});

describe('the test site without sample data (decision 0033)', () => {
  it('has two Admins and nothing else, and a later deploy adds nothing', async () => {
    const empty = await freshDatabase('nw_admins');
    const x = new pg.Client({ connectionString: empty.url });
    await x.connect();
    try {
      await expect(addAdmins(x, 'production', () => undefined)).rejects.toThrow(/cannot be loaded in production/);
      await addAdmins(x, 'test', () => undefined);
      const people = () => x.query(`SELECT u.full_name, u.status, r.code FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id ORDER BY u.full_name`).then((r) => r.rows);
      expect(await people()).toEqual([{ full_name: 'DUMMY Admin', status: 'active', code: 'ADMIN' }, { full_name: 'DUMMY Admin Two', status: 'active', code: 'ADMIN' }]);
      for (const t of ['branches', 'centers', 'customers', 'walk_ins', 'groups', 'loan_applications', 'loans', 'payments', 'files']) expect((await x.query(`SELECT count(*)::int n FROM ${t}`)).rows[0].n, t).toBe(0);
      expect((await x.query(`SELECT count(*)::int n FROM loan_products WHERE is_active OR code LIKE 'DUMMY%'`)).rows[0].n).toBe(0);
      // The Admin makes the branch BR-01 and renames the second Admin: nothing comes back.
      await x.query(`INSERT INTO branches (organization_id, code, name, city) SELECT id, 'BR-01', 'Main', 'Coimbatore' FROM organizations`);
      await x.query(`UPDATE users SET full_name = 'Renamed' WHERE full_name = 'DUMMY Admin Two'`);
      await addAdmins(x, 'test', () => undefined);
      expect((await people()).map((p) => p.full_name)).toEqual(['DUMMY Admin', 'Renamed']);
    } finally {
      await x.end();
      await empty.drop();
    }
  }, 60_000);
});

describe('sample logins on a site reached from the internet (decision 0023)', () => {
  it('staging refuses the public sample password, a short one and none', () => {
    for (const own of [undefined, '', 'short', DEMO_PASSWORD]) expect(() => demoPassword('staging', own)).toThrow(/DEMO_LOGIN_PASSWORD/);
    expect(demoPassword('staging', 'a-password-of-its-own')).toBe('a-password-of-its-own');
    expect(demoPassword('test', undefined)).toBe(DEMO_PASSWORD);
  });
});
