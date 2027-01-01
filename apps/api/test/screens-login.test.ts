/** C-32: the login page with the logo tree in a soft wind. */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEMO, DEMO_PASSWORD, startHarness, type Harness } from './harness';
import { shot, startScreens, type Page, type Screens } from './screens';

let h: Harness;
let ui: Screens;
let p: Page;
const leaf = (x: Page, n = 40) => x.locator(`[data-leaf="${n}"]`).getAttribute('transform');

beforeAll(async () => {
  h = await startHarness('api_screens_login');
  ui = await startScreens(h);
  p = await ui.open(DEMO.admin.phone, '/login');
  await p.context().clearCookies();
}, 180_000);
afterAll(async () => { await ui?.close(); await h?.close(); });

describe('C-32: the login page', () => {
  it('looks right on every width; the form is whole, also with the keyboard open on a phone', async () => {
    for (const [w, height] of [[1440, 900], [768, 1024], [375, 812], [375, 420]] as const) {
      await p.setViewportSize({ width: w, height });
      await p.goto('/login');
      await p.getByRole('heading', { name: 'Welcome' }).waitFor();
      if (height > 460) await p.getByTestId('sway-tree').waitFor();
      const button = (await p.getByRole('button', { name: 'Sign in' }).boundingBox())!;
      expect(button.y + button.height, `${w}x${height}`).toBeLessThanOrEqual(height);
      expect(await p.evaluate(() => document.documentElement.scrollWidth), `${w}`).toBeLessThanOrEqual(w);
      await shot(p, `C-32-login-${w}x${height}`);
    }
  });

  it('moves slowly and smoothly, the woman stands still', async () => {
    await p.setViewportSize({ width: 1440, height: 900 });
    await p.goto('/login');
    await p.getByTestId('sway-tree').waitFor();
    const r = await p.evaluate(async () => {
      const el = document.querySelector('[data-leaf="40"]')!;
      const body = document.querySelector('[data-testid="sway-tree"] > path')!;
      const turn = () => Number(/rotate\((-?[\d.]+)/.exec(el.getAttribute('transform') ?? 'rotate(0')![1]);
      const steps: number[] = [];
      const gaps: number[] = [];
      let was = turn();
      let at = performance.now();
      await new Promise<void>((done) => {
        const end = at + 3000;
        const tick = (now: number) => { steps.push(Math.abs(turn() - was)); was = turn(); gaps.push(now - at); at = now; if (now < end) requestAnimationFrame(tick); else done(); };
        requestAnimationFrame(tick);
      });
      return { frames: gaps.length / 3, biggest: Math.max(...steps), moved: steps.reduce((a, b) => a + b, 0), body: body.getAttribute('transform') };
    });
    console.log(`[gate] login tree: ${r.frames.toFixed(0)} frames a second, biggest step ${r.biggest.toFixed(3)} degrees`);
    expect(r.body).toBeNull();
    expect(r.moved).toBeGreaterThan(1);
    expect(r.biggest, 'no jump between two pictures').toBeLessThan(0.8);
    expect(r.frames).toBeGreaterThan(30);
  });

  it('stands still when the person asked for less motion', async () => {
    await p.emulateMedia({ reducedMotion: 'reduce' });
    await p.goto('/login');
    await p.getByTestId('sway-tree').waitFor();
    await p.waitForTimeout(400);
    expect(await leaf(p)).toBeNull();
    await p.emulateMedia({ reducedMotion: null });
    await p.waitForTimeout(400);
    expect(await leaf(p)).toMatch(/^rotate/);
  });

  it('signs in before the tree has arrived', async () => {
    await p.route('**/sway-tree*.js', () => undefined);
    await p.goto('/login');
    await p.getByRole('textbox', { name: /^Mobile/ }).fill(DEMO.admin.phone);
    await p.getByLabel(/^Password/).fill(DEMO_PASSWORD);
    expect(await p.getByTestId('sway-tree').count()).toBe(0);
    await p.getByRole('button', { name: 'Sign in' }).click();
    await p.getByRole('heading', { name: /^Good / }).waitFor();
    await p.unroute('**/sway-tree*.js');
  });

  it('pictures for the clip', async () => {
    const dir = process.env.CLIP;
    if (!dir) return;
    mkdirSync(dir, { recursive: true });
    await p.context().clearCookies();
    await p.setViewportSize({ width: 1280, height: 720 });
    // A clock moved by hand gives an even clip on a busy computer.
    await p.addInitScript(() => { let q: FrameRequestCallback[] = []; let now = 0; window.requestAnimationFrame = (f) => q.push(f); window.cancelAnimationFrame = () => { q = []; }; (window as unknown as { step: () => void }).step = () => { now += 1000 / 30; const r = q; q = []; r.forEach((f) => f(now)); }; });
    await p.goto('/login');
    await p.getByTestId('sway-tree').waitFor();
    for (let i = 0; i < 540; i++) { await p.evaluate(() => (window as unknown as { step: () => void }).step()); await p.screenshot({ path: join(dir, `f${String(i).padStart(4, '0')}.jpg`), type: 'jpeg', quality: 85 }); }
  }, 240_000);
});
