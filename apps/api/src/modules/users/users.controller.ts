import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { listQuery, ownDetailsRequest, roleCoverEndRequest, roleCoverRequest, roleRequest, stopLoginRequest, userCreateRequest, userPatchRequest } from '@newwin/contracts';
import { z } from 'zod';
import { SignedIn, Ctx, RequirePermission, type RequestContext } from '../../common/access';
import { UuidParam, ZodPipe } from '../../common/zod.pipe';
import { UsersService } from './users.service';

const usersQuery = listQuery.extend({
  role_id: z.uuid().optional(),
  status: z.enum(['invited', 'active', 'locked', 'deactivated']).optional(),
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
    return { data: await this.users.create(ctx, { fullName: b.full_name, phone: b.phone, email: b.email, roleId: b.role_ids[0]! }) };
  }

  /** The signed-in person's own page (Profile). */
  @Get('users/me')
  @SignedIn()
  async me(@Ctx() ctx: RequestContext) {
    return { data: await this.users.get(ctx.principal!.userId) };
  }

  @Patch('users/me')
  @SignedIn()
  async patchMe(@Ctx() ctx: RequestContext, @Body(new ZodPipe(ownDetailsRequest)) b: z.infer<typeof ownDetailsRequest>) {
    return { data: await this.users.ownDetails(ctx, ctx.principal!, b) };
  }

  /** The small round photo beside a name, for everyone who is signed in. */
  @Get('users/:id/photo')
  @RequirePermission('agent.read')
  async photo(@Param('id', UuidParam) id: string, @Res() res: Response) {
    const f = await this.users.photo(id);
    res.set({ 'Content-Type': f.mime, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff' }).send(f.bytes);
  }

  @Get('users/:id')
  @RequirePermission('user.manage')
  async get(@Param('id', UuidParam) id: string) {
    return { data: await this.users.get(id) };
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
  async deactivate(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(stopLoginRequest)) b: z.infer<typeof stopLoginRequest>) {
    return { data: await this.users.deactivate(ctx, id, b) };
  }

  @Post('users/:id/login-code')
  @RequirePermission('user.manage')
  @HttpCode(200)
  async loginCode(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string) {
    return { data: await this.users.loginCode(ctx, id) };
  }

  @Get('roles')
  @RequirePermission('user.manage')
  async roles() {
    const rows = await this.users.roles();
    return { data: rows, meta: { next_cursor: null, total: rows.length } };
  }

  @Post('roles')
  @RequirePermission('user.manage')
  async createRole(@Ctx() ctx: RequestContext, @Body(new ZodPipe(roleRequest)) b: z.infer<typeof roleRequest>) {
    return { data: await this.users.createRole(ctx, b) };
  }

  @Patch('roles/:id')
  @RequirePermission('user.manage')
  async patchRole(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(roleRequest)) b: z.infer<typeof roleRequest>) {
    return { data: await this.users.patchRole(ctx, id, b) };
  }

  @Delete('roles/:id')
  @RequirePermission('user.manage')
  async removeRole(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string) {
    return { data: await this.users.removeRole(ctx, id) };
  }
}
