import { Inject, Injectable } from '@nestjs/common';
import type { templateActivateRequest, templateCreateRequest, templateListQuery } from '@newwin/contracts';
import {
  assertSafe,
  assertValid,
  hasDummyMarker,
  hasPendingText,
  readAllTemplates,
  renderHtml,
  TEST_ONLY_CODES,
  TemplateError,
  type FieldSchema,
  type PageSetup,
  type TemplateVersion,
} from '@newwin/documents';
import { sql } from 'kysely';
import type { z } from 'zod';
import type { RequestContext } from '../../common/access';
import { AuditService } from '../../common/audit.service';
import { AppError, conflict, invalid, isUniqueViolation, notFound } from '../../common/errors';
import { decodeOffsetCursor, pageResult } from '../../common/pagination';
import { CONFIG, type AppConfig } from '../../config/config';
import { DATABASE, type Database } from '../../db/database';
import { FilesService } from '../files/files.service';
import { PdfClient } from './pdf.client';

export const PREVIEW_WATERMARK = 'DUMMY PREVIEW';
const UNDERTAKING = 'TAMIL_UNDERTAKING';

function toAppError(e: unknown): never {
  if (e instanceof TemplateError) throw new AppError(422, e.code, { errors: e.issues.map((i) => ({ field: i.field, message: i.message })) });
  throw e;
}

/** Placeholder data from a field_schema, for templates that ship no sample (§23.4 "previewed with dummy data"). */
export function dummyFromSchema(schema: FieldSchema): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  const keys = Object.keys(schema.fields).sort();
  for (const key of keys) {
    const def = schema.fields[key]!;
    const value = def.type === 'list' ? [] : def.type === 'money' ? '1000.00' : def.type === 'date' ? '2027-01-04' : def.type === 'boolean' ? true : def.type === 'number' ? 1 : def.type === 'image' ? '' : `DUMMY ${def.label}`;
    let node: Record<string, unknown> = root;
    const parts = key.split('.');
    parts.forEach((part, i) => {
      const list = part.endsWith('[]');
      const name = list ? part.slice(0, -2) : part;
      if (i === parts.length - 1 && !list) {
        if (!(name in node)) node[name] = value;
        return;
      }
      if (list) {
        const arr = (Array.isArray(node[name]) ? node[name] : (node[name] = [])) as Record<string, unknown>[];
        if (!arr[0]) arr.push({});
        node = arr[0]!;
      } else {
        node = (typeof node[name] === 'object' && node[name] !== null ? node[name] : (node[name] = {})) as Record<string, unknown>;
      }
    });
  }
  return root;
}

/**
 * Template versions (§23.4): draft → previewed with dummy data → activated by an admin, which
 * retires the previous active version. An active or retired version is never edited.
 */
@Injectable()
export class TemplatesService {
  private readonly samples = new Map(readAllTemplates().map((t) => [t.code, t.sample]));

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly audit: AuditService,
    private readonly files: FilesService,
    private readonly pdf: PdfClient,
  ) {}

  async list(q: z.infer<typeof templateListQuery>) {
    const page = decodeOffsetCursor(q.cursor, q.limit);
    let base = this.db.selectFrom('document_templates');
    if (q.code) base = base.where('code', '=', q.code);
    if (q.status) base = base.where('status', '=', q.status);
    const [rows, total] = await Promise.all([
      base
        .select(['id', 'code', 'version', 'name', 'language', 'status', 'created_at', 'approved_at', 'html_body', 'css_body'])
        .orderBy('code')
        .orderBy('version', 'desc')
        .limit(page.limit)
        .offset(page.offset)
        .execute(),
      base.select(sql<string>`count(*)`.as('n')).executeTakeFirstOrThrow(),
    ]);
    const data = rows.map(({ html_body, css_body, ...r }) => ({
      ...r,
      pending_text: hasPendingText(html_body, css_body),
      dummy_layout: hasDummyMarker(html_body),
      test_only: TEST_ONLY_CODES.has(r.code),
    }));
    return pageResult(data, page, Number(total.n));
  }

  async create(ctx: RequestContext, b: z.infer<typeof templateCreateRequest>) {
    if (this.config.env === 'production' && TEST_ONLY_CODES.has(b.code)) throw invalid('code', 'This rendering check is for testing only');
    try {
      assertSafe(b);
    } catch (e) {
      toAppError(e);
    }
    try {
      return await this.db.transaction().execute(async (trx) => {
        // Serialise version numbers per code; the UNIQUE (code, version) constraint is the backstop.
        await sql`SELECT pg_advisory_xact_lock(hashtext(${`template:${b.code}`}))`.execute(trx);
        const last = await trx.selectFrom('document_templates').select(sql<number>`coalesce(max(version), 0)`.as('v')).where('code', '=', b.code).executeTakeFirstOrThrow();
        const row = await trx
          .insertInto('document_templates')
          .values({
            code: b.code,
            version: Number(last.v) + 1,
            name: b.name,
            language: b.language,
            html_body: b.html_body,
            css_body: b.css_body,
            field_schema: JSON.stringify(b.field_schema),
            page_setup: JSON.stringify(b.page_setup),
            created_by: ctx.principal!.userId,
          })
          .returning(['id', 'version', 'status'])
          .executeTakeFirstOrThrow();
        await this.audit.write(ctx, { action: 'template.create', entityType: 'document_template', entityId: row.id, after: { code: b.code, version: row.version } }, trx);
        return row;
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw conflict('version_conflict');
      throw e;
    }
  }

  private async load(id: string): Promise<TemplateVersion & { id: string; status: string }> {
    const t = await this.db
      .selectFrom('document_templates')
      .select(['id', 'code', 'version', 'language', 'html_body', 'css_body', 'field_schema', 'page_setup', 'status'])
      .where('id', '=', id)
      .executeTakeFirst();
    if (!t) throw notFound();
    return {
      ...t,
      language: t.language as TemplateVersion['language'],
      field_schema: t.field_schema as unknown as FieldSchema,
      page_setup: t.page_setup as unknown as PageSetup,
    };
  }

  /** Watermarked HTML from DUMMY data: the shipped sample for the code, or placeholders from the schema. */
  async previewHtml(id: string): Promise<string> {
    const t = await this.load(id);
    const data = this.samples.get(t.code) ?? dummyFromSchema(t.field_schema);
    try {
      return renderHtml(t, data, { watermark: PREVIEW_WATERMARK });
    } catch (e) {
      toAppError(e);
    }
  }

  async previewPdf(id: string): Promise<Buffer> {
    return this.pdf.render(await this.previewHtml(id));
  }

  async activate(ctx: RequestContext, id: string, b: z.infer<typeof templateActivateRequest>) {
    const t = await this.load(id);
    if (t.status !== 'draft') throw conflict('template_not_draft');
    if (TEST_ONLY_CODES.has(t.code)) throw invalid('code', 'This rendering check is for testing only and is never activated');
    try {
      assertValid(t);
    } catch (e) {
      toAppError(e);
    }
    if (hasPendingText(t.html_body, t.css_body)) throw new AppError(422, 'pending_text');
    if (this.config.env === 'production' && hasDummyMarker(t.html_body)) throw new AppError(422, 'dummy_layout');
    if (t.code === UNDERTAKING) {
      // §14.3: the database also refuses this, but the API says what is missing.
      const missing = [
        ...(b.source_file_id ? [] : [{ field: 'source_file_id', message: 'Attach the scan of the original undertaking' }]),
        ...(b.legal_text_confirmed_by ? [] : [{ field: 'legal_text_confirmed_by', message: 'Name the authorised signatory who confirmed the text' }]),
      ];
      if (missing.length) throw new AppError(422, 'confirmation_required', { errors: missing });
    }
    if (b.source_file_id) {
      const f = await this.files.visible(ctx.principal!, b.source_file_id);
      if (!f) throw notFound();
      if (f.scan_status !== 'clean') throw conflict('file_not_ready');
    }
    return this.db.transaction().execute(async (trx) => {
      const current = await trx.selectFrom('document_templates').select(['id', 'version']).where('code', '=', t.code).where('status', '=', 'active').forUpdate().executeTakeFirst();
      if (current) await trx.updateTable('document_templates').set({ status: 'retired' }).where('id', '=', current.id).execute();
      const at = new Date();
      const done = await trx
        .updateTable('document_templates')
        .set({ status: 'active', approved_by: ctx.principal!.userId, approved_at: at, source_file_id: b.source_file_id ?? null, legal_text_confirmed_by: b.legal_text_confirmed_by ?? null })
        .where('id', '=', id)
        .where('status', '=', 'draft')
        .returning(['id', 'status'])
        .executeTakeFirst();
      if (!done) throw conflict('template_not_draft');
      await this.audit.write(
        ctx,
        { action: 'template.activate', entityType: 'document_template', entityId: id, before: current ? { retired: current.id, version: current.version } : undefined, after: { code: t.code, version: t.version, legal_text_confirmed_by: b.legal_text_confirmed_by ?? null } },
        trx,
      );
      return done;
    });
  }
}
