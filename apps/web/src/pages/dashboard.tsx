import { addMoney, counted } from '@newwin/contracts';
import { useEffect, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Cell, Pie, PieChart, ResponsiveContainer } from 'recharts';
import { api } from '../api';
import { BranchPick } from '../components/branch-pick';
import { FigureBox, FiveBoxes, type Figures, type Tone } from '../components/figures';
import { Icon } from '../components/icons';
import { rupees } from '../components/loan-ui';
import { Button, Card, cx, ErrorState, fmtDate, Skeleton, useLoad } from '../components/ui';
import { tellBell, waitingIn } from '../components/waiting';
import { WorkPanel, type Work } from '../components/work-panel';
import { useSession } from '../session';

type Day = Figures & { date: string };
interface Summary {
  range: { today: string };
  day: Day;
  week: { from: string; to: string; total: Figures; days: Day[] };
  left: { not_collected: { amount: string; people: number }; overdue: { amount: string; people: number }; principal_outstanding: string };
  total_active_customers: number;
  total_active_groups: number;
  total_active_loans: number;
  pending_approvals: number;
  total_active_agents: number;
}
const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const TODAY: [string, string, string, string, string] = ['Today collection', 'Today collected', 'Today savings collection', 'Today savings collected', 'Overall collected today'];
const WEEK: [string, string, string, string, string] = ['Total weekly collection', 'Total weekly collected', 'Total weekly savings collection', 'Total weekly savings collected', 'Total weekly overall collected'];

function greeting(name?: string | null): [string, string] {
  const h = new Date().getHours();
  const time = h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
  const first = (name ?? '').split(' ')[0];
  return [time, first ?? ''];
}

/** One page for everybody: each person sees the figures of the customers they may see, and their own work (C-01, C-03). */
export function DashboardPage() {
  const { session, can } = useSession();
  const [params] = useSearchParams();
  const branch = params.get('branch_id') ?? '';
  const q = branch ? `?branch_id=${branch}` : '';
  const summary = useLoad(() => api<{ data: Summary }>('GET', `/dashboard/summary${q}`).then((r) => r.data), [q]);
  const work = useLoad(() => api<{ data: Work }>('GET', `/dashboard/work${q}`).then((r) => r.data), [q]);
  const s = summary.data;
  const user = session?.user_id;
  // One branch is not all of the work, so only the whole goes to the bell.
  useEffect(() => { if (user && !branch && work.data && !work.loading) tellBell(user, waitingIn(work.data)); }, [user, branch, work.data, work.loading]);
  // The check-in bar above already greets the staff; the Admin has no such bar.
  const greeted = session?.base_role !== 'ADMIN' && can('attendance.check');
  const [time, first] = greeting(session?.full_name);
  const link = (path: string, more: Record<string, string> = {}) => { const x = new URLSearchParams({ ...more, ...(branch ? { branch_id: branch } : {}) }).toString(); return x ? `${path}?${x}` : path; };
  // The Collection page holds today; a week opens as a report. Someone without that page goes to the report too.
  const report = (from: string, to: string) => link('/reports/daily_collection', { from, to });
  const day = (box: keyof Figures) => (can('collection.read') ? link('/collection', { tab: box === 'collection' || box === 'savings_collection' ? 'to_collect' : 'collected' }) : report(s!.range.today, s!.range.today));
  return (
    <>
      <div className={cx('relative mb-5 flex flex-wrap justify-between gap-3', greeted ? 'items-center' : 'items-start lg:min-h-36')}>
        {!greeted && <img src="/art-growth.svg" alt="" width={560} height={260} loading="lazy" className="pointer-events-none absolute -top-3 right-60 hidden w-72 lg:block xl:-top-7 xl:w-[23rem]" />}
        <div className="relative">
          <h1 className={greeted ? 'sr-only' : 'nw-hello'}>{time}{first && <>, <span className="text-primary">{first}</span></>}</h1>
          {s && <p className={cx('flex items-center gap-2 text-base text-ink', !greeted && 'mt-1.5')}><Icon name="calendar" className="size-5" />{fmtDate(s.range.today)}</p>}
          {!greeted && <p className="nw-motto mt-2 hidden text-sm sm:flex">Together for a Brighter Tomorrow</p>}
        </div>
        {session?.sees_all ? <BranchPick /> : (
          <div className="flex gap-2">
            {can('application.write') && <Link to="/sales"><Button>+ New sale</Button></Link>}
            {can('collection.record') && <Link to="/collection"><Button variant="primary">Collect</Button></Link>}
          </div>
        )}
      </div>
      {summary.error ? <ErrorState error={summary.error} onRetry={summary.reload} /> : !s ? <Skeleton rows={4} /> : (
        <div className="mb-6 space-y-5" aria-busy={summary.loading}>
          <Row title="Today"><FiveBoxes f={s.day} label="Today" names={TODAY} to={day} /></Row>
          <Row title="This week" note={`${fmtDate(s.week.from)} to ${fmtDate(s.week.to)}`}><FiveBoxes look="week" f={s.week.total} label="This week" names={WEEK} to={() => report(s.week.from, s.week.to)} /></Row>
          <Row title="What is left">
            <ul aria-label="What is left" className="grid gap-2.5 sm:grid-cols-3 xl:gap-4">
              <Left icon="document" tone="blue" name="Not collected" amount={s.left.not_collected.amount} people={s.left.not_collected.people} to={can('collection.read') ? link('/collection', { tab: 'unpaid' }) : report(s.range.today, s.range.today)} />
              <Left icon="alert" tone="red" name="Overdue accounts" amount={s.left.overdue.amount} people={s.left.overdue.people} to={can('overdue.read') ? link('/collection', { tab: 'overdue' }) : link('/reports/overdue')} late />
              <Left icon="crown" tone="gold" name="Principal outstanding" amount={s.left.principal_outstanding} to={link('/reports/active_loan')} />
            </ul>
          </Row>
        </div>
      )}
      {work.error ? <ErrorState error={work.error} onRetry={work.reload} /> : !work.data ? <Skeleton rows={5} /> : <WorkPanel w={work.data} link={link} />}
      {s && (
        <div className="mt-4 grid grid-cols-[minmax(0,1fr)] gap-4 lg:grid-cols-[1.4fr_1fr_1fr]">
          <Card>
            <div className="mb-3 flex items-baseline justify-between gap-3">
              <h2 className="nw-title">Weekly collection</h2>
              {can('report.run') && <Link to={report(s.week.from, s.week.to)} className="inline-flex min-h-11 items-center text-sm font-medium text-primary hover:underline">Open report</Link>}
            </div>
            <WeekChart week={s.week.days} today={s.range.today} caption="Due and collected each day this week" />
          </Card>
          <Card>
            <h2 className="nw-title mb-3">Today’s progress</h2>
            <CollectionGauge collected={s.day.collected} target={s.day.collection} />
          </Card>
          <section className="nw-card-dark relative overflow-hidden p-5 xl:p-6">
            <div aria-hidden className="nw-kolam" />
            <h2 className="relative text-gold">Operations</h2>
            <dl className="relative mt-3 grid text-sm">
              {([['Active loans', s.total_active_loans], ['Customers with a loan', s.total_active_customers], ['Active groups', s.total_active_groups], ['Waiting for approval', s.pending_approvals], ['Field Executives', s.total_active_agents]] as const).map(([k, v]) => (
                <div key={k} className="flex justify-between gap-3 border-t border-white/10 py-2 first:border-0"><dt className="text-cream">{k}</dt><dd className="tabular font-semibold">{v}</dd></div>
              ))}
            </dl>
          </section>
        </div>
      )}
    </>
  );
}

function Row({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section>
      <h2 className="nw-title mb-2.5">{title}{note && <span className="ml-3 text-base font-normal text-ink">{note}</span>}</h2>
      {children}
    </section>
  );
}

function Left({ name, amount, people, to, late, icon, tone }: { name: string; amount: string; people?: number; to: string; late?: boolean; icon: string; tone: Tone }) {
  return (
    <li>
      <FigureBox to={to} name={name} amount={amount} icon={icon} tone={tone} picture="hill" edge strong={!!late && !!people}>
        {people !== undefined && <span className="mt-0.5 block text-sm leading-tight text-ink">{counted(people, 'borrower')}</span>}
      </FigureBox>
    </li>
  );
}

/**
 * This week, Sunday to Saturday. The pale bar is what was to be collected on the day, the solid
 * one what was collected (less what was taken back). Days to come show the first one only.
 */
function WeekChart({ week, today, caption }: { week: Day[]; today: string; caption: string }) {
  const max = Math.max(1, ...week.flatMap((d) => [Number(d.collection), Number(d.collected)]));
  const total = (k: 'collection' | 'collected') => addMoney(week.map((d) => d[k]));
  const height = (v: string) => (Number(v) > 0 ? `${Math.max((Number(v) / max) * 100, 6)}%` : '2px');
  return (
    <figure className="relative">
      <div className="flex h-48 items-end justify-between gap-2 sm:gap-3" aria-hidden>
        {week.map((d, i) => (
          <div key={d.date} className="flex h-full flex-1 flex-col items-center justify-end gap-2" title={`${fmtDate(d.date)}: due ${rupees(d.collection)}${d.date > today ? '' : `, collected ${rupees(d.collected)}`}`}>
            <div className="relative flex h-full w-full max-w-12 items-end justify-center">
              <div className="hatch absolute bottom-0 w-full rounded-t border border-line" style={{ height: height(d.collection) }} />
              {Number(d.collected) > 0 && <div className="absolute bottom-0 w-full rounded-t bg-linear-to-t from-cherry to-[#b32a4b]" style={{ height: height(d.collected) }} />}
            </div>
            <span className={cx('text-xs', d.date === today ? 'rounded-[var(--radius-control)] bg-primary-soft px-2 font-semibold text-primary' : 'text-muted')}>{DAY[i]}</span>
          </div>
        ))}
      </div>
      <figcaption className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-muted">
        <span className="flex items-center gap-1.5"><span className="size-3 rounded-sm bg-primary" aria-hidden /> Collected {rupees(total('collected'))}</span>
        <span className="flex items-center gap-1.5"><span className="hatch size-3 rounded-sm border border-line" aria-hidden /> Due {rupees(total('collection'))}</span>
      </figcaption>
      {/* A table ignores the 1px width of sr-only, so its wrapper carries it. */}
      <div className="sr-only"><table>
        <caption>{caption}</caption>
        <thead><tr><th scope="col">Day</th><th scope="col">Due</th><th scope="col">Collected</th></tr></thead>
        <tbody>{week.map((d) => <tr key={d.date}><th scope="row">{fmtDate(d.date)}</th><td>{rupees(d.collection)}</td><td>{d.date > today ? 'not yet' : rupees(d.collected)}</td></tr>)}</tbody>
      </table></div>
    </figure>
  );
}

/** Collected against due today, as a half ring. Late money can take it over 100%; the ring stops full. */
function CollectionGauge({ collected: got, target: due }: { collected: string; target: string }) {
  const [collected, target] = [Number(got), Number(due)]; // only for the picture; the words show the exact money
  // With nothing due there is no share to show: 0% would read as "nobody paid" (F-14).
  if (target <= 0) {
    return <p className="flex h-48 items-center justify-center text-center text-lg font-semibold tabular">Nothing due today, {rupees(got)} collected</p>;
  }
  const pct = Math.min(100, (collected / target) * 100);
  const rounded = Math.round((collected / target) * 100);
  const data = [
    { name: 'done', value: pct, fill: 'var(--color-primary)' },
    { name: 'left', value: 100 - pct, fill: 'var(--color-line)' },
  ];
  return (
    <div className="relative h-48">
      <ResponsiveContainer width="100%" height="100%">
        <PieChart>
          <Pie data={data} cx="50%" cy="80%" startAngle={180} endAngle={0} innerRadius="80%" outerRadius="100%" dataKey="value" stroke="none" paddingAngle={1}>
            {data.map((d, i) => <Cell key={i} fill={d.fill} />)}
          </Pie>
        </PieChart>
      </ResponsiveContainer>
      <div className="pointer-events-none absolute inset-x-0 bottom-6 flex flex-col items-center gap-0.5">
        <span className="text-4xl font-bold tabular tracking-tight">{rounded}%</span>
        <span className="text-xs text-muted">{rupees(got)} of {rupees(due)}</span>
      </div>
    </div>
  );
}
