import { counted, typedMoney } from '@newwin/contracts';
import { useState } from 'react';
import { RepayResult, type Credit, type Repay } from '../components/checks';
import { CheckStatus } from '../components/check-status';
import { Link, useParams } from 'react-router';
import { afterScan, api, type List } from '../api';
import { addDays, DummyLabel, FilePick, istToday, rupees, useSensitive } from '../components/loan-ui';
import { Button, Card, DataTable, EmptyState, ErrorState, Field, fieldErrors, fmtDate, fmtDateTime, FormError, Input, PageHeader, Select, Skeleton, StatusBadge, useLoad } from '../components/ui';
import { useSession } from '../session';

// ---------- Queue (§16.1) ----------

interface QueueRow {
  application_id: string; application_no: string; loan_type: string; status: string; requested_total: string; tenure_weeks: number; submitted_at: string;
  product_name: string; group_name: string | null; agent_name: string | null; waiting_days: number; members: number; first_borrower: string | null; warnings: string[];
}

export function ApprovalQueuePage() {
  const q = useLoad(() => api<List<QueueRow>>('GET', '/approvals/queue?limit=100'), []);
  return (
    <>
      <PageHeader title="Loan Approval" crumbs={['Loan Approval']}>Applications with checks done or under review, oldest first.</PageHeader>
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
            { key: 'weeks', label: 'Weeks', align: 'right', render: (r) => r.tenure_weeks },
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
  application_member_id: string; member_application_no: string; requested_amount: string; sanctioned_amount: string | null; member_status: string; cycle_type: string;
  customer_id: string; customer_code: string; full_name: string; date_of_birth: string; monthly_household_income: string | null; existing_monthly_obligations: string | null; crm_monthly_obligations: string; total_monthly_obligations: string;
  repayment: Repay | null; credit: Credit | null; other_loans: number; closed_loans: number; loan_id: string | null; loan_no: string | null; loan_status: string | null; checks: Check[];
}
interface Policy { id: string; code: string; version: number; method: string; annual_rate_pct: string; periods_per_year: number; usable: boolean; is_dummy: boolean }
interface Workspace {
  id: string; application_no: string; loan_type: string; status: string; requested_total: string; tenure_weeks: number; purpose: string; version: number; waiting_days: number;
  product_name: string; agent_name: string | null; branch_name: string; group_name: string | null; group_code: string | null; decision: string | null; sanctioned_total: string | null; remarks: string | null; decided_by_name: string | null;
  members: Member[]; history: { action: string; from_status: string | null; to_status: string | null; reason: string | null; acted_at: string; actor: string }[];
  warnings: { code: string; message: string }[]; approved_policies: Policy[]; tenure_options: number[]; obligation_ratio_limit_pct: number | null; cannot_decide: string | null;
}
interface Preview { regular_instalment: string; interest_total: string; total_payable: string; processing_fee: string; amount_received: string; effective_annual_rate_pct: string; effective_rate_method_confirmed: boolean }
type Decision = { approve: boolean; amount: string; reason: string };


export function ApprovalWorkspacePage() {
  const { id } = useParams();
  const { can } = useSession();
  const ws = useLoad(() => api<{ data: Workspace }>('GET', `/approvals/${id}`).then((r) => r.data), [id]);
  const [policyId, setPolicyId] = useState('');
  const [weeks, setWeeks] = useState<number | ''>('');
  const [decisions, setDecisions] = useState<Record<string, Decision>>({});
  const [preview, setPreview] = useState<Preview | null>(null);
  const [remarks, setRemarks] = useState('');
  const [rejectReason, setRejectReason] = useState('');
  const [result, setResult] = useState<{ loans: { id: string; loan_no: string; sanctioned_amount: string }[] } | null>(null);
  const act = useSensitive();

  if (ws.loading && !ws.data) return <Skeleton />;
  if (ws.error) return <ErrorState error={ws.error} onRetry={ws.reload} />;
  const w = ws.data!;
  // The one that blocks has its own message below.
  const warnings = w.warnings.filter((x) => x.code !== 'own_application');
  const dec = (m: Member): Decision => decisions[m.application_member_id] ?? { approve: true, amount: m.requested_amount, reason: '' };
  const setDec = (m: Member, d: Partial<Decision>) => setDecisions((s) => ({ ...s, [m.application_member_id]: { ...dec(m), ...d } }));
  const policy = w.approved_policies.find((p) => p.id === policyId);
  const tenure = weeks === '' ? w.tenure_weeks : weeks;
  const fe = fieldErrors(act.error);
  const open = w.status === 'under_review' && can('approval.decide') && !w.cannot_decide;

  const risky = w.members.some((m) => dec(m).approve && m.repayment?.result === 'high');

  const doPreview = () =>
    act.run(async () => {
      const first = w.members.find((m) => dec(m).approve);
      if (!policyId || !first) return;
      const r = await api<{ data: Preview }>('POST', '/policies/preview', { policy_id: policyId, principal: typedMoney(dec(first).amount), tenure_weeks: tenure, first_due_date: addDays(istToday(), 7) });
      setPreview(r.data);
    });
  const approve = () =>
    act.run(async () => {
      const r = await api<{ data: { loans: { id: string; loan_no: string; sanctioned_amount: string }[] } }>('POST', `/applications/${id}/approve`, {
        interest_policy_id: policyId,
        tenure_weeks: tenure,
        members: w.members.map((m) => (dec(m).approve ? { application_member_id: m.application_member_id, decision: 'approved', sanctioned_amount: typedMoney(dec(m).amount) } : { application_member_id: m.application_member_id, decision: 'rejected', reason: dec(m).reason })),
        remarks: remarks || null,
        version: w.version,
      });
      setResult(r.data);
      await ws.reload();
    });

  return (
    <>
      <PageHeader title={`Application ${w.application_no}`} crumbs={['Loan Approval', w.application_no]}>
        <StatusBadge status={w.status} tone={w.status === 'approved' ? 'green' : w.status === 'rejected' ? 'red' : 'blue'} /> · {w.product_name} · {w.group_name ? `${w.group_name} (${w.group_code})` : 'Individual'} · {w.branch_name} · agent {w.agent_name ?? 'none'} · waiting {counted(w.waiting_days, 'day')}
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
      <Card className="mb-4">
        <h2 className="mb-2 font-semibold">Borrowers</h2>
        <div className="space-y-3">
          {w.members.map((m) => (
            <div key={m.application_member_id} className="rounded-card border border-line p-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="font-medium">{m.full_name} <span className="font-mono text-xs text-muted">{m.customer_code} · {m.member_application_no}</span></p>
                <p className="text-sm">Requested <span className="tabular font-medium">{rupees(m.requested_amount)}</span> · {m.cycle_type === 'first' ? 'First cycle' : 'Repeat cycle'}{m.loan_no && <> · <Link className="font-mono text-primary underline" to={`/disbursement/loans/${m.loan_id}`}>{m.loan_no}</Link> <StatusBadge status={m.loan_status!} /></>}</p>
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
                <div className="mt-2 grid gap-2 md:grid-cols-[auto_1fr_1fr] md:items-end">
                  <Field label="Decision">
                    <Select value={dec(m).approve ? 'approve' : 'reject'} onChange={(e) => setDec(m, { approve: e.target.value === 'approve' })} aria-label={`Decision for ${m.full_name}`}>
                      <option value="approve">Approve</option>
                      <option value="reject">Reject</option>
                    </Select>
                  </Field>
                  {dec(m).approve ? (
                    <Field label="Sanctioned amount (₹)" hint={`Up to ${rupees(m.requested_amount)}`}>
                      <Input inputMode="decimal" value={dec(m).amount} onChange={(e) => setDec(m, { amount: e.target.value })} aria-label={`Sanctioned amount for ${m.full_name}`} />
                    </Field>
                  ) : (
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
          <div className="grid gap-3 md:grid-cols-2">
            <Field label="Interest policy" required error={fe.interest_policy_id} hint={w.approved_policies.length ? undefined : 'No approved policy yet: approve one under Interest policies.'}>
              <Select value={policyId} onChange={(e) => { setPolicyId(e.target.value); setPreview(null); }}>
                <option value="">Choose…</option>
                {w.approved_policies.map((p) => <option key={p.id} value={p.id} disabled={!p.usable}>{p.code} v{p.version} · {p.method} {Number(p.annual_rate_pct)}%{p.is_dummy ? ' · DUMMY' : ''}{p.usable ? '' : ' · not yet effective'}</option>)}
              </Select>
            </Field>
            <Field label="Duration (weeks)" required error={fe.tenure_weeks}>
              <Select value={String(tenure)} onChange={(e) => { setWeeks(Number(e.target.value)); setPreview(null); }}>
                {w.tenure_options.map((t) => <option key={t} value={t}>{t}</option>)}
              </Select>
            </Field>
          </div>
          {policy?.is_dummy && <p className="mt-2"><DummyLabel /></p>}
          <div className="mt-3 flex flex-wrap gap-2">
            <Button onClick={() => void doPreview()} busy={act.busy} disabled={!policyId}>Preview terms</Button>
          </div>
          {preview && (
            <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1 text-sm md:grid-cols-3">
              <dt className="text-muted">Weekly instalment</dt><dd className="tabular">{rupees(preview.regular_instalment)}</dd>
              <dt className="text-muted">Total interest</dt><dd className="tabular">{rupees(preview.interest_total)}</dd>
              <dt className="text-muted">Total payable</dt><dd className="tabular">{rupees(preview.total_payable)}</dd>
              <dt className="text-muted">Processing fee</dt><dd className="tabular">{rupees(preview.processing_fee)}</dd>
              <dt className="text-muted">Effective annual rate</dt><dd className="tabular">{preview.effective_annual_rate_pct}% {!preview.effective_rate_method_confirmed && <span className="text-xs text-warning">(method unconfirmed)</span>}</dd>
            </dl>
          )}
          <p className="mt-2 text-xs text-muted">Preview uses the first approved borrower’s amount and a first due date one week from today. The schedule is built when the money is paid.</p>
          <div className="mt-4">
            <Field label={risky ? 'Why is it approved although the check says High risk?' : 'Remarks (optional)'} required={risky} error={fe.remarks} hint="Never type a full Aadhaar number.">
              <Input value={remarks} onChange={(e) => setRemarks(e.target.value)} />
            </Field>
          </div>
          <FormError error={act.error} />
          {act.prompt}
          <div className="mt-3 flex flex-col gap-2 md:flex-row">
            <Button variant="primary" busy={act.busy} disabled={!policyId} onClick={() => void approve()}>Approve and sanction</Button>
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
        <Field label="Add a remark (changes no status)" hint="Never type a full Aadhaar number.">
          <Input value={text} onChange={(e) => setText(e.target.value)} />
        </Field>
        <Button type="submit" busy={act.busy} disabled={!text.trim()}>Add remark</Button>
      </form>
      <FormError error={act.error} />
    </Card>
  );
}

// ---------- Interest policies (§18.2, §27.15) ----------

interface PolicyRow { id: string; code: string; version: number; method: string; annual_rate_pct: string; periods_per_year: number; processing_fee_type: string; processing_fee_value: string; processing_fee_collection: string | null; rounding_unit: string; rounding_mode: string; holiday_rule: string; status: string; effective_from: string | null; is_dummy: boolean; created_at: string }

const EMPTY = { code: '', method: 'flat', annual_rate_pct: '', periods_per_year: '52', processing_fee_type: 'none', processing_fee_value: '', processing_fee_collection: 'deducted', allocation_order: 'penalty,fee,interest,principal', rounding_unit: '1.00', rounding_mode: 'half_up', holiday_rule: 'no_shift' };

export function PoliciesPage() {
  const list = useLoad(() => api<List<PolicyRow>>('GET', '/policies?limit=100'), []);
  const [form, setForm] = useState(EMPTY);
  const [approving, setApproving] = useState<PolicyRow | null>(null);
  const create = useSensitive();
  const fe = fieldErrors(create.error);
  const set = (k: keyof typeof EMPTY) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  return (
    <>
      <PageHeader title="Interest policies" crumbs={['Loan Approval', 'Interest policies']}>
        A policy is drafted, then approved with one click and a password check; attaching the signed decision is optional. An approved policy is never edited: draft a new version. Production refuses DUMMY policies.
      </PageHeader>
      {list.loading ? <Skeleton /> : list.error ? <ErrorState error={list.error} onRetry={list.reload} /> : (
        <DataTable
          rows={list.data?.data ?? []}
          rowKey={(r) => r.id}
          empty={<EmptyState title="No policies">Draft the first one below.</EmptyState>}
          columns={[
            { key: 'code', label: 'Policy', render: (r) => <>{r.code} v{r.version} {r.is_dummy && <DummyLabel>DUMMY</DummyLabel>}</> },
            { key: 'method', label: 'Method', render: (r) => <span className="capitalize">{r.method}</span> },
            { key: 'rate', label: 'Rate a year', align: 'right', render: (r) => `${Number(r.annual_rate_pct)}%` },
            { key: 'periods', label: 'Periods', align: 'right', render: (r) => r.periods_per_year },
            { key: 'fee', label: 'Fee', render: (r) => (r.processing_fee_type === 'none' ? 'None' : `${r.processing_fee_type === 'percent' ? `${Number(r.processing_fee_value)}%` : rupees(r.processing_fee_value)} (${r.processing_fee_collection?.replace('_', ' ')})`) },
            { key: 'round', label: 'Rounding', render: (r) => `${rupees(r.rounding_unit)} ${r.rounding_mode.replace('_', ' ')}` },
            { key: 'status', label: 'Status', render: (r) => <><StatusBadge status={r.status} tone={r.status === 'approved' ? 'green' : r.status === 'draft' ? 'blue' : 'grey'} />{r.effective_from && <span className="text-xs text-muted"> from {r.effective_from}</span>}</> },
            { key: 'edit', label: '', render: (r) => <Button variant="ghost" onClick={() => { setForm({ code: r.code, method: r.method, annual_rate_pct: String(r.annual_rate_pct), periods_per_year: String(r.periods_per_year), processing_fee_type: r.processing_fee_type, processing_fee_value: String(r.processing_fee_value ?? ''), processing_fee_collection: r.processing_fee_collection ?? 'deducted', allocation_order: EMPTY.allocation_order, rounding_unit: String(r.rounding_unit), rounding_mode: r.rounding_mode, holiday_rule: r.holiday_rule }); window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' }); }}>Edit as new draft</Button> },
            { key: 'act', label: '', render: (r) => (r.status === 'draft' ? <Button onClick={() => setApproving(r)}>Approve…</Button> : null) },
          ]}
        />
      )}
      {approving && <ApprovePolicy policy={approving} onDone={async () => { setApproving(null); await list.reload(); }} onCancel={() => setApproving(null)} />}
      <Card className="mt-6">
        <h2 className="mb-2 font-semibold">Draft a policy</h2>
        <p className="mb-3 text-sm text-muted">Every field is required. Penalty and early-closure rules stay unset until the company decides them.</p>
        <form
          className="grid gap-3 md:grid-cols-3"
          onSubmit={(e) => {
            e.preventDefault();
            void create.run(async () => {
              await api('POST', '/policies', {
                code: form.code,
                method: form.method,
                annual_rate_pct: form.annual_rate_pct,
                periods_per_year: Number(form.periods_per_year),
                processing_fee_type: form.processing_fee_type,
                processing_fee_value: form.processing_fee_type === 'none' ? null : form.processing_fee_value,
                processing_fee_collection: form.processing_fee_type === 'none' ? null : form.processing_fee_collection,
                allocation_order: form.allocation_order.split(',').map((s) => s.trim()),
                rounding_unit: typedMoney(form.rounding_unit),
                rounding_mode: form.rounding_mode,
                holiday_rule: form.holiday_rule,
              });
              setForm(EMPTY);
              await list.reload();
            });
          }}
        >
          <Field label="Code" required error={fe.code} hint="A new version is made when the code exists"><Input value={form.code} onChange={set('code')} /></Field>
          <Field label="Method" required error={fe.method}><Select value={form.method} onChange={set('method')}><option value="flat">Flat</option><option value="reducing">Reducing balance</option></Select></Field>
          <Field label="Rate a year (%)" required error={fe.annual_rate_pct}><Input inputMode="decimal" value={form.annual_rate_pct} onChange={set('annual_rate_pct')} /></Field>
          <Field label="Periods a year" required error={fe.periods_per_year}><Input inputMode="numeric" value={form.periods_per_year} onChange={set('periods_per_year')} /></Field>
          <Field label="Processing fee" required error={fe.processing_fee_type}><Select value={form.processing_fee_type} onChange={set('processing_fee_type')}><option value="none">None</option><option value="fixed">Fixed (₹)</option><option value="percent">Percent</option></Select></Field>
          {form.processing_fee_type !== 'none' && (
            <>
              <Field label="Fee value" required error={fe.processing_fee_value}><Input inputMode="decimal" value={form.processing_fee_value} onChange={set('processing_fee_value')} /></Field>
              <Field label="Fee collected" required error={fe.processing_fee_collection}><Select value={form.processing_fee_collection} onChange={set('processing_fee_collection')}><option value="deducted">Deducted from the disbursement</option><option value="paid_separately">Paid separately</option></Select></Field>
            </>
          )}
          <Field label="Allocation order" required error={fe.allocation_order} hint="Comma-separated: penalty, fee, interest, principal"><Input value={form.allocation_order} onChange={set('allocation_order')} /></Field>
          <Field label="Instalment rounding unit (₹)" required error={fe.rounding_unit}><Input inputMode="decimal" value={form.rounding_unit} onChange={set('rounding_unit')} /></Field>
          <Field label="Rounding mode" required error={fe.rounding_mode}><Select value={form.rounding_mode} onChange={set('rounding_mode')}><option value="half_up">Half up</option><option value="up">Up</option><option value="down">Down</option></Select></Field>
          <Field label="Holiday rule" required error={fe.holiday_rule}><Select value={form.holiday_rule} onChange={set('holiday_rule')}><option value="no_shift">Keep the date</option><option value="next_working_day">Next working day</option><option value="previous_working_day">Previous working day</option></Select></Field>
          <div className="md:col-span-3"><FormError error={create.error} /><Button type="submit" variant="primary" busy={create.busy}>Save draft</Button></div>
        </form>
      </Card>
    </>
  );
}

function ApprovePolicy({ policy, onDone, onCancel }: { policy: PolicyRow; onDone: () => Promise<void>; onCancel: () => void }) {
  const [fileId, setFileId] = useState<string | null>(null);
  const [from, setFrom] = useState(istToday());
  const act = useSensitive();
  const fee =
    policy.processing_fee_type === 'none'
      ? 'None'
      : `${policy.processing_fee_type === 'fixed' ? `₹${policy.processing_fee_value}` : `${policy.processing_fee_value}%`}, ${policy.processing_fee_collection === 'paid_separately' ? 'paid separately' : 'deducted from the loan'}`;
  return (
    <Card className="mt-4">
      <h2 className="mb-2 font-semibold">Approve {policy.code} v{policy.version}?</h2>
      {policy.is_dummy && <p className="mb-2 text-sm"><DummyLabel /> Testing only: production refuses to approve a DUMMY policy.</p>}
      <dl className="mb-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-muted">Method</dt><dd>{policy.method === 'flat' ? 'Flat' : 'Reducing balance'}, {Number(policy.annual_rate_pct)}% a year, {policy.periods_per_year} payments a year</dd>
        <dt className="text-muted">Processing fee</dt><dd>{fee}</dd>
      </dl>
      <div className="grid gap-3 md:grid-cols-2">
        <Field label="Starts from" required><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <FilePick optional label="Signed decision (optional)" classification="financial" accept="application/pdf,image/jpeg,image/png" onUploaded={(id) => setFileId(id)} />
      </div>
      <p className="mt-2 text-xs text-muted">Loans already approved keep their old terms. You may be asked for your password.</p>
      <FormError error={act.error} />
      {act.prompt}
      <div className="mt-3 flex gap-2">
        <Button variant="primary" busy={act.busy} onClick={() => void act.run(async () => { await afterScan(() => api('POST', `/policies/${policy.id}/approve`, { effective_from: from, ...(fileId ? { approval_document_file_id: fileId } : {}) })); await onDone(); })}>Approve</Button>
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </Card>
  );
}
