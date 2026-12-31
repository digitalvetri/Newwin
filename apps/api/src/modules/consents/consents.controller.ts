import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { consentRequest, consentWithdrawRequest } from '@newwin/contracts';
import type { z } from 'zod';
import { Ctx, RequirePermission, type RequestContext } from '../../common/access';
import { UuidParam, ZodPipe } from '../../common/zod.pipe';
import { ConsentsService } from './consents.service';

/** §27.10 Consents. */
@Controller('consents')
export class ConsentsController {
  constructor(private readonly consents: ConsentsService) {}

  /** Not in §27.10's list: the screen needs the current version to show. Read-only: whoever may see a customer. */
  @Get('notices')
  @RequirePermission('customer.read')
  async notices() {
    return { data: await this.consents.notices() };
  }

  @Post()
  @RequirePermission('customer.write')
  async record(@Ctx() ctx: RequestContext, @Body(new ZodPipe(consentRequest)) b: z.infer<typeof consentRequest>) {
    return { data: await this.consents.record(ctx, b) };
  }

  @Post(':id/withdraw')
  @RequirePermission('customer.write')
  @HttpCode(200)
  async withdraw(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(consentWithdrawRequest)) b: z.infer<typeof consentWithdrawRequest>) {
    return { data: await this.consents.withdraw(ctx, id, b.reason) };
  }
}
