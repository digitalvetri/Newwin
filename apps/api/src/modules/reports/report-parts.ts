import { MONTHS, reportWord, type ReportChart, type ReportColumn, type ReportFigure, type ReportResult, type ReportRow } from '@newwin/contracts';
import Decimal from 'decimal.js';

/** What a report hands over; `ReportsService.run` adds the title, the total row, the filters in words and the check. */
export type ReportBody = Pick<ReportResult, 'columns' | 'rows' | 'figures' | 'notes'> & Partial<Pick<ReportResult, 'chart' | 'totals' | 'total_labels' | 'filter_words' | 'range'>>;

export const D = (v: unknown) => new Decimal(String(v ?? 0));
export const m = (v: unknown) => D(v).toFixed(2);
export const sum = (rows: ReportRow[], key: string) => rows.reduce((t, r) => t.plus(String(r[key] ?? 0)), new Decimal(0)).toFixed(2);

type More = Pick<ReportColumn, 'code' | 'sum' | 'link'>;
export const col = (key: string, label: string, type: ReportColumn['type'] = 'text', more: More = {}): ReportColumn => ({ key, label, type, ...more });
/** Money and counts that the total row adds up. */
export const add = (key: string, label: string, type: 'money' | 'int' = 'money'): ReportColumn => col(key, label, type, { sum: true });
export const CUSTOMER = col('borrower', 'Customer', 'text', { link: 'customer' });
export const LOAN = col('loan_no', 'Loan', 'text', { link: 'loan' });
export const TYPE = col('loan_type', 'Type', 'text', { code: true });

export const money = (label: string, value: string): ReportFigure => ({ label, value, type: 'money' });
export const count = (label: string, value: number): ReportFigure => ({ label, value, type: 'int' });

export const columnTotals = (columns: ReportColumn[], rows: ReportRow[]) =>
  Object.fromEntries(columns.filter((c) => c.sum).map((c) => [c.key, c.type === 'money' ? sum(rows, c.key) : rows.reduce((t, r) => t + Number(r[c.key] ?? 0), 0)]));

/** The whole report in the order of one column. What is empty stays at the end. */
export function sorted(rows: ReportRow[], c: ReportColumn, dir: 'asc' | 'desc'): ReportRow[] {
  const empty = (v: unknown) => v === null || v === undefined || v === '';
  const number = c.type === 'money' || c.type === 'int';
  const keyed = rows.map((row) => {
    const v = row[c.key];
    return { row, v: empty(v) ? null : number ? D(v) : c.code ? reportWord(String(v)) : String(v) };
  });
  const words = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
  keyed.sort((a, b) => {
    if (a.v === null || b.v === null) return a.v === b.v ? 0 : a.v === null ? 1 : -1;
    const x = number ? (a.v as Decimal).cmp(b.v as Decimal) : words.compare(a.v as string, b.v as string);
    return dir === 'desc' ? -x : x;
  });
  return keyed.map((k) => k.row);
}

/** One bar for each value of a column, biggest first. Without `key` the bar counts the rows. */
export function barsBy(title: string, rows: ReportRow[], by: string, key?: string, max = 12): ReportChart | null {
  const all = new Map<string, Decimal>();
  for (const r of rows) {
    const name = r[by] === null || r[by] === undefined || r[by] === '' ? 'Not given' : String(r[by]);
    all.set(name, (all.get(name) ?? new Decimal(0)).plus(key ? String(r[key] ?? 0) : 1));
  }
  const points = [...all].filter(([, v]) => !v.isZero()).sort((a, b) => b[1].cmp(a[1])).slice(0, max);
  return points.length ? { title, type: key ? 'money' : 'int', series: [title], points: points.map(([label, v]) => ({ label: reportWord(label), values: [key ? v.toFixed(2) : v.toNumber()] })) } : null;
}

/** Bars for each day, or for each month when there are more than 31 days. */
export function barsInTime(title: string, series: string[], days: { date: string; values: string[] }[], type: ReportChart['type'] = 'money'): ReportChart | null {
  const first = days[0]?.date;
  const last = days.at(-1)?.date;
  if (!first || first === last) return null;
  const byMonth = (Date.parse(last!) - Date.parse(first)) / 86_400_000 > 31;
  const all = new Map<string, Decimal[]>();
  for (const d of days) {
    const label = byMonth ? `${MONTHS[Number(d.date.slice(5, 7)) - 1]} ${d.date.slice(0, 4)}` : `${Number(d.date.slice(8, 10))} ${MONTHS[Number(d.date.slice(5, 7)) - 1]}`;
    const before = all.get(label);
    all.set(label, d.values.map((v, i) => (before?.[i] ?? new Decimal(0)).plus(v)));
  }
  const points = [...all].map(([label, v]) => ({ label, values: v.map((x) => (type === 'money' ? x.toFixed(2) : x.toNumber())) }));
  return points.some((p) => p.values.some((v) => Number(v) !== 0)) ? { title, type, series, points } : null;
}
