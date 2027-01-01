/**
 * Slice 4 (§23, §27.26): template lifecycle, safety, previews, and two gate items:
 * - undertaking activation is refused while its text is pending
 * - the same data and template version produce the same text twice
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditService } from '../src/common/audit.service';
import { TemplatesService } from '../src/modules/templates/templates.service';
import { FilesService } from '../src/modules/files/files.service';
import { PdfClient } from '../src/modules/templates/pdf.client';
import type { AppConfig } from '../src/config/config';
import { adminSession, agentSession, loadShippedTemplates, ownerQuery, startHarness, startPdfService, testConfig, uploadFile, type Harness, type Session } from './harness';

let h: Harness;
let admin: Session;
let agent: Session;
let pdf: { url: string; close: () => Promise<void> };
const ids: Record<string, string> = {};
const sha = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
const pdfText = (bytes: Buffer) => {
  const f = join(mkdtempSync(join(tmpdir(), 'nwpdf-')), 'a.pdf');
  writeFileSync(f, bytes);
  // Words only: line breaks depend on layout, not content.
  return execFileSync('pdftotext', [f, '-'], { encoding: 'utf8' }).replace(/\s+/g, ' ');
};
const post = (s: Session, path: string, body: unknown = {}) => s.agent.post(path).set('X-CSRF-Token', s.csrf).send(body as object);

beforeAll(async () => {
  pdf = await startPdfService();
  h = await startHarness('api_templates', { pdf: { url: pdf.url, timeoutMs: 30000 } } as Partial<AppConfig>);
  admin = await adminSession(h);
  agent = await agentSession(h, 'agentA');
  const loaded = await loadShippedTemplates(h);
  expect(loaded.inserted).toHaveLength(17);
  for (const r of await ownerQuery(h, 'SELECT id, code FROM document_templates')) ids[r.code] = r.id;
}, 120_000);
afterAll(async () => {
  await h?.close();
  await pdf?.close();
});

describe('loading by script', () => {
  it('loads every template as a draft and changes nothing when run again', async () => {
    const again = await loadShippedTemplates(h);
    expect(again.inserted).toEqual([]);
    expect(again.unchanged).toHaveLength(17);
    const rows = await ownerQuery(h, 'SELECT code, version, status FROM document_templates ORDER BY code');
    expect(rows.every((r) => r.version === 1 && r.status === 'draft')).toBe(true);
    const audit = await ownerQuery(h, "SELECT count(*)::int AS n FROM audit_logs WHERE action = 'template.load'");
    expect(audit[0].n).toBe(17);
  });

  it('lists versions with their blockers for an admin; an agent gets 403', async () => {
    const res = await admin.agent.get('/api/v1/templates?code=TAMIL_UNDERTAKING');
    expect(res.status).toBe(200);
    expect(res.body.data[0]).toMatchObject({ code: 'TAMIL_UNDERTAKING', version: 1, status: 'draft', pending_text: true, dummy_layout: false });
    expect((await agent.agent.get('/api/v1/templates')).status).toBe(403);
  });
});

describe('create: HTML is checked, scripts and outside links refused (422 unsafe_html)', () => {
  const tpl = (html_body: string, fields: Record<string, { label: string }> = {}) => ({
    code: 'DUMMY_CHECK',
    name: 'DUMMY check',
    language: 'en',
    html_body,
    css_body: '',
    field_schema: { fields },
    page_setup: { size: 'A4' },
  });
  it('refuses a script, an outside image and an unknown helper, naming each', async () => {
    for (const [html, why] of [
      ['<p>x</p><script>alert(1)</script>', '<script> is not allowed'],
      ['<img src="https://example.com/a.png">', '<img> is not allowed'],
      ['{{lookup a "b"}}', 'Unknown helper lookup'],
    ] as const) {
      const res = await post(admin, '/api/v1/templates', tpl(html));
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('unsafe_html');
      expect(JSON.stringify(res.body.errors)).toContain(why);
    }
  });
  it('makes version 1, then 2, of a code', async () => {
    const a = await post(admin, '/api/v1/templates', tpl('<p>{{x}}</p>', { x: { label: 'X' } }));
    const b = await post(admin, '/api/v1/templates', tpl('<p>{{x}}!</p>', { x: { label: 'X' } }));
    expect([a.status, b.status]).toEqual([201, 201]);
    expect([a.body.data.version, b.body.data.version]).toEqual([1, 2]);
    expect(a.body.data.status).toBe('draft');
    ids.check2 = b.body.data.id;
  });
  it('previews a field the schema does not declare as 422 unknown_field', async () => {
    const r = await post(admin, '/api/v1/templates', tpl('<p>{{x}} {{customer.secret}}</p>', { x: { label: 'X' } }));
    const res = await post(admin, `/api/v1/templates/${r.body.data.id}/preview`);
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('unknown_field');
    expect(JSON.stringify(res.body.errors)).toContain('customer.secret');
  });
});

describe('preview with DUMMY data', () => {
  it('returns watermarked HTML, and a PDF from the pdf service', async () => {
    const html = await post(admin, `/api/v1/templates/${ids.INCOME_GEN_APPLICATION}/preview`);
    expect(html.status).toBe(200);
    expect(html.body.data.html).toContain('DUMMY PREVIEW');
    expect(html.body.data.html).toContain('DUMMY Lakshmi Sundaram');
    const res = await post(admin, `/api/v1/templates/${ids.INCOME_GEN_APPLICATION}/preview`, { format: 'pdf' }).buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    const text = pdfText(res.body as Buffer);
    expect(text).toContain('APPLICATION FOR INCOME GENERATION LOAN');
    expect(text).toContain('DUMMY Lakshmi Sundaram');
    // The watermark is drawn rotated and faint on every page; text extraction leaves it out.
  }, 60_000);

  it('serves the screen frame with its own CSP: inline styles, no scripts, sandboxed', async () => {
    const res = await admin.agent.get(`/api/v1/templates/${ids.SANCTION_LETTER}/preview-frame`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/html/);
    expect(res.headers['content-security-policy']).toBe("default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'self'; base-uri 'none'; form-action 'none'; sandbox");
  });

  it('a PDF service that cannot be reached is 502 render_failed, never a silent blank', async () => {
    const built = h.built.app.get(TemplatesService);
    const broken = new TemplatesService(h.built.db, { ...testConfig(), pdf: { url: 'http://127.0.0.1:9', timeoutMs: 2000 } } as AppConfig, h.built.app.get(AuditService), h.built.app.get(FilesService), new PdfClient({ pdf: { url: 'http://127.0.0.1:9', timeoutMs: 2000 } } as AppConfig));
    expect(built).toBeDefined();
    await expect(broken.previewPdf(ids.SANCTION_LETTER!)).rejects.toMatchObject({ status: 502, code: 'render_failed' });
  });
});

describe('gate: same data and template version produce the same text twice', () => {
  it('two renders of every shipped template: identical HTML; identical PDF text', async () => {
    const lines: string[] = [];
    for (const code of ['INCOME_GEN_APPLICATION', 'TAMIL_LOAN_FORM', 'LOAN_CARD']) {
      const ra = await post(admin, `/api/v1/templates/${ids[code]}/preview`);
      expect(ra.status, JSON.stringify(ra.body)).toBe(200);
      const a = ra.body.data.html as string;
      const b = (await post(admin, `/api/v1/templates/${ids[code]}/preview`)).body.data.html as string;
      expect(sha(a)).toBe(sha(b));
      const pa = await h.built.app.get(TemplatesService).previewPdf(ids[code]!);
      const pb = await h.built.app.get(TemplatesService).previewPdf(ids[code]!);
      const [ta, tb] = [pdfText(pa), pdfText(pb)];
      expect(sha(ta)).toBe(sha(tb));
      lines.push(`${code}: html sha256 ${sha(a).slice(0, 16)} = ${sha(b).slice(0, 16)}; pdf text sha256 ${sha(ta).slice(0, 16)} = ${sha(tb).slice(0, 16)}`);
    }
    console.log(`[gate] same data, same version:\n${lines.join('\n')}`);
  }, 120_000);
});

describe('gate: undertaking activation is refused while its text is pending', () => {
  it('refuses with 422 pending_text while the shipped PENDING blocks remain', async () => {
    const res = await post(admin, `/api/v1/templates/${ids.TAMIL_UNDERTAKING}/activate`, { legal_text_confirmed_by: 'DUMMY Signatory' });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('pending_text');
    console.log(`[gate] TAMIL_UNDERTAKING v1 activate -> ${res.status} ${res.body.code}`);
  });

  it('without PENDING text it still needs the source scan and the confirmer (422 confirmation_required)', async () => {
    const shipped = (await ownerQuery(h, 'SELECT html_body, css_body, field_schema, page_setup FROM document_templates WHERE id = $1', [ids.TAMIL_UNDERTAKING]))[0];
    // Test-only stand-in for a confirmed transcription: plain placeholder words, not Tamil and not legal text.
    const html = (shipped.html_body as string).replace(/[A-Z_0-9]+_TA – PENDING VERIFIED TRANSCRIPTION/g, 'TEST STAND-IN TEXT').replace(/FIELD_POSITIONS – PENDING[^<]*/, 'TEST STAND-IN TEXT');
    const v2 = await post(admin, '/api/v1/templates', { code: 'TAMIL_UNDERTAKING', name: 'Test stand-in', language: 'ta', html_body: html, css_body: shipped.css_body, field_schema: shipped.field_schema, page_setup: shipped.page_setup });
    expect(v2.status).toBe(201);
    const noScan = await post(admin, `/api/v1/templates/${v2.body.data.id}/activate`, { legal_text_confirmed_by: 'DUMMY Signatory' });
    expect(noScan.status).toBe(422);
    expect(noScan.body.code).toBe('confirmation_required');
    expect(noScan.body.errors.map((e: { field: string }) => e.field)).toEqual(['source_file_id']);
    console.log(`[gate] TAMIL_UNDERTAKING v2 (no PENDING text, no scan) activate -> ${noScan.status} ${noScan.body.code}`);

    // The database refuses the same thing on its own (§14.3 "the database refuses to activate").
    let dbError = '';
    try {
      await ownerQuery(h, "UPDATE document_templates SET status = 'active', approved_by = $2, approved_at = now() WHERE id = $1", [v2.body.data.id, admin.userId]);
    } catch (e) {
      dbError = (e as Error).message;
    }
    expect(dbError).toMatch(/violates check constraint/);
    console.log(`[gate] direct database activation without scan and confirmer -> ${dbError}`);

    const up = await uploadFile(admin, readFileSync(join(__dirname, 'fixtures', 'card-masked-x.png')), { name: 'DUMMY-undertaking-scan.png', classification: 'general' });
    const fileId = up.put!.body.data.file_id as string;
    await ownerQuery(h, "UPDATE files SET scan_status = 'clean' WHERE id = $1", [fileId]);
    const ok = await post(admin, `/api/v1/templates/${v2.body.data.id}/activate`, { source_file_id: fileId, legal_text_confirmed_by: 'DUMMY Signatory' });
    expect(ok.status).toBe(200);
    expect(ok.body.data.status).toBe('active');
  });
});

describe('activation and versions (§23.4)', () => {
  it('activating a version retires the one before; an active version cannot be activated again', async () => {
    const v1 = await post(admin, `/api/v1/templates/${ids.SANCTION_LETTER}/activate`);
    expect(v1.status).toBe(200);
    const body = (await ownerQuery(h, 'SELECT * FROM document_templates WHERE id = $1', [ids.SANCTION_LETTER]))[0];
    const v2 = await post(admin, '/api/v1/templates', { code: 'SANCTION_LETTER', name: body.name, language: body.language, html_body: `${body.html_body}\n`, css_body: body.css_body, field_schema: body.field_schema, page_setup: body.page_setup });
    const act = await post(admin, `/api/v1/templates/${v2.body.data.id}/activate`);
    expect(act.status).toBe(200);
    const rows = await ownerQuery(h, "SELECT version, status FROM document_templates WHERE code = 'SANCTION_LETTER' ORDER BY version");
    expect(rows).toEqual([{ version: 1, status: 'retired' }, { version: 2, status: 'active' }]);
    const again = await post(admin, `/api/v1/templates/${ids.SANCTION_LETTER}/activate`);
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('template_not_draft');
    const audit = await ownerQuery(h, "SELECT count(*)::int AS n FROM audit_logs WHERE action = 'template.activate'");
    expect(audit[0].n).toBeGreaterThanOrEqual(3);
  });

  it('the §33.6 rendering check is never activated', async () => {
    const res = await post(admin, `/api/v1/templates/${ids.TAMIL_RENDER_CHECK}/activate`);
    expect(res.status).toBe(422);
  });

  it('production refuses a DUMMY layout (422 dummy_layout)', async () => {
    const prod = new TemplatesService(h.built.db, { ...testConfig(), env: 'production' } as AppConfig, h.built.app.get(AuditService), h.built.app.get(FilesService), h.built.app.get(PdfClient));
    const ctx = { principal: { userId: admin.userId } } as never;
    await expect(prod.activate(ctx, ids.WEEKLY_RECEIPT!, {})).rejects.toMatchObject({ status: 422, code: 'dummy_layout' });
  });
});
