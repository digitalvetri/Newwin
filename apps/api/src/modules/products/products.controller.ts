import { Controller, Get, Inject } from '@nestjs/common';
import Decimal from 'decimal.js';
import { Ctx, RequirePermission, type RequestContext } from '../../common/access';
import { ScopeService } from '../../common/scope.service';
import { DATABASE, type Database } from '../../db/database';

/**
 * §27.15 GET /products, read-only (brought forward so the sales wizards can list products and
 * their options, decision 0003). Agents see active products only. Creating and editing products
 * stays with its own slice.
 */
@Controller('products')
export class ProductsController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly scope: ScopeService,
  ) {}

  @Get()
  @RequirePermission('product.read')
  async list(@Ctx() ctx: RequestContext) {
    let q = this.db.selectFrom('loan_products').select(['id', 'code', 'name', 'loan_type', 'is_active', 'guarantor_required', 'allocation_must_match_total', 'required_verifications']);
    if (this.scope.of(ctx.principal!).kind === 'agent') q = q.where('is_active', '=', true);
    const products = await q.orderBy('loan_type').orderBy('code').execute();
    const opts = products.length
      ? await this.db.selectFrom('loan_product_options').select(['product_id', 'option_set', 'option_type', 'value']).where('product_id', 'in', products.map((p) => p.id)).where('is_active', '=', true).execute()
      : [];
    const data = products.map((p) => {
      const options: Record<string, { amount: string[]; tenure_weeks: number[] }> = {};
      for (const o of opts.filter((x) => x.product_id === p.id).sort((a, b) => new Decimal(a.value).cmp(b.value))) {
        const set = (options[o.option_set] ??= { amount: [], tenure_weeks: [] });
        if (o.option_type === 'amount') set.amount.push(new Decimal(o.value).toFixed(2));
        else if (o.option_type === 'tenure_weeks') set.tenure_weeks.push(Number(o.value));
      }
      return { ...p, options };
    });
    return { data, meta: { next_cursor: null, total: data.length } };
  }
}
