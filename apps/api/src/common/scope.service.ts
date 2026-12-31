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

  /**
   * The field agent who answers for a borrower or group when an admin starts an application
   * (decision 0009). The same order as the scope rules: the agent assigned to it directly; else the
   * agent who registered it, while nobody is assigned; else its center's agent when the center has
   * exactly one. Only active agents count. Null means the admin must choose.
   */
  async responsibleAgent(target: { customerId: string } | { groupId: string }, db: Executor = this.db): Promise<{ id: string; full_name: string } | null> {
    const isCustomer = 'customerId' in target;
    const id = isCustomer ? target.customerId : target.groupId;
    const r = await sql<{ id: string; full_name: string }>`
      WITH t AS (
        SELECT id, center_id, created_by FROM ${sql.table(isCustomer ? 'customers' : 'groups')} WHERE id = ${id}
      ),
      active AS (
        SELECT ap.user_id, u.full_name FROM agent_profiles ap JOIN users u ON u.id = ap.user_id
         WHERE ap.deactivated_at IS NULL AND u.status = 'active'
      ),
      direct AS (
        SELECT a.agent_id FROM agent_assignments a
         WHERE a.${sql.ref(isCustomer ? 'customer_id' : 'group_id')} = ${id} AND a.effective_to IS NULL
      ),
      center AS (
        SELECT DISTINCT a.agent_id FROM agent_assignments a JOIN t ON a.center_id = t.center_id
          JOIN active ON active.user_id = a.agent_id
         WHERE a.effective_to IS NULL
      ),
      pick AS (
        SELECT agent_id, 1 AS rank FROM direct
        UNION ALL
        SELECT t.created_by, 2 FROM t WHERE NOT EXISTS (SELECT 1 FROM direct)
        UNION ALL
        SELECT agent_id, 3 FROM center WHERE (SELECT count(*) FROM center) = 1
      )
      SELECT active.user_id AS id, active.full_name FROM pick JOIN active ON active.user_id = pick.agent_id
       ORDER BY pick.rank LIMIT 1`.execute(db);
    return r.rows[0] ?? null;
  }

  /**
   * The agent who answers for a loan, for a query with `loans l` in it (F-16): the agent collecting
   * it; else the agent assigned to its group or borrower; else the agent who registered them while
   * nobody is assigned; else the center's agent when it has exactly one. The same order as
   * responsibleAgent. A subquery that gives one user ID or NULL.
   */
  static agentOfLoan(): RawBuilder<string | null> {
    const active = sql`JOIN agent_profiles ap ON ap.user_id = x.agent_id AND ap.deactivated_at IS NULL JOIN users au ON au.id = x.agent_id AND au.status = 'active'`;
    return sql<string | null>`coalesce(
      (SELECT x.agent_id FROM collection_assignments x WHERE x.loan_id = l.id AND x.effective_to IS NULL ORDER BY x.effective_from DESC LIMIT 1),
      (SELECT x.agent_id FROM agent_assignments x ${active} WHERE x.effective_to IS NULL AND (x.group_id = l.group_id OR x.customer_id = l.customer_id) ORDER BY (x.group_id IS NOT NULL) DESC, x.effective_from DESC LIMIT 1),
      (SELECT x.agent_id FROM (SELECT coalesce((SELECT created_by FROM groups WHERE id = l.group_id), (SELECT created_by FROM customers WHERE id = l.customer_id)) AS agent_id) x ${active}),
      (SELECT min(x.agent_id::text)::uuid FROM agent_assignments x ${active} WHERE x.effective_to IS NULL
          AND x.center_id = coalesce((SELECT center_id FROM groups WHERE id = l.group_id), (SELECT center_id FROM customers WHERE id = l.customer_id)) HAVING count(DISTINCT x.agent_id) = 1))`;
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

  // ----- Walk-ins (decision 0011) -----

  /** Walk-ins an agent reaches: ones they created, and ones at a center assigned to them. */
  walkInsOf(agentId: string): RawBuilder<{ id: string }> {
    return sql<{ id: string }>`
      SELECT w.id FROM walk_ins w WHERE w.created_by = ${agentId}
      UNION
      SELECT w.id FROM walk_ins w
        JOIN agent_assignments a ON a.center_id = w.center_id AND a.agent_id = ${agentId} AND a.effective_to IS NULL`;
  }

  async walkInVisible(principal: Principal, walkInId: string, db: Executor = this.db): Promise<boolean> {
    const scope = this.of(principal);
    const exists = await db.selectFrom('walk_ins').select('id').where('id', '=', walkInId).executeTakeFirst();
    if (!exists) return false;
    if (scope.kind === 'all') return true;
    const r = await sql<{ id: string }>`SELECT id FROM (${this.walkInsOf(scope.agentId)}) s WHERE s.id = ${walkInId}`.execute(db);
    return r.rows.length > 0;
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
