import { Body, Controller, Get, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { groupCreateRequest, groupLeaderRequest, groupListQuery, groupMemberAddRequest, groupMemberLeaveRequest, groupPatchRequest } from '@newwin/contracts';
import type { z } from 'zod';
import { Ctx, RequirePermission, type RequestContext } from '../../common/access';
import { UuidParam, ZodPipe } from '../../common/zod.pipe';
import { GroupsService } from './groups.service';

/** §27.12 Groups and §27.13 Group members. */
@Controller('groups')
export class GroupsController {
  constructor(private readonly groups: GroupsService) {}

  @Get()
  @RequirePermission('group.read')
  list(@Ctx() ctx: RequestContext, @Query(new ZodPipe(groupListQuery)) q: z.infer<typeof groupListQuery>) {
    return this.groups.list(ctx.principal!, q);
  }

  @Post()
  @RequirePermission('group.write')
  async create(@Ctx() ctx: RequestContext, @Body(new ZodPipe(groupCreateRequest)) b: z.infer<typeof groupCreateRequest>) {
    return { data: await this.groups.create(ctx, b) };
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

  @Post(':id/members')
  @RequirePermission('group.write')
  addMember(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(groupMemberAddRequest)) b: z.infer<typeof groupMemberAddRequest>) {
    return this.groups.addMember(ctx, id, b);
  }

  @Post(':id/members/:memberId/leave')
  @RequirePermission('group.write')
  @HttpCode(200)
  async leave(
    @Ctx() ctx: RequestContext,
    @Param('id', UuidParam) id: string,
    @Param('memberId', UuidParam) memberId: string,
    @Body(new ZodPipe(groupMemberLeaveRequest)) b: z.infer<typeof groupMemberLeaveRequest>,
  ) {
    return { data: await this.groups.leave(ctx, id, memberId, b) };
  }

  @Put(':id/leader')
  @RequirePermission('group.write')
  async leader(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(groupLeaderRequest)) b: z.infer<typeof groupLeaderRequest>) {
    return { data: await this.groups.setLeader(ctx, id, b.group_member_id) };
  }
}
