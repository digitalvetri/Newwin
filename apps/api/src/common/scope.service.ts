import { Inject, Injectable } from '@nestjs/common';
import { sql, type RawBuilder } from 'kysely';
import { DATABASE, type Database, type Executor } from '../db/database';
import type { Principal } from './access';
import { notFound } from './errors';

/**
 * The one place that decides what a field agent may see (§4.3). Every repository query for
 * agent-visible data must take its filter from here. Admins (base role ADMIN) see the whole
 * organization. A record outside scope is reported as 404, never 403, so an agent cannot probe
 * which IDs exist.
 *
 * Reassignment takes effect on the next request because nothing here is cached.
 */
export type Scope = { kind: 'all' } | { kind: 'agent'; agentId: string };

export type CustomerAccess = 'full' | 'collection_only' | null;

@Injectable()
export class ScopeService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  of(principal: Principal): Scope {
    if (principal.baseRole === 'ADMIN') return { kind: 'all' };
    if (!principal.agentId) {
      // A field-agent login with no agent profile is a data error; fail closed and loudly.
      throw new Error(`Field agent ${principal.userId} has no agent profile`);
    }
    return { kind: 'agent', agentId: principal.agentId };
  }

  // ----- Customers (§4.3 rules 1 to 5) -----

  /** Customer IDs an agent reaches through rules 1 to 4 (full profile). */
  customersFull(agentId: string): RawBuilder<{ id: string }> {
    return sql<{ id: string }>`
      SELECT a.customer_id AS id FROM agent_assignments a
       WHERE a.agent_id = ${agentId} AND a.effective_to IS NULL AND a.customer_id IS NOT NULL
      UNION
      SELECT gm.customer_id FROM group_members gm
        JOIN agent_assignments a ON a.group_id = gm.group_id AND a.agent_id = ${agentId} AND a.effective_to IS NULL
       WHERE gm.left_on IS NULL
      UNION
      SELECT c.id FROM customers c
        JOIN agent_assignments a ON a.center_id = c.center_id AND a.agent_id = ${agentId} AND a.effective_to IS NULL
      UNION
      SELECT c.id FROM customers c
       WHERE c.created_by = ${agentId}
         AND NOT EXISTS (SELECT 1 FROM agent_assignments x WHERE x.customer_id = c.id AND x.effective_to IS NULL)`;
  }

  /** Customer IDs reached only through rule 5: the agent collects one of their loans. */
  customersViaCollection(agentId: string): RawBuilder<{ id: string }> {
    return sql<{ id: string }>`
      SELECT l.customer_id AS id FROM loans l
        JOIN collection_assignments ca ON ca.loan_id = l.id AND ca.agent_id = ${agentId} AND ca.effective_to IS NULL`;
  }

  async customerAccess(principal: Principal, customerId: string, db: Executor = this.db): Promise<CustomerAccess> {
    const scope = this.of(principal);
    if (scope.kind === 'all') {
      const r = await db.selectFrom('customers').select('id').where('id', '=', customerId).executeTakeFirst();
      return r ? 'full' : null;
    }
    const full = await sql<{ ok: number }>`SELECT 1 AS ok FROM (${this.customersFull(scope.agentId)}) s WHERE s.id = ${customerId}`.execute(db);
    if (full.rows.length) return 'full';
    const coll = await sql<{ ok: number }>`SELECT 1 AS ok FROM (${this.customersViaCollection(scope.agentId)}) s WHERE s.id = ${customerId}`.execute(db);
    return coll.rows.length ? 'collection_only' : null;
  }

  /** Under rule 5 an agent sees only the loans they collect; under rules 1 to 4, all the customer's loans. */
  async loanVisible(principal: Principal, loanId: string, db: Executor = this.db): Promise<boolean> {
    const scope = this.of(principal);
    const loan = await db.selectFrom('loans').select(['id', 'customer_id']).where('id', '=', loanId).executeTakeFirst();
    if (!loan) return false;
    if (scope.kind === 'all') return true;
    const collects = await db
      .selectFrom('collection_assignments')
      .select('id')
      .where('loan_id', '=', loanId)
      .where('agent_id', '=', scope.agentId)
      .where('effective_to', 'is', null)
      .executeTakeFirst();
    if (collects) return true;
    return (await this.customerAccess(principal, loan.customer_id, db)) === 'full';
  }

  /** Loan IDs an agent reaches: every loan of a fully visible customer, plus the loans they collect (rule 5). */
  loansOf(agentId: string): RawBuilder<{ id: string }> {
    return sql<{ id: string }>`
      SELECT l.id FROM loans l WHERE l.customer_id IN (SELECT id FROM (${this.customersFull(agentId)}) c)
      UNION
      SELECT ca.loan_id FROM collection_assignments ca WHERE ca.agent_id = ${agentId} AND ca.effective_to IS NULL`;
  }

  // ----- Groups and applications (§27.12, §27.16: "Own") -----

  /**
   * Groups an agent serves: assigned to them, in a center assigned to them, or created by them
   * while no agent is assigned to the group (the same shape as customer rules 1, 3 and 4).
   */
  groupsOf(agentId: string): RawBuilder<{ id: string }> {
    return sql<{ id: string }>`
      SELECT a.group_id AS id FROM agent_assignments a
       WHERE a.agent_id = ${agentId} AND a.effective_to IS NULL AND a.group_id IS NOT NULL
      UNION
      SELECT g.id FROM groups g
        JOIN agent_assignments a ON a.center_id = g.center_id AND a.agent_id = ${agentId} AND a.effective_to IS NULL
      UNION
      SELECT g.id FROM groups g
       WHERE g.created_by = ${agentId}
         AND NOT EXISTS (SELECT 1 FROM agent_assignments x WHERE x.group_id = g.id AND x.effective_to IS NULL)`;
  }

  async groupVisible(principal: Principal, groupId: string, db: Executor = this.db): Promise<boolean> {
    const scope = this.of(principal);
    if (scope.kind === 'all') return Boolean(await db.selectFrom('groups').select('id').where('id', '=', groupId).executeTakeFirst());
    const r = await sql<{ ok: number }>`SELECT 1 AS ok FROM (${this.groupsOf(scope.agentId)}) s WHERE s.id = ${groupId}`.execute(db);
    return r.rows.length > 0;
  }

  /** Applications an agent owns, plus those of groups they serve (a reassigned group moves with its drafts). */
  applicationsOf(agentId: string): RawBuilder<{ id: string }> {
    return sql<{ id: string }>`
      SELECT la.id FROM loan_applications la WHERE la.agent_id = ${agentId}
      UNION
      SELECT la.id FROM loan_applications la WHERE la.group_id IN (SELECT id FROM (${this.groupsOf(agentId)}) g)`;
  }

  async applicationVisible(principal: Principal, applicationId: string, db: Executor = this.db): Promise<boolean> {
    const scope = this.of(principal);
    if (scope.kind === 'all') return Boolean(await db.selectFrom('loan_applications').select('id').where('id', '=', applicationId).executeTakeFirst());
    const r = await sql<{ ok: number }>`SELECT 1 AS ok FROM (${this.applicationsOf(scope.agentId)}) s WHERE s.id = ${applicationId}`.execute(db);
    return r.rows.length > 0;
  }

  // ----- Organization records (§27.6 to §27.8) -----

  /** Agents see only their own branch (§27.6). */
  async branchIds(principal: Principal, db: Executor = this.db): Promise<string[] | 'all'> {
    const scope = this.of(principal);
    if (scope.kind === 'all') return 'all';
    const r = await db.selectFrom('agent_profiles').select('branch_id').where('user_id', '=', scope.agentId).executeTakeFirst();
    return r ? [r.branch_id] : [];
  }

  /** Agents see centers they serve: assigned directly, or through an assigned group or customer. */
  async centerIds(principal: Principal, db: Executor = this.db): Promise<string[] | 'all'> {
    const scope = this.of(principal);
    if (scope.kind === 'all') return 'all';
    const r = await sql<{ id: string }>`
      SELECT a.center_id AS id FROM agent_assignments a
       WHERE a.agent_id = ${scope.agentId} AND a.effective_to IS NULL AND a.center_id IS NOT NULL
      UNION
      SELECT g.center_id FROM groups g
        JOIN agent_assignments a ON a.group_id = g.id AND a.agent_id = ${scope.agentId} AND a.effective_to IS NULL
      UNION
      SELECT c.center_id FROM customers c
        JOIN agent_assignments a ON a.customer_id = c.id AND a.agent_id = ${scope.agentId} AND a.effective_to IS NULL
       WHERE c.center_id IS NOT NULL`.execute(db);
    return r.rows.map((x) => x.id);
  }

  /** Agents see only themselves among agents (§27.8). */
  agentIds(principal: Principal): string[] | 'all' {
    const scope = this.of(principal);
    return scope.kind === 'all' ? 'all' : [scope.agentId];
  }

  /** Throws 404 unless `id` is inside the list. */
  static require(ids: string[] | 'all', id: string): void {
    if (ids !== 'all' && !ids.includes(id)) throw notFound();
  }
}
