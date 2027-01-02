import { useLayoutEffect, useRef } from 'react';
import { TREE_BODY, TREE_LEAVES } from './logo-shapes';

/*
 * The logo, in a soft wind (C-32). The woman stands still; her arms and the crown sway slowly, and
 * each hand-shaped leaf follows a little later and a little more. Now and then a stronger breeze
 * passes from left to right and carries a few leaves away. Only transforms change (and the fading
 * of a leaf that left). requestAnimationFrame stops by itself while the tab is hidden.
 */
const SWAY = 7; // seconds for one full sway
const BREEZE = 17; // seconds from one breeze to the next
const PASS = 4.5; // seconds a breeze takes at one place
const FLOAT = 5; // seconds a leaf floats

/** Her arms are part of the body drawing, so the drawing is cut at the shoulders. */
const LEFT_ARM = '100,150 212,150 212,232 206,246 196,250 100,250';
const RIGHT_ARM = '312,150 420,150 420,320 266,320 274,262 279,257 289,245 296,225';
const BODY = `0,0 512,0 512,150 420,150 312,150 296,225 289,245 279,257 274,262 266,320 512,320 512,512 0,512 0,250 196,250 206,246 212,232 212,150 0,150`;

/** The parts of the crown that move together, each round the place where its branch begins. */
const BOUGHS = [
  { x: 210, y: 244, holds: (x: number, y: number) => x < 160 && y >= 130 },
  { x: 230, y: 230, holds: (x: number, y: number) => x < 215 && y < 130 },
  { x: 256, y: 230, holds: (x: number) => x < 300 },
  { x: 276, y: 240, holds: (x: number, y: number) => y < 130 && x >= 300 },
  { x: 280, y: 260, holds: () => true },
] as const;
const leaves = TREE_LEAVES.map(([d, x, y], i) => ({ d, x, y, i, bough: BOUGHS.findIndex((b) => b.holds(x, y)) }));
/** Leaves near the right edge, which the breeze takes along. */
const LOOSE = leaves.filter((l) => l.x > 400 && l.y > 80 && l.y < 230);

const wave = (t: number, x: number) => Math.sin((2 * Math.PI * t) / SWAY - (x / 512) * 1.4);
/** 0 to 1 while the breeze is at x; it reaches the right side about a second after the left. */
const breeze = (t: number, x: number) => {
  const p = (((t - (x / 512) * 1.2) % BREEZE) + BREEZE) % BREEZE;
  const start = BREEZE - 8;
  return p > start && p < start + PASS ? Math.sin((Math.PI * (p - start)) / PASS) ** 2 : 0;
};

export default function SwayTree({ className }: { className?: string }) {
  const box = useRef<SVGSVGElement>(null);
  // Before the first picture is shown, so the tree appears in its lean and does not jump into it.
  useLayoutEffect(() => {
    const svg = box.current!;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)');
    const boughs = [...svg.querySelectorAll<SVGGElement>('[data-bough]')];
    const arms = [...svg.querySelectorAll<SVGGElement>('[data-arm]')];
    const hands = [...svg.querySelectorAll<SVGPathElement>('[data-leaf]')].map((el) => ({ el, l: leaves[Number(el.dataset.leaf)]! }));
    const away = [...svg.querySelectorAll<SVGPathElement>('[data-away]')];
    let frame = 0;
    let t = 0;
    let last = 0;
    const draw = (now: number) => {
      // After the tab was hidden the sway goes on from where it stopped.
      t += last ? Math.max(0, Math.min((now - last) / 1000, 0.05)) : 0;
      last = now;
      const lean = (x: number) => wave(t, x) * 1.1 + breeze(t, x) * 2.2;
      boughs.forEach((g, i) => { const b = BOUGHS[i]!; g.setAttribute('transform', `rotate(${lean(i * 110 + 40).toFixed(3)} ${b.x} ${b.y})`); });
      arms.forEach((g, i) => { const b = i ? BOUGHS[4] : BOUGHS[0]; g.setAttribute('transform', `rotate(${(lean(i ? 480 : 40) * 0.8).toFixed(3)} ${b.x} ${b.y})`); });
      for (const { el, l } of hands) {
        const later = t - 0.7;
        const own = Math.sin((4 * Math.PI * later) / SWAY + l.i * 1.7) * 1.1;
        el.setAttribute('transform', `rotate(${(wave(later, l.x) * 3.2 + own + breeze(later, l.x) * 7).toFixed(3)} ${l.x} ${l.y})`);
      }
      away.forEach((el, i) => {
        // Each breeze takes other leaves, a little after one another; every third time one leaf less.
        const p = t - (BREEZE - 5.4 + i * 0.8);
        const turn = Math.floor(p / BREEZE);
        const k = (p - turn * BREEZE) / FLOAT;
        if (p < 0 || k > 1 || (i === 2 && turn % 3 === 2)) { el.setAttribute('opacity', '0'); return; }
        const l = LOOSE[(turn * 5 + i * 3) % LOOSE.length]!;
        if (el.dataset.now !== String(l.i)) { el.dataset.now = String(l.i); el.setAttribute('d', l.d); }
        const go = k * k * (3 - 2 * k) * 0.6 + k * 0.4;
        el.setAttribute('transform', `translate(${(go * 210).toFixed(2)} ${(go * go * 120 - Math.sin(k * Math.PI * 2) * 12).toFixed(2)}) rotate(${(go * (i % 2 ? -140 : 160)).toFixed(2)} ${l.x} ${l.y})`);
        el.setAttribute('opacity', (Math.min(1, k * 8) * (1 - k ** 4)).toFixed(3));
      });
      frame = requestAnimationFrame(draw);
    };
    const start = () => {
      cancelAnimationFrame(frame);
      last = 0;
      if (still.matches) [...boughs, ...arms, ...hands.map((x) => x.el)].forEach((e) => e.removeAttribute('transform'));
      else draw(performance.now());
    };
    start();
    still.addEventListener('change', start);
    return () => { cancelAnimationFrame(frame); still.removeEventListener('change', start); };
  }, []);
  return (
    <svg ref={box} viewBox="0 0 512 512" className={className} fill="var(--color-gold)" aria-hidden data-testid="sway-tree" overflow="visible">
      <defs>
        <clipPath id="nw-body"><polygon points={BODY} /></clipPath>
        <clipPath id="nw-left"><polygon points={LEFT_ARM} /></clipPath>
        <clipPath id="nw-right"><polygon points={RIGHT_ARM} /></clipPath>
      </defs>
      <path d={TREE_BODY} clipPath="url(#nw-body)" />
      <g data-arm><path d={TREE_BODY} clipPath="url(#nw-left)" /></g>
      <g data-arm><path d={TREE_BODY} clipPath="url(#nw-right)" /></g>
      {BOUGHS.map((_, b) => <g key={b} data-bough>{leaves.filter((l) => l.bough === b).map((l) => <path key={l.i} data-leaf={l.i} d={l.d} />)}</g>)}
      {[0, 1, 2].map((i) => <path key={i} data-away opacity="0" />)}
    </svg>
  );
}
