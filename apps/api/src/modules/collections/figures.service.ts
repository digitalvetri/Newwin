import { Inject, Injectable } from '@nestjs/common';
import type { ReportFilters } from '@newwin/contracts';
import Decimal from 'decimal.js';
import { sql, type RawBuilder } from 'kysely';
import type { Principal } from '../../common/access';
import { ScopeService } from '../../common/scope.service';
import { DATABASE, type Database } from '../../db/database';
import { loansOnce, loanWhere } from '../reports/filters';

const m = (v: unknown) => new Decimal(String(v ?? 0)).toFixed(2);

/** One day, or a week as the sum of its days. */
export interface Figures {
  collection: string;
  collected: string;
  savings_collection: string;
  savings_collected: string;
  overall: string;
}
export interface DayFigures extends Figures {
  date: string;
}

/** Unpaid money of loan `l` up to a day, and whether a UPI or bank payment that waits to be checked covers it (C-28). */
export const waitingCovers = (unpaid: RawBuilder<unknown>) => sql<boolean>`(SELECT coalesce(sum(pp.amount), 0) FROM payments pp WHERE pp.loan_id = l.id AND pp.status = 'pending_confirmation') >= ${unpaid}`;

/**
 * C-01: the one place that works out what was to be collected and what was. The dashboard, the
 * Collection page and the reports all ask here, so their boxes cannot differ. A week is the sum of its days.
 */
@Injectable()
export class FiguresService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly scope: ScopeService,
  ) {}

  /** Every day from..to, also the days with nothing. */
  async days(principal: Principal, f: Partial<ReportFilters>, from: string, to: string): Promise<DayFigures[]> {
    const due = loanWhere(this.scope, principal, f, { status: false, once: true });
    const at = (table: string) => loanWhere(this.scope, principal, f, { status: false, once: true, at: sql.ref(`${table}.posted_at`) });
    const rows = await sql<{ d: string; collection: string; collected: string; savings_collection: string; savings_collected: string }>`
      WITH ${loansOnce(this.scope, principal)} days AS (SELECT generate_series(${from}::date, ${to}::date, '1 day')::date AS d),
      due AS (
        SELECT i.due_date AS d, sum(i.total_due) AS collection, sum(l.usual_savings) AS savings
          FROM repayment_instalments i JOIN repayment_schedules sc ON sc.id = i.schedule_id AND sc.is_current JOIN loans l ON l.id = i.loan_id
         WHERE i.due_date BETWEEN ${from} AND ${to} AND l.status IN ('active','closed') ${due} GROUP BY 1),
      got AS (
        SELECT g.value_date AS d, sum(g.credit - g.debit) AS v FROM loan_ledger g JOIN loans l ON l.id = g.loan_id
         WHERE g.entry_type IN ('payment','payment_reversal') AND g.value_date BETWEEN ${from} AND ${to} ${at('g')} GROUP BY 1),
      saved AS (
        SELECT v.value_date AS d, sum(v.credit - v.debit) AS v FROM savings_ledger v JOIN loans l ON l.id = v.loan_id
         WHERE v.entry_type IN ('collected','collected_reversal') AND v.value_date BETWEEN ${from} AND ${to} ${at('v')} GROUP BY 1)
      SELECT days.d::text AS d, coalesce(due.collection, 0)::text AS collection, coalesce(got.v, 0)::text AS collected, coalesce(due.savings, 0)::text AS savings_collection, coalesce(saved.v, 0)::text AS savings_collected
        FROM days LEFT JOIN due ON due.d = days.d LEFT JOIN got ON got.d = days.d LEFT JOIN saved ON saved.d = days.d ORDER BY days.d`.execute(this.db);
    return rows.rows.map((r) => ({ date: r.d, ...figures([r]) }));
  }

  /** The week of a day, Sunday to Saturday. */
  async week(principal: Principal, f: Partial<ReportFilters>, date: string): Promise<{ from: string; to: string; total: Figures; days: DayFigures[] }> {
    const [from, to] = weekOf(date);
    const days = await this.days(principal, f, from, to);
    return { from, to, days, total: figures(days) };
  }

  /** The same five figures, for each Field Executive or center instead of each day (C-30). They add up to `days`. */
  async by(principal: Principal, f: Partial<ReportFilters>, from: string, to: string, by: 'agent' | 'center'): Promise<({ id: string | null; name: string | null } & Figures)[]> {
    const due = loanWhere(this.scope, principal, f, { status: false, once: true });
    const at = (table: string) => loanWhere(this.scope, principal, f, { status: false, once: true, at: sql.ref(`${table}.posted_at`) });
    const who = by === 'agent' ? ScopeService.agentOfLoan() : sql`(SELECT coalesce(g.center_id, c.center_id) FROM customers c LEFT JOIN groups g ON g.id = l.group_id WHERE c.id = l.customer_id)`;
    const name = by === 'agent' ? sql`(SELECT full_name FROM users WHERE id = x.who)` : sql`(SELECT name FROM centers WHERE id = x.who)`;
    const rows = await sql<{ id: string | null; name: string | null; collection: string; collected: string; savings_collection: string; savings_collected: string }>`
      WITH ${loansOnce(this.scope, principal)} parts AS (
        SELECT i.loan_id, i.total_due AS collection, 0::numeric AS collected, l.usual_savings AS savings_collection, 0::numeric AS savings_collected
          FROM repayment_instalments i JOIN repayment_schedules sc ON sc.id = i.schedule_id AND sc.is_current JOIN loans l ON l.id = i.loan_id
         WHERE i.due_date BETWEEN ${from} AND ${to} AND l.status IN ('active','closed') ${due}
        UNION ALL
        SELECT g.loan_id, 0, g.credit - g.debit, 0, 0 FROM loan_ledger g JOIN loans l ON l.id = g.loan_id
         WHERE g.entry_type IN ('payment','payment_reversal') AND g.value_date BETWEEN ${from} AND ${to} ${at('g')}
        UNION ALL
        SELECT v.loan_id, 0, 0, 0, v.credit - v.debit FROM savings_ledger v JOIN loans l ON l.id = v.loan_id
         WHERE v.entry_type IN ('collected','collected_reversal') AND v.value_date BETWEEN ${from} AND ${to} ${at('v')}),
      loan AS (SELECT loan_id, sum(collection) AS collection, sum(collected) AS collected, sum(savings_collection) AS savings_collection, sum(savings_collected) AS savings_collected FROM parts GROUP BY loan_id),
      x AS (SELECT ${who} AS who, loan.* FROM loan JOIN loans l ON l.id = loan.loan_id)
      SELECT x.who AS id, ${name} AS name, sum(x.collection)::text AS collection, sum(x.collected)::text AS collected, sum(x.savings_collection)::text AS savings_collection, sum(x.savings_collected)::text AS savings_collected
        FROM x GROUP BY x.who ORDER BY 2 NULLS LAST, 1`.execute(this.db);
    return rows.rows.map((r) => ({ id: r.id, name: r.name, ...figures([r]) }));
  }

  /** Row 3: what is left. An unpaid instalment is in "not collected" on its day and in "overdue" from the next, never in both. */
  async left(principal: Principal, f: Partial<ReportFilters>, date: string) {
    const w = loanWhere(this.scope, principal, f, { status: false, once: true });
    const r = await sql<{ not_collected: string; not_collected_people: number; overdue: string; overdue_people: number; principal: string }>`
      WITH ${loansOnce(this.scope, principal)} unpaid AS (
        SELECT l.id, l.customer_id, sum(i.total_due - i.principal_paid - i.interest_paid) FILTER (WHERE i.due_date = ${date}) AS that_day, sum(i.total_due - i.principal_paid - i.interest_paid) AS to_date
          FROM repayment_instalments i JOIN repayment_schedules sc ON sc.id = i.schedule_id AND sc.is_current JOIN loans l ON l.id = i.loan_id
         WHERE l.status = 'active' AND i.due_date <= ${date} AND i.principal_paid + i.interest_paid < i.total_due ${w} GROUP BY l.id)
      SELECT (SELECT coalesce(sum(l.that_day), 0) FROM unpaid l WHERE l.that_day > 0 AND NOT ${waitingCovers(sql`l.to_date`)})::text AS not_collected,
             (SELECT count(DISTINCT l.customer_id)::int FROM unpaid l WHERE l.that_day > 0 AND NOT ${waitingCovers(sql`l.to_date`)}) AS not_collected_people,
             (SELECT coalesce(sum(o.overdue_amount), 0)::text FROM v_overdue_loans o JOIN loans l ON l.id = o.loan_id WHERE true ${w}) AS overdue,
             (SELECT count(DISTINCT l.customer_id)::int FROM v_overdue_loans o JOIN loans l ON l.id = o.loan_id WHERE true ${w}) AS overdue_people,
             (SELECT coalesce(sum(g.debit - g.credit), 0)::text FROM loan_ledger g JOIN loans l ON l.id = g.loan_id WHERE g.component = 'principal' ${w}) AS principal`.execute(this.db);
    const x = r.rows[0]!;
    return { not_collected: { amount: m(x.not_collected), people: x.not_collected_people }, overdue: { amount: m(x.overdue), people: x.overdue_people }, principal_outstanding: m(x.principal) };
  }
}

export function figures(rows: { collection: string; collected: string; savings_collection: string; savings_collected: string }[]): Figures {
  const sum = (k: 'collection' | 'collected' | 'savings_collection' | 'savings_collected') => rows.reduce((t, r) => t.plus(r[k]), new Decimal(0));
  const collected = sum('collected');
  const saved = sum('savings_collected');
  return { collection: sum('collection').toFixed(2), collected: collected.toFixed(2), savings_collection: sum('savings_collection').toFixed(2), savings_collected: saved.toFixed(2), overall: collected.plus(saved).toFixed(2) };
}

export function weekOf(date: string): [string, string] {
  const at = Date.parse(`${date}T00:00:00Z`);
  const start = at - new Date(at).getUTCDay() * 86_400_000;
  return [new Date(start).toISOString().slice(0, 10), new Date(start + 6 * 86_400_000).toISOString().slice(0, 10)];
}
