import { Body, Controller, Get, HttpCode, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import { documentAttachRequest, documentListQuery, uploadUrlRequest, viewLinkRequest } from '@newwin/contracts';
import type { Response } from 'express';
import type { z } from 'zod';
import { Ctx, RequirePermission, type AppRequest, type RequestContext } from '../../common/access';
import { UuidParam, ZodPipe } from '../../common/zod.pipe';
import { FilesService } from './files.service';

/** §27.11 Customer documents and private files. */
@Controller()
export class FilesController {
  constructor(private readonly files: FilesService) {}

  @Post('files/upload-url')
  @RequirePermission('document.upload')
  @HttpCode(200)
  uploadUrl(@Ctx() ctx: RequestContext, @Body(new ZodPipe(uploadUrlRequest)) b: z.infer<typeof uploadUrlRequest>) {
    return { data: this.files.issueUploadLink(ctx, b) };
  }

  /** The body is raw bytes (app.factory mounts a 10 MB raw parser on this path only). */
  @Put('files/upload/:token')
  @RequirePermission('document.upload')
  async upload(@Ctx() ctx: RequestContext, @Param('token') token: string, @Req() req: AppRequest) {
    return { data: await this.files.receiveUpload(ctx, token, req.body) };
  }

  @Post('customers/:id/documents')
  @RequirePermission('document.upload')
  async attach(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(documentAttachRequest)) b: z.infer<typeof documentAttachRequest>) {
    return { data: await this.files.attachDocument(ctx, id, b) };
  }

  @Get('customers/:id/documents')
  @RequirePermission('document.view')
  list(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Query(new ZodPipe(documentListQuery)) q: z.infer<typeof documentListQuery>) {
    return this.files.listDocuments(ctx.principal!, id, q.include_old === 'true');
  }

  @Post('files/:id/view-link')
  @RequirePermission('document.view')
  @HttpCode(200)
  async viewLink(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(viewLinkRequest)) b: z.infer<typeof viewLinkRequest>) {
    return { data: await this.files.issueViewLink(ctx, id, b.purpose) };
  }

  @Get('files/content/:token')
  @RequirePermission('document.view')
  async content(@Ctx() ctx: RequestContext, @Param('token') token: string, @Res() res: Response) {
    const f = await this.files.openContent(ctx, token);
    res.setHeader('Cache-Control', 'no-store, private');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `inline; filename="${f.name.replace(/[^\w. ()-]/g, '_')}"`);
    res.type(f.mime).send(f.bytes);
  }
}
