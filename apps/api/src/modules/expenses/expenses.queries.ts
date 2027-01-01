import type { ExpenseSource, ExpenseStatus } from '@newwin/contracts';
import { Decimal } from 'decimal.js';
import { sql, type RawBuilder, type Transaction } from 'kysely';
import type { Database } from '../../db/database';
import type { DB } from '../../db/schema';

/** What the Expenses page, its report and the dashboard share, so that all three count the same rows (C-29). */

export interface Period {
  from: string;
  to: string;
  branch_id?: string | undefined;
}
export interface ExpenseFilters extends Period {
  category_id?: string | undefined;
  spent_by?: string | undefined;
  payment_mode?: string | undefined;
  expense_status?: string | undefined;
}
export interface ExpenseEntry {
  id: string;
  expense_date: string;
  category_id: string;
  category: string;
  branch: string;
  paid_to: string | null;
  payment_mode: string | null;
  amount: string;
  note: string | null;
  receipt_file_id: string | null;
  bill_is_pdf: boolean;
  spent_by_name: string | null;
  entered_by: string;
  created_by: string;
  source: ExpenseSource | null;
  is_repeating: boolean;
  status: ExpenseStatus;
  is_counted: boolean;
  is_reversed: boolean;
  reverses_expense_id: string | null;
  decision_reason: string | null;
  decided_by_name: string | null;
}
export const INCOME_PARTS = ['interest', 'processing', 'document', 'other'] as const;
export type IncomePart = (typeof INCOME_PARTS)[number];

const on = (part: RawBuilder<unknown>, value: unknown) => (value ? part : sql``);

/** Only the Admin sees what one person earns (C-31). For everybody else the salaries of one day and branch are one row. */
function salariesTogether(rows: ExpenseEntry[]): ExpenseEntry[] {
  const out: ExpenseEntry[] = [];
  for (const r of rows) {
    if (r.source !== 'salary') { out.push(r); continue; }
    const same = out.find((x) => x.source === 'salary' && x.expense_date === r.expense_date && x.branch === r.branch);
    if (same) same.amount = new Decimal(same.amount).plus(r.amount).toFixed(2);
    else out.push({ ...r, paid_to: null, note: 'Salaries of the month, all together' });
  }
  return out;
}

/** `who` decides whether salaries show one by one or as one sum. */
export async function expenseEntries(db: Database, who: { permissions: ReadonlySet<string> }, f: Partial<ExpenseFilters>): Promise<ExpenseEntry[]> {
  const r = await sql<ExpenseEntry>`
    SELECT e.id, e.expense_date::text AS expense_date, e.category_id, c.name AS category, b.name AS branch, e.paid_to, e.payment_mode, e.amount::text AS amount, e.note, e.receipt_file_id, coalesce(f.mime_type = 'application/pdf', false) AS bill_is_pdf,
           s.full_name AS spent_by_name, u.full_name AS entered_by, e.created_by, e.source, e.repeat_id IS NOT NULL AS is_repeating, e.status, e.is_counted, e.status = 'wrong_entry' AS is_reversed,
           e.reverses_expense_id, e.decision_reason, d.full_name AS decided_by_name
      FROM v_expenses e JOIN expense_categories c ON c.id = e.category_id JOIN branches b ON b.id = e.branch_id JOIN users u ON u.id = e.created_by
      LEFT JOIN users s ON s.id = e.spent_by LEFT JOIN users d ON d.id = e.decided_by LEFT JOIN files f ON f.id = e.receipt_file_id
     WHERE true ${on(sql`AND e.expense_date BETWEEN ${f.from} AND ${f.to}`, f.from)} ${on(sql`AND e.branch_id = ${f.branch_id}`, f.branch_id)} ${on(sql`AND e.category_id = ${f.category_id}`, f.category_id)}
       ${on(sql`AND coalesce(e.spent_by, e.created_by) = ${f.spent_by}`, f.spent_by)} ${on(sql`AND e.payment_mode = ${f.payment_mode}`, f.payment_mode)} ${on(sql`AND e.status = ${f.expense_status}`, f.expense_status)}
     ORDER BY e.expense_date DESC, e.created_at DESC, e.id`.execute(db);
  return who.permissions.has('salary.manage') ? r.rows : salariesTogether(r.rows);
}

/** The only total there is: what waits, or got a no, is never in it. */
export const countedTotal = (rows: readonly ExpenseEntry[]) => rows.filter((r) => r.is_counted).reduce((a, r) => a.plus(r.amount), new Decimal(0));

/**
 * Money received, from the loan ledger (C-29): interest that was paid, and charges that were paid or
 * cut from the loan, less what was taken back. Principal and savings are never income.
 */
const income = (p: Period) => sql`
  FROM (SELECT g.id, g.value_date, l.loan_no, l.id AS loan_id, l.customer_id, g.credit - g.debit AS amount, g.entry_type LIKE '%_reversal' AS taken_back,
               CASE WHEN g.component = 'interest' THEN 'interest'
                    WHEN coalesce(o.narration, g.narration) LIKE 'Processing%' THEN 'processing'
                    WHEN coalesce(o.narration, g.narration) LIKE 'Document%' THEN 'document'
                    ELSE 'other' END AS part
          FROM loan_ledger g JOIN loans l ON l.id = g.loan_id LEFT JOIN loan_ledger o ON o.id = g.reverses_entry_id
         WHERE ((g.component = 'interest' AND g.entry_type IN ('payment','payment_reversal')) OR (g.component = 'fee' AND g.entry_type IN ('fee_netted','fee_received','fee_received_reversal')))
           AND g.value_date BETWEEN ${p.from} AND ${p.to} ${on(sql`AND loan_branch_at(l.id, g.posted_at) = ${p.branch_id}`, p.branch_id)}) i`;

export async function incomeByPart(db: Database, p: Period): Promise<Record<IncomePart | 'total', string>> {
  const r = await sql<{ part: IncomePart; total: string }>`SELECT i.part, sum(i.amount)::text AS total ${income(p)} GROUP BY i.part`.execute(db);
  const of = (k: IncomePart) => new Decimal(r.rows.find((x) => x.part === k)?.total ?? 0);
  const total = INCOME_PARTS.reduce((a, k) => a.plus(of(k)), new Decimal(0));
  return { total: total.toFixed(2), interest: of('interest').toFixed(2), processing: of('processing').toFixed(2), document: of('document').toFixed(2), other: of('other').toFixed(2) };
}

export async function incomeEntries(db: Database, p: Period, mine: RawBuilder<unknown> | null) {
  const r = await sql<{ id: string; date: string; loan_no: string; loan_id: string; customer_id: string; part: IncomePart; taken_back: boolean; amount: string }>`
    SELECT i.id::text AS id, i.value_date::text AS date, i.loan_no, i.loan_id, i.customer_id, i.part, i.taken_back, i.amount::text AS amount ${income(p)}
     ${mine ? sql`WHERE i.loan_no IN (SELECT ml.loan_no FROM loans ml WHERE ml.id IN (SELECT id FROM (${mine}) m))` : sql``} ORDER BY i.value_date DESC, i.id DESC`.execute(db);
  return r.rows;
}

/** Income and counted expenses of each month from the first day of `from` to `to`. */
export async function monthlyTotals(db: Database, p: Period) {
  const r = await sql<{ month: string; income: string; expenses: string }>`
    SELECT to_char(m.month, 'YYYY-MM') AS month, coalesce(i.total, 0)::numeric(14,2)::text AS income, coalesce(e.total, 0)::numeric(14,2)::text AS expenses
      FROM generate_series(${p.from}::timestamp, ${p.to}::timestamp, interval '1 month') AS m(month)
      LEFT JOIN (SELECT date_trunc('month', i.value_date::timestamp) AS month, sum(i.amount) AS total ${income(p)} GROUP BY 1) i ON i.month = m.month
      LEFT JOIN (SELECT date_trunc('month', expense_date::timestamp) AS month, sum(amount) AS total FROM v_expenses
                  WHERE is_counted AND expense_date BETWEEN ${p.from} AND ${p.to} ${on(sql`AND branch_id = ${p.branch_id}`, p.branch_id)} GROUP BY 1) e ON e.month = m.month
     ORDER BY m.month`.execute(db);
  return r.rows;
}

/** For the Admin's "Waiting for you": entries that need an OK, and repeating ones that are ready to confirm. */
export const expensesWaiting = (branch?: string) => {
  const here = on(sql`AND branch_id = ${branch}`, branch);
  return sql<{ v: number }>`SELECT ((SELECT count(*) FROM v_expenses WHERE status = 'waiting' ${here}) + (SELECT count(*) FROM v_expenses_prepared WHERE true ${here}))::int AS v`;
};

export interface AutomaticExpense {
  source: ExpenseSource;
  /** The record that was paid: one expense for each, however often this is called. */
  source_id: string;
  branch_id: string;
  /** `expense_categories.code`, for example "salary" or "credit_check". A hidden category still takes it. */
  category_code: string;
  amount: string;
  date: string;
  note: string | null;
  created_by: string;
  paid_to?: string | null;
  payment_mode?: 'cash' | 'bank_transfer' | 'upi' | null;
}

/** Writes a counted expense for something the app itself knows was paid. Call it inside the same transaction as the payment. */
export async function addAutomaticExpense(trx: Transaction<DB>, x: AutomaticExpense): Promise<{ id: string; added: boolean }> {
  const amount = new Decimal(x.amount);
  if (amount.lte(0)) throw new Error(`An automatic expense needs an amount above zero, got ${x.amount} for ${x.source} ${x.source_id}`);
  const category = await trx.selectFrom('expense_categories').select('id').where('code', '=', x.category_code).executeTakeFirst();
  if (!category) throw new Error(`There is no expense category with the code ${x.category_code}`);
  const row = await trx
    .insertInto('expenses')
    .values({
      branch_id: x.branch_id, category_id: category.id, expense_date: x.date, amount: amount.toFixed(2), note: x.note, paid_to: x.paid_to ?? null, payment_mode: x.payment_mode ?? null,
      needs_ok: false, source: x.source, source_id: x.source_id, created_by: x.created_by,
    })
    .onConflict((oc) => oc.columns(['source', 'source_id']).doNothing())
    .returning('id')
    .executeTakeFirst();
  if (row) return { id: row.id, added: true };
  const before = await trx.selectFrom('expenses').select('id').where('source', '=', x.source).where('source_id', '=', x.source_id).executeTakeFirstOrThrow();
  return { id: before.id, added: false };
}
