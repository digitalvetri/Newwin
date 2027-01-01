import { Inject, Injectable } from '@nestjs/common';
import type { deskListQuery, deskQuery, DeskTab, PromiseState } from '@newwin/contracts';
import Decimal from 'decimal.js';
import { sql, type RawBuilder } from 'kysely';
import type { z } from 'zod';
import type { Principal } from '../../common/access';
import { todayIst } from '../../common/dates';
import { mobileFor } from '../../common/mobile';
import { decodeOffsetCursor, encodeOffsetCursor, pageResult, mobileLike } from '../../common/pagination';
import { sheet, type SheetColumn } from '../../common/sheet';
import { ScopeService } from '../../common/scope.service';
import { DATABASE, type Database } from '../../db/database';
import { SettingsService } from '../settings/settings.service';
import { confirmerOf } from './confirmer';
import { FiguresService } from './figures.service';

type Query = z.infer<typeof deskQuery>;
type Row = Record<string, unknown>;
const money = (v: unknown) => new Decimal(String(v ?? 0)).toFixed(2);
const day = (col: RawBuilder<unknown>) => sql`(${col} AT TIME ZONE 'Asia/Kolkata')::date`;
/** How long a kept promise stays in the list. */
const KEPT_DAYS = 30;

/**
 * C-28: everything of the Collection page. Each tab is one question about the same table of loans
 * (`f`, worked out once from the instalments, the payments and the follow-ups), so the numbers on
 * the tabs, the rows under them and the boxes on top always agree. What someone owes is
 * always looked at as it is now; the date chooses the meeting day and the day of the payments.
 */
@Injectable()
export class DeskService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly scope: ScopeService,
    private readonly settings: SettingsService,
    private readonly figures: FiguresService,
  ) {}

  /**
   * `f`: one row for each loan that has money given, with what is due, late, partly paid, paid ahead and promised.
   * Each loan looks up its own rows (LATERAL, by index): PostgreSQL 16 cannot guess how many loans `mine` holds, and
   * joined as whole tables it read them again for every loan.
   */
  private facts(principal: Principal, q: Query, date: string): RawBuilder<unknown> {
    const s = this.scope.of(principal);
    const today = todayIst();
    const like = q.q ? `%${q.q.replace(/[\\%_]/g, '\\$&')}%` : null;
    const digits = q.q?.replace(/\D/g, '') ?? '';
    const left = sql`i.total_due - i.principal_paid - i.interest_paid`;
    const paid = sql`i.principal_paid + i.interest_paid`;
    return sql`
      mine AS MATERIALIZED (
        SELECT l.id, l.loan_no, l.loan_type, l.status, l.customer_id, l.group_id, l.usual_savings, l.branch_id, c.full_name, c.customer_code, c.primary_mobile, c.photo_file_id, g.group_code, g.name AS group_name, ce.id AS center_id, ce.name AS center,
               coalesce(g.center_id IS NOT NULL, false) AS in_group, mt.place, mt.latitude, mt.longitude, ce.meeting_time
          FROM loans l JOIN customers c ON c.id = l.customer_id LEFT JOIN groups g ON g.id = l.group_id LEFT JOIN centers ce ON ce.id = coalesce(g.center_id, c.center_id) LEFT JOIN v_group_meeting mt ON mt.group_id = g.id
         WHERE l.status IN ('active','closed')
           ${s.all ? sql`` : sql`AND l.id IN (SELECT id FROM (${this.scope.loansOf(s)}) sc)`}
           ${q.branch_id ? sql`AND l.branch_id = ${q.branch_id}` : sql``}
           ${q.center_id ? sql`AND ce.id = ${q.center_id}` : sql``}
           ${q.group_id ? sql`AND l.group_id = ${q.group_id}` : sql``}
           ${q.loan_type ? sql`AND l.loan_type = ${q.loan_type}` : sql``}
           ${q.agent_id ? sql`AND ${ScopeService.agentOfLoan()} = ${q.agent_id}` : sql``}
           ${q.pin_code ? sql`AND EXISTS (SELECT 1 FROM customer_addresses pa WHERE pa.customer_id = l.customer_id AND pa.is_current AND pa.pin_code = ${q.pin_code})` : sql``}
           ${like ? sql`AND (c.full_name ILIKE ${like} OR c.customer_code ILIKE ${like} OR l.loan_no ILIKE ${like} OR g.group_code ILIKE ${like} OR g.name ILIKE ${like} ${digits.length >= 3 ? sql`OR c.primary_mobile LIKE ${mobileLike(principal, digits)}` : sql``})` : sql``}),
      f AS (
        SELECT mine.*, ins.payments, ins.due_today, ins.arrears, ins.late, ins.missed, ins.oldest, ins.meets, ins.unpaid_that_day, ins.instalment_no, ins.part_paid, ins.part_left, ins.ahead, ins.ahead_from, ins.ahead_to, ins.next_due,
               CASE WHEN ins.oldest IS NOT NULL AND coalesce(pay.waiting, 0) < ins.late THEN ${today}::date - ins.oldest ELSE 0 END AS days_late,
               coalesce(pay.that_day, false) AS paid_that_day, coalesce(pay.waiting, 0)::numeric(14,2) AS waiting, pay.last_paid,
               fu.outcome AS last_outcome, fu.contacted_at AS last_contacted_at, fu.by_name AS last_by, fu.notes AS last_notes, fu.next_followup_at,
               said.outcome AS said, (said.contacted_at IS NOT NULL AND (pay.paid_at IS NULL OR pay.paid_at < said.contacted_at)) AS did_not_pay,
               pr.promised_amount, pr.promised_date, pr.contacted_at AS promised_at, pr.taken_by,
               CASE WHEN pr.promised_date IS NULL THEN NULL
                    WHEN kept.amount >= coalesce(pr.promised_amount, 0.01) THEN 'kept' WHEN pr.promised_date < ${today} THEN 'broken' WHEN pr.promised_date = ${today} THEN 'today' ELSE 'coming' END AS promise
          FROM mine
          JOIN LATERAL (
            SELECT i.loan_id, count(*)::int AS payments,
                   coalesce(sum(${left}) FILTER (WHERE i.due_date = ${date}), 0)::numeric(14,2) AS due_today,
                   coalesce(sum(${left}) FILTER (WHERE i.due_date < ${date}), 0)::numeric(14,2) AS arrears,
                   coalesce(sum(${left}) FILTER (WHERE i.due_date < ${today}), 0)::numeric(14,2) AS late,
                   count(*) FILTER (WHERE i.due_date < ${today} AND ${left} > 0)::int AS missed,
                   min(i.due_date) FILTER (WHERE i.due_date < ${today} AND ${left} > 0) AS oldest,
                   bool_or(i.due_date = ${date}) AS meets, bool_or(i.due_date = ${date} AND ${left} > 0) AS unpaid_that_day,
                   max(i.instalment_no) FILTER (WHERE i.due_date <= ${date}) AS instalment_no,
                   coalesce(sum(${paid}) FILTER (WHERE i.due_date <= ${today} AND ${paid} > 0 AND ${left} > 0), 0)::numeric(14,2) AS part_paid,
                   coalesce(sum(${left}) FILTER (WHERE i.due_date <= ${today} AND ${paid} > 0 AND ${left} > 0), 0)::numeric(14,2) AS part_left,
                   coalesce(sum(${paid}) FILTER (WHERE i.due_date > ${today}), 0)::numeric(14,2) AS ahead,
                   min(i.instalment_no) FILTER (WHERE i.due_date > ${today} AND ${paid} > 0) AS ahead_from, max(i.instalment_no) FILTER (WHERE i.due_date > ${today} AND ${paid} > 0) AS ahead_to,
                   min(i.due_date) FILTER (WHERE ${left} > 0) AS next_due
              FROM repayment_instalments i JOIN repayment_schedules sc ON sc.id = i.schedule_id AND sc.is_current WHERE i.loan_id = mine.id GROUP BY i.loan_id) ins ON true
          LEFT JOIN LATERAL (
            SELECT p.loan_id, bool_or(${day(sql`p.collected_at`)} = ${date}) AS that_day, coalesce(sum(p.amount) FILTER (WHERE p.status = 'pending_confirmation'), 0) AS waiting,
                   max(p.collected_at) FILTER (WHERE EXISTS (SELECT 1 FROM payment_allocations a WHERE a.payment_id = p.id AND a.amount > 0)) AS last_paid, max(p.collected_at) FILTER (WHERE ${day(sql`p.collected_at`)} = ${date}) AS paid_at
              FROM payments p WHERE p.status IN ('posted','pending_confirmation') AND p.loan_id = mine.id GROUP BY p.loan_id) pay ON true
          LEFT JOIN LATERAL (SELECT x.loan_id, x.outcome, x.contacted_at, x.channel, x.notes, x.next_followup_at, u.full_name AS by_name FROM followups x JOIN users u ON u.id = x.agent_id WHERE x.loan_id = mine.id ORDER BY x.contacted_at DESC, x.created_at DESC LIMIT 1) fu ON true
          LEFT JOIN LATERAL (SELECT x.loan_id, x.outcome, x.contacted_at FROM followups x WHERE x.outcome <> 'paid' AND x.channel = 'meeting' AND ${day(sql`x.contacted_at`)} = ${date} AND x.loan_id = mine.id ORDER BY x.contacted_at DESC LIMIT 1) said ON true
          LEFT JOIN LATERAL (SELECT x.loan_id, x.promised_amount, x.promised_date, x.contacted_at, u.full_name AS taken_by FROM followups x JOIN users u ON u.id = x.agent_id WHERE x.outcome = 'promise_to_pay' AND x.promised_date IS NOT NULL AND x.loan_id = mine.id ORDER BY x.contacted_at DESC, x.created_at DESC LIMIT 1) pr ON true
          LEFT JOIN LATERAL (SELECT coalesce(sum(p.amount), 0) AS amount FROM payments p WHERE p.loan_id = mine.id AND p.status IN ('posted','pending_confirmation') AND p.collected_at > pr.contacted_at AND ${day(sql`p.collected_at`)} <= pr.promised_date) kept ON pr.loan_id IS NOT NULL)`;
  }

  /** Which rows of `f` a tab holds. */
  private in(tab: Exclude<DeskTab, 'collected'>, q: Query & { promise?: PromiseState }, date: string): RawBuilder<boolean> {
    const today = todayIst();
    const owes = sql`f.status = 'active' AND f.due_today + f.arrears > 0 AND f.waiting < f.due_today + f.arrears`;
    const between = (col: RawBuilder<unknown>) => sql`${q.from ? sql`AND ${col} >= ${q.from}` : sql``} ${q.to ? sql`AND ${col} <= ${q.to}` : sql``}`;
    const m = q.delay ? /^(\d+)(?:-(\d+)|\+)$/.exec(q.delay)! : null;
    const late = m ? (m[2] ? sql`AND f.days_late BETWEEN ${Number(m[1])} AND ${Number(m[2])}` : sql`AND f.days_late >= ${Number(m[1])}`) : sql``;
    switch (tab) {
      case 'to_collect':
        return sql<boolean>`(${owes} AND NOT f.paid_that_day AND NOT f.did_not_pay ${between(sql`coalesce(f.oldest, ${date}::date)`)} ${late})`;
      case 'not_collected':
        // Said on the day, or a day that is over without a payment.
        return sql<boolean>`(${owes} AND (f.did_not_pay ${date < today ? sql`OR (f.unpaid_that_day AND NOT f.paid_that_day)` : sql``}) ${late})`;
      case 'unpaid':
        return sql<boolean>`(${owes} AND f.due_today > 0 ${late})`;
      case 'part_paid':
        return sql<boolean>`(f.status = 'active' AND f.part_paid > 0 ${between(day(sql`f.last_paid`))} ${late})`;
      case 'promises':
        return sql<boolean>`(f.promise IS NOT NULL AND (f.promise <> 'kept' OR f.promised_date >= ${today}::date - ${KEPT_DAYS}::int) AND (f.promise = 'kept' OR (f.status = 'active' AND f.waiting < greatest(f.due_today + f.arrears, 0.01)))
          ${q.promise ? sql`AND f.promise = ${q.promise}` : sql``} ${between(sql`f.promised_date`)} ${late})`;
      case 'overdue':
        return sql<boolean>`(f.status = 'active' AND f.days_late > 0 ${between(sql`f.oldest`)} ${late})`;
      case 'advance':
        return sql<boolean>`(f.status = 'active' AND f.ahead > 0 ${between(sql`f.next_due`)} ${late})`;
    }
  }

  private payments(principal: Principal, q: Query, date: string): RawBuilder<unknown> {
    return sql`WITH ${this.facts(principal, q, date)}
      , paid AS (SELECT p.*, r.receipt_no FROM payments p LEFT JOIN collection_receipts r ON r.payment_id = p.id WHERE p.loan_id IN (SELECT id FROM mine) AND ${day(sql`p.collected_at`)} BETWEEN ${q.from ?? date} AND ${q.to ?? date})`;
  }

  /** The boxes, the number on every tab, the promises by state and the late groups. */
  async head(principal: Principal, q: Query) {
    const date = q.date ?? todayIst();
    const f = { branch_id: q.branch_id, center_id: q.center_id, group_id: q.group_id, agent_id: q.agent_id, loan_type: q.loan_type, pin_code: q.pin_code };
    const bands = await this.settings.get<[number, number | null][]>('overdue_ageing_bands');
    const label = ([a, b]: [number, number | null]) => (b === null ? `${a}+` : `${a}-${b}`);
    const tabs = ['to_collect', 'not_collected', 'unpaid', 'part_paid', 'promises', 'overdue', 'advance'] as const;
    const [boxes, left, counts, collected, late] = await Promise.all([
      this.figures.days(principal, f, date, date),
      this.figures.left(principal, f, date),
      sql<Record<string, number>>`WITH ${this.facts(principal, q, date)}
        SELECT ${sql.join(tabs.map((t) => sql`count(*) FILTER (WHERE ${this.in(t, q, date)})::int AS ${sql.ref(t)}`))},
               ${sql.join((['coming', 'today', 'kept', 'broken'] as const).map((p) => sql`count(*) FILTER (WHERE ${this.in('promises', { ...q, promise: p }, date)})::int AS ${sql.ref(`promise_${p}`)}`))}
          FROM f`.execute(this.db),
      sql<{ n: number }>`${this.payments(principal, q, date)} SELECT count(*) FILTER (WHERE status IN ('posted','pending_confirmation'))::int AS n FROM paid`.execute(this.db),
      sql<{ days: number; amount: string }>`WITH ${this.facts(principal, { ...q, delay: undefined }, date)} SELECT f.days_late AS days, sum(f.late)::text AS amount, count(*)::int AS n FROM f WHERE ${this.in('overdue', { ...q, delay: undefined }, date)} GROUP BY f.id, f.days_late`.execute(this.db),
    ]);
    const c = counts.rows[0]!;
    return {
      date,
      today: todayIst(),
      boxes: boxes[0]!,
      left,
      counts: { ...Object.fromEntries(tabs.map((t) => [t, c[t] ?? 0])), collected: collected.rows[0]!.n } as Record<DeskTab, number>,
      promises: { coming: c['promise_coming'] ?? 0, today: c['promise_today'] ?? 0, kept: c['promise_kept'] ?? 0, broken: c['promise_broken'] ?? 0 },
      late: bands.map((b) => {
        const rows = late.rows.filter((r) => r.days >= b[0] && (b[1] === null || r.days <= b[1]));
        return { days: label(b), people: rows.length, amount: rows.reduce((t, r) => t.plus(r.amount), new Decimal(0)).toFixed(2) };
      }),
    };
  }

  async list(principal: Principal, tab: DeskTab, q: z.infer<typeof deskListQuery>) {
    const date = q.date ?? todayIst();
    const page = decodeOffsetCursor(q.cursor, q.limit);
    if (tab === 'collected') return this.collected(principal, q, date, page);
    const base = sql`WITH ${this.facts(principal, q, date)}`;
    const where = this.in(tab, q, date);
    const order: Record<Exclude<DeskTab, 'collected'>, RawBuilder<unknown>> = {
      // Today's meetings first, in order of time; inside, center and group; people without a group come after the groups.
      to_collect: sql`(f.due_today > 0) DESC, f.in_group DESC, f.meeting_time NULLS LAST, f.center, f.group_code, f.full_name`,
      unpaid: sql`f.in_group DESC, f.meeting_time NULLS LAST, f.center, f.group_code, f.full_name`,
      not_collected: sql`f.center, f.group_code, f.full_name`,
      part_paid: sql`f.days_late DESC, f.full_name`,
      promises: sql`f.promised_date, f.full_name`,
      overdue: sql`f.days_late DESC, f.late DESC, f.full_name`,
      advance: sql`f.next_due NULLS LAST, f.full_name`,
    };
    const rows = await sql<Row & { total: number }>`${base}
      SELECT f.id AS loan_id, f.loan_no, f.loan_type, f.customer_id, f.full_name AS customer, f.customer_code, f.primary_mobile, f.photo_file_id, f.group_id, f.group_code, f.group_name, f.center_id, f.center, f.meeting_time::text AS meeting_time, f.place, f.latitude, f.longitude,
             f.instalment_no, f.payments, (SELECT lt.periods_per_year FROM loan_terms lt WHERE lt.loan_id = f.id) AS periods_per_year, f.due_today::text, f.arrears::text, (f.due_today + f.arrears)::numeric(14,2)::text AS to_collect, f.usual_savings::text, f.waiting::text AS to_be_checked, f.days_late, f.missed, f.late::text AS overdue, f.oldest::text AS oldest_due,
             f.part_paid::text, f.part_left::text, f.last_paid, f.ahead::text, f.ahead_from, f.ahead_to, f.next_due::text, f.said, f.last_outcome, f.last_contacted_at, f.last_by, f.last_notes, f.next_followup_at,
             f.promise, f.promised_amount::text, f.promised_date::text, f.taken_by, b.name AS branch, coalesce(ad.pin_code, '') AS pin_code,
             (SELECT u.full_name FROM users u WHERE u.id = (SELECT ${ScopeService.agentOfLoan()} FROM loans l WHERE l.id = f.id)) AS field_executive, count(*) OVER ()::int AS total
        FROM f JOIN branches b ON b.id = f.branch_id LEFT JOIN LATERAL (SELECT a.pin_code FROM customer_addresses a WHERE a.customer_id = f.customer_id AND a.is_current ORDER BY (a.address_type = 'present') DESC LIMIT 1) ad ON true
       WHERE ${where} ORDER BY ${order[tab]}, f.loan_no LIMIT ${page.limit} OFFSET ${page.offset}`.execute(this.db);
    const total = rows.rows[0]?.total ?? 0;
    return pageResult(rows.rows.map(({ total: _t, ...r }): Row => ({ ...r, primary_mobile: mobileFor(principal, String(r.primary_mobile)) })), page, total);
  }

  /** "Collected": payments of the day, with what waits to be checked and what was cancelled (a line through it). */
  private async collected(principal: Principal, q: Query, date: string, page: { limit: number; offset: number }) {
    const rows = await sql<Row & { total: number }>`${this.payments(principal, q, date)}
      SELECT p.id AS payment_id, p.payment_no, p.amount::text, p.payment_mode, p.transaction_reference, p.status, p.collected_at, p.receipt_no, p.paid_by_name, p.next_payments, p.loan_id, f.loan_no, f.customer_id, f.full_name AS customer, f.customer_code, f.primary_mobile, f.group_code, f.center,
             u.full_name AS taken_by, p.collected_by = ${principal.userId} AS mine, ${confirmerOf} AS confirmer,
             (SELECT coalesce(sum(a.amount), 0) FROM payment_allocations a WHERE a.payment_id = p.id AND a.amount > 0)::numeric(14,2)::text AS to_loan,
             (SELECT coalesce(sum(v.credit), 0) FROM savings_ledger v WHERE v.payment_id = p.id)::numeric(14,2)::text AS to_savings,
             (SELECT row_to_json(w) FROM (SELECT x.id, x.reason, wu.full_name AS by_name, x.requested_by = ${principal.userId} AS mine FROM payment_reversals x JOIN users wu ON wu.id = x.requested_by WHERE x.payment_id = p.id AND x.status = 'requested') w) AS wrong_entry,
             (SELECT x.reason FROM payment_reversals x WHERE x.payment_id = p.id AND x.status = 'approved') AS cancelled_because,
             count(*) OVER ()::int AS total
        FROM paid p JOIN f ON f.id = p.loan_id JOIN users u ON u.id = p.collected_by
       ORDER BY p.collected_at DESC, p.payment_no DESC LIMIT ${page.limit} OFFSET ${page.offset}`.execute(this.db);
    const total = rows.rows[0]?.total ?? 0;
    return pageResult(rows.rows.map(({ total: _t, ...r }): Row => ({ ...r, amount: money(r.amount), primary_mobile: mobileFor(principal, String(r.primary_mobile)) })), page, total);
  }

  /** The rows of a tab with its filters, every one of them, as an Excel file. */
  async export(principal: Principal, tab: DeskTab, q: Query & { promise?: PromiseState }): Promise<{ name: string; file: Buffer; rows: number }> {
    const rows: Row[] = [];
    for (let offset = 0; ; offset += EXPORT_PAGE) {
      const page = await this.list(principal, tab, { ...q, limit: EXPORT_PAGE, cursor: offset ? encodeOffsetCursor(offset) : undefined });
      rows.push(...(page.data as Row[]));
      if (!page.meta.next_cursor) break;
    }
    const date = q.date ?? todayIst();
    return { name: `collection-${tab.replace(/_/g, '-')}-${date}.xlsx`, file: await sheet(TAB_NAMES[tab], [...WHO, ...COLUMNS[tab]], rows), rows: rows.length };
  }
}

const EXPORT_PAGE = 500;
const TAB_NAMES: Record<DeskTab, string> = { to_collect: 'To collect', unpaid: 'Not collected today', collected: 'Collected', not_collected: 'Not collected', part_paid: 'Part paid', promises: 'Promise to pay', overdue: 'Overdue', advance: 'Advance' };
const WHO: SheetColumn[] = [{ key: 'customer', label: 'Name' }, { key: 'customer_code', label: 'Customer ID' }, { key: 'primary_mobile', label: 'Mobile' }, { key: 'loan_no', label: 'Loan' }, { key: 'group_code', label: 'Group' }, { key: 'center', label: 'Center' }];
const FOLLOW: SheetColumn[] = [{ key: 'last_contacted_at', label: 'Last follow-up', type: 'datetime' }, { key: 'last_by', label: 'Follow-up by' }, { key: 'field_executive', label: 'Field Executive' }, { key: 'pin_code', label: 'PIN code' }];
const DUE: SheetColumn[] = [{ key: 'instalment_no', label: 'Payment number', type: 'int' }, { key: 'payments', label: 'Payments', type: 'int' }, { key: 'due_today', label: 'Due that day', type: 'money' }, { key: 'arrears', label: 'Late', type: 'money' }, { key: 'to_collect', label: 'To collect', type: 'money' }, { key: 'days_late', label: 'Delay days', type: 'int' }];
const COLUMNS: Record<DeskTab, SheetColumn[]> = {
  to_collect: [...DUE, ...FOLLOW],
  unpaid: [...DUE, ...FOLLOW],
  not_collected: [...DUE, { key: 'said', label: 'Reason' }, { key: 'promised_date', label: 'Promised date', type: 'date' }, ...FOLLOW],
  part_paid: [{ key: 'part_paid', label: 'Paid', type: 'money' }, { key: 'part_left', label: 'Still to pay', type: 'money' }, { key: 'last_paid', label: 'Paid on', type: 'datetime' }, { key: 'days_late', label: 'Delay days', type: 'int' }, { key: 'promised_date', label: 'Promised date', type: 'date' }, ...FOLLOW],
  promises: [{ key: 'promise', label: 'Promise' }, { key: 'promised_amount', label: 'Amount promised', type: 'money' }, { key: 'promised_date', label: 'Date promised', type: 'date' }, { key: 'taken_by', label: 'Taken by' }, { key: 'days_late', label: 'Delay days', type: 'int' }, ...FOLLOW],
  overdue: [{ key: 'overdue', label: 'Overdue', type: 'money' }, { key: 'missed', label: 'Payments missed', type: 'int' }, { key: 'days_late', label: 'Delay days', type: 'int' }, { key: 'oldest_due', label: 'Unpaid since', type: 'date' }, ...FOLLOW],
  advance: [{ key: 'ahead', label: 'Paid in advance', type: 'money' }, { key: 'ahead_from', label: 'From payment', type: 'int' }, { key: 'ahead_to', label: 'To payment', type: 'int' }, { key: 'next_due', label: 'Next due', type: 'date' }, ...FOLLOW],
  collected: [{ key: 'payment_no', label: 'Payment' }, { key: 'amount', label: 'Amount', type: 'money' }, { key: 'to_loan', label: 'To the loan', type: 'money' }, { key: 'to_savings', label: 'To savings', type: 'money' }, { key: 'payment_mode', label: 'How' }, { key: 'transaction_reference', label: 'Reference' }, { key: 'collected_at', label: 'Paid', type: 'datetime' }, { key: 'taken_by', label: 'Taken by' }, { key: 'receipt_no', label: 'Receipt' }, { key: 'status', label: 'Status' }],
};
