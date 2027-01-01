import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { SalaryLine, SalaryMode, SalaryMonth, salaryAdvanceRequest, salaryChangeRequest, salaryPayRequest, salaryRateRequest } from '@newwin/contracts';
import { Decimal } from 'decimal.js';
import { sql } from 'kysely';
import type { z } from 'zod';
import type { Principal, RequestContext } from '../../common/access';
import { AuditService } from '../../common/audit.service';
import { addDays, todayIst } from '../../common/dates';
import { conflict, invalid, isUniqueViolation, notFound } from '../../common/errors';
import { IdempotencyService } from '../../common/idempotency.service';
import { DATABASE, type Database, type Executor } from '../../db/database';
import { AttendanceService } from '../attendance/attendance.service';
import { addAutomaticExpense } from '../expenses/expenses.queries';
import { CompanyService } from '../organization/company.service';
import { PdfClient } from '../templates/pdf.client';
import { monthName, paySlipHtml, type Slip } from './pay-slip';
import { countDays, withPaidDays, salaryLock, workOut } from './salary.rules';

const first = (month: string) => `${month}-01`;
const monthEnd = (month: string) => addDays(new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 1)).toISOString().slice(0, 10), -1);
const FIGURES = ['monthly_salary', 'salary', 'allowances', 'correction', 'advance', 'deductions', 'pf', 'esi', 'professional_tax', 'net_pay'] as const;
const sum = (list: readonly string[]) => list.reduce((t, v) => t.plus(v), new Decimal(0)).toFixed(2);

function totals(lines: readonly SalaryLine[]): SalaryMonth['totals'] {
  const of = (...keys: (typeof FIGURES)[number][]) => sum(lines.flatMap((l) => keys.map((k) => l[k])));
  return { salary: of('salary'), allowances: of('allowances'), correction: of('correction'), advance: of('advance'), deductions: of('deductions', 'pf', 'esi', 'professional_tax'), net_pay: of('net_pay'), expense: of('net_pay', 'advance') };
}

/** Salaries (NEWWIN_FINAL C-31). Everything but the own pay slips needs salary.manage, which only the Admin has. */
@Injectable()
export class SalaryService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
    private readonly attendance: AttendanceService,
    private readonly company: CompanyService,
    private readonly pdf: PdfClient,
    private readonly idempotency: IdempotencyService,
  ) {}

  /** Advances given up to a day, less what paid salaries took back. */
  private async openAdvances(db: Executor, upTo: string): Promise<Map<string, string>> {
    const r = await sql<{ user_id: string; open: string }>`
      SELECT a.user_id, (sum(a.amount) - coalesce((SELECT sum(l.advance) FROM salary_lines l WHERE l.user_id = a.user_id), 0))::text AS open
        FROM salary_advances a LEFT JOIN salary_advances o ON o.id = a.cancels_id
       WHERE coalesce(o.given_on, a.given_on) <= ${upTo} GROUP BY a.user_id`.execute(db);
    return new Map(r.rows.map((x) => [x.user_id, Decimal.max(x.open, 0).toFixed(2)]));
  }

  /** The salary of each person that applies in a month. */
  private async rates(db: Executor, month: string) {
    const r = await db.selectFrom('salary_rates').selectAll().distinctOn('user_id').where('valid_from', '<=', first(month)).orderBy('user_id').orderBy('valid_from', 'desc').orderBy('id', 'desc').execute();
    return new Map(r.map((x) => [x.user_id, x]));
  }

  private async paidMonth(db: Executor, month: string): Promise<SalaryMonth['paid']> {
    const m = await db.selectFrom('salary_months as m').innerJoin('branches as b', 'b.id', 'm.branch_id').innerJoin('users as u', 'u.id', 'm.paid_by')
      .select(['m.paid_on', 'm.mode', 'b.name as branch', 'u.full_name as by']).where('m.month', '=', first(month)).executeTakeFirst();
    return m ? { paid_on: String(m.paid_on), mode: m.mode as SalaryMode, branch: m.branch, by: m.by } : null;
  }

  /** One row a person. A paid month shows what was paid; any other is worked out now, so it is never out of date. */
  async month(p: Principal, month: string, db: Executor = this.db): Promise<SalaryMonth> {
    if (month > todayIst().slice(0, 7)) throw invalid('month', 'This month has not come yet');
    const paid = await this.paidMonth(db, month);
    if (paid) {
      const rows = await db.selectFrom('salary_lines').selectAll().where('month', '=', first(month)).orderBy('full_name').orderBy('id').execute();
      const lines = rows.map(({ id, month: _m, expense_id: _e, paid_days, leave_days, absent_days, ...r }) => ({ ...r, paid_days: Number(paid_days), leave_days: Number(leave_days), absent_days: Number(absent_days), slip_id: id }));
      return { month, paid, lines, no_salary: [], totals: totals(lines) };
    }
    const [att, rates, open, changes, people] = await Promise.all([
      this.attendance.month(p, month),
      this.rates(db, month),
      this.openAdvances(db, monthEnd(month)),
      db.selectFrom('salary_changes').selectAll().distinctOn('user_id').where('month', '=', first(month)).orderBy('user_id').orderBy('id', 'desc').execute(),
      sql<{ id: string; joined: string; working: boolean }>`
        SELECT id, to_char(coalesce(joining_date, (created_at AT TIME ZONE 'Asia/Kolkata')::date), 'YYYY-MM-DD') AS joined, status IN ('active','locked') AS working FROM users`.execute(db),
    ]);
    const change = new Map(changes.map((c) => [c.user_id, c]));
    const person = new Map(people.rows.map((x) => [x.id, x]));
    const lines: SalaryLine[] = [];
    const no_salary: SalaryMonth['no_salary'] = [];
    for (const a of att.people) {
      const { joined, working } = person.get(a.id)!;
      if (joined > monthEnd(month)) continue;
      const rate = rates.get(a.id);
      const who = { user_id: a.id, staff_code: a.staff_code, full_name: a.full_name };
      if (!rate) { no_salary.push(who); continue; }
      const seen = working ? null : (a.days.filter((d) => d.check_in_at || d.correction).at(-1)?.date ?? first(month));
      const counted = countDays(a.days, { joined, last: seen, leavePaid: rate.leave_paid });
      const c = change.get(a.id);
      const set = c?.paid_days == null ? null : Number(c.paid_days);
      const days = set === null ? counted : withPaidDays(counted, set, rate.leave_paid);
      const advance_open = open.get(a.id) ?? '0.00';
      const { below_zero, ...money } = workOut(rate, { paidDays: days.paid, daysInMonth: a.days.length, correction: c?.correction ?? '0', advanceOpen: advance_open, advance: c?.advance ?? null });
      lines.push({
        ...who, role_name: a.role_name, days_in_month: a.days.length, paid_days: days.paid, leave_days: days.leave, absent_days: days.absent, ...money, change_reason: c?.reason ?? null, slip_id: null,
        open: { days_to_check: days.to_check, paid_days_from_attendance: counted.paid, changed: { paid_days: set, advance: c?.advance ?? null }, advance_open, below_zero },
      });
    }
    return { month, paid: null, lines, no_salary, totals: totals(lines) };
  }

  private async lastPaid(db: Executor): Promise<string | null> {
    const r = await db.selectFrom('salary_months').select((eb) => eb.fn.max('month').as('m')).executeTakeFirst();
    return r?.m ? String(r.m).slice(0, 7) : null;
  }

  private async refuseLocked(db: Executor, month: string) {
    const last = await this.lastPaid(db);
    if (last === month) throw conflict('salary_paid');
    if (last && last > month) throw conflict((await this.paidMonth(db, month)) ? 'salary_paid' : 'salary_later_paid');
  }

  /** Everybody who can have a salary: people with a login that is not the Admin's. */
  private async staff(db: Executor, userId?: string) {
    let q = db.selectFrom('users as u').innerJoin('user_roles as ur', 'ur.user_id', 'u.id').innerJoin('roles as r', 'r.id', 'ur.role_id')
      .select(['u.id', 'u.staff_code', 'u.full_name', 'u.status', 'r.name as role_name', sql<boolean>`u.photo_file_id IS NOT NULL`.as('has_photo')]).where('r.base_role', '<>', 'ADMIN');
    if (userId) q = q.where('u.id', '=', userId);
    return q.orderBy('u.full_name').orderBy('u.id').execute();
  }

  async people() {
    const today = todayIst();
    const [staff, rates, open] = await Promise.all([this.staff(this.db), this.rates(this.db, today.slice(0, 7)), this.openAdvances(this.db, today)]);
    return staff.filter((u) => u.status !== 'deactivated' || rates.has(u.id)).map((u) => ({ ...u, monthly_salary: rates.get(u.id)?.monthly_salary ?? null, from_month: rates.get(u.id)?.valid_from.slice(0, 7) ?? null, advance_open: open.get(u.id) ?? '0.00' }));
  }

  /** One person: every salary they had, and every advance. */
  async person(userId: string) {
    const [u] = await this.staff(this.db, userId);
    if (!u) throw notFound();
    const [rates, advances, open, lastPaid] = await Promise.all([
      this.db.selectFrom('salary_rates as s').innerJoin('users as b', 'b.id', 's.created_by').select(['s.id', 's.valid_from', 's.monthly_salary', 's.allowances', 's.deductions', 's.pf', 's.esi', 's.professional_tax', 's.leave_paid', 's.created_at', 'b.full_name as by'])
        .where('s.user_id', '=', userId).orderBy('s.valid_from', 'desc').orderBy('s.id', 'desc').execute(),
      this.db.selectFrom('salary_advances as a').leftJoin('salary_advances as x', 'x.cancels_id', 'a.id').select(['a.id', 'a.given_on', 'a.amount', 'a.mode', 'a.note', 'x.note as cancelled'])
        .where('a.user_id', '=', userId).where('a.cancels_id', 'is', null).orderBy('a.given_on', 'desc').orderBy('a.created_at', 'desc').execute(),
      this.openAdvances(this.db, todayIst()),
      this.lastPaid(this.db),
    ]);
    return { ...u, last_paid_month: lastPaid, advance_open: open.get(userId) ?? '0.00', rates: rates.map(({ valid_from, ...r }) => ({ ...r, from_month: String(valid_from).slice(0, 7) })), advances };
  }

  async setRate(ctx: RequestContext, userId: string, b: z.infer<typeof salaryRateRequest>) {
    return this.db.transaction().execute(async (trx) => {
      await salaryLock(trx);
      if (!(await this.staff(trx, userId)).length) throw notFound();
      const last = await this.lastPaid(trx);
      if (last && b.from_month <= last) throw invalid('from_month', `${monthName(last)} is paid already. Choose a later month`);
      const before = (await this.rates(trx, b.from_month)).get(userId);
      const { from_month, ...set } = b;
      const row = await trx.insertInto('salary_rates').values({ user_id: userId, valid_from: first(from_month), ...set, created_by: ctx.principal!.userId }).returning('id').executeTakeFirstOrThrow();
      const old = before && { from_month: before.valid_from.slice(0, 7), monthly_salary: before.monthly_salary, allowances: before.allowances, deductions: before.deductions, pf: before.pf, esi: before.esi, professional_tax: before.professional_tax, leave_paid: before.leave_paid };
      await this.audit.write(ctx, { action: 'salary.set', entityType: 'user', entityId: userId, before: old ?? null, after: b }, trx);
      return { id: row.id };
    });
  }

  async giveAdvance(ctx: RequestContext, userId: string, key: string | undefined, b: z.infer<typeof salaryAdvanceRequest>) {
    if (b.given_on > todayIst()) throw invalid('given_on', 'This day has not come yet');
    return this.idempotency.once(ctx, `salary.advance:${userId}`, key, b, async (trx) => {
      await salaryLock(trx);
      if (!(await this.staff(trx, userId)).length) throw notFound();
      const row = await trx.insertInto('salary_advances').values({ user_id: userId, given_on: b.given_on, amount: b.amount, mode: b.mode, note: b.note || null, created_by: ctx.principal!.userId }).returning('id').executeTakeFirstOrThrow();
      await this.audit.write(ctx, { action: 'salary.advance', entityType: 'user', entityId: userId, after: { advance_id: row.id, ...b } }, trx);
      return row;
    });
  }

  /** A wrong advance gets an opposite row. What a paid salary took back already cannot be cancelled. */
  async cancelAdvance(ctx: RequestContext, id: string, reason: string) {
    try {
      return await this.db.transaction().execute(async (trx) => {
        await salaryLock(trx);
        const a = await trx.selectFrom('salary_advances').selectAll().where('id', '=', id).where('cancels_id', 'is', null).executeTakeFirst();
        if (!a) throw notFound();
        const open = (await this.openAdvances(trx, '9999-12-31')).get(a.user_id) ?? '0';
        const row = await trx.insertInto('salary_advances').values({ user_id: a.user_id, given_on: todayIst(), amount: new Decimal(a.amount).negated().toFixed(2), mode: a.mode, note: reason, cancels_id: id, created_by: ctx.principal!.userId }).returning('id').executeTakeFirstOrThrow();
        if (new Decimal(open).lt(a.amount)) throw conflict('salary_paid', 'A paid salary has taken this advance back already');
        await this.audit.write(ctx, { action: 'salary.advance_cancel', entityType: 'user', entityId: a.user_id, before: { advance_id: id, amount: a.amount, given_on: a.given_on }, after: { cancelled_by: row.id }, reason }, trx);
        return row;
      });
    } catch (err) {
      if (isUniqueViolation(err, 'salary_advances_cancels_id_key')) throw conflict('already_reversed');
      throw err;
    }
  }

  /** The Admin sets paid days, the advance taken back or a correction for one person in one month, with a reason. */
  async change(ctx: RequestContext, month: string, userId: string, b: z.infer<typeof salaryChangeRequest>) {
    return this.db.transaction().execute(async (trx) => {
      await salaryLock(trx);
      await this.refuseLocked(trx, month);
      const line = (await this.month(ctx.principal!, month, trx)).lines.find((l) => l.user_id === userId);
      if (!line) throw notFound();
      if (b.paid_days !== null && b.paid_days > line.days_in_month) throw invalid('paid_days', `${monthName(month)} has ${line.days_in_month} days`);
      if (b.advance !== null && new Decimal(b.advance).gt(line.open!.advance_open)) throw invalid('advance', 'More than the advance that is still open');
      await trx.insertInto('salary_changes').values({ month: first(month), user_id: userId, paid_days: b.paid_days === null ? null : b.paid_days.toFixed(1), advance: b.advance, correction: b.correction, reason: b.reason, created_by: ctx.principal!.userId }).execute();
      await this.audit.write(ctx, { action: 'salary.change', entityType: 'user', entityId: userId, before: { month, paid_days: line.paid_days, advance: line.advance, correction: line.correction }, after: { month, ...b }, reason: b.reason }, trx);
      return { user_id: userId, month };
    });
  }

  /** "Mark as paid": keeps the figures, makes one Salary expense a person, and locks the month. */
  async pay(ctx: RequestContext, month: string, b: z.infer<typeof salaryPayRequest>) {
    const by = ctx.principal!.userId;
    if (b.paid_on > todayIst()) throw invalid('paid_on', 'This day has not come yet');
    if (b.paid_on < first(month)) throw invalid('paid_on', `Must be on or after 1 ${monthName(month)}`);
    return this.db.transaction().execute(async (trx) => {
      await salaryLock(trx);
      await this.refuseLocked(trx, month);
      const branch = await trx.selectFrom('branches').select('id').where('id', '=', b.branch_id).executeTakeFirst();
      if (!branch) throw invalid('branch_id', 'Choose a branch');
      const m = await this.month(ctx.principal!, month, trx);
      const names = (f: (l: SalaryLine) => boolean) => m.lines.filter(f).map((l) => l.full_name).join(', ');
      const check = names((l) => l.open!.days_to_check.length > 0);
      const below = names((l) => l.open!.below_zero);
      if (!m.lines.length) throw conflict('salary_not_ready', 'Nobody has a salary in this month');
      if (check) throw conflict('salary_not_ready', `Days to check in Attendance: ${check}`);
      if (below) throw conflict('salary_not_ready', `More is taken off than was earned: ${below}`);
      if (!new Decimal(m.totals.net_pay).eq(b.net_total)) throw conflict('salary_changed');
      const company = await this.company.forPapers(trx);
      await trx.insertInto('salary_months').values({ month: first(month), paid_on: b.paid_on, mode: b.mode, branch_id: b.branch_id, company_name: company.legal_name ?? company.display_name, company_address: company.address, paid_by: by }).execute();
      for (const { open: _o, slip_id: _s, paid_days, leave_days, absent_days, ...l } of m.lines) {
        // The money the person really got for the month: today's net pay and the advance they had before.
        const amount = new Decimal(l.net_pay).plus(l.advance);
        const slip = randomUUID();
        const expense = amount.isZero() ? null : await addAutomaticExpense(trx, { source: 'salary', source_id: slip, branch_id: b.branch_id, category_code: 'salary', amount: amount.toFixed(2), date: b.paid_on, note: `Salary of ${monthName(month)}: ${l.full_name}, ${l.staff_code}`, paid_to: l.full_name, payment_mode: b.mode === 'bank' ? 'bank_transfer' : b.mode, created_by: by });
        await trx.insertInto('salary_lines').values({ id: slip, ...l, month: first(month), paid_days: paid_days.toFixed(1), leave_days: leave_days.toFixed(1), absent_days: absent_days.toFixed(1), expense_id: expense?.id ?? null }).execute();
      }
      await this.audit.write(ctx, { action: 'salary.pay', entityType: 'salary_month', entityId: month, after: { month, paid_on: b.paid_on, mode: b.mode, people: m.lines.length, net_pay: m.totals.net_pay, expense: m.totals.expense } }, trx);
      return { month };
    });
  }

  /** The person's own pay slips. */
  async ownSlips(p: Principal) {
    const r = await this.db.selectFrom('salary_lines as l').innerJoin('salary_months as m', 'm.month', 'l.month').select(['l.id', 'l.month', 'l.net_pay', 'm.paid_on']).where('l.user_id', '=', p.userId).orderBy('l.month', 'desc').execute();
    return r.map((x) => ({ ...x, month: String(x.month).slice(0, 7) }));
  }

  /** The own pay slip, or any one for the Admin. Somebody else's answers as if it did not exist. */
  async slipPdf(p: Principal, id: string): Promise<{ bytes: Buffer; name: string }> {
    const s = await this.db.selectFrom('salary_lines as l').innerJoin('salary_months as m', 'm.month', 'l.month').selectAll('l').select(['m.paid_on', 'm.mode', 'm.company_name', 'm.company_address']).where('l.id', '=', id).executeTakeFirst();
    if (!s || (s.user_id !== p.userId && !p.permissions.has('salary.manage'))) throw notFound();
    return { bytes: await this.pdf.render(paySlipHtml(s as Slip)), name: `pay-slip-${s.staff_code}-${String(s.month).slice(0, 7)}.pdf` };
  }
}
