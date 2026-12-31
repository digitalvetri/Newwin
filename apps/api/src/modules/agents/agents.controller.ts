import { Body, Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import { assignmentCreateRequest, listQuery } from '@newwin/contracts';
import { z } from 'zod';
import { Ctx, CurrentPrincipal, RequirePermission, type Principal, type RequestContext } from '../../common/access';
import { ZodPipe } from '../../common/zod.pipe';
import { AgentsService } from './agents.service';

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
  list(@CurrentPrincipal() p: Principal, @Query(new ZodPipe(listQuery)) q: z.infer<typeof listQuery>) {
    return this.agents.list(p, q);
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
