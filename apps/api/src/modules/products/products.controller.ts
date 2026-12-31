import { Body, Controller, Get, Inject, Param, Patch, Put } from '@nestjs/common';
import { productOptionsPutRequest, productPatchRequest } from '@newwin/contracts';
import type { z } from 'zod';
import Decimal from 'decimal.js';
import { Ctx, RequirePermission, type RequestContext } from '../../common/access';
import { ScopeService } from '../../common/scope.service';
import { UuidParam, ZodPipe } from '../../common/zod.pipe';
import { ProductsService } from './products.service';
import { DATABASE, type Database } from '../../db/database';

/**
 * §27.15 GET /products, read-only (brought forward so the sales wizards can list products and
 * their options, decision 0003). Agents see active products only. Decision 0015 adds editing and
 * the options lists for admins; creating new products is still later.
 */
@Controller('products')
export class ProductsController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly scope: ScopeService,
    private readonly products: ProductsService,
  ) {}

  @Get()
  @RequirePermission('product.read')
  async list(@Ctx() ctx: RequestContext) {
    const forSale = !ctx.principal!.permissions.has('product.manage');
    let q = this.db.selectFrom('loan_products').select(['id', 'code', 'name', 'loan_type', 'is_active', 'guarantor_required', 'pan_needed', 'allocation_must_match_total', 'required_verifications', 'default_interest_policy_id']);
    if (forSale) q = q.where('is_active', '=', true);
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
    if (!forSale) {
      // Admins see what each product still needs before it can be turned on.
      const missing = await this.products.readiness();
      return { data: data.map((p) => ({ ...p, missing: missing[p.id] ?? [] })), meta: { next_cursor: null, total: data.length } };
    }
    return { data, meta: { next_cursor: null, total: data.length } };
  }

  @Patch(':id')
  @RequirePermission('product.manage')
  async patch(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(productPatchRequest)) b: z.infer<typeof productPatchRequest>) {
    return { data: await this.products.patch(ctx, id, b) };
  }

  @Put(':id/options')
  @RequirePermission('product.manage')
  async options(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(productOptionsPutRequest)) b: z.infer<typeof productOptionsPutRequest>) {
    return { data: await this.products.putOptions(ctx, id, b) };
  }
}
