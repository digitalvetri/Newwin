import { PERMISSIONS, SETTINGS, SYSTEM_ROLES, permissionsForBaseRole } from '@newwin/contracts';
import type pg from 'pg';

/**
 * Reference seeds (§31 "database/seeds: roles, permissions, option sets; no rates").
 * Idempotent: safe to run on every deploy.
 *
 * - Permissions are synchronised to the catalogue in code, and so are the rights of the roles that
 *   are there from the start, until the Admin edits one on the Roles page (C-12).
 * - Settings are inserted once, unconfirmed. An existing row is never overwritten, so a value the
 *   company has confirmed survives every later deploy.
 * - Loan products are inserted inactive with the option sets from §10.2 (§24.3: inactive until the
 *   company confirms terms). An existing product row is never changed.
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
      const { rows } = await client.query<{ id: string; edited_at: Date | null }>(
        `INSERT INTO roles (code, name, base_role, sees_all, is_system) VALUES ($1, $2, $3, $4, true)
         ON CONFLICT (code) DO UPDATE SET name = CASE WHEN roles.edited_at IS NULL THEN EXCLUDED.name ELSE roles.name END RETURNING id, edited_at`,
        [r.code, r.name, r.base_role, r.sees_all],
      );
      const roleId = rows[0]!.id;
      // The Admin changed this role on the Roles page: their ticks stay (C-12).
      if (rows[0]!.edited_at) continue;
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

    const products = await seedProducts(client);

    await client.query('COMMIT');
    log(`seeded ${PERMISSIONS.length} permissions, ${SYSTEM_ROLES.length} roles, ${added} new settings, ${products} new products (inactive)`);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  }
}

/** §10.2 option sets, exactly as the document lists them. The two amount lists never merge (Q-22). */
export const PRODUCT_OPTIONS = {
  crm_requested: ['10000', '15000', '20000', '25000', '30000', '35000', '40000', '50000', '60000', '80000', '100000'],
  legacy_form: ['5000', '7000', '10000', '12000', '15000', '20000'],
  tenure_weeks: ['10', '15', '20', '25', '30', '35', '40', '50'],
} as const;

/**
 * The three products of §6, inactive. Guarantor rule (Q-30) and required checks (Q-55) stay unset.
 * Individual amounts are TBD (Q-22), so the individual product gets tenures only; business loans are
 * "coming later" (§12) and get no options.
 */
async function seedProducts(client: pg.ClientBase): Promise<number> {
  const { rows: orgs } = await client.query<{ id: string }>('SELECT id FROM organizations ORDER BY created_at LIMIT 1');
  const orgId = orgs[0]!.id;
  let added = 0;
  const defs = [
    { code: 'GROUP', name: 'Group Loan', type: 'group', amounts: true, tenures: true },
    { code: 'INDIVIDUAL', name: 'Individual Loan', type: 'individual', amounts: false, tenures: true },
    { code: 'BUSINESS', name: 'Business Loan', type: 'business', amounts: false, tenures: false },
  ] as const;
  for (const d of defs) {
    const ins = await client.query<{ id: string }>(
      `INSERT INTO loan_products (organization_id, code, name, loan_type, is_active) VALUES ($1, $2, $3, $4, false)
       ON CONFLICT (organization_id, code) DO NOTHING RETURNING id`,
      [orgId, d.code, d.name, d.type],
    );
    if (!ins.rowCount) continue;
    added += 1;
    const id = ins.rows[0]!.id;
    const opts: [string, string, string][] = [];
    if (d.amounts) {
      for (const v of PRODUCT_OPTIONS.crm_requested) opts.push(['crm_requested', 'amount', v]);
      for (const v of PRODUCT_OPTIONS.legacy_form) opts.push(['legacy_form', 'amount', v]);
    }
    if (d.tenures) for (const v of PRODUCT_OPTIONS.tenure_weeks) opts.push(['crm_requested', 'tenure_weeks', v]);
    for (const [set, type, v] of opts) {
      await client.query('INSERT INTO loan_product_options (product_id, option_set, option_type, value) VALUES ($1, $2, $3, $4)', [id, set, type, v]);
    }
  }
  return added;
}
