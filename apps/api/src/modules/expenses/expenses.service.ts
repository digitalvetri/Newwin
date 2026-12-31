import { Inject, Injectable } from '@nestjs/common';
import { Decimal } from 'decimal.js';
import { sql } from 'kysely';
import { ScopeService } from '../../common/scope.service';
import { DATABASE, type Database } from '../../db/database';
import type { Principal, RequestContext } from '../../common/access';
import { AuditService } from '../../common/audit.service';
import { AppError, isUniqueViolation } from '../../common/errors';
import { FilesService } from '../files/files.service';

const istDate = (col: ReturnType<typeof sql>) => sql`(${col} AT TIME ZONE 'Asia/Kolkata')::date`;

/**
 * Decision 0014: expenses and a monthly profit and loss. Admin only (expense.read / expense.write);
 * admins see every branch. Expenses are append-only: a mistake gets a reversing row.
 *
 * Income is counted when money is actually received, the way the Daily Collection report counts it:
 * interest, fee and penalty parts of posted payments on the day they were collected, minus the same
 * parts of approved reversals on the day of the reversal, plus processing fees of disbursements
 * released that month.
 */
@Injectable()
export class ExpensesService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
    private readonly files: FilesService,
    private readonly scope: ScopeService,
  ) {}

  listCategories() {
    return this.db.selectFrom('expense_categories').select(['id', 'name', 'is_active']).orderBy('name').execute();
  }

  async createCategory(ctx: RequestContext, name: string) {
    const clash = await this.db.selectFrom('expense_categories').select('id').where(sql<boolean>`lower(btrim(name)) = lower(btrim(${name}))`).executeTakeFirst();
    if (clash) throw new AppError(409, 'duplicate_name', { detail: 'A category with this name already exists' });
    return this.db.transaction().execute(async (trx) => {
      const row = await trx.insertInto('expense_categories').values({ name: name.trim(), created_by: ctx.principal!.userId }).returning(['id', 'name', 'is_active']).executeTakeFirstOrThrow();
      await this.audit.write(ctx, { action: 'expense_category.create', entityType: 'expense_category', entityId: row.id, after: row }, trx);
      return row;
    });
  }

  async setCategoryActive(ctx: RequestContext, id: string, isActive: boolean) {
    return this.db.transaction().execute(async (trx) => {
      const before = await trx.selectFrom('expense_categories').select(['id', 'name', 'is_active']).where('id', '=', id).executeTakeFirst();
      if (!before) throw new AppError(404, 'not_found');
      const row = await trx.updateTable('expense_categories').set({ is_active: isActive }).where('id', '=', id).returning(['id', 'name', 'is_active']).executeTakeFirstOrThrow();
      await this.audit.write(ctx, { action: 'expense_category.update', entityType: 'expense_category', entityId: id, before, after: row }, trx);
      return row;
    });
  }

  async create(ctx: RequestContext, b: { branch_id: string; category_id: string; expense_date: string; amount: string; note?: string; receipt_file_id?: string }) {
    const field = (f: string, message: string) => new AppError(422, 'validation_failed', { errors: [{ field: f, message }] });
    const branch = await this.db.selectFrom('branches').select('id').where('id', '=', b.branch_id).executeTakeFirst();
    if (!branch) throw field('branch_id', 'Choose a branch');
    const cat = await this.db.selectFrom('expense_categories').select(['id', 'is_active']).where('id', '=', b.category_id).executeTakeFirst();
    if (!cat || !cat.is_active) throw field('category_id', 'Choose an active category');
    if (b.receipt_file_id) {
      const file = await this.files.visible(ctx.principal!, b.receipt_file_id);
      if (!file) throw new AppError(404, 'not_found', { detail: 'The receipt file was not found' });
    }
    const amount = new Decimal(b.amount);
    if (amount.lte(0)) throw field('amount', 'The amount must be more than zero');
    return this.db.transaction().execute(async (trx) => {
      const row = await trx
        .insertInto('expenses')
        .values({
          branch_id: b.branch_id,
          category_id: b.category_id,
          expense_date: b.expense_date,
          amount: amount.toFixed(2),
          note: b.note || null,
          receipt_file_id: b.receipt_file_id ?? null,
          created_by: ctx.principal!.userId,
        })
        .returning(['id', 'expense_date', 'amount'])
        .executeTakeFirstOrThrow();
      await this.audit.write(ctx, { action: 'expense.create', entityType: 'expense', entityId: row.id, after: { ...b, amount: amount.toFixed(2) } }, trx);
      return row;
    });
  }

  /** Adds a negative mirror row on the same date, branch and category, so the month is corrected. */
  async reverse(ctx: RequestContext, id: string, reason: string) {
    // No row lock: the app role may not UPDATE expenses. The unique reverses_expense_id stops a
    // second correction racing in; that case answers 409 like the check below.
    try {
      return await this.reverseOnce(ctx, id, reason);
    } catch (err) {
      if (isUniqueViolation(err, 'expenses_reverses_expense_id_key')) throw new AppError(409, 'already_reversed');
      throw err;
    }
  }

  private reverseOnce(ctx: RequestContext, id: string, reason: string) {
    return this.db.transaction().execute(async (trx) => {
      const orig = await trx.selectFrom('expenses').selectAll().where('id', '=', id).executeTakeFirst();
      if (!orig) throw new AppError(404, 'not_found');
      if (orig.reverses_expense_id) throw new AppError(409, 'already_reversed', { detail: 'A correction cannot itself be corrected' });
      if (await trx.selectFrom('salary_lines').select('id').where('expense_id', '=', id).executeTakeFirst()) throw new AppError(409, 'salary_paid');
      const done = await trx.selectFrom('expenses').select('id').where('reverses_expense_id', '=', id).executeTakeFirst();
      if (done) throw new AppError(409, 'already_reversed');
      const row = await trx
        .insertInto('expenses')
        .values({
          branch_id: orig.branch_id,
          category_id: orig.category_id,
          expense_date: orig.expense_date,
          amount: new Decimal(orig.amount).negated().toFixed(2),
          note: reason,
          reverses_expense_id: id,
          created_by: ctx.principal!.userId,
        })
        .returning(['id', 'expense_date', 'amount'])
        .executeTakeFirstOrThrow();
      await this.audit.write(ctx, { action: 'expense.reverse', entityType: 'expense', entityId: id, after: { reversal_id: row.id, reason } }, trx);
      return row;
    });
  }

  async month(principal: Principal, q: { month: string; branch_id?: string }) {
    const from = `${q.month}-01`;
    const branch = q.branch_id;
    const rows = await this.db
      .selectFrom('expenses as e')
      .innerJoin('expense_categories as c', 'c.id', 'e.category_id')
      .innerJoin('branches as b', 'b.id', 'e.branch_id')
      .innerJoin('users as u', 'u.id', 'e.created_by')
      .leftJoin('expenses as r', 'r.reverses_expense_id', 'e.id')
      .leftJoin('salary_lines as s', 's.expense_id', 'e.id')
      .select([
        'e.id', 'e.expense_date', 'e.amount', 'e.note', 'e.receipt_file_id', 'e.reverses_expense_id', 'e.created_at',
        'c.name as category', 'b.name as branch', 'u.full_name as entered_by',
        sql<boolean>`r.id IS NOT NULL`.as('is_reversed'),
        sql<boolean>`s.id IS NOT NULL`.as('is_salary'),
      ])
      .where(sql<boolean>`e.expense_date >= ${from}::date AND e.expense_date < (${from}::date + interval '1 month')`)
      .$if(Boolean(branch), (qb) => qb.where('e.branch_id', '=', branch!))
      .orderBy('e.expense_date', 'desc')
      .orderBy('e.created_at', 'desc')
      .execute();

    const inMonth = (col: ReturnType<typeof sql>) => sql`${istDate(col)} >= ${from}::date AND ${istDate(col)} < (${from}::date + interval '1 month')`;
    // Money belongs to the branch the loan had when it moved (C-07).
    const branchCond = (at: ReturnType<typeof sql>) => (branch ? sql`AND loan_branch_at(l.id, ${at}) = ${branch}` : sql``);
    const income = await sql<{ part: string; total: string }>`
      SELECT a.component AS part, coalesce(sum(a.amount), 0)::text AS total
        FROM payment_allocations a JOIN payments p ON p.id = a.payment_id JOIN loans l ON l.id = p.loan_id
       WHERE a.amount > 0 AND a.component IN ('interest','fee','penalty') AND p.status IN ('posted','reversed')
         AND ${inMonth(sql`p.collected_at`)} ${branchCond(sql`p.collected_at`)}
       GROUP BY a.component
      UNION ALL
      SELECT a.component, coalesce(sum(a.amount), 0)::text
        FROM payment_reversals x JOIN payments p ON p.id = x.payment_id JOIN loans l ON l.id = p.loan_id
        JOIN payment_allocations a ON a.payment_id = p.id AND a.amount < 0 AND a.component IN ('interest','fee','penalty')
       WHERE x.status = 'approved' AND ${inMonth(sql`x.decided_at`)} ${branchCond(sql`x.decided_at`)}
       GROUP BY a.component
      UNION ALL
      SELECT 'processing_fee', coalesce(sum(t.processing_fee), 0)::text
        FROM disbursements d JOIN loans l ON l.id = d.loan_id JOIN loan_terms t ON t.loan_id = l.id
       WHERE d.status = 'successful' AND d.disbursed_on >= ${from}::date AND d.disbursed_on < (${from}::date + interval '1 month') ${branchCond(sql`(SELECT min(g.posted_at) FROM loan_ledger g WHERE g.disbursement_id = d.id)`)}`.execute(this.db);

    const parts: Record<string, Decimal> = { interest: new Decimal(0), fee: new Decimal(0), penalty: new Decimal(0), processing_fee: new Decimal(0) };
    for (const r of income.rows) parts[r.part] = (parts[r.part] ?? new Decimal(0)).plus(r.total);
    const incomeTotal = Object.values(parts).reduce((a, v) => a.plus(v), new Decimal(0));
    const expenseTotal = rows.reduce((a, r) => a.plus(r.amount), new Decimal(0));
    const byCategory = new Map<string, Decimal>();
    for (const r of rows) byCategory.set(r.category, (byCategory.get(r.category) ?? new Decimal(0)).plus(r.amount));
    // Only the Admin sees what one person earns (C-31). Everybody else sees one sum a day and branch.
    const entries: typeof rows = [];
    for (const r of rows) {
      const same = r.is_salary && !principal.permissions.has('salary.manage') && entries.find((x) => x.is_salary && String(x.expense_date) === String(r.expense_date) && x.branch === r.branch);
      if (same) same.amount = new Decimal(same.amount).plus(r.amount).toFixed(2);
      else entries.push(r.is_salary && !principal.permissions.has('salary.manage') ? { ...r, note: 'Salaries of the month, all together' } : r);
    }
    return {
      month: q.month,
      income: { total: incomeTotal.toFixed(2), interest: parts.interest!.toFixed(2), fees: parts.fee!.toFixed(2), penalties: parts.penalty!.toFixed(2), processing_fees: parts.processing_fee!.toFixed(2) },
      expenses: { total: expenseTotal.toFixed(2), by_category: [...byCategory].map(([category, v]) => ({ category, total: v.toFixed(2) })).sort((a, b) => a.category.localeCompare(b.category)) },
      profit: incomeTotal.minus(expenseTotal).toFixed(2),
      entries: entries.map((r) => ({ ...r, expense_date: String(r.expense_date).slice(0, 10), amount: new Decimal(r.amount).toFixed(2) })),
    };
  }
}
