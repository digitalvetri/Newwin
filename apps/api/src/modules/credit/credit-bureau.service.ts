import { Inject, Injectable } from '@nestjs/common';
import { CREDIT_REPORT_FREE_DAYS, isMoneyAboveZero, type ConsentPurpose, type creditPullRequest } from '@newwin/contracts';
import { sql } from 'kysely';
import type { z } from 'zod';
import type { Principal, RequestContext } from '../../common/access';
import { AuditService } from '../../common/audit.service';
import { todayIst } from '../../common/dates';
import { AppError, isUniqueViolation } from '../../common/errors';
import { CONFIG, type AppConfig } from '../../config/config';
import { ScopeService } from '../../common/scope.service';
import { DATABASE, type Database } from '../../db/database';
import { addAutomaticExpense } from '../expenses/expenses.queries';
import { columnOf, keyOf, type Subject } from '../people/subject';
import { SettingsService, UnconfirmedSettingError } from '../settings/settings.service';

const BUREAUS = ['cibil', 'experian', 'equifax'] as const;
type Bureau = (typeof BUREAUS)[number];

export type CreditSubject = Subject;
type Provider = { mock: true } | { mock: false; bureau: Bureau; baseUrl: string; apiKey: string };
export interface CreditPerson { full_name: string; date_of_birth: string; primary_mobile: string | null; gender: string | null; pan: string }

/**
 * Credit reports (§8.8, C-05). A pull needs the person's credit-bureau consent on record, costs money
 * and is written down before the call, so one press pays once. The Admin and the managers see the
 * score; anybody else sees only that the check was done.
 */
@Injectable()
export class CreditBureauService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
    private readonly scope: ScopeService,
  ) {}

  private async provider(): Promise<Provider> {
    const off = (detail: string) => new AppError(503, 'provider_not_configured', { detail });
    const enabled = await this.settings.getOrNull<boolean>('integration_credit_bureau_enabled');
    const name = (await this.settings.getOrNull<string>('integration_credit_bureau_provider')) ?? 'none';
    if (!enabled || name === 'none') throw off('The credit score check is switched off. An admin can turn it on under Settings → Integrations.');
    if (name === 'mock') {
      if (this.config.env === 'production') throw off('The MOCK credit check does not run on the live site. Choose the real provider under Settings → Integrations.');
      return { mock: true };
    }
    if (name === 'crif_highmark') throw off('CRIF High Mark is chosen, but its connection is not built yet: CRIF must first give New Win its technical papers and a test account.');
    const bureau = BUREAUS.find((b) => name === `surepass_${b}`);
    if (!bureau) throw off(`The credit score provider "${name}" is not supported. Choose one under Settings → Integrations.`);
    const apiKey = await this.settings.getOrNull<string>('integration_credit_bureau_api_key');
    if (!apiKey) throw off('The credit score provider has no API key. An admin can add it under Settings → Integrations.');
    const baseUrl = await this.settings.getOrNull<string>('integration_credit_bureau_base_url');
    if (!baseUrl) throw off('The credit score provider has no web address. An admin can add it under Settings → Integrations.');
    // The key and the PAN go to this address. Plain http is allowed only to this computer (tests).
    if (!baseUrl.startsWith('https://') && !/^http:\/\/127\.0\.0\.1[:/]/.test(baseUrl)) throw off('The credit score provider’s web address must start with https://');
    return { mock: false, bureau, baseUrl, apiKey };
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
      .where(columnOf(s), '=', s.id)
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
          ...keyOf(s),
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

  /** What the Admin entered for one check, or null while the live site has no confirmed price. */
  private async price(): Promise<string | null> {
    try {
      return await this.settings.getOrNull<string>('integration_credit_bureau_price');
    } catch (err) {
      if (err instanceof UnconfirmedSettingError) return null;
      throw err;
    }
  }

  /**
   * One press, one paid call (C-05). The caller has checked the scope. The row in paid_checks is
   * written before the call: the same press again, a second screen or a retry meets it and pays nothing.
   */
  async pull(ctx: RequestContext, s: CreditSubject, person: CreditPerson, b: z.infer<typeof creditPullRequest>) {
    const again = await this.db.selectFrom('paid_checks').select(['id', 'customer_id', 'walk_in_id', 'status', 'charged', 'message']).where('request_key', '=', b.request_key).executeTakeFirst();
    if (again) {
      if ((s.kind === 'customer' ? again.customer_id : again.walk_in_id) !== s.id) throw new AppError(409, 'idempotency_mismatch');
      if (again.status === 'started') throw new AppError(409, 'check_running');
      return { bought: false, failed: again.status === 'failed', charged: again.charged, message: again.message, report: await this.latest(ctx.principal!, s) };
    }
    if (!b.buy_new && (await this.recent(s))) return { bought: false, failed: false, charged: false, message: null, report: await this.latest(ctx.principal!, s) };
    const cfg = await this.provider();
    if (!(await this.hasConsent(s))) {
      if (!b.consent) throw new AppError(422, 'consent_required', { detail: 'Ask the person to agree to the credit check and tick the box first' });
      await this.recordConsent(ctx, s, b.consent);
    }
    const { MockCreditBureauProvider, SurepassCreditBureauProvider } = await import('@newwin/integrations');
    const provider = cfg.mock ? new MockCreditBureauProvider() : new SurepassCreditBureauProvider(cfg);
    const bureau = cfg.mock ? 'mock' : cfg.bureau;
    const price = await this.price();
    // A call that never came back (the server stopped) must not block this person for ever. Nobody knows whether it was paid.
    await this.db.updateTable('paid_checks').set({ status: 'failed', message: 'No answer came back', finished_at: new Date() }).where(columnOf(s), '=', s.id).where('status', '=', 'started').where('requested_at', '<', sql<Date>`now() - interval '10 minutes'`).execute();
    let check: string;
    try {
      const row = await this.db
        .insertInto('paid_checks')
        .values({ request_key: b.request_key, ...keyOf(s), kind: 'credit_bureau', provider: provider.name, is_mock: provider.isMock, price: provider.isMock ? '0.00' : price, requested_by: ctx.principal!.userId })
        .returning('id')
        .executeTakeFirstOrThrow();
      check = row.id;
    } catch (err) {
      if (isUniqueViolation(err)) throw new AppError(409, 'check_running');
      throw err;
    }

    const started = new Date();
    let result: Awaited<ReturnType<typeof provider.verify>>;
    try {
      result = await provider.verify({
        check: 'credit_bureau',
        attemptReference: check,
        fullName: person.full_name,
        dateOfBirth: person.date_of_birth,
        pan: person.pan,
        ...(person.primary_mobile ? { mobile: person.primary_mobile } : {}),
        ...(person.gender ? { gender: person.gender } : {}),
      });
    } catch (err) {
      await this.db.updateTable('paid_checks').set({ status: 'failed', message: 'The check stopped with an error', finished_at: new Date() }).where('id', '=', check).execute();
      throw err;
    }
    const failed = result.outcome === 'error' || result.outcome === 'timeout';
    const said = failed ? String((result.summary as { provider_message?: string }).provider_message ?? (result.summary as { error?: string }).error ?? '').slice(0, 300) || null : null;
    // The provider's answer does not say whether a failed call is billed. A call refused before it left is not.
    const charged = provider.isMock || result.errorCode === 'missing_pan' ? false : failed ? null : true;
    await this.db
      .insertInto('integration_logs')
      .values({
        provider: provider.name,
        operation: `credit_report_${bureau}`,
        direction: 'outbound',
        request_id: check,
        latency_ms: Date.now() - started.getTime(),
        outcome: result.errorCode === 'timeout' ? 'timeout' : failed ? 'failure' : 'success',
        error_code: result.errorCode,
      })
      .execute();
    const validDays = (await this.settings.getOrNull<Record<string, number | null>>('verification_validity_days'))?.credit_bureau ?? 90;
    const expires = new Date(started.getTime() + Math.max(1, validDays) * 86_400_000);
    await this.db.transaction().execute(async (trx) => {
      const c = result.credit;
      const report = c
        ? await trx
            .insertInto('credit_reports')
            .values({
              ...keyOf(s),
              verification_attempt_id: null,
              bureau,
              report_reference: c.reference,
              score: c.score,
              score_note: c.scoreNote,
              active_loan_count: c.activeLoanCount,
              monthly_obligation: c.monthlyPayments,
              late_loan_count: c.lateLoanCount,
              is_mock: provider.isMock,
              pulled_at: started,
              expires_at: expires,
            })
            .returning('id')
            .executeTakeFirstOrThrow()
        : null;
      await trx.updateTable('paid_checks').set({ status: failed ? 'failed' : 'done', charged, message: said, credit_report_id: report?.id ?? null, finished_at: new Date() }).where('id', '=', check).execute();
      // C-29: a paid check is an expense of the branch, once. Without a price from the Admin there is no amount to write.
      const expense = charged && price && isMoneyAboveZero(price)
        ? await addAutomaticExpense(trx, {
            source: 'credit_check',
            source_id: check,
            branch_id: (await trx.selectFrom(s.kind === 'customer' ? 'customers' : 'walk_ins').select('branch_id').where('id', '=', s.id).executeTakeFirstOrThrow()).branch_id,
            category_code: 'credit_check',
            amount: price,
            date: todayIst(),
            note: 'Credit check. Settings, Integrations shows who it was for',
            created_by: ctx.principal!.userId,
          })
        : null;
      // The score itself stays out of the audit log: it is restricted data with its own table.
      await this.audit.write(ctx, {
        action: `${s.kind}.credit_pull`,
        entityType: s.kind,
        entityId: s.id,
        after: { provider: provider.name, bureau, price, charged, outcome: result.outcome, error_code: result.errorCode, score_received: typeof result.credit?.score === 'number', attempt_reference: check, bought_again: b.buy_new, expense_id: expense?.id ?? null },
      }, trx);
    });
    return { bought: !failed, failed, charged, message: said, report: await this.latest(ctx.principal!, s) };
  }

  /** A report less than 30 days old is shown free (C-05). */
  private async recent(s: CreditSubject): Promise<boolean> {
    const row = await this.db.selectFrom('credit_reports').select('id').where(columnOf(s), '=', s.id).where('pulled_at', '>', new Date(Date.now() - CREDIT_REPORT_FREE_DAYS * 86_400_000)).executeTakeFirst();
    return Boolean(row);
  }

  /** The latest report. Without the right to open credit reports, only its date is shown, never the score (§8.8). */
  async latest(principal: Principal, s: CreditSubject) {
    const row = await this.db
      .selectFrom('credit_reports')
      .select(['id', 'bureau', 'report_reference', 'score', 'score_note', 'active_loan_count', 'monthly_obligation', 'late_loan_count', 'is_mock', 'pulled_at', 'expires_at'])
      .where(columnOf(s), '=', s.id)
      .orderBy('pulled_at', 'desc')
      .executeTakeFirst();
    if (!row) return null;
    const free = Date.now() - new Date(row.pulled_at).getTime() < CREDIT_REPORT_FREE_DAYS * 86_400_000;
    if (!principal.permissions.has('credit_report.view')) return { id: row.id, bureau: row.bureau, is_mock: row.is_mock, pulled_at: row.pulled_at, expires_at: row.expires_at, free, restricted: true as const };
    return { ...row, free, restricted: false as const };
  }

  async overview(ctx: RequestContext, s: CreditSubject) {
    const report = await this.latest(ctx.principal!, s);
    // Every opening of a score is on record (C-05).
    if (report && !report.restricted) await this.audit.write(ctx, { action: 'credit_report.view', entityType: s.kind, entityId: s.id, after: { credit_report_id: report.id } });
    const last = await this.db.selectFrom('paid_checks').select(['status', 'charged', 'message', 'requested_at']).where(columnOf(s), '=', s.id).orderBy('requested_at', 'desc').executeTakeFirst();
    return { available: await this.available(), consent: await this.hasConsent(s), price: await this.price(), report, last_check: last ?? null };
  }

  /** Who ran each check, for whom, and what this month costs (C-05). For the Admin. */
  async month(month: string) {
    const from = sql<Date>`(${`${month}-01`}::date AT TIME ZONE 'Asia/Kolkata')`;
    const to = sql<Date>`((${`${month}-01`}::date + interval '1 month') AT TIME ZONE 'Asia/Kolkata')`;
    const rows = await this.db
      .selectFrom('paid_checks as p')
      .innerJoin('users as u', 'u.id', 'p.requested_by')
      .leftJoin('customers as c', 'c.id', 'p.customer_id')
      .leftJoin('walk_ins as w', 'w.id', 'p.walk_in_id')
      .select(['p.id', 'p.kind', 'p.provider', 'p.is_mock', 'p.price', 'p.status', 'p.charged', 'p.message', 'p.requested_at', 'p.customer_id', 'p.walk_in_id', 'u.full_name as requested_by_name', sql<string>`coalesce(c.full_name, w.full_name)`.as('person'), sql<string>`coalesce(c.customer_code, w.walk_in_code)`.as('code')])
      .where('p.requested_at', '>=', from)
      .where('p.requested_at', '<', to)
      .orderBy('p.requested_at', 'desc')
      .execute();
    // A failed call whose bill is not known is counted apart, not hidden.
    const total = await this.db
      .selectFrom('paid_checks')
      .select([sql<string>`coalesce(sum(price) FILTER (WHERE charged), 0)::numeric(14,2)::text`.as('spent'), sql<number>`(count(*) FILTER (WHERE charged IS NULL AND status = 'failed'))::int`.as('not_known')])
      .where('requested_at', '>=', from)
      .where('requested_at', '<', to)
      .executeTakeFirstOrThrow();
    return { month, rows, ...total };
  }
}
