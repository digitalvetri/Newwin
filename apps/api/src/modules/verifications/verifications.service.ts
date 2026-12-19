import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  MANUAL_VERIFICATION_TYPES,
  type VerificationType,
  type verificationListQuery,
  type verificationReviewRequest,
  type verificationStartRequest,
} from '@newwin/contracts';
import type { VerificationProvider } from '@newwin/integrations';
import { sql } from 'kysely';
import type { z } from 'zod';
import type { Principal, RequestContext } from '../../common/access';
import { AuditService } from '../../common/audit.service';
import { AppError, conflict, invalid, isUniqueViolation, notFound } from '../../common/errors';
import { decodeOffsetCursor, pageResult } from '../../common/pagination';
import { ScopeService } from '../../common/scope.service';
import { DATABASE, type Database, type Executor } from '../../db/database';
import { todayIst } from '../../common/dates';
import { CONFIG, type AppConfig } from '../../config/config';
import { FieldCipher } from '../auth/crypto';
import { SettingsService } from '../settings/settings.service';
import { ApplicationsService } from '../applications/applications.service';

/** pan and credit_bureau go to a provider (§8.7); `null` means the provider is switched off. */
export const VERIFICATION_PROVIDERS = Symbol('VERIFICATION_PROVIDERS');
export type VerificationProviders = { pan: VerificationProvider | null; credit_bureau: VerificationProvider | null };

const MANUAL = new Set<string>(MANUAL_VERIFICATION_TYPES);
const FULL_AADHAAR = /\b\d{4}[ -]?\d{4}[ -]?\d{4}\b/;

/**
 * Verifications (§8, §27.17). An agent sees status only: never results, remarks or provider data.
 * Provider checks run in the background in this process (one outstanding job per check, enforced
 * by the ux_verification_open index); every call is recorded in the append-only attempts table.
 */
@Injectable()
export class VerificationsService {
  private readonly log = new Logger('Verifications');
  private readonly running = new Set<Promise<void>>();
  private readonly cipher: FieldCipher;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(VERIFICATION_PROVIDERS) private readonly providers: VerificationProviders,
    @Inject(CONFIG) config: AppConfig,
    private readonly scope: ScopeService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly applications: ApplicationsService,
  ) {
    this.cipher = new FieldCipher(config.keys.field);
  }

  /** Tests wait for background checks with this. */
  async drain() {
    while (this.running.size) await Promise.allSettled([...this.running]);
  }

  private isAgent(p: Principal) {
    return this.scope.of(p).kind === 'agent';
  }

  private agentView(v: { id: string; customer_id: string; verification_type: string; status: string }) {
    return { id: v.id, customer_id: v.customer_id, verification_type: v.verification_type, status: v.status };
  }

  async list(principal: Principal, q: z.infer<typeof verificationListQuery>) {
    const page = decodeOffsetCursor(q.cursor, q.limit);
    const scope = this.scope.of(principal);
    let base = this.db.selectFrom('verifications as v').innerJoin('customers as c', 'c.id', 'v.customer_id');
    if (scope.kind === 'agent') base = base.where('v.customer_id', 'in', sql<string>`(SELECT id FROM (${this.scope.customersFull(scope.agentId)}) s)`);
    if (q.status) base = base.where('v.status', '=', q.status);
    if (q.type) base = base.where('v.verification_type', '=', q.type);
    if (q.customer_id) base = base.where('v.customer_id', '=', q.customer_id);
    if (q.branch_id) base = base.where('c.branch_id', '=', q.branch_id);
    if (q.agent_id) {
      base = base.where('v.customer_id', 'in', sql<string>`(SELECT id FROM (${this.scope.customersFull(q.agent_id)}) s)`);
    }
    const total = Number((await base.select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirst())?.n ?? 0);
    const rows = await base
      .select([
        'v.id',
        'v.customer_id',
        'v.verification_type',
        'v.status',
        'v.subject_document_id',
        'v.created_at',
        'v.updated_at',
        'v.reviewed_at',
        'c.full_name as customer_name',
        'c.customer_code',
        sql<boolean>`EXISTS (SELECT 1 FROM verification_attempts a WHERE a.verification_id = v.id AND a.is_mock)`.as('is_mock'),
      ])
      .orderBy(sql`CASE v.status WHEN 'manual_review' THEN 0 WHEN 'failed' THEN 1 WHEN 'processing' THEN 2 ELSE 3 END`)
      .orderBy('v.created_at')
      .orderBy('v.id')
      .limit(page.limit)
      .offset(page.offset)
      .execute();
    // §27.17: agents receive status only.
    return pageResult(scope.kind === 'agent' ? rows.map((r) => this.agentView(r)) : rows, page, total);
  }

  async get(principal: Principal, id: string) {
    const v = await this.db.selectFrom('verifications').selectAll().where('id', '=', id).executeTakeFirst();
    if (!v || (await this.scope.customerAccess(principal, v.customer_id)) !== 'full') throw notFound();
    if (this.isAgent(principal)) return this.agentView(v);
    const customer = await this.db.selectFrom('customers').select(['id', 'customer_code', 'full_name', 'date_of_birth', 'branch_id']).where('id', '=', v.customer_id).executeTakeFirstOrThrow();
    const document = v.subject_document_id
      ? await this.db.selectFrom('customer_documents').select(['id', 'document_type', 'file_id', 'version', 'is_current', 'uploaded_at']).where('id', '=', v.subject_document_id).executeTakeFirst()
      : null;
    const attempts = await this.db
      .selectFrom('verification_attempts as a')
      .innerJoin('users as u', 'u.id', 'a.initiated_by')
      .select(['a.id', 'a.attempt_no', 'a.provider', 'a.is_mock', 'a.provider_reference', 'a.outcome', 'a.name_match_score', 'a.result_summary', 'a.error_code', 'a.started_at', 'a.completed_at', 'u.full_name as initiated_by'])
      .where('a.verification_id', '=', id)
      .orderBy('a.attempt_no')
      .execute();
    const consent = v.consent_id ? await this.db.selectFrom('consent_records').select(['id', 'purpose', 'granted_at', 'withdrawn_at', 'expires_at']).where('id', '=', v.consent_id).executeTakeFirst() : null;
    return { ...v, customer, document, consent, attempts };
  }

  /** The consent purpose each check needs. Voter ID, bank and business document use an unconfirmed DUMMY mapping (decision 2). */
  private async purposeFor(type: VerificationType): Promise<string> {
    const map = await this.settings.get<Record<string, string>>('verification_consent_purposes');
    const purpose = map?.[type];
    if (!purpose) throw new AppError(503, 'setting_unconfirmed', { detail: `No consent purpose is set for ${type} checks` });
    return purpose;
  }

  async start(ctx: RequestContext, b: z.infer<typeof verificationStartRequest>) {
    const principal = ctx.principal!;
    if ((await this.scope.customerAccess(principal, b.customer_id)) !== 'full') throw notFound();
    const purpose = await this.purposeFor(b.verification_type);
    const consent = await this.db.selectFrom('consent_records').select(['id', 'customer_id', 'purpose', 'withdrawn_at', 'expires_at']).where('id', '=', b.consent_id).executeTakeFirst();
    if (!consent || consent.customer_id !== b.customer_id || consent.purpose !== purpose || consent.withdrawn_at || (consent.expires_at && consent.expires_at < new Date())) {
      throw new AppError(422, 'consent_required', {
        detail: `A ${b.verification_type.replace('_', ' ')} check needs this customer's current ${purpose.replace(/_/g, ' ')} consent`,
        errors: [{ field: 'consent_id', message: !consent || consent.customer_id !== b.customer_id ? 'No such consent for this customer' : consent.purpose !== purpose ? `Needs ${purpose} consent, not ${consent.purpose}` : 'This consent is withdrawn or expired' }],
      });
    }
    const manual = MANUAL.has(b.verification_type);
    if (manual) {
      if (!b.subject_document_id) throw invalid('subject_document_id', 'Choose the document to check');
      const doc = await this.db.selectFrom('customer_documents').select(['id', 'customer_id', 'is_current']).where('id', '=', b.subject_document_id).executeTakeFirst();
      if (!doc || doc.customer_id !== b.customer_id) throw invalid('subject_document_id', 'Not a document of this customer');
      if (!doc.is_current) throw invalid('subject_document_id', 'A newer version of this document exists');
    } else if (b.subject_document_id) {
      throw invalid('subject_document_id', 'This check does not use a document');
    }

    if (b.verification_type === 'credit_bureau') {
      const panCheck = await this.db
        .selectFrom('verifications')
        .select(['status'])
        .where('customer_id', '=', b.customer_id)
        .where('verification_type', '=', 'pan')
        .orderBy('created_at', 'desc')
        .executeTakeFirst();
      if (!panCheck) throw new AppError(422, 'validation_failed', { detail: 'Capture the PAN before running a credit bureau check', errors: [{ field: 'customer_id', message: 'PAN capture is required first' }] });
      if (panCheck.status === 'failed') throw new AppError(422, 'validation_failed', { detail: 'PAN and Aadhaar demographics do not match; resolve before a bureau pull', errors: [{ field: 'customer_id', message: 'Resolve PAN–Aadhaar mismatch before a credit bureau pull' }] });
    }
    const provider = manual ? null : this.providers[b.verification_type as 'pan' | 'credit_bureau'];
    if (!manual && !provider) throw new AppError(503, 'provider_not_configured', { detail: `No provider is configured for ${b.verification_type} checks` });

    const v = await this.insertOrRestart(ctx, b, manual);
    if (provider) this.runInBackground(ctx, v.id, provider);
    return this.isAgent(principal) ? this.agentView(v) : v;
  }

  /** One row per customer, check and document: a failed or expired one is started again in place. */
  private async insertOrRestart(ctx: RequestContext, b: z.infer<typeof verificationStartRequest>, manual: boolean) {
    const status = manual ? 'manual_review' : 'processing';
    try {
      return await this.db.transaction().execute(async (trx) => {
        let q = trx.selectFrom('verifications').select(['id', 'status']).where('customer_id', '=', b.customer_id).where('verification_type', '=', b.verification_type);
        q = b.subject_document_id ? q.where('subject_document_id', '=', b.subject_document_id) : q.where('subject_document_id', 'is', null);
        const existing = await q.orderBy('created_at', 'desc').forUpdate().executeTakeFirst();
        if (existing && ['processing', 'manual_review'].includes(existing.status)) throw conflict('already_processing');
        const row =
          existing && ['not_submitted', 'pending', 'failed', 'expired'].includes(existing.status)
            ? await trx
                .updateTable('verifications')
                .set({ status, consent_id: b.consent_id, method: manual ? 'manual' : 'provider_api', reviewed_by: null, reviewed_at: null, review_remarks: null, updated_at: new Date() })
                .where('id', '=', existing.id)
                .returningAll()
                .executeTakeFirstOrThrow()
            : await trx
                .insertInto('verifications')
                .values({ customer_id: b.customer_id, verification_type: b.verification_type, subject_document_id: b.subject_document_id ?? null, consent_id: b.consent_id, status, method: manual ? 'manual' : 'provider_api' })
                .returningAll()
                .executeTakeFirstOrThrow();
        await this.audit.write(ctx, { action: 'verification.start', entityType: 'verification', entityId: row.id, after: { verification_type: b.verification_type, status } }, trx);
        return row;
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw conflict('already_processing');
      throw e;
    }
  }

  async retry(ctx: RequestContext, id: string) {
    const v = await this.db.selectFrom('verifications').selectAll().where('id', '=', id).executeTakeFirst();
    if (!v || (await this.scope.customerAccess(ctx.principal!, v.customer_id)) !== 'full') throw notFound();
    if (v.status !== 'failed' && v.status !== 'expired') throw new AppError(409, 'not_retryable', { detail: `A ${v.status.replace('_', ' ')} check cannot be retried` });
    if (!v.consent_id) throw new AppError(422, 'consent_required');
    return this.start(ctx, { customer_id: v.customer_id, verification_type: v.verification_type as VerificationType, subject_document_id: v.subject_document_id, consent_id: v.consent_id });
  }

  private runInBackground(ctx: RequestContext, verificationId: string, provider: VerificationProvider) {
    const job = this.runProvider(ctx.principal!.userId, verificationId, provider)
      .catch(async (err: unknown) => {
        // No silent failure (rule 8): log it and leave the check as failed with an error attempt.
        this.log.error(`Verification ${verificationId} failed to run: ${err instanceof Error ? err.message : String(err)}`);
        await this.recordAttempt(ctx.principal!.userId, verificationId, provider, new Date(), { outcome: 'error', providerReference: null, nameMatchScore: null, summary: { error: 'runner_error' }, errorCode: 'runner_error' }).catch((e2: unknown) =>
          this.log.error(`Could not record the failure of ${verificationId}: ${String(e2)}`),
        );
      })
      .finally(() => this.running.delete(job));
    this.running.add(job);
  }

  private async runProvider(userId: string, verificationId: string, provider: VerificationProvider) {
    const started = new Date();
    const v = await this.db
      .selectFrom('verifications as v')
      .innerJoin('customers as c', 'c.id', 'v.customer_id')
      .select(['v.verification_type', 'v.customer_id', 'c.full_name', 'c.date_of_birth', 'c.primary_mobile', 'c.gender'])
      .where('v.id', '=', verificationId)
      .executeTakeFirstOrThrow();
    const panRow = await this.db
      .selectFrom('customer_identifiers')
      .select(['value_enc'])
      .where('customer_id', '=', v.customer_id)
      .where('id_type', '=', 'pan')
      .where('superseded_at', 'is', null)
      .executeTakeFirst();
    let pan: string | undefined;
    if (panRow?.value_enc) {
      try { pan = this.cipher.decrypt(panRow.value_enc, `identifier:pan:${v.customer_id}`).toString('utf-8'); }
      catch (e) { this.log.warn(`Could not decrypt PAN for ${v.customer_id}: ${e instanceof Error ? e.message : String(e)}`); }
    }
    const result = await provider.verify({
      check: v.verification_type as 'pan' | 'credit_bureau',
      attemptReference: verificationId,
      fullName: v.full_name,
      dateOfBirth: v.date_of_birth ? String(v.date_of_birth).slice(0, 10) : '',
      ...(pan ? { pan } : {}),
      ...(v.primary_mobile ? { mobile: String(v.primary_mobile) } : {}),
      ...(v.gender ? { gender: String(v.gender) } : {}),
    });
    await this.recordAttempt(userId, verificationId, provider, started, result);
  }

  private async recordAttempt(
    userId: string,
    verificationId: string,
    provider: VerificationProvider,
    started: Date,
    result: { outcome: string; providerReference: string | null; nameMatchScore: number | null; summary: Record<string, unknown>; errorCode: string | null },
  ) {
    const status = result.outcome === 'verified' ? 'verified' : result.outcome === 'manual' ? 'manual_review' : 'failed';
    await this.db.transaction().execute(async (trx) => {
      const v = await trx.selectFrom('verifications').select(['id', 'customer_id', 'verification_type']).where('id', '=', verificationId).forUpdate().executeTakeFirstOrThrow();
      const n = await trx.selectFrom('verification_attempts').select((eb) => eb.fn.max('attempt_no').as('n')).where('verification_id', '=', verificationId).executeTakeFirst();
      await trx
        .insertInto('verification_attempts')
        .values({
          verification_id: verificationId,
          attempt_no: Number(n?.n ?? 0) + 1,
          provider: provider.name,
          is_mock: provider.isMock,
          provider_reference: result.providerReference,
          outcome: result.outcome,
          name_match_score: result.nameMatchScore === null ? null : String(result.nameMatchScore),
          result_summary: JSON.stringify(result.summary),
          error_code: result.errorCode,
          initiated_by: userId,
          started_at: started,
          completed_at: new Date(),
        })
        .execute();
      await trx.updateTable('verifications').set({ status, valid_until: status === 'verified' ? await this.validUntil(trx, v.verification_type) : null, updated_at: new Date() }).where('id', '=', verificationId).execute();
      await this.audit.write(null, { action: 'verification.result', entityType: 'verification', entityId: verificationId, after: { status, outcome: result.outcome, mock: provider.isMock } }, trx);
      if (status === 'verified') await this.applications.refreshVerificationState(trx, [v.customer_id]);
    });
  }

  /**
   * §9 "Expired: was verified; validity has ended [Q-54]". The period per check type is the
   * verification_validity_days setting; a type without a confirmed period never expires.
   */
  private async validUntil(trx: Executor, type: string): Promise<string | null> {
    const days = (await this.settings.get<Record<string, number | null>>('verification_validity_days', trx)) ?? {};
    const n = days[type];
    if (typeof n !== 'number' || !Number.isInteger(n) || n <= 0) return null;
    return new Date(Date.parse(`${todayIst()}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  }

  async review(ctx: RequestContext, id: string, b: z.infer<typeof verificationReviewRequest>) {
    if (FULL_AADHAAR.test(b.remarks)) throw new AppError(422, 'full_aadhaar_refused', { errors: [{ field: 'remarks', message: 'Remove the 12-digit number' }] });
    return this.db.transaction().execute(async (trx) => {
      const v = await trx.selectFrom('verifications').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
      if (!v || (await this.scope.customerAccess(ctx.principal!, v.customer_id, trx)) !== 'full') throw notFound();
      if (v.status !== 'manual_review') throw new AppError(409, 'not_in_review', { detail: `This check is ${v.status.replace('_', ' ')}` });
      const now = new Date();
      const n = await trx.selectFrom('verification_attempts').select((eb) => eb.fn.max('attempt_no').as('n')).where('verification_id', '=', id).executeTakeFirst();
      await trx
        .insertInto('verification_attempts')
        .values({
          verification_id: id,
          attempt_no: Number(n?.n ?? 0) + 1,
          provider: 'manual',
          is_mock: false,
          outcome: 'manual',
          result_summary: JSON.stringify({ decision: b.decision }),
          initiated_by: ctx.principal!.userId,
          started_at: v.updated_at,
          completed_at: now,
        })
        .execute();
      const after = await trx
        .updateTable('verifications')
        .set({ status: b.decision, valid_until: b.decision === 'verified' ? await this.validUntil(trx, v.verification_type) : null, reviewed_by: ctx.principal!.userId, reviewed_at: now, review_remarks: b.remarks, updated_at: now })
        .where('id', '=', id)
        .returningAll()
        .executeTakeFirstOrThrow();
      await this.audit.write(ctx, { action: 'verification.review', entityType: 'verification', entityId: id, before: { status: v.status }, after: { status: b.decision }, reason: b.remarks }, trx);
      await this.applications.refreshVerificationState(trx, [v.customer_id]);
      return after;
    });
  }
}
