import { Body, Controller, Get, Headers, HttpCode, Param, Post, Put, Query, Res } from '@nestjs/common';
import { monthSchema, salaryAdvanceCancel, salaryAdvanceRequest, salaryChangeRequest, salaryMonthQuery, salaryPayRequest, salaryRateRequest } from '@newwin/contracts';
import type { Response } from 'express';
import type { z } from 'zod';
import { Ctx, CurrentPrincipal, RequirePermission, SignedIn, type Principal, type RequestContext } from '../../common/access';
import { UuidParam, ZodPipe } from '../../common/zod.pipe';
import { SalaryService } from './salary.service';

const MonthParam = new ZodPipe(monthSchema);

/** NEWWIN_FINAL C-31. Salaries are the Admin's; everybody opens their own pay slips. */
@Controller('salary')
export class SalaryController {
  constructor(private readonly salary: SalaryService) {}

  @Get()
  @RequirePermission('salary.manage')
  async month(@CurrentPrincipal() p: Principal, @Query(new ZodPipe(salaryMonthQuery)) q: z.infer<typeof salaryMonthQuery>) {
    return { data: await this.salary.month(p, q.month) };
  }

  @Get('people')
  @RequirePermission('salary.manage')
  async people() {
    return { data: await this.salary.people() };
  }

  @Get('people/:userId')
  @RequirePermission('salary.manage')
  async person(@Param('userId', UuidParam) userId: string) {
    return { data: await this.salary.person(userId) };
  }

  @Post('people/:userId/rates')
  @RequirePermission('salary.manage')
  async setRate(@Ctx() ctx: RequestContext, @Param('userId', UuidParam) userId: string, @Body(new ZodPipe(salaryRateRequest)) b: z.infer<typeof salaryRateRequest>) {
    return { data: await this.salary.setRate(ctx, userId, b) };
  }

  @Post('people/:userId/advances')
  @RequirePermission('salary.manage')
  async advance(@Ctx() ctx: RequestContext, @Headers('idempotency-key') key: string | undefined, @Param('userId', UuidParam) userId: string, @Body(new ZodPipe(salaryAdvanceRequest)) b: z.infer<typeof salaryAdvanceRequest>) {
    return { data: await this.salary.giveAdvance(ctx, userId, key, b) };
  }

  @Post('advances/:id/cancel')
  @RequirePermission('salary.manage')
  @HttpCode(200)
  async cancelAdvance(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(salaryAdvanceCancel)) b: z.infer<typeof salaryAdvanceCancel>) {
    return { data: await this.salary.cancelAdvance(ctx, id, b.reason) };
  }

  @Put('months/:month/people/:userId')
  @RequirePermission('salary.manage')
  async change(@Ctx() ctx: RequestContext, @Param('month', MonthParam) month: string, @Param('userId', UuidParam) userId: string, @Body(new ZodPipe(salaryChangeRequest)) b: z.infer<typeof salaryChangeRequest>) {
    return { data: await this.salary.change(ctx, month, userId, b) };
  }

  @Post('months/:month/pay')
  @RequirePermission('salary.manage')
  @HttpCode(200)
  async pay(@Ctx() ctx: RequestContext, @Param('month', MonthParam) month: string, @Body(new ZodPipe(salaryPayRequest)) b: z.infer<typeof salaryPayRequest>) {
    return { data: await this.salary.pay(ctx, month, b) };
  }

  @Get('slips')
  @SignedIn()
  async slips(@CurrentPrincipal() p: Principal) {
    return { data: await this.salary.ownSlips(p) };
  }

  @Get('slips/:id/pdf')
  @SignedIn()
  async slip(@CurrentPrincipal() p: Principal, @Param('id', UuidParam) id: string, @Res() res: Response) {
    const { bytes, name } = await this.salary.slipPdf(p, id);
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${name}"`, 'Cache-Control': 'no-store' }).send(bytes);
  }
}
