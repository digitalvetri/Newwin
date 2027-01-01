/**
 * Every page, every role, three widths (A5 step 18 of docs/NEWWIN_FINAL.md): nothing scrolls
 * sideways, no page shows an error or a programmer's word, and the browser reports no error.
 * Pictures are saved when SCREENSHOTS names a folder. DUMMY data only.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminSession, agentSession, DEMO, officeSession, startHarness, type Harness, type Session } from './harness';
import { activeIndividualLoan, type ActiveLoan } from './loan-fixtures';
import { shot, startScreens, type Screens } from './screens';

let h: Harness;
let ui: Screens;
let loan: ActiveLoan;

beforeAll(async () => {
  h = await startHarness('api_pages');
  const s: { admin: Session; agentA: Session } = { admin: await adminSession(h), agentA: await agentSession(h, 'agentA') };
  await officeSession(h, 'manager');
  await officeSession(h, 'credit');
  loan = (await activeIndividualLoan(h, s, { name: 'DUMMY Borrower Kavitha', amount: '10000.00', weeks: 10, disbursedAt: new Date(Date.now() - 16 * 86_400_000).toISOString(), prefix: 'PG' })).loan;
  ui = await startScreens(h);
}, 180_000);
afterAll(async () => {
  await ui?.close();
  await h?.close();
});

const PAGES = (): Record<'admin' | 'manager' | 'credit' | 'agentA', string[]> => ({
  admin: ['/', '/salary', '/salary?tab=people', '/verification', '/customers', '/customers/map', `/customers/${h.ids.customers.direct}`, '/sales', '/sales/centers', '/sales/groups', '/grt', '/approval', '/disbursement', `/disbursement/loans/${loan.id}`, '/disbursement/reconciliation', '/collection', '/collection/payments', '/overdue', '/expenses', '/reports', '/reports/daily_collection', '/attendance', '/settings/company', '/settings/branches', `/settings/branches/${h.ids.branch1}`, '/settings/users', `/settings/users/${h.ids.agentA}`, '/settings/roles', '/settings/products', '/settings/integrations', '/settings/audit', '/profile'],
  manager: ['/', '/verification/new', '/sales/new/group', '/sales/new/individual', '/sales/new/business', '/sales/groups', '/sales/centers', '/grt', '/verification', '/customers/map', ...['personal', 'documents', 'address', 'family', 'co_borrower'].map((x) => `/customers/${h.ids.customers.direct}/form?part=${x}`), '/attendance'],
  credit: ['/', '/collection', `/collection/loans/${loan.id}`, '/disbursement', '/overdue', '/expenses', '/attendance'],
  agentA: ['/', '/customers', '/sales', '/sales/centers', '/collection', '/overdue', '/attendance', '/profile'],
});

/** Runs in the browser: every visible word against the colour behind it, 4.5 to 1 (3 to 1 when large). */
const CONTRAST = `(() => {
  const pen = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const rgba = (c) => { pen.clearRect(0, 0, 1, 1); pen.fillStyle = c; pen.fillRect(0, 0, 1, 1); const d = pen.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
  const over = (a, b) => [0, 1, 2].map((i) => a[i] * a[3] + b[i] * (1 - a[3])).concat(1);
  const light = (c) => [0.2126, 0.7152, 0.0722].reduce((n, w, i) => { const v = c[i] / 255; return n + w * (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4); }, 0);
  const seen = new Map();
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) {
    const el = walk.currentNode.parentElement;
    const words = walk.currentNode.textContent.trim();
    if (!words || !el || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || el.closest('svg, :disabled, [aria-disabled=true], .sr-only')) continue;
    const st = getComputedStyle(el);
    const under = [];
    for (let e = el; e; e = e.parentElement) {
      const c = getComputedStyle(e);
      if (e.classList.contains('nw-cherry')) { under.push(rgba('#5a0b1b')); break; }
      const b = rgba(c.backgroundColor);
      if (b[3] > 0) under.push(b);
      if (b[3] === 1) break;
    }
    const back = under.reverse().reduce((a, b) => over(b, a), [255, 255, 255, 1]);
    const front = over(rgba(st.color), back);
    const [x, y] = [light(front), light(back)].sort((a, b) => b - a);
    const ratio = (x + 0.05) / (y + 0.05);
    const size = parseFloat(st.fontSize);
    if (ratio < (size >= 24 || (size >= 18.7 && Number(st.fontWeight) >= 700) ? 3 : 4.5)) seen.set(st.color + ' on ' + back.slice(0, 3).map(Math.round), ratio.toFixed(2) + ' "' + words.slice(0, 30) + '"');
  }
  return [...seen].map(([k, v]) => k + ' ' + v);
})()`;

describe.each(['admin', 'manager', 'credit', 'agentA'] as const)('%s', (who) => {
  it('opens every page at 375, 768, 1024 and 1440 px', async () => {
    const wrong: string[] = [];
    for (const path of PAGES()[who]) {
      const p = await ui.open(DEMO[who].phone, '/profile', 1440);
      p.on('console', (m) => { if (m.type() === 'error') wrong.push(`${path}: console ${m.text().slice(0, 160)}`); });
      p.on('response', (r) => { if (r.status() >= 400) wrong.push(`${path}: ${r.status()} ${new URL(r.url()).pathname}`); });
      p.on('pageerror', (e) => wrong.push(`${path}: ${String(e).slice(0, 160)}`));
      await p.goto(path);
      await p.waitForLoadState('networkidle');
      for (const width of [1440, 1024, 768, 375]) {
        await p.setViewportSize({ width, height: width < 500 ? 812 : 900 });
        await p.waitForTimeout(120);
        const over = await p.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth');
        if ((over as number) > 1) wrong.push(`${path} at ${width}: ${over} px too wide`);
        // A pinned status may never lie over the money beside it.
        const hidden = await p.evaluate("[...document.querySelectorAll('table')].filter((t) => t.querySelector('[data-pinned]') && t.checkVisibility() && t.parentElement.scrollWidth > t.parentElement.clientWidth + 1).map((t) => t.parentElement.scrollWidth - t.parentElement.clientWidth)");
        if ((hidden as number[]).length) wrong.push(`${path} at ${width}: a table is ${String(hidden)} px wider than its place`);
        // At 375 the page is opened on a phone: the open tab must be in sight, also when the row of tabs is wider than the screen.
        if (width === 375) {
          await p.reload({ waitUntil: 'networkidle' });
          const out = await p.evaluate("[...document.querySelectorAll('.overflow-x-auto [aria-selected=true], .overflow-x-auto button[aria-current]')].filter((b) => { const r = b.closest('.overflow-x-auto').getBoundingClientRect(), x = b.getBoundingClientRect(); return x.left < r.left - 1 || x.right > r.right + 1; }).map((b) => b.textContent)");
          if ((out as string[]).length) wrong.push(`${path}: the open tab is out of sight: ${String(out)}`);
        }
        for (const c of (await p.evaluate(CONTRAST)) as string[]) wrong.push(`${path} at ${width}: weak contrast ${c}`);
        await shot(p, `${who}${path.replace(/[0-9a-f-]{36}/g, 'id').replace(/\//g, '-')}-${width}`);
      }
      const text = await p.locator('body').innerText();
      for (const bad of [/\bundefined\b/, /\bnull\b/, /\bNaN\b/, /Something went wrong/, /\[object/, /\bagents?\b/i, /\bQ-\d+\b/, /\b20\d\d-\d\d-\d\d\b/, /§/]) if (bad.test(text)) wrong.push(`${path}: shows ${bad} (${(new RegExp(`.{0,40}${bad.source}.{0,20}`, bad.flags).exec(text) ?? [''])[0]})`);
      await p.context().close();
    }
    expect(wrong).toEqual([]);
  }, 240_000);
});

/** Everything that can be pressed or typed in, except the other choices of a group that the arrow keys reach. */
const CAN = `[...document.querySelectorAll('a[href],button,input,select,textarea,summary,[tabindex="0"]')].filter((e) => !e.disabled && e.tabIndex >= 0 && e.type !== 'hidden' && e.checkVisibility({ visibilityProperty: true }) && e.getBoundingClientRect().width > 1 && !e.closest('[inert]') && !(e.type === 'radio' && !e.checked))`;
describe.each(['admin', 'manager', 'credit', 'agentA'] as const)('A5 step 18, by keyboard only: %s', (who) => {
  it('Tab reaches everything on every page, one can see where one is, and a box opens, holds and closes', async () => {
    const wrong: string[] = [];
    let stops = 0;
    let boxes = 0;
    const p = await ui.open(DEMO[who].phone, '/profile', 1440);
    for (const path of PAGES()[who]) {
      await p.goto(path);
      await p.waitForLoadState('networkidle');
      await p.waitForTimeout(100);
      // An old address opens its box by itself: closed first.
      if (await p.locator('[role=dialog]:visible').count()) { await p.keyboard.press('Escape'); await p.waitForTimeout(150); }
      const all = (await p.evaluate(`(() => { const a = ${CAN}; a.forEach((e, i) => e.setAttribute('data-k', i)); return a.map((e) => (e.getAttribute('aria-label') || e.innerText || e.name || e.id || e.tagName).slice(0, 40)); })()`)) as string[];
      const reached = new Set<string>();
      await p.evaluate('document.activeElement?.blur()');
      let out = 0;
      for (let i = 0; i < all.length * 2 + 20; i++) {
        await p.keyboard.press('Tab');
        const at = (await p.evaluate(`(() => { const e = document.activeElement; if (!e || e === document.body) return null; const st = (x) => { const c = getComputedStyle(x); return c.outlineStyle !== 'none' && parseFloat(c.outlineWidth) > 0 || c.boxShadow !== 'none'; }; return { k: e.getAttribute('data-k'), seen: st(e) || (e.parentElement && st(e.parentElement)) || (e.nextElementSibling && st(e.nextElementSibling)), date: ['date', 'time', 'month'].includes(e.type), name: (e.getAttribute('aria-label') || e.innerText || e.id || e.tagName).slice(0, 40) }; })()`)) as { k: string | null; seen: boolean; date: boolean; name: string } | null;
        if (!at) { if (++out > 1) break; continue; }
        if (at.k !== null) {
          if (reached.has(at.k) && reached.size >= all.length) break;
          reached.add(at.k);
        }
        // Inside a date box the ring is on the part of it that is chosen, drawn by the browser.
        if (!at.seen && !at.date) wrong.push(`${path}: one cannot see that "${at.name.replace(/\s+/g, ' ')}" is chosen`);
      }
      stops += reached.size;
      const left = all.filter((_, i) => !reached.has(String(i)));
      if (left.length) wrong.push(`${path}: Tab does not reach ${left.slice(0, 5).map((x) => `"${x.replace(/\s+/g, ' ')}"`).join(', ')}`);
      // The first box this page opens, by Enter; Tab stays in it, Escape closes it and gives the place back.
      const names = (await p.evaluate("[...document.querySelectorAll('main button:not([disabled])')].filter((b) => b.checkVisibility()).map((b) => (b.getAttribute('aria-label') || b.innerText).trim()).filter((n) => /^(\\+|Add|New|Collect|Change|Did not|Edit|Correct|Move|Choose|Give)/.test(n))")) as string[];
      for (const name of [...new Set(names)].slice(0, 3)) {
        const b = p.getByRole('button', { name, exact: true }).locator('visible=true').first();
        if (!(await b.count())) continue;
        await b.focus();
        await p.keyboard.press('Enter');
        const box = p.locator('dialog[open]:visible, [role=dialog]:visible').first();
        if (!(await box.waitFor({ timeout: 700 }).then(() => true, () => false))) { await p.goto(path); await p.waitForLoadState('networkidle'); continue; }
        boxes += 1;
        for (let i = 0; i < 25; i++) await p.keyboard.press('Tab');
        if (!(await box.evaluate((d) => d.contains(d.ownerDocument.activeElement) || d.ownerDocument.activeElement === d.ownerDocument.body))) wrong.push(`${path} › ${name}: Tab leaves the box`);
        await p.keyboard.press('Escape');
        if (await box.waitFor({ state: 'hidden', timeout: 1500 }).then(() => false, () => true)) wrong.push(`${path} › ${name}: Escape does not close the box`);
        else if (!(await b.evaluate((x) => x === x.ownerDocument.activeElement))) wrong.push(`${path} › ${name}: the place is lost after closing`);
        await p.goto(path);
        await p.waitForLoadState('networkidle');
      }
    }
    await p.context().close();
    console.log(`[gate] ${who}: ${stops} places reached with Tab, ${boxes} boxes opened and closed by keyboard`);
    expect([...new Set(wrong)]).toEqual([]);
  }, 400_000);
});

describe('C-32: when the server does not answer', () => {
  it('every page says so with "Try again", and comes back when it is pressed', async () => {
    const wrong: string[] = [];
    let tried = 0;
    const jobs = (['admin', 'manager'] as const).flatMap((who) => PAGES()[who].map((path) => ({ who, path })));
    for (const { who, path } of jobs) {
      // The help page of an old address and a blank form need nothing from the server.
      const p = await ui.open(DEMO[who].phone, '/profile', 1440);
      let asked = 0;
      let broken = true;
      await p.route('**/api/v1/**', async (r) => {
        // The bell in the top bar asks this on every page but the dashboard; its own failure is checked in screens-look.
        if (path !== '/' && /\/dashboard\/work$/.test(r.request().url())) return r.fallback();
        if (!broken || r.request().method() !== 'GET' || /\/auth\/|\/attendance\/me$/.test(r.request().url())) return r.fallback();
        asked++;
        await r.fulfill({ status: 500, contentType: 'application/problem+json', body: JSON.stringify({ code: 'internal', title: 'DUMMY fault', status: 500, request_id: 'dummy' }) });
      });
      await p.goto(path);
      await p.waitForLoadState('networkidle');
      if (!asked) { await p.context().close(); continue; }
      tried++;
      const again = p.getByRole('button', { name: 'Try again' });
      if (!(await again.count())) { wrong.push(`${who} ${path}: no "Try again" (${(await p.locator('main').innerText()).replace(/\s+/g, ' ').slice(0, 90)})`); await p.context().close(); continue; }
      broken = false;
      for (let i = 0; i < 8 && (await again.count()); i++) { await again.first().click({ timeout: 3000 }).catch(() => undefined /* gone by itself: checked below */); await p.waitForLoadState('networkidle'); await p.waitForTimeout(60); }
      if (await again.count()) wrong.push(`${who} ${path}: still broken after "Try again"`);
      await p.context().close();
    }
    console.log(`[gate] ${tried} pages without the server`);
    expect(tried).toBeGreaterThan(40);
    expect(wrong).toEqual([]);
  }, 300_000);
});
