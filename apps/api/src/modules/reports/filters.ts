import { MAX_RANGE_DAYS, type ReportFilters } from '@newwin/contracts';
import { sql, type RawBuilder } from 'kysely';
import type { Principal } from '../../common/access';
import { todayIst } from '../../common/dates';
import { AppError, invalid } from '../../common/errors';
import { ScopeService } from '../../common/scope.service';

/**
 * One filter vocabulary for the dashboard and every report (§6.3, §22.2), so a KPI and its report
 * select the same loans: "Scope" means the selected filters (§6.1).
 */
export interface Range {
  from: string;
  to: string;
  today: string;
}

const DAY_MS = 86_400_000;

/** The date range, defaulting to today; at most MAX_RANGE_DAYS days (422 range_too_long). */
export function rangeOf(f: { from?: string; to?: string }): Range {
  const today = todayIst();
  const to = f.to ?? (f.from && f.from > today ? f.from : today);
  const from = f.from ?? to;
  if (from > to) throw invalid('from', 'Must be on or before the end date');
  const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS + 1;
  if (days > MAX_RANGE_DAYS) throw new AppError(422, 'range_too_long', { detail: `Choose at most ${MAX_RANGE_DAYS} days; this range has ${days}` });
  return { from, to, today };
}

export const dayBefore = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) - DAY_MS).toISOString().slice(0, 10);

/**
 * Conditions on a loan row aliased `l` (each starts with AND): the filters, then the agent's own
 * scope. `opts.status` false leaves out the loan status filter where the measure fixes the status.
 * `opts.once` takes the agent's loans from `loansOnce`, for a query that asks for them more than once.
 * `opts.at` is the moment the money moved: it belongs to the branch the loan had then, not to the one it moved to (C-07).
 */
export function loanWhere(scope: ScopeService, principal: Principal, f: Partial<ReportFilters>, opts: { status?: boolean; at?: RawBuilder<unknown>; once?: boolean } = {}): RawBuilder<unknown> {
  const s = scope.of(principal);
  return sql`
    ${f.branch_id ? sql`AND ${opts.at ? sql`loan_branch_at(l.id, ${opts.at})` : sql`l.branch_id`} = ${f.branch_id}` : sql``}
    ${f.center_id ? sql`AND EXISTS (SELECT 1 FROM customers fc LEFT JOIN groups fg ON fg.id = l.group_id WHERE fc.id = l.customer_id AND coalesce(fg.center_id, fc.center_id) = ${f.center_id})` : sql``}
    ${f.agent_id ? sql`AND ${ScopeService.agentOfLoan()} = ${f.agent_id}` : sql``}
    ${f.loan_type ? sql`AND l.loan_type = ${f.loan_type}` : sql``}
    ${f.loan_status && opts.status !== false ? sql`AND l.status = ${f.loan_status}` : sql``}
    ${f.group_id ? sql`AND l.group_id = ${f.group_id}` : sql``}
    ${f.pin_code ? sql`AND EXISTS (SELECT 1 FROM customer_addresses fp WHERE fp.customer_id = l.customer_id AND fp.is_current AND fp.pin_code = ${f.pin_code})` : sql``}
    ${!s.all ? (opts.once ? sql`AND l.id IN (SELECT id FROM mine)` : sql`AND l.id IN (SELECT id FROM (${scope.loansOf(s)}) fs)`) : sql``}`;
}

/** The agent's loans, worked out one time: put it right after WITH, and ask `loanWhere` with `once`. */
export function loansOnce(scope: ScopeService, principal: Principal): RawBuilder<unknown> {
  const s = scope.of(principal);
  return s.all ? sql`` : sql`mine AS MATERIALIZED (${scope.loansOf(s)}),`;
}

/** Conditions on an application row aliased `a`. */
export function applicationWhere(scope: ScopeService, principal: Principal, f: Partial<ReportFilters>): RawBuilder<unknown> {
  const s = scope.of(principal);
  return sql`
    ${f.branch_id ? sql`AND a.branch_id = ${f.branch_id}` : sql``}
    ${f.center_id ? sql`AND a.center_id = ${f.center_id}` : sql``}
    ${f.agent_id ? sql`AND a.agent_id = ${f.agent_id}` : sql``}
    ${f.loan_type ? sql`AND a.loan_type = ${f.loan_type}` : sql``}
    ${f.group_id ? sql`AND a.group_id = ${f.group_id}` : sql``}
    ${!s.all ? sql`AND a.id IN (SELECT id FROM (${scope.applicationsOf(s)}) fs)` : sql``}`;
}

/** Conditions on a customer row aliased `c`. */
export function customerWhere(scope: ScopeService, principal: Principal, f: Partial<ReportFilters>): RawBuilder<unknown> {
  const s = scope.of(principal);
  return sql`
    ${f.branch_id ? sql`AND c.branch_id = ${f.branch_id}` : sql``}
    ${f.center_id ? sql`AND c.center_id = ${f.center_id}` : sql``}
    ${f.agent_id ? sql`AND c.id IN (SELECT id FROM (${scope.customersFull(f.agent_id)}) fa)` : sql``}
    ${!s.all ? sql`AND c.id IN (SELECT id FROM (${scope.customersFull(s)}) fs)` : sql``}`;
}

/** The IST business date of a timestamp column. */
export const istDate = (col: RawBuilder<unknown>) => sql`(${col} AT TIME ZONE 'Asia/Kolkata')::date`;
