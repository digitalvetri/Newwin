import { typedMoney } from '@newwin/contracts';
import { useState, type FormEvent } from 'react';
import { api, ApiError, openFile, uploadFile } from '../api';
import { istToday, rupees } from '../components/loan-ui';
import { Button, Card, DataTable, EmptyState, ErrorState, Field, fieldErrors, FormError, Input, PageHeader, Select, Skeleton, StatusBadge, cx, useLoad } from '../components/ui';
import { useSession } from '../session';
import { useSubmit } from './organization';

interface Category { id: string; name: string; is_active: boolean }
interface Branch { id: string; name: string }
interface Entry {
  id: string;
  expense_date: string;
  amount: string;
  note: string | null;
  receipt_file_id: string | null;
  reverses_expense_id: string | null;
  is_reversed: boolean;
  category: string;
  branch: string;
  entered_by: string;
}
interface Month {
  month: string;
  income: { total: string; interest: string; fees: string; penalties: string; processing_fees: string };
  expenses: { total: string; by_category: { category: string; total: string }[] };
  profit: string;
  entries: Entry[];
}

const fmtDate = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
const monthLabel = (m: string) => new Date(`${m}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });

/** Decision 0014 and A7: expenses and the monthly profit and loss. The Credit Manager adds, the Admin corrects, the Branch Manager reads. */
export function ExpensesPage() {
  const { can, session } = useSession();
  const add = can('expense.write');
  const correct = can('expense.correct');
  const allBranches = !session?.branch_id;
  const [month, setMonth] = useState(istToday().slice(0, 7));
  const [branchId, setBranchId] = useState('');
  const [adding, setAdding] = useState(false);
  const [managing, setManaging] = useState(false);
  const branches = useLoad(() => api<{ data: Branch[] }>('GET', '/branches').then((r) => r.data), []);
  const categories = useLoad(() => api<{ data: Category[] }>('GET', '/expense-categories').then((r) => r.data), []);
  const data = useLoad(() => api<{ data: Month }>('GET', `/expenses?month=${month}${branchId ? `&branch_id=${branchId}` : ''}`).then((r) => r.data), [month, branchId]);
  const busy = adding || managing;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Expenses"
        actions={
          (add || correct) && !busy ? (
            <div className="flex gap-2">
              {correct && <Button onClick={() => setManaging(true)}>Categories</Button>}
              {add && <Button variant="primary" onClick={() => setAdding(true)}>Add expense</Button>}
            </div>
          ) : undefined
        }
      >
        Money spent by the office and the profit or loss for each month.
      </PageHeader>

      {adding && branches.data && categories.data && (
        <ExpenseForm
          branches={branches.data}
          categories={categories.data.filter((c) => c.is_active)}
          onManage={correct ? () => {
            setAdding(false);
            setManaging(true);
          } : undefined}
          onDone={(saved) => {
            setAdding(false);
            if (saved) void data.reload();
          }}
        />
      )}
      {managing && categories.data && (
        <CategoryManager
          categories={categories.data}
          onChange={() => void categories.reload()}
          onDone={() => setManaging(false)}
        />
      )}

      <div className="flex flex-wrap items-end gap-3">
        <Field label="Month">
          <Input type="month" value={month} max={istToday().slice(0, 7)} onChange={(e) => e.target.value && setMonth(e.target.value)} />
        </Field>
        {allBranches && <Field label="Branch">
          <Select value={branchId} onChange={(e) => setBranchId(e.target.value)}>
            <option value="">All branches</option>
            {(branches.data ?? []).map((b) => (
              <option key={b.id} value={b.id}>{b.name}</option>
            ))}
          </Select>
        </Field>}
      </div>

      {data.error ? (
        <ErrorState error={data.error} onRetry={() => void data.reload()} />
      ) : !data.data ? (
        <Skeleton rows={4} />
      ) : (
        <MonthView m={data.data} correct={correct} onChanged={() => void data.reload()} />
      )}
    </div>
  );
}

function MonthView({ m, correct, onChanged }: { m: Month; correct: boolean; onChanged: () => void }) {
  const [reversing, setReversing] = useState<Entry | null>(null);
  const [openErr, setOpenErr] = useState<string | null>(null);
  const loss = m.profit.startsWith('-');
  const view = async (fileId: string) => {
    setOpenErr(null);
    const w = window.open('', '_blank');
    try {
      const url = await openFile(fileId, 'expense_receipt');
      if (w) w.location.href = url;
    } catch (e) {
      w?.close();
      setOpenErr(e instanceof ApiError ? e.message : 'The receipt could not be opened');
    }
  };
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-3">
        <Card className="p-5">
          <p className="text-sm text-muted">Income · {monthLabel(m.month)}</p>
          <p className="mt-1 text-2xl font-semibold">{rupees(m.income.total)}</p>
          <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1 text-xs text-muted">
            <dt>Interest</dt><dd className="text-right">{rupees(m.income.interest)}</dd>
            <dt>Processing fees</dt><dd className="text-right">{rupees(m.income.processing_fees)}</dd>
            <dt>Other fees</dt><dd className="text-right">{rupees(m.income.fees)}</dd>
            <dt>Penalties</dt><dd className="text-right">{rupees(m.income.penalties)}</dd>
          </dl>
        </Card>
        <Card className="p-5">
          <p className="text-sm text-muted">Expenses</p>
          <p className="mt-1 text-2xl font-semibold">{rupees(m.expenses.total)}</p>
          <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1 text-xs text-muted">
            {m.expenses.by_category.length === 0 ? <dt className="col-span-2">None this month</dt> : m.expenses.by_category.map((c) => [<dt key={`${c.category}-n`}>{c.category}</dt>, <dd key={`${c.category}-v`} className="text-right">{rupees(c.total)}</dd>])}
          </dl>
        </Card>
        <Card className={cx('p-5', loss ? 'border-danger/40' : 'border-success/40')}>
          <p className="text-sm text-muted">{loss ? 'Loss' : 'Profit'}</p>
          <p className={cx('mt-1 text-2xl font-semibold', loss ? 'text-danger' : 'text-success')}>{rupees(m.profit.replace('-', ''))}</p>
          <p className="mt-3 text-xs text-muted">Income minus expenses. Income counts money actually received this month; principal repaid is not income.</p>
        </Card>
      </div>

      {openErr && <p role="alert" className="text-sm text-danger">{openErr}</p>}
      {reversing && (
        <ReverseForm
          entry={reversing}
          onDone={(saved) => {
            setReversing(null);
            if (saved) onChanged();
          }}
        />
      )}

      <DataTable
        rows={m.entries}
        rowKey={(r) => r.id}
        empty={<EmptyState title={`No expenses in ${monthLabel(m.month)}`}>Entries you add for this month appear here.</EmptyState>}
        columns={[
          { key: 'date', label: 'Date', render: (r) => fmtDate(r.expense_date) },
          { key: 'category', label: 'Category', render: (r) => r.category },
          { key: 'branch', label: 'Branch', render: (r) => r.branch },
          { key: 'amount', label: 'Amount', align: 'right', render: (r) => <span className={cx('tabular-nums', r.reverses_expense_id && 'text-danger')}>{rupees(r.amount)}</span> },
          {
            key: 'note',
            label: 'Note',
            render: (r) => (
              <span className="flex flex-wrap items-center gap-2">
                {r.reverses_expense_id && <StatusBadge status="Correction" tone="amber" />}
                {r.is_reversed && <StatusBadge status="Corrected" tone="grey" />}
                <span className="text-muted">{r.note ?? '—'}</span>
              </span>
            ),
          },
          { key: 'by', label: 'Entered by', render: (r) => r.entered_by },
          {
            key: 'actions',
            label: '',
            render: (r) => (
              <span className="flex gap-2">
                {r.receipt_file_id && <Button variant="ghost" onClick={() => void view(r.receipt_file_id!)}>Receipt</Button>}
                {correct && !r.reverses_expense_id && !r.is_reversed && <Button variant="ghost" onClick={() => setReversing(r)}>Correct</Button>}
              </span>
            ),
          },
        ]}
      />
    </>
  );
}

function ExpenseForm({ branches, categories, onManage, onDone }: { branches: Branch[]; categories: Category[]; onManage?: () => void; onDone: (saved: boolean) => void }) {
  const [f, setF] = useState({ branch_id: branches.length === 1 ? branches[0]!.id : '', category_id: '', expense_date: istToday(), amount: '', note: '' });
  const [receipt, setReceipt] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const errs = fieldErrors(error);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const receipt_file_id = receipt ? await uploadFile(receipt, receipt.name, 'financial') : undefined;
      await api('POST', '/expenses', { ...f, amount: typedMoney(f.amount), note: f.note.trim() || undefined, receipt_file_id });
      onDone(true);
    } catch (err) {
      setError(err instanceof ApiError ? err : new ApiError({ code: 'client', title: (err as Error).message, status: 0 }));
    } finally {
      setBusy(false);
    }
  };

  if (categories.length === 0) {
    return (
      <Card className="p-5">
        <EmptyState title="Add a category first" action={onManage && <Button variant="primary" onClick={onManage}>Add categories</Button>}>
          Expenses are grouped by category, for example Rent, Salary or Travel.{!onManage && ' The Admin adds the categories.'}
        </EmptyState>
      </Card>
    );
  }
  return (
    <Card className="p-5">
      <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        <h2 className="text-lg font-semibold sm:col-span-2">Add expense</h2>
        <Field label="Date" required error={errs.expense_date}>
          <Input type="date" required max={istToday()} value={f.expense_date} onChange={set('expense_date')} />
        </Field>
        <Field label="Amount (₹)" required error={errs.amount}>
          <Input inputMode="decimal" required value={f.amount} onChange={set('amount')} />
        </Field>
        <Field label="Branch" required error={errs.branch_id}>
          <Select required value={f.branch_id} onChange={set('branch_id')}>
            <option value="">Choose…</option>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </Select>
        </Field>
        <Field label="Category" required error={errs.category_id}>
          <Select required value={f.category_id} onChange={set('category_id')}>
            <option value="">Choose…</option>
            {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </Field>
        <Field label="Note" error={errs.note}>
          <Input maxLength={500} value={f.note} onChange={set('note')} />
        </Field>
        <Field label="Receipt (photo or PDF)" hint="Optional">
          <Input type="file" accept="image/jpeg,image/png,application/pdf" onChange={(e) => setReceipt(e.target.files?.[0] ?? null)} />
        </Field>
        <div className="sm:col-span-2"><FormError error={error} /></div>
        <div className="flex gap-2 sm:col-span-2">
          <Button variant="primary" type="submit" busy={busy}>Save expense</Button>
          <Button type="button" onClick={() => onDone(false)}>Cancel</Button>
        </div>
      </form>
    </Card>
  );
}

function ReverseForm({ entry, onDone }: { entry: Entry; onDone: (saved: boolean) => void }) {
  const [reason, setReason] = useState('');
  const s = useSubmit(() => api('POST', `/expenses/${entry.id}/reverse`, { reason: reason.trim() }), () => onDone(true));
  return (
    <Card className="p-5">
      <form onSubmit={s.submit} className="flex flex-col gap-4">
        <h2 className="text-lg font-semibold">Correct this expense</h2>
        <p className="text-sm text-muted">
          {entry.category}, {entry.branch}, {fmtDate(entry.expense_date)}: {rupees(entry.amount)}. Entries are never edited or deleted: a correction of {rupees(`-${entry.amount}`)} is added on the same date. If the amount was wrong, add the right one afterwards.
        </p>
        <Field label="Reason" required error={fieldErrors(s.error).reason}>
          <Input required minLength={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <FormError error={s.error} />
        <div className="flex gap-2">
          <Button variant="danger" type="submit" busy={s.busy}>Add correction</Button>
          <Button type="button" onClick={() => onDone(false)}>Cancel</Button>
        </div>
      </form>
    </Card>
  );
}

function CategoryManager({ categories, onChange, onDone }: { categories: Category[]; onChange: () => void; onDone: () => void }) {
  const [name, setName] = useState('');
  const s = useSubmit(() => api('POST', '/expense-categories', { name: name.trim() }), () => {
    setName('');
    onChange();
  });
  const [toggleErr, setToggleErr] = useState<ApiError | null>(null);
  const toggle = async (c: Category) => {
    setToggleErr(null);
    try {
      await api('PATCH', `/expense-categories/${c.id}`, { is_active: !c.is_active });
      onChange();
    } catch (e) {
      setToggleErr(e as ApiError);
    }
  };
  return (
    <Card className="flex flex-col gap-4 p-5">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">Expense categories</h2>
        <Button onClick={onDone}>Done</Button>
      </div>
      <form onSubmit={s.submit} className="flex flex-wrap items-end gap-2">
        <Field label="New category" error={fieldErrors(s.error).name}>
          <Input required minLength={2} maxLength={60} placeholder="For example Rent" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Button variant="primary" type="submit" busy={s.busy}>Add</Button>
      </form>
      <FormError error={s.error ?? toggleErr} />
      {categories.length === 0 ? (
        <p className="text-sm text-muted">No categories yet.</p>
      ) : (
        <ul className="divide-y divide-line">
          {categories.map((c) => (
            <li key={c.id} className="flex min-h-11 items-center justify-between gap-3">
              <span className={cx(!c.is_active && 'text-muted line-through')}>{c.name}</span>
              <Button variant="ghost" onClick={() => void toggle(c)}>{c.is_active ? 'Stop using' : 'Use again'}</Button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
