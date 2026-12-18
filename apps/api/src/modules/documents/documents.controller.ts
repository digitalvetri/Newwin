import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { documentGenerateRequest, generatedDocumentListQuery, signedCopyRequest } from '@newwin/contracts';
import type { z } from 'zod';
import { Ctx, RequirePermission, type RequestContext } from '../../common/access';
import { UuidParam, ZodPipe } from '../../common/zod.pipe';
import { DocumentsService } from './documents.service';

/** §27.23 generated documents and signed copies. */
@Controller('documents')
export class DocumentsController {
  constructor(private readonly documents: DocumentsService) {}

  @Post('generate')
  @RequirePermission('generated_document.create')
  async generate(@Ctx() ctx: RequestContext, @Body(new ZodPipe(documentGenerateRequest)) b: z.infer<typeof documentGenerateRequest>) {
    return { data: await this.documents.generate(ctx, b.template_code, b.loan_id) };
  }

  @Get('generated')
  @RequirePermission('loan.read')
  list(@Ctx() ctx: RequestContext, @Query(new ZodPipe(generatedDocumentListQuery)) q: z.infer<typeof generatedDocumentListQuery>) {
    return this.documents.list(ctx.principal!, q);
  }

  @Post('generated/:id/signed-copies')
  @RequirePermission('document.upload')
  async signedCopy(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(signedCopyRequest)) b: z.infer<typeof signedCopyRequest>) {
    return { data: await this.documents.addSignedCopy(ctx, id, b) };
  }
}
