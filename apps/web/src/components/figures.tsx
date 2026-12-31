import { Link } from 'react-router';
import { rupees } from './loan-ui';
import { cx } from './ui';

export interface Figures { collection: string; collected: string; savings_collection: string; savings_collected: string; overall: string }

/** One row of five boxes (C-01). The dashboard and Collection use the same names and the same figures. */
export function FiveBoxes({ f, names, to, label }: { f: Figures; names: [string, string, string, string, string]; to: (box: keyof Figures) => string; label: string }) {
  const keys = ['collection', 'collected', 'savings_collection', 'savings_collected', 'overall'] as const;
  return (
    <ul aria-label={label} className="grid grid-cols-2 gap-2 lg:grid-cols-5 lg:gap-3">
      {keys.map((k, i) => (
        <li key={k} className={cx(k === 'overall' && 'col-span-2 lg:col-span-1')}>
          <Link to={to(k)} className={cx('block h-full rounded-card border p-3 shadow-card transition-colors md:p-4', k === 'overall' ? 'border-primary bg-primary text-white hover:bg-primary/90' : 'border-line bg-surface hover:border-primary/50')}>
            <span className={cx('block text-sm', k === 'overall' ? 'text-white/90' : 'text-muted')}>{names[i]}</span>
            <span className="tabular mt-1 block text-xl font-semibold xl:text-2xl">{rupees(f[k])}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
