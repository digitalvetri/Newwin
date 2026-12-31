import { typedMoney } from '@newwin/contracts';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { api, ApiError, type List } from '../api';
import { rupees } from '../components/loan-ui';
import { Button, Card, EmptyState, ErrorState, Field, FormError, Input, PageHeader, Select, Skeleton, StatusBadge, useLoad } from '../components/ui';
import { useSession } from '../session';

type OptionSet = 'crm_requested' | 'legacy_form';
type OptionType = 'amount' | 'tenure_weeks';
interface Product {
  id: string;
  code: string;
  name: string;
  loan_type: 'group' | 'individual' | 'business';
  is_active: boolean;
  guarantor_required: boolean | null;
  pan_needed: boolean;
  allocation_must_match_total: boolean;
  default_interest_policy_id: string | null;
  options: Partial<Record<OptionSet, { amount: string[]; tenure_weeks: number[] }>>;
  missing: { field: string; message: string }[];
}
interface Policy { id: string; code: string; version: number; method: string; annual_rate_pct: string; status: string; is_dummy: boolean }

const LISTS: { set: OptionSet; type: OptionType; label: string; hint: string }[] = [
  { set: 'crm_requested', type: 'amount', label: 'Loan amounts', hint: 'What can be chosen in the app' },
  { set: 'legacy_form', type: 'amount', label: 'Amounts on the paper form', hint: 'The boxes printed on the application form' },
  { set: 'crm_requested', type: 'tenure_weeks', label: 'Number of weeks', hint: 'Repayment periods that can be chosen' },
];

const show = (type: OptionType, v: string | number) => (type === 'amount' ? rupees(v).replace(/\.00$/, '') : `${v}`);

/** Decision 0015: admins turn loan products on once the company has approved an interest policy. */
export function ProductsPage() {
  const order = { group: 0, individual: 1, business: 2 } as const;
  const products = useLoad(() => api<List<Product>>('GET', '/products').then((r) => [...r.data].sort((a, b) => order[a.loan_type] - order[b.loan_type])), []);
  const policies = useLoad(() => api<List<Policy>>('GET', '/policies?limit=100').then((r) => r.data.filter((p) => p.status === 'approved')), []);
  if (products.loading || policies.loading) return <Skeleton />;
  if (products.error) return <ErrorState error={products.error} onRetry={products.reload} />;
  if (policies.error) return <ErrorState error={policies.error} onRetry={policies.reload} />;
  const reload = () => products.reload();
  return (
    <>
      <PageHeader
        title="Loan products"
        crumbs={['Settings', 'Loan products']}
        actions={
          <Link to="/approval/policies" className="inline-flex min-h-10 items-center rounded-[var(--radius-control)] border border-border bg-surface px-4 text-sm font-medium hover:bg-surface-muted">
            Interest policies
          </Link>
        }
      >
        Turn a product on once the company has approved its interest rate. Only products that are on can be chosen in Sales.
      </PageHeader>
      {products.data!.length === 0 ? (
        <EmptyState title="No products">The database seed creates the group, individual and business products.</EmptyState>
      ) : (
        <div className="space-y-4">
          {products.data!.map((p) => (
            <ProductCard key={p.id} product={p} policies={policies.data!} onChange={reload} />
          ))}
        </div>
      )}
    </>
  );
}

function ProductCard({ product: p, policies, onChange }: { product: Product; policies: Policy[]; onChange: () => void }) {
  const { can } = useSession();
  const manage = can('product.manage');
  const [policyId, setPolicyId] = useState(p.default_interest_policy_id ?? '');
  const [guarantor, setGuarantor] = useState(p.guarantor_required === true);
  const [pan, setPan] = useState(p.pan_needed);
  const [mustMatch, setMustMatch] = useState(p.allocation_must_match_total);
  const [editing, setEditing] = useState<(typeof LISTS)[number] | null>(null);
  const [busy, setBusy] = useState<'save' | 'toggle' | null>(null);
  const [error, setError] = useState<ApiError | null>(null);

  if (p.loan_type === 'business') {
    return (
      <Card className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-semibold">{p.name}</h2>
            <p className="font-mono text-xs text-muted">{p.code}</p>
          </div>
          <StatusBadge status="Coming later" tone="grey" />
        </div>
      </Card>
    );
  }

  const dirty = policyId !== (p.default_interest_policy_id ?? '') || guarantor !== (p.guarantor_required === true) || pan !== p.pan_needed || mustMatch !== p.allocation_must_match_total;
  const send = async (kind: 'save' | 'toggle', body: object) => {
    setBusy(kind);
    setError(null);
    try {
      await api('PATCH', `/products/${p.id}`, body);
      onChange();
    } catch (e) {
      setError(e as ApiError);
    } finally {
      setBusy(null);
    }
  };
  const choices = { default_interest_policy_id: policyId || null, guarantor_required: guarantor, pan_needed: pan, allocation_must_match_total: mustMatch };
  const save = () => send('save', choices);
  // Turning on also saves the choices on screen, so it is one step. The server still checks everything.
  const toggle = () => send('toggle', p.is_active ? { is_active: false } : { ...choices, is_active: true });
  const chosen = policies.find((x) => x.id === policyId);
  // What is still missing, counting the choices on screen that are not saved yet.
  const missing = p.missing.filter((m) => !(m.field === 'default_interest_policy_id' && chosen));

  return (
    <Card className="p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-semibold">{p.name}</h2>
          <p className="font-mono text-xs text-muted">{p.code}</p>
        </div>
        <StatusBadge status={!p.is_active ? 'Off' : p.missing.length ? 'On, but not ready' : 'On'} tone={!p.is_active ? 'grey' : p.missing.length ? 'amber' : 'green'} />
      </div>

      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <Field label="Interest policy" hint={policies.length === 0 ? 'No approved policy yet. Add and approve one under Interest policies.' : chosen?.is_dummy ? 'DUMMY policy: for testing only, refused in production' : undefined}>
          <Select value={policyId} onChange={(e) => setPolicyId(e.target.value)} disabled={!manage}>
            <option value="">Choose an approved policy</option>
            {policies.map((x) => (
              <option key={x.id} value={x.id}>
                {x.code} v{x.version}: {x.method}, {Number(x.annual_rate_pct)}% a year
              </option>
            ))}
          </Select>
        </Field>
        <fieldset>
          <legend className="mb-1 text-sm font-medium">Guarantor needed</legend>
          <div className="flex min-h-10 items-center gap-4 text-sm">
            <label className="flex items-center gap-2">
              <input type="radio" name={`g-${p.id}`} checked={guarantor} onChange={() => setGuarantor(true)} disabled={!manage} /> Yes
            </label>
            <label className="flex items-center gap-2">
              <input type="radio" name={`g-${p.id}`} checked={!guarantor} onChange={() => setGuarantor(false)} disabled={!manage} /> No
            </label>
          </div>
        </fieldset>
        <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" className="size-5 accent-primary" checked={pan} onChange={(e) => setPan(e.target.checked)} disabled={!manage} />PAN needed for this loan</label>
        {p.loan_type === 'group' && (
          <label className="flex items-center gap-2 text-sm md:col-span-2">
            <input type="checkbox" checked={mustMatch} onChange={(e) => setMustMatch(e.target.checked)} disabled={!manage} />
            Member amounts must add up to the group total
          </label>
        )}
      </div>

      <dl className="mt-4 divide-y divide-border rounded-card border border-border">
        {LISTS.map((l) => {
          const values = (p.options[l.set]?.[l.type] ?? []) as (string | number)[];
          return (
            <div key={`${l.set}-${l.type}`} className="flex flex-wrap items-start justify-between gap-2 p-3">
              <div className="min-w-0 flex-1">
                <dt className="text-sm font-medium">{l.label}</dt>
                <dd className="mt-1 flex flex-wrap gap-1.5 text-sm">
                  {values.length === 0 ? (
                    <span className="text-muted">None yet</span>
                  ) : (
                    values.map((v) => (
                      <span key={String(v)} className="rounded-[var(--radius-control)] bg-surface-muted px-2 py-0.5 tabular-nums">
                        {show(l.type, v)}
                      </span>
                    ))
                  )}
                </dd>
              </div>
              {manage && (
                <Button variant="ghost" onClick={() => setEditing(l)}>
                  Edit
                </Button>
              )}
            </div>
          );
        })}
      </dl>

      {editing && (
        <OptionsEditor
          product={p}
          list={editing}
          initial={((p.options[editing.set]?.[editing.type] ?? []) as (string | number)[]).map((v) => (editing.type === 'amount' ? String(v).replace(/\.00$/, '') : String(v)))}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            onChange();
          }}
        />
      )}

      {missing.length > 0 && (
        <div className="mt-4 rounded-card border border-warning/40 bg-warning/5 p-3 text-sm">
          <p className="font-medium">{p.is_active ? 'No new loan can start until this is done' : 'Needed before it can be turned on'}</p>
          <ul className="mt-1 list-disc pl-5">
            {missing.map((m) => (
              <li key={m.field}>{m.message}</li>
            ))}
          </ul>
        </div>
      )}

      {error && (
        <div className="mt-3">
          <FormError error={error} />
        </div>
      )}

      {manage && (
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          <Button onClick={save} busy={busy === 'save'} disabled={!dirty}>
            Save
          </Button>
          <Button variant={p.is_active ? 'danger' : 'primary'} onClick={toggle} busy={busy === 'toggle'} disabled={p.is_active ? dirty : missing.length > 0}>
            {p.is_active ? 'Turn off' : 'Turn on'}
          </Button>
        </div>
      )}
      {manage && dirty && p.is_active && <p className="mt-2 text-right text-xs text-muted">Save your changes before turning the product off.</p>}
    </Card>
  );
}

function OptionsEditor({ product, list, initial, onClose, onSaved }: { product: Product; list: (typeof LISTS)[number]; initial: string[]; onClose: () => void; onSaved: () => void }) {
  const [values, setValues] = useState<string[]>(initial.length ? initial : ['']);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('PUT', `/products/${product.id}/options`, { option_set: list.set, option_type: list.type, values: values.map((v) => (list.type === 'amount' ? typedMoney(v).replace(/\.00$/, '') : v.trim())).filter(Boolean) });
      onSaved();
    } catch (err) {
      setError(err as ApiError);
    } finally {
      setBusy(false);
    }
  };
  const label = list.type === 'amount' ? 'Amount in rupees' : 'Weeks';
  return (
    <form onSubmit={submit} className="mt-4 rounded-card border border-primary/30 bg-primary-soft/40 p-3">
      <p className="text-sm font-medium">
        {list.label}: {product.name}
      </p>
      <p className="text-xs text-muted">{list.hint}. Removed values are switched off, never deleted.</p>
      <div className="mt-3 grid gap-2 sm:grid-cols-3">
        {values.map((v, i) => (
          <div key={i} className="flex items-center gap-1">
            <Input
              aria-label={`${label} ${i + 1}`}
              inputMode={list.type === 'amount' ? 'decimal' : 'numeric'}
              placeholder={list.type === 'amount' ? '10000' : '10'}
              value={v}
              onChange={(e) => setValues((all) => all.map((x, j) => (j === i ? e.target.value : x)))}
            />
            <Button type="button" variant="ghost" aria-label={`Remove ${label.toLowerCase()} ${i + 1}`} onClick={() => setValues((all) => all.filter((_, j) => j !== i))}>
              ✕
            </Button>
          </div>
        ))}
      </div>
      <div className="mt-3">
        <FormError error={error} />
      </div>
      <div className="mt-3 flex flex-wrap justify-between gap-2">
        <Button type="button" variant="ghost" onClick={() => setValues((all) => [...all, ''])}>
          + Add
        </Button>
        <div className="flex gap-2">
          <Button type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy}>
            Save list
          </Button>
        </div>
      </div>
    </form>
  );
}
