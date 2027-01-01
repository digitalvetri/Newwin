import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { applicationListQuery, requestCorrectionRequest, startReviewRequest } from '@newwin/contracts';
import type { z } from 'zod';
import { Ctx, RequirePermission, type RequestContext } from '../../common/access';
import { UuidParam, ZodPipe } from '../../common/zod.pipe';
import { ApplicationsService } from './applications.service';

/** §27.16 Applications, plus start-review and request-correction from §27.18 (decision 0003). */
@Controller('applications')
export class ApplicationsController {
  constructor(private readonly applications: ApplicationsService) {}

  @Get()
  @RequirePermission('application.read')
  list(@Ctx() ctx: RequestContext, @Query(new ZodPipe(applicationListQuery)) q: z.infer<typeof applicationListQuery>) {
    return this.applications.list(ctx.principal!, q);
  }

  @Get(':id')
  @RequirePermission('application.read')
  async get(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string) {
    return { data: await this.applications.get(ctx.principal!, id) };
  }

  @Get(':id/history')
  @RequirePermission('application.read')
  history(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string) {
    return this.applications.history(ctx.principal!, id);
  }

  @Post(':id/start-review')
  @RequirePermission('approval.decide')
  @HttpCode(200)
  async startReview(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(startReviewRequest)) b: z.infer<typeof startReviewRequest>) {
    return { data: await this.applications.startReview(ctx, id, b.version) };
  }

  @Post(':id/request-correction')
  @RequirePermission('approval.decide')
  @HttpCode(200)
  async requestCorrection(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(requestCorrectionRequest)) b: z.infer<typeof requestCorrectionRequest>) {
    return { data: await this.applications.requestCorrection(ctx, id, b) };
  }
}
