import { ATTENDANCE_MARKS, DAY_STATUS, type AttendanceRule, type DayStatus } from '@newwin/contracts';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { api, openDownload, ApiError } from '../api';
import { istToday } from '../components/loan-ui';
import { Avatar, Button, Card, cx, DataTable, Dialog, EmptyState, ErrorState, Field, fieldErrors, fmtDate, fmtMonth, fmtTime, FormError, Input, numberOf, PageHeader, Select, Skeleton, StatusBadge, useLoad, useSubmit } from '../components/ui';
import { useSession } from '../session';

type Place = { latitude: number; longitude: number } | null;
interface Day { date: string; status: DayStatus; late: boolean; minutes: number | null; check_in_at: string | null; check_out_at: string | null; check_in_place: Place; check_out_place: Place; correction: { reason: string; by: string | null } | null }
interface Person { id: string; staff_code: string; full_name: string; role_name: string; has_photo: boolean }
interface MonthRow extends Person { days: Day[]; totals: Record<'present' | 'half_day' | 'absent' | 'leave' | 'holiday' | 'weekly_off' | 'late' | 'worked' | 'check_out_missing', number> }
interface Month { month: string; today: string; days: string[]; rules_set: boolean; holidays: { holiday_date: string; name: string }[]; people: MonthRow[] }
interface Today { date: string; holiday: string | null; in: number; not_in: number; on_leave: number; people: (Person & { day: Day })[] }
interface Rules { current: AttendanceRule | null; holidays: { id: string; holiday_date: string; name: string }[] }

const WEEK = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const TONE: Record<DayStatus, string> = { present: 'bg-success/10 text-success', worked: 'bg-success/10 text-success', working: 'bg-gold/20 text-gold-dark', half_day: 'bg-gold/20 text-gold-dark', absent: 'bg-danger/10 text-danger', check_out_missing: 'bg-warning/10 text-warning', leave: 'bg-line/60 text-ink', holiday: 'bg-line/40 text-muted', weekly_off: 'bg-line/40 text-muted', not_in: 'text-muted', none: 'text-muted' };
const span = (m: number | null) => (m === null ? '' : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`);
const where = (p: Place) => (p ? <a className="text-primary underline" target="_blank" rel="noreferrer" href={`https://www.google.com/maps/search/?api=1&query=${p.latitude},${p.longitude}`}>{p.latitude.toFixed(5)}, {p.longitude.toFixed(5)}</a> : 'No location');
const moveMonth = (m: string, by: number) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1 + by, 1)).toISOString().slice(0, 7);

export function AttendancePage() {
  const { can } = useSession();
  const all = can('attendance.all');
  const [params, setParams] = useSearchParams();
  const month = params.get('month') ?? istToday().slice(0, 7);
  const m = useLoad(() => api<{ data: Month }>('GET', `/attendance?month=${month}`).then((r) => r.data), [month]);
  const today = useLoad(() => (all ? api<{ data: Today }>('GET', '/attendance/today').then((r) => r.data) : Promise.resolve(null)), [all]);
  const [day, setDay] = useState<{ person: MonthRow; day: Day } | null>(null);
  const [rules, setRules] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const go = (to: string) => setParams({ month: to }, { replace: true });
  const excel = async () => {
    setBusy(true);
    setError(null);
    try {
      const url = await openDownload(`/api/v1/attendance/export?month=${month}`);
      Object.assign(document.createElement('a'), { href: url, download: `attendance-${month}.xlsx` }).click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (e) { setError(e as ApiError); } finally { setBusy(false); }
  };
  return (
    <>
      <PageHeader title={all ? 'Attendance' : 'My attendance'} actions={all && <>{can('attendance.correct') && <Button onClick={() => setRules(true)}>Office times and holidays</Button>}<Button busy={busy} onClick={() => void excel()}>Excel</Button></>} />
      <FormError error={error} />
      {all && (today.error ? <ErrorState error={today.error} onRetry={today.reload} /> : today.data && (
        <dl className="mb-6 grid grid-cols-3 gap-3">
          {([['In today', today.data.in, 'text-success'], ['Not in yet', today.data.not_in, 'text-warning'], ['On leave', today.data.on_leave, 'text-ink']] as const).map(([l, n, c]) => <Card key={l}><dt className="text-sm text-muted">{l}</dt><dd className={cx('tabular text-2xl font-bold', c)}>{n}</dd></Card>)}
        </dl>
      ))}
      <div className="mb-4 flex items-center gap-2">
        <Button aria-label="Month before" onClick={() => go(moveMonth(month, -1))}>‹</Button>
        <p className="min-w-28 text-center font-semibold" aria-live="polite">{fmtMonth(month)}</p>
        <Button aria-label="Month after" disabled={month >= istToday().slice(0, 7)} onClick={() => go(moveMonth(month, 1))}>›</Button>
      </div>
      {m.error ? <ErrorState error={m.error} onRetry={m.reload} /> : !m.data ? <Skeleton /> : (
        <>
          {!m.data.rules_set && <p className="mb-4 rounded-card border border-line bg-surface p-3 text-sm text-muted">Office times are not set yet, so only the times are shown and nobody is marked late or absent.</p>}
          {m.data.people.length === 0 ? <EmptyState title="Nobody to show">People who sign in, other than the Admin, appear here.</EmptyState> : all ? <Grid m={m.data} onDay={(person, d) => setDay({ person, day: d })} /> : m.data.people[0] && <Own p={m.data.people[0]} set={m.data.rules_set} />}
          <p className="mt-4 text-xs text-muted">{(['present', 'half_day', 'absent', 'leave', 'holiday', 'weekly_off', 'worked', 'working', 'check_out_missing'] as const).map((s) => `${DAY_STATUS[s].short} ${DAY_STATUS[s].label}`).join(' · ')} · late days have a line below</p>
          {m.data.holidays.length > 0 && <p className="mt-1 text-xs text-muted">Holidays: {m.data.holidays.map((h) => `${fmtDate(h.holiday_date)} ${h.name}`).join(', ')}</p>}
        </>
      )}
      {day && <DayBox {...day} mayCorrect={can('attendance.correct')} onClose={() => setDay(null)} onDone={() => { setDay(null); void m.reload(); void today.reload(); }} />}
      {rules && <RulesBox onClose={() => { setRules(false); void m.reload(); void today.reload(); }} />}
    </>
  );
}

const TOTALS = [['present', 'Present'], ['half_day', 'Half'], ['absent', 'Absent'], ['leave', 'Leave'], ['late', 'Late']] as const;

/** One row a person, one box a day, then the totals. */
function Grid({ m, onDay }: { m: Month; onDay: (p: MonthRow, d: Day) => void }) {
  return (
    <div className="overflow-x-auto rounded-card border border-line bg-surface shadow-card">
      <table className="text-sm">
        <thead className="text-xs text-muted">
          <tr className="border-b border-line"><th scope="col" className="sticky left-0 z-10 min-w-44 bg-surface px-3 py-2 text-left font-medium">Name</th>{m.days.map((d) => <th key={d} scope="col" className={cx('w-11 min-w-11 font-medium md:w-9 md:min-w-9', d === m.today && 'text-primary')}>{Number(d.slice(8))}</th>)}{TOTALS.map(([k, l]) => <th key={k} scope="col" className="px-2 text-right font-medium">{l}</th>)}</tr>
        </thead>
        <tbody>
          {m.people.map((p) => (
            <tr key={p.id} className="border-b border-line last:border-0">
              <th scope="row" className="sticky left-0 z-10 bg-surface px-3 py-2 text-left font-medium"><span className="flex items-center gap-2"><Avatar id={p.id} name={p.full_name} photo={p.has_photo} size={28} /><span>{p.full_name}<span className="block text-xs font-normal text-muted">{p.staff_code}</span></span></span></th>
              {p.days.map((d) => (
                <td key={d.date} className="p-0.5 text-center">
                  {d.date > m.today && !DAY_STATUS[d.status].short ? null : (
                    <button type="button" onClick={() => onDay(p, d)} aria-label={`${p.full_name}, ${fmtDate(d.date)}: ${DAY_STATUS[d.status].label || 'nothing'}${d.late ? ', late' : ''}`} className={cx('h-11 w-10 rounded text-xs font-semibold md:size-8', TONE[d.status], d.late && 'underline decoration-warning decoration-2 underline-offset-2')}>{DAY_STATUS[d.status].short || '·'}</button>
                  )}
                </td>
              ))}
              {TOTALS.map(([k]) => <td key={k} className="tabular px-2 text-right">{p.totals[k] + (k === 'present' ? p.totals.worked : 0)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Own({ p, set }: { p: MonthRow; set: boolean }) {
  const days = p.days.filter((d) => d.status !== 'none').reverse();
  return (
    <>
      {set && <dl className="mb-4 grid grid-cols-3 gap-3 sm:grid-cols-5">{TOTALS.map(([k, l]) => <Card key={k}><dt className="text-sm text-muted">{l}</dt><dd className="tabular text-xl font-bold">{p.totals[k]}</dd></Card>)}</dl>}
      <DataTable
        rows={days} rowKey={(d) => d.date} empty={<EmptyState title="No days in this month yet">Your days appear here after you check in on the first page.</EmptyState>}
        columns={[
          { key: 'date', label: 'Date', render: (d) => `${fmtDate(d.date)}, ${WEEK[new Date(`${d.date}T00:00:00Z`).getUTCDay()]!.slice(0, 3)}` },
          { key: 'in', label: 'In', render: (d) => fmtTime(d.check_in_at) },
          { key: 'out', label: 'Out', render: (d) => fmtTime(d.check_out_at) },
          { key: 'time', label: 'Worked', render: (d) => span(d.minutes) || '—' },
          { key: 'note', label: 'Note', render: (d) => (d.correction ? `Corrected: ${d.correction.reason}` : d.late ? 'Late' : '—') },
          { key: 'status', label: 'Status', render: (d) => <StatusBadge status={DAY_STATUS[d.status].label} tone={d.status === 'present' || d.status === 'worked' ? 'green' : d.status === 'absent' ? 'red' : d.status === 'check_out_missing' || d.status === 'half_day' ? 'amber' : 'grey'} /> },
        ]}
      />
    </>
  );
}

function DayBox({ person, day, mayCorrect, onClose, onDone }: { person: MonthRow; day: Day; mayCorrect: boolean; onClose: () => void; onDone: () => void }) {
  const at = (v: string | null) => (v ? fmtTime(v) : '');
  const [f, setF] = useState({ marked_as: '', check_in: at(day.check_in_at), check_out: at(day.check_out_at), reason: '' });
  const s = useSubmit(() => api('PUT', `/attendance/${person.id}/${day.date}`, { marked_as: f.marked_as || null, check_in: f.check_in || null, check_out: f.check_out || null, reason: f.reason }), onDone);
  const fe = fieldErrors(s.error);
  return (
    <Dialog title={`${person.full_name}, ${fmtDate(day.date)}`} onClose={onClose}>
      <dl className="mb-4 grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
        <dt className="text-muted">Day</dt><dd>{DAY_STATUS[day.status].label || '—'}{day.late && ', late'}</dd>
        <dt className="text-muted">Check in</dt><dd>{day.check_in_at ? <>{fmtTime(day.check_in_at)} · {where(day.check_in_place)}</> : '—'}</dd>
        <dt className="text-muted">Check out</dt><dd>{day.check_out_at ? <>{fmtTime(day.check_out_at)} · {where(day.check_out_place)}</> : '—'}</dd>
        {day.minutes !== null && <><dt className="text-muted">Worked</dt><dd>{span(day.minutes)}</dd></>}
        {day.correction && <><dt className="text-muted">Corrected</dt><dd>{day.correction.reason}{day.correction.by && ` (${day.correction.by})`}</dd></>}
      </dl>
      {mayCorrect && day.date <= istToday() && (
        <form onSubmit={s.submit} className="grid gap-4 border-t border-line pt-4" noValidate>
          <h3>Correct this day</h3>
          <FormError error={s.error} />
          <div className="grid grid-cols-2 gap-4">
            <Field label="Check in" error={fe.check_in}><Input type="time" value={f.check_in} onChange={(e) => setF({ ...f, check_in: e.target.value })} /></Field>
            <Field label="Check out" error={fe.check_out}><Input type="time" value={f.check_out} onChange={(e) => setF({ ...f, check_out: e.target.value })} /></Field>
          </div>
          <Field label="Count the day as" error={fe.marked_as}><Select value={f.marked_as} onChange={(e) => setF({ ...f, marked_as: e.target.value })}><option value="">Worked out from the times</option>{ATTENDANCE_MARKS.map((k) => <option key={k} value={k}>{DAY_STATUS[k].label}</option>)}</Select></Field>
          <Field label="Reason" required error={fe.reason}><Input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
          <div className="flex gap-2"><Button variant="primary" type="submit" busy={s.busy}>Save</Button><Button onClick={onClose}>Cancel</Button></div>
        </form>
      )}
    </Dialog>
  );
}

function RulesBox({ onClose }: { onClose: () => void }) {
  const rules = useLoad(() => api<{ data: Rules }>('GET', '/attendance/rules').then((r) => r.data));
  const [saved, setSaved] = useState(false);
  return (
    <Dialog title="Office times and holidays" onClose={onClose}>
      {rules.error ? <ErrorState error={rules.error} onRetry={rules.reload} /> : !rules.data ? <Skeleton rows={3} /> : <><RulesForm key={JSON.stringify(rules.data.current)} current={rules.data.current} saved={saved} setSaved={setSaved} onDone={() => void rules.reload()} /><Holidays list={rules.data.holidays} onDone={() => void rules.reload()} /></>}
    </Dialog>
  );
}

function RulesForm({ current, saved, setSaved, onDone }: { current: AttendanceRule | null; saved: boolean; setSaved: (v: boolean) => void; onDone: () => void }) {
  const [f, setF] = useState({ office_start: current?.office_start ?? '', late_minutes: String(current?.late_minutes ?? ''), full_day_hours: String(current?.full_day_hours ?? ''), half_day_hours: String(current?.half_day_hours ?? '') });
  const [off, setOff] = useState<number[]>(current?.weekly_off ?? []);
  const s = useSubmit(() => api('PUT', '/attendance/rules', { office_start: f.office_start, late_minutes: numberOf(f.late_minutes), full_day_hours: numberOf(f.full_day_hours), half_day_hours: numberOf(f.half_day_hours), weekly_off: off }), () => { setSaved(true); onDone(); });
  const fe = fieldErrors(s.error);
  const on = (k: keyof typeof f) => (e: { target: { value: string } }) => { setSaved(false); setF({ ...f, [k]: e.target.value }); };
  return (
    <form onSubmit={s.submit} className="grid gap-4" noValidate>
      <FormError error={s.error} />
      <div className="grid grid-cols-2 gap-4">
        <Field label="Office starts at" required error={fe.office_start}><Input type="time" value={f.office_start} onChange={on('office_start')} /></Field>
        <Field label="Minutes allowed late" required error={fe.late_minutes}><Input inputMode="numeric" value={f.late_minutes} onChange={on('late_minutes')} /></Field>
        <Field label="Hours for a full day" required error={fe.full_day_hours}><Input inputMode="decimal" value={f.full_day_hours} onChange={on('full_day_hours')} /></Field>
        <Field label="Hours for a half day" required error={fe.half_day_hours}><Input inputMode="decimal" value={f.half_day_hours} onChange={on('half_day_hours')} /></Field>
      </div>
      <fieldset><legend className="mb-1 text-sm font-medium">Weekly off</legend><div className="flex flex-wrap gap-x-4">{WEEK.map((d, i) => <label key={d} className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" className="size-5 accent-primary" checked={off.includes(i)} onChange={(e) => { setSaved(false); setOff(e.target.checked ? [...off, i] : off.filter((x) => x !== i)); }} />{d}</label>)}</div>{fe.weekly_off && <p role="alert" data-label={fe.weekly_off} data-name="Weekly off" className="text-xs text-danger">{fe.weekly_off}</p>}</fieldset>
      <p className="text-sm text-muted">New times count from today. Days that are over keep the times they had.</p>
      <div className="flex items-center gap-3"><Button variant="primary" type="submit" busy={s.busy}>Save times</Button>{saved && <span role="status" className="text-sm text-success">Saved</span>}</div>
    </form>
  );
}

function Holidays({ list, onDone }: { list: Rules['holidays']; onDone: () => void }) {
  const [f, setF] = useState({ holiday_date: '', name: '' });
  const [gone, setGone] = useState<ApiError | null>(null);
  const s = useSubmit(() => api('POST', '/attendance/holidays', f), () => { setF({ holiday_date: '', name: '' }); onDone(); });
  const fe = fieldErrors(s.error);
  const remove = async (id: string) => { setGone(null); try { await api('DELETE', `/attendance/holidays/${id}`); onDone(); } catch (e) { setGone(e as ApiError); } };
  return (
    <section className="mt-6 border-t border-line pt-4">
      <h3 className="mb-2">Holidays</h3>
      <FormError error={s.error ?? gone} />
      <ul className="mb-3 divide-y divide-line">{list.length === 0 ? <li className="text-sm text-muted">No holidays yet. Add the first one below.</li> : list.map((h) => <li key={h.id} className="flex min-h-11 items-center justify-between gap-3 text-sm"><span>{fmtDate(h.holiday_date)}, {h.name}</span><Button variant="ghost" aria-label={`Remove ${h.name}`} onClick={() => void remove(h.id)}>Remove</Button></li>)}</ul>
      <form onSubmit={s.submit} className="grid items-start gap-3 sm:grid-cols-[1fr_1fr_auto]" noValidate>
        <Field label="Date" error={fe.holiday_date}><Input type="date" value={f.holiday_date} onChange={(e) => setF({ ...f, holiday_date: e.target.value })} /></Field>
        <Field label="Name" error={fe.name}><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Button className="sm:mt-7" type="submit" busy={s.busy}>Add</Button>
      </form>
    </section>
  );
}
