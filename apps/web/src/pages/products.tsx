import { counted, parseMoney, PAY_WAYS, PRODUCT_TYPES, payments, wholeRupees, type LoanPreview, type PayWay, type Product, type ProductType } from '@newwin/contracts';
import { useEffect, useState } from 'react';
import { api, type List } from '../api';
import { rupees } from '../components/loan-ui';
import { Button, cx, DataTable, Dialog, EmptyState, ErrorState, Field, fieldErrors, FormError, Input, PageHeader, Skeleton, StatusBadge, useLoad, useSubmit } from '../components/ui';

type Products = List<Product> & { meta: { next_code: string | null } };
const typesOf = Object.keys(PRODUCT_TYPES) as ProductType[];
const waysOf = Object.keys(PAY_WAYS) as PayWay[];

/** NEWWIN_FINAL C-14: a short list, and one form that shows what the loan costs while it is typed. */
export function ProductsPage() {
  const list = useLoad(() => api<Products>('GET', '/products'), []);
  const [open, setOpen] = useState<Product | 'new' | null>(null);
  const [saved, setSaved] = useState('');
  const done = async (words: string) => { setOpen(null); await list.reload(); setSaved(words); };
  if (list.loading && !list.data) return <Skeleton />;
  if (list.error) return <ErrorState error={list.error} onRetry={list.reload} />;
  const { data, meta } = list.data!;
  return (
    <>
      <PageHeader title="Loan products" crumbs={['Settings', 'Loan products']} actions={<Button variant="primary" onClick={() => { setSaved(''); setOpen('new'); }}>+ New product</Button>}>
        The loans that can be chosen in Sales. A change reaches new loans only; running loans stay as they are.
      </PageHeader>
      {saved && <p role="status" className="mb-3 rounded-card bg-success/10 p-3 text-sm text-success">{saved}</p>}
      <DataTable
        rows={data}
        rowKey={(p) => p.id}
        empty={<EmptyState title="No loan products yet" action={<Button variant="primary" onClick={() => setOpen('new')}>+ New product</Button>}>Add the first loan that New Win gives.</EmptyState>}
        columns={[
          { key: 'id', label: 'ID', render: (p) => <span className="whitespace-nowrap font-mono text-xs">{p.code}</span> },
          { key: 'name', label: 'Name', render: (p) => <span className="font-medium">{p.name}</span> },
          { key: 'type', label: 'Type', render: (p) => PRODUCT_TYPES[p.loan_type] },
          { key: 'amount', label: 'Amount', render: (p) => (p.amounts.length ? short(p.amounts) : '—') },
          { key: 'interest', label: 'Interest', render: (p) => (p.annual_rate_pct ? `${p.annual_rate_pct}%` : '—') },
          { key: 'paid', label: 'Paid', render: (p) => (p.way ? PAY_WAYS[p.way].label : '—') },
          { key: 'status', label: 'Status', render: (p) => <Switch p={p} onDone={() => list.reload()} /> },
          { key: 'edit', label: 'Edit', render: (p) => <Button aria-label={`Edit ${p.name}`} onClick={() => { setSaved(''); setOpen(p); }}>Edit</Button> },
        ]}
      />
      {open && <ProductForm product={open === 'new' ? null : open} nextCode={meta.next_code ?? ''} onClose={() => setOpen(null)} onSaved={done} />}
    </>
  );
}

/** The first two amounts and how many more, so a row stays one line. */
const short = (amounts: string[]) => `${amounts.slice(0, 2).map(rupees).join(', ')}${amounts.length > 2 ? ` and ${amounts.length - 2} more` : ''}`;

/** The On/Off switch in the list. Off hides the product from new sales; nothing else changes. */
function Switch({ p, onDone }: { p: Product; onDone: () => Promise<void> }) {
  const s = useSubmit(() => api('PATCH', `/products/${p.id}`, { is_active: !p.is_active }), () => void onDone());
  return (
    <div>
      <button type="button" role="switch" aria-checked={p.is_active} aria-label={`${p.name}: ${p.is_active ? 'on' : 'off'}`} disabled={s.busy} onClick={(e) => void s.submit(e)} className="inline-flex min-h-11 items-center gap-2 text-sm disabled:opacity-60">
        <span aria-hidden className={cx('relative h-6 w-10 rounded-full transition-colors', p.is_active ? 'bg-success' : 'bg-line')}>
          <span className={cx('absolute left-0.5 top-0.5 size-5 rounded-full bg-white shadow transition-transform', p.is_active && 'translate-x-4')} />
        </span>
        {p.is_active ? 'On' : 'Off'}
      </button>
      {p.is_active && !p.ready && <StatusBadge status="Open and save it" tone="amber" />}
      {s.error && <p role="alert" className="max-w-56 text-xs text-danger">{s.error.problem.detail ?? s.error.message}</p>}
    </div>
  );
}

function Pick<T extends string>({ legend, name, options, value, onChange, disabled, hint, error }: { legend: string; name: string; options: { key: T; label: string }[]; value: T | ''; onChange: (v: T) => void; disabled?: boolean; hint?: string; error?: string }) {
  return (
    <fieldset disabled={disabled}>
      <legend className="mb-1 text-sm font-medium">{legend}<span className="text-danger"> *</span></legend>
      <div className="flex flex-wrap gap-2">
        {options.map((o) => (
          <label key={o.key} className={cx('inline-flex min-h-11 cursor-pointer items-center rounded-[var(--radius-control)] border px-4 text-sm has-focus-visible:ring-2 has-focus-visible:ring-primary/30', value === o.key ? 'border-primary bg-primary-soft font-medium text-primary' : 'border-line bg-surface', disabled && 'cursor-not-allowed opacity-60')}>
            <input type="radio" name={name} className="sr-only" checked={value === o.key} onChange={() => onChange(o.key)} />{o.label}
          </label>
        ))}
      </div>
      {hint && !error && <p className="mt-1 text-xs text-muted">{hint}</p>}
      {error && <p role="alert" data-label={error} data-name={legend} className="mt-1 text-xs text-danger">{error}</p>}
    </fieldset>
  );
}

/** Boxes for several numbers, with one more on a press. */
function Many({ legend, box, add, values, onChange, errors, prefix, hint }: { legend: string; box: string; add: string; values: string[]; onChange: (v: string[]) => void; errors: (string | undefined)[]; prefix?: string; hint?: string }) {
  return (
    <fieldset>
      <legend className="mb-1 text-sm font-medium">{legend}<span className="text-danger"> *</span></legend>
      <div className="flex flex-wrap items-start gap-2">
        {values.map((v, i) => (
          <div key={i}>
            <div className="flex items-center rounded-[var(--radius-control)] border border-line bg-surface focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/15">
              {prefix && <span className="pl-3 text-sm text-muted" aria-hidden>{prefix}</span>}
              <input aria-label={values.length > 1 ? `${box} ${i + 1}` : box} aria-invalid={Boolean(errors[i])} inputMode="numeric" value={v} onChange={(e) => onChange(values.map((x, j) => (j === i ? e.target.value : x)))} className="min-h-11 w-28 bg-transparent px-2 text-base tabular outline-none! ring-0! shadow-none! md:text-sm" />
              {values.length > 1 && <button type="button" aria-label={`Remove ${box.toLowerCase()} ${i + 1}`} onClick={() => onChange(values.filter((_, j) => j !== i))} className="grid size-11 place-items-center text-muted hover:text-ink">×</button>}
            </div>
            {errors[i] && <p role="alert" data-label={errors[i]} data-name={values.length > 1 ? `${legend} ${i + 1}` : legend} className="mt-1 max-w-44 text-xs text-danger">{errors[i]}</p>}
          </div>
        ))}
        <Button type="button" variant="ghost" onClick={() => onChange([...values, ''])}>{add}</Button>
      </div>
      {hint && <p className="mt-1 text-xs text-muted">{hint}</p>}
    </fieldset>
  );
}

const plain = (m: string) => m.replace(/\.00$/, '');
const RATE = /^(0|[1-9]\d?)(\.\d{1,2})?$/;

function ProductForm({ product, nextCode, onClose, onSaved }: { product: Product | null; nextCode: string; onClose: () => void; onSaved: (words: string) => Promise<void> }) {
  const [f, setF] = useState({
    code: product?.code ?? nextCode, name: product?.name ?? '', loan_type: (product?.loan_type ?? '') as ProductType | '', amounts: product?.amounts.length ? product.amounts.map(plain) : [''],
    rate: product?.annual_rate_pct ?? '', way: (product?.way ?? '') as PayWay | '', times: product?.times.length ? product.times.map(String) : [''],
    processing: plain(product?.processing_charge ?? '0'), document: plain(product?.document_charge ?? '0'), savings: plain(product?.usual_savings ?? '0'), pan: product?.pan_needed ?? false,
  });
  const set = (d: Partial<typeof f>) => setF((x) => ({ ...x, ...d }));
  const amounts = f.amounts.map(wholeRupees);
  const times = f.times.map((t) => (/^\d{1,3}$/.test(t.trim()) && Number(t) > 0 ? Number(t) : null));
  const charges = { processing_charge: parseMoney(f.processing || '0'), document_charge: parseMoney(f.document || '0') };
  const body = {
    ...(product ? {} : { code: f.code.trim() }), name: f.name, loan_type: f.loan_type, amounts: f.amounts.map((a, i) => amounts[i] ?? a.trim()), times: f.times.map((t, i) => times[i] ?? Number.NaN),
    pan_needed: f.pan, annual_rate_pct: f.rate.trim(), way: f.way, processing_charge: charges.processing_charge ?? f.processing, document_charge: charges.document_charge ?? f.document, usual_savings: parseMoney(f.savings || '0') ?? f.savings,
  };
  const s = useSubmit(() => (product ? api('PUT', `/products/${product.id}`, body) : api('POST', '/products', body)), () => void onSaved(`${f.name.trim()} is saved and on. New loans use it from now.`));
  const fe = fieldErrors(s.error);
  const at = (list: string, n: number) => Array.from({ length: n }, (_, i) => fe[`${list}.${i}`] ?? (i === 0 ? fe[list] : undefined));
  return (
    <Dialog title={product ? `Edit ${product.name}` : 'New product'} onClose={onClose} wide>
      <form className="space-y-4" onSubmit={(e) => void s.submit(e)}>
        <div className="grid gap-4 sm:grid-cols-[10rem_1fr]">
          <Field label="Product ID" required error={fe.code} hint={product ? undefined : 'Given by the app. You can change it now.'}><Input value={f.code} disabled={Boolean(product)} onChange={(e) => set({ code: e.target.value.toUpperCase() })} /></Field>
          <Field label="Product name" required error={fe.name}><Input value={f.name} onChange={(e) => set({ name: e.target.value })} /></Field>
        </div>
        <Pick legend="Product type" name="type" options={typesOf.map((key) => ({ key, label: PRODUCT_TYPES[key] }))} value={f.loan_type} onChange={(loan_type) => set({ loan_type })} disabled={product?.used} hint={product?.used ? 'Loans already use this product, so its type stays.' : undefined} error={fe.loan_type} />
        <Many legend="Amount" box="Amount" add="+ Add another amount" prefix="₹" values={f.amounts} onChange={(v) => set({ amounts: v })} errors={at('amounts', f.amounts.length)} hint={f.loan_type === 'group' ? 'For one member, not the whole group.' : undefined} />
        <div className="grid gap-4 sm:grid-cols-[10rem_1fr]">
          <Field label="Interest" required error={fe.annual_rate_pct} hint="% a year, flat"><Input inputMode="decimal" value={f.rate} onChange={(e) => set({ rate: e.target.value })} /></Field>
          <Pick legend="Paid" name="way" options={waysOf.map((key) => ({ key, label: PAY_WAYS[key].label }))} value={f.way} onChange={(way) => set({ way })} error={fe.way} />
        </div>
        <Many legend="How many times" box="How many times" add="+ Add another" values={f.times} onChange={(v) => set({ times: v })} errors={at('times', f.times.length)} hint="The number of payments." />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Processing charge (₹)" error={fe.processing_charge} hint="Paid by the customer on its own, never cut from the loan"><Input inputMode="decimal" value={f.processing} onChange={(e) => set({ processing: e.target.value })} /></Field>
          <Field label="Document charge (₹)" error={fe.document_charge}><Input inputMode="decimal" value={f.document} onChange={(e) => set({ document: e.target.value })} /></Field>
          <Field label="Usual savings with each payment (₹)" error={fe.usual_savings} hint="Added on top of the payment. Paying less is never late."><Input inputMode="decimal" value={f.savings} onChange={(e) => set({ savings: e.target.value })} /></Field>
        </div>
        <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" className="size-5 accent-primary" checked={f.pan} onChange={(e) => set({ pan: e.target.checked })} />PAN card needed for this loan</label>
        <Costs rate={f.rate.trim()} way={f.way} {...charges} amounts={amounts} times={times} />
        <FormError error={s.error} />
        <div className="flex justify-end gap-2 border-t border-line pt-4">
          <Button type="button" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" busy={s.busy}>Save product</Button>
        </div>
      </form>
    </Dialog>
  );
}

/** What the loan costs, worked out by the server while the Admin types, so a wrong rate is seen at once. */
function Costs({ rate, way, processing_charge, document_charge, amounts, times }: { rate: string; way: PayWay | ''; processing_charge: string | null; document_charge: string | null; amounts: (string | null)[]; times: (number | null)[] }) {
  const loans = amounts.flatMap((amount) => times.flatMap((t) => (amount && t ? [{ amount, times: t }] : [])));
  const ready = RATE.test(rate) && way && processing_charge && document_charge && loans.length > 0;
  const ask = ready ? JSON.stringify({ annual_rate_pct: rate, way, processing_charge, document_charge, loans }) : '';
  const [got, setGot] = useState<{ ask: string; rows: LoanPreview[]; wrong?: string }>({ ask: '', rows: [] });
  useEffect(() => {
    if (!ask) return;
    let old = false;
    const timer = window.setTimeout(() => {
      api<{ data: LoanPreview[] }>('POST', '/products/preview', JSON.parse(ask)).then((r) => !old && setGot({ ask, rows: r.data }), (e: Error) => !old && setGot({ ask, rows: [], wrong: e.message }));
    }, 300);
    return () => { old = true; window.clearTimeout(timer); };
  }, [ask]);
  if (!ask) return <p className="rounded-card bg-bg p-3 text-sm text-muted">Enter an amount, the interest, how it is paid and how many times. What the loan costs shows here.</p>;
  if (got.wrong && got.ask === ask) return <p role="alert" className="rounded-card bg-danger/10 p-3 text-sm text-danger">This loan cannot be worked out: {got.wrong}</p>;
  const one = got.rows.length === 1 ? got.rows[0]! : null;
  return (
    <div aria-live="polite" aria-busy={got.ask !== ask} className={cx('rounded-card border border-primary/30 bg-primary-soft p-3 text-sm', got.ask !== ask && 'opacity-60')}>
      {got.rows.length === 0 ? <p className="text-muted">Working it out…</p> : one ? (
        <p>For {rupees(one.amount)}: interest {rupees(one.interest)}, {payments(one.times, one.way)} of {rupees(one.each)}{one.last !== one.each ? ` (the last ${rupees(one.last)})` : ''}, total <strong>{rupees(one.total)}</strong>. Yearly cost {one.effective_annual_rate_pct}%.</p>
      ) : (
        <div className="max-h-72 overflow-auto">
          <table className="w-full text-left">
            <thead className="text-xs text-muted"><tr>{['Loan', 'Payments', 'Interest', 'Each', 'Last', 'Total', 'Yearly cost'].map((h, i) => <th key={h} scope="col" className={cx('px-2 py-1 font-medium', i > 0 && 'text-right')}>{h}</th>)}</tr></thead>
            <tbody>
              {got.rows.map((r) => (
                <tr key={`${r.amount}-${r.times}`} className="border-t border-line">
                  <td className="px-2 py-1.5 tabular">{rupees(r.amount)}</td>
                  {[String(r.times), rupees(r.interest), rupees(r.each), rupees(r.last), rupees(r.total), `${r.effective_annual_rate_pct}%`].map((v, i) => <td key={i} className="px-2 py-1.5 text-right tabular">{v}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {loans.length > 1 && <p className="mt-1 text-xs text-muted">{counted(loans.length, 'loan')} can be chosen from this product.</p>}
    </div>
  );
}
