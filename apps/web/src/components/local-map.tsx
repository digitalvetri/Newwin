import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { Button, cx } from './ui';

/**
 * A plain map drawn in the browser: a grid with a scale and the pins at their real distances. It is
 * the stand-in while no map service is chosen, so no place, name or ID leaves this app. MOCK layer:
 * it has no streets.
 */
export interface Pin { id: string; latitude: number; longitude: number; fill: string; label: string; shape?: 'square' }
const M_PER_DEG = 111_320;
const SCALES = [5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10_000, 20_000, 50_000, 100_000];
const W = 800;

export function LocalMap({ pins, height = 420, chosen, onPin, onMove, children }: { pins: Pin[]; height?: number; chosen?: string | null; onPin?: (id: string) => void; onMove?: (lat: number, lng: number) => void; children?: ReactNode }) {
  const svg = useRef<SVGSVGElement>(null);
  const fit = () => {
    if (!pins.length) return { lat: 11.0168, lng: 76.9558, mpp: 30 };
    const la = pins.map((p) => p.latitude), lo = pins.map((p) => p.longitude);
    const lat = (Math.min(...la) + Math.max(...la)) / 2, lng = (Math.min(...lo) + Math.max(...lo)) / 2;
    const tall = ((Math.max(...la) - Math.min(...la)) * M_PER_DEG) / (height - 120), wide = ((Math.max(...lo) - Math.min(...lo)) * M_PER_DEG * Math.cos((lat * Math.PI) / 180)) / (W - 120);
    return { lat, lng, mpp: Math.max(tall, wide, pins.length === 1 ? 0.5 : 1) };
  };
  const [at, setAt] = useState(fit);
  const key = pins.length === 1 ? pins[0]!.id : pins.map((p) => p.id).join();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => setAt(fit()), [key]);
  const drag = useRef<{ x: number; y: number; lat: number; lng: number; pin: boolean } | null>(null);
  const cos = Math.cos((at.lat * Math.PI) / 180);
  const xy = (lat: number, lng: number) => ({ x: W / 2 + ((lng - at.lng) * M_PER_DEG * cos) / at.mpp, y: height / 2 - ((lat - at.lat) * M_PER_DEG) / at.mpp });
  const pt = (e: PointerEvent) => { const r = svg.current!.getBoundingClientRect(); return { x: ((e.clientX - r.left) / r.width) * W, y: ((e.clientY - r.top) / r.height) * height }; };
  const down = (pin: boolean) => (e: PointerEvent) => { e.stopPropagation(); svg.current!.setPointerCapture(e.pointerId); const o = pin ? { lat: pins[0]!.latitude, lng: pins[0]!.longitude } : at; drag.current = { ...pt(e), lat: o.lat, lng: o.lng, pin }; };
  const move = (e: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const p = pt(e);
    const dx = ((p.x - d.x) * at.mpp) / (M_PER_DEG * cos), dy = ((p.y - d.y) * at.mpp) / M_PER_DEG;
    if (d.pin) onMove?.(d.lat - dy, d.lng + dx); else setAt((a) => ({ ...a, lat: d.lat + dy, lng: d.lng - dx }));
  };
  const zoom = (k: number) => setAt((a) => ({ ...a, mpp: Math.min(2000, Math.max(0.1, a.mpp * k)) }));
  const nudge = (north: number, east: number) => { const p = pins[0]!; onMove?.(p.latitude + (north * at.mpp * 4) / M_PER_DEG, p.longitude + (east * at.mpp * 4) / (M_PER_DEG * cos)); };

  // Pins that would lie on each other become one number.
  const groups: { x: number; y: number; pins: Pin[] }[] = [];
  for (const p of pins) {
    const q = xy(p.latitude, p.longitude);
    if (q.x < -40 || q.x > W + 40 || q.y < -40 || q.y > height + 40) continue;
    const near = groups.find((g) => Math.hypot(g.x - q.x, g.y - q.y) < 34);
    if (near) near.pins.push(p); else groups.push({ ...q, pins: [p] });
  }
  const scale = SCALES.find((s) => s / at.mpp >= 70) ?? SCALES.at(-1)!;
  const step = scale / at.mpp;
  const press = (fn: () => void) => ({ role: 'button', tabIndex: 0, onClick: fn, onKeyDown: (e: { key: string; preventDefault: () => void }) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fn(); } } });
  return (
    <div className="relative overflow-hidden rounded-card border border-line">
      <svg ref={svg} viewBox={`0 0 ${W} ${height}`} className="block w-full touch-none select-none bg-bg" onPointerDown={down(false)} onPointerMove={move} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }} aria-label="Map" role="group">
        <defs><pattern id="nw-grid" width={step} height={step} patternUnits="userSpaceOnUse" x={((at.lng * M_PER_DEG * cos) / at.mpp) % step * -1} y={((at.lat * M_PER_DEG) / at.mpp) % step}><path d={`M${step} 0H0V${step}`} fill="none" stroke="var(--color-line)" strokeWidth="1.5" /></pattern></defs>
        <rect width={W} height={height} fill="url(#nw-grid)" />
        {groups.map((g) => {
          const one = g.pins.length === 1 ? g.pins[0]! : null;
          if (!one) return (
            <g key={g.pins[0]!.id} transform={`translate(${g.x} ${g.y})`} className="cursor-pointer" aria-label={`${g.pins.length} customers here. Come closer`} onPointerDown={(e) => e.stopPropagation()} {...press(() => setAt({ lat: g.pins.reduce((n, p) => n + p.latitude, 0) / g.pins.length, lng: g.pins.reduce((n, p) => n + p.longitude, 0) / g.pins.length, mpp: Math.max(0.1, at.mpp / 3) }))}>
              <circle r="20" fill="var(--color-ink)" stroke="#fff" strokeWidth="3" /><text textAnchor="middle" dy="6" fontSize="17" fontWeight="700" fill="#fff">{g.pins.length}</text>
            </g>
          );
          return (
            <g key={one.id} transform={`translate(${g.x} ${g.y})`} className={onMove ? 'cursor-move' : 'cursor-pointer'} aria-label={one.label} onPointerDown={onMove ? down(true) : (e) => e.stopPropagation()}
              {...(onMove ? { tabIndex: 0, role: 'button', onKeyDown: (e: { key: string; preventDefault: () => void }) => { const d = ({ ArrowUp: [1, 0], ArrowDown: [-1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] } as Record<string, [number, number]>)[e.key]; if (d) { e.preventDefault(); nudge(...d); } } } : press(() => onPin?.(one.id)))}>
              <path d={one.shape === 'square' ? 'M0 0L-7-14H-16V-44H16V-14H7z' : 'M0 0C-4-12-15-19-15-31a15 15 0 1 1 30 0C15-19 4-12 0 0z'} fill={one.fill} stroke={chosen === one.id ? 'var(--color-ink)' : '#fff'} strokeWidth={chosen === one.id ? 4 : 2.5} />
              <circle cy="-31" r="5" fill="#fff" />
            </g>
          );
        })}
        <g transform={`translate(16 ${height - 18})`}><path d={`M0-6V0H${step}V-6`} fill="none" stroke="var(--color-ink)" strokeWidth="2.5" /><text x={step + 8} fontSize="15" fill="var(--color-ink)">{scale >= 1000 ? `${scale / 1000} km` : `${scale} m`}</text></g>
      </svg>
      <span className="absolute left-2 top-2 rounded bg-danger px-2 py-0.5 text-xs font-bold text-white">MOCK MAP, no streets</span>
      <div className="absolute right-2 top-2 flex flex-col gap-1">
        <Button className="size-11 bg-surface px-0" aria-label="Come closer" onClick={() => zoom(0.5)}>+</Button>
        <Button className="size-11 bg-surface px-0" aria-label="Go further away" onClick={() => zoom(2)}>−</Button>
        {pins.length > 0 && <Button className="size-11 bg-surface px-0 text-xs" aria-label="Show all pins" onClick={() => setAt(fit())}>All</Button>}
      </div>
      {children && <div className={cx('border-t border-line bg-surface p-3')}>{children}</div>}
    </div>
  );
}
