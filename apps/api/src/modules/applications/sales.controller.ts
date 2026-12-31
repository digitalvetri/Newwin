import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { salePeopleQuery, saleSaveRequest, saleSendRequest, saleStartRequest } from '@newwin/contracts';
import type { z } from 'zod';
import { Ctx, RequirePermission, type RequestContext } from '../../common/access';
import { UuidParam, ZodPipe } from '../../common/zod.pipe';
import { SalesService } from './sales.service';

/** The loan form of C-22: one page, saved as it is typed, sent with one button. */
@Controller('sales')
export class SalesController {
  constructor(private readonly sales: SalesService) {}

  @Get()
  @RequirePermission('application.read')
  list(@Ctx() ctx: RequestContext) {
    return this.sales.list(ctx.principal!);
  }

  @Post()
  @RequirePermission('application.write')
  async start(@Ctx() ctx: RequestContext, @Body(new ZodPipe(saleStartRequest)) b: z.infer<typeof saleStartRequest>) {
    return { data: await this.sales.start(ctx, b.kind) };
  }

  @Get(':id')
  @RequirePermission('application.read')
  async get(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string) {
    return { data: await this.sales.get(ctx.principal!, id) };
  }

  @Put(':id')
  @RequirePermission('application.write')
  async save(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(saleSaveRequest)) b: z.infer<typeof saleSaveRequest>) {
    return { data: await this.sales.save(ctx, id, b) };
  }

  @Delete(':id')
  @RequirePermission('application.write')
  @HttpCode(204)
  async drop(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string): Promise<void> {
    await this.sales.drop(ctx, id);
  }

  @Get(':id/people')
  @RequirePermission('application.write')
  people(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Query(new ZodPipe(salePeopleQuery)) q: z.infer<typeof salePeopleQuery>) {
    return this.sales.people(ctx.principal!, id, q);
  }

  @Post(':id/submit')
  @RequirePermission('application.write')
  @HttpCode(200)
  async submit(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(saleSendRequest)) b: z.infer<typeof saleSendRequest>) {
    return { data: await this.sales.submit(ctx, id, b.version) };
  }
}
