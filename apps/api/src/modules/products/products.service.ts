import { Inject, Injectable } from '@nestjs/common';
import { counted, PAY_WAYS, payWay, rupees, type LoanPreview, type Product, type productPreviewRequest, type productSaveRequest } from '@newwin/contracts';
import { Decimal } from 'decimal.js';
import { sql } from 'kysely';
import type { z } from 'zod';
import type { RequestContext } from '../../common/access';
import { AuditService } from '../../common/audit.service';
import { todayIst } from '../../common/dates';
import { AppError, conflict, isUniqueViolation, notFound } from '../../common/errors';
import { CONFIG, type AppConfig } from '../../config/config';
import { DATABASE, type Database, type Executor } from '../../db/database';
import { build, feeAmount, loadPolicy, type PolicyRow } from '../loans/terms';

type Save = z.infer<typeof productSaveRequest>;

/** Why these terms cannot be used for a new loan, or null when they can (F-06, C-14). */
export function termsIssue(p: PolicyRow | null, env: AppConfig['env'], today = todayIst()): string | null {
  const again = 'Open the product, check its rate and charges, and save it';
  if (!p || p.status === 'draft' || !p.effective_from || p.effective_from > today) return again;
  // The new form knows flat interest, three ways to pay, and charges in rupees that are never cut from the loan.
  if (p.method !== 'flat' || !Object.values(PAY_WAYS).some((w) => w.periods === p.periods_per_year) || p.processing_fee_type === 'percent' || p.processing_fee_collection === 'deducted') return again;
  if (env === 'production' && p.code.startsWith('DUMMY')) return 'This product has DUMMY terms, for testing only';
  return null;
}

/** The terms a new application of this product gets, or a refusal that says what to do. */
export async function productTerms(db: Executor, env: AppConfig['env'], product: { name: string; default_interest_policy_id: string | null }): Promise<PolicyRow> {
  const p = product.default_interest_policy_id ? await loadPolicy(db, product.default_interest_policy_id) : null;
  const issue = p?.status === 'retired' ? 'Open the product and save it' : termsIssue(p, env);
  if (issue) throw new AppError(422, 'product_inactive', { detail: `${product.name} cannot be used yet. An Admin must do this under Settings, Loan products: ${issue}.` });
  return p!;
}

/**
 * Loan products (NEWWIN_FINAL C-14). Behind each product is an interest policy: saving other terms writes a
 * new version of it, and a version never changes. A loan and a sent application keep the version they were
 * made on, so editing a product reaches only new applications.
 */
@Injectable()
export class ProductsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly audit: AuditService,
  ) {}

  /** Everyone who sells sees the products that are on and usable; the Admin sees all, with what is wrong. */
  async list(all: boolean): Promise<{ data: Product[]; next_code: string | null }> {
    let q = this.db.selectFrom('loan_products').select(['id', 'code', 'name', 'loan_type', 'is_active', 'pan_needed', 'usual_savings', 'default_interest_policy_id']);
    if (!all) q = q.where('is_active', '=', true);
    const rows = await q.orderBy('created_at').orderBy('code').execute();
    const ids = rows.length ? rows.map((p) => p.id) : ['00000000-0000-0000-0000-000000000000'];
    const [opts, used] = await Promise.all([
      this.db.selectFrom('loan_product_options').select(['product_id', 'option_type', 'value']).where('product_id', 'in', ids).where('option_set', '=', 'product').where('is_active', '=', true).orderBy('value').execute(),
      this.db.selectFrom('loan_applications').select('product_id').distinct().where('product_id', 'in', ids).execute(),
    ]);
    const data: Product[] = [];
    for (const p of rows) {
      const policy = p.default_interest_policy_id ? await loadPolicy(this.db, p.default_interest_policy_id) : null;
      const of = (type: string) => opts.filter((o) => o.product_id === p.id && o.option_type === type).map((o) => o.value);
      const amounts = of('amount').map((v) => new Decimal(v).toFixed(2));
      const times = of('tenure_weeks').map(Number);
      const ready = amounts.length > 0 && times.length > 0 && termsIssue(policy, this.config.env) === null;
      if (!all && !ready) continue;
      data.push({
        id: p.id, code: p.code, name: p.name, loan_type: p.loan_type as Product['loan_type'], is_active: p.is_active, pan_needed: p.pan_needed, usual_savings: new Decimal(p.usual_savings).toFixed(2), amounts, times,
        annual_rate_pct: policy ? new Decimal(policy.annual_rate_pct).toString() : null,
        way: policy ? payWay(policy.periods_per_year) : null,
        processing_charge: policy?.processing_fee_type === 'fixed' ? new Decimal(policy.processing_fee_value).toFixed(2) : '0.00',
        document_charge: new Decimal(policy?.document_charge ?? 0).toFixed(2),
        is_dummy: policy?.code.startsWith('DUMMY') ?? false,
        used: used.some((u) => u.product_id === p.id),
        ready,
      });
    }
    return { data, next_code: all ? await this.nextCode(this.db) : null };
  }

  /** LP-001, LP-002: one more than the highest given so far. */
  private async nextCode(db: Executor): Promise<string> {
    const r = await db.selectFrom('loan_products').select(sql<number>`coalesce(max((substring(code FROM '^LP-0*(\\d{1,9})$'))::int), 0) + 1`.as('n')).executeTakeFirstOrThrow();
    return `LP-${String(r.n).padStart(3, '0')}`;
  }

  /** The terms as they would be saved. The code is only a label here. */
  private terms(b: Pick<Save, 'annual_rate_pct' | 'way' | 'processing_charge' | 'document_charge'>, code: string) {
    const fee = new Decimal(b.processing_charge);
    return {
      code,
      method: 'flat',
      annual_rate_pct: new Decimal(b.annual_rate_pct).toFixed(4),
      periods_per_year: PAY_WAYS[b.way].periods as number,
      processing_fee_type: fee.gt(0) ? 'fixed' : 'none',
      processing_fee_value: fee.toFixed(4),
      processing_fee_collection: fee.gt(0) ? 'paid_separately' : null,
      document_charge: new Decimal(b.document_charge).toFixed(2),
      allocation_order: ['penalty', 'fee', 'interest', 'principal'],
      // C-14: whole-rupee payments, rounded down; the last one takes what is left.
      rounding_unit: '1.00',
      rounding_mode: 'down',
      holiday_rule: 'previous_working_day',
      // C-26 term 8: no fine for paying early or late, and none can be set.
      penal_rule: null,
      prepayment_rule: null,
    };
  }

  private preview(policy: PolicyRow, loans: { amount: string; times: number }[]): LoanPreview[] {
    return loans.map(({ amount, times }) => {
      const t = build(policy, amount, times, todayIst(), { holidays: [], weeklyOffDays: [] });
      return {
        amount, times, way: payWay(policy.periods_per_year), annual_rate_pct: new Decimal(policy.annual_rate_pct).toString(),
        interest: t.schedule.totalInterest, total: t.schedule.totalPayable, each: t.schedule.regularInstalment, last: t.schedule.instalments.at(-1)!.total,
        processing_charge: feeAmount(policy, amount), document_charge: new Decimal(policy.document_charge).toFixed(2),
        effective_annual_rate_pct: t.effectiveAnnualRatePct, is_dummy: policy.code.startsWith('DUMMY'),
      };
    });
  }

  /** One loan on terms that are known already; null when the amount cannot be shared over so many payments. */
  previewOf(policy: PolicyRow, amount: string, times: number): LoanPreview | null {
    try {
      return this.preview(policy, [{ amount, times }])[0]!;
    } catch {
      return null;
    }
  }

  async previewLoans(b: z.infer<typeof productPreviewRequest>): Promise<LoanPreview[]> {
    if (!('product_id' in b)) return this.preview({ ...this.terms(b, 'PREVIEW'), id: '', version: 0, status: 'draft', effective_from: null }, b.loans);
    const p = await this.db.selectFrom('loan_products').select(['name', 'default_interest_policy_id']).where('id', '=', b.product_id).executeTakeFirst();
    if (!p) throw notFound();
    return this.preview(await productTerms(this.db, this.config.env, p), b.loans);
  }

  /** Every amount with every number of payments must make a loan that works, before anyone can choose it. */
  private check(b: Save) {
    const smallest = b.amounts.reduce((a, c) => (new Decimal(c).lt(a) ? c : a));
    const charges = new Decimal(b.processing_charge).plus(b.document_charge);
    if (charges.gte(smallest)) throw new AppError(422, 'validation_failed', { errors: [{ field: 'processing_charge', message: `The charges must be less than the smallest loan, ${rupees(smallest)}` }] });
    const policy = { ...this.terms(b, 'CHECK'), id: '', version: 0, status: 'draft', effective_from: null };
    for (const amount of b.amounts) {
      for (const [i, times] of b.times.entries()) {
        try {
          const each = this.preview(policy, [{ amount, times }])[0]!.each;
          if (new Decimal(each).lt(1)) throw new Error('nothing to pay');
        } catch {
          throw new AppError(422, 'validation_failed', { errors: [{ field: `times.${i}`, message: `${rupees(amount)} cannot be shared over ${counted(times, 'payment')}` }] });
        }
      }
    }
  }

  async create(ctx: RequestContext, b: Save) {
    this.check(b);
    return this.db.transaction().execute(async (trx) => {
      await sql`SELECT pg_advisory_xact_lock(hashtext('loan_product'))`.execute(trx);
      const org = await trx.selectFrom('organizations').select('id').orderBy('created_at').executeTakeFirstOrThrow();
      const code = b.code ?? (await this.nextCode(trx));
      if (await trx.selectFrom('loan_products').select('id').where('code', '=', code).executeTakeFirst()) throw new AppError(409, 'duplicate_code', { errors: [{ field: 'code', message: 'Another product has this ID' }] });
      const row = await trx.insertInto('loan_products').values({ organization_id: org.id, code, name: b.name, loan_type: b.loan_type, pan_needed: b.pan_needed, usual_savings: b.usual_savings, is_active: true }).returning('id').executeTakeFirstOrThrow();
      const terms = await this.newTerms(trx, ctx, b, code, null);
      await trx.updateTable('loan_products').set({ default_interest_policy_id: terms.id }).where('id', '=', row.id).execute();
      await this.putLists(trx, row.id, b);
      await this.audit.write(ctx, { action: 'product.create', entityType: 'loan_product', entityId: row.id, after: { ...b, code, terms: `${terms.code} v${terms.version}` } }, trx);
      return { id: row.id, code };
    });
  }

  async save(ctx: RequestContext, id: string, b: Save) {
    this.check(b);
    try {
      return await this.db.transaction().execute(async (trx) => {
        await sql`SELECT pg_advisory_xact_lock(hashtext('loan_product'))`.execute(trx);
        const before = await trx.selectFrom('loan_products').select(['id', 'code', 'name', 'loan_type', 'is_active', 'pan_needed', 'usual_savings', 'default_interest_policy_id']).where('id', '=', id).forUpdate().executeTakeFirst();
        if (!before) throw notFound();
        if (b.code !== undefined && b.code !== before.code) throw new AppError(422, 'validation_failed', { errors: [{ field: 'code', message: 'The ID of a saved product cannot be changed' }] });
        if (b.loan_type !== before.loan_type && (await trx.selectFrom('loan_applications').select('id').where('product_id', '=', id).executeTakeFirst())) {
          throw new AppError(422, 'validation_failed', { errors: [{ field: 'loan_type', message: 'This product is already used, so its type stays. Make a new product instead' }] });
        }
        const old = before.default_interest_policy_id ? await loadPolicy(trx, before.default_interest_policy_id) : null;
        const same = old && this.sameTerms(old, b, before.code);
        const terms = same ? old : await this.newTerms(trx, ctx, b, before.code, old);
        const lists = await this.putLists(trx, id, b);
        await trx.updateTable('loan_products').set({ name: b.name, loan_type: b.loan_type, pan_needed: b.pan_needed, usual_savings: b.usual_savings, is_active: true, default_interest_policy_id: terms.id, updated_at: new Date() }).where('id', '=', id).execute();
        await this.audit.write(
          ctx,
          {
            action: 'product.update', entityType: 'loan_product', entityId: id,
            before: { name: before.name, loan_type: before.loan_type, is_active: before.is_active, pan_needed: before.pan_needed, usual_savings: before.usual_savings, ...lists, ...(old ? { annual_rate_pct: old.annual_rate_pct, periods_per_year: old.periods_per_year, processing_charge: old.processing_fee_value, document_charge: old.document_charge, terms: `${old.code} v${old.version}` } : {}) },
            after: { ...b, is_active: true, terms: `${terms.code} v${terms.version}` },
          },
          trx,
        );
        return { id, code: before.code };
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw conflict('version_conflict');
      throw e;
    }
  }

  private sameTerms(old: PolicyRow, b: Save, code: string): boolean {
    if (termsIssue(old, this.config.env) !== null || old.status !== 'approved' || old.code !== code) return false;
    const t = this.terms(b, code);
    return (
      old.rounding_mode === t.rounding_mode && old.holiday_rule === t.holiday_rule && old.periods_per_year === t.periods_per_year &&
      new Decimal(old.rounding_unit).eq(t.rounding_unit) && new Decimal(old.annual_rate_pct).eq(t.annual_rate_pct) &&
      new Decimal(old.processing_fee_type === 'fixed' ? old.processing_fee_value : 0).eq(t.processing_fee_value) && new Decimal(old.document_charge).eq(t.document_charge)
    );
  }

  /** A new version of this product's terms, in force from today. The one before it is retired, never changed. */
  private async newTerms(trx: Executor, ctx: RequestContext, b: Save, code: string, old: PolicyRow | null): Promise<PolicyRow> {
    const { penal_rule: _p, prepayment_rule: _q, ...t } = this.terms(b, code);
    const last = await trx.selectFrom('interest_policies').select(sql<number>`coalesce(max(version), 0)`.as('v')).where('code', '=', code).executeTakeFirstOrThrow();
    const me = ctx.principal!.userId;
    const row = await trx.insertInto('interest_policies').values({ ...t, version: Number(last.v) + 1, status: 'approved', approved_by: me, created_by: me, effective_from: todayIst() }).returning('id').executeTakeFirstOrThrow();
    if (old && old.code === code && old.status === 'approved') await trx.updateTable('interest_policies').set({ status: 'retired' }).where('id', '=', old.id).execute();
    return (await loadPolicy(trx, row.id))!;
  }

  /** Replaces both lists; a value taken off is switched off, never deleted. Returns what they were. */
  private async putLists(trx: Executor, id: string, b: Save) {
    const was = await trx.selectFrom('loan_product_options').select(['option_type', 'value']).where('product_id', '=', id).where('option_set', '=', 'product').where('is_active', '=', true).orderBy('value').execute();
    await trx.updateTable('loan_product_options').set({ is_active: false }).where('product_id', '=', id).where('option_set', '=', 'product').execute();
    const rows = [...b.amounts.map((v) => ({ option_type: 'amount', value: v })), ...b.times.map((v) => ({ option_type: 'tenure_weeks', value: String(v) }))];
    await trx
      .insertInto('loan_product_options')
      .values(rows.map((r) => ({ ...r, product_id: id, option_set: 'product', is_active: true })))
      .onConflict((oc) => oc.columns(['product_id', 'option_set', 'option_type', 'value']).doUpdateSet({ is_active: true }))
      .execute();
    return { amounts: was.filter((o) => o.option_type === 'amount').map((o) => o.value), times: was.filter((o) => o.option_type === 'tenure_weeks').map((o) => Number(o.value)) };
  }

  async switch(ctx: RequestContext, id: string, on: boolean) {
    return this.db.transaction().execute(async (trx) => {
      const p = await trx.selectFrom('loan_products').select(['id', 'name', 'is_active', 'default_interest_policy_id']).where('id', '=', id).forUpdate().executeTakeFirst();
      if (!p) throw notFound();
      if (on) {
        const types = await trx.selectFrom('loan_product_options').select('option_type').distinct().where('product_id', '=', id).where('option_set', '=', 'product').where('is_active', '=', true).execute();
        const policy = p.default_interest_policy_id ? await loadPolicy(trx, p.default_interest_policy_id) : null;
        const issue = types.length < 2 ? 'Open the product, add its amounts and number of payments, and save it' : termsIssue(policy, this.config.env);
        if (issue) throw new AppError(409, 'product_incomplete', { detail: issue });
      }
      if (p.is_active !== on) {
        await trx.updateTable('loan_products').set({ is_active: on, updated_at: new Date() }).where('id', '=', id).execute();
        await this.audit.write(ctx, { action: on ? 'product.activate' : 'product.deactivate', entityType: 'loan_product', entityId: id, before: { is_active: p.is_active }, after: { is_active: on } }, trx);
      }
      return { id, is_active: on };
    });
  }
}
