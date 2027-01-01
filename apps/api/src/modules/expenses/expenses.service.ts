import { Inject, Injectable } from '@nestjs/common';
import { type expenseCategoryCreateRequest, type expenseCategoryPatchRequest, type expenseCreateRequest, type expenseDecideRequest, type expenseIncomeQuery, type expenseListQuery, type expenseRepeatConfirmRequest, type expenseRepeatCreateRequest, type expenseRepeatPatchRequest, type expenseRepeatSkipRequest, type expenseYearQuery } from '@newwin/contracts';
import { Decimal } from 'decimal.js';
import { sql, type Transaction } from 'kysely';
import type { z } from 'zod';
import type { Principal, RequestContext } from '../../common/access';
import { AuditService } from '../../common/audit.service';
import { todayIst } from '../../common/dates';
import { AppError, conflict, forbidden, invalid, isUniqueViolation, notFound, type PgError } from '../../common/errors';
import { IdempotencyService } from '../../common/idempotency.service';
import { ScopeService } from '../../common/scope.service';
import { DATABASE, type Database } from '../../db/database';
import type { DB } from '../../db/schema';
import { FilesService } from '../files/files.service';
import { rangeOf } from '../reports/filters';
import { countedTotal, expenseEntries, incomeByPart, incomeEntries, monthlyTotals, type ExpenseEntry, type IncomePart } from './expenses.queries';

const CATEGORY = ['id', 'name', 'code', 'is_active', 'monthly_limit'] as const;
const lastDay = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
/** `n` months before or after, as YYYY-MM. */
const shift = (month: string, n: number) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 + n, 1)).toISOString().slice(0, 7);

export interface LimitUse {
  category_id: string;
  category: string;
  limit: string;
  used: string;
  percent: number;
  level: 'ok' | 'near' | 'over';
}
export interface PreparedExpense {
  repeat_id: string;
  month: string;
  due_on: string;
  category: string;
  branch: string;
  amount: string;
  paid_to: string | null;
  payment_mode: string;
  note: string | null;
}

/**
 * C-29: expenses and the monthly profit or loss. Rows are append-only: a mistake gets a correcting row,
 * and the Admin's OK is a row of its own. Only counted rows are in a total.
 */
@Injectable()
export class ExpensesService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
    private readonly files: FilesService,
    private readonly scope: ScopeService,
    private readonly idempotency: IdempotencyService,
  ) {}

  // ---------- Categories ----------

  async listCategories() {
    const rows = await this.db
      .selectFrom('expense_categories as c')
      .select(['c.id', 'c.name', 'c.code', 'c.is_active', 'c.monthly_limit'])
      .select(sql<boolean>`EXISTS (SELECT 1 FROM expenses e WHERE e.category_id = c.id) OR EXISTS (SELECT 1 FROM expense_repeats r WHERE r.category_id = c.id) OR c.code IN ('salary','credit_check')`.as('in_use'))
      .orderBy(sql`lower(c.name)`)
      .execute();
    // "Other" is the last choice, not the one between Office repair and Rent.
    return [...rows.filter((c) => c.code !== 'other'), ...rows.filter((c) => c.code === 'other')];
  }

  private async nameFree(name: string, except?: string) {
    const clash = await this.db.selectFrom('expense_categories').select('id').where(sql<boolean>`lower(btrim(name)) = lower(btrim(${name}))`).executeTakeFirst();
    if (clash && clash.id !== except) throw conflict('duplicate_name', 'A category with this name already exists');
  }

  async createCategory(ctx: RequestContext, b: z.infer<typeof expenseCategoryCreateRequest>) {
    await this.nameFree(b.name);
    return this.db.transaction().execute(async (trx) => {
      const row = await trx.insertInto('expense_categories').values({ name: b.name, monthly_limit: b.monthly_limit ?? null, created_by: ctx.principal!.userId }).returning(CATEGORY).executeTakeFirstOrThrow();
      await this.audit.write(ctx, { action: 'expense_category.create', entityType: 'expense_category', entityId: row.id, after: row }, trx);
      return row;
    });
  }

  async patchCategory(ctx: RequestContext, id: string, b: z.infer<typeof expenseCategoryPatchRequest>) {
    if (b.name) await this.nameFree(b.name, id);
    return this.db.transaction().execute(async (trx) => {
      const before = await trx.selectFrom('expense_categories').select(CATEGORY).where('id', '=', id).forUpdate().executeTakeFirst();
      if (!before) throw notFound();
      const change = { name: b.name ?? before.name, is_active: b.is_active ?? before.is_active, monthly_limit: b.monthly_limit === undefined ? before.monthly_limit : b.monthly_limit };
      const row = await trx.updateTable('expense_categories').set(change).where('id', '=', id).returning(CATEGORY).executeTakeFirstOrThrow();
      await this.audit.write(ctx, { action: 'expense_category.update', entityType: 'expense_category', entityId: id, before, after: row }, trx);
      return row;
    });
  }

  /** One that was never used can go. One in use is hidden instead, so old entries keep their name. */
  async deleteCategory(ctx: RequestContext, id: string) {
    try {
      await this.db.transaction().execute(async (trx) => {
        const before = await trx.selectFrom('expense_categories').select(CATEGORY).where('id', '=', id).executeTakeFirst();
        if (!before) throw notFound();
        if (before.code === 'salary' || before.code === 'credit_check') throw conflict('category_in_use', 'The app itself writes expenses in this category. Hide it instead');
        await trx.deleteFrom('expense_categories').where('id', '=', id).execute();
        await this.audit.write(ctx, { action: 'expense_category.delete', entityType: 'expense_category', entityId: id, before }, trx);
      });
    } catch (err) {
      if ((err as PgError).code === '23503') throw conflict('category_in_use');
      throw err;
    }
  }

  // ---------- Entries ----------

  private async usable(b: { branch_id: string; category_id: string }) {
    const branch = await this.db.selectFrom('branches').select('id').where('id', '=', b.branch_id).executeTakeFirst();
    if (!branch) throw invalid('branch_id', 'Choose a branch');
    const cat = await this.db.selectFrom('expense_categories').select('is_active').where('id', '=', b.category_id).executeTakeFirst();
    if (!cat?.is_active) throw invalid('category_id', 'Choose an active category');
  }

  private async billOf(principal: Principal, fileId: string | undefined) {
    if (fileId && !(await this.files.visible(principal, fileId))) throw new AppError(404, 'not_found', { detail: 'The bill was not found' });
  }

  /** Money that is not spent yet is no expense. */
  private notAhead(date: string) {
    if (date > todayIst()) throw invalid('expense_date', 'Cannot be in the future');
  }

  async create(ctx: RequestContext, key: string | undefined, b: z.infer<typeof expenseCreateRequest>) {
    const me = ctx.principal!;
    this.notAhead(b.expense_date);
    await this.usable(b);
    if (b.spent_by && !(await this.db.selectFrom('users').select('id').where('id', '=', b.spent_by).executeTakeFirst())) throw invalid('spent_by', 'Choose who spent it');
    await this.billOf(me, b.receipt_file_id);
    // Whoever enters it, only the Admin's own entry counts at once (C-29).
    const needsOk = me.baseRole !== 'ADMIN';
    const row = await this.idempotency.once(ctx, 'expense.create', key, b, async (trx) => {
      const x = await trx
        .insertInto('expenses')
        .values({
          branch_id: b.branch_id, category_id: b.category_id, expense_date: b.expense_date, amount: b.amount, paid_to: b.paid_to || null, payment_mode: b.payment_mode ?? null,
          spent_by: b.spent_by ?? me.userId, note: b.note || null, receipt_file_id: b.receipt_file_id ?? null, needs_ok: needsOk, created_by: me.userId,
        })
        .returning(['id', 'expense_date', 'amount'])
        .executeTakeFirstOrThrow();
      await this.audit.write(ctx, { action: 'expense.create', entityType: 'expense', entityId: x.id, after: { ...b, waits_for_ok: needsOk } }, trx);
      return x;
    });
    return { ...row, status: needsOk ? 'waiting' : 'counted', limit: await this.limitAfter(b.category_id, b.expense_date) };
  }

  /** The Admin's OK, or a no with a reason. Nobody answers an entry they made themselves. */
  async decide(ctx: RequestContext, id: string, b: z.infer<typeof expenseDecideRequest>) {
    try {
      return await this.db.transaction().execute(async (trx) => {
        const e = await trx.selectFrom('v_expenses').select(['status', 'created_by']).where('id', '=', id).executeTakeFirst();
        if (!e) throw notFound();
        if (e.status !== 'waiting') throw conflict('expense_decided');
        if (e.created_by === ctx.principal!.userId) throw conflict('same_person', 'Someone else must answer an expense you entered');
        await trx.insertInto('expense_decisions').values({ expense_id: id, decision: b.decision, reason: b.reason ?? null, decided_by: ctx.principal!.userId }).execute();
        await this.audit.write(ctx, { action: b.decision === 'approved' ? 'expense.approve' : 'expense.reject', entityType: 'expense', entityId: id, after: b, reason: b.reason ?? null }, trx);
        return { id, status: b.decision === 'approved' ? 'counted' : 'rejected' };
      });
    } catch (err) {
      if (isUniqueViolation(err, 'expense_decisions_pkey')) throw conflict('expense_decided');
      throw err;
    }
  }

  /** "Wrong entry": a negative copy on the same date, branch and category, so the month is right again. The old one stays. */
  async reverse(ctx: RequestContext, id: string, reason: string) {
    // No row lock: the app role may not UPDATE expenses. The unique reverses_expense_id stops a second correction racing in.
    try {
      return await this.reverseOnce(ctx, id, reason);
    } catch (err) {
      if (isUniqueViolation(err, 'expenses_reverses_expense_id_key')) throw conflict('already_reversed');
      throw err;
    }
  }

  private reverseOnce(ctx: RequestContext, id: string, reason: string) {
    return this.db.transaction().execute(async (trx) => {
      const e = await trx.selectFrom('v_expenses').select('status').where('id', '=', id).executeTakeFirst();
      if (!e) throw notFound();
      if (e.status === 'correction') throw conflict('already_reversed', 'A correction cannot itself be corrected');
      if (e.status === 'wrong_entry') throw conflict('already_reversed');
      if (e.status !== 'counted') throw conflict('expense_waiting');
      const orig = await trx.selectFrom('expenses').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
      if (orig.source === 'salary') throw conflict('expense_salary');
      const row = await trx
        .insertInto('expenses')
        .values({
          branch_id: orig.branch_id, category_id: orig.category_id, expense_date: orig.expense_date, amount: new Decimal(orig.amount).negated().toFixed(2), paid_to: orig.paid_to,
          payment_mode: orig.payment_mode, spent_by: orig.spent_by, note: reason, needs_ok: false, reverses_expense_id: id, created_by: ctx.principal!.userId,
        })
        .returning(['id', 'expense_date', 'amount'])
        .executeTakeFirstOrThrow();
      await this.audit.write(ctx, { action: 'expense.reverse', entityType: 'expense', entityId: id, after: { reversal_id: row.id, reason } }, trx);
      return row;
    });
  }

  // ---------- Repeating expenses ----------

  async repeats() {
    const rows = await this.db
      .selectFrom('expense_repeats as r')
      .innerJoin('expense_categories as c', 'c.id', 'r.category_id')
      .innerJoin('branches as b', 'b.id', 'r.branch_id')
      .select(['r.id', 'c.name as category', 'b.name as branch', 'r.amount', 'r.paid_to', 'r.payment_mode', 'r.day_of_month', 'r.note', 'r.is_active'])
      .orderBy('r.is_active', 'desc')
      .orderBy('r.created_at')
      .execute();
    return rows;
  }

  async createRepeat(ctx: RequestContext, key: string | undefined, b: z.infer<typeof expenseRepeatCreateRequest>) {
    await this.usable(b);
    if (b.first_month < shift(todayIst().slice(0, 7), -12)) throw invalid('first_month', 'Choose a month of the last 12 months, or a later one');
    return this.idempotency.once(ctx, 'expense_repeat.create', key, b, async (trx) => {
      const row = await trx
        .insertInto('expense_repeats')
        .values({ ...b, paid_to: b.paid_to || null, note: b.note || null, first_month: `${b.first_month}-01`, created_by: ctx.principal!.userId })
        .returning('id')
        .executeTakeFirstOrThrow();
      await this.audit.write(ctx, { action: 'expense_repeat.create', entityType: 'expense_repeat', entityId: row.id, after: b }, trx);
      return row;
    });
  }

  async patchRepeat(ctx: RequestContext, id: string, b: z.infer<typeof expenseRepeatPatchRequest>) {
    return this.db.transaction().execute(async (trx) => {
      const before = await trx.selectFrom('expense_repeats').select(['amount', 'is_active', 'first_month']).where('id', '=', id).forUpdate().executeTakeFirst();
      if (!before) throw notFound();
      // Started again: the months in between are not asked for.
      const first = b.is_active && !before.is_active ? `${todayIst().slice(0, 7)}-01` : before.first_month;
      const change = { amount: b.amount ?? before.amount, is_active: b.is_active ?? before.is_active, first_month: first > before.first_month ? first : before.first_month };
      await trx.updateTable('expense_repeats').set(change).where('id', '=', id).execute();
      await this.audit.write(ctx, { action: 'expense_repeat.update', entityType: 'expense_repeat', entityId: id, before, after: change }, trx);
      return { id, amount: change.amount, is_active: change.is_active };
    });
  }

  /** The repeating expense, locked, when this month of it still waits. */
  private async preparedMonth(trx: Transaction<DB>, id: string, month: string) {
    const r = await trx.selectFrom('expense_repeats').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
    if (!r) throw notFound();
    const waits = await trx.selectFrom('v_expenses_prepared').select('month').where('repeat_id', '=', id).where('month', '=', `${month}-01`).executeTakeFirst();
    if (!waits) throw conflict('expense_month_done');
    return r;
  }

  async confirmRepeat(ctx: RequestContext, id: string, b: z.infer<typeof expenseRepeatConfirmRequest>) {
    const me = ctx.principal!;
    this.notAhead(b.expense_date);
    await this.billOf(me, b.receipt_file_id);
    const row = await this.db.transaction().execute(async (trx) => {
      const r = await this.preparedMonth(trx, id, b.month);
      const x = await trx
        .insertInto('expenses')
        .values({
          branch_id: r.branch_id, category_id: r.category_id, expense_date: b.expense_date, amount: b.amount, paid_to: r.paid_to, payment_mode: b.payment_mode, spent_by: me.userId, note: r.note,
          receipt_file_id: b.receipt_file_id ?? null, needs_ok: false, repeat_id: id, repeat_month: `${b.month}-01`, created_by: me.userId,
        })
        .returning(['id', 'expense_date', 'amount', 'category_id'])
        .executeTakeFirstOrThrow();
      await this.audit.write(ctx, { action: 'expense_repeat.confirm', entityType: 'expense', entityId: x.id, after: { ...b, repeat_id: id } }, trx);
      return x;
    });
    return { id: row.id, expense_date: row.expense_date, amount: row.amount, limit: await this.limitAfter(row.category_id, row.expense_date) };
  }

  async skipRepeat(ctx: RequestContext, id: string, b: z.infer<typeof expenseRepeatSkipRequest>) {
    return this.db.transaction().execute(async (trx) => {
      await this.preparedMonth(trx, id, b.month);
      await trx.insertInto('expense_repeat_skips').values({ repeat_id: id, month: `${b.month}-01`, reason: b.reason, skipped_by: ctx.principal!.userId }).execute();
      await this.audit.write(ctx, { action: 'expense_repeat.skip', entityType: 'expense_repeat', entityId: id, after: b, reason: b.reason }, trx);
      return { id, month: b.month, skipped: true };
    });
  }

  private async prepared(branch?: string): Promise<PreparedExpense[]> {
    const r = await sql<PreparedExpense>`
      SELECT p.repeat_id, to_char(p.month, 'YYYY-MM') AS month, p.due_on::text AS due_on, c.name AS category, b.name AS branch, p.amount::text AS amount, p.paid_to, p.payment_mode, p.note
        FROM v_expenses_prepared p JOIN expense_categories c ON c.id = p.category_id JOIN branches b ON b.id = p.branch_id
       WHERE ${branch ? sql`p.branch_id = ${branch}` : sql`true`} ORDER BY p.due_on, c.name`.execute(this.db);
    return r.rows;
  }

  // ---------- Monthly limits ----------

  /** For the whole company. What still waits for an OK is in it, so the warning comes before the OK and not after. */
  private async limits(month: string, category?: string): Promise<LimitUse[]> {
    const rows = await sql<{ category_id: string; category: string; limit: string; used: string }>`
      SELECT c.id AS category_id, c.name AS category, c.monthly_limit::text AS limit, coalesce(sum(e.amount) FILTER (WHERE e.is_counted OR e.status = 'waiting'), 0)::numeric(14,2)::text AS used
        FROM expense_categories c LEFT JOIN v_expenses e ON e.category_id = c.id AND e.expense_date BETWEEN ${`${month}-01`} AND ${lastDay(month)}
       WHERE c.monthly_limit IS NOT NULL ${category ? sql`AND c.id = ${category}` : sql``} GROUP BY c.id ORDER BY lower(c.name)`.execute(this.db);
    return rows.rows.map((r) => {
      const share = new Decimal(r.used).div(r.limit).times(100);
      // Rounded down: 99.9% must not read as 100% reached.
      return { ...r, percent: share.floor().toNumber(), level: share.gte(100) ? ('over' as const) : share.gte(80) ? ('near' as const) : ('ok' as const) };
    });
  }

  private async limitAfter(category: string, date: string) {
    const [l] = await this.limits(String(date).slice(0, 7), category);
    return l && l.level !== 'ok' ? l : null;
  }

  // ---------- The page ----------

  /** Names only, for "Who spent it" and its filter. */
  async people() {
    const r = await sql<{ id: string; full_name: string; is_active: boolean }>`
      SELECT u.id, u.full_name, u.status = 'active' AS is_active FROM users u
       WHERE u.status = 'active' OR EXISTS (SELECT 1 FROM expenses e WHERE u.id IN (e.spent_by, e.created_by)) ORDER BY u.full_name`.execute(this.db);
    return r.rows;
  }

  /** The income and profit here are the whole company's, as in the reports. */
  private company(principal: Principal) {
    if (!principal.seesAll) throw forbidden();
  }

  async list(principal: Principal, q: z.infer<typeof expenseListQuery>) {
    this.company(principal);
    const { from, to } = q.month ? { from: `${q.month}-01`, to: lastDay(q.month) } : rangeOf({ from: q.from!, to: q.to! });
    const period = { from, to, branch_id: q.branch_id };
    const [all, entries, income, waiting, prepared, limits] = await Promise.all([
      expenseEntries(this.db, principal, period),
      expenseEntries(this.db, principal, { ...period, category_id: q.category_id, spent_by: q.spent_by, payment_mode: q.payment_mode, expense_status: q.expense_status }),
      incomeByPart(this.db, period),
      expenseEntries(this.db, principal, { branch_id: q.branch_id, expense_status: 'waiting' }),
      this.prepared(q.branch_id),
      from.slice(0, 7) === to.slice(0, 7) ? this.limits(from.slice(0, 7)) : [],
    ]);
    const total = countedTotal(all);
    const byCategory = new Map<string, { category_id: string; category: string; rows: ExpenseEntry[] }>();
    for (const r of all) {
      if (!r.is_counted) continue;
      const c = byCategory.get(r.category_id) ?? { category_id: r.category_id, category: r.category, rows: [] };
      c.rows.push(r);
      byCategory.set(r.category_id, c);
    }
    const categories = [...byCategory.values()].map(({ rows, ...c }) => ({ ...c, total: countedTotal(rows) })).filter((c) => !c.total.isZero());
    return {
      month: q.month ?? null,
      from,
      to,
      income,
      expenses: { total: total.toFixed(2), by_category: categories.sort((a, b) => b.total.comparedTo(a.total) || a.category.localeCompare(b.category)).map((c) => ({ ...c, total: c.total.toFixed(2) })) },
      profit: new Decimal(income.total).minus(total).toFixed(2),
      /** Everything that waits, whatever the month, so nothing old is forgotten. */
      waiting: { count: waiting.length + prepared.length, total: [...waiting, ...prepared].reduce((a, r) => a.plus(r.amount), new Decimal(0)).toFixed(2), entries: principal.permissions.has('expense.approve') ? waiting : [], prepared: principal.permissions.has('expense.approve') ? prepared : [] },
      limits: limits.filter((l) => l.level !== 'ok'),
      entries,
      entries_total: countedTotal(entries).toFixed(2),
    };
  }

  /** The money received behind the income box. Someone who sees only their own customers gets only those loans. */
  incomeList(principal: Principal, q: z.infer<typeof expenseIncomeQuery>): Promise<{ id: string; date: string; loan_no: string; part: IncomePart; taken_back: boolean; amount: string }[]> {
    const { from, to } = rangeOf(q);
    const s = this.scope.of(principal);
    return incomeEntries(this.db, { from, to, branch_id: q.branch_id }, s.all ? null : this.scope.loansOf(s));
  }

  async year(principal: Principal, q: z.infer<typeof expenseYearQuery>) {
    this.company(principal);
    return monthlyTotals(this.db, { from: `${shift(q.to, -11)}-01`, to: lastDay(q.to), branch_id: q.branch_id });
  }
}
