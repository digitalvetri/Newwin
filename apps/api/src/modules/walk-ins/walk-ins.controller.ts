import { Body, Controller, Get, HttpCode, Param, Post, Put, Query, Req } from '@nestjs/common';
import { aadhaarReadQuery, aadhaarScanRequest, aadhaarUploadQuery, creditPullRequest, idCardRequest, mobileMatchRequest, walkInConvertRequest, walkInCreateRequest, walkInListQuery, walkInReviewRequest, walkInSubmitRequest, tryLoanQuery } from '@newwin/contracts';
import type { z } from 'zod';
import { Ctx, CurrentPrincipal, RequirePermission, type AppRequest, type Principal, type RequestContext } from '../../common/access';
import { UuidParam, ZodPipe } from '../../common/zod.pipe';
import { documentPassword } from '../../common/document-password';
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
    const password = documentPassword(req);
    const consent = req.headers['x-aadhaar-consent'];
    return this.walkIns.readAadhaar(ctx, q.part, req.body, password, typeof consent === 'string' ? consent : undefined);
  }

  /** The QR a camera read (C-04). Stores nothing. */
  @Post('scan')
  @HttpCode(200)
  @RequirePermission('verification.initiate')
  scan(@Ctx() ctx: RequestContext, @Body(new ZodPipe(aadhaarScanRequest)) b: z.infer<typeof aadhaarScanRequest>, @Req() req: AppRequest) {
    const consent = req.headers['x-aadhaar-consent'];
    return this.walkIns.scan(ctx, b.qr_text, typeof consent === 'string' ? consent : undefined);
  }

  @Post('mobile-match')
  @HttpCode(200)
  @RequirePermission('verification.initiate')
  mobileMatch(@Body(new ZodPipe(mobileMatchRequest)) b: z.infer<typeof mobileMatchRequest>) {
    return { data: this.walkIns.mobileMatch(b) };
  }

  /** Can they repay this loan (C-05)? Nothing is saved. */
  @Get(':id/try-loan')
  @RequirePermission('verification.read')
  async tryLoan(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Query(new ZodPipe(tryLoanQuery)) q: z.infer<typeof tryLoanQuery>) {
    return { data: await this.walkIns.tryLoan(ctx, id, q) };
  }

  @Get(':id')
  @RequirePermission('verification.read')
  async get(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string) {
    return { data: await this.walkIns.get(ctx, id) };
  }

  /**
   * The body is the raw file (app.factory mounts a 10 MB raw parser on this path only). A PDF
   * password comes in the X-Document-Password header, never in the URL, and is never logged.
   */
  @Put(':id/aadhaar')
  @RequirePermission('verification.initiate')
  async upload(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Query(new ZodPipe(aadhaarUploadQuery)) q: z.infer<typeof aadhaarUploadQuery>, @Req() req: AppRequest) {
    const password = documentPassword(req);
    return { data: await this.walkIns.uploadAadhaar(ctx, id, q.part, req.body, password) };
  }

  @Post(':id/aadhaar/submit')
  @RequirePermission('verification.initiate')
  @HttpCode(202)
  async submit(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(walkInSubmitRequest)) b: z.infer<typeof walkInSubmitRequest>) {
    return { data: await this.walkIns.submit(ctx, id, b.photo_matches) };
  }

  @Put(':id/id-card')
  @RequirePermission('verification.initiate')
  async idCard(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(idCardRequest)) b: z.infer<typeof idCardRequest>) {
    return { data: await this.walkIns.putIdCard(ctx, id, b) };
  }

  /** Raw PDF body, like the Aadhaar upload; the password in X-Document-Password. */
  @Post(':id/bank-statement')
  @RequirePermission('verification.initiate')
  async statement(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Req() req: AppRequest) {
    return { data: await this.walkIns.addStatement(ctx, id, req.body, documentPassword(req)) };
  }

  @Post(':id/credit-report/pull')
  @RequirePermission('verification.paid')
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
