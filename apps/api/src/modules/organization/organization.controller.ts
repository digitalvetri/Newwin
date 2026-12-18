import { Body, Controller, Get, Param, ParseIntPipe, Patch, Post, Put, Query } from '@nestjs/common';
import {
  branchCreateRequest,
  branchPatchRequest,
  centerCreateRequest,
  centerPatchRequest,
  holidaysPutRequest,
  listQuery,
  organizationPatchRequest,
} from '@newwin/contracts';
import { z } from 'zod';
import { Ctx, CurrentPrincipal, RequirePermission, type Principal, type RequestContext } from '../../common/access';
import { AppError } from '../../common/errors';
import { UuidParam, ZodPipe } from '../../common/zod.pipe';
import { OrganizationService } from './organization.service';

const branchQuery = listQuery.extend({ status: z.enum(['active', 'inactive']).optional() });
const centerQuery = listQuery.extend({ branch_id: z.uuid().optional() });
const holidayQuery = z.object({ branch_id: z.uuid().optional() });

class YearPipe extends ParseIntPipe {
  override async transform(value: string, metadata: Parameters<ParseIntPipe['transform']>[1]) {
    const year = await super.transform(value, metadata).catch(() => NaN);
    if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new AppError(422, 'validation_failed', { errors: [{ field: 'year', message: 'Enter a year such as 2027' }] });
    return year;
  }
}

/** §27.6 Branches, §27.7 Centers, and the organization and holiday parts of §27.28. */
@Controller()
export class OrganizationController {
  constructor(private readonly org: OrganizationService) {}

  @Get('organizations')
  @RequirePermission('settings.manage')
  async organizations() {
    const rows = await this.org.listOrganizations();
    return { data: rows, meta: { next_cursor: null, total: rows.length } };
  }

  @Patch('organizations/:id')
  @RequirePermission('settings.manage')
  async patchOrganization(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(organizationPatchRequest)) b: z.infer<typeof organizationPatchRequest>) {
    return { data: await this.org.patchOrganization(ctx, id, b) };
  }

  @Get('branches')
  @RequirePermission('branch.read')
  branches(@CurrentPrincipal() p: Principal, @Query(new ZodPipe(branchQuery)) q: z.infer<typeof branchQuery>) {
    return this.org.listBranches(p, q);
  }

  @Get('branches/:id')
  @RequirePermission('branch.read')
  async branch(@CurrentPrincipal() p: Principal, @Param('id', UuidParam) id: string) {
    return { data: await this.org.getBranch(p, id) };
  }

  @Post('branches')
  @RequirePermission('branch.manage')
  async createBranch(@Ctx() ctx: RequestContext, @Body(new ZodPipe(branchCreateRequest)) b: z.infer<typeof branchCreateRequest>) {
    return { data: await this.org.createBranch(ctx, b) };
  }

  @Patch('branches/:id')
  @RequirePermission('branch.manage')
  async patchBranch(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(branchPatchRequest)) b: z.infer<typeof branchPatchRequest>) {
    return { data: await this.org.patchBranch(ctx, id, b) };
  }

  @Get('centers')
  @RequirePermission('branch.read')
  centers(@CurrentPrincipal() p: Principal, @Query(new ZodPipe(centerQuery)) q: z.infer<typeof centerQuery>) {
    return this.org.listCenters(p, q);
  }

  @Get('centers/:id')
  @RequirePermission('branch.read')
  async center(@CurrentPrincipal() p: Principal, @Param('id', UuidParam) id: string) {
    return { data: await this.org.getCenter(p, id) };
  }

  @Post('centers')
  @RequirePermission('branch.manage')
  async createCenter(@Ctx() ctx: RequestContext, @Body(new ZodPipe(centerCreateRequest)) b: z.infer<typeof centerCreateRequest>) {
    return { data: await this.org.createCenter(ctx, b) };
  }

  @Patch('centers/:id')
  @RequirePermission('branch.manage')
  async patchCenter(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(centerPatchRequest)) b: z.infer<typeof centerPatchRequest>) {
    return { data: await this.org.patchCenter(ctx, id, b) };
  }

  @Get('holidays/:year')
  @RequirePermission('settings.manage')
  async holidays(@Param('year', YearPipe) year: number, @Query(new ZodPipe(holidayQuery)) q: z.infer<typeof holidayQuery>) {
    const rows = await this.org.listHolidays(year, q.branch_id ?? null);
    return { data: rows, meta: { next_cursor: null, total: rows.length } };
  }

  @Put('holidays/:year')
  @RequirePermission('settings.manage')
  async putHolidays(@Ctx() ctx: RequestContext, @Param('year', YearPipe) year: number, @Body(new ZodPipe(holidaysPutRequest)) b: z.infer<typeof holidaysPutRequest>) {
    return { data: await this.org.putHolidays(ctx, year, b.branch_id, b.dates) };
  }
}
