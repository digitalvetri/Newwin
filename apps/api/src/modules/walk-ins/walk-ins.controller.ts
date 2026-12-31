import { Body, Controller, Get, HttpCode, Param, Post, Put, Query, Req } from '@nestjs/common';
import { aadhaarReadQuery, aadhaarUploadQuery, creditPullRequest, walkInConvertRequest, walkInCreateRequest, walkInListQuery, walkInPanRequest, walkInReviewRequest, walkInSubmitRequest } from '@newwin/contracts';
import type { z } from 'zod';
import { Ctx, CurrentPrincipal, RequirePermission, type AppRequest, type Principal, type RequestContext } from '../../common/access';
import { UuidParam, ZodPipe } from '../../common/zod.pipe';
import { WalkInsService } from './walk-ins.service';

/** Walk-in verification before registration (decision 0011). */
@Controller('walk-ins')
export class WalkInsController {
  constructor(private readonly walkIns: WalkInsService) {}

  @Get()
  @RequirePermission('verification.read')
  list(@CurrentPrincipal() p: Principal, @Query(new ZodPipe(walkInListQuery)) q: z.infer<typeof walkInListQuery>) {
    return this.walkIns.list(p, q);
  }

  @Post()
  @RequirePermission('verification.initiate')
  async create(@Ctx() ctx: RequestContext, @Body(new ZodPipe(walkInCreateRequest)) b: z.infer<typeof walkInCreateRequest>) {
    return { data: await this.walkIns.create(ctx, b) };
  }

  /**
   * Reads the details printed on one Aadhaar side before the walk-in exists (decision 0012). Raw
   * file body; the person's consent is confirmed in X-Aadhaar-Consent: given. Stores nothing.
   */
  @Post('read-aadhaar')
  @HttpCode(200)
  @RequirePermission('verification.initiate')
  async read(@Ctx() ctx: RequestContext, @Query(new ZodPipe(aadhaarReadQuery)) q: z.infer<typeof aadhaarReadQuery>, @Req() req: AppRequest) {
    const raw = req.headers['x-document-password'];
    const password = typeof raw === 'string' && raw.length > 0 && raw.length <= 64 ? raw : undefined;
    const consent = req.headers['x-aadhaar-consent'];
    return this.walkIns.readAadhaar(ctx, q.part, req.body, password, typeof consent === 'string' ? consent : undefined);
  }

  @Get(':id')
  @RequirePermission('verification.read')
  async get(@CurrentPrincipal() p: Principal, @Param('id', UuidParam) id: string) {
    return { data: await this.walkIns.get(p, id) };
  }

  /**
   * The body is the raw file (app.factory mounts a 10 MB raw parser on this path only). A PDF
   * password comes in the X-Document-Password header, never in the URL, and is never logged.
   */
  @Put(':id/aadhaar')
  @RequirePermission('verification.initiate')
  async upload(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Query(new ZodPipe(aadhaarUploadQuery)) q: z.infer<typeof aadhaarUploadQuery>, @Req() req: AppRequest) {
    const raw = req.headers['x-document-password'];
    const password = typeof raw === 'string' && raw.length > 0 && raw.length <= 64 ? raw : undefined;
    return { data: await this.walkIns.uploadAadhaar(ctx, id, q.part, req.body, password) };
  }

  @Post(':id/aadhaar/submit')
  @RequirePermission('verification.initiate')
  @HttpCode(202)
  async submit(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(walkInSubmitRequest)) b: z.infer<typeof walkInSubmitRequest>) {
    return { data: await this.walkIns.submit(ctx, id, b.photo_matches) };
  }

  @Put(':id/pan')
  @RequirePermission('verification.initiate')
  async pan(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(walkInPanRequest)) b: z.infer<typeof walkInPanRequest>) {
    return { data: await this.walkIns.putPan(ctx, id, b) };
  }

  @Post(':id/credit-report/pull')
  @RequirePermission('verification.initiate')
  @HttpCode(200)
  async pullCredit(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(creditPullRequest)) b: z.infer<typeof creditPullRequest>) {
    return { data: await this.walkIns.pullCredit(ctx, id, b) };
  }

  @Post(':id/aadhaar/review')
  @RequirePermission('verification.review')
  @HttpCode(200)
  async review(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(walkInReviewRequest)) b: z.infer<typeof walkInReviewRequest>) {
    return { data: await this.walkIns.review(ctx, id, b) };
  }

  @Post(':id/convert')
  @RequirePermission('customer.write')
  async convert(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(walkInConvertRequest)) b: z.infer<typeof walkInConvertRequest>) {
    return this.walkIns.convert(ctx, id, b);
  }
}
