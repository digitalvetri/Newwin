import { Inject, Injectable } from '@nestjs/common';
import type { overdueQuery, overdueSummaryQuery } from '@newwin/contracts';
import Decimal from 'decimal.js';
import { sql, type RawBuilder } from 'kysely';
import type { z } from 'zod';
import type { Principal } from '../../common/access';
import { invalid } from '../../common/errors';
import { decodeOffsetCursor, pageResult } from '../../common/pagination';
import { ScopeService } from '../../common/scope.service';
import { DATABASE, type Database } from '../../db/database';
import { SettingsService } from '../settings/settings.service';

type Band = [number, number | null];
const label = ([from, to]: Band) => (to === null ? `${from}+` : `${from}-${to}`);

/**
 * §20 overdue: loans with an unpaid instalment whose due date has passed (v_overdue_loans). Only
 * the oldest unpaid due date decides the band, so a loan is counted once (§20.2). Bands come from
 * the overdue_ageing_bands setting and are for internal monitoring, not asset classification.
 * "Overdue" is the unpaid part of instalments already due; "outstanding" is everything still owed.
 */
@Injectable()
export class OverdueService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly scope: ScopeService,
    private readonly settings: SettingsService,
  ) {}

  private async bands(): Promise<Band[]> {
    return this.settings.get<Band[]>('overdue_ageing_bands');
  }

  private bandCase(bands: Band[]): RawBuilder<string> {
    const whens = bands.map((b) => (b[1] === null ? sql`WHEN o.days_overdue >= ${b[0]} THEN ${label(b)}` : sql`WHEN o.days_overdue BETWEEN ${b[0]} AND ${b[1]} THEN ${label(b)}`));
    return sql<string>`CASE ${sql.join(whens, sql` `)} ELSE 'unbanded' END`;
  }

  private base(principal: Principal, bands: Band[], q: Partial<z.infer<typeof overdueQuery>>) {
    const s = this.scope.of(principal);
    let band = sql``;
    if (q.band) {
      const b = bands.find((x) => label(x) === q.band);
      if (!b) throw invalid('band', `Use one of ${bands.map(label).join(', ')}`);
      band = b[1] === null ? sql`AND o.days_overdue >= ${b[0]}` : sql`AND o.days_overdue BETWEEN ${b[0]} AND ${b[1]}`;
    }
    return sql`
      FROM v_overdue_loans o
      JOIN loans l ON l.id = o.loan_id
      JOIN customers c ON c.id = l.customer_id
      JOIN branches b ON b.id = l.branch_id
      LEFT JOIN groups g ON g.id = l.group_id
      LEFT JOIN centers ce ON ce.id = coalesce(g.center_id, c.center_id)
      LEFT JOIN LATERAL (SELECT ca.agent_id, u.full_name FROM collection_assignments ca JOIN users u ON u.id = ca.agent_id WHERE ca.loan_id = l.id AND ca.effective_to IS NULL ORDER BY ca.effective_from DESC LIMIT 1) ag ON true
      LEFT JOIN LATERAL (SELECT a.pin_code, coalesce(a.village, a.area, a.city) AS place FROM customer_addresses a WHERE a.customer_id = c.id AND a.is_current ORDER BY (a.address_type = 'present') DESC LIMIT 1) ad ON true
      LEFT JOIN LATERAL (SELECT f.outcome, f.contacted_at, f.promised_date FROM followups f WHERE f.loan_id = l.id ORDER BY f.contacted_at DESC, f.created_at DESC LIMIT 1) lf ON true
      WHERE true
        ${band}
        ${q.agent_id ? sql`AND ag.agent_id = ${q.agent_id}` : sql``}
        ${q.branch_id ? sql`AND l.branch_id = ${q.branch_id}` : sql``}
        ${q.center_id ? sql`AND ce.id = ${q.center_id}` : sql``}
        ${q.pin_code ? sql`AND ad.pin_code = ${q.pin_code}` : sql``}
        ${q.hardship === undefined ? sql`` : q.hardship ? sql`AND lf.outcome = 'hardship'` : sql`AND lf.outcome IS DISTINCT FROM 'hardship'`}
        ${s.kind === 'agent' ? sql`AND l.id IN (SELECT id FROM (${this.scope.loansOf(s.agentId)}) sc)` : sql``}`;
  }

  async list(principal: Principal, q: z.infer<typeof overdueQuery>) {
    const bands = await this.bands();
    const page = decodeOffsetCursor(q.cursor, q.limit);
    const base = this.base(principal, bands, q);
    const total = await sql<{ n: string }>`SELECT count(*) AS n ${base}`.execute(this.db);
    const rows = await sql<Record<string, unknown>>`
      SELECT l.id AS loan_id, l.loan_no, l.loan_type, c.id AS customer_id, c.customer_code, c.full_name AS customer, g.id AS group_id, g.name AS "group",
             b.name AS branch, ce.name AS center, ad.pin_code, ad.place, ag.agent_id, ag.full_name AS agent,
             o.oldest_unpaid_due_date::text AS due_date, o.days_overdue, o.unpaid_instalments::int AS unpaid_instalments,
             o.overdue_amount::text AS overdue_amount,
             (SELECT coalesce(sum(i.principal_paid + i.interest_paid), 0) FROM repayment_instalments i JOIN repayment_schedules s ON s.id = i.schedule_id AND s.is_current
               WHERE i.loan_id = l.id AND i.due_date < (now() AT TIME ZONE 'Asia/Kolkata')::date)::text AS paid_amount,
             (SELECT coalesce(sum(i.total_due), 0) FROM repayment_instalments i JOIN repayment_schedules s ON s.id = i.schedule_id AND s.is_current
               WHERE i.loan_id = l.id AND i.due_date < (now() AT TIME ZONE 'Asia/Kolkata')::date)::text AS due_amount,
             (SELECT coalesce(sum(i.total_due - i.principal_paid - i.interest_paid), 0) FROM repayment_instalments i JOIN repayment_schedules s ON s.id = i.schedule_id AND s.is_current
               WHERE i.loan_id = l.id)::text AS outstanding,
             ${this.bandCase(bands)} AS band,
             lf.outcome AS last_outcome, lf.contacted_at AS last_contacted_at, lf.promised_date::text AS promised_date, (lf.outcome = 'hardship') AS hardship
      ${base}
      ORDER BY o.days_overdue DESC, c.full_name
      LIMIT ${page.limit} OFFSET ${page.offset}`.execute(this.db);
    const money = (v: unknown) => new Decimal(String(v ?? 0)).toFixed(2);
    return pageResult(
      rows.rows.map((r) => ({ ...r, overdue_amount: money(r.overdue_amount), paid_amount: money(r.paid_amount), due_amount: money(r.due_amount), outstanding: money(r.outstanding), hardship: r.hardship === true })),
      page,
      Number(total.rows[0]?.n ?? 0),
    );
  }

  /** Ageing totals by band, optionally split by agent, branch, center or location (PIN code). */
  async summary(principal: Principal, q: z.infer<typeof overdueSummaryQuery>) {
    const bands = await this.bands();
    const base = this.base(principal, bands, {});
    const key =
      q.group_by === 'agent'
        ? sql`ag.agent_id::text AS key, coalesce(ag.full_name, 'Not assigned') AS name`
        : q.group_by === 'branch'
          ? sql`b.id::text AS key, b.name AS name`
          : q.group_by === 'center'
            ? sql`ce.id::text AS key, coalesce(ce.name, 'No center') AS name`
            : q.group_by === 'location'
              ? sql`ad.pin_code AS key, coalesce(ad.pin_code || ' ' || ad.place, 'No address') AS name`
              : sql`NULL::text AS key, 'All' AS name`;
    const rows = await sql<{ key: string | null; name: string; band: string; loans: string; amount: string; outstanding: string }>`
      SELECT key, name, band, count(*)::text AS loans, sum(overdue_amount)::text AS amount, sum(outstanding)::text AS outstanding FROM (
        SELECT ${key}, ${this.bandCase(bands)} AS band, o.overdue_amount,
               (SELECT coalesce(sum(i.total_due - i.principal_paid - i.interest_paid), 0) FROM repayment_instalments i JOIN repayment_schedules s ON s.id = i.schedule_id AND s.is_current WHERE i.loan_id = l.id) AS outstanding
        ${base}) t
      GROUP BY key, name, band ORDER BY name, band`.execute(this.db);
    const order = bands.map(label);
    const groups = new Map<string, { key: string | null; name: string; bands: { band: string; loans: number; amount: string }[]; loans: number; amount: Decimal; outstanding: Decimal }>();
    for (const r of rows.rows) {
      const k = r.key ?? `name:${r.name}`;
      const g = groups.get(k) ?? { key: r.key, name: r.name, bands: order.map((b) => ({ band: b, loans: 0, amount: '0.00' })), loans: 0, amount: new Decimal(0), outstanding: new Decimal(0) };
      const slot = g.bands.find((b) => b.band === r.band);
      if (slot) {
        slot.loans = Number(r.loans);
        slot.amount = new Decimal(r.amount).toFixed(2);
      }
      g.loans += Number(r.loans);
      g.amount = g.amount.plus(r.amount);
      g.outstanding = g.outstanding.plus(r.outstanding);
      groups.set(k, g);
    }
    const totals = order.map((b) => {
      const inBand = rows.rows.filter((r) => r.band === b);
      return { band: b, loans: inBand.reduce((t, r) => t + Number(r.loans), 0), amount: inBand.reduce((t, r) => t.plus(r.amount), new Decimal(0)).toFixed(2) };
    });
    return {
      data: totals,
      groups: [...groups.values()].map((g) => ({ key: g.key, name: g.name, loans: g.loans, amount: g.amount.toFixed(2), outstanding: g.outstanding.toFixed(2), bands: g.bands })),
      group_by: q.group_by ?? null,
      note: 'Ageing bands are for internal monitoring (§20.2), not a regulatory asset classification',
    };
  }
}
