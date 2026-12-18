import { readAllTemplates, assertSafe, type TemplateFiles } from '@newwin/documents';
import type pg from 'pg';

type Log = (msg: string) => void;

/** JSON with object keys sorted, so a jsonb value read back compares equal to the file it came from. */
function canonical(v: unknown): string {
  return JSON.stringify(v, (_k, x: unknown) =>
    x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : x,
  );
}

export interface LoadResult {
  inserted: { code: string; version: number }[];
  unchanged: string[];
  skipped: string[];
}

/**
 * Loads the shipped templates into document_templates as new DRAFT versions (Slice 4: templates are
 * loaded by script; there is no editor screen). A folder whose content matches the latest version
 * of its code is left alone, so running it twice changes nothing. Nothing is ever activated here:
 * an admin activates a version through the API after previewing it (§23.4).
 * The §33.6 rendering check is test-only and is never loaded in production (rule 6).
 */
export async function loadTemplates(client: pg.Client, env: string, log: Log = console.log, templates: TemplateFiles[] = readAllTemplates()): Promise<LoadResult> {
  const result: LoadResult = { inserted: [], unchanged: [], skipped: [] };
  const admin = await client.query<{ id: string }>(
    `SELECT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id
      WHERE r.code = 'ADMIN' ORDER BY u.created_at LIMIT 1`,
  );
  if (!admin.rows[0]) throw new Error('No admin user exists yet. Run create-admin first; templates record who loaded them.');
  const by = admin.rows[0].id;

  await client.query('BEGIN');
  try {
    for (const t of templates) {
      if (t.test_only && env === 'production') {
        result.skipped.push(t.code);
        log(`${t.code}: test-only rendering check, not loaded in production`);
        continue;
      }
      assertSafe(t);
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`template:${t.code}`]);
      const last = await client.query<{ version: number; name: string; language: string; html_body: string; css_body: string; field_schema: unknown; page_setup: unknown }>(
        'SELECT version, name, language, html_body, css_body, field_schema, page_setup FROM document_templates WHERE code = $1 ORDER BY version DESC LIMIT 1',
        [t.code],
      );
      const prev = last.rows[0];
      const same =
        prev &&
        prev.name === t.name &&
        prev.language === t.language &&
        prev.html_body === t.html_body &&
        prev.css_body === t.css_body &&
        canonical(prev.field_schema) === canonical(t.field_schema) &&
        canonical(prev.page_setup) === canonical(t.page_setup);
      if (same) {
        result.unchanged.push(t.code);
        continue;
      }
      const version = (prev?.version ?? 0) + 1;
      const row = await client.query<{ id: string }>(
        `INSERT INTO document_templates (code, version, name, language, html_body, css_body, field_schema, page_setup, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [t.code, version, t.name, t.language, t.html_body, t.css_body, JSON.stringify(t.field_schema), JSON.stringify(t.page_setup), by],
      );
      await client.query(
        `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, after_data, reason)
         VALUES (NULL, 'template.load', 'document_template', $1, $2, 'Loaded by script from packages/documents/templates')`,
        [row.rows[0]!.id, JSON.stringify({ code: t.code, version })],
      );
      result.inserted.push({ code: t.code, version });
      log(`${t.code}: draft version ${version} loaded`);
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  }
  log(`templates: ${result.inserted.length} loaded, ${result.unchanged.length} unchanged, ${result.skipped.length} skipped`);
  return result;
}
