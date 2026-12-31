import { Controller, Get, Param, Query } from '@nestjs/common';
import { firstDueQuery, ledgerQuery, loanListQuery, scheduleQuery } from '@newwin/contracts';
import type { z } from 'zod';
import { Ctx, RequirePermission, type RequestContext } from '../../common/access';
import { UuidParam, ZodPipe } from '../../common/zod.pipe';
import { LoansService } from './loans.service';

/** §27.19 loans, ledger and schedule (§27.21). Agents see the loans in their scope only. */
@Controller('loans')
export class LoansController {
  constructor(private readonly loans: LoansService) {}

  @Get()
  @RequirePermission('loan.read')
  list(@Ctx() ctx: RequestContext, @Query(new ZodPipe(loanListQuery)) q: z.infer<typeof loanListQuery>) {
    return this.loans.list(ctx.principal!, q);
  }

  @Get(':id')
  @RequirePermission('loan.read')
  async get(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string) {
    return { data: await this.loans.get(ctx.principal!, id) };
  }

  @Get(':id/ledger')
  @RequirePermission('loan.read')
  ledger(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Query(new ZodPipe(ledgerQuery)) q: z.infer<typeof ledgerQuery>) {
    return this.loans.ledger(ctx.principal!, id, q);
  }

  @Get(':id/schedule')
  @RequirePermission('loan.read')
  async schedule(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Query(new ZodPipe(scheduleQuery)) q: z.infer<typeof scheduleQuery>) {
    return { data: await this.loans.schedule(ctx.principal!, id, q) };
  }

  /** The first payment date for money given on this day, so the borrower can be told before it is paid. */
  @Get(':id/first-due')
  @RequirePermission('loan.read')
  async firstDue(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Query(new ZodPipe(firstDueQuery)) q: z.infer<typeof firstDueQuery>) {
    return { data: await this.loans.firstDue(ctx.principal!, id, q.given_on) };
  }

  @Get(':id/closure-quote')
  @RequirePermission('loan.read')
  async closureQuote(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string) {
    return { data: await this.loans.closureQuote(ctx.principal!, id) };
  }
}
