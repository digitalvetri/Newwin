import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { dashboardQuery, reportExportRequest, reportPageQuery } from '@newwin/contracts';
import type { z } from 'zod';
import { Ctx, RequirePermission, SignedIn, type RequestContext } from '../../common/access';
import { notFound } from '../../common/errors';
import { UuidParam, ZodPipe } from '../../common/zod.pipe';
import { DashboardService } from './dashboard.service';
import { ExportsService } from './exports.service';
import { ReportsService } from './reports.service';

/** §27.25 dashboards. Agent scope is applied inside the services (an agent sees only their loans). */
@Controller('dashboard')
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  @Get('summary')
  @RequirePermission('dashboard.view')
  async summary(@Ctx() ctx: RequestContext, @Query(new ZodPipe(dashboardQuery)) q: z.infer<typeof dashboardQuery>) {
    return { data: await this.dashboard.summary(ctx.principal!, q) };
  }

  @Get('widgets')
  @RequirePermission('dashboard.view')
  async widgets(@Ctx() ctx: RequestContext, @Query(new ZodPipe(dashboardQuery)) q: z.infer<typeof dashboardQuery>) {
    return { data: await this.dashboard.widgets(ctx.principal!, q) };
  }

  /** §6.4: the field agent's own dashboard. Not an agent: 404. */
  @Get('agent')
  @RequirePermission('dashboard.view')
  async agent(@Ctx() ctx: RequestContext) {
    if (!ctx.principal!.agentId) throw notFound();
    return { data: await this.dashboard.agent(ctx.principal!) };
  }
}

@Controller('reports')
export class ReportsController {
  constructor(
    private readonly reports: ReportsService,
    private readonly exports: ExportsService,
  ) {}

  @Get(':code')
  @RequirePermission('report.run')
  async run(@Ctx() ctx: RequestContext, @Param('code') code: string, @Query(new ZodPipe(reportPageQuery)) q: z.infer<typeof reportPageQuery>) {
    const { sort, dir, limit, offset, ...filters } = q;
    return { data: await this.reports.run(ctx.principal!, code, filters, { sort, dir, limit, offset }) };
  }

  @Post(':code/export')
  @HttpCode(202)
  @RequirePermission('report.export')
  async export(@Ctx() ctx: RequestContext, @Param('code') code: string, @Body(new ZodPipe(reportExportRequest)) b: z.infer<typeof reportExportRequest>) {
    return { data: await this.exports.request(ctx, code, b) };
  }
}

/** §27.25 GET /jobs/{id}: signed in; own jobs only. */
@Controller('jobs')
export class JobsController {
  constructor(private readonly exports: ExportsService) {}

  @Get(':id')
  @SignedIn()
  async job(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string) {
    return { data: await this.exports.job(ctx, id) };
  }
}
