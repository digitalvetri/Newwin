import { Inject, Injectable } from '@nestjs/common';
import type { productOptionsPutRequest, productPatchRequest } from '@newwin/contracts';
import { Decimal } from 'decimal.js';
import type { z } from 'zod';
import type { RequestContext } from '../../common/access';
import { AuditService } from '../../common/audit.service';
import { AppError, notFound } from '../../common/errors';
import { CONFIG, type AppConfig } from '../../config/config';
import { DATABASE, type Database, type Executor } from '../../db/database';

type Issue = { field: string; message: string };

/** Why a product's interest policy cannot be used for a loan, or null when it can (F-06). */
export async function policyIssue(db: Executor, env: AppConfig['env'], policyId: string | null): Promise<string | null> {
  if (!policyId) return 'Choose an approved interest policy';
  const pol = await db.selectFrom('interest_policies').select(['status', 'code']).where('id', '=', policyId).executeTakeFirst();
  if (!pol || pol.status !== 'approved') return 'The interest policy must be approved';
  if (env === 'production' && pol.code.startsWith('DUMMY')) return 'A DUMMY policy cannot be used in production';
  return null;
}

/**
 * §27.15 product editing (decision 0015). Admin only (product.manage). A product can be turned on
 * only when it has an approved interest policy and at least one amount and one duration in the
 * "new CRM" list. The system never supplies a rate, fee or amount itself (CLAUDE.md rule 1).
 */
@Injectable()
export class ProductsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly audit: AuditService,
  ) {}

  /** What a product still lacks before it can be active. Empty means it is complete. */
  private async missing(db: Executor, p: { id: string; loan_type: string; default_interest_policy_id: string | null }): Promise<Issue[]> {
    const issues: Issue[] = [];
    if (p.loan_type === 'business') issues.push({ field: 'is_active', message: 'Business loans are coming later' });
    const policy = await policyIssue(db, this.config.env, p.default_interest_policy_id);
    if (policy) issues.push({ field: 'default_interest_policy_id', message: policy });
    const opts = await db!
      .selectFrom('loan_product_options')
      .select(['option_type'])
      .where('product_id', '=', p.id)
      .where('option_set', '=', 'crm_requested')
      .where('is_active', '=', true)
      .execute();
    if (!opts.some((o) => o.option_type === 'amount')) issues.push({ field: 'options.amount', message: 'Add at least one loan amount' });
    if (!opts.some((o) => o.option_type === 'tenure_weeks')) issues.push({ field: 'options.tenure_weeks', message: 'Add at least one number of weeks' });
    return issues;
  }

  /** For the screen: what each product still needs. */
  async readiness() {
    const products = await this.db.selectFrom('loan_products').select(['id', 'loan_type', 'default_interest_policy_id']).execute();
    const out: Record<string, Issue[]> = {};
    for (const p of products) out[p.id] = await this.missing(this.db, p);
    return out;
  }

  async patch(ctx: RequestContext, id: string, b: z.infer<typeof productPatchRequest>) {
    return this.db.transaction().execute(async (trx) => {
      const before = await trx
        .selectFrom('loan_products')
        .select(['id', 'code', 'name', 'loan_type', 'is_active', 'guarantor_required', 'pan_needed', 'allocation_must_match_total', 'default_interest_policy_id'])
        .where('id', '=', id)
        .forUpdate()
        .executeTakeFirst();
      if (!before) throw notFound();
      if (b.default_interest_policy_id) {
        const pol = await trx.selectFrom('interest_policies').select('status').where('id', '=', b.default_interest_policy_id).executeTakeFirst();
        if (!pol || pol.status !== 'approved') throw new AppError(422, 'validation_failed', { errors: [{ field: 'default_interest_policy_id', message: 'Choose an approved interest policy' }] });
      }
      const next = { ...before, ...Object.fromEntries(Object.entries(b).filter(([, v]) => v !== undefined)) } as typeof before;
      if (next.is_active) {
        const issues = await this.missing(trx, next);
        if (issues.length) throw new AppError(409, 'product_incomplete', { errors: issues });
      }
      const after = await trx
        .updateTable('loan_products')
        .set({
          name: next.name,
          guarantor_required: next.guarantor_required,
          pan_needed: next.pan_needed,
          allocation_must_match_total: next.allocation_must_match_total,
          default_interest_policy_id: next.default_interest_policy_id,
          is_active: next.is_active,
          updated_at: new Date().toISOString(),
        })
        .where('id', '=', id)
        .returning(['id', 'code', 'name', 'loan_type', 'is_active', 'guarantor_required', 'pan_needed', 'allocation_must_match_total', 'default_interest_policy_id'])
        .executeTakeFirstOrThrow();
      const action = before.is_active !== after.is_active ? (after.is_active ? 'product.activate' : 'product.deactivate') : 'product.update';
      await this.audit.write(ctx, { action, entityType: 'loan_product', entityId: id, before, after }, trx);
      return after;
    });
  }

  /** Replaces one list. Old values are switched off, never deleted. */
  async putOptions(ctx: RequestContext, id: string, b: z.infer<typeof productOptionsPutRequest>) {
    if (b.option_type === 'tenure_weeks' && b.option_set === 'legacy_form' && b.values.length) {
      throw new AppError(422, 'validation_failed', { errors: [{ field: 'option_set', message: 'The paper form lists amounts only' }] });
    }
    const values = b.values.map((v) => new Decimal(v).toFixed(2));
    return this.db.transaction().execute(async (trx) => {
      const product = await trx.selectFrom('loan_products').select(['id', 'loan_type', 'is_active', 'default_interest_policy_id']).where('id', '=', id).forUpdate().executeTakeFirst();
      if (!product) throw notFound();
      const scope = trx
        .selectFrom('loan_product_options')
        .select(['value'])
        .where('product_id', '=', id)
        .where('option_set', '=', b.option_set)
        .where('option_type', '=', b.option_type)
        .where('is_active', '=', true);
      const before = (await scope.execute()).map((r) => new Decimal(r.value).toFixed(2)).sort((x, y) => new Decimal(x).cmp(y));
      await trx
        .updateTable('loan_product_options')
        .set({ is_active: false })
        .where('product_id', '=', id)
        .where('option_set', '=', b.option_set)
        .where('option_type', '=', b.option_type)
        .execute();
      for (const v of values) {
        await trx
          .insertInto('loan_product_options')
          .values({ product_id: id, option_set: b.option_set, option_type: b.option_type, value: v, is_active: true })
          .onConflict((oc) => oc.columns(['product_id', 'option_set', 'option_type', 'value']).doUpdateSet({ is_active: true }))
          .execute();
      }
      if (product.is_active) {
        const issues = await this.missing(trx, product);
        if (issues.length) throw new AppError(409, 'product_incomplete', { errors: issues, detail: 'Turn the product off before emptying this list' });
      }
      const after = [...values].sort((x, y) => new Decimal(x).cmp(y));
      await this.audit.write(ctx, { action: 'product.options', entityType: 'loan_product', entityId: id, before: { [`${b.option_set}.${b.option_type}`]: before }, after: { [`${b.option_set}.${b.option_type}`]: after } }, trx);
      return { count: values.length };
    });
  }
}
