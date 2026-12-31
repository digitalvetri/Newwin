import { Inject, Injectable } from '@nestjs/common';
import type { AadhaarPart, ConsentPurpose, creditPullRequest, walkInConvertRequest, walkInCreateRequest, walkInListQuery, walkInPanRequest, walkInReviewRequest } from '@newwin/contracts';
import { createHash, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { z } from 'zod';
import { CONFIG, type AppConfig } from '../../config/config';
import { assertOldEnough } from '../../common/age';
import type { Principal, RequestContext } from '../../common/access';
import { notifyAdmins } from '../../common/admins';
import { AuditService } from '../../common/audit.service';
import { AppError, invalid, notFound } from '../../common/errors';
import { log } from '../../common/logger';
import { ScopeService, type Limited } from '../../common/scope.service';
import { DATABASE, type Database, type Executor } from '../../db/database';
import { FieldCipher } from '../auth/crypto';
import { CreditBureauService } from '../credit/credit-bureau.service';
import { CustomersService } from '../customers/customers.service';
import { countAadhaarLike } from '../files/aadhaar-check';
import { FileStorage } from '../files/file-storage';
import { FilesService } from '../files/files.service';
import { sniffType } from '../files/file-type';
import { normalizeIdentifier } from '../customers/identifiers';
import { SettingsService } from '../settings/settings.service';
import { isMockResult, maskedLast4, refusesMock, shownAs } from '../verifications/shown';
import { mergeDetails, parseAadhaarText, type AadhaarDetails } from './aadhaar-details';
import { AadhaarImageProcessor } from './aadhaar-image';
import { detailsFromQr, qrMismatch } from './aadhaar-qr-details';
import { checkAadhaar, type CheckedSide } from './aadhaar-verifier';

const DOC_TYPE: Record<AadhaarPart, 'aadhaar_front' | 'aadhaar_back' | 'aadhaar_pdf_page'> = {
  front: 'aadhaar_front',
  back: 'aadhaar_back',
  pdf: 'aadhaar_pdf_page',
};

/**
 * Walk-ins (decision 0011). A person is recorded with their consent, their Aadhaar is uploaded and
 * masked, and its Secure QR is checked against UIDAI's signature (decision 0022). An admin reviews
 * what the QR cannot settle. Only a verified person can be registered as a customer.
 *
 * Scope: an admin sees every walk-in; an agent sees the ones they created and the ones at their
 * centers (ScopeService.walkInsOf). Anything else is 404.
 */
@Injectable()
export class WalkInsService {
  private readonly cipher: FieldCipher;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly scope: ScopeService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly files: FilesService,
    private readonly storage: FileStorage,
    private readonly images: AadhaarImageProcessor,
    private readonly customers: CustomersService,
    private readonly credit: CreditBureauService,
  ) {
    this.cipher = new FieldCipher(config.keys.field);
  }

  // ---------- Create ----------

  async create(ctx: RequestContext, b: z.infer<typeof walkInCreateRequest>) {
    const principal = ctx.principal!;
    await assertOldEnough(this.settings, b.date_of_birth);
    const versions = await this.settings.get<Record<ConsentPurpose, string>>('consent_notice_versions');
    if (versions.aadhaar_verification !== b.consent.notice_version) {
      throw new AppError(422, 'notice_outdated', { errors: [{ field: 'consent.notice_version', message: `The current notice is ${versions.aadhaar_verification ?? 'not set'}` }] });
    }
    if (b.loan_processing_notice_version !== undefined && versions.loan_processing !== b.loan_processing_notice_version) {
      throw new AppError(422, 'notice_outdated', { errors: [{ field: 'loan_processing_notice_version', message: `The current notice is ${versions.loan_processing ?? 'not set'}` }] });
    }
    return this.db.transaction().execute(async (trx) => {
      const center = await trx.selectFrom('centers').select(['id', 'branch_id']).where('id', '=', b.center_id).executeTakeFirst();
      if (!center || center.branch_id !== b.branch_id) throw invalid('center_id', 'Choose a center in this branch');
      const branches = await this.scope.branchIds(principal, trx);
      if (branches !== 'all' && !branches.includes(b.branch_id)) throw invalid('branch_id', 'Choose your own branch');
      const centers = await this.scope.centerIds(principal, trx);
      if (centers !== 'all' && !centers.includes(b.center_id)) throw invalid('center_id', 'Choose a center you serve');
      if (b.consent.evidence_file_id) {
        const f = await this.files.visible(principal, b.consent.evidence_file_id, trx);
        if (!f || !f.mime_type.startsWith('image/')) throw invalid('consent.evidence_file_id', 'Attach the signed or thumb-printed image');
      }

      const seq = await trx
        .updateTable('number_sequences')
        .set({ last_value: sql<string>`last_value + 1` })
        .where('scope', '=', 'walk_in')
        .returning(['prefix', 'last_value', 'pad_length'])
        .executeTakeFirst();
      if (!seq) throw new Error('number_sequences has no walk_in row; run the migrations');
      const code = `${seq.prefix}${String(seq.last_value).padStart(seq.pad_length, '0')}`;
      const org = await trx.selectFrom('branches').select('organization_id').where('id', '=', b.branch_id).executeTakeFirstOrThrow();

      const row = await trx
        .insertInto('walk_ins')
        .values({
          walk_in_code: code,
          organization_id: org.organization_id,
          branch_id: b.branch_id,
          center_id: b.center_id,
          full_name: b.full_name,
          date_of_birth: b.date_of_birth,
          gender: b.gender ?? null,
          primary_mobile: b.primary_mobile,
          address: b.address && Object.keys(b.address).length ? JSON.stringify(b.address) : null,
          father_name: b.father_name ?? null,
          spouse_name: b.spouse_name ?? null,
          created_by: principal.userId,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const consent = await trx
        .insertInto('consent_records')
        .values({
          walk_in_id: row.id,
          purpose: 'aadhaar_verification',
          notice_version: b.consent.notice_version,
          language: b.consent.language,
          method: b.consent.method,
          evidence_file_id: b.consent.evidence_file_id ?? null,
          captured_by: principal.userId,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      if (b.loan_processing_notice_version !== undefined) {
        await trx
          .insertInto('consent_records')
          .values({
            walk_in_id: row.id,
            purpose: 'loan_processing',
            notice_version: b.loan_processing_notice_version,
            language: b.consent.language,
            method: b.consent.method,
            evidence_file_id: b.consent.evidence_file_id ?? null,
            captured_by: principal.userId,
          })
          .execute();
      }
      await this.audit.write(ctx, { action: 'walk_in.create', entityType: 'walk_in', entityId: row.id, after: { walk_in_code: code, ...b, consent_id: consent.id } }, trx);
      return { id: row.id, walk_in_code: code };
    });
  }

  // ---------- Read ----------

  async list(principal: Principal, q: z.infer<typeof walkInListQuery>) {
    const scope = this.scope.of(principal);
    let base = this.db
      .selectFrom('walk_ins as w')
      .innerJoin('centers as c', 'c.id', 'w.center_id')
      .innerJoin('users as u', 'u.id', 'w.created_by')
      .select([
        'w.id', 'w.walk_in_code', 'w.full_name', 'w.primary_mobile', 'w.status', 'w.aadhaar_last4', 'w.customer_id', 'w.created_at', 'c.name as center_name', 'u.full_name as created_by_name',
        // Who settled the newest Aadhaar check, if a person did (R-01).
        sql<string | null>`(SELECT v.reviewed_by FROM verifications v WHERE v.walk_in_id = w.id AND v.verification_type = 'aadhaar' ORDER BY v.created_at DESC LIMIT 1)`.as('reviewed_by'),
        sql<boolean>`COALESCE((SELECT ${isMockResult('v.id')} FROM verifications v WHERE v.walk_in_id = w.id AND v.verification_type = 'aadhaar' ORDER BY v.created_at DESC LIMIT 1), false)`.as('is_mock'),
      ]);
    if (!scope.all) base = base.where('w.id', 'in', sql<string>`(SELECT id FROM (${this.scope.walkInsOf(scope)}) s)`);
    if (q.status) base = base.where('w.status', '=', q.status);
    if (q.q) {
      const p = `%${q.q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
      base = base.where((eb) => eb.or([eb('w.full_name', 'ilike', p), eb('w.walk_in_code', 'ilike', p), eb('w.primary_mobile', 'like', p)]));
    }
    const rows = await base.orderBy('w.created_at', 'desc').limit(q.limit).execute();
    const counts = await this.db
      .selectFrom('walk_ins as w')
      .select(['w.status', (eb) => eb.fn.countAll<string>().as('n')])
      .$if(!scope.all, (qb) => qb.where('w.id', 'in', sql<string>`(SELECT id FROM (${this.scope.walkInsOf(scope as Limited)}) s)`))
      .groupBy('w.status')
      .execute();
    return { data: rows.map(({ reviewed_by, ...r }) => ({ ...r, shown: shownAs({ status: r.status, reviewed_by, is_mock: r.is_mock }), aadhaar_masked: r.aadhaar_last4 ? maskedLast4(r.aadhaar_last4) : null })), counts: Object.fromEntries(counts.map((c) => [c.status, Number(c.n)])) };
  }

  async get(principal: Principal, id: string) {
    if (!(await this.scope.walkInVisible(principal, id))) throw notFound();
    const w = await this.db
      .selectFrom('walk_ins as w')
      .innerJoin('branches as b', 'b.id', 'w.branch_id')
      .innerJoin('centers as c', 'c.id', 'w.center_id')
      .innerJoin('users as u', 'u.id', 'w.created_by')
      .leftJoin('customers as cu', 'cu.id', 'w.customer_id')
      .select([
        'w.id', 'w.walk_in_code', 'w.full_name', 'w.date_of_birth', 'w.gender', 'w.primary_mobile', 'w.status', 'w.aadhaar_last4', 'w.address', 'w.father_name', 'w.spouse_name', 'w.pan_masked', 'w.pan_file_id',
        'w.branch_id', 'w.center_id', 'w.customer_id', 'w.version', 'w.created_at', 'b.name as branch_name', 'c.name as center_name',
        'u.full_name as created_by_name', 'cu.customer_code',
      ])
      .where('w.id', '=', id)
      .executeTakeFirstOrThrow();
    const documents = await this.db
      .selectFrom('walk_in_documents as d')
      .innerJoin('files as f', 'f.id', 'd.file_id')
      .select(['d.id', 'd.document_type', 'd.file_id', 'd.qr_found', 'd.qr_status', 'd.qr_is_test', 'd.qr_made_on', 'd.photo_file_id', 'd.uploaded_at', 'f.scan_status'])
      .where('d.walk_in_id', '=', id)
      .orderBy('d.uploaded_at', 'desc')
      .execute();
    const verification = await this.db
      .selectFrom('verifications as v')
      .leftJoin('users as r', 'r.id', 'v.reviewed_by')
      .select(['v.id', 'v.status', 'v.method', 'v.reviewed_by', 'v.review_remarks', 'v.reviewed_at', 'r.full_name as reviewed_by_name', 'v.created_at'])
      .where('v.walk_in_id', '=', id)
      .where('v.verification_type', '=', 'aadhaar')
      .orderBy('v.created_at', 'desc')
      .executeTakeFirst();
    const attempts = verification
      ? await this.db
          .selectFrom('verification_attempts')
          .select(['attempt_no', 'provider', 'is_mock', 'outcome', 'result_summary', 'completed_at'])
          .where('verification_id', '=', verification.id)
          .orderBy('attempt_no')
          .execute()
      : [];
    // Only the latest upload of each kind counts.
    const latest = new Map<string, (typeof documents)[number]>();
    for (const d of documents) if (!latest.has(d.document_type)) latest.set(d.document_type, d);
    return {
      ...w,
      shown: shownAs({ status: w.status, reviewed_by: verification?.reviewed_by ?? null, is_mock: attempts.at(-1)?.is_mock ?? false }),
      aadhaar_masked: w.aadhaar_last4 ? maskedLast4(w.aadhaar_last4) : null,
      documents: [...latest.values()],
      credit: await this.credit.overview(principal, { kind: 'walk_in', id }),
      verification: verification ?? null,
      attempts,
      ready_to_submit: this.hasEvidence(latest),
    };
  }

  private hasEvidence(latest: Map<string, unknown>): boolean {
    return latest.has('aadhaar_pdf_page') || (latest.has('aadhaar_front') && latest.has('aadhaar_back'));
  }

  // ---------- Aadhaar upload ----------

  /**
   * Reads the details printed on one Aadhaar side, before the walk-in is saved (decision 0012).
   * Nothing is stored and nothing read is logged: the agent checks the details, then saves the
   * walk-in with the consent, and the same file is uploaded and masked as usual.
   */
  async readAadhaar(ctx: RequestContext, part: AadhaarPart, body: unknown, password: string | undefined, consent: string | undefined) {
    if (consent !== 'given') {
      throw new AppError(422, 'consent_required', { detail: 'Read the notice to the person and tick the consent box before reading the Aadhaar' });
    }
    if (!Buffer.isBuffer(body) || body.length === 0) throw new AppError(400, 'malformed_request', { detail: 'Send the file bytes as the request body' });
    const real = sniffType(body.subarray(0, 16));
    if (part === 'pdf' ? real !== 'application/pdf' : real !== 'image/jpeg' && real !== 'image/png') {
      throw new AppError(415, 'unsupported_type', { detail: part === 'pdf' ? 'Upload the e-Aadhaar PDF' : 'Use a JPEG or PNG photo' });
    }
    const qr = (await this.settings.get<boolean>('integration_aadhaar_qr_enabled')) ? await this.images.readQr(body, part, password, ctx.requestId) : null;
    // A genuine QR holds everything printed on the card, signed by UIDAI: no need to read the print.
    const details: AadhaarDetails =
      qr?.status === 'genuine'
        ? detailsFromQr(qr.data)
        : mergeDetails(parseAadhaarText(await this.images.readText(part === 'pdf' ? await this.images.renderPdf(body, password, ctx.requestId) : body, ctx.requestId)));
    const fields_read = [
      ...(['full_name', 'date_of_birth', 'gender', 'father_name', 'spouse_name'] as const).filter((k) => details[k]),
      ...Object.keys(details.address ?? {}).map((k) => `address.${k}`),
    ];
    // Which fields were found, never their values (rule 5: the OCR text held the full number).
    log.info('aadhaar details read', { request_id: ctx.requestId, part, qr: qr?.status ?? 'off', fields_read: fields_read.length });
    return {
      data: {
        ...details,
        fields_read,
        // Shown to the agent only. Whether the person is verified is decided again from the upload.
        qr:
          qr?.status === 'genuine'
            ? { status: qr.status, is_test: qr.isTest, aadhaar_masked: `XXXXXXXX${qr.data.aadhaarLast4}`, made_on: qr.data.qrMadeOn, photo: qr.photo ? `data:image/jpeg;base64,${qr.photo.toString('base64')}` : null }
            : { status: qr?.status ?? 'off' },
      },
    };
  }

  async uploadAadhaar(ctx: RequestContext, id: string, part: AadhaarPart, body: unknown, password: string | undefined) {
    const principal = ctx.principal!;
    if (!(await this.scope.walkInVisible(principal, id))) throw notFound();
    if (!Buffer.isBuffer(body) || body.length === 0) throw new AppError(400, 'malformed_request', { detail: 'Send the file bytes as the request body' });
    const real = sniffType(body.subarray(0, 16));
    if (part === 'pdf' ? real !== 'application/pdf' : real !== 'image/jpeg' && real !== 'image/png') {
      throw new AppError(415, 'unsupported_type', { detail: part === 'pdf' ? 'Upload the e-Aadhaar PDF' : 'Use a JPEG or PNG photo' });
    }
    const w = await this.db.selectFrom('walk_ins').select(['status', 'full_name', 'date_of_birth', 'gender']).where('id', '=', id).executeTakeFirstOrThrow();
    if (w.status !== 'new' && w.status !== 'rejected') throw new AppError(409, 'walk_in_locked', { detail: 'The Aadhaar was already sent for checking' });

    const image = part === 'pdf' ? await this.images.renderPdf(body, password, ctx.requestId) : body;
    // From the original bytes: the stored copy is smaller and has the QR blacked out. Read even when
    // the check is switched off, so that every QR is found and covered.
    const qr = await this.images.readQr(body, part, password, ctx.requestId);
    const processed = await this.images.process(image, ctx.requestId, qr.boxes);
    const genuine = qr.status === 'genuine' ? qr : null;
    const mismatch = genuine ? qrMismatch(genuine.data, w) : null;
    // The date of birth UIDAI signed is the one used for the age, whatever was typed (A6).
    const signedDob = genuine?.data.dob ?? null;
    if (signedDob) await assertOldEnough(this.settings, signedDob);

    const fileId = randomUUID();
    const key = this.storage.newKey('jpg');
    const photoKey = genuine?.photo ? this.storage.newKey('jpg') : null;
    const photoId = photoKey ? randomUUID() : null;
    await this.storage.write(key, processed.masked);
    try {
      if (photoKey) await this.storage.write(photoKey, genuine!.photo!);
      await this.db.transaction().execute(async (trx) => {
        await trx
          .insertInto('files')
          .values({
            id: fileId,
            storage_key: key,
            original_name: `aadhaar-${part}-masked.jpg`,
            mime_type: 'image/jpeg',
            size_bytes: String(processed.masked.length),
            sha256: createHash('sha256').update(processed.masked).digest('hex'),
            classification: 'identity',
            scan_status: 'pending',
            uploaded_by: principal.userId,
          })
          .execute();
        if (photoKey && photoId) {
          await trx
            .insertInto('files')
            .values({
              id: photoId,
              storage_key: photoKey,
              original_name: 'aadhaar-qr-photo.jpg',
              mime_type: 'image/jpeg',
              size_bytes: String(genuine!.photo!.length),
              sha256: createHash('sha256').update(genuine!.photo!).digest('hex'),
              classification: 'photo',
              scan_status: 'pending',
              uploaded_by: principal.userId,
            })
            .execute();
        }
        await trx
          .insertInto('walk_in_documents')
          .values({
            walk_in_id: id,
            document_type: DOC_TYPE[part],
            file_id: fileId,
            is_masked: true,
            qr_found: processed.qrFound,
            qr_status: qr.status,
            qr_is_test: genuine?.isTest ?? false,
            qr_last4: genuine?.data.aadhaarLast4 ?? null,
            qr_made_on: genuine?.data.qrMadeOn ?? null,
            qr_mismatch: mismatch,
            printed_last4: processed.last4,
            photo_file_id: photoId,
            uploaded_by: principal.userId,
          })
          .execute();
        // The signed digits win over the ones read from the print.
        const sides = [...(await this.latestDocs(trx, id)).values()];
        const last4 = sides.find((s) => s.qr_last4)?.qr_last4 ?? processed.last4;
        if (last4) {
          await trx.updateTable('walk_ins').set({ aadhaar_last4: last4, updated_at: new Date(), version: sql<number>`version + 1` }).where('id', '=', id).execute();
        }
        const dobTaken = signedDob !== null && signedDob !== String(w.date_of_birth).slice(0, 10);
        if (dobTaken) await trx.updateTable('walk_ins').set({ date_of_birth: signedDob, updated_at: new Date(), version: sql<number>`version + 1` }).where('id', '=', id).execute();
        // Never the digits: only whether a QR and the last four were found.
        await this.audit.write(ctx, { action: 'walk_in.aadhaar_upload', entityType: 'walk_in', entityId: id, after: { part, file_id: fileId, qr_found: processed.qrFound, qr_status: qr.status, qr_mismatch: mismatch, date_of_birth_from_qr: dobTaken, last4_read: Boolean(genuine || processed.last4) } }, trx);
      });
    } catch (err) {
      await this.storage.remove(key);
      if (photoKey) await this.storage.remove(photoKey);
      throw err;
    }
    return { file_id: fileId, part, qr_found: processed.qrFound, qr_status: qr.status, mismatch: mismatch ?? [], last4_read: Boolean(genuine || processed.last4) };
  }

  // ---------- Submit ----------

  async submit(ctx: RequestContext, id: string, photoMatches: boolean) {
    const principal = ctx.principal!;
    if (!(await this.scope.walkInVisible(principal, id))) throw notFound();
    // Production refuses while the OVSE registration is unconfirmed (Q-19, CLAUDE.md rule 1).
    await this.settings.get<string>('aadhaar_ovse_registration');
    return this.db.transaction().execute(async (trx) => {
      const w = await trx.selectFrom('walk_ins').select(['id', 'status']).where('id', '=', id).forUpdate().executeTakeFirstOrThrow();
      if (w.status !== 'new' && w.status !== 'rejected') throw new AppError(409, 'walk_in_locked', { detail: 'The Aadhaar was already sent for checking' });
      const latest = await this.latestDocs(trx, id);
      if (!this.hasEvidence(latest)) throw new AppError(422, 'aadhaar_not_ready');
      const consent = await trx
        .selectFrom('consent_records')
        .select('id')
        .where('walk_in_id', '=', id)
        .where('purpose', '=', 'aadhaar_verification')
        .where('withdrawn_at', 'is', null)
        .orderBy('granted_at', 'desc')
        .executeTakeFirst();
      if (!consent) throw new AppError(422, 'consent_required');

      const sides = [...latest.values()];
      const enabled = await this.settings.get<boolean>('integration_aadhaar_qr_enabled', trx);
      const result = checkAadhaar(sides, { enabled, photoMatches });
      if (result.isMock && refusesMock(this.config)) throw new AppError(422, 'aadhaar_not_ready', { detail: 'This card is signed with the DUMMY test key, which does not count' });

      const now = new Date();
      const status = result.outcome === 'verified' ? 'verified' : 'manual_review';
      const v = await trx
        .insertInto('verifications')
        // 'offline_qr' only when UIDAI's signature settled it; an admin's decision stays 'manual'.
        .values({ walk_in_id: id, verification_type: 'aadhaar', consent_id: consent.id, status, method: result.method })
        .returning('id')
        .executeTakeFirstOrThrow();
      await trx
        .insertInto('verification_attempts')
        .values({
          verification_id: v.id,
          attempt_no: 1,
          provider: result.provider,
          is_mock: result.isMock,
          outcome: result.outcome,
          result_summary: JSON.stringify({ reason: result.reason, qr_status: sides.map((d) => d.qr_status), mismatch: result.mismatch, photo_confirmed: photoMatches }),
          initiated_by: principal.userId,
          started_at: now,
          completed_at: now,
        })
        .execute();
      const walkInStatus = status === 'verified' ? 'verified' : 'in_review';
      await trx.updateTable('walk_ins').set({ status: walkInStatus, updated_at: now, version: sql<number>`version + 1` }).where('id', '=', id).execute();
      if (status === 'manual_review') await notifyAdmins(trx, 'aadhaar_review', { walk_in_id: id, verification_id: v.id });
      await this.audit.write(ctx, { action: 'walk_in.aadhaar_submit', entityType: 'walk_in', entityId: id, after: { verification_id: v.id, status, provider: result.provider, is_mock: result.isMock, reason: result.reason, mismatch: result.mismatch, photo_confirmed: photoMatches } }, trx);
      return { verification_id: v.id, status, walk_in_status: walkInStatus, reason: result.reason, is_mock: result.isMock };
    });
  }

  private async latestDocs(trx: Executor, id: string) {
    const docs = await trx
      .selectFrom('walk_in_documents')
      .select(['document_type', 'file_id', 'qr_found', 'qr_status', 'qr_is_test', 'qr_last4', 'printed_last4', 'qr_mismatch', 'photo_file_id'])
      .where('walk_in_id', '=', id)
      .orderBy('uploaded_at', 'desc')
      .execute();
    const latest = new Map<string, CheckedSide & { document_type: string; file_id: string }>();
    for (const d of docs) if (!latest.has(d.document_type)) latest.set(d.document_type, d);
    return latest;
  }

  // ---------- Manual review (admin) ----------

  async review(ctx: RequestContext, id: string, b: z.infer<typeof walkInReviewRequest>) {
    const principal = ctx.principal!;
    if (!(await this.scope.walkInVisible(principal, id))) throw notFound();
    // Remarks are stored and audited: a full Aadhaar number must never get in (rule 5).
    if (countAadhaarLike(b.remarks) > 0) throw new AppError(422, 'full_aadhaar_refused', { errors: [{ field: 'remarks', message: 'Do not type the Aadhaar number in the remarks' }] });
    return this.db.transaction().execute(async (trx) => {
      const w = await trx.selectFrom('walk_ins').select(['status', 'aadhaar_last4']).where('id', '=', id).forUpdate().executeTakeFirstOrThrow();
      const v = await trx
        .selectFrom('verifications')
        .select(['id', 'status'])
        .where('walk_in_id', '=', id)
        .where('verification_type', '=', 'aadhaar')
        .where('status', '=', 'manual_review')
        .forUpdate()
        .executeTakeFirst();
      if (w.status !== 'in_review' || !v) throw new AppError(409, 'walk_in_locked', { detail: 'Nothing is waiting for review' });
      const now = new Date();
      const accepted = b.decision === 'accept';
      // A picture with no QR and no number read is never enough by itself: the admin reads the last
      // four digits from the card. Digits signed in a genuine QR cannot be typed over.
      if (accepted && !b.aadhaar_last4 && !w.aadhaar_last4) throw invalid('aadhaar_last4', 'Type the last four digits you see on the card');
      if (accepted && b.aadhaar_last4) {
        const signed = [...(await this.latestDocs(trx, id)).values()].find((d) => d.qr_last4)?.qr_last4;
        if (signed && signed !== b.aadhaar_last4) throw invalid('aadhaar_last4', 'These are not the digits signed in the QR of this card');
      }
      const last4 = accepted ? (b.aadhaar_last4 ?? w.aadhaar_last4) : w.aadhaar_last4;
      await trx
        .updateTable('verifications')
        .set({ status: accepted ? 'verified' : 'rejected', reviewed_by: principal.userId, reviewed_at: now, review_remarks: b.remarks, updated_at: now })
        .where('id', '=', v.id)
        .execute();
      const last = await trx.selectFrom('verification_attempts').select((eb) => eb.fn.max('attempt_no').as('n')).where('verification_id', '=', v.id).executeTakeFirst();
      await trx
        .insertInto('verification_attempts')
        .values({
          verification_id: v.id,
          attempt_no: Number(last?.n ?? 0) + 1,
          provider: 'manual_review',
          is_mock: false,
          outcome: accepted ? 'verified' : 'failed',
          result_summary: JSON.stringify({ decision: b.decision }),
          initiated_by: principal.userId,
          started_at: now,
          completed_at: now,
        })
        .execute();
      const next = accepted ? 'verified' : 'rejected';
      await trx.updateTable('walk_ins').set({ status: next, aadhaar_last4: last4, updated_at: now, version: sql<number>`version + 1` }).where('id', '=', id).execute();
      await this.audit.write(ctx, { action: `walk_in.aadhaar_${accepted ? 'accept' : 'reject'}`, entityType: 'walk_in', entityId: id, after: { verification_id: v.id, status: next, checked: accepted ? 'by_hand' : null, last4_typed: Boolean(accepted && b.aadhaar_last4) }, reason: b.remarks }, trx);
      return { walk_in_status: next, verification_status: accepted ? 'verified' : 'rejected' };
    });
  }

  // ---------- PAN and credit score (decision 0022) ----------

  /** The walk-in, inside the caller's scope and not yet a customer. */
  private async open(principal: Principal, id: string, db: Executor) {
    if (!(await this.scope.walkInVisible(principal, id, db))) throw notFound();
    const w = await db.selectFrom('walk_ins').selectAll().where('id', '=', id).forUpdate().executeTakeFirstOrThrow();
    if (w.status === 'converted') throw new AppError(409, 'already_converted');
    return w;
  }

  async putPan(ctx: RequestContext, id: string, b: z.infer<typeof walkInPanRequest>) {
    const principal = ctx.principal!;
    return this.db.transaction().execute(async (trx) => {
      const w = await this.open(principal, id, trx);
      if (b.file_id) {
        const f = await this.files.visible(principal, b.file_id, trx);
        if (!f || f.classification !== 'identity') throw invalid('file_id', 'Upload the PAN card first');
        if (f.scan_status === 'infected') throw new AppError(409, 'file_unusable', { detail: 'The virus scan rejected this file' });
        const elsewhere = await trx.selectFrom('customer_documents').select('id').where('file_id', '=', b.file_id).executeTakeFirst();
        if (elsewhere) throw new AppError(409, 'file_unusable', { detail: 'This file belongs to another record' });
      }
      await this.customers.assertPanFree(ctx, b.pan_number, trx);
      const masked = normalizeIdentifier('pan', b.pan_number).masked;
      await trx
        .updateTable('walk_ins')
        .set({ pan_masked: masked, pan_enc: this.cipher.encrypt(b.pan_number, `walk_in:pan:${id}`), pan_file_id: b.file_id ?? w.pan_file_id, updated_at: new Date(), version: sql<number>`version + 1` })
        .where('id', '=', id)
        .execute();
      await this.audit.write(ctx, { action: 'walk_in.pan', entityType: 'walk_in', entityId: id, after: { pan_masked: masked, file_id: b.file_id ?? null } }, trx);
      return { pan_masked: masked };
    });
  }

  async pullCredit(ctx: RequestContext, id: string, b: z.infer<typeof creditPullRequest>) {
    const w = await this.db.transaction().execute((trx) => this.open(ctx.principal!, id, trx));
    if (!w.pan_enc) throw invalid('pan_number', 'Save the PAN first');
    const pan = this.cipher.decrypt(w.pan_enc, `walk_in:pan:${id}`).toString('utf8');
    return this.credit.pull(ctx, { kind: 'walk_in', id }, { full_name: w.full_name, date_of_birth: String(w.date_of_birth).slice(0, 10), primary_mobile: w.primary_mobile, gender: w.gender, pan }, b.consent);
  }

  // ---------- Convert to customer ----------

  async convert(ctx: RequestContext, id: string, b: z.infer<typeof walkInConvertRequest>) {
    const principal = ctx.principal!;
    if (!(await this.scope.walkInVisible(principal, id))) throw notFound();
    return this.db.transaction().execute(async (trx) => {
      const w = await trx.selectFrom('walk_ins').selectAll().where('id', '=', id).forUpdate().executeTakeFirstOrThrow();
      if (w.status === 'converted') throw new AppError(409, 'already_converted');
      if (w.status !== 'verified') throw new AppError(422, 'aadhaar_not_verified');
      if (refusesMock(this.config)) {
        // R-04: a card signed with the DUMMY test key never registers anyone in production.
        const v = await trx.selectFrom('verifications').select(isMockResult('verifications.id').as('is_mock')).where('walk_in_id', '=', id).where('verification_type', '=', 'aadhaar').orderBy('created_at', 'desc').executeTakeFirst();
        if (v?.is_mock) throw new AppError(422, 'aadhaar_not_verified', { detail: 'The Aadhaar was only checked with a DUMMY test card' });
      }

      const created = await this.customers.createIn(trx, ctx, {
        full_name: w.full_name,
        date_of_birth: w.date_of_birth,
        primary_mobile: w.primary_mobile,
        branch_id: w.branch_id,
        center_id: w.center_id,
        duplicate_ack: b.duplicate_ack,
      });
      const customerId = created.data.id;
      const now = new Date();
      const latest = await this.latestDocs(trx, id);
      // Everything the Aadhaar gave is filled in, so the agent does not type it again (decision 0022).
      await trx
        .updateTable('customers')
        .set({
          gender: w.gender,
          father_name: w.father_name,
          spouse_name: w.spouse_name,
          photo_file_id: [...latest.values()].find((d) => d.photo_file_id)?.photo_file_id ?? null,
        })
        .where('id', '=', customerId)
        .execute();
      // The Aadhaar address becomes the present and permanent address (decision 0012) when it has
      // the parts a customer address needs; otherwise the agent types it in the address step.
      const addr = (w.address ?? null) as Record<string, string> | null;
      if (addr?.city && addr.state && addr.pin_code && (addr.street || addr.area)) {
        for (const address_type of ['present', 'permanent'] as const) {
          await trx
            .insertInto('customer_addresses')
            .values({
              customer_id: customerId,
              address_type,
              door_number: addr.door_number ?? null,
              street: addr.street ?? null,
              area: addr.area ?? null,
              village: addr.village ?? null,
              city: addr.city,
              district: addr.district ?? null,
              state: addr.state,
              pin_code: addr.pin_code,
              landmark: addr.landmark ?? null,
            })
            .execute();
        }
      }

      // The checks and consents carry over to the customer; they keep walk_in_id as history.
      await trx.updateTable('verifications').set({ customer_id: customerId, updated_at: now }).where('walk_in_id', '=', id).execute();
      await trx.updateTable('consent_records').set({ customer_id: customerId }).where('walk_in_id', '=', id).execute();
      if (w.aadhaar_last4) {
        await trx.insertInto('customer_identifiers').values({ customer_id: customerId, id_type: 'aadhaar', masked_value: maskedLast4(w.aadhaar_last4) }).execute();
      }
      if (w.pan_enc) await this.customers.addPanIn(trx, ctx, customerId, this.cipher.decrypt(w.pan_enc, `walk_in:pan:${id}`).toString('utf8'));
      await trx.updateTable('credit_reports').set({ customer_id: customerId }).where('walk_in_id', '=', id).execute();
      const copies: { type: 'aadhaar_front' | 'aadhaar_back' | 'pan'; file: string }[] = [];
      const front = latest.get('aadhaar_front') ?? latest.get('aadhaar_pdf_page');
      if (front) copies.push({ type: 'aadhaar_front', file: front.file_id });
      // An e-Aadhaar page shows both sides.
      const back = latest.get('aadhaar_back') ?? latest.get('aadhaar_pdf_page');
      if (back) copies.push({ type: 'aadhaar_back', file: back.file_id });
      if (w.pan_file_id) copies.push({ type: 'pan', file: w.pan_file_id });
      for (const c of copies) {
        await trx.insertInto('customer_documents').values({ customer_id: customerId, document_type: c.type, file_id: c.file, version: 1, is_current: true, is_masked: c.type !== 'pan', uploaded_by: principal.userId }).execute();
      }

      await trx.updateTable('walk_ins').set({ status: 'converted', customer_id: customerId, updated_at: now, version: sql<number>`version + 1` }).where('id', '=', id).execute();
      await this.audit.write(ctx, { action: 'walk_in.convert', entityType: 'walk_in', entityId: id, after: { customer_id: customerId, customer_code: created.data.customer_code } }, trx);
      return { data: { customer_id: customerId, customer_code: created.data.customer_code }, warnings: created.warnings };
    });
  }
}
