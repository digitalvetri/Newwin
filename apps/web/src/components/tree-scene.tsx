import { lazy, Suspense, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { GoldTree } from './gold-tree';

const Still = ({ className = '' }: { className?: string }) => <img src="/logo-gold.svg" alt="" className={`absolute inset-0 size-full object-contain ${className}`} />;
/** The flat swaying tree, for a device that cannot draw the gold one. Should its file not arrive, the logo stands still. */
const SwayTree = lazy(() => import('./sway-tree').catch((e: unknown) => { console.warn('The tree did not load', e); return { default: Still }; }));

/** Without a graphics chip some browsers draw 3D with the processor. That works, but makes the whole page slow. */
const byProcessor = (gl: WebGL2RenderingContext) => {
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  return /swiftshader|llvmpipe|softpipe|software|basic render/i.test(String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)));
};

/**
 * The room of the sign-in pages. The form is there at once and works without the tree. The gold tree
 * comes after it in a file of its own, and the flat one takes its place
 * when the device has no 3D, saves data, or draws too slowly.
 */
export function TreeScene({ children, tree }: { children: ReactNode; tree?: RefObject<GoldTree | null> }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [look, setLook] = useState<'coming' | 'gold' | 'flat'>('coming');
  const [still, setStill] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  useEffect(() => {
    const m = window.matchMedia('(prefers-reduced-motion: reduce)');
    const change = () => setStill(m.matches);
    m.addEventListener('change', change);
    return () => m.removeEventListener('change', change);
  }, []);

  useEffect(() => {
    const c = canvas.current;
    if (!c) return undefined; // the flat tree stands here
    let gold: GoldTree | null = null;
    let gone = false;
    const flat = () => { if (!gone) setLook('flat'); };
    // Asked before the 3D file is loaded, so a device without 3D does not load it.
    const saves = (navigator as { connection?: { saveData?: boolean } }).connection?.saveData;
    const context = saves ? null : c.getContext('webgl2', { alpha: true, antialias: true, powerPreference: 'high-performance', failIfMajorPerformanceCaveat: true });
    if (!context || byProcessor(context)) { flat(); return undefined; }
    // When the page closes, a last size can still come in after the boxes are gone.
    const place = () => { if (stage.current && canvas.current) gold?.place(stage.current.getBoundingClientRect()); };
    const sizes = new ResizeObserver(place);
    const asked = performance.now();
    import('./gold-tree')
      .then(async ({ goldTree }) => {
        if (gone) return;
        const made = await goldTree(c, context, still, flat);
        // The person signed in, or went on, while it was being made.
        if (gone) { made.stop(); return; }
        gold = made;
        sizes.observe(c);
        sizes.observe(stage.current!);
        gold.start(performance.now() - asked > 1100);
        place();
        if (tree) tree.current = gold;
        setLook('gold');
      })
      .catch((e: unknown) => { console.warn('The gold tree could not be drawn', e); flat(); });
    return () => {
      gone = true;
      sizes.disconnect();
      gold?.stop();
      if (tree) tree.current = null;
    };
  }, [still, look === 'flat', tree]);

  return (
    <div className="nw-night relative flex min-h-dvh flex-col overflow-hidden md:grid md:grid-cols-[1.35fr_1fr]">
      {look !== 'flat' && <canvas key={String(still)} ref={canvas} aria-hidden data-testid="gold-tree" data-look={look} className={`pointer-events-none absolute inset-0 size-full transition-opacity duration-500 [@media(max-height:460px)_and_(max-width:767px)]:hidden ${look === 'gold' ? '' : 'opacity-0'}`} />}
      <div className="relative flex shrink-0 flex-col items-center justify-center px-6 pb-3 pt-4 md:py-6 [@media(max-height:460px)_and_(max-width:767px)]:hidden">
        <div ref={stage} className="relative h-[clamp(7rem,100dvh-33rem,25rem)] w-full md:h-[min(74dvh,52vw)]">
          {look === 'coming' && <Still className="nw-late" />}
          {look === 'flat' && <Suspense fallback={<Still />}><SwayTree className="absolute inset-0 size-full md:p-6" /></Suspense>}
        </div>
        <p className="text-center">
          <span className="nw-name block text-2xl font-bold tracking-[0.16em] md:text-3xl">NEWWIN</span>
          <span className="block text-sm text-cream md:mt-1 md:text-base">Create your own path</span>
        </p>
      </div>
      {children}
    </div>
  );
}
