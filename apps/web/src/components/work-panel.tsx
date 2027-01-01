import { counted, payWay } from '@newwin/contracts';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router';
import { useSession } from '../session';
import { Icon } from './icons';
import { rupees } from './loan-ui';
import { Mobile } from './mobile';
import { Avatar, Card, cx, intoRow } from './ui';

type Row = Record<string, string | number | null>;
interface Tab { count: number; rows: Row[] }
export interface Work {
  tabs: Record<'approvals' | 'verification' | 'to_disburse' | 'overdue' | 'not_collected', Tab | null>;
  other: { key: string; count: number }[];
  sales: { today: number; today_amount: string; count: number; amount: string } | null;
  enrolment: (Tab & { today: number }) | null;
  collected: Tab | null;
  /** For the Admin: where the check of last night did not agree with the ledger. */
  differences: { id: string; loan_id: string | null; loan_no: string | null; detail: string; expected: string | null; actual: string | null }[] | null;
}
type Go = (path: string, more?: Record<string, string>) => string;
type Key = keyof Work['tabs'] | 'other';

const TABS: { key: Key; label: string; icon: string; empty: string }[] = [
  { key: 'approvals', label: 'Approvals', icon: 'check', empty: 'No loans waiting for approval' },
  { key: 'verification', label: 'Verification', icon: 'verification', empty: 'Nobody waits for a check' },
  { key: 'to_disburse', label: 'To disburse', icon: 'disbursement', empty: 'Nobody waits for money' },
  { key: 'overdue', label: 'Overdue', icon: 'overdue', empty: 'Nobody is late' },
  { key: 'not_collected', label: 'Not collected', icon: 'calendar', empty: 'Nothing is left to collect today' },
  { key: 'other', label: 'Other work', icon: 'list', empty: 'Nothing else is waiting' },
];
const NEEDED: Record<string, string> = { new: 'Aadhaar', rejected: 'A new Aadhaar check', in_review: 'The Admin to look at the Aadhaar', verified: 'To be registered as a customer' };
const OTHER: Record<string, { label: string; to: string }> = {
  checks_to_review: { label: 'Customer checks to review', to: '/verification/checks' },
  applications_returned: { label: 'Applications sent back to correct', to: '/sales?stage=sent_back' },
  applications_to_submit: { label: 'Applications not submitted yet', to: '/sales' },
  cgt_due: { label: 'CGT to hold today', to: '/sales/groups?stage=cgt_planned' },
  grt_due: { label: 'GRT to hold today', to: '/grt' },
  customers_not_ready: { label: 'Customers not ready for a loan', to: '/customers?ready=no' },
  payments_to_confirm: { label: 'UPI and bank payments to check', to: '/collection?tab=collected' },
  reversals_to_decide: { label: 'Wrong payments to answer', to: '/collection' },
  payouts_to_decide: { label: 'Payout questions to answer', to: '/disbursement' },
  payouts_failed: { label: 'Transfers that failed', to: '/disbursement?tab=problem' },
  savings_to_approve: { label: 'Savings returns to approve', to: '/collection' },
  savings_to_return: { label: 'Savings to give back', to: '/collection' },
  expenses_to_approve: { label: 'Expenses to approve', to: '/expenses' },
};
const waited = (from: string | number | null) => {
  if (typeof from === 'number') return from ? counted(from, 'day') : 'Today';
  const day = (d: Date) => Date.parse(d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }));
  const n = Math.round((day(new Date()) - day(new Date(String(from)))) / 86_400_000);
  return n > 0 ? counted(n, 'day') : 'Today';
};

/** C-03: the work of this person, then what is new and what came in. Nothing here is typed or counted twice. */
export function WorkPanel({ w, link }: { w: Work; link: Go }) {
  const { can } = useSession();
  const have = (k: Key) => (k === 'other' ? w.other.length > 0 : w.tabs[k] !== null);
  const shown = TABS.filter((t) => have(t.key));
  // The tab a role must act on opens first (C-03).
  const first: Key[] = [...(can('approval.decide') ? ['approvals' as const] : []), ...(can('disbursement.prepare') ? ['to_disburse' as const] : []), ...(can('collection.record') ? ['not_collected' as const] : []), 'verification'];
  const [chosen, setChosen] = useState<Key | null>(null);
  const tab = chosen && have(chosen) ? chosen : first.find(have) ?? shown[0]?.key;
  const n = (k: Key) => (k === 'other' ? w.other.reduce((t, x) => t + x.count, 0) : w.tabs[k]!.count);
  // The bell opens the dashboard at this place.
  const { hash, key } = useLocation();
  useEffect(() => { if (hash === '#work') document.getElementById('work')?.scrollIntoView({ block: 'start' }); }, [hash, key]);
  const empty = TABS.find((t) => t.key === tab)?.empty;
  return (
    <div id="work" className="grid scroll-mt-20 grid-cols-[minmax(0,1fr)] gap-4 xl:grid-cols-[repeat(2,minmax(0,1fr))]">
      {!!w.differences?.length && (
        <section role="alert" className="rounded-card border border-danger bg-surface p-4 text-sm xl:col-span-2">
          <h2 className="font-semibold text-danger">The check of last night found a difference</h2>
          <ul className="mt-1 space-y-1">{w.differences.map((d) => <li key={d.id}>{d.detail}{d.expected && d.actual && `: should be ${d.expected}, is ${d.actual}`}. {d.loan_id && <Link className="text-primary underline" to={`/disbursement/loans/${d.loan_id}`}>Open {d.loan_no}</Link>}</li>)}</ul>
        </section>
      )}
      {tab && (
        <Card className="relative overflow-hidden xl:col-span-2">
          {n(tab) === 0 && <div aria-hidden className="nw-card-waves" />}
          <h2 className="nw-title relative mb-3 min-h-8">Work to do</h2>
          <div role="tablist" aria-label="Work to do" className="nw-tabs relative mb-3 overflow-x-auto">
            {shown.map((t) => (
              <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} ref={tab === t.key ? intoRow : undefined} onClick={() => setChosen(t.key)} className="nw-tab">
                <Icon name={t.icon} className="size-5 max-sm:hidden" />{t.label} <span className="tabular">{n(t.key)}</span>
              </button>
            ))}
          </div>
          <div role="tabpanel" aria-label={TABS.find((t) => t.key === tab)!.label}>
            {n(tab) === 0 ? (
              <div className="relative flex items-center gap-5 py-2 md:min-h-32 md:gap-8 md:pl-6">
                <img src="/art-tasks.svg" alt="" width={260} height={210} loading="lazy" className="w-24 shrink-0 md:w-40" />
                <div><p className="text-lg font-semibold text-primary">{empty}</p><p className="text-sm text-ink">Great! You are all caught up for now.</p></div>
              </div>
            ) : tab === 'other' ? <Others list={w.other} link={link} /> : <Lines tab={tab} t={w.tabs[tab]!} link={link} />}
          </div>
        </Card>
      )}
      {(w.sales || w.enrolment) && <NewThisWeek w={w} link={link} />}
      {w.collected && <Collected t={w.collected} link={link} />}
    </div>
  );
}

const OPEN = 'inline-flex min-h-11 items-center rounded-full border border-line bg-surface px-5 text-sm font-semibold shadow-pill hover:border-primary/40 hover:text-primary';
function All({ to, n }: { to: string; n?: number }) {
  return <Link to={to} className="inline-flex min-h-11 items-center gap-2 rounded-full border border-line bg-surface px-5 text-sm font-medium text-primary shadow-pill hover:border-primary/40">View all{n === undefined ? '' : ` (${n})`}<Icon name="right" className="size-4" /></Link>;
}

interface Line { id: string; name: string; sub: ReactNode; amount: string | null; wait: string; need: ReactNode; to: string; late?: boolean }

function Lines({ tab, t, link }: { tab: keyof Work['tabs']; t: Tab; link: Go }) {
  const { can } = useSession();
  const text = (v: unknown) => String(v ?? '');
  const make: Record<typeof tab, { all: string; line: (r: Row) => Line }> = {
    approvals: {
      all: link('/approval'),
      line: (r) => ({ id: text(r.application_id), name: text(r.group_name ?? r.first_borrower), sub: r.group_name ? counted(Number(r.members), 'member') : text(r.product_name), amount: text(r.requested_total), wait: waited(r.waiting_days!), need: 'Approve or reject', to: `/approval/${r.application_id}` }),
    },
    verification: {
      all: link('/verification'),
      line: (r) => ({ id: text(r.id), name: text(r.full_name), sub: text(r.walk_in_code), amount: null, wait: waited(r.created_at!), need: NEEDED[text(r.status)] ?? '', to: `/verification/${r.id}` }),
    },
    to_disburse: {
      all: link('/disbursement'),
      line: (r) => ({ id: text(r.application_id), name: text(r.group_name ?? r.customer), sub: r.group_name ? counted(Number(r.members), 'member') : text(r.customer_code), amount: text(r.amount), wait: waited(r.approved_at!), need: r.waiting ? 'An answer from the Admin' : 'Give the money', to: `/disbursement/applications/${r.application_id}` }),
    },
    overdue: {
      all: link('/collection', { tab: 'overdue' }),
      line: (r) => ({ id: text(r.loan_id), name: text(r.customer), sub: <Mobile n={text(r.primary_mobile)} />, amount: text(r.overdue), wait: `${counted(Number(r.days_late), 'day')} late`, need: 'Must pay', to: link('/collection', { tab: 'overdue', ...(can('followup.write') ? { followup: text(r.loan_id) } : {}) }), late: true }),
    },
    not_collected: {
      all: link('/collection', { tab: 'unpaid' }),
      line: (r) => ({ id: text(r.loan_id), name: text(r.customer), sub: <Mobile n={text(r.primary_mobile)} />, amount: text(r.due_today), wait: `${payWay(Number(r.periods_per_year)) === 'monthly' ? 'Month' : 'Payment'} ${r.instalment_no ?? 1}`, need: 'Has not paid today', to: link('/collection', { tab: 'unpaid', ...(can('collection.record') ? { collect: text(r.loan_id) } : {}) }) }),
    },
  };
  const m = make[tab];
  return (
    <>
      <ul className="divide-y divide-line">
        {t.rows.map(m.line).map((x) => (
          <li key={x.id} className="grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-1 py-2 md:grid-cols-[1.6fr_9rem_8rem_1.4fr_auto]">
            <div className="min-w-0"><span className="block truncate font-medium">{x.name}</span><span className="block text-sm text-muted">{x.sub}</span></div>
            <span className="tabular text-right font-semibold">{x.amount ? rupees(x.amount) : ''}</span>
            <span className={cx('text-sm md:text-right', x.late ? 'font-medium text-danger' : 'text-muted')}>{x.wait}</span>
            <span className="text-sm text-muted max-md:hidden">{x.need}</span>
            <Link to={x.to} aria-label={`Open ${x.name}`} className={cx(OPEN, 'justify-self-end')}>Open</Link>
          </li>
        ))}
      </ul>
      {/* Read after the lines; seen beside the title. */}
      <p className="absolute right-4 top-3 md:right-5 md:top-4"><All to={m.all} n={t.count} /></p>
    </>
  );
}

function Others({ list, link }: { list: Work['other']; link: Go }) {
  return (
    <ul className="divide-y divide-line">
      {list.filter((x) => x.count > 0).map((x) => {
        const [path, q] = OTHER[x.key]!.to.split('?');
        return (
          <li key={x.key} className="grid grid-cols-[1fr_auto_auto] items-center gap-4 py-2">
            <span className="font-medium">{OTHER[x.key]!.label}</span>
            <span className="tabular font-semibold">{x.count}</span>
            <Link to={link(path!, Object.fromEntries(new URLSearchParams(q)))} aria-label={`Open ${OTHER[x.key]!.label}`} className={OPEN}>Open</Link>
          </li>
        );
      })}
    </ul>
  );
}

function NewThisWeek({ w, link }: { w: Work; link: Go }) {
  const { sales, enrolment } = w;
  return (
    <Card>
      <h2 className="nw-title mb-2">New this week</h2>
      <dl className="grid grid-cols-[1fr_auto_auto] items-center gap-x-4 gap-y-1 text-sm">
        <dt /><dd className="text-right text-muted">Today</dd><dd className="text-right text-muted">This week</dd>
        {sales && <><dt><Link className="inline-flex min-h-11 items-center font-medium text-primary hover:underline" to={link('/sales')}>Sales</Link></dt><Two a={counted(sales.today, 'application')} b={rupees(sales.today_amount)} /><Two a={counted(sales.count, 'application')} b={rupees(sales.amount)} /></>}
        {enrolment && <><dt><Link className="inline-flex min-h-11 items-center font-medium text-primary hover:underline" to={link('/customers')}>Enrolment</Link></dt><Two a={counted(enrolment.today, 'customer')} /><Two a={counted(enrolment.count, 'customer')} /></>}
      </dl>
      {enrolment && enrolment.rows.length > 0 && (
        <ul className="mt-2 divide-y divide-line border-t border-line">
          {enrolment.rows.map((r) => (
            <li key={String(r.id)}><Link to={`/customers/${r.id}`} className="flex min-h-11 items-center gap-3 py-1.5 hover:text-primary"><Avatar id={String(r.id)} name={String(r.full_name)} size={32} /><span className="min-w-0 truncate">{r.full_name}</span><span className="ml-auto whitespace-nowrap font-mono text-xs text-muted">{r.customer_code}</span></Link></li>
          ))}
        </ul>
      )}
    </Card>
  );
}
const Two = ({ a, b }: { a: string; b?: string }) => <dd className="text-right"><span className="block">{a}</span>{b && <span className="tabular block font-semibold">{b}</span>}</dd>;

const STATE: Record<string, string> = { pending_confirmation: 'To be checked', reversed: 'Cancelled', rejected: 'Not received' };
const MODE: Record<string, string> = { cash: 'Cash', upi: 'UPI', bank_transfer: 'Bank', other: 'Other' };
function Collected({ t, link }: { t: Tab; link: Go }) {
  return (
    <Card>
      <div className="mb-2 flex items-center justify-between gap-3"><h2 className="nw-title">Collected today</h2>{t.count > 0 && <All to={link('/collection', { tab: 'collected' })} n={t.count} />}</div>
      {t.rows.length === 0 ? <p className="py-3 text-sm text-muted">No payment yet today</p> : (
        <table className="w-full text-sm">
          <thead className="text-left text-muted"><tr><th scope="col" className="py-1 font-normal">Name</th><th scope="col" className="py-1 text-right font-normal">Loan</th><th scope="col" className="py-1 text-right font-normal">Savings</th><th scope="col" className="py-1 pl-3 font-normal">Mode</th></tr></thead>
          <tbody>
            {t.rows.map((r) => (
              <tr key={String(r.payment_id)} className="border-t border-line">
                <td className="min-w-28 py-2 pr-2 [overflow-wrap:anywhere]"><Link to={`/collection/payments/${r.payment_id}`} className="font-medium hover:text-primary">{r.customer}</Link>{STATE[String(r.status)] && <span className="block text-xs text-warning">{STATE[String(r.status)]} · {rupees(String(r.amount))}</span>}</td>
                <td className="tabular py-2 text-right">{rupees(String(r.to_loan))}</td>
                <td className="tabular py-2 text-right">{rupees(String(r.to_savings))}</td>
                <td className="py-2 pl-3">{MODE[String(r.payment_mode)] ?? r.payment_mode}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Card>
  );
}
