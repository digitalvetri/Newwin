import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { verificationListQuery, verificationReviewRequest, verificationStartRequest } from '@newwin/contracts';
import type { z } from 'zod';
import { Ctx, RequirePermission, type RequestContext } from '../../common/access';
import { UuidParam, ZodPipe } from '../../common/zod.pipe';
import { VerificationsService } from './verifications.service';

/** §27.17 Verification. Agents see a check's status only; deciding a manual review is admin-only. */
@Controller('verifications')
export class VerificationsController {
  constructor(private readonly verifications: VerificationsService) {}

  @Get()
  @RequirePermission('verification.read')
  list(@Ctx() ctx: RequestContext, @Query(new ZodPipe(verificationListQuery)) q: z.infer<typeof verificationListQuery>) {
    return this.verifications.list(ctx.principal!, q);
  }

  @Post()
  @RequirePermission('verification.initiate')
  @HttpCode(202)
  async start(@Ctx() ctx: RequestContext, @Body(new ZodPipe(verificationStartRequest)) b: z.infer<typeof verificationStartRequest>) {
    return { data: await this.verifications.start(ctx, b) };
  }

  @Get(':id')
  @RequirePermission('verification.read')
  async get(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string) {
    return { data: await this.verifications.get(ctx.principal!, id) };
  }

  @Post(':id/retry')
  @RequirePermission('verification.initiate')
  @HttpCode(202)
  async retry(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string) {
    return { data: await this.verifications.retry(ctx, id) };
  }

  @Post(':id/review')
  @RequirePermission('verification.review')
  @HttpCode(200)
  async review(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(verificationReviewRequest)) b: z.infer<typeof verificationReviewRequest>) {
    return { data: await this.verifications.review(ctx, id, b) };
  }
}
