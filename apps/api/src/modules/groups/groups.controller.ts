import { Body, Controller, Get, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { cgtRequest, grtDateRequest, grtListQuery, grtSaveRequest, groupListQuery, groupPatchRequest, housePinRequest, leaderRequest } from '@newwin/contracts';
import type { z } from 'zod';
import { Ctx, RequirePermission, type RequestContext } from '../../common/access';
import { UuidParam, ZodPipe } from '../../common/zod.pipe';
import { CustomersService } from '../customers/customers.service';
import { GroupsService } from './groups.service';
import { GrtService } from './grt.service';

/** §27.12 Groups: a group is made by "Submit application" (sales), so there is no way to make one here. */
@Controller('groups')
export class GroupsController {
  constructor(private readonly groups: GroupsService) {}

  @Get()
  @RequirePermission('group.read')
  list(@Ctx() ctx: RequestContext, @Query(new ZodPipe(groupListQuery)) q: z.infer<typeof groupListQuery>) {
    return this.groups.list(ctx.principal!, q);
  }

  @Get(':id')
  @RequirePermission('group.read')
  async get(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string) {
    return { data: await this.groups.get(ctx.principal!, id) };
  }

  @Patch(':id')
  @RequirePermission('group.write')
  async patch(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(groupPatchRequest)) b: z.infer<typeof groupPatchRequest>) {
    return { data: await this.groups.patch(ctx, id, b) };
  }

  @Put(':id/leader')
  @RequirePermission('group.write')
  async leader(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(leaderRequest)) b: z.infer<typeof leaderRequest>) {
    return { data: await this.groups.setLeader(ctx, id, b.customer_id) };
  }

  /** The one leader of the whole center, chosen from this group's members (C-20). */
  @Put(':id/center-leader')
  @RequirePermission('group.write')
  async centerLeader(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(leaderRequest)) b: z.infer<typeof leaderRequest>) {
    return { data: await this.groups.setCenterLeader(ctx, id, b.customer_id) };
  }

  @Put(':id/cgt')
  @RequirePermission('grt.write')
  async cgt(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(cgtRequest)) b: z.infer<typeof cgtRequest>) {
    return { data: await this.groups.changeCgt(ctx, id, b) };
  }

  @Post(':id/cgt-done')
  @RequirePermission('grt.write')
  @HttpCode(200)
  async cgtDone(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string) {
    return { data: await this.groups.cgtDone(ctx, id) };
  }
}

/** C-23: the GRT page. */
@Controller('grt')
export class GrtController {
  constructor(
    private readonly grt: GrtService,
    private readonly customers: CustomersService,
  ) {}

  @Get()
  @RequirePermission('grt.read')
  list(@Ctx() ctx: RequestContext, @Query(new ZodPipe(grtListQuery)) q: z.infer<typeof grtListQuery>) {
    return this.grt.list(ctx.principal!, q);
  }

  @Get(':groupId')
  @RequirePermission('grt.read')
  async get(@Ctx() ctx: RequestContext, @Param('groupId', UuidParam) id: string) {
    return { data: await this.grt.get(ctx.principal!, id) };
  }

  @Put(':groupId')
  @RequirePermission('grt.write')
  async save(@Ctx() ctx: RequestContext, @Param('groupId', UuidParam) id: string, @Body(new ZodPipe(grtSaveRequest)) b: z.infer<typeof grtSaveRequest>) {
    return { data: await this.grt.save(ctx, id, b) };
  }

  /** The house of a member, pinned while standing there. The same pin as on the customer page. */
  @Post(':groupId/house/:customerId')
  @RequirePermission('grt.write')
  @HttpCode(200)
  async house(@Ctx() ctx: RequestContext, @Param('groupId', UuidParam) id: string, @Param('customerId', UuidParam) customerId: string, @Body(new ZodPipe(housePinRequest)) b: z.infer<typeof housePinRequest>) {
    await this.grt.memberOf(ctx.principal!, id, customerId);
    await this.customers.pinHouse(ctx, customerId, b);
    return { data: await this.grt.get(ctx.principal!, id) };
  }

  @Post(':groupId/date')
  @RequirePermission('grt.write')
  @HttpCode(200)
  async newDate(@Ctx() ctx: RequestContext, @Param('groupId', UuidParam) id: string, @Body(new ZodPipe(grtDateRequest)) b: z.infer<typeof grtDateRequest>) {
    return { data: await this.grt.newDate(ctx, id, b) };
  }

  @Post(':groupId/done')
  @RequirePermission('grt.done')
  @HttpCode(200)
  async done(@Ctx() ctx: RequestContext, @Param('groupId', UuidParam) id: string) {
    return { data: await this.grt.done(ctx, id) };
  }
}
