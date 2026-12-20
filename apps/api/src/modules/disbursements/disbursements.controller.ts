import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query } from '@nestjs/common';
import { disbursementAuthoriseRequest, disbursementListQuery, disbursementPrepareRequest, disbursementReadinessQuery, disbursementResultRequest, disbursementRetryRequest, disbursementReverseRequest } from '@newwin/contracts';
import type { z } from 'zod';
import { Ctx, RequirePermission, type RequestContext } from '../../common/access';
import { IdempotencyService } from '../../common/idempotency.service';
import { UuidParam, ZodPipe } from '../../common/zod.pipe';
import { DisbursementsService } from './disbursements.service';

/** §27.20 disbursements. Agents hold disbursement.read with "status only" scope. */
@Controller('disbursements')
export class DisbursementsController {
  constructor(private readonly disbursements: DisbursementsService) {}

  @Get()
  @RequirePermission('disbursement.read')
  list(@Ctx() ctx: RequestContext, @Query(new ZodPipe(disbursementListQuery)) q: z.infer<typeof disbursementListQuery>) {
    return this.disbursements.list(ctx.principal!, q);
  }

  /** Decision 0018: what is still needed before this loan can be paid. Declared before ':id'. */
  @Get('readiness')
  @RequirePermission('disbursement.prepare')
  async readiness(@Ctx() ctx: RequestContext, @Query(new ZodPipe(disbursementReadinessQuery)) q: z.infer<typeof disbursementReadinessQuery>) {
    return { data: await this.disbursements.readiness(ctx.principal!, q.loan_id) };
  }

  @Get(':id')
  @RequirePermission('disbursement.read')
  async get(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string) {
    return { data: await this.disbursements.get(ctx.principal!, id) };
  }

  @Post()
  @RequirePermission('disbursement.prepare')
  async prepare(@Ctx() ctx: RequestContext, @Body(new ZodPipe(disbursementPrepareRequest)) b: z.infer<typeof disbursementPrepareRequest>) {
    return { data: await this.disbursements.prepare(ctx, b) };
  }

  @Post(':id/authorise')
  @RequirePermission('disbursement.authorise')
  @HttpCode(200)
  async authorise(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(disbursementAuthoriseRequest)) b: z.infer<typeof disbursementAuthoriseRequest>) {
    return { data: await this.disbursements.authorise(ctx, id, b) };
  }

  @Post(':id/result')
  @RequirePermission('disbursement.prepare')
  @HttpCode(200)
  async result(
    @Ctx() ctx: RequestContext,
    @Param('id', UuidParam) id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body(new ZodPipe(disbursementResultRequest)) b: z.infer<typeof disbursementResultRequest>,
  ) {
    return { data: await this.disbursements.recordResult(ctx, id, IdempotencyService.key(key), b) };
  }

  @Post(':id/retry')
  @RequirePermission('disbursement.prepare')
  @HttpCode(200)
  async retry(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(disbursementRetryRequest)) b: z.infer<typeof disbursementRetryRequest>) {
    return { data: await this.disbursements.retry(ctx, id, b) };
  }

  @Post(':id/reverse')
  @RequirePermission('disbursement.authorise')
  @HttpCode(200)
  async reverse(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(disbursementReverseRequest)) b: z.infer<typeof disbursementReverseRequest>) {
    return { data: await this.disbursements.reverse(ctx, id, b) };
  }
}
