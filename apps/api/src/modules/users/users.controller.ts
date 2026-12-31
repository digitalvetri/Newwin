import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { deactivateRequest, listQuery, roleCoverEndRequest, roleCoverRequest, userCreateRequest, userPatchRequest } from '@newwin/contracts';
import { z } from 'zod';
import { Ctx, RequirePermission, type RequestContext } from '../../common/access';
import { UuidParam, ZodPipe } from '../../common/zod.pipe';
import { UsersService } from './users.service';

const usersQuery = listQuery.extend({
  role: z.string().max(50).optional(),
  status: z.enum(['invited', 'active', 'locked', 'deactivated']).optional(),
  branch_id: z.uuid().optional(),
  q: z.string().trim().max(100).optional(),
});

/** §27.5 Users. */
@Controller()
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get('users')
  @RequirePermission('user.manage')
  list(@Query(new ZodPipe(usersQuery)) q: z.infer<typeof usersQuery>) {
    return this.users.list(q);
  }

  @Post('users')
  @RequirePermission('user.manage')
  async create(@Ctx() ctx: RequestContext, @Body(new ZodPipe(userCreateRequest)) b: z.infer<typeof userCreateRequest>) {
    return { data: await this.users.create(ctx, { fullName: b.full_name, phone: b.phone, email: b.email, roleId: b.role_ids[0]!, branchId: b.branch_id }) };
  }

  @Patch('users/:id')
  @RequirePermission('user.manage')
  async patch(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(userPatchRequest)) b: z.infer<typeof userPatchRequest>) {
    return { data: await this.users.patch(ctx, id, b) };
  }

  @Post('users/:id/covers')
  @RequirePermission('user.manage')
  async startCover(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(roleCoverRequest)) b: z.infer<typeof roleCoverRequest>) {
    return { data: await this.users.startCover(ctx, id, b) };
  }

  @Post('users/:id/covers/:coverId/end')
  @RequirePermission('user.manage')
  @HttpCode(200)
  async endCover(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Param('coverId', UuidParam) coverId: string, @Body(new ZodPipe(roleCoverEndRequest)) b: z.infer<typeof roleCoverEndRequest>) {
    return { data: await this.users.endCover(ctx, id, coverId, b.reason) };
  }

  @Post('users/:id/deactivate')
  @RequirePermission('user.manage')
  @HttpCode(200)
  async deactivate(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(deactivateRequest)) b: z.infer<typeof deactivateRequest>) {
    return { data: await this.users.deactivate(ctx, id, b.reason) };
  }

  @Get('roles')
  @RequirePermission('user.manage')
  async roles() {
    const rows = await this.users.roles();
    return { data: rows, meta: { next_cursor: null, total: rows.length } };
  }
}
