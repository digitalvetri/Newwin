import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import {
  applicationCreateRequest,
  applicationListQuery,
  applicationMembersRequest,
  applicationPatchRequest,
  applicationSubmitRequest,
  requestCorrectionRequest,
  responsibleAgentQuery,
  startReviewRequest,
} from '@newwin/contracts';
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

  @Post()
  @RequirePermission('application.write')
  async create(@Ctx() ctx: RequestContext, @Body(new ZodPipe(applicationCreateRequest)) b: z.infer<typeof applicationCreateRequest>) {
    return { data: await this.applications.create(ctx, b) };
  }

  /** Decision 0009: who a new application would belong to, so the admin's form can fill it in. Before :id. */
  @Get('responsible-agent')
  @RequirePermission('application.write')
  async responsibleAgent(@Ctx() ctx: RequestContext, @Query(new ZodPipe(responsibleAgentQuery)) q: z.infer<typeof responsibleAgentQuery>) {
    return { data: await this.applications.responsibleAgent(ctx.principal!, q) };
  }

  @Get(':id')
  @RequirePermission('application.read')
  async get(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string) {
    return { data: await this.applications.get(ctx.principal!, id) };
  }

  @Patch(':id')
  @RequirePermission('application.write')
  async patch(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(applicationPatchRequest)) b: z.infer<typeof applicationPatchRequest>) {
    return { data: await this.applications.patch(ctx, id, b) };
  }

  @Delete(':id')
  @RequirePermission('application.write')
  @HttpCode(204)
  async discardDraft(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string): Promise<void> {
    await this.applications.discardDraft(ctx, id);
  }

  @Put(':id/members')
  @RequirePermission('application.write')
  async members(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(applicationMembersRequest)) b: z.infer<typeof applicationMembersRequest>) {
    return { data: await this.applications.putMembers(ctx, id, b) };
  }

  @Post(':id/submit')
  @RequirePermission('application.write')
  @HttpCode(200)
  async submit(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(applicationSubmitRequest)) b: z.infer<typeof applicationSubmitRequest>) {
    return { data: await this.applications.submit(ctx, id, b.version) };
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
