import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import {
  expenseCategoryCreateRequest, expenseCategoryPatchRequest, expenseCreateRequest, expenseDecideRequest, expenseIncomeQuery, expenseListQuery, expenseRepeatConfirmRequest,
  expenseRepeatCreateRequest, expenseRepeatPatchRequest, expenseRepeatSkipRequest, expenseReverseRequest, expenseYearQuery,
} from '@newwin/contracts';
import type { z } from 'zod';
import { Ctx, CurrentPrincipal, RequirePermission, type Principal, type RequestContext } from '../../common/access';
import { UuidParam, ZodPipe } from '../../common/zod.pipe';
import { ExpensesService } from './expenses.service';

const listed = <T>(rows: T[]) => ({ data: rows, meta: { next_cursor: null, total: rows.length } });

/** C-29: expenses and the monthly profit or loss. The managers add, the Admin gives the OK and corrects. */
@Controller()
export class ExpensesController {
  constructor(private readonly expenses: ExpensesService) {}

  @Get('expense-categories')
  @RequirePermission('expense.read')
  async categories() {
    return listed(await this.expenses.listCategories());
  }

  @Post('expense-categories')
  @RequirePermission('expense.correct')
  async addCategory(@Ctx() ctx: RequestContext, @Body(new ZodPipe(expenseCategoryCreateRequest)) b: z.infer<typeof expenseCategoryCreateRequest>) {
    return { data: await this.expenses.createCategory(ctx, b) };
  }

  @Patch('expense-categories/:id')
  @RequirePermission('expense.correct')
  async patchCategory(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(expenseCategoryPatchRequest)) b: z.infer<typeof expenseCategoryPatchRequest>) {
    return { data: await this.expenses.patchCategory(ctx, id, b) };
  }

  @Delete('expense-categories/:id')
  @HttpCode(204)
  @RequirePermission('expense.correct')
  async deleteCategory(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string) {
    await this.expenses.deleteCategory(ctx, id);
  }

  @Get('expenses')
  @RequirePermission('expense.read')
  async list(@CurrentPrincipal() p: Principal, @Query(new ZodPipe(expenseListQuery)) q: z.infer<typeof expenseListQuery>) {
    return { data: await this.expenses.list(p, q) };
  }

  @Get('expenses/people')
  @RequirePermission('expense.read')
  async people() {
    return listed(await this.expenses.people());
  }

  @Get('expenses/income')
  @RequirePermission('expense.read')
  async income(@CurrentPrincipal() p: Principal, @Query(new ZodPipe(expenseIncomeQuery)) q: z.infer<typeof expenseIncomeQuery>) {
    return listed(await this.expenses.incomeList(p, q));
  }

  @Get('expenses/months')
  @RequirePermission('expense.read')
  async months(@CurrentPrincipal() p: Principal, @Query(new ZodPipe(expenseYearQuery)) q: z.infer<typeof expenseYearQuery>) {
    return listed(await this.expenses.year(p, q));
  }

  @Post('expenses')
  @RequirePermission('expense.write')
  async create(@Ctx() ctx: RequestContext, @Headers('idempotency-key') key: string | undefined, @Body(new ZodPipe(expenseCreateRequest)) b: z.infer<typeof expenseCreateRequest>) {
    return { data: await this.expenses.create(ctx, key, b) };
  }

  @Post('expenses/:id/decide')
  @HttpCode(200)
  @RequirePermission('expense.approve')
  async decide(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(expenseDecideRequest)) b: z.infer<typeof expenseDecideRequest>) {
    return { data: await this.expenses.decide(ctx, id, b) };
  }

  @Post('expenses/:id/reverse')
  @HttpCode(201)
  @RequirePermission('expense.correct')
  async reverse(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(expenseReverseRequest)) b: z.infer<typeof expenseReverseRequest>) {
    return { data: await this.expenses.reverse(ctx, id, b.reason) };
  }

  @Get('expense-repeats')
  @RequirePermission('expense.read')
  async repeats() {
    return listed(await this.expenses.repeats());
  }

  @Post('expense-repeats')
  @RequirePermission('expense.correct')
  async addRepeat(@Ctx() ctx: RequestContext, @Headers('idempotency-key') key: string | undefined, @Body(new ZodPipe(expenseRepeatCreateRequest)) b: z.infer<typeof expenseRepeatCreateRequest>) {
    return { data: await this.expenses.createRepeat(ctx, key, b) };
  }

  @Patch('expense-repeats/:id')
  @RequirePermission('expense.correct')
  async patchRepeat(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(expenseRepeatPatchRequest)) b: z.infer<typeof expenseRepeatPatchRequest>) {
    return { data: await this.expenses.patchRepeat(ctx, id, b) };
  }

  @Post('expense-repeats/:id/confirm')
  @HttpCode(201)
  @RequirePermission('expense.approve')
  async confirmRepeat(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(expenseRepeatConfirmRequest)) b: z.infer<typeof expenseRepeatConfirmRequest>) {
    return { data: await this.expenses.confirmRepeat(ctx, id, b) };
  }

  @Post('expense-repeats/:id/skip')
  @HttpCode(201)
  @RequirePermission('expense.approve')
  async skipRepeat(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(expenseRepeatSkipRequest)) b: z.infer<typeof expenseRepeatSkipRequest>) {
    return { data: await this.expenses.skipRepeat(ctx, id, b) };
  }
}
