import { counted, howLong, isMoneyAboveZero, parseMoney, PAY_WAYS, payments, PRODUCT_TYPES, payWay, typedMoney, type PayWay } from '@newwin/contracts';
import { useEffect, useState } from 'react';
import { BranchPick } from '../components/branch-pick';
import { RepayResult, type Credit, type Repay } from '../components/checks';
import { CheckStatus } from '../components/check-status';
import { Link, useParams, useSearchParams } from 'react-router';
import { api, type List } from '../api';
import { DummyLabel, rupees, useSensitive } from '../components/loan-ui';
import { Button, Card, DataTable, EmptyState, ErrorState, Field, fieldErrors, fmtDate, fmtDateTime, FormError, Input, PageHeader, Select, Skeleton, StatusBadge, useLoad } from '../components/ui';
import { PhotoField } from '../components/photo-field';
import { useSession } from '../session';
import { Directions, Facts, SendBack } from './sales';

// ---------- Queue (§16.1) ----------

interface QueueRow {
  application_id: string; application_no: string; loan_type: string; status: string; requested_total: string; tenure_weeks: number; periods_per_year: number | null; submitted_at: string;
  product_name: string; group_name: string | null; agent_name: string | null; waiting_days: number; members: number; first_borrower: string | null; warnings: string[];
}

export function ApprovalQueuePage() {
  const [params] = useSearchParams();
  const branch = params.get('branch_id') ?? '';
  const q = useLoad(() => api<List<QueueRow>>('GET', `/approvals/queue?limit=100${branch ? `&branch_id=${branch}` : ''}`), [branch]);
  return (
    <>
      <PageHeader title="Loan Approval" crumbs={['Loan Approval']}>Applications with checks done or under review, oldest first.</PageHeader>
      <div className="mb-3"><BranchPick /></div>
      {q.loading ? <Skeleton /> : q.error ? <ErrorState error={q.error} onRetry={q.reload} /> : (
        <DataTable
          rows={q.data?.data ?? []}
          rowKey={(r) => r.application_id}
          empty={<EmptyState title="Nothing waiting">No application is ready for a decision.</EmptyState>}
          columns={[
            { key: 'no', label: 'Application', render: (r) => <Link className="font-mono text-primary underline" to={`/approval/${r.application_id}`}>{r.application_no}</Link> },
            { key: 'who', label: 'Borrowers', render: (r) => <>{r.group_name ?? r.first_borrower} <span className="text-muted">· {r.members}</span></> },
            { key: 'product', label: 'Product', render: (r) => r.product_name },
            { key: 'amount', label: 'Requested', align: 'right', render: (r) => rupees(r.requested_total) },
            { key: 'long', label: 'Paid', render: (r) => howLong(r.tenure_weeks, payWay(r.periods_per_year)) },
            { key: 'agent', label: 'Field Executive', render: (r) => r.agent_name ?? 'None' },
            { key: 'waiting', label: 'Waiting', align: 'right', render: (r) => `${r.waiting_days} d` },
            { key: 'status', label: 'Status', render: (r) => <StatusBadge status={r.status} tone={r.status === 'under_review' ? 'blue' : 'grey'} /> },
            { key: 'warn', label: 'Warnings', render: (r) => (r.warnings.length ? <span className="text-warning">{r.warnings.map((w) => w.replace(/_/g, ' ')).join(', ')}</span> : '—') },
          ]}
        />
      )}
    </>
  );
}

// ---------- Workspace (§16.1 to §16.3) ----------

interface Check { id: string; verification_type: string; status: string; shown: string; method: string | null; is_mock: boolean; valid_until: string | null }
interface Member {
  application_member_id: string; member_application_no: string; requested_amount: string; tenure_weeks: number; purpose: string; sanctioned_amount: string | null; member_status: string; cycle_type: string;
  customer_id: string; customer_code: string; full_name: string; date_of_birth: string; monthly_household_income: string | null; existing_monthly_obligations: string | null; crm_monthly_obligations: string; total_monthly_obligations: string;
  repayment: Repay | null; credit: Credit | null; other_loans: number; closed_loans: number; loan_id: string | null; loan_no: string | null; loan_status: string | null; checks: Check[];
}
interface Cost { application_member_id: string; amount: string; each: string; last: string; interest: string; total: string; processing_charge: string; document_charge: string; effective_annual_rate_pct: string }
interface Workspace {
  id: string; application_no: string; loan_type: string; status: string; requested_total: string; tenure_weeks: number; purpose: string; version: number; waiting_days: number;
  product_name: string; agent_name: string | null; branch_name: string; group_name: string | null; group_code: string | null; decision: string | null; sanctioned_total: string | null; remarks: string | null; decided_by_name: string | null;
  group: GroupVisit | null; members: Member[]; history: { action: string; from_status: string | null; to_status: string | null; reason: string | null; acted_at: string; actor: string }[];
  warnings: { code: string; message: string }[]; terms: { annual_rate_pct: string; way: PayWay; is_dummy: boolean; issue: string | null } | null; loans: Cost[]; tenure_options: number[]; obligation_ratio_limit_pct: number | null; cannot_decide: string | null;
}
interface House { customer_id: string; came: boolean; no_pin_reason: string | null; latitude: string | null; longitude: string | null }
interface GroupVisit {
  id: string; photo_file_id: string | null; before_grt: boolean; formed_on: string; cgt_on: string | null; cgt_name: string | null; cgt_done_at: string | null; grt_on: string | null; grt_done_at: string | null; grt_by: string | null; grt_notes: string | null;
  leader: string | null; center_leader: string | null; houses: House[]; meeting: { place: string | null; latitude: string | null; longitude: string | null; no_pin_reason: string | null };
}
type Decision = { approve: boolean; amount: string; times: number; reason: string };


export function ApprovalWorkspacePage() {
  const { id } = useParams();
  const { can } = useSession();
  const ws = useLoad(() => api<{ data: Workspace }>('GET', `/approvals/${id}`).then((r) => r.data), [id]);
  const [decisions, setDecisions] = useState<Record<string, Decision>>({});
  const [remarks, setRemarks] = useState('');
  const [rejectReason, setRejectReason] = useState('');
  const [result, setResult] = useState<{ loans: { id: string; loan_no: string; sanctioned_amount: string }[] } | null>(null);
  const act = useSensitive();

  if (ws.loading && !ws.data) return <Skeleton />;
  if (ws.error) return <ErrorState error={ws.error} onRetry={ws.reload} />;
  const w = ws.data!;
  // The one that blocks has its own message below.
  const warnings = w.warnings.filter((x) => x.code !== 'own_application');
  const dec = (m: Member): Decision => decisions[m.application_member_id] ?? { approve: true, amount: rupees(m.requested_amount).slice(1), times: m.tenure_weeks, reason: '' };
  const setDec = (m: Member, d: Partial<Decision>) => setDecisions((s) => ({ ...s, [m.application_member_id]: { ...dec(m), ...d } }));
  const way = w.terms?.way ?? 'weekly';
  const fe = fieldErrors(act.error);
  const open = w.status === 'under_review' && can('approval.decide') && !w.cannot_decide;

  const risky = w.members.some((m) => dec(m).approve && m.repayment?.result === 'high');

  const approve = () =>
    act.run(async () => {
      const r = await api<{ data: { loans: { id: string; loan_no: string; sanctioned_amount: string }[] } }>('POST', `/applications/${id}/approve`, {
        members: w.members.map((m) => (dec(m).approve ? { application_member_id: m.application_member_id, decision: 'approved', sanctioned_amount: typedMoney(dec(m).amount), tenure_weeks: dec(m).times } : { application_member_id: m.application_member_id, decision: 'rejected', reason: dec(m).reason })),
        remarks: remarks || null,
        version: w.version,
      });
      setResult(r.data);
      await ws.reload();
    });

  return (
    <>
      <PageHeader title={`Application ${w.application_no}`} crumbs={['Loan Approval', w.application_no]}>
        <StatusBadge status={w.status} tone={w.status === 'approved' ? 'green' : w.status === 'rejected' ? 'red' : 'blue'} /> · {w.product_name} · {w.group_name ? `${w.group_name} (${w.group_code})` : PRODUCT_TYPES[w.loan_type as keyof typeof PRODUCT_TYPES]} · {w.branch_name} · Field Executive {w.agent_name ?? 'none'} · waiting {counted(w.waiting_days, 'day')}
      </PageHeader>
      {warnings.length > 0 && (
        <div role="status" className="mb-4 rounded-card border border-warning/40 bg-warning/5 p-3 text-sm">
          <p className="font-medium text-warning">Warnings (they inform; they do not block)</p>
          <ul className="list-disc pl-5">{warnings.map((x) => <li key={x.code + x.message}>{x.message}</li>)}</ul>
        </div>
      )}
      {result && (
        <div role="status" className="mb-4 rounded-card border border-success/40 bg-success/5 p-3 text-sm">
          <p className="font-medium text-success">Sanctioned. No money has moved; principal stays ₹0.00 until a disbursement succeeds.</p>
          <ul className="mt-1">{result.loans.map((l) => <li key={l.id}><Link className="font-mono text-primary underline" to={`/disbursement/loans/${l.id}`}>{l.loan_no}</Link> {rupees(l.sanctioned_amount)}</li>)}</ul>
        </div>
      )}
      {w.group && <Visit g={w.group} names={Object.fromEntries(w.members.map((m) => [m.customer_id, m.full_name]))} />}
      <Card className="mb-4">
        <h2 className="mb-2 font-semibold">Borrowers</h2>
        <div className="space-y-3">
          {w.members.map((m) => (
            <div key={m.application_member_id} className="rounded-card border border-line p-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="font-medium">{m.full_name} <span className="font-mono text-xs text-muted">{m.customer_code} · {m.member_application_no}</span></p>
                <p className="text-sm">Requested <span className="tabular font-medium">{rupees(m.requested_amount)}</span>, {payments(m.tenure_weeks, way)}, {m.purpose} · {m.cycle_type === 'first' ? 'First cycle' : 'Repeat cycle'}{m.loan_no && <> · <Link className="font-mono text-primary underline" to={`/disbursement/loans/${m.loan_id}`}>{m.loan_no}</Link> <StatusBadge status={m.loan_status!} /></>}</p>
              </div>
              <p className="mt-1 text-sm text-muted">Household income {m.monthly_household_income ? `${rupees(m.monthly_household_income)} a month` : 'not recorded'} · existing obligations {rupees(m.total_monthly_obligations)} a month ({rupees(m.existing_monthly_obligations ?? 0)} told by the borrower, {rupees(m.crm_monthly_obligations)} for loans in this CRM) · other loans in this CRM {m.other_loans} · closed {m.closed_loans}</p>
              <p className="mt-1 flex flex-wrap gap-1 text-sm">
                {m.checks.length === 0 ? <span className="text-muted">No checks</span> : m.checks.map((c) => (
                  <span key={c.id} className="inline-flex items-center gap-1">
                    <span className="uppercase">{c.verification_type.replace(/_/g, ' ')}</span> <CheckStatus shown={c.shown} />
                  </span>
                ))}
              </p>
              <Advice m={m} />
              {open && (
                <div className="mt-2 grid gap-2 md:grid-cols-[8rem_1fr_1fr] md:items-end">
                  <Field label="Decision">
                    <Select value={dec(m).approve ? 'approve' : 'reject'} onChange={(e) => setDec(m, { approve: e.target.value === 'approve' })} aria-label={`Decision for ${m.full_name}`}>
                      <option value="approve">Approve</option>
                      <option value="reject">Reject</option>
                    </Select>
                  </Field>
                  {dec(m).approve ? (<>
                    <Field label="Sanctioned amount (₹)" hint={`Up to ${rupees(m.requested_amount)}`}>
                      <Input inputMode="decimal" value={dec(m).amount} onChange={(e) => setDec(m, { amount: e.target.value })} aria-label={`Sanctioned amount for ${m.full_name}`} />
                    </Field>
                    <Field label="How many times"><Select aria-label={`How many times for ${m.full_name}`} value={String(dec(m).times)} onChange={(e) => setDec(m, { times: Number(e.target.value) })}>{[...new Set([...w.tenure_options, m.tenure_weeks])].sort((x, y) => x - y).map((t) => <option key={t} value={t}>{payments(t, way)}</option>)}</Select></Field>
                  </>                  ) : (
                    <Field label="Reason" required hint="Never type a full Aadhaar number.">
                      <Input value={dec(m).reason} onChange={(e) => setDec(m, { reason: e.target.value })} aria-label={`Reason for rejecting ${m.full_name}`} />
                    </Field>
                  )}
                </div>
              )}
              {!open && m.sanctioned_amount && <p className="mt-1 text-sm">Sanctioned {rupees(m.sanctioned_amount)}</p>}
            </div>
          ))}
        </div>
      </Card>
      {open && (
        <Card className="mb-4">
          <h2 className="mb-2 font-semibold">Terms</h2>
          {!w.terms || w.terms.issue ? <p role="alert" className="text-sm text-danger">This loan has no terms that can be used. {w.terms?.issue ?? 'Open the product and save it'}, under Settings, Loan products.</p> : (
            <>
              <p className="text-sm">{w.product_name}: {w.terms.annual_rate_pct}% a year, flat. Paid {PAY_WAYS[w.terms.way].label.toLowerCase()}. {w.terms.is_dummy && <DummyLabel />}</p>
              <Costs appId={id!} names={Object.fromEntries(w.members.map((m) => [m.application_member_id, m.full_name]))} wanted={w.members.flatMap((m) => { const amount = dec(m).approve ? parseMoney(dec(m).amount) : null; return amount && isMoneyAboveZero(amount) ? [{ application_member_id: m.application_member_id, amount, tenure_weeks: dec(m).times }] : []; })} />
            </>
          )}
          <div className="mt-4">
            <Field label={risky ? 'Why is it approved although the check says High risk?' : 'Remarks (optional)'} required={risky} error={fe.remarks} hint="Never type a full Aadhaar number.">
              <Input value={remarks} onChange={(e) => setRemarks(e.target.value)} />
            </Field>
          </div>
          <FormError error={act.error} />
          {act.prompt}
          <div className="mt-3 flex flex-col gap-2 md:flex-row">
            <Button variant="primary" busy={act.busy} disabled={!w.terms || Boolean(w.terms.issue)} onClick={() => void approve()}>Approve and sanction</Button>
          </div>
          <div className="mt-4 grid gap-2 border-t border-line pt-4 md:grid-cols-[1fr_auto] md:items-end">
            <Field label="Reject the whole application: reason" hint="Never type a full Aadhaar number.">
              <Input value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} />
            </Field>
            <Button variant="danger" busy={act.busy} disabled={!rejectReason.trim()} onClick={() => void act.run(async () => { await api('POST', `/applications/${id}/reject`, { reason: rejectReason, version: w.version }); await ws.reload(); })}>Reject application</Button>
          </div>
        </Card>
      )}
      {w.cannot_decide && <Card className="mb-4"><p className="text-sm text-warning">{w.cannot_decide}.</p></Card>}
      {w.status === 'verification_completed' && can('approval.decide') && !w.cannot_decide && (
        <Card className="mb-4">
          <p className="mb-2 text-sm">Checks are complete. Start the review to decide.</p>
          <FormError error={act.error} />
          <Button variant="primary" busy={act.busy} onClick={() => void act.run(async () => { await api('POST', `/applications/${id}/start-review`, { version: w.version }); await ws.reload(); })}>Start review</Button>
        </Card>
      )}
      {open && <SendBack app={w} onDone={ws.reload} />}
      <Remarks appId={id!} onSaved={ws.reload} />
      <Card>
        <h2 className="mb-2 font-semibold">History</h2>
        <ol className="space-y-1 text-sm">
          {w.history.map((x, i) => (
            <li key={i}><span className="text-muted">{fmtDateTime(x.acted_at)}</span> · {x.actor} · <span className="capitalize">{x.action.replace(/_/g, ' ')}</span>{x.reason ? ` — ${x.reason}` : ''}</li>
          ))}
        </ol>
      </Card>
    </>
  );
}

/** Who trained the group and when, and what could not be pinned (C-23). */
function Visit({ g, names }: { g: GroupVisit; names: Record<string, string> }) {
  const without = g.houses.filter((x) => x.latitude === null && x.no_pin_reason);
  return (
    <Card className="mb-4">
      <h2 className="mb-3">Group</h2>
      <div className="grid gap-5 md:grid-cols-[16rem_1fr]">
        <PhotoField title="Group photo" purpose="Loan approval" fileId={g.photo_file_id} note={g.before_grt ? 'None: before GRT started' : 'No photo yet'} />
        <div className="space-y-4">
          <Facts rows={[
            ['CGT', g.before_grt ? 'Before GRT started' : g.cgt_done_at ? `${fmtDate(g.cgt_on)}, ${g.cgt_name}` : 'Not done'], ['GRT', g.before_grt ? 'Before GRT started' : g.grt_done_at ? `${fmtDate(g.grt_on)}, ${g.grt_by}` : 'Not done'],
            ['Group created date', fmtDate(g.formed_on)], ['Group leader', g.leader ?? 'Not chosen'], ['Center leader', g.center_leader ?? 'Not chosen'], ['Meeting place', g.meeting.latitude ? <>{g.meeting.place} <Directions lat={g.meeting.latitude} lng={g.meeting.longitude!} /></> : g.meeting.place ? `${g.meeting.place}, not pinned${g.meeting.no_pin_reason ? `: ${g.meeting.no_pin_reason}` : ''}` : '—'],
            g.grt_notes && ['Notes', g.grt_notes],
          ]} />
          {without.length > 0 && <div role="status" className="text-sm"><p className="font-medium text-warning">House not pinned</p><ul className="list-disc pl-5">{without.map((x) => <li key={x.customer_id}>{names[x.customer_id]}: {x.no_pin_reason}</li>)}</ul></div>}
        </div>
      </div>
    </Card>
  );
}

/** What each borrower would pay for the amount allowed, worked out by the server. */
function Costs({ appId, wanted, names }: { appId: string; wanted: { application_member_id: string; amount: string; tenure_weeks: number }[]; names: Record<string, string> }) {
  const ask = JSON.stringify({ members: wanted });
  const [now, setNow] = useState(ask);
  useEffect(() => { const t = window.setTimeout(() => setNow(ask), 300); return () => window.clearTimeout(t); }, [ask]);
  const c = useLoad(() => (wanted.length ? api<{ data: Cost[] }>('POST', `/approvals/${appId}/preview`, JSON.parse(now)).then((r) => r.data) : Promise.resolve([])), [now]);
  if (c.error) return <p role="alert" className="mt-3 text-sm text-danger">{c.error.message}</p>;
  if (!c.data?.length) return null;
  return (
    <div className="mt-3">
      <DataTable
        rows={c.data}
        rowKey={(r) => r.application_member_id}
        empty={null}
        columns={[
          { key: 'who', label: 'Borrower', render: (r) => names[r.application_member_id] },
          { key: 'amount', label: 'Loan', align: 'right', render: (r) => rupees(r.amount) },
          { key: 'interest', label: 'Interest', align: 'right', render: (r) => rupees(r.interest) },
          { key: 'each', label: 'Each payment', align: 'right', render: (r) => <>{rupees(r.each)}{r.last !== r.each && <span className="block text-xs text-muted">last {rupees(r.last)}</span>}</> },
          { key: 'total', label: 'Total to pay', align: 'right', render: (r) => rupees(r.total) },
          { key: 'charges', label: 'Charges, paid apart', align: 'right', render: (r) => <>{rupees(r.processing_charge)}<span className="block text-xs text-muted">document {rupees(r.document_charge)}</span></> },
          { key: 'cost', label: 'Yearly cost', align: 'right', render: (r) => `${r.effective_annual_rate_pct}%` },
        ]}
      />
      <p className="mt-2 text-xs text-muted">The due dates are fixed on the day the money is given.</p>
    </div>
  );
}

/** Can they repay, and the credit score. Advice: it never stops the decision (C-05). */
function Advice({ m }: { m: Member }) {
  if (!m.repayment && !m.credit) return null;
  const c = m.credit?.report;
  const page = <Link className="text-primary underline" to={`/customers/${m.customer_id}`}>Open the customer</Link>;
  return (
    <div className="mt-3 grid gap-3 lg:grid-cols-[2fr_1fr]">
      {m.repayment && <RepayResult r={m.repayment} compact />}
      <div className="rounded-card border border-line p-3 text-sm">
        <p className="font-medium">Credit score</p>
        {!c ? <p className="mt-1"><StatusBadge status="Not checked" tone="grey" /></p> : c.restricted ? <p className="mt-1 text-muted">Checked {fmtDate(c.pulled_at)}</p> : <><p className="mt-1 text-2xl font-bold tabular">{c.score ?? 'No history yet'}</p><p className="text-muted">{c.bureau.toUpperCase()}{c.is_mock ? ' (MOCK)' : ''}, {fmtDate(c.pulled_at)}. {counted(c.active_loan_count ?? 0, 'active loan')}, {c.late_loan_count ?? 0} late</p></>}
        <p className="mt-2">{page}</p>
      </div>
    </div>
  );
}

function Remarks({ appId, onSaved }: { appId: string; onSaved: () => Promise<void> }) {
  const [text, setText] = useState('');
  const act = useSensitive();
  return (
    <Card className="mb-4">
      <form onSubmit={(e) => { e.preventDefault(); void act.run(async () => { await api('POST', `/applications/${appId}/remarks`, { text }); setText(''); await onSaved(); }); }} className="grid gap-2 md:grid-cols-[1fr_auto] md:items-end">
        <Field label="Add a remark (changes no status)" error={fieldErrors(act.error).text} hint="Never type a full Aadhaar number.">
          <Input value={text} onChange={(e) => setText(e.target.value)} />
        </Field>
        <Button type="submit" busy={act.busy} disabled={!text.trim()}>Add remark</Button>
      </form>
      <FormError error={act.error} />
    </Card>
  );
}
