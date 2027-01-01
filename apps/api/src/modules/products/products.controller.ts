import { Body, Controller, Get, HttpCode, Param, Patch, Post, Put } from '@nestjs/common';
import { productPreviewRequest, productSaveRequest, productSwitchRequest } from '@newwin/contracts';
import type { z } from 'zod';
import { Ctx, RequirePermission, type RequestContext } from '../../common/access';
import { UuidParam, ZodPipe } from '../../common/zod.pipe';
import { ProductsService } from './products.service';

/** Loan products (NEWWIN_FINAL C-14). Everyone who sells reads them; only the Admin makes or changes them. */
@Controller('products')
export class ProductsController {
  constructor(private readonly products: ProductsService) {}

  @Get()
  @RequirePermission('product.read')
  async list(@Ctx() ctx: RequestContext) {
    const { data, next_code } = await this.products.list(ctx.principal!.permissions.has('product.manage'));
    return { data, meta: { next_cursor: null, total: data.length, next_code } };
  }

  /** What a loan would cost. Saves nothing. */
  @Post('preview')
  @RequirePermission('product.read')
  @HttpCode(200)
  async preview(@Body(new ZodPipe(productPreviewRequest)) b: z.infer<typeof productPreviewRequest>) {
    return { data: await this.products.previewLoans(b) };
  }

  @Post()
  @RequirePermission('product.manage')
  async create(@Ctx() ctx: RequestContext, @Body(new ZodPipe(productSaveRequest)) b: z.infer<typeof productSaveRequest>) {
    return { data: await this.products.create(ctx, b) };
  }

  @Put(':id')
  @RequirePermission('product.manage')
  async save(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(productSaveRequest)) b: z.infer<typeof productSaveRequest>) {
    return { data: await this.products.save(ctx, id, b) };
  }

  @Patch(':id')
  @RequirePermission('product.manage')
  async switch(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(productSwitchRequest)) b: z.infer<typeof productSwitchRequest>) {
    return { data: await this.products.switch(ctx, id, b.is_active) };
  }
}
