import { Inject, Injectable } from '@nestjs/common';
import { DOCUMENT_TYPES, MAX_UPLOAD_BYTES, UPLOAD_MIME_TYPES } from '@newwin/contracts';
import { createHash, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import sharp from 'sharp';
import type { Principal, RequestContext } from '../../common/access';
import { AuditService } from '../../common/audit.service';
import { AppError, isUniqueViolation, notFound } from '../../common/errors';
import { log } from '../../common/logger';
import { maskText } from '../../common/masking';
import { ScopeService } from '../../common/scope.service';
import { CONFIG, type AppConfig } from '../../config/config';
import { DATABASE, type Database, type Executor } from '../../db/database';
import { AadhaarMaskCheck } from './aadhaar-check';
import { EXTENSION, sniffType } from './file-type';
import { FileStorage } from './file-storage';
import { signLink, verifyLink } from './signed-link';

export const UPLOAD_LINK_SECONDS = 300;
export const VIEW_LINK_SECONDS = 60;
/** Classifications that must be images: they are shown on screen and, for identity, OCR-checked. */
const IMAGE_ONLY = new Set(['identity', 'photo', 'signed_document']);
const AADHAAR_TYPES = new Set(['aadhaar_front', 'aadhaar_back']);
/** Longest side after re-encoding. Large enough to read a card, small enough to store and OCR quickly. */
const MAX_SIDE_PX = 2400;

type DocumentType = (typeof DOCUMENT_TYPES)[number];

/**
 * Private files (§27.11, §29.2 "Files"). Upload is two steps: a 5-minute signed link, then the bytes.
 * The server checks the real type, re-encodes images (which drops EXIF, including location), runs
 * the Aadhaar masking check on every image, and stores nothing that fails. Viewing needs a
 * 60-second signed link, and every content request is audited.
 */
/** Which check a document feeds (§8.3, §8.4, §8.6). */
const DOCUMENT_CHECK: Record<string, string> = { aadhaar_front: 'aadhaar', aadhaar_back: 'aadhaar', pan: 'pan', voter_id_front: 'voter_id', voter_id_back: 'voter_id' };

@Injectable()
export class FilesService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly storage: FileStorage,
    private readonly maskCheck: AadhaarMaskCheck,
    private readonly scope: ScopeService,
    private readonly audit: AuditService,
  ) {}

  issueUploadLink(ctx: RequestContext, b: { file_name: string; mime_type: string; size_bytes: number; classification: string }) {
    if (b.size_bytes > MAX_UPLOAD_BYTES) throw new AppError(413, 'file_too_large');
    if (!(UPLOAD_MIME_TYPES as readonly string[]).includes(b.mime_type)) throw new AppError(415, 'unsupported_type');
    if (IMAGE_ONLY.has(b.classification) && !b.mime_type.startsWith('image/')) {
      throw new AppError(415, 'unsupported_type', { detail: 'Use a JPEG or PNG photo for this document' });
    }
    const fileId = randomUUID();
    const token = signLink(this.config.keys.session, 'upload', {
      f: fileId,
      u: ctx.principal!.userId,
      e: Math.floor(Date.now() / 1000) + UPLOAD_LINK_SECONDS,
      m: b.mime_type,
      s: b.size_bytes,
      c: b.classification,
      n: b.file_name,
    });
    return { file_id: fileId, upload_url: `/api/v1/files/upload/${token}`, expires_in: UPLOAD_LINK_SECONDS };
  }

  async receiveUpload(ctx: RequestContext, token: string, body: unknown) {
    const claims = verifyLink(this.config.keys.session, 'upload', token, ctx.principal!.userId);
    if (!claims) throw new AppError(410, 'link_expired');
    if (!Buffer.isBuffer(body) || body.length === 0) throw new AppError(400, 'malformed_request', { detail: 'Send the file bytes as the request body' });
    if (body.length > MAX_UPLOAD_BYTES) throw new AppError(413, 'file_too_large');
    if (body.length !== claims.s) {
      throw new AppError(422, 'validation_failed', { errors: [{ field: 'size_bytes', message: 'The file size differs from the size given for the link' }] });
    }
    const real = sniffType(body.subarray(0, 16));
    if (!real || real !== claims.m) throw new AppError(415, 'unsupported_type', { detail: 'The file content does not match its type' });
    const used = await this.db.selectFrom('files').select('id').where('id', '=', claims.f).executeTakeFirst();
    if (used) throw new AppError(410, 'link_expired');

    let bytes: Buffer = body;
    if (real !== 'application/pdf') {
      bytes = await this.reencode(body, real, ctx.requestId);
      await this.maskCheck.assertMasked(bytes, ctx.requestId);
    }

    const key = this.storage.newKey(EXTENSION[real]);
    await this.storage.write(key, bytes);
    try {
      await this.db.transaction().execute(async (trx) => {
        await trx
          .insertInto('files')
          .values({
            id: claims.f,
            storage_key: key,
            original_name: safeName(String(claims.n)),
            mime_type: real,
            size_bytes: String(bytes.length),
            sha256: createHash('sha256').update(bytes).digest('hex'),
            classification: String(claims.c),
            scan_status: 'pending',
            uploaded_by: ctx.principal!.userId,
          })
          .execute();
        await this.audit.write(ctx, { action: 'file.upload', entityType: 'file', entityId: claims.f, after: { classification: claims.c, mime_type: real, size_bytes: bytes.length } }, trx);
      });
    } catch (err) {
      await this.storage.remove(key);
      if (isUniqueViolation(err, 'files_pkey')) throw new AppError(410, 'link_expired');
      throw err;
    }
    return { file_id: claims.f, scan_status: 'pending' as const };
  }

  /** Decodes and re-encodes, so only pixels are stored: no EXIF, GPS or embedded payloads. */
  private async reencode(body: Buffer, type: 'image/jpeg' | 'image/png', requestId: string): Promise<Buffer> {
    try {
      const img = sharp(body, { failOn: 'error', limitInputPixels: 50_000_000 }).rotate().resize(MAX_SIDE_PX, MAX_SIDE_PX, { fit: 'inside', withoutEnlargement: true });
      return await (type === 'image/png' ? img.png({ compressionLevel: 9 }) : img.jpeg({ quality: 85, mozjpeg: true })).toBuffer();
    } catch (err) {
      log.warn('upload refused: image cannot be decoded', { request_id: requestId, error: (err as Error).message });
      throw new AppError(422, 'file_unusable', { detail: 'The image cannot be read. Take the photo again' });
    }
  }

  /**
   * A file is visible to an admin, to the user who uploaded it, and to an agent who has the full
   * profile of a customer it belongs to (§4.3), or a receipt of a loan they collect. Anything else is 404.
   */
  async visible(principal: Principal, fileId: string, db: Executor = this.db) {
    const file = await db
      .selectFrom('files')
      .select(['id', 'storage_key', 'original_name', 'mime_type', 'size_bytes', 'scan_status', 'uploaded_by', 'classification', 'deleted_at'])
      .where('id', '=', fileId)
      .executeTakeFirst();
    if (!file || file.deleted_at) return null;
    if (this.scope.of(principal).kind === 'all' || file.uploaded_by === principal.userId) return file;
    // §23.7: an agent opens receipts of the loans they collect, even without the customer's full profile.
    const receipt = await db.selectFrom('generated_documents').select('loan_id').where('file_id', '=', fileId).where('payment_id', 'is not', null).executeTakeFirst();
    if (receipt?.loan_id && (await this.scope.loanVisible(principal, receipt.loan_id, db))) return file;
    const owners = await sql<{ customer_id: string }>`
      SELECT customer_id FROM customer_documents WHERE file_id = ${fileId}
      UNION SELECT id FROM customers WHERE photo_file_id = ${fileId}
      UNION SELECT customer_id FROM consent_records WHERE evidence_file_id = ${fileId}
      UNION SELECT customer_id FROM guarantors WHERE document_file_id = ${fileId}
      UNION SELECT l.customer_id FROM generated_documents g JOIN loans l ON l.id = g.loan_id WHERE g.file_id = ${fileId}
      UNION SELECT m.customer_id FROM generated_documents g JOIN application_members m ON m.id = g.application_member_id WHERE g.file_id = ${fileId} AND g.loan_id IS NULL
      UNION SELECT l.customer_id FROM signed_documents s JOIN generated_documents g ON g.id = s.generated_document_id JOIN loans l ON l.id = g.loan_id WHERE s.file_id = ${fileId}`.execute(db);
    for (const o of owners.rows) {
      if ((await this.scope.customerAccess(principal, o.customer_id, db)) === 'full') return file;
    }
    return null;
  }

  async issueViewLink(ctx: RequestContext, fileId: string, purpose: string) {
    const file = await this.visible(ctx.principal!, fileId);
    if (!file) throw notFound();
    assertClean(file.scan_status);
    await this.audit.write(ctx, { action: 'file.view_link', entityType: 'file', entityId: fileId, reason: purpose });
    const token = signLink(this.config.keys.session, 'view', { f: fileId, u: ctx.principal!.userId, e: Math.floor(Date.now() / 1000) + VIEW_LINK_SECONDS, p: purpose });
    return { url: `/api/v1/files/content/${token}`, expires_in: VIEW_LINK_SECONDS };
  }

  /** Every request for content is audited, including repeats inside the 60 seconds. */
  async openContent(ctx: RequestContext, token: string) {
    const claims = verifyLink(this.config.keys.session, 'view', token, ctx.principal!.userId);
    if (!claims) throw new AppError(410, 'link_expired');
    const file = await this.visible(ctx.principal!, claims.f);
    if (!file) throw new AppError(410, 'link_expired');
    assertClean(file.scan_status);
    await this.audit.write(ctx, { action: 'file.view', entityType: 'file', entityId: file.id, reason: typeof claims.p === 'string' ? claims.p : null });
    const bytes = await this.storage.read(file.storage_key);
    return { bytes, mime: file.mime_type, name: file.original_name };
  }

  // ----- Customer documents (§27.11) -----

  async attachDocument(ctx: RequestContext, customerId: string, b: { document_type: DocumentType; file_id: string }) {
    return this.db.transaction().execute(async (trx) => {
      if ((await this.scope.customerAccess(ctx.principal!, customerId, trx)) !== 'full') throw notFound();
      await trx.selectFrom('customers').select('id').where('id', '=', customerId).forUpdate().executeTakeFirstOrThrow();
      const file = await this.visible(ctx.principal!, b.file_id, trx);
      if (!file) throw new AppError(422, 'validation_failed', { errors: [{ field: 'file_id', message: 'Upload the file first' }] });
      if (file.scan_status === 'infected') throw new AppError(409, 'file_unusable', { detail: 'The virus scan rejected this file' });
      const elsewhere = await trx.selectFrom('customer_documents').select('customer_id').where('file_id', '=', b.file_id).where('customer_id', '!=', customerId).executeTakeFirst();
      if (elsewhere) throw new AppError(409, 'file_unusable', { detail: 'This file belongs to another record' });
      if (b.document_type !== 'other' && file.classification !== 'identity') {
        throw new AppError(422, 'file_unusable', { detail: 'Upload identity documents as identity files' });
      }
      // Identity images passed the OCR masking check at upload, or they would not exist (receiveUpload).
      const isMasked = AADHAAR_TYPES.has(b.document_type);
      if (isMasked && !file.mime_type.startsWith('image/')) throw new AppError(415, 'unsupported_type', { detail: 'Aadhaar must be a masked photo' });

      const last = await trx
        .selectFrom('customer_documents')
        .select((eb) => eb.fn.max('version').as('v'))
        .where('customer_id', '=', customerId)
        .where('document_type', '=', b.document_type)
        .executeTakeFirst();
      const version = Number(last?.v ?? 0) + 1;
      const replaced = await trx.selectFrom('customer_documents').select('id').where('customer_id', '=', customerId).where('document_type', '=', b.document_type).where('is_current', '=', true).execute();
      await trx.updateTable('customer_documents').set({ is_current: false }).where('customer_id', '=', customerId).where('document_type', '=', b.document_type).where('is_current', '=', true).execute();
      const row = await trx
        .insertInto('customer_documents')
        .values({ customer_id: customerId, document_type: b.document_type, file_id: b.file_id, version, is_current: true, is_masked: isMasked, uploaded_by: ctx.principal!.userId })
        .returning('id')
        .executeTakeFirstOrThrow();
      await this.resetChecksForReplacedDocument(trx, customerId, b.document_type, replaced.map((r) => r.id), row.id);
      await this.audit.write(ctx, { action: 'customer.document_attach', entityType: 'customer', entityId: customerId, after: { document_id: row.id, document_type: b.document_type, file_id: b.file_id, version } }, trx);
      return { id: row.id, version, scan_status: file.scan_status };
    });
  }

  async listDocuments(principal: Principal, customerId: string, includeOld: boolean) {
    if ((await this.scope.customerAccess(principal, customerId)) !== 'full') throw notFound();
    let q = this.db
      .selectFrom('customer_documents as d')
      .innerJoin('files as f', 'f.id', 'd.file_id')
      .select(['d.id', 'd.document_type', 'd.version', 'd.is_current', 'd.is_masked', 'd.uploaded_at', 'd.file_id', 'f.mime_type', 'f.scan_status'])
      .where('d.customer_id', '=', customerId);
    if (!includeOld) q = q.where('d.is_current', '=', true);
    const rows = await q.orderBy('d.document_type').orderBy('d.version', 'desc').execute();
    // Document checks arrive with verification (Slice 6); until then every document is pending.
    const data = rows.map((r) => ({ ...r, verification_status: 'pending' as const }));
    return { data, meta: { next_cursor: null, total: data.length } };
  }

  /**
   * §8.1 rule 5: replacing a document after a check sets that check back to Pending, pointed at the
   * new version. A check still running at the provider is left to finish.
   */
  private async resetChecksForReplacedDocument(trx: Executor, customerId: string, documentType: string, oldIds: string[], newId: string) {
    const type = DOCUMENT_CHECK[documentType];
    if (!type || !oldIds.length) return;
    const rows = await trx
      .selectFrom('verifications')
      .select(['id', 'status', 'subject_document_id'])
      .where('customer_id', '=', customerId)
      .where('verification_type', '=', type)
      .where('status', 'in', ['verified', 'manual_review', 'rejected', 'failed', 'expired'])
      .execute();
    for (const v of rows) {
      const subject = v.subject_document_id && oldIds.includes(v.subject_document_id) ? newId : v.subject_document_id;
      await trx.updateTable('verifications').set({ status: 'pending', subject_document_id: subject, reviewed_by: null, reviewed_at: null, review_remarks: null, updated_at: new Date() }).where('id', '=', v.id).execute();
      await this.audit.write(null, { action: 'verification.reset', entityType: 'verification', entityId: v.id, before: { status: v.status }, after: { status: 'pending', reason: 'document_replaced' } }, trx);
    }
  }
}

function assertClean(status: string): void {
  if (status === 'clean') return;
  if (status === 'infected') throw new AppError(409, 'file_unusable', { detail: 'The virus scan rejected this file' });
  throw new AppError(409, 'file_not_ready');
}

/** Stored names are display hints only: path parts dropped, personal numbers masked, length capped. */
export function safeName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? 'file';
  // eslint-disable-next-line no-control-regex
  const clean = base.replace(/[\u0000-\u001f\u007f"<>|]/g, '').trim();
  return maskText(clean.replace(/[_-]/g, ' ')).slice(0, 120) || 'file';
}
