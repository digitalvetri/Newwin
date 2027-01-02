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
  // These are about the form and the flat tree, as a device without 3D sees them. The gold tree is below.
  await p.addInitScript(() => {
    const real = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, o?: object) { return kind === 'webgl2' ? null : (real as (k: string, o?: object) => unknown).call(this, kind, o); } as typeof real;
  });
}, 180_000);
afterAll(async () => { await ui?.close(); await h?.close(); });

describe('C-32: the login page, without 3D', () => {
  it('looks right on every width; the form is whole, also with the keyboard open on a phone', async () => {
    for (const [w, height] of [[1440, 900], [768, 1024], [375, 812], [375, 420]] as const) {
      await p.setViewportSize({ width: w, height });
      await p.goto('/login');
      await p.getByRole('heading', { name: 'Welcome' }).waitFor();
      if (height > 460) {
        await p.getByTestId('sway-tree').waitFor();
        const [tree, name] = [(await p.getByTestId('sway-tree').boundingBox())!, (await p.getByRole('img', { name: 'NEWWIN', exact: true }).boundingBox())!];
        expect(tree.y + tree.height, `the tree stands above the name at ${w}x${height}`).toBeLessThanOrEqual(name.y + 1);
      }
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
    await p.route(/(sway|gold)-tree[^/]*\.js/, () => undefined);
    await p.goto('/login');
    await p.getByRole('textbox', { name: /^Mobile/ }).fill(DEMO.admin.phone);
    await p.getByLabel(/^Password/).fill(DEMO_PASSWORD);
    expect(await p.getByTestId('sway-tree').count()).toBe(0);
    await p.getByRole('button', { name: 'Sign in' }).click();
    await p.getByRole('heading', { name: /^Good / }).waitFor();
    await p.unroute(/(sway|gold)-tree[^/]*\.js/);
  });

  it('a wrong password is said in words, and the password can be looked at', async () => {
    await p.context().clearCookies();
    await p.goto('/login');
    await p.getByRole('textbox', { name: /^Mobile/ }).fill(DEMO.admin.phone);
    const box = p.getByLabel(/^Password/);
    await box.fill('not the password');
    expect(await box.getAttribute('type')).toBe('password');
    await p.getByRole('button', { name: 'Show password' }).click();
    expect(await box.getAttribute('type')).toBe('text');
    // Shown, it is a plain box: the phone may not correct it, nor the browser send it to a spelling service.
    expect([await box.getAttribute('autocapitalize'), await box.getAttribute('autocorrect'), await box.getAttribute('spellcheck')]).toEqual(['none', 'off', 'false']);
    await p.getByRole('button', { name: 'Hide password' }).click();
    expect(await box.getAttribute('type')).toBe('password');
    await box.dispatchEvent('keydown', { key: 'a', modifierCapsLock: true });
    await p.getByText('Caps Lock is on').waitFor();
    await box.dispatchEvent('keyup', { key: 'a' });
    expect(await p.getByText('Caps Lock is on').count()).toBe(0);
    await p.getByRole('button', { name: 'Sign in' }).click();
    await p.getByRole('alert').first().waitFor();
    expect(new URL(p.url()).pathname).toBe('/login');
    await p.getByRole('button', { name: 'Sign in' }).waitFor();
    await shot(p, 'C-32-login-wrong');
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

/*
 * The gold tree in 3D. A test computer has no graphics chip, so the page would rightly choose the flat
 * tree: here it is told that a slow chip is fine, and a clock moved by hand makes each picture come on time.
 */
describe('the company name in its own lettering (decision 0030)', () => {
  it('stands whole on the sign-in and reset pages and in the menu, on a computer and a phone', async () => {
    const whole = async (p: Page, where: string) => {
      const b = (await p.getByTestId('wordmark').locator('visible=true').first().boundingBox())!;
      const v = p.viewportSize()!;
      expect(b.width, where).toBeGreaterThan(110);
      expect(b.x >= 0 && b.y >= 0 && b.x + b.width <= v.width && b.y + b.height <= v.height, where).toBe(true);
    };
    const p = await ui.open('', '/login');
    const inside = await ui.open(DEMO.admin.phone, '/');
    for (const [width, height] of [[1440, 900], [768, 1024], [375, 812], [360, 640]] as const) {
      await p.setViewportSize({ width, height });
      for (const path of ['/login', '/reset-password']) {
        await p.goto(path);
        await p.getByTestId('wordmark').waitFor();
        await whole(p, `${path} ${width}`);
        if (path === '/login') await shot(p, `0030-login-${width}`);
      }
      await inside.setViewportSize({ width, height });
      if (!(await inside.getByTestId('wordmark').locator('visible=true').count())) await inside.getByRole('button', { name: /menu/i }).first().click();
      await inside.getByTestId('wordmark').locator('visible=true').first().waitFor();
      await inside.waitForTimeout(400);
      await whole(inside, `menu ${width}`);
      await shot(inside, `0030-menu-${width}`);
    }
    await p.context().close();
    await inside.context().close();
  }, 60_000);
});

describe('C-32: the gold tree', () => {
  let g: Page;
  const faults: string[] = [];
  type Clock = { step: (n: number, ms?: number) => void; waiting: () => number };
  const step = (n: number, ms?: number) => g.evaluate(([k, t]) => (window as unknown as Clock).step(k!, t), [n, ms ?? 33]);
  /** What is on the canvas after one more step, read before the browser clears it. */
  const picture = () => g.evaluate(() => {
    (window as unknown as Clock).step(1, 33);
    const c = document.querySelector<HTMLCanvasElement>('[data-testid="gold-tree"]')!;
    const small = document.createElement('canvas');
    small.width = 160;
    small.height = 120;
    const x = small.getContext('2d')!;
    x.drawImage(c, 0, 0, 160, 120);
    const dots = x.getImageData(0, 0, 160, 120).data;
    return { all: [...dots].join(), lit: dots.filter((v, i) => i % 4 === 3 && v > 127).length };
  });
  const open = async (width: number, height: number) => {
    await g.setViewportSize({ width, height });
    await g.goto('/login');
    await g.locator('[data-testid="gold-tree"][data-look="gold"]').waitFor({ timeout: 30_000 });
  };

  beforeAll(async () => {
    g = await ui.open('', '/login');
    // Without a graphics chip one picture can take a good part of a second.
    g.setDefaultTimeout(30_000);
    g.on('pageerror', (e) => faults.push(String(e)));
    g.on('console', (m) => { if (m.type() === 'warning' && /THREE|tree/i.test(m.text())) faults.push(m.text()); });
    await g.addInitScript(() => {
      const real = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, o?: object) { return (real as (k: string, o?: object) => unknown).call(this, kind, { ...o, ...(kind === 'webgl2' ? { failIfMajorPerformanceCaveat: false } : {}) }); } as typeof real;
      const ask = WebGL2RenderingContext.prototype.getParameter;
      WebGL2RenderingContext.prototype.getParameter = function (this: WebGL2RenderingContext, what: number) { return what === 0x9246 ? (localStorage.getItem('chip') ?? 'A graphics chip') : ask.call(this, what); };
      let q: FrameRequestCallback[] = [];
      let now = 1000;
      window.requestAnimationFrame = (f) => q.push(f);
      window.cancelAnimationFrame = () => { q = []; };
      // Also how long the tree took to come: a late one begins whole, which depends on the computer.
      performance.now = () => now;
      Object.assign(window, { waiting: () => q.length, step: (n: number, ms: number) => { for (let i = 0; i < n; i++) { now += ms; const all = q; q = []; for (const f of all) f(now); } } });
    });
  }, 120_000);

  it('grows, moves in the wind, and leaves the form whole', async () => {
    for (const [w, height] of [[1440, 900], [1024, 768], [375, 812], [360, 640]] as const) {
      await open(w, height);
      const button = (await g.getByRole('button', { name: 'Sign in' }).boundingBox())!;
      expect(button.y + button.height, `${w}x${height}`).toBeLessThanOrEqual(height);
      expect(await g.evaluate(() => document.documentElement.scrollWidth), `${w}`).toBeLessThanOrEqual(w);
      if (w !== 1024) continue;
      await step(4);
      const first = await picture();
      await step(64);
      const grown = await picture();
      await step(12);
      const later = await picture();
      expect(grown.lit, 'the crown has grown').toBeGreaterThan(first.lit * 1.3);
      expect(later.all, 'the wind moves it').not.toBe(grown.all);
      await shot(g, 'C-32-gold-tree');
    }
    expect(faults).toEqual([]);
  }, 180_000);

  it('goes while the keyboard of a phone is open, and comes back', async () => {
    await open(375, 812);
    await step(70);
    await g.setViewportSize({ width: 375, height: 420 });
    await g.getByTestId('gold-tree').waitFor({ state: 'hidden' });
    const button = (await g.getByRole('button', { name: 'Sign in' }).boundingBox())!;
    expect(button.y + button.height).toBeLessThanOrEqual(420);
    await g.setViewportSize({ width: 375, height: 812 });
    await g.getByTestId('gold-tree').waitFor();
    await step(3);
    const size = await g.getByTestId('gold-tree').evaluate((c: HTMLCanvasElement) => c.width / c.height);
    expect(size, 'drawn in the shape of the screen').toBeCloseTo(375 / 812, 1);
    await shot(g, 'C-32-gold-after-keyboard');
  }, 120_000);

  it('stands still when the person asked for less motion', async () => {
    await g.emulateMedia({ reducedMotion: 'reduce' });
    await open(1024, 768);
    expect(await g.evaluate(() => (window as unknown as Clock).waiting()), 'no next picture is asked for').toBe(0);
    await g.emulateMedia({ reducedMotion: null });
    await g.waitForFunction(() => (window as unknown as Clock).waiting() > 0, undefined, { polling: 100 });
    expect(faults).toEqual([]);
  }, 120_000);

  it('is not drawn by a computer without a graphics chip', async () => {
    await g.evaluate(() => localStorage.setItem('chip', 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device), SwiftShader driver)'));
    await g.goto('/login');
    await g.getByTestId('sway-tree').waitFor();
    expect(await g.getByTestId('gold-tree').count()).toBe(0);
    await g.evaluate(() => localStorage.removeItem('chip'));
  }, 120_000);

  it('gives way at once when each picture takes half a second', async () => {
    await open(1024, 768);
    await step(12, 500);
    await g.getByTestId('sway-tree').waitFor();
  }, 120_000);

  it('gives way to the flat tree on a slow device', async () => {
    await open(1024, 768);
    await step(110, 90);
    await g.getByTestId('sway-tree').waitFor();
    expect(await g.getByTestId('gold-tree').count()).toBe(0);
  }, 120_000);

  it('signs in with a gust, and the next page opens', async () => {
    await open(1024, 768);
    await g.getByRole('textbox', { name: /^Mobile/ }).fill(DEMO.admin.phone);
    await g.getByLabel(/^Password/).fill(DEMO_PASSWORD);
    await g.getByRole('button', { name: 'Sign in' }).click();
    await g.getByRole('button', { name: 'Welcome' }).waitFor();
    await g.getByRole('heading', { name: /^Good / }).waitFor();
    expect(faults).toEqual([]);
  }, 120_000);
});
