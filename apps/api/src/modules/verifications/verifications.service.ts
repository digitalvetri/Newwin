import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { MANUAL_VERIFICATION_TYPES, type VerificationType, type verificationListQuery, type verificationReviewRequest, type verificationStartRequest } from '@newwin/contracts';
import { MOCK_SCENARIOS, MockVerificationProvider, type MockScenario, type ProviderCheck, type VerificationProvider } from '@newwin/integrations';
import { sql } from 'kysely';
import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import type { Principal, RequestContext } from '../../common/access';
import { AuditService } from '../../common/audit.service';
import { todayIst } from '../../common/dates';
import { AppError, conflict, invalid, isUniqueViolation, notFound } from '../../common/errors';
import { decodeOffsetCursor, pageResult } from '../../common/pagination';
import { ScopeService } from '../../common/scope.service';
import { CONFIG, type AppConfig } from '../../config/config';
import { DATABASE, type Database, type Executor } from '../../db/database';
import { ApplicationsService } from '../applications/applications.service';
import { isMockResult, maskedLast4, refusesMock, savedAadhaar, shownAs } from './shown';
import { countAadhaarLike } from '../files/aadhaar-check';
import { SettingsService } from '../settings/settings.service';

const RETRY_EVERY_MS = 30_000;
/** A provider check still `processing` this long after its last change was lost (process stopped); it is run again. */
const STUCK_AFTER_MS = 120_000;

/** Statuses with a check running or waiting for a person (the open checks of ux_verification_open). */
const OPEN = ['processing', 'manual_review'] as const;
/** A new start reuses the existing row in these statuses (§8.1: Failed → Processing, Expired → Pending → new check). */
const RESTARTABLE = ['not_submitted', 'pending', 'failed', 'expired'] as const;
const isManual = (t: string) => (MANUAL_VERIFICATION_TYPES as readonly string[]).includes(t);

interface Job {
  verificationId: string;
  initiatedBy: string;
}

/**
 * §8 and §27.17: checks on registered customers. Walk-in checks live in the same tables with
 * customer_id NULL (migration 0010) and belong to the walk-ins module: every query here excludes
 * them. Provider checks (PAN) are answered 202 and run after commit by this process, like the
 * document renders in DocumentsService; checks an admin decides by looking at the document go
 * straight to manual review. Credit reports are pulled from the customer profile (migration 0009).
 */
@Injectable()
export class VerificationsService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Verifications');
  private readonly running = new Set<Promise<void>>();
  private readonly inFlight = new Set<string>();
  private timer: NodeJS.Timeout | null = null;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly scope: ScopeService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly applications: ApplicationsService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  onModuleInit() {
    if (this.config.env === 'test') return; // tests call drain() themselves
    this.timer = setInterval(() => void this.resumeStuck().catch((e) => this.log.error(`resume loop failed: ${(e as Error).message}`)), RETRY_EVERY_MS);
    this.timer.unref();
  }

  /** What has been started is finished before the database closes. */
  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    await this.drain();
  }

  /** Tests wait for background checks with this. */
  async drain() {
    while (this.running.size) await Promise.allSettled([...this.running]);
  }

  // ---------- Read ----------

  async list(principal: Principal, q: z.infer<typeof verificationListQuery>) {
    const page = decodeOffsetCursor(q.cursor, q.limit);
    const scope = this.scope.of(principal);
    let base = this.db.selectFrom('verifications as v').innerJoin('customers as c', 'c.id', 'v.customer_id').where('v.customer_id', 'is not', null);
    if (!scope.all) base = base.where('v.customer_id', 'in', sql<string>`(SELECT id FROM (${this.scope.customersFull(scope)}) s)`);
    if (q.customer_id) base = base.where('v.customer_id', '=', q.customer_id);
    if (q.status) base = base.where('v.status', '=', q.status);
    if (q.type) base = base.where('v.verification_type', '=', q.type);
    if (q.branch_id) base = base.where('c.branch_id', '=', q.branch_id);
    if (q.agent_id) base = base.where('v.customer_id', 'in', sql<string>`(SELECT id FROM (${this.scope.customersFull(q.agent_id)}) s)`);
    const total = Number((await base.select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirst())?.n ?? 0);
    const ordered = base.orderBy('v.created_at', 'desc').orderBy('v.id').limit(page.limit).offset(page.offset);
    if (scope.agentId) {
      // §8.8, §27.17: an agent sees the status of a check and nothing else.
      const rows = await ordered.select(['v.id', 'v.customer_id', 'v.verification_type', 'v.status']).execute();
      return pageResult(rows.map((r) => ({ id: r.id, customer_id: r.customer_id!, verification_type: r.verification_type, status: r.status })), page, total);
    }
    const rows = await ordered
      .select([
        'v.reviewed_by',
        'v.id',
        'v.customer_id',
        'v.verification_type',
        'v.status',
        'v.method',
        'v.valid_until',
        'v.created_at',
        'v.updated_at',
        'c.full_name as customer_name',
        'c.customer_code',
        isMockResult('v.id').as('is_mock'),
      ])
      .execute();
    return pageResult(rows.map(({ reviewed_by, ...r }) => ({ ...r, shown: shownAs({ status: r.status, reviewed_by, is_mock: r.is_mock }) })), page, total);
  }

  async get(principal: Principal, id: string) {
    const v = await this.visible(principal, id);
    if (this.scope.of(principal).agentId) return { id: v.id, customer_id: v.customer_id, verification_type: v.verification_type, status: v.status };
    const row = await this.db
      .selectFrom('verifications as v')
      .innerJoin('customers as c', 'c.id', 'v.customer_id')
      .leftJoin('users as r', 'r.id', 'v.reviewed_by')
      .select([
        'v.id',
        'v.customer_id',
        'v.verification_type',
        'v.status',
        'v.method',
        'v.valid_until',
        'v.subject_document_id',
        'v.consent_id',
        'v.review_remarks',
        'v.reviewed_at',
        'r.full_name as reviewed_by',
        savedAadhaar.as('aadhaar_masked'),
        'v.created_at',
        'v.updated_at',
        'c.customer_code',
        'c.full_name',
        'c.date_of_birth',
      ])
      .where('v.id', '=', id)
      .executeTakeFirstOrThrow();
    const document = row.subject_document_id
      ? ((await this.db.selectFrom('customer_documents').select(['id', 'document_type', 'file_id', 'version', 'is_current']).where('id', '=', row.subject_document_id).executeTakeFirst()) ?? null)
      : null;
    const consent = row.consent_id ? ((await this.db.selectFrom('consent_records').select(['id', 'purpose', 'granted_at', 'withdrawn_at']).where('id', '=', row.consent_id).executeTakeFirst()) ?? null) : null;
    const attempts = await this.db
      .selectFrom('verification_attempts as a')
      .innerJoin('users as u', 'u.id', 'a.initiated_by')
      .select(['a.id', 'a.attempt_no', 'a.provider', 'a.is_mock', 'a.provider_reference', 'a.outcome', 'a.name_match_score', 'a.result_summary', 'a.error_code', 'a.started_at', 'a.completed_at', 'u.full_name as initiated_by', sql<boolean>`a.initiated_by = ${principal.userId}`.as('by_me')])
      .where('a.verification_id', '=', id)
      .orderBy('a.attempt_no')
      .execute();
    return {
      id: row.id,
      customer_id: row.customer_id,
      verification_type: row.verification_type,
      status: row.status,
      shown: shownAs(v),
      aadhaar_masked: row.aadhaar_masked,
      method: row.method,
      valid_until: row.valid_until,
      review_remarks: row.review_remarks,
      reviewed_at: row.reviewed_at,
      reviewed_by: row.reviewed_by,
      created_at: row.created_at,
      updated_at: row.updated_at,
      customer: { customer_code: row.customer_code, full_name: row.full_name, date_of_birth: row.date_of_birth },
      document,
      consent,
      attempts,
    };
  }

  // ---------- Start, retry, review ----------

  /** POST /verifications (§27.17): 202; a provider check runs after commit, a manual one waits for an admin. */
  async start(ctx: RequestContext, b: z.infer<typeof verificationStartRequest>) {
    const principal = ctx.principal!;
    if ((await this.scope.customerAccess(principal, b.customer_id)) !== 'full') throw notFound();
    const type = b.verification_type;
    if (type === 'credit_bureau') {
      // Migration 0009: credit reports are pulled from the customer profile, not started as a check here.
      throw invalid('verification_type', 'Pull a credit report from the customer profile');
    }
    const manual = isManual(type);
    if (!manual) this.provider(type);
    await this.assertConsent(b.consent_id, b.customer_id, type);
    const subject = b.subject_document_id ?? null;
    if (subject) {
      const doc = await this.db.selectFrom('customer_documents').select('id').where('id', '=', subject).where('customer_id', '=', b.customer_id).executeTakeFirst();
      if (!doc) throw invalid('subject_document_id', 'Choose one of this customer’s documents');
    }
    const status = manual ? 'manual_review' : 'processing';
    const method = manual ? 'manual' : 'provider_api';

    let id: string;
    try {
      id = await this.db.transaction().execute(async (trx) => {
        await trx.selectFrom('customers').select('id').where('id', '=', b.customer_id).forUpdate().executeTakeFirstOrThrow();
        let existing = trx
          .selectFrom('verifications')
          .select(['id', 'status', isMockResult('verifications.id').as('is_mock')])
          .where('customer_id', '=', b.customer_id)
          .where('verification_type', '=', type)
          .orderBy('created_at', 'desc')
          .forUpdate();
        existing = subject ? existing.where('subject_document_id', '=', subject) : existing.where('subject_document_id', 'is', null);
        const rows = await existing.execute();
        if (rows.some((r) => (OPEN as readonly string[]).includes(r.status))) throw conflict('already_processing');
        // R-04: a MOCK result does not count in production, so the real check may be started over it.
        const notReal = (r: { status: string; is_mock: boolean }) => refusesMock(this.config) && r.is_mock && r.status === 'verified';
        if (rows.some((r) => r.status === 'verified' && !notReal(r))) throw conflict('already_verified');
        const again = rows.find((r) => (RESTARTABLE as readonly string[]).includes(r.status) || notReal(r));
        const now = new Date();
        let vid: string;
        if (again) {
          await trx
            .updateTable('verifications')
            .set({ status, method, consent_id: b.consent_id, valid_until: null, reviewed_by: null, reviewed_at: null, review_remarks: null, updated_at: now })
            .where('id', '=', again.id)
            .execute();
          vid = again.id;
        } else {
          vid = (
            await trx
              .insertInto('verifications')
              .values({ customer_id: b.customer_id, verification_type: type, subject_document_id: subject, consent_id: b.consent_id, status, method })
              .returning('id')
              .executeTakeFirstOrThrow()
          ).id;
        }
        await this.audit.write(ctx, { action: 'verification.start', entityType: 'verification', entityId: vid, before: again ? { status: again.status } : undefined, after: { customer_id: b.customer_id, verification_type: type, status, subject_document_id: subject } }, trx);
        return vid;
      });
    } catch (e) {
      throw this.mapDbError(e);
    }
    if (!manual) this.run([{ verificationId: id, initiatedBy: principal.userId }]);
    return { id, status };
  }

  /** POST /verifications/{id}/retry: only a failed or expired check, with its consent still valid. */
  async retry(ctx: RequestContext, id: string) {
    const principal = ctx.principal!;
    const v = await this.visible(principal, id);
    if (v.status !== 'failed' && v.status !== 'expired') throw conflict('not_retryable');
    const manual = isManual(v.verification_type);
    if (!manual) this.provider(v.verification_type);
    if (!v.consent_id) throw new AppError(422, 'consent_required');
    await this.assertConsent(v.consent_id, v.customer_id, v.verification_type);
    const status = manual ? 'manual_review' : 'processing';
    let attemptNo: number;
    try {
      attemptNo = await this.db.transaction().execute(async (trx) => {
        const locked = await trx.selectFrom('verifications').select('status').where('id', '=', id).forUpdate().executeTakeFirstOrThrow();
        if (locked.status !== 'failed' && locked.status !== 'expired') throw conflict('not_retryable');
        await trx.updateTable('verifications').set({ status, valid_until: null, reviewed_by: null, reviewed_at: null, review_remarks: null, updated_at: new Date() }).where('id', '=', id).execute();
        await this.audit.write(ctx, { action: 'verification.retry', entityType: 'verification', entityId: id, before: { status: locked.status }, after: { status } }, trx);
        return (await this.lastAttempt(trx, id)) + 1;
      });
    } catch (e) {
      throw this.mapDbError(e);
    }
    if (!manual) this.run([{ verificationId: id, initiatedBy: principal.userId }]);
    return { id, status, attempt_no: attemptNo };
  }

  /** POST /verifications/{id}/review: an admin decides a manual review with remarks (§8.1). */
  async review(ctx: RequestContext, id: string, b: z.infer<typeof verificationReviewRequest>) {
    const principal = ctx.principal!;
    // Remarks are stored and audited: a full Aadhaar number must never get in (rule 5).
    if (countAadhaarLike(b.remarks) > 0) throw new AppError(422, 'full_aadhaar_refused', { errors: [{ field: 'remarks', message: 'Do not type the Aadhaar number in the remarks' }] });
    if (!b.remarks.trim()) throw invalid('remarks', 'Give the reason for the decision');
    const v = await this.visible(principal, id);
    const validUntil = b.decision === 'verified' ? await this.validUntil(v.verification_type) : null;
    return this.db.transaction().execute(async (trx) => {
      const locked = await trx.selectFrom('verifications').select(['status', 'customer_id']).where('id', '=', id).forUpdate().executeTakeFirstOrThrow();
      if (locked.status !== 'manual_review') throw conflict('not_in_review');
      const started = await trx.selectFrom('verification_attempts').select('initiated_by').where('verification_id', '=', id).orderBy('attempt_no', 'desc').limit(1).executeTakeFirst();
      if (started?.initiated_by === principal.userId) throw new AppError(403, 'same_person', { detail: 'You started this check, so somebody else must decide it' });
      if (v.verification_type === 'aadhaar' && b.decision === 'verified') await this.saveLast4(trx, locked.customer_id!, b.aadhaar_last4);
      const now = new Date();
      await trx
        .updateTable('verifications')
        .set({ status: b.decision, valid_until: validUntil, reviewed_by: principal.userId, reviewed_at: now, review_remarks: b.remarks, updated_at: now })
        .where('id', '=', id)
        .execute();
      // Rule 2: the decision is an attempt of its own; earlier attempts are never edited.
      await trx
        .insertInto('verification_attempts')
        .values({
          verification_id: id,
          attempt_no: (await this.lastAttempt(trx, id)) + 1,
          provider: 'manual',
          is_mock: false,
          outcome: 'manual',
          result_summary: JSON.stringify({ decision: b.decision }),
          initiated_by: principal.userId,
          started_at: now,
          completed_at: now,
        })
        .execute();
      await this.audit.write(ctx, { action: 'verification.review', entityType: 'verification', entityId: id, before: { status: locked.status }, after: { status: b.decision, valid_until: validUntil, last4_typed: Boolean(b.aadhaar_last4) }, reason: b.remarks }, trx);
      await this.applications.refreshVerificationState(trx, [locked.customer_id!]);
      return { id, status: b.decision };
    });
  }

  // ---------- Provider runs ----------

  /**
   * Provider checks left `processing` by a stopped process are run again, so none is stuck
   * silently (rule 8). The attempt is credited to whoever last started or retried the check.
   */
  async resumeStuck(olderThanMs = STUCK_AFTER_MS): Promise<number> {
    const rows = await this.db
      .selectFrom('verifications as v')
      .select([
        'v.id',
        sql<string | null>`(SELECT l.actor_id FROM audit_logs l WHERE l.entity_type = 'verification' AND l.entity_id = v.id AND l.action IN ('verification.start','verification.retry') AND l.actor_id IS NOT NULL ORDER BY l.id DESC LIMIT 1)`.as('actor'),
      ])
      .where('v.status', '=', 'processing')
      .where('v.customer_id', 'is not', null)
      .where('v.updated_at', '<', new Date(Date.now() - olderThanMs))
      .orderBy('v.updated_at')
      .limit(20)
      .execute();
    const jobs: Job[] = [];
    for (const r of rows) {
      if (this.inFlight.has(r.id)) continue;
      if (!r.actor) {
        this.log.error(`verification ${r.id} is processing but nobody started it in the audit log; left for an admin`);
        continue;
      }
      jobs.push({ verificationId: r.id, initiatedBy: r.actor });
    }
    this.run(jobs);
    return jobs.length;
  }

  /** Call only after the starting transaction has committed. */
  private run(jobs: Job[]) {
    for (const job of jobs) {
      if (this.inFlight.has(job.verificationId)) continue;
      this.inFlight.add(job.verificationId);
      const p = this.check(job)
        .catch((e) => this.log.error(`verification ${job.verificationId} could not be run: ${(e as Error).message}; it stays processing and is tried again`))
        .finally(() => {
          this.running.delete(p);
          this.inFlight.delete(job.verificationId);
        });
      this.running.add(p);
    }
  }

  private async check(job: Job): Promise<void> {
    const v = await this.db
      .selectFrom('verifications as v')
      .innerJoin('customers as c', 'c.id', 'v.customer_id')
      .select(['v.id', 'v.status', 'v.verification_type', 'v.customer_id', 'c.full_name', 'c.date_of_birth', 'c.gender'])
      .where('v.id', '=', job.verificationId)
      .executeTakeFirst();
    if (!v || v.status !== 'processing') return;
    const provider = this.provider(v.verification_type);
    const started = new Date();
    // No identity number is sent: the only adapter is the labelled mock, which needs none. A real
    // PAN adapter (Q-49) will read the encrypted PAN here.
    const result = await provider.verify({
      check: v.verification_type as ProviderCheck,
      attemptReference: randomUUID(),
      fullName: v.full_name,
      dateOfBirth: String(v.date_of_birth).slice(0, 10),
      ...(v.gender ? { gender: String(v.gender) } : {}),
    });
    const status = result.outcome === 'verified' ? 'verified' : result.outcome === 'manual' ? 'manual_review' : 'failed';
    const validUntil = status === 'verified' ? await this.validUntil(v.verification_type) : null;
    await this.db.transaction().execute(async (trx) => {
      const locked = await trx.selectFrom('verifications').select('status').where('id', '=', v.id).forUpdate().executeTakeFirstOrThrow();
      if (locked.status !== 'processing') {
        // Changed meanwhile (for example its document was replaced): the provider answer is not applied.
        this.log.warn(`verification ${v.id} is ${locked.status}; provider result ${result.outcome} not applied`);
        return;
      }
      const now = new Date();
      await trx
        .insertInto('verification_attempts')
        .values({
          verification_id: v.id,
          attempt_no: (await this.lastAttempt(trx, v.id)) + 1,
          provider: provider.name,
          is_mock: provider.isMock,
          provider_reference: result.providerReference,
          outcome: result.outcome,
          name_match_score: result.nameMatchScore === null ? null : String(result.nameMatchScore),
          result_summary: JSON.stringify(result.summary),
          error_code: result.errorCode,
          initiated_by: job.initiatedBy,
          started_at: started,
          completed_at: now,
        })
        .execute();
      await trx.updateTable('verifications').set({ status, valid_until: validUntil, updated_at: now }).where('id', '=', v.id).execute();
      await this.audit.write(null, { action: 'verification.result', entityType: 'verification', entityId: v.id, before: { status: 'processing' }, after: { status, outcome: result.outcome, provider: provider.name, is_mock: provider.isMock, error_code: result.errorCode } }, trx);
      await this.applications.refreshVerificationState(trx, [v.customer_id!]);
    });
  }

  /**
   * The configured provider for a provider-backed check (§8.7). Only the labelled mock and "off"
   * exist; production refuses to start with a mock (startup-checks), and this refuses again.
   */
  private provider(type: string): VerificationProvider {
    if (type !== 'pan') throw new AppError(503, 'provider_not_configured', { detail: `No provider handles ${type} checks` });
    const mode = this.config.providers.pan;
    if (mode !== 'mock') throw new AppError(503, 'provider_not_configured');
    if (this.config.env === 'production') throw new Error('Refusing to run the mock PAN provider in production');
    return new MockVerificationProvider('mock-pan', (input) => mockScenario(input.fullName));
  }

  // ---------- Helpers ----------

  /** A card is accepted by hand only with its last four digits saved (A6 "Aadhaar first"). */
  private async saveLast4(trx: Executor, customerId: string, last4: string | undefined) {
    const saved = await trx.selectFrom('customer_identifiers').select(['id', 'masked_value']).where('customer_id', '=', customerId).where('id_type', '=', 'aadhaar').where('superseded_at', 'is', null).executeTakeFirst();
    if (!last4 && !saved) throw invalid('aadhaar_last4', 'Type the last four digits you see on the card');
    if (!last4 || saved?.masked_value === maskedLast4(last4)) return;
    if (saved) await trx.updateTable('customer_identifiers').set({ superseded_at: new Date() }).where('id', '=', saved.id).execute();
    await trx.insertInto('customer_identifiers').values({ customer_id: customerId, id_type: 'aadhaar', masked_value: maskedLast4(last4) }).execute();
  }

  /** The check, if this person may see it; walk-in rows and anything outside scope are 404. */
  private async visible(principal: Principal, id: string) {
    const v = await this.db
      .selectFrom('verifications')
      .select(['id', 'customer_id', 'verification_type', 'status', 'consent_id', 'reviewed_by', isMockResult('verifications.id').as('is_mock')])
      .where('id', '=', id)
      .where('customer_id', 'is not', null)
      .executeTakeFirst();
    if (!v || !v.customer_id) throw notFound();
    if ((await this.scope.customerAccess(principal, v.customer_id)) !== 'full') throw notFound();
    return { ...v, customer_id: v.customer_id };
  }

  /** §8.1 rule 1: a consent of this customer, for this check's purpose, not withdrawn or expired. */
  private async assertConsent(consentId: string, customerId: string, type: VerificationType | string) {
    const purposes = await this.settings.get<Record<string, string>>('verification_consent_purposes');
    const purpose = purposes[type];
    if (!purpose) throw new AppError(422, 'consent_required', { detail: `No consent purpose is set for ${type} checks` });
    const c = await this.db.selectFrom('consent_records').select(['customer_id', 'purpose', 'withdrawn_at', 'expires_at']).where('id', '=', consentId).executeTakeFirst();
    const why = !c
      ? 'No such consent'
      : c.customer_id !== customerId
        ? 'This consent belongs to another person'
        : c.purpose !== purpose
          ? `A ${type.replace(/_/g, ' ')} check needs ${purpose.replace(/_/g, ' ')} consent`
          : c.withdrawn_at
            ? 'This consent was withdrawn'
            : c.expires_at && new Date(c.expires_at) <= new Date()
              ? 'This consent has expired'
              : null;
    if (why) throw new AppError(422, 'consent_required', { errors: [{ field: 'consent_id', message: why }] });
  }

  /** valid_until from the unconfirmed Q-54 setting; no value means the check does not expire. */
  private async validUntil(type: string): Promise<string | null> {
    const days = (await this.settings.getOrNull<Record<string, number | null>>('verification_validity_days'))?.[type];
    if (days === undefined || days === null) return null;
    const d = new Date(`${todayIst()}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + Number(days));
    return d.toISOString().slice(0, 10);
  }

  private async lastAttempt(trx: Executor, id: string): Promise<number> {
    const r = await trx.selectFrom('verification_attempts').select((eb) => eb.fn.max('attempt_no').as('n')).where('verification_id', '=', id).executeTakeFirst();
    return Number(r?.n ?? 0);
  }

  /** The database guards consent and one open check too; its refusals are reported, not hidden. */
  private mapDbError(e: unknown): unknown {
    if (isUniqueViolation(e, 'ux_verification_open')) return conflict('already_processing');
    const pg = e as { code?: string; message?: string };
    if (pg?.code === '23514' && /consent/.test(pg.message ?? '')) return new AppError(422, 'consent_required', { detail: pg.message });
    return e;
  }
}

/** DUMMY customers named "… mock:<scenario> …" drive the labelled mock (§8.7); everyone else matches. */
export function mockScenario(fullName: string): MockScenario {
  const m = /mock:([a-z_]+)/.exec(fullName);
  return m && (MOCK_SCENARIOS as readonly string[]).includes(m[1]!) ? (m[1] as MockScenario) : 'match';
}
