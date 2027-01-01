import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { SolidIcon } from './icons';
import { rupees } from './loan-ui';
import { cx } from './ui';

export interface Figures { collection: string; collected: string; savings_collection: string; savings_collected: string; overall: string }
export type Tone = 'pink' | 'green' | 'purple' | 'gold' | 'blue' | 'red' | 'cherry';
type Look = readonly [icon: string, tone: Tone];

/** The pictures and colours of the five boxes: one set for a day, one for a week. */
const LOOKS: Record<'day' | 'week', readonly [Look, Look, Look, Look]> = {
  day: [['people', 'pink'], ['done', 'green'], ['savings', 'purple'], ['trophy', 'gold']],
  week: [['coins', 'gold'], ['gift', 'purple'], ['savings', 'green'], ['savings', 'blue']],
};

/** Small rising bars in the corner of a box. Only a picture: they stand for no figure. */
const Bars = () => (
  <svg viewBox="0 0 50 40" aria-hidden className="absolute bottom-2.5 right-3 hidden h-9 w-11 text-[var(--t)] @[15.5rem]:block">
    {[7, 13, 20, 29, 39].map((h, i) => <rect key={h} x={i * 10.4} y={40 - h} width="7.6" height={h} rx="1.4" fill="currentColor" opacity={0.28 + i * 0.1} />)}
  </svg>
);
const Hill = () => (
  <svg viewBox="0 0 300 90" preserveAspectRatio="none" aria-hidden className="absolute bottom-0 right-0 h-4/5 w-3/5 text-[var(--t)]">
    <path d="M0 90C90 84 130 46 190 36S270 22 300 0V90z" fill="currentColor" opacity="0.07" /><path d="M60 90C140 84 190 58 230 52S285 40 300 26V90z" fill="currentColor" opacity="0.1" />
  </svg>
);

/** One box with a figure that opens the list behind it. */
export function FigureBox({ to, name, amount, icon, tone, picture, edge, strong, children }: { to: string; name: string; amount: string; icon?: string; tone: Tone; picture: 'bars' | 'hill'; edge?: boolean; strong?: boolean; children?: ReactNode }) {
  const cherry = tone === 'cherry';
  const money = rupees(amount);
  const long = money.length > 11;
  // In a narrow box the figure gets the whole width under the picture, so it is never cut in two.
  return (
    <div className="@container h-full">
      <Link to={to} className={cx('nw-tone nw-lift relative flex h-full min-h-[5.25rem] flex-col justify-center overflow-hidden rounded-card border p-3 shadow-card @[15.5rem]:p-3.5', `nw-tone-${tone}`, edge && 'nw-edge')}>
        {picture === 'hill' ? <Hill /> : !long && <Bars />}
        <span className={cx('relative grid items-center gap-x-2.5 @[15.5rem]:gap-x-3.5', icon ? 'grid-cols-[auto_minmax(0,1fr)]' : 'pl-1')}>
          {icon && <span className="nw-badge size-10 self-center @[15.5rem]:row-span-2 @[15.5rem]:size-14"><SolidIcon name={icon} className="size-5.5 @[15.5rem]:size-8" /></span>}
          <span className={cx('text-sm leading-tight', cherry ? 'text-white' : 'text-ink', icon && '@[15.5rem]:self-end')}>{name}</span>
          <span className={cx(icon && 'col-span-2 @[15.5rem]:col-span-1 @[15.5rem]:col-start-2 @[15.5rem]:self-start')}>
            <span className={cx('tabular mt-1.5 block whitespace-nowrap font-bold tracking-tight @[15.5rem]:mt-0.5', money.length > 15 ? 'text-base @[20rem]:text-xl' : long ? 'text-base @[11rem]:text-lg @[18rem]:text-xl' : cherry ? 'text-xl @[13rem]:text-2xl' : 'text-xl', strong && 'text-danger')}>{money}</span>
            {children}
          </span>
        </span>
      </Link>
    </div>
  );
}

/** One row of five boxes (C-01). The dashboard and Collection use the same names and the same figures. */
export function FiveBoxes({ f, names, to, label, look = 'day' }: { f: Figures; names: [string, string, string, string, string]; to: (box: keyof Figures) => string; label: string; look?: 'day' | 'week' }) {
  const keys = ['collection', 'collected', 'savings_collection', 'savings_collected', 'overall'] as const;
  return (
    <ul aria-label={label} className="grid grid-cols-2 gap-2.5 lg:grid-cols-5 xl:gap-4">
      {keys.map((k, i) => {
        const [icon, tone] = LOOKS[look][i] ?? [undefined, 'cherry' as const];
        return <li key={k} className={cx('min-w-0', k === 'overall' && 'col-span-2 lg:col-span-1')}><FigureBox to={to(k)} name={names[i]!} amount={f[k]} icon={icon} tone={tone} picture={k === 'overall' || look === 'day' ? 'bars' : 'hill'} /></li>;
      })}
    </ul>
  );
}
