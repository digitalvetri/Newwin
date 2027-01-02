import { useId } from 'react';
import { cx } from './ui';

/**
 * NEWWIN in the lettering of the company's paper forms (decision 0030). Drawn by hand as outlines, so
 * no font file is needed: the font it resembles may not be put on a website.
 */
const N = 'M5 0H92V4Q79 9 84 20L135 118Q142 128 142 114V30Q142 14 122 4V0H196V4Q179 14 179 30V214H131L65 96Q57 84 57 98V180Q57 198 72 208V214H0V208Q21 198 21 180V30Q21 14 5 4ZM-5 221H74L88 229H-5ZM137 221H179V229H144Z';
const E = 'M10 0H188L194 10L177 48Q168 62 159 46Q149 30 122 30H96Q84 30 84 42V82Q84 93 95 93H106Q121 92 130 72L150 74V140L130 138Q121 122 106 122H95Q84 122 84 133V188Q84 199 96 199H114Q140 198 152 176Q164 154 176 172L198 206V214H10V208Q30 198 30 180V124Q16 122 6 134L-2 129Q4 108 30 104V30Q30 14 10 4ZM18 221H200L206 211L213 216L205 229H18Z';
const W = 'M0 0H82V4Q68 10 73 27L99 104Q104 117 108 104L135 8Q138 0 146 0H168Q176 0 178 8L204 104Q208 117 212 104L235 16Q238 4 233 -6L222 -28Q264 -34 292 -60L301 -55Q290 -22 264 0L226 178Q222 198 246 208V214H156V208Q177 198 172 180L152 116Q147 103 143 116L126 178Q122 198 138 208V214H52V208Q75 198 70 178L26 27Q21 10 0 4ZM57 221H140L153 229H57ZM161 221H248L261 229H161Z';
const I = 'M0 0H86V4Q69 14 69 30V182Q69 198 86 208V214H0V208Q18 198 18 182V30Q18 14 0 4ZM5 221H88L101 229H5Z';
const LETTERS: [string, number][] = [[N, 0], [E, 216], [W, 424], [W, 704], [I, 1002], [N, 1114]];

export function Wordmark({ className }: { className?: string }) {
  const gold = useId();
  return (
    <svg role="img" aria-label="NEWWIN" data-testid="wordmark" viewBox="-6 -62 1318 292" className={cx('block', className)}>
      <defs><linearGradient id={gold} gradientUnits="userSpaceOnUse" x1="0" y1="-60" x2="0" y2="230"><stop offset="0" stopColor="#ffeebf" /><stop offset="0.55" stopColor="#e2b75c" /><stop offset="1" stopColor="#c0913a" /></linearGradient></defs>
      <g fill={`url(#${gold})`}>{LETTERS.map(([d, x]) => <path key={x} d={d} transform={`translate(${x})`} />)}</g>
    </svg>
  );
}
