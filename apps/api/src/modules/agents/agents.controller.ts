import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { agentCreateRequest, agentDeactivateRequest, agentPatchRequest, assignmentCreateRequest, listQuery } from '@newwin/contracts';
import { z } from 'zod';
import { Ctx, CurrentPrincipal, RequirePermission, type Principal, type RequestContext } from '../../common/access';
import { UuidParam, ZodPipe } from '../../common/zod.pipe';
import { AgentsService } from './agents.service';

const agentsQuery = listQuery.extend({
  branch_id: z.uuid().optional(),
  status: z.enum(['invited', 'active', 'locked', 'deactivated']).optional(),
});
const assignmentsQuery = listQuery.extend({
  agent_id: z.uuid().optional(),
  group_id: z.uuid().optional(),
  customer_id: z.uuid().optional(),
  center_id: z.uuid().optional(),
  active: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
});

/** §27.8 Agents and assignments. */
@Controller()
export class AgentsController {
  constructor(private readonly agents: AgentsService) {}

  @Get('agents')
  @RequirePermission('agent.read')
  list(@CurrentPrincipal() p: Principal, @Query(new ZodPipe(agentsQuery)) q: z.infer<typeof agentsQuery>) {
    return this.agents.list(p, q);
  }

  @Get('agents/:id')
  @RequirePermission('agent.read')
  async get(@CurrentPrincipal() p: Principal, @Param('id', UuidParam) id: string) {
    return { data: await this.agents.get(p, id) };
  }

  @Post('agents')
  @RequirePermission('agent.manage')
  async create(@Ctx() ctx: RequestContext, @Body(new ZodPipe(agentCreateRequest)) b: z.infer<typeof agentCreateRequest>) {
    return { data: await this.agents.create(ctx, b) };
  }

  @Patch('agents/:id')
  @RequirePermission('agent.manage')
  async patch(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(agentPatchRequest)) b: z.infer<typeof agentPatchRequest>) {
    return { data: await this.agents.patch(ctx, id, b) };
  }

  @Post('agents/:id/deactivate')
  @RequirePermission('agent.manage')
  @HttpCode(200)
  async deactivate(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(agentDeactivateRequest)) b: z.infer<typeof agentDeactivateRequest>) {
    return { data: await this.agents.deactivate(ctx, id, b.reason, b.force_block) };
  }

  @Get('assignments')
  @RequirePermission('assignment.manage')
  assignments(@Query(new ZodPipe(assignmentsQuery)) q: z.infer<typeof assignmentsQuery>) {
    return this.agents.listAssignments(q);
  }

  @Post('assignments')
  @RequirePermission('assignment.manage')
  @HttpCode(200)
  async assign(@Ctx() ctx: RequestContext, @Body(new ZodPipe(assignmentCreateRequest)) b: z.infer<typeof assignmentCreateRequest>) {
    return { data: await this.agents.assign(ctx, b) };
  }
}
