import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { policyApproveRequest, policyCreateRequest, policyListQuery, policyPreviewRequest } from '@newwin/contracts';
import type { z } from 'zod';
import { Ctx, RequirePermission, type RequestContext } from '../../common/access';
import { UuidParam, ZodPipe } from '../../common/zod.pipe';
import { PoliciesService } from './policies.service';

/** §27.15 interest policies. */
@Controller('policies')
export class PoliciesController {
  constructor(private readonly policies: PoliciesService) {}

  @Get()
  @RequirePermission('policy.manage')
  list(@Query(new ZodPipe(policyListQuery)) q: z.infer<typeof policyListQuery>) {
    return this.policies.list(q);
  }

  /** Before `:id`, so "preview" is never read as an ID. */
  @Post('preview')
  @RequirePermission('application.read')
  @HttpCode(200)
  async preview(@Ctx() ctx: RequestContext, @Body(new ZodPipe(policyPreviewRequest)) b: z.infer<typeof policyPreviewRequest>) {
    return { data: await this.policies.preview(ctx.principal!, b) };
  }

  @Get(':id')
  @RequirePermission('policy.manage')
  async get(@Param('id', UuidParam) id: string) {
    return { data: await this.policies.get(id) };
  }

  @Post()
  @RequirePermission('policy.manage')
  async create(@Ctx() ctx: RequestContext, @Body(new ZodPipe(policyCreateRequest)) b: z.infer<typeof policyCreateRequest>) {
    return { data: await this.policies.create(ctx, b) };
  }

  @Post(':id/approve')
  @RequirePermission('policy.manage')
  @HttpCode(200)
  async approve(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(policyApproveRequest)) b: z.infer<typeof policyApproveRequest>) {
    return { data: await this.policies.approve(ctx, id, b) };
  }
}
