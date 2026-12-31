import { Inject, Injectable } from '@nestjs/common';
import type { ConsentPurpose, creditPullRequest } from '@newwin/contracts';
import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import type { Principal, RequestContext } from '../../common/access';
import { AuditService } from '../../common/audit.service';
import { AppError } from '../../common/errors';
import { ScopeService } from '../../common/scope.service';
import { DATABASE, type Database } from '../../db/database';
import { SettingsService } from '../settings/settings.service';

const BUREAUS = ['cibil', 'experian', 'equifax'] as const;
type Bureau = (typeof BUREAUS)[number];

/** Who the report is about: a registered customer, or a walk-in who is not one yet (decision 0022). */
export type CreditSubject = { kind: 'customer' | 'walk_in'; id: string };
export interface CreditPerson { full_name: string; date_of_birth: string; primary_mobile: string | null; gender: string | null; pan: string }

/**
 * Credit reports (§8.8). A pull needs the person's credit-bureau consent on record. An admin sees the
 * score; a field agent sees only that the check was done.
 */
@Injectable()
export class CreditBureauService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
    private readonly scope: ScopeService,
  ) {}

  private async provider(): Promise<{ bureau: Bureau; baseUrl: string; apiKey: string }> {
    const off = (detail: string) => new AppError(503, 'provider_not_configured', { detail });
    const enabled = await this.settings.getOrNull<boolean>('integration_credit_bureau_enabled');
    const name = (await this.settings.getOrNull<string>('integration_credit_bureau_provider')) ?? 'none';
    if (!enabled || name === 'none') throw off('The credit score check is switched off. An admin can turn it on under Settings → Integrations.');
    const bureau = BUREAUS.find((b) => name === `surepass_${b}`);
    if (!bureau) throw off(`The credit score provider "${name}" is not supported. Choose one under Settings → Integrations.`);
    const apiKey = await this.settings.getOrNull<string>('integration_credit_bureau_api_key');
    if (!apiKey) throw off('The credit score provider has no API key. An admin can add it under Settings → Integrations.');
    const baseUrl = await this.settings.getOrNull<string>('integration_credit_bureau_base_url');
    if (!baseUrl) throw off('The credit score provider has no web address. An admin can add it under Settings → Integrations.');
    // The key and the PAN go to this address. Plain http is allowed only to this computer (tests).
    if (!baseUrl.startsWith('https://') && !/^http:\/\/127\.0\.0\.1[:/]/.test(baseUrl)) throw off('The credit score provider’s web address must start with https://');
    return { bureau, baseUrl, apiKey };
  }

  /** Whether a pull can be made now, for the screen's button. Never says why to someone who cannot change it. */
  async available(): Promise<boolean> {
    try {
      await this.provider();
      return true;
    } catch (err) {
      if (err instanceof AppError && (err.code === 'provider_not_configured' || err.code === 'setting_unconfirmed')) return false;
      throw err;
    }
  }

  async hasConsent(s: CreditSubject): Promise<boolean> {
    const row = await this.db
      .selectFrom('consent_records')
      .select('id')
      .where(s.kind === 'customer' ? 'customer_id' : 'walk_in_id', '=', s.id)
      .where('purpose', '=', 'credit_bureau')
      .where('withdrawn_at', 'is', null)
      .where((eb) => eb.or([eb('expires_at', 'is', null), eb('expires_at', '>', new Date())]))
      .executeTakeFirst();
    return Boolean(row);
  }

  private async recordConsent(ctx: RequestContext, s: CreditSubject, c: NonNullable<z.infer<typeof creditPullRequest>['consent']>) {
    const versions = await this.settings.get<Record<ConsentPurpose, string>>('consent_notice_versions');
    if (versions.credit_bureau !== c.notice_version) {
      throw new AppError(422, 'notice_outdated', { errors: [{ field: 'consent.notice_version', message: `The current notice is ${versions.credit_bureau ?? 'not set'}` }] });
    }
    await this.db.transaction().execute(async (trx) => {
      const row = await trx
        .insertInto('consent_records')
        .values({
          ...(s.kind === 'customer' ? { customer_id: s.id } : { walk_in_id: s.id }),
          purpose: 'credit_bureau',
          notice_version: c.notice_version,
          language: c.language,
          method: 'in_app',
          captured_by: ctx.principal!.userId,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await this.audit.write(ctx, { action: 'consent.grant', entityType: s.kind, entityId: s.id, after: { purpose: 'credit_bureau', consent_id: row.id, notice_version: c.notice_version } }, trx);
    });
  }

  /** Each call reaches the provider and is paid for. The caller has checked the scope and the PAN. */
  async pull(ctx: RequestContext, s: CreditSubject, person: CreditPerson, consent: z.infer<typeof creditPullRequest>['consent']) {
    const cfg = await this.provider();
    if (!(await this.hasConsent(s))) {
      if (!consent) throw new AppError(422, 'consent_required', { detail: 'Ask the person to agree to the credit check and tick the box first' });
      await this.recordConsent(ctx, s, consent);
    }
    const reference = randomUUID();
    const { SurepassCreditBureauProvider } = await import('@newwin/integrations');
    const provider = new SurepassCreditBureauProvider(cfg);
    const started = new Date();
    const result = await provider.verify({
      check: 'credit_bureau',
      attemptReference: reference,
      fullName: person.full_name,
      dateOfBirth: person.date_of_birth,
      pan: person.pan,
      ...(person.primary_mobile ? { mobile: person.primary_mobile } : {}),
      ...(person.gender ? { gender: person.gender } : {}),
    });
    const failed = result.outcome === 'error';
    await this.db
      .insertInto('integration_logs')
      .values({
        provider: provider.name,
        operation: `credit_report_${cfg.bureau}`,
        direction: 'outbound',
        request_id: reference,
        latency_ms: Date.now() - started.getTime(),
        outcome: result.errorCode === 'timeout' ? 'timeout' : failed ? 'failure' : 'success',
        error_code: result.errorCode,
      })
      .execute();
    const validDays = (await this.settings.getOrNull<Record<string, number | null>>('verification_validity_days'))?.credit_bureau ?? 90;
    const expires = new Date(started.getTime() + Math.max(1, validDays) * 86_400_000);
    if (result.credit) {
      await this.db
        .insertInto('credit_reports')
        .values({
          ...(s.kind === 'customer' ? { customer_id: s.id } : { walk_in_id: s.id }),
          verification_attempt_id: null,
          bureau: cfg.bureau,
          report_reference: result.credit.reference,
          score: result.credit.score,
          score_note: result.credit.scoreNote,
          active_loan_count: result.credit.activeLoanCount,
          is_mock: provider.isMock,
          pulled_at: started,
          expires_at: expires,
        })
        .execute();
    }
    // The score itself stays out of the audit log: it is restricted data with its own table.
    await this.audit.write(ctx, {
      action: `${s.kind}.credit_pull`,
      entityType: s.kind,
      entityId: s.id,
      after: { provider: provider.name, bureau: cfg.bureau, outcome: result.outcome, error_code: result.errorCode, score_received: typeof result.credit?.score === 'number', attempt_reference: reference },
    });
    const message = failed ? String((result.summary as { error?: string; provider_message?: string }).provider_message ?? (result.summary as { error?: string }).error ?? '') : null;
    return { outcome: result.outcome, error_code: result.errorCode, provider_message: message || null, report: await this.latest(ctx.principal!, s) };
  }

  /** The latest report. Without the right to open credit reports, only its date is shown, never the score (§8.8). */
  async latest(principal: Principal, s: CreditSubject) {
    const row = await this.db
      .selectFrom('credit_reports')
      .select(['id', 'bureau', 'report_reference', 'score', 'score_note', 'active_loan_count', 'is_mock', 'pulled_at', 'expires_at'])
      .where(s.kind === 'customer' ? 'customer_id' : 'walk_in_id', '=', s.id)
      .orderBy('pulled_at', 'desc')
      .executeTakeFirst();
    if (!row) return null;
    if (!principal.permissions.has('credit_report.view')) return { id: row.id, bureau: row.bureau, is_mock: row.is_mock, pulled_at: row.pulled_at, expires_at: row.expires_at, restricted: true as const };
    return { ...row, restricted: false as const };
  }

  async overview(principal: Principal, s: CreditSubject) {
    return { available: await this.available(), consent: await this.hasConsent(s), report: await this.latest(principal, s) };
  }
}
