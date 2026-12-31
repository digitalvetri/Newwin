import { Inject, Injectable } from '@nestjs/common';
import type { ledgerQuery, loanListQuery, scheduleQuery } from '@newwin/contracts';
import { closureQuote } from '@newwin/finance-engine';
import Decimal from 'decimal.js';
import { sql } from 'kysely';
import type { z } from 'zod';
import type { Principal } from '../../common/access';
import { todayIst } from '../../common/dates';
import { AppError, notFound } from '../../common/errors';
import { decodeOffsetCursor, likePattern, pageResult } from '../../common/pagination';
import { ScopeService } from '../../common/scope.service';
import { DATABASE, type Database } from '../../db/database';
import { SettingsService } from '../settings/settings.service';
import { build, firstDueOn, loadPolicy, termsMissing, workingCalendar } from './terms';

const money = (v: unknown) => new Decimal(String(v ?? 0)).toFixed(2);

/**
 * Loan accounts (§27.19). Balances come from the ledger view only (§24.1 "the ledger is the
 * financial truth"); instalment status is derived on read, never stored (§24.6).
 */
@Injectable()
export class LoansService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly scope: ScopeService,
    private readonly settings: SettingsService,
  ) {}

  private async visible(principal: Principal, id: string) {
    if (!(await this.scope.loanVisible(principal, id))) throw notFound();
  }

  async list(principal: Principal, q: z.infer<typeof loanListQuery>) {
    const page = decodeOffsetCursor(q.cursor, q.limit);
    const scope = this.scope.of(principal);
    let base = this.db
      .selectFrom('loans as l')
      .innerJoin('customers as c', 'c.id', 'l.customer_id')
      .innerJoin('v_loan_balances as b', 'b.loan_id', 'l.id')
      .leftJoin('groups as g', 'g.id', 'l.group_id');
    if (!scope.all) base = base.where('l.id', 'in', sql<string>`(SELECT id FROM (${this.scope.loansOf(scope)}) s)`);
    if (q.status) base = base.where('l.status', '=', q.status);
    if (q.loan_type) base = base.where('l.loan_type', '=', q.loan_type);
    if (q.group_id) base = base.where('l.group_id', '=', q.group_id);
    if (q.customer_id) base = base.where('l.customer_id', '=', q.customer_id);
    if (q.application_id) base = base.where('l.application_id', '=', q.application_id);
    if (q.branch_id) base = base.where('l.branch_id', '=', q.branch_id);
    if (q.agent_id) base = base.where('l.id', 'in', sql<string>`(SELECT id FROM (${this.scope.loansOf(q.agent_id)}) s)`);
    if (q.q) {
      const like = likePattern(q.q);
      base = base.where((eb) => eb.or([eb('l.loan_no', 'ilike', like), eb('c.full_name', 'ilike', like), eb('c.customer_code', 'ilike', like)]));
    }
    const total = Number((await base.select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirst())?.n ?? 0);
    const rows = await base
      .select([
        'l.id',
        'l.loan_no',
        'l.loan_type',
        'l.status',
        'l.sanctioned_amount',
        'l.disbursed_amount',
        'l.sanctioned_at',
        'l.activated_at',
        'l.application_id',
        'c.id as customer_id',
        'c.customer_code',
        'c.full_name',
        'g.name as group_name',
        'b.principal_outstanding',
        'b.interest_due_unpaid',
        sql<string | null>`(SELECT d.status FROM disbursements d WHERE d.loan_id = l.id ORDER BY d.created_at DESC LIMIT 1)`.as('disbursement_status'),
      ])
      .orderBy('l.sanctioned_at', 'desc')
      .orderBy('l.id')
      .limit(page.limit)
      .offset(page.offset)
      .execute();
    return pageResult(
      rows.map((r) => ({ ...r, principal_outstanding: money(r.principal_outstanding), interest_due_unpaid: money(r.interest_due_unpaid) })),
      page,
      total,
    );
  }

  async get(principal: Principal, id: string) {
    await this.visible(principal, id);
    const l = await this.db
      .selectFrom('loans as l')
      .innerJoin('customers as c', 'c.id', 'l.customer_id')
      .innerJoin('loan_applications as a', 'a.id', 'l.application_id')
      .innerJoin('loan_products as p', 'p.id', 'a.product_id')
      .leftJoin('loan_terms as t', 't.loan_id', 'l.id')
      .leftJoin('interest_policies as ip', 'ip.id', 't.interest_policy_id')
      .innerJoin('v_loan_balances as b', 'b.loan_id', 'l.id')
      .leftJoin('groups as g', 'g.id', 'l.group_id')
      .select([
        'l.id',
        'l.loan_no',
        'l.loan_type',
        'l.status',
        'l.sanctioned_amount',
        'l.disbursed_amount',
        'l.sanctioned_at',
        'l.activated_at',
        'l.closed_at',
        'l.closure_type',
        'l.application_id',
        'l.application_member_id',
        'l.version',
        'a.application_no',
        'p.name as product_name',
        'c.id as customer_id',
        'c.customer_code',
        'c.full_name',
        'g.id as group_id',
        'g.name as group_name',
        'ip.code as policy_code',
        'ip.version as policy_version',
        't.method',
        't.annual_rate_pct',
        't.periods_per_year',
        't.tenure_weeks',
        't.processing_fee',
        't.document_charge',
        't.effective_annual_rate_pct',
        't.allocation_order',
        't.rounding_unit',
        't.rounding_mode',
        't.holiday_rule',
        't.penal_rule',
        't.prepayment_rule',
        't.frozen_at',
        'b.principal_outstanding',
        'b.interest_due_unpaid',
        'b.fees_due_unpaid',
        'b.penalty_due_unpaid',
        'b.advance_held',
      ])
      .where('l.id', '=', id)
      .executeTakeFirstOrThrow();
    const next = await this.db
      .selectFrom('repayment_instalments as i')
      .innerJoin('repayment_schedules as s', 's.id', 'i.schedule_id')
      .select(['i.instalment_no', 'i.due_date', 'i.total_due', 'i.principal_paid', 'i.interest_paid'])
      .where('i.loan_id', '=', id)
      .where('s.is_current', '=', true)
      .where(sql<boolean>`i.principal_paid + i.interest_paid < i.total_due`)
      .orderBy('i.instalment_no')
      .executeTakeFirst();
    const { principal_outstanding, interest_due_unpaid, fees_due_unpaid, penalty_due_unpaid, advance_held, ...rest } = l;
    // §18.7: a closed loan shows its no-dues certificate, or why there is none.
    let closure = null;
    if (l.status === 'closed') {
      const cert = await this.db
        .selectFrom('generated_documents as g')
        .innerJoin('document_templates as t', 't.id', 'g.template_id')
        .select(['g.id', 'g.document_no', 'g.status', 'g.file_id', 'g.error_message'])
        .where('g.loan_id', '=', id)
        .where('t.code', '=', 'CLOSURE_CERTIFICATE')
        .where('g.voided_at', 'is', null)
        .orderBy('g.generated_at', 'desc')
        .executeTakeFirst();
      const active = await this.db.selectFrom('document_templates').select('id').where('code', '=', 'CLOSURE_CERTIFICATE').where('status', '=', 'active').executeTakeFirst();
      closure = {
        closure_type: l.closure_type,
        closed_at: l.closed_at,
        certificate: cert ?? null,
        reason: cert ? null : active ? 'The certificate was not generated; generate it again from Documents' : 'Certificate template is a draft: activate it in Templates',
      };
    }
    return {
      ...rest,
      closure,
      /** F-01: no approved terms. The page says so instead of failing; the loan cannot be paid. */
      terms_missing: l.policy_code === null,
      is_dummy_policy: l.policy_code?.startsWith('DUMMY') ?? false,
      balances: {
        principal_outstanding: money(principal_outstanding),
        interest_due_unpaid: money(interest_due_unpaid),
        fees_due_unpaid: money(fees_due_unpaid),
        penalty_due_unpaid: money(penalty_due_unpaid),
        advance_held: money(advance_held),
      },
      next_due: next
        ? { instalment_no: next.instalment_no, due_date: String(next.due_date).slice(0, 10), amount: new Decimal(String(next.total_due)).minus(next.principal_paid).minus(next.interest_paid).toFixed(2) }
        : null,
    };
  }

  async ledger(principal: Principal, id: string, q: z.infer<typeof ledgerQuery>) {
    await this.visible(principal, id);
    const page = decodeOffsetCursor(q.cursor, q.limit);
    let base = this.db.selectFrom('loan_ledger as g').innerJoin('users as u', 'u.id', 'g.posted_by').where('g.loan_id', '=', id);
    if (q.from) base = base.where('g.value_date', '>=', q.from);
    if (q.to) base = base.where('g.value_date', '<=', q.to);
    const total = Number((await base.select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirst())?.n ?? 0);
    const rows = await base
      .select(['g.id', 'g.posting_id', 'g.entry_type', 'g.component', 'g.debit', 'g.credit', 'g.value_date', 'g.disbursement_id', 'g.instalment_id', 'g.reverses_entry_id', 'g.narration', 'g.posted_at', 'u.full_name as posted_by'])
      .orderBy('g.id')
      .limit(page.limit)
      .offset(page.offset)
      .execute();
    // Running principal balance from the first entry, so a later page still shows the right figure.
    const before = rows.length
      ? await this.db
          .selectFrom('loan_ledger')
          .select(sql<string>`coalesce(sum(debit - credit) FILTER (WHERE component = 'principal'), 0)`.as('p'))
          .where('loan_id', '=', id)
          .where('id', '<', rows[0]!.id)
          .executeTakeFirstOrThrow()
      : { p: '0' };
    let principalBalance = new Decimal(before.p);
    return pageResult(
      rows.map((r) => {
        if (r.component === 'principal') principalBalance = principalBalance.plus(r.debit).minus(r.credit);
        return { ...r, id: String(r.id), reverses_entry_id: r.reverses_entry_id === null ? null : String(r.reverses_entry_id), debit: money(r.debit), credit: money(r.credit), value_date: String(r.value_date).slice(0, 10), principal_balance: principalBalance.toFixed(2) };
      }),
      page,
      total,
    );
  }

  async firstDue(principal: Principal, id: string, givenOn: string) {
    await this.visible(principal, id);
    const l = await this.db.selectFrom('loans as l').leftJoin('loan_terms as t', 't.loan_id', 'l.id').select(['l.branch_id', 'l.sanctioned_amount', 't.interest_policy_id', 't.tenure_weeks']).where('l.id', '=', id).executeTakeFirstOrThrow();
    const policy = l.interest_policy_id ? await loadPolicy(this.db, l.interest_policy_id) : null;
    if (!policy || !l.tenure_weeks) throw termsMissing();
    const { schedule } = build(policy, l.sanctioned_amount, l.tenure_weeks, givenOn, await workingCalendar(this.db, this.settings, l.branch_id, policy.holiday_rule));
    const due = schedule.instalments[0]!.dueDate;
    return { first_due_date: due, moved_for_holiday: due !== firstDueOn(givenOn, policy.periods_per_year) };
  }

  async schedule(principal: Principal, id: string, q: z.infer<typeof scheduleQuery>) {
    await this.visible(principal, id);
    let s = this.db.selectFrom('repayment_schedules').select(['id', 'version_no', 'principal_total', 'interest_total', 'instalment_count', 'is_current', 'reason', 'engine_version', 'created_at']).where('loan_id', '=', id);
    s = q.version ? s.where('version_no', '=', q.version) : s.where('is_current', '=', true);
    const header = await s.executeTakeFirst();
    if (!header) {
      if (q.version) throw notFound();
      return { schedule: null, instalments: [], note: 'The schedule is built when the money is disbursed' };
    }
    const today = todayIst();
    const rows = await this.db
      .selectFrom('repayment_instalments')
      .select(['id', 'instalment_no', 'due_date', 'principal_due', 'interest_due', 'total_due', 'principal_paid', 'interest_paid'])
      .where('schedule_id', '=', header.id)
      .orderBy('instalment_no')
      .execute();
    let left = new Decimal(header.principal_total);
    const instalments = rows.map((r) => {
      left = left.minus(r.principal_due);
      const due = String(r.due_date).slice(0, 10);
      const paid = new Decimal(r.principal_paid).plus(r.interest_paid);
      const total = new Decimal(String(r.total_due));
      const status = paid.gte(total) ? 'paid' : paid.gt(0) ? (due < today ? 'overdue' : 'partly_paid') : due < today ? 'overdue' : due === today ? 'due' : 'upcoming';
      return {
        id: r.id,
        instalment_no: r.instalment_no,
        due_date: due,
        principal_due: money(r.principal_due),
        interest_due: money(r.interest_due),
        total_due: total.toFixed(2),
        paid: paid.toFixed(2),
        principal_left: left.toFixed(2),
        status,
      };
    });
    return { schedule: { ...header, principal_total: money(header.principal_total), interest_total: money(header.interest_total) }, instalments };
  }

  /**
   * §18.7. Early closure follows the loan's frozen prepayment rule; while the company has not set
   * one (Q-35) the quote is refused rather than guessed.
   */
  async closureQuote(principal: Principal, id: string) {
    await this.visible(principal, id);
    const t = await this.db
      .selectFrom('loan_terms as t')
      .innerJoin('loans as l', 'l.id', 't.loan_id')
      .select(['t.prepayment_rule', 'l.status'])
      .where('t.loan_id', '=', id)
      .executeTakeFirst();
    if (!t) throw termsMissing();
    const rule = t.prepayment_rule as { future_interest?: 'drop' | 'charge_in_full' } | null;
    if (!rule?.future_interest) throw new AppError(409, 'policy_tbd', { detail: 'The early-closure rule is not set for this loan' });
    if (t.status !== 'active') throw new AppError(409, 'invalid_transition', { detail: `A ${t.status} loan has no closure quote` });
    const today = todayIst();
    const r = await this.db
      .selectFrom('repayment_instalments as i')
      .innerJoin('repayment_schedules as s', 's.id', 'i.schedule_id')
      .select([
        sql<string>`coalesce(sum(i.principal_due - i.principal_paid), 0)`.as('principal_left'),
        sql<string>`coalesce(sum(i.interest_due - i.interest_paid) FILTER (WHERE i.due_date <= ${today}), 0)`.as('interest_due'),
        sql<string>`coalesce(sum(i.interest_due - i.interest_paid) FILTER (WHERE i.due_date > ${today}), 0)`.as('future_interest'),
      ])
      .where('i.loan_id', '=', id)
      .where('s.is_current', '=', true)
      .executeTakeFirstOrThrow();
    const b = await this.db.selectFrom('v_loan_balances').select('advance_held').where('loan_id', '=', id).executeTakeFirstOrThrow();
    return closureQuote(
      {
        asOf: today,
        instalments: [],
        allocations: [],
        overdueAmount: '0.00',
        daysOverdue: 0,
        dueToDate: '0.00',
        principalLeft: money(r.principal_left),
        interestDue: money(r.interest_due),
        futureInterest: money(r.future_interest),
        advance: money(b.advance_held),
      },
      rule.future_interest,
    );
  }
}
