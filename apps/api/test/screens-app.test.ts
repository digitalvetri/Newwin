/** New Win as an app on the phone (decision 0032): what Chrome needs to install it, and the "No internet" page. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEMO, startHarness, type Harness } from './harness';
import { shot, startScreens, type Screens } from './screens';

let h: Harness;
let ui: Screens;
beforeAll(async () => {
  h = await startHarness('app');
  ui = await startScreens(h, { phone: 'Android with Chrome', helper: true });
}, 120_000);
afterAll(async () => { await ui?.close(); await h?.close(); });

describe('the app on a phone', () => {
  it('Chrome finds nothing that stops it from being installed', async () => {
    const p = await ui.open('', '/login');
    const cdp = await p.context().newCDPSession(p);
    const m = await cdp.send('Page.getAppManifest');
    expect(m.errors).toEqual([]);
    expect(JSON.parse(m.data!)).toMatchObject({ name: 'NEWWIN Microfinance', display: 'standalone', start_url: '/' });
    // Every test page is a private window, where Chrome installs nothing. That is the only thing it may say.
    const { installabilityErrors } = (await cdp.send('Page.getInstallabilityErrors')) as { installabilityErrors: { errorId: string }[] };
    expect(installabilityErrors.map((e) => e.errorId).filter((e) => e !== 'in-incognito')).toEqual([]);
    await p.context().close();
  }, 60_000);

  it('without internet says so, keeps no customer on the phone, and goes on when the line is back', async () => {
    const p = await ui.open(DEMO.admin.phone, '/customers');
    await p.getByText('DUMMY Customer Direct').filter({ visible: true }).first().waitFor();
    await p.evaluate('navigator.serviceWorker.ready.then(() => true)');
    // Pages opened while the helper works, so anything it kept would be here.
    await p.reload();
    await p.getByText('DUMMY Customer Direct').filter({ visible: true }).first().waitFor();
    await p.context().setOffline(true);
    await p.goto('/customers?q=Direct');
    await p.getByRole('heading', { name: 'No internet' }).waitFor();
    await shot(p, '0032-no-internet');
    expect(await p.evaluate(`getComputedStyle(document.querySelector('h1')).color`)).toBe('rgb(255, 255, 255)');
    expect(await p.evaluate(`document.querySelector('img').naturalWidth`)).toBe(192);
    expect(await p.evaluate(`caches.keys().then((all) => Promise.all(all.map((k) => caches.open(k).then((c) => c.keys())))).then((x) => x.flat().map((r) => new URL(r.url).pathname).sort())`)).toEqual(['/icon-192.png', '/offline.css', '/offline.html', '/offline.js']);
    await p.getByRole('button', { name: 'Try again' }).tap();
    await p.getByRole('heading', { name: 'No internet' }).waitFor();
    await p.context().setOffline(false);
    await p.getByText('DUMMY Customer Direct').filter({ visible: true }).first().waitFor();
    expect(new URL(p.url()).search).toBe('?q=Direct');
    await p.context().close();
  }, 60_000);
});
