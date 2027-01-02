import { reportWord, rupees, type ReportColumn, type ReportResult, type ReportRow } from '@newwin/contracts';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { useSession } from '../session';
import { Button, cx, Field, fmtDate, fmtMonth, Select } from './ui';

export interface Sort { key: string; dir: 'asc' | 'desc' }

const OPENS = {
  customer: { id: 'customer_id', needs: 'customer.read', to: '/customers/' },
  loan: { id: 'loan_id', needs: 'loan.read', to: '/disbursement/loans/' },
  group: { id: 'group_id', needs: 'group.read', to: '/sales/groups/' },
  application: { id: 'application_id', needs: 'application.read', to: '/sales/applications/' },
} as const;
/** The status stays in view while a wide table moves under it (F-18). */
const pinned = (c: ReportColumn) => c.label === 'Status' && 'sticky right-0 border-l border-line';
const isNumber = (c: ReportColumn) => c.type === 'money' || c.type === 'int';

function Value({ c, row }: { c: ReportColumn; row: ReportRow }) {
  const { can } = useSession();
  const v = row[c.key];
  if (v === null || v === undefined || v === '') return <span className="text-muted">—</span>;
  const shown = c.type === 'money' ? rupees(v) : c.type === 'date' ? fmtDate(String(v)) : c.type === 'month' ? fmtMonth(String(v)) : c.code ? reportWord(String(v)) : String(v);
  const open = c.link && OPENS[c.link];
  const id = open && row[open.id];
  return open && id && can(open.needs) ? <Link to={`${open.to}${id}`} className="text-primary underline underline-offset-2">{shown}</Link> : <>{shown}</>;
}

const total = (c: ReportColumn, r: ReportResult) => (c.type === 'money' ? rupees(r.column_totals[c.key]) : String(r.column_totals[c.key]));

/** The table of a report: headings sort, heading and total stay in view. On a phone each row is a card and the total stays above the menu. */
export function ReportTable({ report, columns, rows, sort, onSort, busy, more }: { report: ReportResult; columns: ReportColumn[]; rows: ReportRow[]; sort: Sort | null; onSort: (s: Sort | null) => void; busy: boolean; more: ReactNode }) {
  const summed = columns.filter((c) => c.sum);
  const main = summed.find((c) => c.key === 'amount') ?? [...summed].reverse().find((c) => c.type === 'money') ?? summed[0];
  const press = (c: ReportColumn) => onSort(sort?.key !== c.key ? { key: c.key, dir: isNumber(c) ? 'desc' : 'asc' } : { key: c.key, dir: sort.dir === 'asc' ? 'desc' : 'asc' });
  // On a phone a card is named after its person, when there is one.
  const name = columns.find((c) => c.link === 'customer' || c.key === 'full_name') ?? columns[0];
  const rest = columns.filter((c) => c !== name);
  return (
    <div aria-busy={busy} className={cx(busy && 'opacity-60')}>
      <div className="hidden rounded-card border border-line bg-surface shadow-card md:block">
        <div className="max-h-[70vh] overflow-auto rounded-card" tabIndex={0} role="region" aria-label={`${report.title}, table`}>
          <table className="w-full border-separate border-spacing-0 text-left text-sm">
            <thead>
              <tr>
                {columns.map((c) => (
                  <th key={c.key} scope="col" aria-sort={sort?.key === c.key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'} className={cx('sticky top-0 border-b border-line nw-head p-0 align-bottom', pinned(c), pinned(c) ? 'z-20' : 'z-10', isNumber(c) && 'text-right')}>
                    <button type="button" onClick={() => press(c)} className={cx('min-h-11 w-full whitespace-nowrap px-3 text-xs font-semibold hover:text-primary', isNumber(c) ? 'text-right' : 'text-left', sort?.key === c.key && 'text-primary')}>
                      {!isNumber(c) && c.label}<span aria-hidden className={cx('inline-block w-3', isNumber(c) ? 'mr-1' : 'ml-1')}>{sort?.key === c.key ? (sort.dir === 'asc' ? '↑' : '↓') : ''}</span>{isNumber(c) && c.label}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, i) => (
                <tr key={i} className="hover:bg-primary-soft/40">
                  {columns.map((c) => <td key={c.key} className={cx('border-b border-line px-3 py-2.5', pinned(c), pinned(c) && 'bg-surface', isNumber(c) ? 'tabular whitespace-nowrap text-right' : c.type !== 'text' || String(row[c.key] ?? '').length <= 28 ? 'whitespace-nowrap' : 'min-w-48')}><Value c={c} row={row} /></td>)}
                </tr>
              ))}
            </tbody>
            {summed.length > 0 && (
              <tfoot>
                <tr>
                  {columns.map((c, i) => <td key={c.key} className={cx('sticky bottom-0 border-t-2 border-t-primary bg-primary-soft px-3 py-2.5 font-semibold', pinned(c), pinned(c) ? 'z-20' : 'z-10', isNumber(c) && 'tabular whitespace-nowrap text-right')}>{c.sum ? total(c, report) : i === 0 ? 'Total' : ''}</td>)}
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>

      <div className="md:hidden">
        <div className="mb-3 flex items-end gap-2">
          <div className="min-w-0 flex-1">
            <Field label="Sort by">
              <Select value={sort?.key ?? ''} onChange={(e) => { const c = columns.find((x) => x.key === e.target.value); onSort(c ? { key: c.key, dir: isNumber(c) ? 'desc' : 'asc' } : null); }}>
                <option value="">Usual order</option>
                {columns.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
              </Select>
            </Field>
          </div>
          {sort && <Button aria-label={sort.dir === 'asc' ? 'Smallest first. Press to turn around' : 'Biggest first. Press to turn around'} onClick={() => onSort({ ...sort, dir: sort.dir === 'asc' ? 'desc' : 'asc' })}>{sort.dir === 'asc' ? '↑' : '↓'}</Button>}
        </div>
        <ul className="space-y-2">
          {rows.map((row, i) => (
            <li key={i} className="rounded-card border border-line bg-surface p-4 shadow-card">
              {name && <p className="mb-2 font-semibold"><Value c={name} row={row} /></p>}
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
                {rest.filter((c) => row[c.key] !== null && row[c.key] !== undefined && row[c.key] !== '').map((c) => (
                  <div key={c.key} className="contents">
                    <dt className="text-muted">{c.label}</dt>
                    <dd className={cx('break-words text-right', isNumber(c) && 'tabular')}><Value c={c} row={row} /></dd>
                  </div>
                ))}
              </dl>
            </li>
          ))}
        </ul>
      </div>
      {more}
      {main && (
        <details className="sticky bottom-[calc(4rem+var(--safe-bottom))] z-10 mt-3 rounded-card border border-primary bg-primary-soft shadow-card md:hidden">
          <summary className="flex min-h-11 cursor-pointer items-center justify-between gap-3 px-4 text-sm font-semibold"><span>Total{summed.length > 1 && <span className="font-normal text-muted">, {main.label}</span>}</span><span className="tabular">{total(main, report)}</span></summary>
          {summed.length > 1 && (
            <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 border-t border-line px-4 py-3 text-sm">
              {summed.map((c) => <div key={c.key} className="contents"><dt className="text-muted">{c.label}</dt><dd className="tabular text-right font-semibold">{total(c, report)}</dd></div>)}
            </dl>
          )}
        </details>
      )}
    </div>
  );
}
