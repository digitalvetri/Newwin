import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query } from '@nestjs/common';
import { disbursementListQuery, disbursementReadinessQuery, loanRequestCreate, loanRequestDecision, loanRequestListQuery, payoutFailedRequest, payoutListQuery, payoutRequest } from '@newwin/contracts';
import type { z } from 'zod';
import { Ctx, RequirePermission, type RequestContext } from '../../common/access';
import { IdempotencyService } from '../../common/idempotency.service';
import { UuidParam, ZodPipe } from '../../common/zod.pipe';
import { DisbursementsService } from './disbursements.service';

/** C-27: giving the money. Fixed words come before ':id'. */
@Controller('disbursements')
export class DisbursementsController {
  constructor(private readonly disbursements: DisbursementsService) {}

  @Get()
  @RequirePermission('disbursement.read')
  list(@Ctx() ctx: RequestContext, @Query(new ZodPipe(disbursementListQuery)) q: z.infer<typeof disbursementListQuery>) {
    return this.disbursements.list(ctx.principal!, q);
  }

  @Get('desk')
  @RequirePermission('disbursement.read')
  desk(@Ctx() ctx: RequestContext, @Query(new ZodPipe(payoutListQuery)) q: z.infer<typeof payoutListQuery>) {
    return this.disbursements.desk(ctx.principal!, q);
  }

  @Get('readiness')
  @RequirePermission('disbursement.read')
  async readiness(@Ctx() ctx: RequestContext, @Query(new ZodPipe(disbursementReadinessQuery)) q: z.infer<typeof disbursementReadinessQuery>) {
    return { data: await this.disbursements.readiness(ctx.principal!, q.loan_id) };
  }

  @Get('applications/:id')
  @RequirePermission('disbursement.read')
  async application(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string) {
    return { data: await this.disbursements.application(ctx.principal!, id) };
  }

  @Post()
  @RequirePermission('disbursement.prepare')
  @HttpCode(200)
  async pay(@Ctx() ctx: RequestContext, @Headers('idempotency-key') key: string | undefined, @Body(new ZodPipe(payoutRequest)) b: z.infer<typeof payoutRequest>) {
    return { data: await this.disbursements.pay(ctx, IdempotencyService.key(key), b) };
  }

  @Post('failed')
  @RequirePermission('disbursement.prepare')
  @HttpCode(200)
  async failed(@Ctx() ctx: RequestContext, @Headers('idempotency-key') key: string | undefined, @Body(new ZodPipe(payoutFailedRequest)) b: z.infer<typeof payoutFailedRequest>) {
    return { data: await this.disbursements.failed(ctx, IdempotencyService.key(key), b) };
  }

  @Get('requests')
  @RequirePermission('disbursement.read')
  requests(@Ctx() ctx: RequestContext, @Query(new ZodPipe(loanRequestListQuery)) q: z.infer<typeof loanRequestListQuery>) {
    return this.disbursements.requests(ctx.principal!, q);
  }

  /** "Wrong entry" on a payout, or "Send back to the Admin". */
  @Post('requests')
  @RequirePermission('disbursement.prepare')
  async request(@Ctx() ctx: RequestContext, @Body(new ZodPipe(loanRequestCreate)) b: z.infer<typeof loanRequestCreate>) {
    return { data: await this.disbursements.request(ctx, b) };
  }

  @Post('requests/:id/decide')
  @RequirePermission('disbursement.authorise')
  @HttpCode(200)
  async decide(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(loanRequestDecision)) b: z.infer<typeof loanRequestDecision>) {
    return { data: await this.disbursements.decide(ctx, id, b) };
  }
}
