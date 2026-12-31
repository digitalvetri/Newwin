import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { approvalQueueQuery, approvePreviewRequest, approveRequest, rejectRequest, remarkRequest } from '@newwin/contracts';
import type { z } from 'zod';
import { Ctx, RequirePermission, type RequestContext } from '../../common/access';
import { UuidParam, ZodPipe } from '../../common/zod.pipe';
import { ApprovalsService } from './approvals.service';

/** §27.18 approval queue, workspace and decisions. Admin only (approval.decide has no agent scope). */
@Controller()
export class ApprovalsController {
  constructor(private readonly approvals: ApprovalsService) {}

  @Get('approvals/queue')
  @RequirePermission('approval.read')
  queue(@Ctx() ctx: RequestContext, @Query(new ZodPipe(approvalQueueQuery)) q: z.infer<typeof approvalQueueQuery>) {
    return this.approvals.queue(ctx.principal!, q);
  }

  @Get('approvals/:applicationId')
  @RequirePermission('approval.read')
  async workspace(@Ctx() ctx: RequestContext, @Param('applicationId', UuidParam) id: string) {
    return { data: await this.approvals.workspace(ctx, id) };
  }

  /** What the borrowers would pay for these amounts. Saves nothing. */
  @Post('approvals/:applicationId/preview')
  @RequirePermission('approval.read')
  @HttpCode(200)
  async preview(@Ctx() ctx: RequestContext, @Param('applicationId', UuidParam) id: string, @Body(new ZodPipe(approvePreviewRequest)) b: z.infer<typeof approvePreviewRequest>) {
    return { data: await this.approvals.preview(ctx, id, b) };
  }

  @Post('applications/:id/approve')
  @RequirePermission('approval.decide')
  @HttpCode(200)
  async approve(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(approveRequest)) b: z.infer<typeof approveRequest>) {
    return { data: await this.approvals.approve(ctx, id, b) };
  }

  @Post('applications/:id/reject')
  @RequirePermission('approval.decide')
  @HttpCode(200)
  async reject(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(rejectRequest)) b: z.infer<typeof rejectRequest>) {
    return { data: await this.approvals.reject(ctx, id, b) };
  }

  @Post('applications/:id/remarks')
  @RequirePermission('approval.decide')
  async remark(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(remarkRequest)) b: z.infer<typeof remarkRequest>) {
    return { data: await this.approvals.remark(ctx, id, b.text) };
  }
}
