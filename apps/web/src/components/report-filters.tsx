import { REPORT_PERIODS, REPORTS, reportWord, type ReportCode, type ReportPeriod } from '@newwin/contracts';
import { api, type List } from '../api';
import { useSession } from '../session';
import { istToday } from './loan-ui';
import { Button, cx, Field, Input, Select, useLoad } from './ui';

const PERIOD_NAMES: Record<ReportPeriod, string> = { today: 'Today', week: 'This week', month: 'This month', last_month: 'Last month' };
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);

/** The dates of a button, India time. A week is Sunday to Saturday. This month goes up to today. */
export function periodDates(p: ReportPeriod, today = istToday()): { from: string; to: string } {
  const at = new Date(`${today}T00:00:00Z`);
  const [y, m] = [at.getUTCFullYear(), at.getUTCMonth()];
  if (p === 'today') return { from: today, to: today };
  if (p === 'month') return { from: `${today.slice(0, 7)}-01`, to: today };
  if (p === 'last_month') return { from: iso(Date.UTC(y, m - 1, 1)), to: iso(Date.UTC(y, m, 0)) };
  const sunday = Date.UTC(y, m, at.getUTCDate() - at.getUTCDay());
  return { from: iso(sunday), to: iso(sunday + 6 * 86_400_000) };
}

interface Named { id: string; name: string }
type Values = Record<string, string>;

/** Only the filters that change this report. A person who sees only their own customers has no choice of branch, center or Field Executive. */
export function ReportFilters({ code, f, set }: { code: ReportCode; f: Values; set: (v: Values) => void }) {
  const { session, can } = useSession();
  const all = session?.sees_all !== false;
  const info = REPORTS[code];
  const has = (k: (typeof info.filters)[number]) => info.filters.includes(k);
  const want = { branch: all && has('branch_id'), center: all && has('center_id'), agent: all && has('agent_id'), group: has('group_id') && can('group.read') };
  const load = <T,>(on: boolean, path: string) => () => (on ? api<List<T>>('GET', path) : Promise.resolve({ data: [], meta: { next_cursor: null } } as List<T>));
  const place = `${f.branch_id ? `&branch_id=${f.branch_id}` : ''}${f.center_id ? `&center_id=${f.center_id}` : ''}`;
  const branches = useLoad(load<Named>(want.branch, '/branches?limit=200'), [want.branch]);
  const centers = useLoad(load<Named>(want.center, `/centers?limit=200${f.branch_id ? `&branch_id=${f.branch_id}` : ''}`), [want.center, f.branch_id]);
  const agents = useLoad(load<{ id: string; full_name: string }>(want.agent, '/agents?limit=200'), [want.agent]);
  const groups = useLoad(load<Named & { group_code: string }>(want.group, `/groups?limit=100${place}`), [want.group, place]);
  const failed = [branches, centers, agents, groups].filter((x) => x.error);
  const pick = (k: string, label: string, none: string, options: [string, string][], hint?: string) => (
    <div className="min-w-0 md:w-44">
      <Field label={label} hint={hint}>
        <Select value={f[k] ?? ''} onChange={(e) => set({ [k]: e.target.value, ...(k === 'branch_id' ? { center_id: '', group_id: '' } : k === 'center_id' ? { group_id: '' } : {}) })}>
          <option value="">{none}</option>
          {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </Select>
      </Field>
    </div>
  );
  // On the 1st, today is also this month: only one button is marked.
  const now = REPORT_PERIODS.find((p) => { const d = periodDates(p); return d.from === f.from && d.to === f.to; });
  return (
    <div role="group" aria-label="Filters" className="mb-4 space-y-3">
      {info.period && (
        <div className="flex flex-wrap items-end gap-2 md:gap-3">
          {REPORT_PERIODS.map((p) => {
            const d = periodDates(p);
            const on = p === now;
            return <Button key={p} aria-pressed={on} onClick={() => set(d)} className={cx('px-4', on && 'border-primary bg-primary-soft text-primary')}>{PERIOD_NAMES[p]}</Button>;
          })}
          <div className="grid w-full grid-cols-2 gap-2 md:flex md:w-auto md:gap-3">
            <Field label="From"><Input type="date" value={f.from ?? ''} max={f.to} onChange={(e) => e.target.value && set({ from: e.target.value })} /></Field>
            <Field label="To"><Input type="date" value={f.to ?? ''} min={f.from} onChange={(e) => e.target.value && set({ to: e.target.value })} /></Field>
          </div>
        </div>
      )}
      <div className="grid grid-cols-2 gap-2 md:flex md:flex-wrap md:items-start md:gap-3">
        {want.branch && pick('branch_id', 'Branch', 'All branches', (branches.data?.data ?? []).map((x) => [x.id, x.name]))}
        {want.center && pick('center_id', 'Center', 'All centers', (centers.data?.data ?? []).map((x) => [x.id, x.name]))}
        {want.group && pick('group_id', 'Group', 'All groups', (groups.data?.data ?? []).map((x) => [x.id, `${x.name} (${x.group_code})`]), groups.data?.meta.next_cursor ? 'The first 100. Choose a center to see its groups.' : undefined)}
        {want.agent && pick('agent_id', 'Field Executive', 'All Field Executives', (agents.data?.data ?? []).map((x) => [x.id, x.full_name]))}
        {has('loan_type') && pick('loan_type', 'Loan type', 'All types', ['group', 'individual', 'business'].map((x) => [x, reportWord(x)]))}
        {has('payment_mode') && pick('payment_mode', 'Paid by', 'All ways', ['cash', 'upi', 'bank_transfer', 'other'].map((x) => [x, x === 'other' ? 'Other' : reportWord(x)]))}
      </div>
      {failed.length > 0 && <p role="alert" className="text-sm text-danger">Some choices could not be loaded. <button type="button" className="min-h-11 underline" onClick={() => failed.forEach((x) => void x.reload())}>Try again</button></p>}
    </div>
  );
}
