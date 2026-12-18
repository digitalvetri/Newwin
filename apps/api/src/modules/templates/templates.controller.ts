import { Body, Controller, Get, HttpCode, Param, Post, Query, Res } from '@nestjs/common';
import { templateActivateRequest, templateCreateRequest, templateListQuery, templatePreviewRequest } from '@newwin/contracts';
import type { Response } from 'express';
import type { z } from 'zod';
import { Ctx, RequirePermission, type RequestContext } from '../../common/access';
import { UuidParam, ZodPipe } from '../../common/zod.pipe';
import { TemplatesService } from './templates.service';

/** Sandbox for the preview frame: no scripts, no outside requests, styles inline only. */
const FRAME_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'self'; base-uri 'none'; form-action 'none'; sandbox";

/** §27.26 Documents and templates. Admin only (template.manage). No editor screen in Slice 4. */
@Controller('templates')
export class TemplatesController {
  constructor(private readonly templates: TemplatesService) {}

  @Get()
  @RequirePermission('template.manage')
  async list(@Query(new ZodPipe(templateListQuery)) q: z.infer<typeof templateListQuery>) {
    return this.templates.list(q);
  }

  @Post()
  @RequirePermission('template.manage')
  async create(@Ctx() ctx: RequestContext, @Body(new ZodPipe(templateCreateRequest)) b: z.infer<typeof templateCreateRequest>) {
    return { data: await this.templates.create(ctx, b) };
  }

  /** §27.26 returns {html}. Not in §27.26: {"format":"pdf"} returns the same preview as a PDF. */
  @Post(':id/preview')
  @RequirePermission('template.manage')
  @HttpCode(200)
  async preview(@Param('id', UuidParam) id: string, @Body(new ZodPipe(templatePreviewRequest)) b: z.infer<typeof templatePreviewRequest>, @Res({ passthrough: true }) res: Response) {
    if (b.format === 'pdf') {
      const pdf = await this.templates.previewPdf(id);
      res.setHeader('Cache-Control', 'no-store, private');
      res.setHeader('Content-Disposition', 'inline; filename="preview.pdf"');
      res.type('application/pdf').send(pdf);
      return;
    }
    return { data: { html: await this.templates.previewHtml(id) } };
  }

  /**
   * Not in §27.26: the same preview as a page for the screen's sandboxed frame (§23.2 "shows
   * server-made HTML in a sandboxed frame"). Its own CSP allows inline styles and nothing else.
   */
  @Get(':id/preview-frame')
  @RequirePermission('template.manage')
  async frame(@Param('id', UuidParam) id: string, @Res() res: Response) {
    const html = await this.templates.previewHtml(id);
    res.setHeader('Content-Security-Policy', FRAME_CSP);
    res.setHeader('Cache-Control', 'no-store, private');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.type('text/html').send(html);
  }

  @Post(':id/activate')
  @RequirePermission('template.manage')
  @HttpCode(200)
  async activate(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(templateActivateRequest)) b: z.infer<typeof templateActivateRequest>) {
    return { data: await this.templates.activate(ctx, id, b) };
  }
}
