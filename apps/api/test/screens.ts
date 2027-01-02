/**
 * Screen tests: the real web app (built to a temporary folder) in Chromium, in front of the test
 * harness's API and database. They catch faults that only exist between the screen and the server.
 */
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Browser, Download, Page } from '../../pdf/node_modules/playwright-core';
import { DEMO_PASSWORD, type Harness } from './harness';

export type { Download, Page };

/** Presses a button that opens a paper in a new tab. The download can start before the press has ended, so it is listened for from the moment the tab opens. */
export async function inNewTab(p: Page, press: () => Promise<unknown>): Promise<{ tab: Page; file: Download }> {
  const opened = new Promise<{ tab: Page; file: Promise<Download> }>((done) => p.once('popup', (tab) => done({ tab, file: tab.waitForEvent('download') })));
  await press();
  const { tab, file } = await opened;
  return { tab, file: await file };
}
/** The two Vite calls used here; Vite itself belongs to the web package. */
interface Vite {
  build: (o: object) => Promise<unknown>;
  preview: (o: object) => Promise<{ httpServer: { address: () => unknown }; close: () => Promise<void> }>;
}
const WEB = join(__dirname, '..', '..', 'web');
/** The browser rules of the real site: what they block there is blocked here too. */
const RULES = /Content-Security-Policy "([^"]+)"/.exec(readFileSync(join(__dirname, '..', '..', '..', 'infra', 'docker', 'Caddyfile'), 'utf8'))![1]!;

export interface Screens {
  /** A signed-in page. `width` 375 is a phone; the default is a desktop. With `phone` of startScreens it is that phone. */
  open: (phoneOrEmail: string, path?: string, width?: number) => Promise<Page>;
  close: () => Promise<void>;
}

/** Phones as Playwright knows them: size, touch, name of the browser; the iPhone runs on the engine of Safari. */
export const PHONES = { 'iPhone with Safari': { engine: 'webkit', device: 'iPhone 13' }, 'Android with Chrome': { engine: 'chromium', device: 'Pixel 7' } } as const;

/** `camera`: a .y4m film shown to the page as the phone's camera. `at`: where the phone says it is. */
export async function startScreens(h: Harness, o: { camera?: string; at?: { latitude: number; longitude: number; accuracy: number }; phone?: keyof typeof PHONES; /** With the helper of the "No internet" page. The test tool can miss a request that passes by it, so a test that cuts the line would not cut it. */ helper?: boolean } = {}): Promise<Screens> {
  // A second kind of phone in the same file finds the app already listening.
  if (!h.built.app.getHttpServer().listening) await h.built.app.listen(0, '127.0.0.1');
  const api = `http://127.0.0.1:${(h.built.app.getHttpServer().address() as AddressInfo).port}`;
  const need = createRequire(join(WEB, 'package.json'));
  const vite = (await import(pathToFileURL(need.resolve('vite')).href)) as Vite;
  const outDir = mkdtempSync(join(tmpdir(), 'newwin-web-'));
  const server = { proxy: { '/api': api } };
  await vite.build({ root: WEB, logLevel: 'error', build: { outDir, emptyOutDir: true, minify: false } });
  const web = await vite.preview({ root: WEB, logLevel: 'error', server, build: { outDir }, preview: { host: '127.0.0.1', port: 0, proxy: { '/api': api }, headers: { 'Content-Security-Policy': RULES } } });
  const base = `http://127.0.0.1:${(web.httpServer.address() as AddressInfo).port}`;
  type Engine = { launch: (o?: object) => Promise<Browser> };
  const play = createRequire(join(__dirname, '..', '..', 'pdf', 'package.json'))('playwright-core') as { chromium: Engine; webkit: Engine; devices: Record<string, object> };
  const phone = o.phone && PHONES[o.phone];
  const browser = phone?.engine === 'webkit' ? await play.webkit.launch() : await play.chromium.launch({ chromiumSandbox: false, args: o.camera ? ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-video-capture=${o.camera}`] : [] });
  // One sign-in per person: sign-ins are rate limited, as they should be.
  const signedIn = new Map<string, Awaited<ReturnType<Awaited<ReturnType<Browser['newContext']>>['storageState']>>>();
  return {
    open: async (who, path = '/', width = 1280) => {
      const context = await browser.newContext({ baseURL: base, serviceWorkers: o.helper ? 'allow' : 'block', viewport: { width, height: width < 500 ? 812 : 900 }, ...(phone ? play.devices[phone.device] : {}), timezoneId: 'Asia/Kolkata', locale: 'en-IN', storageState: signedIn.get(who), ...(o.at ? { geolocation: o.at } : {}), permissions: [...(o.camera ? ['camera'] : []), ...(o.at ? ['geolocation'] : [])] });
      const page = await context.newPage();
      page.setDefaultTimeout(8_000);
      if (who && !signedIn.has(who)) {
        const r = await context.request.post(`${base}/api/v1/auth/login`, { data: { identifier: who, password: DEMO_PASSWORD } });
        if (!r.ok()) throw new Error(`sign-in failed: ${r.status()} ${await r.text()}`);
        signedIn.set(who, await context.storageState());
      }
      await page.goto(path);
      return page;
    },
    close: async () => {
      await browser.close();
      await web.close();
      rmSync(outDir, { recursive: true, force: true });
    },
  };
}

/** Saves a picture when SCREENSHOTS names a folder; otherwise does nothing. */
export async function shot(page: Page, name: string) {
  const dir = process.env.SCREENSHOTS;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  // A whole-page picture shows the fixed bars where the page is scrolled to.
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: join(dir, `${name}.png`), fullPage: true });
}

/** The same page as a desktop and as a phone (375 px). */
export async function shotBoth(page: Page, name: string) {
  if (!process.env.SCREENSHOTS) return;
  const was = page.viewportSize()!;
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.waitForTimeout(250);
  await shot(page, `${name}-desktop`);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.waitForTimeout(150);
  await shot(page, `${name}-phone`);
  await page.setViewportSize(was);
}
