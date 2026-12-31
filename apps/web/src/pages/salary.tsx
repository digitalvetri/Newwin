import { addMoney, SALARY_MODES, SALARY_PAID, typedMoney, type SalaryLine, type SalaryMode, type SalaryMonth } from '@newwin/contracts';
import { useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api, ApiError, openDownload } from '../api';
import { istToday, rupees, Tabs } from '../components/loan-ui';
import { Avatar, Button, Card, cx, DataTable, Dialog, EmptyState, ErrorState, Field, fieldErrors, fmtDate, fmtMonth, FormError, Input, PageHeader, Select, Skeleton, StatusBadge, useLoad, useSubmit, type Column } from '../components/ui';

interface PersonRow { id: string; staff_code: string; full_name: string; role_name: string; has_photo: boolean; monthly_salary: string | null; from_month: string | null; advance_open: string }
interface Rate { id: string; from_month: string; monthly_salary: string; allowances: string; deductions: string; pf: string | null; esi: string | null; professional_tax: string | null; leave_paid: boolean; by: string }
interface Advance { id: string; given_on: string; amount: string; mode: SalaryMode; note: string | null; cancelled: string | null }
interface PersonPage extends PersonRow { last_paid_month: string | null; rates: Rate[]; advances: Advance[] }

const moveMonth = (m: string, by: number) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1 + by, 1)).toISOString().slice(0, 7);
/** In the first days of a month the salaries of the month before are being paid. */
const startMonth = () => { const t = istToday(); return Number(t.slice(8)) <= 10 ? moveMonth(t.slice(0, 7), -1) : t.slice(0, 7); };
const zero = (v: string) => !/[1-9]/.test(v);
const off = (l: SalaryLine) => addMoney([l.deductions, l.pf, l.esi, l.professional_tax]);
/** A correction that takes something off, without its minus. */
const less = (l: SalaryLine) => (l.correction.startsWith('-') ? l.correction.slice(1) : '0');
const earned = (l: SalaryLine) => addMoney([l.salary, l.allowances, l.correction.startsWith('-') ? '0' : l.correction]);
const amountOf = (v: string) => rupees(v).replace('₹', '');

/** Opens a pay slip in a new tab. The tab is opened with the press, so the browser does not block it. */
export async function openSlip(id: string) {
  const w = window.open('', '_blank');
  try {
    const url = await openDownload(`/api/v1/salary/slips/${id}/pdf`);
    if (w) w.location.href = url;
    else window.location.href = url;
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (e) { w?.close(); throw e; }
}

/** Salaries, only for the Admin (C-31). */
export function SalaryPage() {
  const [params, setParams] = useSearchParams();
  const month = params.get('month') ?? startMonth();
  const tab = params.get('tab') === 'people' || params.has('person') ? 'people' : 'month';
  const person = params.get('person');
  return (
    <>
      <PageHeader title="Salary" />
      <Tabs label="Salary" value={tab} onChange={(t) => setParams(t === 'people' ? { tab: 'people' } : {}, { replace: true })} tabs={[{ key: 'month', label: 'Prepare salaries' }, { key: 'people', label: 'People and advances' }]} />
      {tab === 'month' ? <MonthTab month={month} go={(m) => setParams({ month: m }, { replace: true })} /> : <PeopleTab open={person} setOpen={(id) => setParams(id ? { person: id } : { tab: 'people' }, { replace: true })} />}
    </>
  );
}

function MonthTab({ month, go }: { month: string; go: (m: string) => void }) {
  const m = useLoad(() => api<{ data: SalaryMonth }>('GET', `/salary?month=${month}`).then((r) => r.data), [month]);
  const [change, setChange] = useState<SalaryLine | null>(null);
  const [pay, setPay] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const d = m.data;
  const slip = (id: string) => { setError(null); openSlip(id).catch((e) => setError(e as ApiError)); };
  const waiting = d?.lines.filter((l) => l.open && (l.open.days_to_check.length > 0 || l.open.below_zero)).length ?? 0;
  const columns: Column<SalaryLine>[] = [
    { key: 'name', label: 'Name', render: (l) => <>{l.full_name}<span className="block text-xs text-muted">{l.staff_code}, {rupees(l.monthly_salary)} a month</span></> },
    { key: 'paid', label: 'Paid days', align: 'right', render: (l) => <PaidDays l={l} month={month} /> },
    { key: 'earned', label: 'Earned', align: 'right', render: (l) => <>{rupees(earned(l))}<Small>Salary {rupees(l.salary)}</Small>{!zero(l.allowances) && <Small>Allowances {rupees(l.allowances)}</Small>}{!zero(l.correction) && !l.correction.startsWith('-') && <Small>Correction {rupees(l.correction)}</Small>}</> },
    { key: 'off', label: 'Taken off', align: 'right', render: (l) => <>{rupees(addMoney([l.advance, off(l), less(l)]))}{!zero(l.advance) && <Small>Advance {rupees(l.advance)}{l.open && l.open.advance_open !== l.advance && ` of ${rupees(l.open.advance_open)}`}</Small>}{!zero(off(l)) && <Small>Deductions {rupees(off(l))}</Small>}{!zero(less(l)) && <Small>Correction {rupees(less(l))}</Small>}</> },
    { key: 'net', label: 'Net pay', align: 'right', render: (l) => (
      <span className="inline-flex flex-wrap items-center justify-end gap-x-2">
        <b className={cx('whitespace-nowrap', l.open?.below_zero && 'text-danger')}>{rupees(l.net_pay)}</b>
        {l.slip_id ? <Button variant="ghost" className="px-3!" aria-label={`Pay slip of ${l.full_name}`} onClick={() => slip(l.slip_id!)}>Pay slip</Button> : <Button variant="ghost" className="px-3!" aria-label={`Change ${l.full_name}`} onClick={() => setChange(l)}>Change</Button>}
      </span>
    ) },
  ];
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-2">
          <Button aria-label="Month before" onClick={() => go(moveMonth(month, -1))}>‹</Button>
          <p className="min-w-28 text-center font-semibold" aria-live="polite">{fmtMonth(month)}</p>
          <Button aria-label="Month after" disabled={month >= istToday().slice(0, 7)} onClick={() => go(moveMonth(month, 1))}>›</Button>
        </div>
        {d && <StatusBadge status={d.paid ? 'Paid and locked' : 'Not paid yet'} tone={d.paid ? 'green' : 'amber'} />}
      </div>
      <FormError error={error} />
      {m.error ? <ErrorState error={m.error} onRetry={m.reload} /> : !d ? <Skeleton /> : (
        <>
          {d.paid && <p className="mb-4 text-sm text-muted">Paid on {fmtDate(d.paid.paid_on)} {SALARY_PAID[d.paid.mode]}, {d.paid.branch}. Marked by {d.paid.by}. Put a correction in the next month.</p>}
          {d.no_salary.length > 0 && <p className="mb-4 rounded-card border border-line bg-surface p-3 text-sm">No salary set for {d.no_salary.map((x) => x.full_name).join(', ')}. They are left out. <Link className="font-medium text-primary underline" to={`/salary?person=${d.no_salary[0]!.user_id}`}>Set a salary</Link></p>}
          {d.lines.length === 0 ? <EmptyState title={`No salaries in ${fmtMonth(month)}`}>Set the salary of each person under People and advances. Then one row a person appears here.</EmptyState> : (
            <>
              <DataTable rows={d.lines} rowKey={(l) => l.user_id} empty={null} columns={columns} />
              <Card className="mt-4">
                <dl className="grid gap-4 sm:grid-cols-3">
                  <div><dt className="text-sm text-muted">{d.paid ? 'Net pay given' : 'Net pay to give'}</dt><dd className="tabular text-2xl font-bold">{rupees(d.totals.net_pay)}</dd></div>
                  <div><dt className="text-sm text-muted">Advances taken back</dt><dd className="tabular text-2xl font-bold">{rupees(d.totals.advance)}</dd></div>
                  <div><dt className="text-sm text-muted">Salary expense</dt><dd className="tabular text-2xl font-bold">{rupees(d.totals.expense)}</dd><dd className="text-xs text-muted">Net pay and the advances they already had</dd></div>
                </dl>
                {!d.paid && (
                  <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-line pt-4">
                    <Button variant="primary" disabled={waiting > 0} onClick={() => setPay(true)}>Mark as paid</Button>
                    {waiting > 0 && <p className="text-sm text-warning">{waiting === 1 ? 'One row still needs' : `${waiting} rows still need`} your check first.</p>}
                  </div>
                )}
              </Card>
              {!d.paid && <p className="mt-4 text-xs text-muted">Salary = monthly salary × paid days ÷ days in the month, to a whole rupee. Weekly offs and holidays are paid. Half a day counts as half paid, half absent. The rows follow Attendance until the month is paid.</p>}
            </>
          )}
          {change && <ChangeBox month={month} line={change} onClose={() => setChange(null)} onDone={() => { setChange(null); void m.reload(); }} />}
          {pay && <PayBox m={d} onClose={() => setPay(false)} onDone={() => { setPay(false); void m.reload(); }} onStale={() => void m.reload()} />}
        </>
      )}
    </>
  );
}

const Small = ({ children }: { children: ReactNode }) => <span className="block whitespace-nowrap text-xs text-muted">{children}</span>;

function PaidDays({ l, month }: { l: SalaryLine; month: string }) {
  const check = l.open?.days_to_check ?? [];
  return (
    <>
      <span className="whitespace-nowrap">{l.paid_days} of {l.days_in_month}</span>
      <Small>Absent {l.absent_days}</Small><Small>Leave {l.leave_days}</Small>
      {l.open && l.open.changed.paid_days !== null && <Small>Attendance: {l.open.paid_days_from_attendance}</Small>}
      {check.length > 0 && <Link to={`/attendance?month=${month}`} className="block text-xs font-medium text-warning underline">Check {check.length > 3 ? `${check.length} days` : check.map((x) => Number(x.slice(8))).join(', ')}</Link>}
    </>
  );
}

function ChangeBox({ month, line, onClose, onDone }: { month: string; line: SalaryLine; onClose: () => void; onDone: () => void }) {
  const o = line.open!;
  const [f, setF] = useState({ paid_days: o.changed.paid_days === null ? '' : String(o.changed.paid_days), advance: o.changed.advance === null ? '' : amountOf(o.changed.advance), correction: zero(line.correction) ? '' : amountOf(line.correction), reason: '' });
  const on = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const signed = (v: string) => { const t = v.trim(); return t === '' ? '0' : /^[-−]/.test(t) ? `-${typedMoney(t.slice(1))}` : typedMoney(t); };
  const s = useSubmit(() => api('PUT', `/salary/months/${month}/people/${line.user_id}`, { paid_days: f.paid_days.trim() === '' ? null : Number(f.paid_days), advance: f.advance.trim() === '' ? null : typedMoney(f.advance), correction: signed(f.correction), reason: f.reason }), onDone);
  const fe = fieldErrors(s.error);
  return (
    <Dialog title={`${line.full_name}, ${fmtMonth(month)}`} onClose={onClose}>
      <form onSubmit={s.submit} className="grid gap-4" noValidate>
        <FormError error={s.error} />
        <Field label="Paid days" error={fe.paid_days} hint={`Empty: from Attendance, ${o.paid_days_from_attendance} of ${line.days_in_month}`}><Input inputMode="decimal" value={f.paid_days} onChange={on('paid_days')} /></Field>
        <Field label="Advance to take back (₹)" error={fe.advance} hint={`Empty: as much as the pay allows. Still open: ${rupees(o.advance_open)}`}><Input inputMode="decimal" value={f.advance} onChange={on('advance')} /></Field>
        <Field label="Correction of an earlier month (₹)" error={fe.correction} hint="500 adds to the pay, -500 takes it off"><Input value={f.correction} onChange={on('correction')} /></Field>
        <Field label="Reason" required error={fe.reason} hint="It is printed on the pay slip"><Input value={f.reason} onChange={on('reason')} /></Field>
        <div className="flex gap-2"><Button variant="primary" type="submit" busy={s.busy}>Save</Button><Button onClick={onClose}>Cancel</Button></div>
      </form>
    </Dialog>
  );
}

const ModeSelect = ({ value, onChange }: { value: string; onChange: (e: { target: { value: string } }) => void }) => <Select value={value} onChange={onChange}><option value="">Choose…</option>{Object.entries(SALARY_MODES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select>;

function PayBox({ m, onClose, onDone, onStale }: { m: SalaryMonth; onClose: () => void; onDone: () => void; onStale: () => void }) {
  const branches = useLoad(() => api<{ data: { id: string; name: string }[] }>('GET', '/branches').then((r) => r.data));
  const [f, setF] = useState({ paid_on: istToday(), mode: '', branch_id: '' });
  const only = branches.data?.length === 1 ? branches.data[0]!.id : '';
  const s = useSubmit(async () => {
    try { await api('POST', `/salary/months/${m.month}/pay`, { ...f, branch_id: f.branch_id || only, net_total: m.totals.net_pay }); } catch (e) {
      if (e instanceof ApiError && e.problem.code === 'salary_changed') onStale();
      throw e;
    }
  }, onDone);
  const fe = fieldErrors(s.error);
  return (
    <Dialog title={`Mark ${fmtMonth(m.month)} as paid`} onClose={onClose}>
      {branches.error ? <ErrorState error={branches.error} onRetry={branches.reload} /> : !branches.data ? <Skeleton rows={3} /> : (
        <form onSubmit={s.submit} className="grid gap-4" noValidate>
          <p className="text-lg font-semibold">{rupees(m.totals.net_pay)} to {m.lines.length === 1 ? 'one person' : `${m.lines.length} people`}</p>
          <FormError error={s.error} />
          <Field label="Paid on" required error={fe.paid_on}><Input type="date" max={istToday()} value={f.paid_on} onChange={(e) => setF({ ...f, paid_on: e.target.value })} /></Field>
          <Field label="Paid by" required error={fe.mode}><ModeSelect value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value })} /></Field>
          <Field label="Branch for the expense" required error={fe.branch_id}><Select value={f.branch_id || only} onChange={(e) => setF({ ...f, branch_id: e.target.value })}><option value="">Choose…</option>{branches.data.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select></Field>
          <p className="text-sm text-muted">This locks the month, adds one Salary expense for each person ({rupees(m.totals.expense)} together) and makes the pay slips. It cannot be undone; a later correction goes into the next month. The app does not send any money.</p>
          <div className="flex gap-2"><Button variant="primary" type="submit" busy={s.busy}>Mark as paid</Button><Button onClick={onClose}>Cancel</Button></div>
        </form>
      )}
    </Dialog>
  );
}

function PeopleTab({ open, setOpen }: { open: string | null; setOpen: (id: string | null) => void }) {
  const list = useLoad(() => api<{ data: PersonRow[] }>('GET', '/salary/people').then((r) => r.data));
  if (list.error) return <ErrorState error={list.error} onRetry={list.reload} />;
  if (!list.data) return <Skeleton />;
  return (
    <>
      <DataTable
        rows={list.data} rowKey={(p) => p.id} empty={<EmptyState title="Nobody yet">People who sign in, other than the Admin, appear here.</EmptyState>}
        columns={[
          { key: 'name', label: 'Name', render: (p) => <span className="flex items-center gap-3"><Avatar id={p.id} name={p.full_name} photo={p.has_photo} size={36} /><span>{p.full_name}<span className="block text-xs text-muted">{p.staff_code}, {p.role_name}</span></span></span> },
          { key: 'salary', label: 'Monthly salary', align: 'right', render: (p) => (p.monthly_salary ? rupees(p.monthly_salary) : <span className="text-warning">Not set</span>) },
          { key: 'from', label: 'Since', render: (p) => (p.from_month ? fmtMonth(p.from_month) : '—') },
          { key: 'adv', label: 'Advance open', align: 'right', render: (p) => rupees(p.advance_open) },
          { key: 'x', label: '', render: (p) => <Button variant="ghost" aria-label={`Open ${p.full_name}`} onClick={() => setOpen(p.id)}>Open</Button> },
        ]}
      />
      {open && <PersonBox id={open} onClose={() => { setOpen(null); void list.reload(); }} />}
    </>
  );
}

function PersonBox({ id, onClose }: { id: string; onClose: () => void }) {
  const p = useLoad(() => api<{ data: PersonPage }>('GET', `/salary/people/${id}`).then((r) => r.data), [id]);
  const [form, setForm] = useState<'rate' | 'advance' | null>(null);
  const [wrong, setWrong] = useState<Advance | null>(null);
  const done = () => { setForm(null); setWrong(null); void p.reload(); };
  const d = p.data;
  return (
    <Dialog title={d ? d.full_name : 'Salary'} onClose={onClose} wide>
      {p.error ? <ErrorState error={p.error} onRetry={p.reload} /> : !d ? <Skeleton rows={4} /> : form === 'rate' ? <RateForm p={d} onClose={() => setForm(null)} onDone={done} /> : form === 'advance' ? <AdvanceForm id={id} onClose={() => setForm(null)} onDone={done} /> : wrong ? <CancelForm a={wrong} onClose={() => setWrong(null)} onDone={done} /> : (
        <div className="grid gap-6">
          <Section title="Salary" action={<Button variant={d.rates.length ? 'secondary' : 'primary'} onClick={() => setForm('rate')}>{d.rates.length ? 'New salary' : 'Set salary'}</Button>}>
            {d.rates.length === 0 ? <p className="text-sm text-muted">No salary set yet.</p> : (
              <ul className="divide-y divide-line">{d.rates.map((r, i) => {
                const again = i > 0 && d.rates[i - 1]!.from_month === r.from_month;
                return (
                  <li key={r.id} className={cx('py-3 text-sm', again && 'text-muted')}>
                    <p className="flex flex-wrap justify-between gap-x-4"><b className="tabular">{rupees(r.monthly_salary)} a month</b><span>{again ? 'Replaced, was from' : 'From'} {fmtMonth(r.from_month)}</span></p>
                    <p className="text-muted">{[!zero(r.allowances) && `Allowances ${rupees(r.allowances)}`, !zero(r.deductions) && `Deductions ${rupees(r.deductions)}`, r.pf && `PF ${rupees(r.pf)}`, r.esi && `ESI ${rupees(r.esi)}`, r.professional_tax && `Professional tax ${rupees(r.professional_tax)}`, r.leave_paid ? 'Leave is paid' : 'Leave is not paid'].filter(Boolean).join(' · ')}</p>
                  </li>
                );
              })}</ul>
            )}
          </Section>
          <Section title={`Advances, ${rupees(d.advance_open)} open`} action={<Button onClick={() => setForm('advance')}>Add advance</Button>}>
            {d.advances.length === 0 ? <p className="text-sm text-muted">No advances.</p> : (
              <ul className="divide-y divide-line">{d.advances.map((a) => (
                <li key={a.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2 text-sm">
                  <b className={cx('tabular', a.cancelled && 'text-muted line-through')}>{rupees(a.amount)}</b><span className="mr-auto">{fmtDate(a.given_on)}, {SALARY_MODES[a.mode]}{a.note && `, ${a.note}`}{a.cancelled && <span className="block text-muted">Cancelled: {a.cancelled}</span>}</span>
                  {!a.cancelled && <Button variant="ghost" aria-label={`Wrong entry, ${rupees(a.amount)} of ${fmtDate(a.given_on)}`} onClick={() => setWrong(a)}>Wrong entry</Button>}
                </li>
              ))}</ul>
            )}
          </Section>
        </div>
      )}
    </Dialog>
  );
}

const Section = ({ title, action, children }: { title: string; action: ReactNode; children: ReactNode }) => <section><div className="mb-2 flex flex-wrap items-center justify-between gap-3"><h3>{title}</h3>{action}</div>{children}</section>;

const SWITCHES = [['pf', 'Provident fund (PF)'], ['esi', 'ESI'], ['professional_tax', 'Professional tax']] as const;

function RateForm({ p, onClose, onDone }: { p: PersonPage; onClose: () => void; onDone: () => void }) {
  const was = p.rates[0];
  const next = p.last_paid_month ? moveMonth(p.last_paid_month, 1) : null;
  const v = (x: string | null | undefined) => (x && !zero(x) ? amountOf(x) : '');
  const [f, setF] = useState({ from_month: next && next > istToday().slice(0, 7) ? next : istToday().slice(0, 7), monthly_salary: v(was?.monthly_salary), allowances: v(was?.allowances), deductions: v(was?.deductions), pf: v(was?.pf), esi: v(was?.esi), professional_tax: v(was?.professional_tax) });
  const [on, setOn] = useState({ pf: Boolean(was?.pf), esi: Boolean(was?.esi), professional_tax: Boolean(was?.professional_tax) });
  const [leave, setLeave] = useState(was?.leave_paid ?? false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const s = useSubmit(() => api('POST', `/salary/people/${p.id}/rates`, {
    from_month: f.from_month, monthly_salary: typedMoney(f.monthly_salary), allowances: typedMoney(f.allowances || '0'), deductions: typedMoney(f.deductions || '0'), leave_paid: leave,
    ...Object.fromEntries(SWITCHES.map(([k]) => [k, on[k] ? typedMoney(f[k]) : null])),
  }), onDone);
  const fe = fieldErrors(s.error);
  return (
    <form onSubmit={s.submit} className="grid gap-4" noValidate>
      <FormError error={s.error} />
      <div className="grid items-start gap-4 sm:grid-cols-2">
        <Field label="From month" required error={fe.from_month} hint="It counts from the 1st of this month"><Input type="month" min={next ?? undefined} value={f.from_month} onChange={set('from_month')} /></Field>
        <Field label="Monthly salary (₹)" required error={fe.monthly_salary}><Input inputMode="decimal" value={f.monthly_salary} onChange={set('monthly_salary')} /></Field>
        <Field label="Allowances a month (₹)" error={fe.allowances} hint="Paid in full each month"><Input inputMode="decimal" value={f.allowances} onChange={set('allowances')} /></Field>
        <Field label="Usual deductions a month (₹)" error={fe.deductions}><Input inputMode="decimal" value={f.deductions} onChange={set('deductions')} /></Field>
      </div>
      <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" className="size-5 accent-primary" checked={leave} onChange={(e) => setLeave(e.target.checked)} />Leave days are paid</label>
      <fieldset className="grid gap-2 rounded-card border border-line p-3">
        <legend className="px-1 text-sm font-medium">Switch on only what applies</legend>
        {SWITCHES.map(([k, label]) => (
          <div key={k} className="grid items-center gap-x-4 sm:grid-cols-2">
            <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" className="size-5 accent-primary" checked={on[k]} onChange={(e) => setOn({ ...on, [k]: e.target.checked })} />{label}</label>
            {on[k] && <Field label={`${label}, amount a month (₹)`} required error={fe[k]}><Input inputMode="decimal" value={f[k]} onChange={set(k)} /></Field>}
          </div>
        ))}
        <p className="text-xs text-muted">The app does not decide whether these apply. Ask your accountant.</p>
      </fieldset>
      <div className="flex gap-2"><Button variant="primary" type="submit" busy={s.busy}>Save salary</Button><Button onClick={onClose}>Cancel</Button></div>
    </form>
  );
}

function AdvanceForm({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ given_on: istToday(), amount: '', mode: '', note: '' });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const s = useSubmit(() => api('POST', `/salary/people/${id}/advances`, { ...f, amount: typedMoney(f.amount) }), onDone);
  const fe = fieldErrors(s.error);
  return (
    <form onSubmit={s.submit} className="grid gap-4" noValidate>
      <FormError error={s.error} />
      <div className="grid items-start gap-4 sm:grid-cols-2">
        <Field label="Given on" required error={fe.given_on}><Input type="date" max={istToday()} value={f.given_on} onChange={set('given_on')} /></Field>
        <Field label="Amount (₹)" required error={fe.amount}><Input inputMode="decimal" value={f.amount} onChange={set('amount')} /></Field>
        <Field label="Given by" required error={fe.mode}><ModeSelect value={f.mode} onChange={set('mode')} /></Field>
        <Field label="Note" error={fe.note}><Input value={f.note} onChange={set('note')} /></Field>
      </div>
      <p className="text-sm text-muted">It is taken off the next salary. Do not add it under Expenses too: it counts there when the salary is paid.</p>
      <div className="flex gap-2"><Button variant="primary" type="submit" busy={s.busy}>Save advance</Button><Button onClick={onClose}>Cancel</Button></div>
    </form>
  );
}

function CancelForm({ a, onClose, onDone }: { a: Advance; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const s = useSubmit(() => api('POST', `/salary/advances/${a.id}/cancel`, { reason }), onDone);
  return (
    <form onSubmit={s.submit} className="grid gap-4" noValidate>
      <p className="text-sm">Advance of {rupees(a.amount)}, {fmtDate(a.given_on)}. It stays in the list, marked as cancelled.</p>
      <FormError error={s.error} />
      <Field label="Reason" required error={fieldErrors(s.error).reason}><Input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      <div className="flex gap-2"><Button variant="danger" type="submit" busy={s.busy}>Cancel this advance</Button><Button onClick={onClose}>Back</Button></div>
    </form>
  );
}

/** In Profile: the person's own pay slips, and nobody else's. */
export function OwnPaySlips() {
  const list = useLoad(() => api<{ data: { id: string; month: string; net_pay: string; paid_on: string }[] }>('GET', '/salary/slips').then((r) => r.data));
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const open = async (id: string) => { setError(null); setBusy(id); try { await openSlip(id); } catch (e) { setError(e as ApiError); } finally { setBusy(null); } };
  if (list.error) return <ErrorState error={list.error} onRetry={list.reload} />;
  if (!list.data?.length) return null;
  return (
    <section className="mb-6">
      <h2 className="mb-3">Pay slips</h2>
      <FormError error={error} />
      <DataTable
        rows={list.data} rowKey={(s) => s.id} empty={null}
        columns={[
          { key: 'm', label: 'Month', render: (s) => fmtMonth(s.month) },
          { key: 'net', label: 'Net pay', align: 'right', render: (s) => rupees(s.net_pay) },
          { key: 'on', label: 'Paid on', render: (s) => fmtDate(s.paid_on) },
          { key: 'x', label: '', render: (s) => <Button variant="ghost" busy={busy === s.id} aria-label={`Open the pay slip of ${fmtMonth(s.month)}`} onClick={() => void open(s.id)}>Open PDF</Button> },
        ]}
      />
    </section>
  );
}
