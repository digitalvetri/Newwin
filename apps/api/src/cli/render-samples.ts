import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readAllTemplates, renderHtml, sha256, type FieldSchema, type PageSetup, type TemplateVersion } from '@newwin/documents';
import { loadConfig } from '../config/config';
import { createDatabase } from '../db/database';
import { log } from '../common/logger';

/**
 * Gate evidence for Slice 4. Renders the latest version of every template in the database with its
 * shipped DUMMY sample, through the real pdf service, into <out>/<CODE>.html and .pdf, and prints
 * the sha256 of each. Never run against real data: it reads only templates and DUMMY samples.
 *
 *   node dist/cli/render-samples.js /tmp/out [CODE ...]
 */
async function main() {
  const [out, ...codes] = process.argv.slice(2);
  if (!out) throw new Error('Usage: render-samples <out dir> [CODE ...]');
  const config = loadConfig();
  if (config.env === 'production') throw new Error('render-samples uses DUMMY data and does not run in production');
  const db = createDatabase(config.database);
  const samples = new Map(readAllTemplates().map((t) => [t.code, t.sample]));
  mkdirSync(out, { recursive: true });
  try {
    const rows = await db
      .selectFrom('document_templates')
      .select(['code', 'version', 'language', 'html_body', 'css_body', 'field_schema', 'page_setup', 'status'])
      .distinctOn('code')
      .orderBy('code')
      .orderBy('version', 'desc')
      .execute();
    for (const r of rows) {
      if (codes.length && !codes.includes(r.code)) continue;
      const sample = samples.get(r.code);
      if (!sample) {
        log.warn('no shipped DUMMY sample, skipped', { code: r.code, version: r.version });
        continue;
      }
      const t: TemplateVersion = { ...r, language: r.language as TemplateVersion['language'], field_schema: r.field_schema as unknown as FieldSchema, page_setup: r.page_setup as unknown as PageSetup };
      const html = renderHtml(t, sample, { watermark: 'DUMMY SAMPLE' });
      const res = await fetch(`${config.pdf.url}/render`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ html }), signal: AbortSignal.timeout(config.pdf.timeoutMs) });
      if (!res.ok) throw new Error(`${r.code}: pdf service answered ${res.status} ${await res.text()}`);
      const pdf = Buffer.from(await res.arrayBuffer());
      writeFileSync(join(out, `${r.code}.html`), html);
      writeFileSync(join(out, `${r.code}.pdf`), pdf);
      log.info('rendered', { code: r.code, version: r.version, status: r.status, html_sha256: sha256(html), pdf_bytes: pdf.length, blocked: Number(res.headers.get('x-blocked-requests')) });
    }
  } finally {
    await db.destroy();
  }
}

main().catch((err: unknown) => {
  log.error('render-samples failed', { error: err instanceof Error ? err.message : String(err) });
  process.exit(1);
});
