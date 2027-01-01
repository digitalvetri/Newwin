import { counted, EXPENSE_MODE_NAMES, EXPENSE_MODES, EXPENSE_STATUS_NAMES, EXPENSE_STATUSES, typedMoney, type ExpenseStatus } from '@newwin/contracts';
import { useEffect, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import { api, uploadFile } from '../api';
import { istToday, rupees, toApiError } from '../components/loan-ui';
import { small } from '../components/photo-field';
import { Button, Card, DataTable, Dialog, EmptyState, ErrorState, Field, fieldErrors, FormError, Input, PageHeader, Select, Skeleton, StatusBadge, cx, fmtDate, fmtMonth, numberOf, useKey, useLoad, useSubmit } from '../components/ui';
import { ViewFile } from '../components/view-file';
import { useSession } from '../session';
import { Exports } from './reports';

type Mode = (typeof EXPENSE_MODES)[number];
interface Category { id: string; name: string; code: string | null; is_active: boolean; monthly_limit: string | null; in_use: boolean }
interface Named { id: string; name: string }
interface Person { id: string; full_name: string; is_active: boolean }
interface Entry {
  id: string;
  expense_date: string;
  category: string;
  branch: string;
  paid_to: string | null;
  payment_mode: Mode | null;
  amount: string;
  note: string | null;
  receipt_file_id: string | null;
  bill_is_pdf: boolean;
  spent_by_name: string | null;
  entered_by: string;
  created_by: string;
  source: 'salary' | 'credit_check' | null;
  is_repeating: boolean;
  status: ExpenseStatus;
  decision_reason: string | null;
}
interface Prepared { repeat_id: string; month: string; due_on: string; category: string; branch: string; amount: string; paid_to: string | null; payment_mode: Mode; note: string | null }
interface LimitUse { category_id: string; category: string; limit: string; used: string; percent: number; level: 'near' | 'over' }
interface CategoryTotal { category_id: string; category: string; total: string }
interface PageData {
  month: string | null;
  from: string;
  to: string;
  income: { total: string; interest: string; processing: string; document: string; other: string };
  expenses: { total: string; by_category: CategoryTotal[] };
  profit: string;
  waiting: { count: number; total: string; entries: Entry[]; prepared: Prepared[] };
  limits: LimitUse[];
  entries: Entry[];
  entries_total: string;
}
interface MonthTotal { month: string; income: string; expenses: string }
interface Repeat { id: string; category: string; branch: string; amount: string; paid_to: string | null; payment_mode: Mode; day_of_month: number; note: string | null; is_active: boolean }
interface Money { id: string; date: string; loan_no: string; part: 'interest' | 'processing' | 'document' | 'other'; taken_back: boolean; amount: string }

const INCOME_WORDS = { interest: 'Interest', processing: 'Processing charges', document: 'Document charges', other: 'Other charges' } as const;
const STATUS_TONES = { counted: 'green', waiting: 'amber', rejected: 'red', wrong_entry: 'grey', correction: 'grey' } as const;
const FILTERS = ['category_id', 'spent_by', 'payment_mode', 'expense_status'] as const;
const mode = (m: Mode | null) => (m ? EXPENSE_MODE_NAMES[m] : '—');
const limitWords = (l: LimitUse) => `${l.category}: ${rupees(l.used)} of the ${rupees(l.limit)} monthly limit is used (${l.percent}%)`;
const lastDay = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);

type Open = { what: 'add' | 'categories' | 'repeats' } | { what: 'wrong' | 'no'; entry: Entry } | { what: 'confirm' | 'skip'; prepared: Prepared } | { what: 'income'; from: string; to: string } | null;

/** C-29: expenses from A to Z. The managers add, the Admin gives the OK and corrects. */
export function ExpensesPage() {
  const { can } = useSession();
  const correct = can('expense.correct');
  const [params, setParams] = useSearchParams();
  const [open, setOpen] = useState<Open>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const from = params.get('from');
  const to = params.get('to');
  const range = Boolean(from && to);
  const month = params.get('month') ?? istToday().slice(0, 7);
  const branch = params.get('branch_id') ?? '';
  const chosen = Object.fromEntries(FILTERS.flatMap((k) => (params.get(k) ? [[k, params.get(k)!]] : [])));
  const [more, setMore] = useState(range || Object.keys(chosen).length > 0);
  const table = useRef<HTMLHeadingElement>(null);

  const change = (next: Record<string, string>) => {
    const n = new URLSearchParams(params);
    for (const [k, v] of Object.entries(next)) if (v) n.set(k, v); else n.delete(k);
    setParams(n, { replace: true });
  };
  const show = (next: Record<string, string>) => {
    change(next);
    setMore(true);
    table.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  };
  const qs = new URLSearchParams({ ...(range ? { from: from!, to: to! } : { month }), ...(branch ? { branch_id: branch } : {}), ...chosen }).toString();
  const lastMonth = range ? to!.slice(0, 7) : month;

  const branches = useLoad(() => api<{ data: Named[] }>('GET', '/branches').then((r) => r.data), []);
  const categories = useLoad(() => api<{ data: Category[] }>('GET', '/expense-categories').then((r) => r.data), []);
  const people = useLoad(() => api<{ data: Person[] }>('GET', '/expenses/people').then((r) => r.data), []);
  const data = useLoad(() => api<{ data: PageData }>('GET', `/expenses?${qs}`).then((r) => r.data), [qs]);
  const year = useLoad(() => api<{ data: MonthTotal[] }>('GET', `/expenses/months?to=${lastMonth}${branch ? `&branch_id=${branch}` : ''}`).then((r) => r.data), [lastMonth, branch]);
  const lists = branches.error ?? categories.error ?? people.error;

  const done = (words: string, limit?: LimitUse | null) => {
    setOpen(null);
    setNotice(limit ? `${words} ${limitWords(limit)}.` : words);
    void data.reload();
    void year.reload();
    void categories.reload();
  };
  const m = data.data;

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Expenses"
        actions={
          <>
            {correct && <Button onClick={() => setOpen({ what: 'categories' })}>Categories</Button>}
            {correct && <Button onClick={() => setOpen({ what: 'repeats' })}>Repeating expenses</Button>}
            {can('expense.write') && <Button variant="primary" disabled={!branches.data || !categories.data || !people.data} onClick={() => setOpen({ what: 'add' })}>+ Add expense</Button>}
          </>
        }
      >
        Money spent by the company, and the profit or loss of each month.
      </PageHeader>
      {lists && <ErrorState error={lists} onRetry={() => { void branches.reload(); void categories.reload(); void people.reload(); }} />}

      <div>
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Month"><Input type="month" value={range ? '' : month} max={istToday().slice(0, 7)} onChange={(e) => e.target.value && change({ month: e.target.value, from: '', to: '' })} /></Field>
          <Field label="Branch">
            <Select value={branch} onChange={(e) => change({ branch_id: e.target.value })}>
              <option value="">All branches</option>
              {branches.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </Select>
          </Field>
          <Button variant="ghost" aria-expanded={more} onClick={() => setMore(!more)}>{more ? 'Fewer filters' : 'More filters'}</Button>
        </div>
        {more && (
          <Filters key={`${from}|${to}`} from={from ?? `${month}-01`} to={to ?? lastDay(month)} chosen={chosen} categories={categories.data ?? []} people={people.data ?? []} change={change}
            clear={range || Object.keys(chosen).length > 0 ? () => change({ from: '', to: '', category_id: '', spent_by: '', payment_mode: '', expense_status: '' }) : undefined} />
        )}
      </div>

      {notice && (
        <p role="status" className="flex items-center justify-between gap-3 rounded-card border border-success/40 bg-success/5 px-4 py-2 text-sm">
          <span>{notice}</span>
          <Button variant="ghost" onClick={() => setNotice(null)}>Close</Button>
        </p>
      )}

      {data.error ? <ErrorState error={data.error} onRetry={() => void data.reload()} /> : !m ? <Skeleton rows={6} /> : (
        <>
          <Boxes m={m} onIncome={() => setOpen({ what: 'income', from: m.from, to: m.to })} onExpenses={() => show({ expense_status: 'counted' })} />
          {m.limits.length > 0 && (
            <ul className="flex flex-col gap-2" aria-label="Monthly limits">
              {m.limits.map((l) => (
                <li key={l.category_id} className={cx('rounded-card border px-4 py-2 text-sm', l.level === 'over' ? 'border-danger/40 bg-danger/5 text-danger' : 'border-warning/40 bg-warning/5 text-warning')}>
                  <b>{l.level === 'over' ? 'Limit reached.' : 'Close to the limit.'}</b> {limitWords(l)}, all branches together. Entries that wait for OK are in it.
                </li>
              ))}
            </ul>
          )}
          <Waiting w={m.waiting} onOpen={setOpen} onDone={done} onStale={() => void data.reload()} />
          <div className="grid items-start gap-4 lg:grid-cols-2">
            <CategoryChart rows={m.expenses.by_category} total={m.expenses.total} period={m.month ? fmtMonth(m.month) : `${fmtDate(m.from)} to ${fmtDate(m.to)}`} chosen={chosen.category_id} onPick={(id) => show({ category_id: id })} />
            <Card>
              <h2 className="text-base font-semibold">Income against expenses</h2>
              <p className="mb-3 text-xs text-muted">12 months. Press a bar to open its entries.</p>
              {year.error ? <ErrorState error={year.error} onRetry={() => void year.reload()} /> : !year.data ? <Skeleton rows={4} /> : (
                <YearChart months={year.data} chosen={range ? null : month} onIncome={(x) => setOpen({ what: 'income', from: `${x}-01`, to: lastDay(x) })} onExpenses={(x) => show({ month: x, from: '', to: '' })} />
              )}
            </Card>
          </div>
          <div className="scroll-mt-20" ref={table}>
            <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-lg font-semibold">Entries</h2>
              <p className="text-sm text-muted">{counted(m.entries.length, 'entry', 'entries')}, counted total <b className="tabular text-ink">{rupees(m.entries_total)}</b></p>
            </div>
            <Entries rows={m.entries} correct={correct} onWrong={(entry) => setOpen({ what: 'wrong', entry })} />
          </div>
          <div className="max-w-md"><Exports report={{ code: 'expenses', range: { from: m.from, to: m.to }, reconciliation: null }} filters={{ from: m.from, to: m.to, ...(branch ? { branch_id: branch } : {}), ...chosen }} /></div>
        </>
      )}

      {open?.what === 'add' && <AddExpense branches={branches.data!} categories={categories.data!.filter((c) => c.is_active)} people={people.data!.filter((x) => x.is_active)} onClose={() => setOpen(null)} onDone={done} />}
      {open?.what === 'categories' && <Categories rows={categories.data ?? []} reload={() => { void categories.reload(); void data.reload(); }} onClose={() => setOpen(null)} />}
      {open?.what === 'repeats' && <Repeats branches={branches.data ?? []} categories={(categories.data ?? []).filter((c) => c.is_active)} onChange={() => void data.reload()} onClose={() => setOpen(null)} />}
      {open?.what === 'wrong' && <WrongEntry entry={open.entry} onClose={() => setOpen(null)} onDone={done} />}
      {open?.what === 'no' && <NotAccepted entry={open.entry} onClose={() => setOpen(null)} onDone={done} />}
      {open?.what === 'confirm' && <ConfirmRepeat p={open.prepared} onClose={() => setOpen(null)} onDone={done} />}
      {open?.what === 'skip' && <SkipRepeat p={open.prepared} onClose={() => setOpen(null)} onDone={done} />}
      {open?.what === 'income' && <Income from={open.from} to={open.to} branch={branch} onClose={() => setOpen(null)} />}
    </div>
  );
}

type Done = (words: string, limit?: LimitUse | null) => void;

function Filters({ from, to, chosen, categories, people, change, clear }: { from: string; to: string; chosen: Record<string, string>; categories: Category[]; people: Person[]; change: (n: Record<string, string>) => void; clear?: (() => void) | undefined }) {
  // Both dates are needed for a range, so nothing is asked from the server until they make sense.
  const [d, setD] = useState({ from, to });
  const set = (k: 'from' | 'to') => (e: ChangeEvent<HTMLInputElement>) => {
    const next = { ...d, [k]: e.target.value };
    setD(next);
    if (next.from && next.to && next.from <= next.to) change(next);
  };
  const pick = (k: (typeof FILTERS)[number], label: string, all: string, options: [string, string][]) => (
    <Field label={label}>
      <Select value={chosen[k] ?? ''} onChange={(e) => change({ [k]: e.target.value })}>
        <option value="">{all}</option>
        {options.map(([v, name]) => <option key={v} value={v}>{name}</option>)}
      </Select>
    </Field>
  );
  return (
    <div className="mt-3 grid grid-cols-2 items-end gap-3 md:grid-cols-4" role="group" aria-label="More filters">
      <Field label="From"><Input type="date" value={d.from} onChange={set('from')} /></Field>
      <Field label="To"><Input type="date" value={d.to} onChange={set('to')} /></Field>
      {pick('category_id', 'Category', 'All categories', categories.map((c) => [c.id, c.name]))}
      {pick('spent_by', 'Who spent it', 'Everyone', people.map((p) => [p.id, p.full_name]))}
      {pick('payment_mode', 'Mode', 'All modes', EXPENSE_MODES.map((x) => [x, EXPENSE_MODE_NAMES[x]]))}
      {pick('expense_status', 'Status', 'All', EXPENSE_STATUSES.map((x) => [x, EXPENSE_STATUS_NAMES[x]]))}
      {clear && <Button variant="ghost" onClick={clear}>Clear filters</Button>}
    </div>
  );
}

function Boxes({ m, onIncome, onExpenses }: { m: PageData; onIncome: () => void; onExpenses: () => void }) {
  const loss = m.profit.startsWith('-');
  const none = /^0+\.0+$/.test(m.profit);
  const parts = (['interest', 'processing', 'document', 'other'] as const).filter((k) => k !== 'other' || /[1-9]/.test(m.income.other));
  const box = 'text-xl font-semibold tabular sm:text-2xl';
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
      <Card className="col-span-2 sm:col-span-1">
        <p className="text-sm text-muted">Income</p>
        <p className={box}>{rupees(m.income.total)}</p>
        <dl className="mt-2 grid grid-cols-[1fr_auto] gap-x-3 gap-y-0.5 text-xs text-muted">
          {parts.map((k) => <div key={k} className="contents"><dt>{INCOME_WORDS[k]}</dt><dd className="tabular">{rupees(m.income[k])}</dd></div>)}
        </dl>
        <button type="button" onClick={onIncome} className="mt-1 min-h-11 text-sm font-medium text-primary hover:underline">Open the entries</button>
      </Card>
      <Card className="col-span-2 sm:col-span-1">
        <p className="text-sm text-muted">Expenses</p>
        <p className={box}>{rupees(m.expenses.total)}</p>
        <p className="mt-2 text-xs text-muted">Only entries with an OK are counted.</p>
        <button type="button" onClick={onExpenses} className="mt-1 min-h-11 text-sm font-medium text-primary hover:underline">Open the entries</button>
      </Card>
      <Card className={none ? undefined : loss ? 'border-danger/40!' : 'border-success/40!'}>
        <p className="text-sm text-muted">{none ? 'Profit or loss' : loss ? 'Loss' : 'Profit'}</p>
        <p className={cx(box, !none && (loss ? 'text-danger' : 'text-success'))}>{rupees(m.profit.replace('-', ''))}</p>
        <p className="mt-2 text-xs text-muted">Income minus expenses. Loan money given or paid back and savings are not income.</p>
      </Card>
      <Card className={m.waiting.count > 0 ? 'border-warning/40!' : undefined}>
        <p className="text-sm text-muted">Waiting for OK</p>
        <p className={cx(box, m.waiting.count > 0 && 'text-warning')}>{rupees(m.waiting.total)}</p>
        <p className="mt-2 text-xs text-muted">{m.waiting.count === 0 ? 'Nothing waits.' : `${counted(m.waiting.count, 'entry', 'entries')}, all months. Not counted yet.`}</p>
      </Card>
    </div>
  );
}

/** What the Admin has to answer: entries of others, and repeating ones that are ready. Shown only to who may answer. */
function Waiting({ w, onOpen, onDone, onStale }: { w: PageData['waiting']; onOpen: (o: Open) => void; onDone: Done; onStale: () => void }) {
  const { session } = useSession();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<ReturnType<typeof toApiError> | null>(null);
  if (w.entries.length + w.prepared.length === 0) return null;
  const ok = async (e: Entry) => {
    setBusy(e.id);
    setError(null);
    try {
      await api('POST', `/expenses/${e.id}/decide`, { decision: 'approved' });
      onDone(`${e.category} ${rupees(e.amount)} is now counted.`);
    } catch (err) {
      const e2 = toApiError(err);
      setError(e2);
      if (e2.status === 409) onStale();
    } finally {
      setBusy(null);
    }
  };
  const row = 'flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3';
  return (
    <Card>
      <h2 className="text-base font-semibold">Waiting for your OK</h2>
      <FormError error={error} />
      <ul className="divide-y divide-line">
        {w.prepared.map((p) => (
          <li key={`${p.repeat_id}${p.month}`} className={row}>
            <div className="min-w-0 text-sm">
              <p><b>{p.category}</b> <span className="tabular font-semibold">{rupees(p.amount)}</span> <span className="text-muted">for {fmtMonth(p.month)}, comes back every month</span></p>
              <p className="text-muted">{[p.paid_to, p.branch, mode(p.payment_mode), `due ${fmtDate(p.due_on)}`, p.note].filter(Boolean).join(' · ')}</p>
            </div>
            <div className="flex gap-2">
              <Button variant="primary" onClick={() => onOpen({ what: 'confirm', prepared: p })}>Confirm</Button>
              <Button onClick={() => onOpen({ what: 'skip', prepared: p })}>Not this month</Button>
            </div>
          </li>
        ))}
        {w.entries.map((e) => (
          <li key={e.id} className={row}>
            <div className="min-w-0 text-sm">
              <p><b>{e.category}</b> <span className="tabular font-semibold">{rupees(e.amount)}</span> <span className="text-muted">on {fmtDate(e.expense_date)}</span></p>
              <p className="text-muted">{[e.paid_to, e.branch, e.payment_mode && mode(e.payment_mode), `entered by ${e.entered_by}`, e.note].filter(Boolean).join(' · ')}</p>
            </div>
            <div className="flex flex-wrap gap-2">
              {e.receipt_file_id && <ViewFile fileId={e.receipt_file_id} label="bill" purpose="expense_receipt" pdf={e.bill_is_pdf} />}
              {e.created_by === session?.user_id ? <span className="self-center text-sm text-muted">Someone else must answer this</span> : (
                <>
                  <Button variant="primary" busy={busy === e.id} disabled={busy !== null} onClick={() => void ok(e)}>OK</Button>
                  <Button disabled={busy !== null} onClick={() => onOpen({ what: 'no', entry: e })}>Not accepted</Button>
                </>
              )}
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}

// ---------- Charts ----------

function CategoryChart({ rows, total, period, chosen, onPick }: { rows: CategoryTotal[]; total: string; period: string; chosen: string | undefined; onPick: (id: string) => void }) {
  const max = Math.max(1, ...rows.map((r) => Number(r.total)));
  return (
    <Card>
      <h2 className="text-base font-semibold">Expenses by category</h2>
      <p className="mb-3 text-xs text-muted">{period}, {rupees(total)}. Press a bar to open its entries.</p>
      {rows.length === 0 ? <p className="py-6 text-center text-sm text-muted">No counted expenses.</p> : (
        <ul>
          {rows.map((r) => (
            <li key={r.category_id}>
              <button type="button" aria-pressed={chosen === r.category_id} onClick={() => onPick(r.category_id)} className={cx('grid min-h-11 w-full grid-cols-[7.5rem_1fr_6.5rem] items-center gap-3 rounded-[var(--radius-control)] px-2 text-left text-sm hover:bg-primary-soft sm:grid-cols-[10rem_1fr_7rem]', chosen === r.category_id && 'bg-primary-soft font-semibold')}>
                <span>{r.category}</span>
                <span className="h-3 rounded-full bg-line/50" aria-hidden><span className="block h-full rounded-full bg-primary" style={{ width: `${Math.max((Number(r.total) / max) * 100, 1.5)}%` }} /></span>
                <span className="tabular text-right">{rupees(r.total)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function YearChart({ months, chosen, onIncome, onExpenses }: { months: MonthTotal[]; chosen: string | null; onIncome: (month: string) => void; onExpenses: (month: string) => void }) {
  const max = Math.max(1, ...months.flatMap((m) => [Number(m.income), Number(m.expenses)]));
  const bar = (m: MonthTotal, k: 'income' | 'expenses') => {
    const v = Number(m[k]);
    const words = `${fmtMonth(m.month)}, ${k} ${rupees(m[k])}`;
    return (
      <button type="button" title={words} aria-label={`${words}. Open the entries`} onClick={() => (k === 'income' ? onIncome : onExpenses)(m.month)} className="flex h-full flex-1 items-end rounded-t hover:bg-primary-soft">
        <span className={cx('block w-full rounded-t', k === 'income' ? 'border border-b-0 border-gold-dark bg-gold' : 'bg-primary')} style={{ height: v > 0 ? `${Math.max((v / max) * 100, 1.5)}%` : 0, borderWidth: v > 0 ? undefined : 0 }} />
      </button>
    );
  };
  return (
    <figure>
      <div className="flex h-52 gap-1 border-b border-line sm:gap-2">
        {months.map((m) => <div key={m.month} className="flex h-full flex-1 gap-px">{bar(m, 'income')}{bar(m, 'expenses')}</div>)}
      </div>
      <div className="mt-1 flex gap-1 text-center text-[11px] text-muted sm:gap-2" aria-hidden>
        {months.map((m, i) => (
          <span key={m.month} className={cx('flex-1', chosen === m.month && 'font-semibold text-primary')}>{fmtMonth(m.month).slice(0, 3)}{(i === 0 || m.month.endsWith('-01')) && <span className="block">{m.month.slice(0, 4)}</span>}</span>
        ))}
      </div>
      <figcaption className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted">
        <span className="flex items-center gap-1.5"><span className="size-3 rounded-sm border border-gold-dark bg-gold" aria-hidden /> Income</span>
        <span className="flex items-center gap-1.5"><span className="size-3 rounded-sm bg-primary" aria-hidden /> Expenses</span>
        {months.some((m) => Number(m.income) > 0 || Number(m.expenses) > 0) && <span>Highest bar {rupees(max.toFixed(2))}</span>}
      </figcaption>
    </figure>
  );
}

/** The money received behind the income figure. */
function Income({ from, to, branch, onClose }: { from: string; to: string; branch: string; onClose: () => void }) {
  const r = useLoad(() => api<{ data: Money[] }>('GET', `/expenses/income?from=${from}&to=${to}${branch ? `&branch_id=${branch}` : ''}`).then((x) => x.data), [from, to, branch]);
  return (
    <Dialog title={`Income, ${from.slice(0, 7) === to.slice(0, 7) && to === lastDay(to.slice(0, 7)) && from.endsWith('-01') ? fmtMonth(from.slice(0, 7)) : `${fmtDate(from)} to ${fmtDate(to)}`}`} wide onClose={onClose}>
      <p className="mb-3 text-sm text-muted">Money received: interest and charges. Loan money paid back and savings are not income.</p>
      {r.error ? <ErrorState error={r.error} onRetry={() => void r.reload()} /> : !r.data ? <Skeleton rows={4} /> : (
        <DataTable
          rows={r.data}
          rowKey={(x) => x.id}
          empty={<EmptyState title="No income in these days">Interest and charges that were received appear here.</EmptyState>}
          columns={[
            { key: 'date', label: 'Date', render: (x) => fmtDate(x.date) },
            { key: 'loan', label: 'Loan', render: (x) => x.loan_no },
            { key: 'part', label: 'What', render: (x) => `${INCOME_WORDS[x.part]}${x.taken_back ? ', taken back' : ''}` },
            { key: 'amount', label: 'Amount', align: 'right', render: (x) => <span className={cx(x.taken_back && 'text-danger')}>{rupees(x.amount)}</span> },
          ]}
        />
      )}
    </Dialog>
  );
}

// ---------- The table ----------

function Entries({ rows, correct, onWrong }: { rows: Entry[]; correct: boolean; onWrong: (e: Entry) => void }) {
  const small = (r: Entry) => [
    r.source === 'salary' ? 'Came by itself from Salary' : r.source === 'credit_check' ? 'Came by itself from a credit check' : r.is_repeating ? 'Repeating expense' : null,
    r.note,
    !r.source && `Spent by ${r.spent_by_name ?? r.entered_by}`,
    !r.source && r.spent_by_name && r.spent_by_name !== r.entered_by && `entered by ${r.entered_by}`,
    r.decision_reason && `Reason: ${r.decision_reason}`,
  ].filter(Boolean).join(' · ');
  return (
    <DataTable
      rows={rows}
      rowKey={(r) => r.id}
      empty={<EmptyState title="No entries">Nothing was spent in these days, or a filter hides it.</EmptyState>}
      columns={[
        { key: 'date', label: 'Date', render: (r) => <span className="whitespace-nowrap">{fmtDate(r.expense_date)}</span> },
        { key: 'category', label: 'Category', render: (r) => <span>{r.category}<span className="block max-w-xs text-xs text-muted">{small(r)}</span></span> },
        { key: 'paid', label: 'Paid to', render: (r) => r.paid_to ?? '—' },
        { key: 'branch', label: 'Branch', render: (r) => r.branch },
        { key: 'mode', label: 'Mode', render: (r) => mode(r.payment_mode) },
        { key: 'amount', label: 'Amount', align: 'right', render: (r) => <span className={cx('tabular', r.status === 'correction' && 'text-danger', (r.status === 'waiting' || r.status === 'rejected') && 'text-muted')}>{rupees(r.amount)}</span> },
        { key: 'bill', label: 'Bill', render: (r) => (r.receipt_file_id ? <ViewFile fileId={r.receipt_file_id} label="bill" purpose="expense_receipt" pdf={r.bill_is_pdf} /> : '—') },
        {
          key: 'status',
          label: 'Status',
          render: (r) => (
            <span className="flex flex-wrap items-center gap-1">
              <StatusBadge status={EXPENSE_STATUS_NAMES[r.status]} tone={STATUS_TONES[r.status]} />
              {correct && r.status === 'counted' && r.source !== 'salary' && <Button variant="ghost" className="px-3!" onClick={() => onWrong(r)}>Wrong entry</Button>}
            </span>
          ),
        },
      ]}
    />
  );
}

// ---------- Forms ----------

function Buttons({ busy, save, danger, onClose }: { busy: boolean; save: string; danger?: boolean; onClose: () => void }) {
  return (
    <div className="flex flex-wrap gap-2">
      <Button variant={danger ? 'danger' : 'primary'} type="submit" busy={busy}>{save}</Button>
      <Button type="button" onClick={onClose}>Cancel</Button>
    </div>
  );
}

/** A photo or PDF of the bill, kept in the form and sent when it is saved. On a phone the first button opens the camera. */
function BillField({ file, onFile }: { file: File | null; onFile: (f: File | null) => void }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!file?.type.startsWith('image/')) return setUrl(null);
    const u = URL.createObjectURL(file);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);
  const pick = (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (f) onFile(f);
  };
  const choice = 'inline-flex min-h-11 cursor-pointer items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-5 text-sm font-semibold focus-within:outline-2 focus-within:outline-primary hover:border-primary hover:text-primary';
  return (
    <div>
      <p className="mb-1 text-sm font-medium">Bill, photo or PDF</p>
      {url && <img src={url} alt="The bill" className="mb-2 max-h-40 rounded-card border border-line object-contain" />}
      {file && !url && <p className="mb-2 text-sm">{file.name}</p>}
      <div className="flex flex-wrap gap-2">
        <label className={choice}>{file ? 'Take another photo' : 'Take photo'}<input type="file" accept="image/*" capture="environment" className="sr-only" aria-label="Bill: take a photo" onChange={pick} /></label>
        <label className={choice}>Choose a file<input type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif,application/pdf" className="sr-only" aria-label="Bill: choose a file" onChange={pick} /></label>
        {file && <Button variant="ghost" onClick={() => onFile(null)}>Remove</Button>}
      </div>
    </div>
  );
}

/** Sends the bill once: a second try after a refused form uses the same upload. */
function useBill() {
  const [file, setFile] = useState<File | null>(null);
  const sent = useRef<{ file: File; id: string } | null>(null);
  const send = async () => {
    if (!file) return undefined;
    if (sent.current?.file !== file) {
      const pdf = file.type === 'application/pdf';
      sent.current = { file, id: await uploadFile(pdf ? file : await small(file), pdf ? file.name : 'bill.jpg', 'financial') };
    }
    return sent.current.id;
  };
  return { file, setFile, send };
}

const ModeSelect = ({ value, onChange, error }: { value: string; onChange: (v: string) => void; error?: string | undefined }) => (
  <Field label="Paid by" required error={error}>
    <Select required value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">Choose…</option>
      {EXPENSE_MODES.map((x) => <option key={x} value={x}>{EXPENSE_MODE_NAMES[x]}</option>)}
    </Select>
  </Field>
);
const Choose = ({ label, value, onChange, options, error }: { label: string; value: string; onChange: (v: string) => void; options: Named[]; error?: string | undefined }) => (
  <Field label={label} required error={error}>
    <Select required value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">Choose…</option>
      {options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
    </Select>
  </Field>
);

function AddExpense({ branches, categories, people, onClose, onDone }: { branches: Named[]; categories: Category[]; people: Person[]; onClose: () => void; onDone: Done }) {
  const { session } = useSession();
  const [f, setF] = useState({ expense_date: istToday(), category_id: '', amount: '', paid_to: '', branch_id: branches.length === 1 ? branches[0]!.id : '', payment_mode: '', spent_by: session!.user_id, note: '' });
  const bill = useBill();
  const key = useKey();
  const saved = useRef<{ status: string; limit: LimitUse | null } | null>(null);
  const s = useSubmit(async () => {
    const receipt_file_id = await bill.send();
    const body = { ...f, amount: typedMoney(f.amount), note: f.note.trim() || undefined, receipt_file_id };
    saved.current = (await api<{ data: { status: string; limit: LimitUse | null } }>('POST', '/expenses', body, key.of(body))).data;
  }, () => onDone(saved.current!.status === 'waiting' ? 'Saved. It waits for the Admin’s OK and is counted after it.' : 'Saved and counted.', saved.current!.limit));
  const errs = fieldErrors(s.error);
  const set = (k: keyof typeof f) => (v: string) => setF({ ...f, [k]: v });
  return (
    <Dialog title="Add expense" wide onClose={onClose}>
      <form onSubmit={s.submit} noValidate className="grid gap-4 sm:grid-cols-2">
        <Field label="Date" required error={errs.expense_date}><Input type="date" required max={istToday()} value={f.expense_date} onChange={(e) => set('expense_date')(e.target.value)} /></Field>
        <Choose label="Category" value={f.category_id} onChange={set('category_id')} options={categories} error={errs.category_id} />
        <Field label="Amount (₹)" required error={errs.amount}><Input inputMode="decimal" required value={f.amount} onChange={(e) => set('amount')(e.target.value)} /></Field>
        <Field label="Paid to" required error={errs.paid_to}><Input required minLength={2} value={f.paid_to} onChange={(e) => set('paid_to')(e.target.value)} /></Field>
        <Choose label="Branch" value={f.branch_id} onChange={set('branch_id')} options={branches} error={errs.branch_id} />
        <ModeSelect value={f.payment_mode} onChange={set('payment_mode')} error={errs.payment_mode} />
        <Choose label="Who spent it" value={f.spent_by} onChange={set('spent_by')} options={people.map((x) => ({ id: x.id, name: x.full_name }))} error={errs.spent_by} />
        <Field label="Note" error={errs.note}><Input value={f.note} onChange={(e) => set('note')(e.target.value)} /></Field>
        <div className="sm:col-span-2"><BillField file={bill.file} onFile={bill.setFile} /></div>
        <div className="space-y-3 sm:col-span-2"><FormError error={s.error} /><Buttons busy={s.busy} save="Save expense" onClose={onClose} /></div>
      </form>
    </Dialog>
  );
}

function ReasonForm({ title, children, label, save, danger, send, onClose, onDone }: { title: string; children: ReactNode; label: string; save: string; danger?: boolean; send: (reason: string) => Promise<unknown>; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const s = useSubmit(() => send(reason.trim()), onDone);
  return (
    <Dialog title={title} onClose={onClose}>
      <form onSubmit={s.submit} noValidate className="flex flex-col gap-4">
        <div className="text-sm text-muted">{children}</div>
        <Field label={label} required error={fieldErrors(s.error).reason}><Input required minLength={3} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <FormError error={s.error} />
        <Buttons busy={s.busy} save={save} danger={danger} onClose={onClose} />
      </form>
    </Dialog>
  );
}

function WrongEntry({ entry: e, onClose, onDone }: { entry: Entry; onClose: () => void; onDone: Done }) {
  return (
    <ReasonForm title="Wrong entry" label="Reason" save="Mark as wrong entry" danger onClose={onClose} onDone={() => onDone('The entry is marked as wrong and no longer counts. Add the right one if there is one.')} send={(reason) => api('POST', `/expenses/${e.id}/reverse`, { reason })}>
      {e.category}, {e.branch}, {fmtDate(e.expense_date)}, <b className="text-ink">{rupees(e.amount)}</b>. The entry stays in the list. A correction of {rupees(`-${e.amount}`)} is added on the same date, so it no longer counts.
    </ReasonForm>
  );
}

function NotAccepted({ entry: e, onClose, onDone }: { entry: Entry; onClose: () => void; onDone: Done }) {
  return (
    <ReasonForm title="Not accepted" label="Reason" save="Do not accept" danger onClose={onClose} onDone={() => onDone('The entry is not accepted and is not counted.')} send={(reason) => api('POST', `/expenses/${e.id}/decide`, { decision: 'rejected', reason })}>
      {e.category}, {e.branch}, {fmtDate(e.expense_date)}, <b className="text-ink">{rupees(e.amount)}</b>, entered by {e.entered_by}. It stays in the list with your reason and is never counted.
    </ReasonForm>
  );
}

function SkipRepeat({ p, onClose, onDone }: { p: Prepared; onClose: () => void; onDone: Done }) {
  return (
    <ReasonForm title={`No ${p.category} for ${fmtMonth(p.month)}`} label="Reason" save="Skip this month" onClose={onClose} onDone={() => onDone(`${p.category} for ${fmtMonth(p.month)} is skipped.`)} send={(reason) => api('POST', `/expense-repeats/${p.repeat_id}/skip`, { month: p.month, reason })}>
      Nothing is counted for this month. The next month is prepared as usual.
    </ReasonForm>
  );
}

function ConfirmRepeat({ p, onClose, onDone }: { p: Prepared; onClose: () => void; onDone: Done }) {
  const today = istToday();
  const [f, setF] = useState({ expense_date: p.due_on < today ? p.due_on : today, amount: p.amount, payment_mode: p.payment_mode as string });
  const bill = useBill();
  const limit = useRef<LimitUse | null>(null);
  const s = useSubmit(async () => {
    const receipt_file_id = await bill.send();
    limit.current = (await api<{ data: { limit: LimitUse | null } }>('POST', `/expense-repeats/${p.repeat_id}/confirm`, { ...f, month: p.month, amount: typedMoney(f.amount), receipt_file_id })).data.limit;
  }, () => onDone(`${p.category} for ${fmtMonth(p.month)} is counted.`, limit.current));
  const errs = fieldErrors(s.error);
  return (
    <Dialog title={`${p.category} for ${fmtMonth(p.month)}`} onClose={onClose}>
      <form onSubmit={s.submit} noValidate className="flex flex-col gap-4">
        <p className="text-sm text-muted">{[p.paid_to, p.branch, p.note].filter(Boolean).join(' · ')}</p>
        <Field label="Date it was paid" required error={errs.expense_date}><Input type="date" required max={today} value={f.expense_date} onChange={(e) => setF({ ...f, expense_date: e.target.value })} /></Field>
        <Field label="Amount (₹)" required error={errs.amount}><Input inputMode="decimal" required value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
        <ModeSelect value={f.payment_mode} onChange={(payment_mode) => setF({ ...f, payment_mode })} error={errs.payment_mode} />
        <BillField file={bill.file} onFile={bill.setFile} />
        <FormError error={s.error} />
        <Buttons busy={s.busy} save="Confirm" onClose={onClose} />
      </form>
    </Dialog>
  );
}

// ---------- Categories and repeating expenses ----------

function CategoryForm({ c, onDone, onClose }: { c?: Category; onDone: () => void; onClose?: () => void }) {
  const [name, setName] = useState(c?.name ?? '');
  const [limit, setLimit] = useState(c?.monthly_limit ?? '');
  const s = useSubmit(() => {
    const body = { name: name.trim(), monthly_limit: limit.trim() ? typedMoney(limit) : null };
    return c ? api('PATCH', `/expense-categories/${c.id}`, body) : api('POST', '/expense-categories', body);
  }, () => {
    if (!c) { setName(''); setLimit(''); }
    onDone();
  });
  const errs = fieldErrors(s.error);
  return (
    <form onSubmit={s.submit} noValidate className="py-2">
      <div className="grid items-end gap-3 sm:grid-cols-[1fr_12rem_auto]">
        <Field label={c ? 'Name' : 'New category'} required error={errs.name}><Input required minLength={2} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Monthly limit (₹)" error={errs.monthly_limit}><Input inputMode="decimal" placeholder="No limit" value={limit} onChange={(e) => setLimit(e.target.value)} /></Field>
        <div className="flex gap-2">
          <Button variant="primary" type="submit" busy={s.busy}>{c ? 'Save' : 'Add'}</Button>
          {onClose && <Button type="button" onClick={onClose}>Cancel</Button>}
        </div>
      </div>
      <FormError error={s.error} />
    </form>
  );
}

function Categories({ rows, reload, onClose }: { rows: Category[]; reload: () => void; onClose: () => void }) {
  const [editing, setEditing] = useState<string | null>(null);
  const [error, setError] = useState<ReturnType<typeof toApiError> | null>(null);
  const act = async (go: () => Promise<unknown>) => {
    setError(null);
    try {
      await go();
      reload();
    } catch (e) {
      setError(toApiError(e));
    }
  };
  return (
    <Dialog title="Categories" wide onClose={onClose}>
      <p className="text-sm text-muted">A monthly limit is for all branches together. The app warns at 80% and at 100%; it never stops an entry.</p>
      <CategoryForm onDone={reload} />
      <FormError error={error} />
      <ul className="divide-y divide-line">
        {rows.map((c) => (
          <li key={c.id}>
            {editing === c.id ? <CategoryForm c={c} onDone={() => { setEditing(null); reload(); }} onClose={() => setEditing(null)} /> : (
              <div className="flex flex-wrap items-center justify-between gap-x-3">
                <span className={cx('text-sm', !c.is_active && 'text-muted')}>{c.name}{!c.is_active && ' (hidden)'}{c.monthly_limit && <span className="block text-xs text-muted">Limit {rupees(c.monthly_limit)} a month</span>}</span>
                <span className="flex">
                  <Button variant="ghost" className="px-3!" aria-label={`Change ${c.name}`} onClick={() => setEditing(c.id)}>Change</Button>
                  <Button variant="ghost" className="px-3!" aria-label={`${c.is_active ? 'Hide' : 'Show'} ${c.name}`} onClick={() => void act(() => api('PATCH', `/expense-categories/${c.id}`, { is_active: !c.is_active }))}>{c.is_active ? 'Hide' : 'Show'}</Button>
                  {!c.in_use && <Button variant="ghost" className="px-3!" aria-label={`Delete ${c.name}`} onClick={() => void act(() => api('DELETE', `/expense-categories/${c.id}`))}>Delete</Button>}
                </span>
              </div>
            )}
          </li>
        ))}
      </ul>
    </Dialog>
  );
}

function Repeats({ branches, categories, onChange, onClose }: { branches: Named[]; categories: Category[]; onChange: () => void; onClose: () => void }) {
  const list = useLoad(() => api<{ data: Repeat[] }>('GET', '/expense-repeats').then((r) => r.data), []);
  const empty = { category_id: '', branch_id: branches.length === 1 ? branches[0]!.id : '', amount: '', paid_to: '', payment_mode: '', day_of_month: '1', first_month: istToday().slice(0, 7), note: '' };
  const [f, setF] = useState(empty);
  const [error, setError] = useState<ReturnType<typeof toApiError> | null>(null);
  const [amount, setAmount] = useState<{ id: string; value: string } | null>(null);
  const changed = () => { void list.reload(); onChange(); };
  const key = useKey();
  const s = useSubmit(() => {
    const body = { ...f, amount: typedMoney(f.amount), day_of_month: numberOf(f.day_of_month), note: f.note.trim() || undefined };
    return api('POST', '/expense-repeats', body, key.of(body));
  }, () => { key.done(); setF(empty); changed(); });
  const errs = fieldErrors(s.error);
  const set = (k: keyof typeof f) => (v: string) => setF({ ...f, [k]: v });
  const patch = async (id: string, body: object) => {
    setError(null);
    try {
      await api('PATCH', `/expense-repeats/${id}`, body);
      setAmount(null);
      changed();
    } catch (e) {
      setError(toApiError(e));
    }
  };
  return (
    <Dialog title="Repeating expenses" wide onClose={onClose}>
      <p className="mb-3 text-sm text-muted">For something paid every month, such as rent. The app prepares the entry each month and nothing is counted until the Admin confirms it. When you stop one, its months that still wait go away too.</p>
      {list.error ? <ErrorState error={list.error} onRetry={() => void list.reload()} /> : !list.data ? <Skeleton rows={2} /> : (
        <ul className="mb-4 divide-y divide-line">
          {list.data.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 py-2 text-sm">
              <span>
                <b>{r.category}</b> <span className="tabular">{rupees(r.amount)}</span>{!r.is_active && <span className="text-muted"> (stopped)</span>}
                <span className="block text-xs text-muted">{[r.paid_to, r.branch, mode(r.payment_mode), `day ${r.day_of_month} of the month`, r.note].filter(Boolean).join(' · ')}</span>
              </span>
              {amount?.id === r.id ? (
                <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); void patch(r.id, { amount: typedMoney(amount.value) }); }}>
                  <Field label="New amount (₹)"><Input inputMode="decimal" required value={amount.value} onChange={(e) => setAmount({ id: r.id, value: e.target.value })} /></Field>
                  <Button type="submit" variant="primary">Save</Button>
                </form>
              ) : (
                <span className="flex">
                  {r.is_active && <Button variant="ghost" className="px-3!" onClick={() => setAmount({ id: r.id, value: r.amount })}>Change amount</Button>}
                  <Button variant="ghost" className="px-3!" onClick={() => void patch(r.id, { is_active: !r.is_active })}>{r.is_active ? 'Stop' : 'Start again'}</Button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      <FormError error={error} />
      <form onSubmit={s.submit} noValidate className="grid gap-4 border-t border-line pt-4 sm:grid-cols-2">
        <h3 className="font-semibold sm:col-span-2">Add a repeating expense</h3>
        <Choose label="Category" value={f.category_id} onChange={set('category_id')} options={categories} error={errs.category_id} />
        <Field label="Amount (₹)" required error={errs.amount}><Input inputMode="decimal" required value={f.amount} onChange={(e) => set('amount')(e.target.value)} /></Field>
        <Field label="Paid to" required error={errs.paid_to}><Input required minLength={2} value={f.paid_to} onChange={(e) => set('paid_to')(e.target.value)} /></Field>
        <Choose label="Branch" value={f.branch_id} onChange={set('branch_id')} options={branches} error={errs.branch_id} />
        <ModeSelect value={f.payment_mode} onChange={set('payment_mode')} error={errs.payment_mode} />
        <Field label="Day of the month" required error={errs.day_of_month} hint="In a shorter month, its last day"><Input type="number" required min={1} max={31} value={f.day_of_month} onChange={(e) => set('day_of_month')(e.target.value)} /></Field>
        <Field label="First month" required error={errs.first_month}><Input type="month" required value={f.first_month} onChange={(e) => set('first_month')(e.target.value)} /></Field>
        <Field label="Note" error={errs.note}><Input value={f.note} onChange={(e) => set('note')(e.target.value)} /></Field>
        <div className="space-y-3 sm:col-span-2"><FormError error={s.error} /><Button type="submit" variant="primary" busy={s.busy}>Add repeating expense</Button></div>
      </form>
    </Dialog>
  );
}
