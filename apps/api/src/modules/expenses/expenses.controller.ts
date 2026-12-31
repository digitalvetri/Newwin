import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { expenseCategoryCreateRequest, expenseCategoryPatchRequest, expenseCreateRequest, expenseMonthQuery, expenseReverseRequest } from '@newwin/contracts';
import type { z } from 'zod';
import { Ctx, CurrentPrincipal, RequirePermission, type Principal, type RequestContext } from '../../common/access';
import { UuidParam, ZodPipe } from '../../common/zod.pipe';
import { ExpensesService } from './expenses.service';

/** Decision 0014: expenses and the monthly profit and loss. Admin only; admins see every branch. */
@Controller()
export class ExpensesController {
  constructor(private readonly expenses: ExpensesService) {}

  @Get('expense-categories')
  @RequirePermission('expense.read')
  async categories() {
    const rows = await this.expenses.listCategories();
    return { data: rows, meta: { next_cursor: null, total: rows.length } };
  }

  @Post('expense-categories')
  @RequirePermission('expense.correct')
  async addCategory(@Ctx() ctx: RequestContext, @Body(new ZodPipe(expenseCategoryCreateRequest)) b: z.infer<typeof expenseCategoryCreateRequest>) {
    return { data: await this.expenses.createCategory(ctx, b.name) };
  }

  @Patch('expense-categories/:id')
  @RequirePermission('expense.correct')
  async patchCategory(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(expenseCategoryPatchRequest)) b: z.infer<typeof expenseCategoryPatchRequest>) {
    return { data: await this.expenses.setCategoryActive(ctx, id, b.is_active) };
  }

  @Get('expenses')
  @RequirePermission('expense.read')
  async month(@CurrentPrincipal() p: Principal, @Query(new ZodPipe(expenseMonthQuery)) q: z.infer<typeof expenseMonthQuery>) {
    return { data: await this.expenses.month(p, q) };
  }

  @Post('expenses')
  @RequirePermission('expense.write')
  async create(@Ctx() ctx: RequestContext, @Body(new ZodPipe(expenseCreateRequest)) b: z.infer<typeof expenseCreateRequest>) {
    return { data: await this.expenses.create(ctx, b) };
  }

  @Post('expenses/:id/reverse')
  @HttpCode(201)
  @RequirePermission('expense.correct')
  async reverse(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(expenseReverseRequest)) b: z.infer<typeof expenseReverseRequest>) {
    return { data: await this.expenses.reverse(ctx, id, b.reason) };
  }
}
