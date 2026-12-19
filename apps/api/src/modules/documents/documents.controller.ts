import { Body, Controller, Get, Param, Post, Query, Res } from '@nestjs/common';
import { documentGenerateRequest, generatedDocumentListQuery, signedCopyRequest } from '@newwin/contracts';
import type { Response } from 'express';
import type { z } from 'zod';
import { Ctx, RequirePermission, type RequestContext } from '../../common/access';
import { UuidParam, ZodPipe } from '../../common/zod.pipe';
import { DocumentsService } from './documents.service';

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
    const out = await this.documents.renderCustomerApplicationPdf(ctx.principal!, id);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${out.filename}"`);
    res.setHeader('Cache-Control', 'no-store, private');
    res.send(out.bytes);
  }

  @Get('loans/:id/documents/loan-card.pdf')
  @RequirePermission('loan.read')
  async loanCardPdf(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Res() res: Response): Promise<void> {
    const out = await this.documents.renderLoanCardPdf(ctx.principal!, id);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${out.filename}"`);
    res.setHeader('Cache-Control', 'no-store, private');
    res.send(out.bytes);
  }
}
