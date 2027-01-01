import { rupees, type ReportChart as Chart } from '@newwin/contracts';
import { Bar, BarChart, CartesianGrid, Tooltip, XAxis, YAxis, ResponsiveContainer } from 'recharts';
import { Card } from './ui';

const COLOURS = ['var(--color-chart-1)', 'var(--color-chart-2)'];
/** 1.2 L, 45 K: only for the scale beside the bars; the exact amount is in the box that opens. */
const short = (n: number) => (Math.abs(n) >= 1e7 ? `${+(n / 1e7).toFixed(1)} Cr` : Math.abs(n) >= 1e5 ? `${+(n / 1e5).toFixed(1)} L` : Math.abs(n) >= 1000 ? `${+(n / 1000).toFixed(1)} K` : String(n));

/** One chart above the table. The numbers become drawing lengths here only; what is written comes from the server's text. */
export function ReportChart({ chart }: { chart: Chart }) {
  const show = (v: string | number) => (chart.type === 'money' ? rupees(v) : String(v));
  const data = chart.points.map((p) => ({ label: p.label, words: p.values, ...Object.fromEntries(p.values.map((v, i) => [`s${i}`, Number(v)])) }));
  // Long names need a line each: the bars then lie down.
  const lying = chart.points.some((p) => p.label.length > 9);
  const height = lying ? Math.max(120, data.length * (chart.series.length > 1 ? 44 : 34) + 40) : 230;
  const tick = { fontSize: 12 };
  const scale = { tick, tickFormatter: short, axisLine: false, tickLine: false, allowDecimals: false };
  return (
    <Card className="mb-4">
      <h2 className="mb-3 text-base font-semibold">{chart.title}</h2>
      {chart.series.length > 1 && (
        <p className="mb-2 flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted">
          {chart.series.map((s, i) => <span key={s} className="flex items-center gap-1.5"><span aria-hidden className="size-3 rounded-sm" style={{ background: COLOURS[i] }} />{s}</span>)}
        </p>
      )}
      <div role="img" aria-label={`${chart.title}: ${chart.points.map((p) => `${p.label} ${p.values.map(show).join(' and ')}`).join(', ')}`} className="min-w-0 overflow-hidden" style={{ height }}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} layout={lying ? 'vertical' : 'horizontal'} margin={{ top: 4, right: 12, bottom: 0, left: 0 }} barGap={2} accessibilityLayer={false}>
            <CartesianGrid vertical={lying} horizontal={!lying} />
            {lying ? <XAxis type="number" {...scale} /> : <XAxis dataKey="label" tick={tick} axisLine={false} tickLine={false} minTickGap={8} />}
            {lying ? <YAxis type="category" dataKey="label" tick={tick} width={118} axisLine={false} tickLine={false} interval={0} /> : <YAxis width={48} {...scale} />}
            <Tooltip
              cursor={{ fill: 'var(--color-primary-soft)' }}
              content={({ active, payload }) => {
                const p = payload?.[0]?.payload as (typeof data)[number] | undefined;
                if (!active || !p) return null;
                return (
                  <div className="rounded-card border border-line bg-surface p-3 text-sm shadow-card">
                    <p className="font-semibold">{p.label}</p>
                    {chart.series.map((s, i) => <p key={s}>{chart.series.length > 1 ? `${s}: ` : ''}<span className="tabular">{show(p.words[i]!)}</span></p>)}
                  </div>
                );
              }}
            />
            {chart.series.map((s, i) => <Bar key={s} dataKey={`s${i}`} fill={COLOURS[i]} maxBarSize={lying ? 16 : 36} radius={lying ? [0, 4, 4, 0] : [4, 4, 0, 0]} isAnimationActive={false} />)}
          </BarChart>
        </ResponsiveContainer>
      </div>
    </Card>
  );
}
