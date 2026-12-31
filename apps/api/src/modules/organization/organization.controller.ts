import { Body, Controller, Get, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { branchCreateRequest, branchPatchRequest, centerCreateRequest, centerPatchRequest, companyRequest, listQuery } from '@newwin/contracts';
import { z } from 'zod';
import { Ctx, CurrentPrincipal, RequirePermission, type Principal, type RequestContext } from '../../common/access';
import { UuidParam, ZodPipe } from '../../common/zod.pipe';
import { CompanyService } from './company.service';
import { OrganizationService } from './organization.service';

const status = z.enum(['active', 'inactive']).optional();
const branchQuery = listQuery.extend({ status });
const centerQuery = listQuery.extend({ branch_id: z.uuid().optional(), status });

/** §27.6 Branches, §27.7 Centers, and the company details (NEWWIN_FINAL C-09, C-10). */
@Controller()
export class OrganizationController {
  constructor(
    private readonly org: OrganizationService,
    private readonly company: CompanyService,
  ) {}

  @Get('company')
  @RequirePermission('company.read')
  async details(@CurrentPrincipal() p: Principal) {
    return { data: await this.company.get(p) };
  }

  @Put('company')
  @RequirePermission('settings.manage')
  async save(@Ctx() ctx: RequestContext, @Body(new ZodPipe(companyRequest)) b: z.infer<typeof companyRequest>) {
    return { data: await this.company.save(ctx, b) };
  }

  @Get('branches')
  @RequirePermission('branch.read')
  branches(@CurrentPrincipal() p: Principal, @Query(new ZodPipe(branchQuery)) q: z.infer<typeof branchQuery>) {
    return this.org.listBranches(p, q);
  }

  @Get('branches/:id')
  @RequirePermission('branch.read')
  async branch(@Param('id', UuidParam) id: string) {
    return { data: await this.org.getBranch(id) };
  }

  @Get('branches/:id/centers')
  @RequirePermission('branch.manage')
  async branchCenters(@Param('id', UuidParam) id: string) {
    return { data: await this.org.branchCenters(id) };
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
  @RequirePermission('center.manage')
  async createCenter(@Ctx() ctx: RequestContext, @Body(new ZodPipe(centerCreateRequest)) b: z.infer<typeof centerCreateRequest>) {
    return { data: await this.org.createCenter(ctx, b) };
  }

  @Patch('centers/:id')
  @RequirePermission('center.manage')
  async patchCenter(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(centerPatchRequest)) b: z.infer<typeof centerPatchRequest>) {
    return { data: await this.org.patchCenter(ctx, id, b) };
  }
}
