import { Inject, Injectable } from '@nestjs/common';
import type { AadhaarPart, ConsentPurpose, creditPullRequest, idCardRequest, walkInConvertRequest, walkInCreateRequest, walkInListQuery, walkInReviewRequest, tryLoanQuery } from '@newwin/contracts';
import { createHash, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import type { z } from 'zod';
import { CONFIG, type AppConfig } from '../../config/config';
import { assertOldEnough } from '../../common/age';
import { mobileLike } from '../../common/pagination';
import type { Principal, RequestContext } from '../../common/access';
import { notifyAdmins } from '../../common/admins';
import { AuditService } from '../../common/audit.service';
import { AppError, invalid, notFound } from '../../common/errors';
import { log } from '../../common/logger';
import { mobileFor } from '../../common/mobile';
import { ScopeService, type Limited } from '../../common/scope.service';
import { DATABASE, type Database, type Executor } from '../../db/database';
import { FieldCipher } from '../auth/crypto';
import { CreditBureauService } from '../credit/credit-bureau.service';
import { CustomersService } from '../customers/customers.service';
import { countAadhaarLike } from '../files/aadhaar-check';
import { FileStorage } from '../files/file-storage';
import { FilesService } from '../files/files.service';
import { sniffType } from '../files/file-type';
import { IdCardsService } from '../people/id-cards.service';
import { RepaymentService } from '../people/repayment.service';
import { StatementsService } from '../people/statements.service';
import { SettingsService } from '../settings/settings.service';
import { isMockResult, maskedLast4, refusesMock, shownAs } from '../verifications/shown';
import { mergeDetails, parseAadhaarText, type AadhaarDetails } from './aadhaar-details';
import { AadhaarImageProcessor, type QrMeaning } from './aadhaar-image';
import { detailsFromQr, qrMismatch } from './aadhaar-qr-details';
import { checkAadhaar, type CheckedSide } from './aadhaar-verifier';
import { mobileMatches } from './mobile-hash';

const DOC_TYPE: Record<AadhaarPart, 'aadhaar_front' | 'aadhaar_back' | 'aadhaar_pdf_page'> = {
  front: 'aadhaar_front',
  back: 'aadhaar_back',
  pdf: 'aadhaar_pdf_page',
};

type Genuine = Extract<QrMeaning, { status: 'genuine' }>;

/** How long the sealed mobile code of a reading may be used: one registration, not a day. */
const MOBILE_CHECK_MS = 2 * 3600_000;

/** The names of the fields a genuine QR filled: they are locked (C-04 point 5). */
function signedFields(d: AadhaarDetails): string[] {
  return (['full_name', 'date_of_birth', 'gender', 'father_name', 'spouse_name', 'address'] as const).filter((k) => (k === 'address' ? Object.keys(d.address ?? {}).length > 0 : Boolean(d[k])));
}

const REFUSED: Record<Exclude<QrMeaning['status'], 'genuine'>, () => AppError> = {
  not_genuine: () => new AppError(422, 'aadhaar_qr_refused'),
  old_format: () => new AppError(422, 'aadhaar_qr_unreadable', { detail: 'This is an old card. Its QR has no signature to check. Upload a photo of both sides' }),
  not_aadhaar: () => new AppError(422, 'aadhaar_qr_unreadable', { detail: 'This is not the QR of an Aadhaar card. Scan the large QR on the back of the card' }),
  unreadable: () => new AppError(422, 'aadhaar_qr_unreadable'),
  none: () => new AppError(422, 'aadhaar_qr_unreadable'),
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
    private readonly idCards: IdCardsService,
    private readonly statements: StatementsService,
    private readonly repayment: RepaymentService,
  ) {
    this.cipher = new FieldCipher(config.keys.field);
  }

  // ---------- Create ----------

  async create(ctx: RequestContext, b: z.infer<typeof walkInCreateRequest>) {
    const principal = ctx.principal!;
    const { qr_text, photo_matches, consent, loan_processing_notice_version: loanNotice, ...typed } = b;
    // The server reads the QR itself: what the screen showed is never taken as checked.
    const qr = qr_text === undefined ? null : await this.genuine(qr_text, ctx.requestId);
    const signed = qr ? detailsFromQr(qr.data) : null;
    const d = { ...typed, ...(signed ?? {}) };
    if (!d.date_of_birth) throw invalid('date_of_birth', 'This Aadhaar shows only the year of birth. Type the date of birth');
    if (!d.full_name) throw invalid('full_name', 'Required');
    if (qr && !qr.data.dob && qr.data.yearOfBirth !== null && d.date_of_birth.slice(0, 4) !== String(qr.data.yearOfBirth)) throw invalid('date_of_birth', `The Aadhaar says the year is ${qr.data.yearOfBirth}`);
    const { full_name, date_of_birth } = d;
    await assertOldEnough(this.settings, date_of_birth);
    const versions = await this.settings.get<Record<ConsentPurpose, string>>('consent_notice_versions');
    if (versions.aadhaar_verification !== consent.notice_version) {
      throw new AppError(422, 'notice_outdated', { errors: [{ field: 'consent.notice_version', message: `The current notice is ${versions.aadhaar_verification ?? 'not set'}` }] });
    }
    if (loanNotice !== undefined && versions.loan_processing !== loanNotice) {
      throw new AppError(422, 'notice_outdated', { errors: [{ field: 'loan_processing_notice_version', message: `The current notice is ${versions.loan_processing ?? 'not set'}` }] });
    }
    const mobileMatch = qr?.mobileHash ? mobileMatches(b.primary_mobile, qr.mobileHash, qr.data.aadhaarLast4) : null;
    const photo = qr?.photo ? await this.keepPhoto(qr.photo) : null;
    try {
      return await this.db.transaction().execute(async (trx) => {
        const branch = await trx.selectFrom('branches').select(['organization_id', 'status']).where('id', '=', b.branch_id).executeTakeFirst();
        if (!branch || branch.status !== 'active') throw invalid('branch_id', 'Choose an open branch');
        if (consent.evidence_file_id) {
          const f = await this.files.visible(principal, consent.evidence_file_id, trx);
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

        const row = await trx
          .insertInto('walk_ins')
          .values({
            walk_in_code: code,
            organization_id: branch.organization_id,
            branch_id: b.branch_id,
            full_name,
            date_of_birth,
            gender: d.gender ?? null,
            primary_mobile: b.primary_mobile,
            address: d.address && Object.keys(d.address).length ? JSON.stringify(d.address) : null,
            father_name: d.father_name ?? null,
            spouse_name: d.spouse_name ?? null,
            aadhaar_last4: qr?.data.aadhaarLast4 ?? null,
            aadhaar_fields: signed ? signedFields(signed) : [],
            mobile_matches_aadhaar: mobileMatch,
            created_by: principal.userId,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        const given = { language: consent.language, method: consent.method, evidence_file_id: consent.evidence_file_id ?? null, captured_by: principal.userId, walk_in_id: row.id };
        const agreed = await trx.insertInto('consent_records').values({ ...given, purpose: 'aadhaar_verification', notice_version: consent.notice_version }).returning('id').executeTakeFirstOrThrow();
        if (loanNotice !== undefined) await trx.insertInto('consent_records').values({ ...given, purpose: 'loan_processing', notice_version: loanNotice }).execute();
        await this.audit.write(ctx, { action: 'walk_in.create', entityType: 'walk_in', entityId: row.id, after: { walk_in_code: code, ...typed, full_name, date_of_birth, consent_id: agreed.id, scanned: qr !== null, mobile_matches_aadhaar: mobileMatch } }, trx);
        if (!qr) return { id: row.id, walk_in_code: code, check: null };

        if (photo) await this.insertPhoto(trx, photo, principal.userId);
        await trx
          .insertInto('walk_in_documents')
          .values({ walk_in_id: row.id, document_type: 'aadhaar_scan', file_id: null, is_masked: true, qr_found: true, qr_status: 'genuine', qr_is_test: qr.isTest, qr_last4: qr.data.aadhaarLast4, qr_made_on: qr.data.qrMadeOn, qr_mismatch: [], photo_file_id: photo?.id ?? null, uploaded_by: principal.userId })
          .execute();
        return { id: row.id, walk_in_code: code, check: await this.submitIn(trx, ctx, row.id, photo_matches) };
      });
    } catch (err) {
      if (photo) await this.storage.remove(photo.key);
      throw err;
    }
  }

  /** The signed content of a scanned QR, or a clear refusal. */
  private async genuine(text: string, requestId: string): Promise<Genuine> {
    if (!(await this.settings.get<boolean>('integration_aadhaar_qr_enabled'))) throw new AppError(422, 'aadhaar_qr_unreadable', { detail: 'The QR check is switched off. Upload a photo of both sides' });
    const qr = await this.images.readQrText(text, requestId);
    if (qr.status !== 'genuine') throw REFUSED[qr.status]();
    return qr;
  }

  /** The portrait UIDAI put in the QR: to compare the person with, and the first photo of the customer. */
  private async keepPhoto(bytes: Buffer): Promise<{ id: string; key: string; bytes: Buffer }> {
    const key = this.storage.newKey('jpg');
    await this.storage.write(key, bytes);
    return { id: randomUUID(), key, bytes };
  }

  private async insertPhoto(trx: Executor, p: { id: string; key: string; bytes: Buffer }, by: string) {
    await trx
      .insertInto('files')
      .values({ id: p.id, storage_key: p.key, original_name: 'aadhaar-qr-photo.jpg', mime_type: 'image/jpeg', size_bytes: String(p.bytes.length), sha256: createHash('sha256').update(p.bytes).digest('hex'), classification: 'photo', scan_status: 'pending', uploaded_by: by })
      .execute();
  }

  // ---------- Read ----------

  async list(principal: Principal, q: z.infer<typeof walkInListQuery> & { oldest_first?: boolean }) {
    const scope = this.scope.of(principal);
    let base = this.db
      .selectFrom('walk_ins as w')
      .innerJoin('branches as b', 'b.id', 'w.branch_id')
      .leftJoin('customers as cu', 'cu.id', 'w.customer_id')
      .innerJoin('users as u', 'u.id', 'w.created_by')
      .select([
        'w.id', 'w.walk_in_code', 'w.full_name', 'w.primary_mobile', 'w.status', 'w.aadhaar_last4', 'w.customer_id', 'cu.customer_code', 'w.created_at', 'b.name as branch_name', 'u.full_name as created_by_name',
        // Who settled the newest Aadhaar check, if a person did (R-01).
        sql<string | null>`(SELECT v.reviewed_by FROM verifications v WHERE v.walk_in_id = w.id AND v.verification_type = 'aadhaar' ORDER BY v.created_at DESC LIMIT 1)`.as('reviewed_by'),
        sql<boolean>`COALESCE((SELECT ${isMockResult('v.id')} FROM verifications v WHERE v.walk_in_id = w.id AND v.verification_type = 'aadhaar' ORDER BY v.created_at DESC LIMIT 1), false)`.as('is_mock'),
      ]);
    if (!scope.all) base = base.where('w.id', 'in', sql<string>`(SELECT id FROM (${this.scope.walkInsOf(scope)}) s)`);
    // A registered person has left the waiting list (C-06); they are found under Customers or by asking for them.
    base = q.status ? base.where('w.status', '=', q.status) : base.where('w.status', '!=', 'converted');
    if (q.q) {
      const p = `%${q.q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
      base = base.where((eb) => eb.or([eb('w.full_name', 'ilike', p), eb('w.walk_in_code', 'ilike', p), eb('w.primary_mobile', 'like', mobileLike(principal, q.q!))]));
    }
    if (q.branch_id) base = base.where('w.branch_id', '=', q.branch_id);
    const rows = await base.orderBy('w.created_at', q.oldest_first ? 'asc' : 'desc').limit(q.limit).execute();
    const counts = await this.db
      .selectFrom('walk_ins as w')
      .select(['w.status', (eb) => eb.fn.countAll<string>().as('n')])
      .$if(!scope.all, (qb) => qb.where('w.id', 'in', sql<string>`(SELECT id FROM (${this.scope.walkInsOf(scope as Limited)}) s)`))
      .$if(!!q.branch_id, (qb) => qb.where('w.branch_id', '=', q.branch_id!))
      .groupBy('w.status')
      .execute();
    // What a person who was not sent for checking still needs.
    const sides = new Map<string, Map<string, { qr_status: string | null }>>();
    const unsent = rows.filter((r) => r.status === 'new').map((r) => r.id);
    const docs = unsent.length ? await this.db.selectFrom('walk_in_documents').select(['walk_in_id', 'document_type', 'qr_status']).where('walk_in_id', 'in', unsent).orderBy('uploaded_at', 'desc').execute() : [];
    for (const d of docs) {
      const of = sides.get(d.walk_in_id) ?? new Map<string, { qr_status: string | null }>();
      if (!of.has(d.document_type)) of.set(d.document_type, d);
      sides.set(d.walk_in_id, of);
    }
    return { data: rows.map(({ reviewed_by, ...r }) => ({ ...r, missing: r.status === 'new' ? this.missing(sides.get(r.id) ?? new Map()) : null, primary_mobile: mobileFor(principal, r.primary_mobile), shown: shownAs({ status: r.status, reviewed_by, is_mock: r.is_mock }), aadhaar_masked: r.aadhaar_last4 ? maskedLast4(r.aadhaar_last4) : null })), counts: Object.fromEntries(counts.map((c) => [c.status, Number(c.n)])) };
  }

  async tryLoan(ctx: RequestContext, id: string, q: z.infer<typeof tryLoanQuery>) {
    if (!(await this.scope.walkInVisible(ctx.principal!, id))) throw notFound();
    return this.repayment.tryLoan({ kind: 'walk_in', id }, q);
  }

  async get(ctx: RequestContext, id: string) {
    const principal = ctx.principal!;
    if (!(await this.scope.walkInVisible(principal, id))) throw notFound();
    const w = await this.db
      .selectFrom('walk_ins as w')
      .innerJoin('branches as b', 'b.id', 'w.branch_id')
            .innerJoin('users as u', 'u.id', 'w.created_by')
      .leftJoin('customers as cu', 'cu.id', 'w.customer_id')
      .select([
        'w.id', 'w.walk_in_code', 'w.full_name', 'w.date_of_birth', 'w.gender', 'w.primary_mobile', 'w.status', 'w.aadhaar_last4', 'w.address', 'w.father_name', 'w.spouse_name', 'w.aadhaar_fields', 'w.mobile_matches_aadhaar',
        'w.branch_id', 'w.customer_id', 'w.version', 'w.created_at', 'w.created_by', 'b.name as branch_name',
        'u.full_name as created_by_name', 'cu.customer_code',
      ])
      .where('w.id', '=', id)
      .executeTakeFirstOrThrow();
    const documents = await this.db
      .selectFrom('walk_in_documents as d')
      .leftJoin('files as f', 'f.id', 'd.file_id')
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
    const subject = { kind: 'walk_in' as const, id };
    const { created_by: addedBy, ...rest } = w;
    return {
      ...rest,
      primary_mobile: mobileFor(principal, w.primary_mobile),
      shown: shownAs({ status: w.status, reviewed_by: verification?.reviewed_by ?? null, is_mock: attempts.at(-1)?.is_mock ?? false }),
      aadhaar_masked: w.aadhaar_last4 ? maskedLast4(w.aadhaar_last4) : null,
      documents: [...latest.values()],
      consents: (await this.db.selectFrom('consent_records').select('purpose').where('walk_in_id', '=', id).where('withdrawn_at', 'is', null).execute()).map((x) => x.purpose),
      credit: await this.credit.overview(ctx, subject),
      id_cards: await this.idCards.list(subject),
      id_types: await this.idCards.allowed(),
      statement: (await this.statements.current(subject)) ?? null,
      repayment: await this.repayment.of(subject),
      verification: verification ?? null,
      attempts,
      // Also before the card is sent: an Admin should know then that somebody else must accept it.
      cannot_review: w.status === 'verified' || w.status === 'converted' ? null : await this.whyNotReview(this.db, id, principal.userId),
      added_by_me: addedBy === principal.userId,
      missing: w.status === 'new' ? this.missing(latest) : null,
      ready_to_submit: this.hasEvidence(latest),
    };
  }

  /** One side is enough when its QR is genuine; without that, both sides or the e-Aadhaar page. */
  private hasEvidence(latest: Map<string, { qr_status: string | null }>): boolean {
    return latest.has('aadhaar_pdf_page') || (latest.has('aadhaar_front') && latest.has('aadhaar_back')) || [...latest.values()].some((d) => d.qr_status === 'genuine');
  }

  /** What must still be uploaded before the card can be sent for checking; null when nothing is. */
  private missing(latest: Map<string, { qr_status: string | null }>): 'card' | 'front' | 'back' | null {
    if (this.hasEvidence(latest)) return null;
    return latest.has('aadhaar_front') ? 'back' : latest.has('aadhaar_back') ? 'front' : 'card';
  }

  // ---------- Aadhaar upload ----------

  /**
   * The details of a QR read by the camera (C-04). Nothing is stored; the QR's text is read again
   * when the walk-in is saved.
   */
  async scan(ctx: RequestContext, text: string, consent: string | undefined) {
    this.agreed(consent);
    const qr = await this.genuine(text, ctx.requestId);
    const details = detailsFromQr(qr.data);
    log.info('aadhaar details read', { request_id: ctx.requestId, part: 'scan', qr: qr.status, fields_read: signedFields(details).length });
    return { data: { ...details, ...(await this.shown(ctx.principal!, details, qr)) } };
  }

  /** "Matches Aadhaar" while the mobile is typed. The code itself never reaches the screen in the clear. */
  mobileMatch(b: { check: string; mobile: string }) {
    let c: { hash: string; last4: string; until: number };
    try {
      c = JSON.parse(this.cipher.decrypt(Buffer.from(b.check, 'base64url'), 'mobile-check').toString('utf8'));
    } catch (err) {
      log.warn('mobile check refused', { error: (err as Error).message });
      throw invalid('check', 'Scan the Aadhaar again');
    }
    if (c.until < Date.now()) throw invalid('check', 'Scan the Aadhaar again');
    return { matches: mobileMatches(b.mobile, c.hash, c.last4) };
  }

  private agreed(consent: string | undefined) {
    if (consent !== 'given') throw new AppError(422, 'consent_required', { detail: 'Read the notice to the person and tick the consent box before reading the Aadhaar' });
  }

  /** What the screen gets with the details: the same for a scan and a photo. Refuses anybody under 18 at once (C-04 point 8). */
  private async shown(principal: Principal, d: AadhaarDetails, qr: QrMeaning | null) {
    if (d.date_of_birth) await assertOldEnough(this.settings, d.date_of_birth);
    const fields_read = [
      ...(['full_name', 'date_of_birth', 'gender', 'father_name', 'spouse_name'] as const).filter((k) => d[k]),
      ...Object.keys(d.address ?? {}).map((k) => `address.${k}`),
    ];
    return {
      fields_read,
      possible_customer: await this.customers.alreadyThere(principal, d),
      // Shown to the user only. Whether the person is verified is decided again from the upload or the saved scan.
      qr:
        qr?.status === 'genuine'
          ? {
              status: qr.status,
              is_test: qr.isTest,
              aadhaar_masked: maskedLast4(qr.data.aadhaarLast4),
              made_on: qr.data.qrMadeOn,
              photo: qr.photo ? `data:image/jpeg;base64,${qr.photo.toString('base64')}` : null,
              mobile_check: qr.mobileHash ? this.cipher.encrypt(JSON.stringify({ hash: qr.mobileHash, last4: qr.data.aadhaarLast4, until: Date.now() + MOBILE_CHECK_MS }), 'mobile-check').toString('base64url') : null,
            }
          : { status: qr?.status ?? 'off' },
    };
  }

  /**
   * Reads the details printed on one Aadhaar side, before the walk-in is saved (decision 0012).
   * Nothing is stored and nothing read is logged: the agent checks the details, then saves the
   * walk-in with the consent, and the same file is uploaded and masked as usual.
   */
  async readAadhaar(ctx: RequestContext, part: AadhaarPart, body: unknown, password: string | undefined, consent: string | undefined) {
    this.agreed(consent);
    if (!Buffer.isBuffer(body) || body.length === 0) throw new AppError(400, 'malformed_request', { detail: 'Send the file bytes as the request body' });
    const real = sniffType(body.subarray(0, 16));
    if (part === 'pdf' ? real !== 'application/pdf' : real !== 'image/jpeg' && real !== 'image/png') {
      throw new AppError(415, 'unsupported_type', { detail: part === 'pdf' ? 'Upload the e-Aadhaar PDF' : 'Use a JPEG or PNG photo' });
    }
    const qr = (await this.settings.get<boolean>('integration_aadhaar_qr_enabled')) ? await this.images.readQr(body, part, password, ctx.requestId) : null;
    if (qr?.status === 'not_genuine') throw REFUSED.not_genuine();
    // A genuine QR holds everything printed on the card, signed by UIDAI: no need to read the print.
    const details: AadhaarDetails =
      qr?.status === 'genuine'
        ? detailsFromQr(qr.data)
        : mergeDetails(parseAadhaarText(await this.images.readText(part === 'pdf' ? await this.images.renderPdf(body, password, ctx.requestId) : body, ctx.requestId)));
    const more = await this.shown(ctx.principal!, details, qr);
    // Which fields were found, never their values (rule 5: the OCR text held the full number).
    log.info('aadhaar details read', { request_id: ctx.requestId, part, qr: qr?.status ?? 'off', fields_read: more.fields_read.length });
    return { data: { ...details, ...more } };
  }

  async uploadAadhaar(ctx: RequestContext, id: string, part: AadhaarPart, body: unknown, password: string | undefined) {
    const principal = ctx.principal!;
    if (!(await this.scope.walkInVisible(principal, id))) throw notFound();
    if (!Buffer.isBuffer(body) || body.length === 0) throw new AppError(400, 'malformed_request', { detail: 'Send the file bytes as the request body' });
    const real = sniffType(body.subarray(0, 16));
    if (part === 'pdf' ? real !== 'application/pdf' : real !== 'image/jpeg' && real !== 'image/png') {
      throw new AppError(415, 'unsupported_type', { detail: part === 'pdf' ? 'Upload the e-Aadhaar PDF' : 'Use a JPEG or PNG photo' });
    }
    const w = await this.db.selectFrom('walk_ins').select(['status', 'full_name', 'date_of_birth', 'gender', 'primary_mobile']).where('id', '=', id).executeTakeFirstOrThrow();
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
    await this.storage.write(key, this.storage.seal(fileId, processed.masked));
    const photo = genuine?.photo ? await this.keepPhoto(genuine.photo) : null;
    try {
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
            is_encrypted: true,
            scan_status: 'pending',
            uploaded_by: principal.userId,
          })
          .execute();
        if (photo) await this.insertPhoto(trx, photo, principal.userId);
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
            photo_file_id: photo?.id ?? null,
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
        // A genuine QR of the same person: everything it holds is taken from it and locked (C-04).
        const d = genuine && !(mismatch ?? []).some((m) => m !== 'gender') ? detailsFromQr(genuine.data) : null;
        const change = {
          ...(dobTaken ? { date_of_birth: signedDob } : {}),
          ...(genuine?.mobileHash ? { mobile_matches_aadhaar: mobileMatches(w.primary_mobile, genuine.mobileHash, genuine.data.aadhaarLast4) } : {}),
          ...(d ? { full_name: d.full_name!, ...(d.gender && !mismatch!.length ? { gender: d.gender } : {}), ...(d.father_name ? { father_name: d.father_name } : {}), ...(d.spouse_name ? { spouse_name: d.spouse_name } : {}), address: JSON.stringify(d.address), aadhaar_fields: signedFields(d).filter((f) => !mismatch!.includes(f)) } : {}),
        };
        if (Object.keys(change).length) await trx.updateTable('walk_ins').set({ ...change, updated_at: new Date(), version: sql<number>`version + 1` }).where('id', '=', id).execute();
        // Never the digits: only whether a QR and the last four were found.
        await this.audit.write(ctx, { action: 'walk_in.aadhaar_upload', entityType: 'walk_in', entityId: id, after: { part, file_id: fileId, qr_found: processed.qrFound, qr_status: qr.status, qr_mismatch: mismatch, date_of_birth_from_qr: dobTaken, last4_read: Boolean(genuine || processed.last4) } }, trx);
      });
    } catch (err) {
      await this.storage.remove(key);
      if (photo) await this.storage.remove(photo.key);
      throw err;
    }
    return { file_id: fileId, part, qr_found: processed.qrFound, qr_status: qr.status, mismatch: mismatch ?? [], last4_read: Boolean(genuine || processed.last4) };
  }

  // ---------- Submit ----------

  async submit(ctx: RequestContext, id: string, photoMatches: boolean) {
    const principal = ctx.principal!;
    if (!(await this.scope.walkInVisible(principal, id))) throw notFound();
    return this.db.transaction().execute((trx) => this.submitIn(trx, ctx, id, photoMatches));
  }

  private async submitIn(trx: Executor, ctx: RequestContext, id: string, photoMatches: boolean) {
    const principal = ctx.principal!;
    {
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
    }
  }

  private async latestDocs(trx: Executor, id: string) {
    const docs = await trx
      .selectFrom('walk_in_documents')
      .select(['document_type', 'file_id', 'qr_found', 'qr_status', 'qr_is_test', 'qr_last4', 'printed_last4', 'qr_mismatch', 'photo_file_id'])
      .where('walk_in_id', '=', id)
      .orderBy('uploaded_at', 'desc')
      .execute();
    const latest = new Map<string, CheckedSide & { document_type: string; file_id: string | null }>();
    for (const d of docs) if (!latest.has(d.document_type)) latest.set(d.document_type, d);
    return latest;
  }

  // ---------- Manual review (admin) ----------

  /** Nobody passes a card they brought in: the one who added the person, uploaded the card or sent it for checking (decision 0027). */
  private async whyNotReview(db: Executor, id: string, userId: string): Promise<string | null> {
    const w = await db.selectFrom('walk_ins').select('created_by').where('id', '=', id).executeTakeFirstOrThrow();
    if (w.created_by === userId) return 'You added this person, so somebody else must check the Aadhaar';
    const docs = await db.selectFrom('walk_in_documents').select(['document_type', 'uploaded_by']).where('walk_in_id', '=', id).orderBy('uploaded_at', 'desc').execute();
    const latest = new Map<string, string>();
    for (const d of docs) if (!latest.has(d.document_type)) latest.set(d.document_type, d.uploaded_by);
    if ([...latest.values()].includes(userId)) return 'You uploaded this card, so somebody else must check the Aadhaar';
    const sent = await db
      .selectFrom('verification_attempts as a')
      .innerJoin('verifications as v', 'v.id', 'a.verification_id')
      .select('a.initiated_by')
      .where('v.walk_in_id', '=', id)
      .where('v.verification_type', '=', 'aadhaar')
      .where('v.status', '=', 'manual_review')
      .orderBy('a.attempt_no', 'desc')
      .executeTakeFirst();
    return sent?.initiated_by === userId ? 'You sent this card for checking, so somebody else must check the Aadhaar' : null;
  }

  async review(ctx: RequestContext, id: string, b: z.infer<typeof walkInReviewRequest>) {
    const principal = ctx.principal!;
    if (!(await this.scope.walkInVisible(principal, id))) throw notFound();
    // Remarks are stored and audited: a full Aadhaar number must never get in (rule 5).
    if (countAadhaarLike(b.remarks) > 0) throw new AppError(422, 'full_aadhaar_refused', { errors: [{ field: 'remarks', message: 'Do not type the Aadhaar number in the remarks' }] });
    return this.db.transaction().execute(async (trx) => {
      const w = await trx.selectFrom('walk_ins').select(['status', 'aadhaar_last4']).where('id', '=', id).forUpdate().executeTakeFirstOrThrow();
      const why = await this.whyNotReview(trx, id, principal.userId);
      if (why) throw new AppError(403, 'same_person', { detail: why });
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

  // ---------- Step 2: can they repay (C-05) ----------

  /** The walk-in, inside the caller's scope and not yet a customer. */
  private async open(principal: Principal, id: string, db: Executor) {
    if (!(await this.scope.walkInVisible(principal, id, db))) throw notFound();
    const w = await db.selectFrom('walk_ins').selectAll().where('id', '=', id).forUpdate().executeTakeFirstOrThrow();
    if (w.status === 'converted') throw new AppError(409, 'already_converted');
    return w;
  }

  putIdCard(ctx: RequestContext, id: string, b: z.infer<typeof idCardRequest>) {
    return this.db.transaction().execute(async (trx) => {
      await this.open(ctx.principal!, id, trx);
      return this.idCards.save(ctx, trx, { kind: 'walk_in', id }, b);
    });
  }

  async addStatement(ctx: RequestContext, id: string, body: unknown, password: string | undefined) {
    await this.db.transaction().execute((trx) => this.open(ctx.principal!, id, trx));
    return this.statements.add(ctx, { kind: 'walk_in', id }, body, password);
  }

  async pullCredit(ctx: RequestContext, id: string, b: z.infer<typeof creditPullRequest>) {
    const w = await this.db.transaction().execute((trx) => this.open(ctx.principal!, id, trx));
    const pan = await this.idCards.pan({ kind: 'walk_in', id });
    if (!pan) throw invalid('pan', 'The score needs a PAN. Add the PAN first');
    return this.credit.pull(ctx, { kind: 'walk_in', id }, { full_name: w.full_name, date_of_birth: String(w.date_of_birth).slice(0, 10), primary_mobile: w.primary_mobile, gender: w.gender, pan }, b);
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
        duplicate_ack: b.duplicate_ack,
      });
      const customerId = created.data.id;
      const now = new Date();
      const latest = await this.latestDocs(trx, id);
      const photo = [...latest.values()].find((d) => d.photo_file_id)?.photo_file_id ?? null;
      // Everything the Aadhaar gave is filled in, so the agent does not type it again (decision 0022).
      await trx
        .updateTable('customers')
        .set({
          gender: w.gender,
          father_name: w.father_name,
          spouse_name: w.spouse_name,
          // The one from the QR until a fresh photo is taken; it is kept beside it (C-08).
          photo_file_id: photo,
          aadhaar_photo_file_id: photo,
          aadhaar_fields: w.aadhaar_fields,
          mobile_matches_aadhaar: w.mobile_matches_aadhaar,
        })
        .where('id', '=', customerId)
        .execute();
      // The Aadhaar address, when it has the parts an address needs. Where the person lives now is
      // asked in the form, with "Same as Aadhaar address" (C-08 part 3).
      const addr = (w.address ?? null) as Record<string, string> | null;
      // A village has no city on its card: its name is the place then.
      const city = addr?.city ?? addr?.village;
      if (addr && city && addr.state && addr.pin_code) {
        await trx
          .insertInto('customer_addresses')
          .values({
            customer_id: customerId,
            address_type: 'permanent',
            door_number: addr.door_number ?? null,
            street: addr.street ?? null,
            area: addr.area ?? null,
            village: addr.village ?? null,
            city,
            district: addr.district ?? null,
            state: addr.state,
            pin_code: addr.pin_code,
            landmark: addr.landmark ?? null,
          })
          .execute();
      }

      // The checks and consents carry over to the customer; they keep walk_in_id as history.
      await trx.updateTable('verifications').set({ customer_id: customerId, updated_at: now }).where('walk_in_id', '=', id).execute();
      await trx.updateTable('consent_records').set({ customer_id: customerId }).where('walk_in_id', '=', id).execute();
      if (w.aadhaar_last4) {
        await trx.insertInto('customer_identifiers').values({ customer_id: customerId, id_type: 'aadhaar', masked_value: maskedLast4(w.aadhaar_last4) }).execute();
      }
      await this.idCards.carryOver(ctx, trx, id, customerId);
      for (const t of ['credit_reports', 'bank_statements', 'paid_checks'] as const) await trx.updateTable(t).set({ customer_id: customerId }).where('walk_in_id', '=', id).execute();
      const copies: { type: 'aadhaar_front' | 'aadhaar_back'; file: string }[] = [];
      const front = latest.get('aadhaar_front') ?? latest.get('aadhaar_pdf_page');
      if (front?.file_id) copies.push({ type: 'aadhaar_front', file: front.file_id });
      // An e-Aadhaar page shows both sides.
      const back = latest.get('aadhaar_back') ?? latest.get('aadhaar_pdf_page');
      if (back?.file_id) copies.push({ type: 'aadhaar_back', file: back.file_id });
      for (const c of copies) {
        await trx.insertInto('customer_documents').values({ customer_id: customerId, document_type: c.type, file_id: c.file, version: 1, is_current: true, is_masked: true, uploaded_by: principal.userId }).execute();
      }

      await trx.updateTable('walk_ins').set({ status: 'converted', customer_id: customerId, updated_at: now, version: sql<number>`version + 1` }).where('id', '=', id).execute();
      await this.audit.write(ctx, { action: 'walk_in.convert', entityType: 'walk_in', entityId: id, after: { customer_id: customerId, customer_code: created.data.customer_code } }, trx);
      return { data: { customer_id: customerId, customer_code: created.data.customer_code }, warnings: created.warnings };
    });
  }
}
