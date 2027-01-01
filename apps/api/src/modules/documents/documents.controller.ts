import { Body, Controller, Get, Param, Post, Query, Res } from '@nestjs/common';
import { documentGenerateRequest, generatedDocumentListQuery, signedCopyRequest } from '@newwin/contracts';
import type { Response } from 'express';
import type { z } from 'zod';
import { Ctx, RequirePermission, type RequestContext } from '../../common/access';
import { UuidParam, ZodPipe } from '../../common/zod.pipe';
import { DocumentsService } from './documents.service';

function sendPdf(res: Response, out: { bytes: Buffer; filename: string }) {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${out.filename}"`);
  res.setHeader('Cache-Control', 'no-store, private');
  res.send(out.bytes);
}

/** §27.23 generated documents and signed copies. */
@Controller()
export class DocumentsController {
  constructor(private readonly documents: DocumentsService) {}

  @Post('documents/generate')
  @RequirePermission('generated_document.create')
  async generate(@Ctx() ctx: RequestContext, @Body(new ZodPipe(documentGenerateRequest)) b: z.infer<typeof documentGenerateRequest>) {
    return { data: await this.documents.generate(ctx, b.template_code, b.loan_id) };
  }

  @Get('documents/generated')
  @RequirePermission('loan.read')
  list(@Ctx() ctx: RequestContext, @Query(new ZodPipe(generatedDocumentListQuery)) q: z.infer<typeof generatedDocumentListQuery>) {
    return this.documents.list(ctx.principal!, q);
  }

  @Post('documents/generated/:id/signed-copies')
  @RequirePermission('document.upload')
  async signedCopy(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(signedCopyRequest)) b: z.infer<typeof signedCopyRequest>) {
    return { data: await this.documents.addSignedCopy(ctx, id, b) };
  }

  @Get('customers/:id/documents/application-form.pdf')
  @RequirePermission('customer.read')
  async customerApplicationFormPdf(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Res() res: Response): Promise<void> {
    sendPdf(res, await this.documents.renderCustomerApplicationPdf(ctx.principal!, id));
  }

  @Get('loans/:id/documents/loan-card.pdf')
  @RequirePermission('loan.read')
  async loanCardPdf(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Res() res: Response): Promise<void> {
    sendPdf(res, await this.documents.renderLoanCardPdf(ctx.principal!, id));
  }

  /** C-26: the card on the screen, filled from the payments at this moment. */
  @Get('loans/:id/card')
  @RequirePermission('loan.read')
  async loanCard(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string) {
    return { data: await this.documents.card(ctx.principal!, id) };
  }

  /** C-24: every form of an application, per member, and the group form. */
  @Get('applications/:id/forms')
  @RequirePermission('loan.read')
  async forms(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string) {
    return { data: await this.documents.applicationForms(ctx.principal!, id) };
  }

  /** Makes only the forms that are missing or failed. */
  @Post('applications/:id/forms')
  @RequirePermission('generated_document.create')
  async makeForms(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string) {
    return { data: await this.documents.makeMissing(ctx, id) };
  }

  @Get('applications/:id/forms/all.pdf')
  @RequirePermission('loan.read')
  async printAll(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Res() res: Response): Promise<void> {
    sendPdf(res, await this.documents.printAll(ctx, id));
  }

  @Get('applications/:id/members/:memberId/loan-card.pdf')
  @RequirePermission('loan.read')
  async memberCardPdf(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Param('memberId', UuidParam) memberId: string, @Res() res: Response): Promise<void> {
    sendPdf(res, await this.documents.renderMemberCardPdf(ctx.principal!, id, memberId));
  }

  @Get('documents/generated/:id/paper.pdf')
  @RequirePermission('loan.read')
  async paper(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Res() res: Response): Promise<void> {
    sendPdf(res, await this.documents.openPaper(ctx, id));
  }
}
