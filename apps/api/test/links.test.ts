/**
 * A5 step 16 of docs/NEWWIN_FINAL.md: a person of each role presses every link and every button of
 * every page they can reach, and every button of the boxes that open. Nothing may lead nowhere: no
 * missing page, no silent button, no refusal of something the page offered, no programmer's word.
 * DUMMY data only.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminSession, agentSession, DEMO, officeSession, ownerQuery, startHarness, startPdfService, type Harness } from './harness';
import { completeCustomer, holdTraining, makeSale, startReview } from './loan-fixtures';
import { reportData } from './report-fixtures';
import { startScreens, type Page, type Screens } from './screens';

let h: Harness;
let ui: Screens;
let pdf: Awaited<ReturnType<typeof startPdfService>>;

beforeAll(async () => {
  pdf = await startPdfService();
  h = await startHarness('api_links', { pdf: { url: pdf.url, timeoutMs: 30_000 } });
  const s = { admin: await adminSession(h), agentA: await agentSession(h, 'agentA'), credit: await officeSession(h, 'credit') };
  const manager = await officeSession(h, 'manager');
  await reportData(h, s);
  const [product] = await ownerQuery(h, "SELECT id FROM loan_products WHERE code = 'DUMMY-GROUP'");
  // One application at each step: at the GRT, at the approver, being read by the approver.
  for (const [n, step] of (['grt', 'queue', 'review'] as const).entries()) {
    const members = [];
    for (const m of ['One', 'Two', 'Three', 'Four', 'Five']) members.push({ id: (await completeCustomer(h, `DUMMY ${m} ${step}`, `L${n}`)).id, amount: '10000.00', times: 10 });
    const sale = await makeSale(h, manager, { productId: product.id, name: `DUMMY Links ${step}`, members });
    if (step !== 'grt') await holdTraining(h, sale.groupId);
    if (step === 'review') await startReview(h, s.admin, sale.appId);
  }
  ui = await startScreens(h);
}, 300_000);
afterAll(async () => {
  await ui?.close();
  await pdf?.close();
  await h?.close();
});

const PRESS = 'button:not([disabled]):not([aria-disabled=true]), [role=tab]:not([aria-selected=true]), summary';
const BAD = [/\bundefined\b/, /\bnull\b/, /\bNaN\b/, /\[object/, /\bQ-\d+\b/, /§/, /\{\{/, /Something went wrong/i, /page (was |is )?not found/i, /no such page/i];
const pattern = (path: string) => path.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id').replace(/NW[A-Z]*-[A-Z0-9-]+/g, ':no').replace(/=\d{4}-\d\d(-\d\d)?/g, '=:day');
/** Two buttons that differ only in the person or the amount are the same button. */
const kind = (name: string) => name.replace(/DUMMY( [A-Z][\w.]*)+/g, 'X').replace(/NW[A-Z]*-[A-Z0-9-]+/g, 'N').replace(/[\d₹,.:]+/g, '#').replace(/\s+/g, ' ').trim();
/** Everything a person could notice: words, what is open or chosen, where the cursor is. */
const LOOK = `(() => JSON.stringify([location.href, document.title, document.body.innerText, document.activeElement?.id + document.activeElement?.tagName + (document.activeElement?.getAttribute('aria-label') ?? ''),
  [...document.querySelectorAll('[aria-expanded],[aria-pressed],[aria-checked],[aria-selected],[open]')].map((e) => [e.ariaExpanded, e.ariaPressed, e.ariaChecked, e.ariaSelected, e.hasAttribute('open')].join()).join('|'),
  document.querySelectorAll('input,select,textarea,img,svg').length, [...document.querySelectorAll('input,select,textarea')].map((e) => e.value + e.checked + e.type).join('|'), scrollY]))()`;

class Walk {
  wrong = new Set<string>();
  pressed = 0;
  pages = 0;
  constructor(private readonly phone: string) {}

  private listen(p: Page, where: () => string) {
    p.on('pageerror', (e) => this.wrong.add(`${where()}: page error ${String(e).slice(0, 140)}`));
    p.on('response', (r) => {
      const u = new URL(r.url());
      if (r.status() === 403 || r.status() === 404 || r.status() >= 500) this.wrong.add(`${where()}: ${r.status()} ${r.request().method()} ${pattern(u.pathname)}`);
    });
  }
  private async words(p: Page, where: string) {
    const text = await p.locator('body').innerText();
    for (const b of BAD) if (b.test(text)) this.wrong.add(`${where}: shows ${b} (${new RegExp(`.{0,30}${b.source}.{0,30}`, b.flags).exec(text)?.[0]})`);
    if (text.trim().length < 40) this.wrong.add(`${where}: an empty page`);
  }
  private async calm(p: Page) {
    await p.waitForLoadState('networkidle').catch(() => undefined);
    await p.waitForTimeout(120);
  }
  private buttons(p: Page) {
    const top = `(() => { const d = [...document.querySelectorAll('dialog[open],[role=dialog]')].filter((x) => x.checkVisibility()).at(-1); return [...(d ?? document).querySelectorAll('${PRESS}')].map((b, i) => ({ i, name: (b.getAttribute('aria-label') || b.innerText || b.title || '').trim(), seen: b.checkVisibility() && b.getBoundingClientRect().width > 0 })).filter((b) => b.seen); })()`;
    return p.evaluate(top) as Promise<{ i: number; name: string }[]>;
  }
  private press(p: Page, name: string) {
    return p.evaluate(`((name) => { document.querySelectorAll('[data-press]').forEach((x) => x.removeAttribute('data-press')); const d = [...document.querySelectorAll('dialog[open],[role=dialog]')].filter((x) => x.checkVisibility()).at(-1); const b = [...(d ?? document).querySelectorAll('${PRESS}')].find((x) => x.checkVisibility() && (x.getAttribute('aria-label') || x.innerText || x.title || '').trim() === name); if (!b) return false; b.setAttribute('data-press', '1'); return true; })(${JSON.stringify(name)})`) as Promise<boolean>;
  }
  /** Presses one button as a person does and says whether anything at all was noticed. */
  private async try(p: Page, name: string, where: string): Promise<boolean> {
    if (!(await this.press(p, name))) return false;
    let seen = false;
    const yes = () => { seen = true; };
    p.context().on('page', yes);
    p.on('filechooser', yes);
    p.on('download', yes);
    const before = await p.evaluate(LOOK);
    const b = p.locator('[data-press="1"]').first();
    await b.click({ timeout: 4000 }).catch((e: Error) => this.wrong.add(`${where}: cannot be pressed (${/intercepts pointer events/.test(e.message) ? 'something lies over it' : e.message.split('\n')[0]})`));
    this.pressed += 1;
    for (let i = 0; i < 12 && !seen; i++) { await p.waitForTimeout(60); if ((await p.evaluate(LOOK).catch(() => '')) !== before) seen = true; }
    await this.calm(p);
    if (!seen) this.wrong.add(`${where}: nothing happens`);
    await this.words(p, where);
    for (const x of p.context().pages()) if (x !== p) await x.close().catch(() => undefined);
    return true;
  }

  async go(start: string[], hands: number) {
    const known = new Set<string>();
    const queue: string[] = [];
    const add = (path: string) => { const k = pattern(path); if (!known.has(k)) { known.add(k); queue.push(path); } };
    start.forEach(add);
    let busy = 0;
    const work = async () => {
      let at = '';
      const p = await ui.open(this.phone, '/profile', 1280);
      this.listen(p, () => at);
      while (queue.length || busy) {
        const path = queue.shift();
        if (!path) { await p.waitForTimeout(200); continue; }
        busy += 1;
        try {
          at = pattern(path);
          await p.goto(path);
          await this.calm(p);
          this.pages += 1;
          if (process.env.LINKS_LIST) console.log(`WALK ${new Date().toISOString().slice(14, 19)} ${this.pages} of ${known.size}, ${this.pressed} pressed: ${at}`);
          await this.words(p, at);
          const links = async () => { for (const l of (await p.evaluate("[...document.querySelectorAll('a[href]')].filter((a) => a.origin === location.origin && !a.pathname.startsWith('/api')).map((a) => a.pathname + a.search)")) as string[]) add(l); };
          await links();
          const done = new Set<string>();
          for (const b of await this.buttons(p)) {
            if (!b.name) { this.wrong.add(`${at}: a button without a name`); continue; }
            if (/^Sign out/i.test(b.name) || done.has(kind(b.name))) continue;
            done.add(kind(b.name));
            const where = `${pattern(path)} › ${kind(b.name)}`;
            at = where;
            await p.goto(path);
            await this.calm(p);
            if (!(await this.try(p, b.name, where))) continue;
            await links();
            const now = new URL(p.url());
            add(now.pathname + now.search);
            // The box it opened: each of its buttons, opened again for each.
            const box = await p.locator('dialog[open]:visible, [role=dialog]:visible').count();
            if (!box) continue;
            const inner = (await this.buttons(p)).filter((x, i, all) => x.name && all.findIndex((y) => kind(y.name) === kind(x.name)) === i);
            for (const x of inner) {
              at = `${where} › ${kind(x.name)}`;
              await p.goto(path);
              await this.calm(p);
              if (!(await this.press(p, b.name))) break;
              await p.locator('[data-press="1"]').first().click().catch(() => undefined);
              await this.calm(p);
              await this.try(p, x.name, at);
            }
          }
        } catch (e) {
          this.wrong.add(`${at}: ${String((e as Error).message).split('\n')[0]}`);
        } finally { busy -= 1; }
      }
      await p.context().close();
    };
    await Promise.all(Array.from({ length: hands }, work));
    return [...known].sort();
  }
}

describe.each(['admin', 'manager', 'credit', 'agentA'] as const)('%s', (who) => {
  it('every link and every button leads somewhere', async () => {
    const w = new Walk(DEMO[who].phone);
    const pages = await w.go(['/', '/more', '/profile'], 4);
    console.log(`[gate] ${who}: ${w.pages} pages, ${w.pressed} buttons pressed\n${process.env.LINKS_LIST ? pages.join('\n') : ''}`);
    expect(w.pressed).toBeGreaterThan(20);
    expect([...w.wrong].sort()).toEqual([]);
  }, 1_800_000);
});
