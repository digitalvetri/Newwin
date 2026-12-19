import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { aadhaarSecureQrRequest, uidaiOfflineEkycRequest, verificationListQuery, verificationReviewRequest, verificationStartRequest } from '@newwin/contracts';
import type { z } from 'zod';
import { Ctx, RequirePermission, type RequestContext } from '../../common/access';
import { UuidParam, ZodPipe } from '../../common/zod.pipe';
import { SecureQrService } from './secure-qr.service';
import { UidaiOfflineEkycService } from './uidai.service';
import { VerificationsService } from './verifications.service';

/** §27.17 Verification. Agents receive status only. */
@Controller('verifications')
export class VerificationsController {
  constructor(
    private readonly verifications: VerificationsService,
    private readonly uidai: UidaiOfflineEkycService,
    private readonly secureQr: SecureQrService,
  ) {}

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

  @Post('aadhaar/uidai-offline-ekyc')
  @RequirePermission('verification.initiate')
  @HttpCode(200)
  async uidaiOfflineEkyc(@Ctx() ctx: RequestContext, @Body(new ZodPipe(uidaiOfflineEkycRequest)) b: z.infer<typeof uidaiOfflineEkycRequest>) {
    return { data: await this.uidai.submit(ctx, b) };
  }

  @Post('aadhaar/secure-qr')
  @RequirePermission('verification.initiate')
  @HttpCode(200)
  async aadhaarSecureQr(@Ctx() ctx: RequestContext, @Body(new ZodPipe(aadhaarSecureQrRequest)) b: z.infer<typeof aadhaarSecureQrRequest>) {
    return { data: await this.secureQr.submit(ctx, b) };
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
