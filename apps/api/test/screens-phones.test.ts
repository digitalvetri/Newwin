/**
 * The pages on phones as they really are (decision 0031): an iPhone with the engine of Safari and an
 * Android phone with Chrome, each with its own size, touch and keyboard. Until now a phone was a narrow Chrome.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AppConfig } from '../src/config/config';
import { DocumentsService } from '../src/modules/documents/documents.service';
import { RateLimiter } from '../src/common/rate-limit';
import { adminSession, agentSession, DEMO, DEMO_PASSWORD, officeSession, ownerQuery, startHarness, startPdfService, type Harness } from './harness';
import { activeGroupLoans, type ActiveLoan } from './loan-fixtures';
import { PHONES, shot, startScreens, type Page, type Screens } from './screens';

let h: Harness;
let pdf: Awaited<ReturnType<typeof startPdfService>>;
let loans: ActiveLoan[];
const weekAgo = () => `${new Date(Date.now() + 330 * 60_000 - 7 * 86_400_000).toISOString().slice(0, 10)}T10:00:00+05:30`;
/** One payer for each phone. */
const PAYERS = { 'iPhone with Safari': 'DUMMY Anbu', 'Android with Chrome': 'DUMMY Bala' } as const;

const PAGES: Record<'admin' | 'manager' | 'credit' | 'agentA', string[]> = {
  admin: ['/', '/verification', '/verification/new', '/customers', '/customers/map', '/sales', '/sales/centers', '/sales/groups', '/approval', '/disbursement', '/disbursement/loans', '/collection', '/expenses', '/reports', '/attendance', '/salary', '/settings/company', '/settings/branches', '/settings/users', '/settings/roles', '/settings/products', '/profile'],
  manager: ['/', '/verification', '/customers', '/sales', '/grt', '/profile'],
  credit: ['/', '/disbursement', '/collection', '/collection?tab=overdue', '/expenses'],
  agentA: ['/', '/collection', '/customers', '/attendance'],
};

beforeAll(async () => {
  pdf = await startPdfService();
  h = await startHarness('phones', { pdf: { url: pdf.url, timeoutMs: 30_000 } } as Partial<AppConfig>);
  const s = { admin: await adminSession(h), credit: await officeSession(h, 'credit'), agentA: await agentSession(h, 'agentA') };
  loans = (await activeGroupLoans(h, s, { names: [...Object.values(PAYERS), ...['Chitra', 'Devi', 'Ezhil'].map((n) => `DUMMY ${n}`)], amount: '10000.00', weeks: 10, disbursedAt: weekAgo(), groupName: 'DUMMY Lotus', prefix: 'PH' })).loans;
}, 180_000);
afterAll(async () => { await h?.close(); await pdf?.close(); });

/** From now on the page believes it was opened from its icon, and the phone's list "send to" writes down what it gets. */
const asInstalled = (p: Page) =>
  p.addInitScript(`(() => {
    const real = window.matchMedia.bind(window);
    window.matchMedia = (q) => (q.includes('display-mode: standalone') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {} } : real(q));
    window.sent = [];
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => true });
    Object.defineProperty(navigator, 'share', { configurable: true, value: async ({ files: [f] }) => { window.sent.push(f.name + ' ' + f.type + ' ' + (await f.slice(0, 4).text())); } });
  })()`);

/** What is wrong on the page for a thumb and an eye. */
const faults = (p: Page) =>
  p.evaluate(`(() => {
    const out = [];
    const seen = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.opacity !== '0'; };
    const wide = document.documentElement.scrollWidth - window.innerWidth;
    if (wide > 1) out.push('the page moves sideways by ' + wide);
    for (const e of document.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=file]), select, textarea')) {
      if (seen(e) && parseFloat(getComputedStyle(e).fontSize) < 16) out.push('an iPhone zooms in on the box ' + (e.getAttribute('aria-label') || e.name || e.placeholder || e.id) + ' (' + getComputedStyle(e).fontSize + ')');
    }
    for (const e of document.querySelectorAll('button')) {
      const r = e.getBoundingClientRect();
      if (seen(e) && r.height < 32) out.push('too small to press: ' + (e.textContent || e.getAttribute('aria-label')).slice(0, 40) + ' ' + Math.round(r.height));
    }
    return [...new Set(out)];
  })()`) as Promise<string[]>;

describe.each(Object.keys(PHONES) as (keyof typeof PHONES)[])('%s', (phone) => {
  let ui: Screens;
  const tag = phone.split(' ')[0]!.toLowerCase();
  beforeAll(async () => {
    ui = await startScreens(h, { phone });
    for (const d of Object.values(DEMO)) if ('phone' in d) h.built.app.get(RateLimiter).reset(`login:acct:${d.phone}`);
  }, 120_000);
  afterAll(() => ui?.close());

  it('signs in by touch, opens the menu and goes to a page', async () => {
    const p = await ui.open('', '/login');
    // Without 3D and without movement: a real iPhone has a graphics chip, this computer has none and Safari
    // does not say so. The tree and its movement have their own tests in screens-login.test.ts.
    await p.emulateMedia({ reducedMotion: 'reduce' });
    await p.addInitScript(() => {
      const real = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, o?: object) { return kind === 'webgl2' ? null : (real as (k: string, o?: object) => unknown).call(this, kind, o); } as typeof real;
    });
    await p.reload();
    // The first page Safari ever opens here also draws without a graphics chip, so it gets more time.
    await p.getByLabel(/mobile number or email/i).tap({ timeout: 30_000 });
    await p.keyboard.type(DEMO.admin.phone);
    await p.getByLabel(/^password/i).tap();
    await p.keyboard.type(DEMO_PASSWORD);
    await shot(p, `0031-${tag}-login`);
    await p.getByRole('button', { name: 'Sign in', exact: true }).tap();
    await p.getByRole('heading', { name: /DUMMY/ }).first().waitFor();
    await p.getByRole('button', { name: 'Open the menu' }).first().tap();
    await p.getByRole('dialog', { name: 'Menu' }).getByRole('link', { name: 'Customers' }).tap();
    await p.getByRole('heading', { name: 'Customers' }).first().waitFor();
    await p.context().close();
  }, 60_000);

  it.each(Object.keys(PAGES) as (keyof typeof PAGES)[])('every page of the %s fits, without an error', async (who) => {
    const p = await ui.open(DEMO[who].phone, '/profile');
    // Safari reports a page that is left while it still loads as an error, so the first one is let finish.
    await p.waitForLoadState('networkidle');
    const wrong: string[] = [];
    let at = '';
    p.on('pageerror', (e) => wrong.push(`${at}: ${e.message}`));
    p.on('response', (r) => { if (r.status() >= 400 && r.url().includes('/api/')) wrong.push(`${at}: ${r.status()} ${r.url().split('/api/v1')[1]}`); });
    for (at of PAGES[who]) {
      await p.goto(at);
      await p.locator('h1, h2').first().waitFor();
      await p.waitForLoadState('networkidle');
      for (const f of await faults(p)) wrong.push(`${at}: ${f}`);
    }
    await p.context().close();
    expect([...new Set(wrong)]).toEqual([]);
  }, 150_000);

  it('records a payment by touch', async () => {
    const who = PAYERS[phone];
    const loan = loans.find((l) => l.name === who)!;
    const p = await ui.open(DEMO.credit.phone, `/collection?collect=${loan.id}`);
    const d = p.getByRole('dialog', { name: `Collect from ${who}` });
    await d.getByRole('textbox', { name: /^Amount/ }).tap();
    await d.getByRole('textbox', { name: /^Amount/ }).fill('1023');
    await shot(p, `0031-${tag}-collect`);
    expect(await faults(p)).toEqual([]);
    await d.getByRole('button', { name: 'Save ₹1,023' }).tap();
    await p.getByText(`${who} paid ₹1,023`).waitFor();
    const paid = await ownerQuery(h, 'SELECT amount::text AS amount FROM payments WHERE loan_id = $1', [loan.id]);
    expect(paid).toEqual([{ amount: '1023.00' }]);
    await p.context().close();
  }, 60_000);

  it('as an app: the receipt opens in a box over the page, and can be sent or saved', async () => {
    const [r] = await ownerQuery<{ receipt_no: string }>(h, 'SELECT r.receipt_no FROM collection_receipts r JOIN payments p ON p.id = r.payment_id WHERE p.loan_id = $1', [loans.find((l) => l.name === PAYERS[phone])!.id]);
    // The receipt paper itself: on the site it is made in the background.
    await h.built.app.get(DocumentsService).drain();
    const p = await ui.open(DEMO.credit.phone, '/profile');
    await asInstalled(p);
    await p.goto(`/collection/receipts/${r!.receipt_no}`);
    let tabs = 0;
    p.context().on('page', () => { tabs += 1; });
    await p.getByRole('button', { name: 'Print receipt' }).tap();
    const box = p.getByRole('dialog', { name: 'Your file is ready' });
    await box.getByText(`${r!.receipt_no}.pdf`).waitFor({ timeout: 20_000 });
    await box.getByRole('button', { name: 'Open, print or send' }).tap();
    await expect.poll(() => p.evaluate('window.sent')).toEqual([`${r!.receipt_no}.pdf application/pdf %PDF`]);
    await shot(p, `0032-${tag}-file`);
    expect(await faults(p)).toEqual([]);
    const [saved] = await Promise.all([p.waitForEvent('download'), box.getByRole('button', { name: 'Save' }).tap()]);
    expect(saved.suggestedFilename()).toBe(`${r!.receipt_no}.pdf`);
    await box.getByRole('button', { name: 'Close' }).tap();
    await box.waitFor({ state: 'detached' });
    expect(tabs).toBe(0);
    // The button "Send" of the receipt itself, under the browser rules of the real site.
    await p.getByRole('button', { name: 'Send', exact: true }).tap();
    await expect.poll(() => p.evaluate('window.sent.length'), { timeout: 15_000 }).toBe(2);
    await p.context().close();
  }, 60_000);

  it('says how to install the app, until it is opened as one', async () => {
    const p = await ui.open(DEMO.agentA.phone, '/profile');
    await p.getByRole('heading', { name: 'Use NEWWIN like an app' }).waitFor();
    if (tag === 'iphone') await p.getByText('Add to Home Screen').waitFor();
    else {
      // Chrome asks the page first; the real question of Chrome cannot be shown by a test.
      await p.evaluate(`(() => { const e = new Event('beforeinstallprompt', { cancelable: true }); e.prompt = async () => { window.asked = true; }; window.dispatchEvent(e); window.held = e.defaultPrevented; })()`);
      await p.getByRole('button', { name: 'Install app' }).tap();
      expect(await p.evaluate('[window.held, window.asked]')).toEqual([true, true]);
      await p.evaluate(`window.dispatchEvent(new Event('appinstalled'))`);
      await p.getByText('Open NEWWIN from its icon').waitFor();
    }
    await shot(p, `0032-${tag}-profile`);
    await asInstalled(p);
    await p.reload();
    await p.getByRole('heading', { name: 'Where you are signed in' }).waitFor();
    expect(await p.getByText('Use NEWWIN like an app').count()).toBe(0);
    await p.context().close();
  }, 60_000);
});
