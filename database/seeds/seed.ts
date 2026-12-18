import { PERMISSIONS, SETTINGS, SYSTEM_ROLES, permissionsForBaseRole } from '@newwin/contracts';
import type pg from 'pg';

/**
 * Reference seeds (§31 "database/seeds: roles, permissions, option sets; no rates").
 * Idempotent: safe to run on every deploy.
 *
 * - Permissions and system-role grants are synchronised to the catalogue in code.
 * - Settings are inserted once, unconfirmed. An existing row is never overwritten, so a value the
 *   company has confirmed survives every later deploy.
 * - One organization row is created with legal details TBD (Q-01, Q-03) if none exists.
 */
export async function seed(client: pg.ClientBase, log: (m: string) => void = console.log): Promise<void> {
  await client.query('BEGIN');
  try {
    for (const p of PERMISSIONS) {
      await client.query(
        `INSERT INTO permissions (code, description, is_sensitive) VALUES ($1, $2, $3)
         ON CONFLICT (code) DO UPDATE SET description = EXCLUDED.description, is_sensitive = EXCLUDED.is_sensitive`,
        [p.code, p.description, p.sensitive],
      );
    }
    const known = PERMISSIONS.map((p) => p.code);
    const stale = await client.query<{ code: string }>(
      'SELECT code FROM permissions WHERE NOT (code = ANY($1::text[]))',
      [known],
    );
    if (stale.rowCount) {
      throw new Error(`Permissions in the database but not in code: ${stale.rows.map((r) => r.code).join(', ')}`);
    }

    for (const r of SYSTEM_ROLES) {
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO roles (code, name, base_role, is_system) VALUES ($1, $2, $3, true)
         ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name RETURNING id`,
        [r.code, r.name, r.base_role],
      );
      const roleId = rows[0]!.id;
      const grants = permissionsForBaseRole(r.base_role);
      await client.query('DELETE FROM role_permissions WHERE role_id = $1 AND NOT (permission_code = ANY($2::text[]))', [
        roleId,
        grants,
      ]);
      for (const code of grants) {
        await client.query(
          'INSERT INTO role_permissions (role_id, permission_code) VALUES ($1, $2) ON CONFLICT DO NOTHING',
          [roleId, code],
        );
      }
    }

    let added = 0;
    for (const s of SETTINGS) {
      const res = await client.query(
        `INSERT INTO settings (key, value, value_type, is_confirmed, question_ref)
         VALUES ($1, $2::jsonb, $3, false, $4) ON CONFLICT (key) DO NOTHING`,
        [s.key, JSON.stringify(s.value), s.type, s.questionRef],
      );
      added += res.rowCount ?? 0;
    }

    const org = await client.query('SELECT 1 FROM organizations LIMIT 1');
    if (org.rowCount === 0) {
      await client.query(
        `INSERT INTO organizations (legal_name, display_name, entity_type, is_lender)
         VALUES ('TBD', 'New Win Microfinance', 'unconfirmed', false)`,
      );
      log('organization row created with legal details TBD (Q-01, Q-03)');
    }

    await client.query('COMMIT');
    log(`seeded ${PERMISSIONS.length} permissions, ${SYSTEM_ROLES.length} roles, ${added} new settings`);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  }
}
