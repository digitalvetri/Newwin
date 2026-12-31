import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { DATABASE, type Database, type Executor } from '../../db/database';
import type { Principal, RequestContext } from '../../common/access';
import { AuditService } from '../../common/audit.service';
import { AppError, conflict } from '../../common/errors';
import { decodeOffsetCursor, pageResult } from '../../common/pagination';
import { ScopeService } from '../../common/scope.service';

type Target = { type: 'center' | 'group' | 'customer'; id: string };

/** Today's business date in India; assignment and collection dates are IST dates (§26.5). */
const istToday = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);

/** The people who handle customers ("Field Executives", C-11) and what is given to each. */
@Injectable()
export class AgentsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly scope: ScopeService,
    private readonly audit: AuditService,
  ) {}

  /** Names for a list to choose from. Someone who sees only their own customers sees only themselves. */
  async list(p: Principal, q: { limit: number; cursor?: string }) {
    const page = decodeOffsetCursor(q.cursor, q.limit);
    const scope = this.scope.of(p);
    let base = this.db.selectFrom('users as u').where('u.id', 'in', sql<string>`(SELECT id FROM (${this.scope.handlers()}) h)`);
    if (!scope.all) base = base.where('u.id', '=', scope.agentId);
    const total = Number((await base.select((eb) => eb.fn.countAll().as('n')).executeTakeFirstOrThrow()).n);
    const rows = await base.select(['u.id', 'u.staff_code', 'u.full_name', 'u.status']).orderBy('u.full_name').orderBy('u.id').limit(page.limit).offset(page.offset).execute();
    return pageResult(rows, page, total);
  }

  /**
   * Gives a center to one person (C-15). From this moment all its groups, customers and open loans are
   * theirs; what was collected before keeps the name of who collected it.
   */
  async giveCenter(ctx: RequestContext, trx: Executor, centerId: string, agentId: string, reason: string): Promise<void> {
    await this.scope.requireAgent(agentId, trx);
    const open = await trx.selectFrom('agent_assignments').select(['id', 'agent_id']).where('center_id', '=', centerId).where('effective_to', 'is', null).forUpdate().execute();
    const by = ctx.principal!.userId;
    const now = new Date();
    const old = open.filter((a) => a.agent_id !== agentId).map((a) => a.id);
    if (old.length) await trx.updateTable('agent_assignments').set({ effective_to: now }).where('id', 'in', old).execute();
    await trx
      .updateTable('agent_assignments')
      .set({ effective_to: now })
      .where('effective_to', 'is', null)
      .where((eb) => eb.or([eb('customer_id', 'in', eb.selectFrom('customers').select('id').where('center_id', '=', centerId)), eb('group_id', 'in', eb.selectFrom('groups').select('id').where('center_id', '=', centerId))]))
      .execute();
    if (old.length === open.length) await trx.insertInto('agent_assignments').values({ agent_id: agentId, center_id: centerId, assigned_by: by, reason, effective_from: now }).execute();
    const today = istToday();
    const loans = await sql<{ loan_id: string }>`
      UPDATE collection_assignments ca SET effective_to = ${today} FROM loans l JOIN customers c ON c.id = l.customer_id LEFT JOIN groups g ON g.id = l.group_id
       WHERE ca.loan_id = l.id AND ca.effective_to IS NULL AND ca.agent_id <> ${agentId} AND coalesce(g.center_id, c.center_id) = ${centerId} AND l.status IN ('sanctioned','active') RETURNING ca.loan_id`.execute(trx);
    for (const l of loans.rows) await trx.insertInto('collection_assignments').values({ loan_id: l.loan_id, agent_id: agentId, effective_from: today, assigned_by: by, reason }).execute();
  }

  // ---------- Assignments ----------
  async listAssignments(q: { limit: number; cursor?: string; agent_id?: string; group_id?: string; customer_id?: string; center_id?: string; active?: boolean }) {
    const page = decodeOffsetCursor(q.cursor, q.limit);
    let base = this.db.selectFrom('agent_assignments');
    if (q.agent_id) base = base.where('agent_id', '=', q.agent_id);
    if (q.group_id) base = base.where('group_id', '=', q.group_id);
    if (q.customer_id) base = base.where('customer_id', '=', q.customer_id);
    if (q.center_id) base = base.where('center_id', '=', q.center_id);
    if (q.active === true) base = base.where('effective_to', 'is', null);
    if (q.active === false) base = base.where('effective_to', 'is not', null);
    const total = Number((await base.select((eb) => eb.fn.countAll().as('n')).executeTakeFirstOrThrow()).n);
    const rows = await base
      .select(['id', 'agent_id', 'center_id', 'group_id', 'customer_id', 'effective_from', 'effective_to', 'assigned_by', 'reason'])
      .orderBy('effective_from', 'desc')
      .orderBy('id')
      .limit(page.limit)
      .offset(page.offset)
      .execute();
    return pageResult(rows, page, total);
  }

  /** Assign or reassign up to 200 targets, all or nothing (§21.2, §27.8). */
  async assign(ctx: RequestContext, input: { agent_id: string; targets: Target[]; move_collections: boolean; from_agent_id?: string; reason: string }) {
    const keys = input.targets.map((t) => `${t.type}:${t.id}`);
    if (new Set(keys).size !== keys.length) throw new AppError(422, 'validation_failed', { errors: [{ field: 'targets', message: 'A target appears twice' }] });
    return this.db.transaction().execute(async (trx) => {
      const agent = await trx.selectFrom('users').select('status').where('id', '=', input.agent_id).forUpdate().executeTakeFirst();
      if (!agent) throw new AppError(422, 'validation_failed', { errors: [{ field: 'agent_id', message: 'Unknown person' }] });
      if (agent.status !== 'active') throw conflict('agent_inactive');
      await this.scope.requireAgent(input.agent_id, trx);

      const now = new Date();
      const today = istToday();
      let moved = 0;
      let collectionsMoved = 0;
      for (const [i, t] of input.targets.entries()) {
        const table = t.type === 'center' ? 'centers' : t.type === 'group' ? 'groups' : 'customers';
        const exists = await trx.selectFrom(table).select('id').where('id', '=', t.id).executeTakeFirst();
        if (!exists) throw new AppError(422, 'validation_failed', { errors: [{ field: `targets.${i}.id`, message: `Unknown ${t.type}` }] });
        const col = `${t.type}_id` as 'center_id' | 'group_id' | 'customer_id';
        const current = await trx.selectFrom('agent_assignments').select(['id', 'agent_id']).where(col, '=', t.id).where('effective_to', 'is', null).forUpdate().execute();
        // A move from another agent ends that agent's assignment, centers included (E8).
        const leaving = input.from_agent_id && input.from_agent_id !== input.agent_id ? current.filter((c) => c.agent_id === input.from_agent_id) : [];
        if (t.type === 'center' && leaving.length) await trx.updateTable('agent_assignments').set({ effective_to: now }).where('id', 'in', leaving.map((c) => c.id)).execute();
        if (current.some((c) => c.agent_id === input.agent_id)) continue;
        // Groups and customers have one agent at a time (unique index); centers may be shared, so they are added.
        if (t.type !== 'center' && current.length) {
          await trx.updateTable('agent_assignments').set({ effective_to: now }).where('id', 'in', current.map((c) => c.id)).execute();
        }
        await trx.insertInto('agent_assignments').values({ agent_id: input.agent_id, [col]: t.id, assigned_by: ctx.principal!.userId, reason: input.reason, effective_from: now }).execute();
        moved += 1;

        if (input.move_collections && t.type !== 'center') {
          const loans = await trx
            .selectFrom('loans')
            .select('id')
            .where('status', 'in', ['sanctioned', 'active'])
            .where(t.type === 'group' ? 'group_id' : 'customer_id', '=', t.id)
            .execute();
          for (const loan of loans) {
            const open = await trx.selectFrom('collection_assignments').select(['id', 'agent_id']).where('loan_id', '=', loan.id).where('effective_to', 'is', null).forUpdate().executeTakeFirst();
            if (open?.agent_id === input.agent_id) continue;
            if (open) await trx.updateTable('collection_assignments').set({ effective_to: today }).where('id', '=', open.id).execute();
            await trx.insertInto('collection_assignments').values({ loan_id: loan.id, agent_id: input.agent_id, effective_from: today, assigned_by: ctx.principal!.userId, reason: input.reason }).execute();
            collectionsMoved += 1;
          }
        }
      }
      await this.audit.write(ctx, { action: 'assignment.bulk', entityType: 'agent', entityId: input.agent_id, after: { targets: input.targets, move_collections: input.move_collections, from_agent_id: input.from_agent_id ?? null, moved, collections_moved: collectionsMoved }, reason: input.reason }, trx);
      return { moved, collections_moved: collectionsMoved };
    });
  }
}
