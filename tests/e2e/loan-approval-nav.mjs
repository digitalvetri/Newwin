// Sidebar: "Loan Approval" opens the approval queue itself; there is no separate "Queue" item, and
// "Interest policies" stays listed under it. Checked at 1280 px and in the 360 px menu, as DUMMY
// Admin 2. Run once on the old build with --before to take the comparison screenshots only.
// Usage: node tests/e2e/loan-approval-nav.mjs [baseUrl] [screenshotDir] [--before]
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const here = dirname(fileURLToPath(import.meta.url));
const base = process.argv[2] ?? 'http://127.0.0.1:8080';
const shots = process.argv[3] ?? join(here, 'screenshots-nav');
const before = process.argv.includes('--before');
mkdirSync(shots, { recursive: true });
const ADMIN2 = { identifier: '9000000004', password: 'Dummy-Passw0rd-2026' }; // DUMMY demo login
const tag = before ? 'before' : 'after';
const log = (m) => console.log(`[nav] ${m}`);
// Menu colours fade for 0.15 s after a page change; wait so a screenshot shows the settled state.
const settle = (page) => page.waitForTimeout(400);

async function post(page, path, body, csrf) {
  const r = await page.evaluate(async ([url, body, csrf]) => {
    const res = await fetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', ...(csrf ? { 'X-CSRF-Token': csrf } : {}) }, body: JSON.stringify(body) });
    return { status: res.status, text: await res.text() };
  }, [`/api/v1${path}`, body, csrf]);
  if (r.status >= 300) throw new Error(`POST ${path}: ${r.status} ${r.text}`);
  return JSON.parse(r.text).data;
}

/** Signs in with the password only (decision 0010 removed MFA). */
async function signIn(page) {
  await page.goto(`${base}/login`);
  await post(page, '/auth/login', ADMIN2);
}

const browser = await chromium.launch();
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => { throw e; });
  log('signing in Admin 2');
  await signIn(page);
  await page.goto(`${base}/`);
  const nav = page.getByRole('navigation', { name: 'Main' }).first();
  await nav.getByRole('link', { name: 'Loan Approval' }).click();
  await page.waitForURL(`${base}/approval`);
  const items = (await nav.getByRole('link').allInnerTexts()).map((t) => t.trim());
  console.log(`[gate] ${tag}: sidebar links: ${items.join(' | ')}`);
  const rows = await page.locator('tbody tr').count();
  console.log(`[gate] ${tag}: "Loan Approval" opened ${new URL(page.url()).pathname} with ${rows} application row(s); heading "${(await page.getByRole('heading', { level: 1 }).innerText()).trim()}"`);
  await page.mouse.move(900, 850);
  await settle(page);
  await page.screenshot({ path: join(shots, `${tag}-1280.png`) });
  if (!before) {
    if (items.includes('Queue')) throw new Error('"Queue" is still in the sidebar');
    if (!items.includes('Interest policies')) throw new Error('"Interest policies" is missing from the sidebar');
    if (rows < 1) throw new Error('expected at least one application in the queue');
    await nav.getByRole('link', { name: 'Interest policies' }).click();
    await page.waitForURL(`${base}/approval/policies`);
    log('"Interest policies" still opens /approval/policies');
  }

  await page.setViewportSize({ width: 360, height: 740 });
  await page.getByRole('button', { name: 'Open menu' }).click();
  const drawer = page.getByRole('dialog', { name: 'Menu' });
  await drawer.getByRole('link', { name: 'Loan Approval' }).waitFor();
  await settle(page);
  await page.screenshot({ path: join(shots, `${tag}-360-menu.png`) });
  const phoneItems = (await drawer.getByRole('link').allInnerTexts()).map((t) => t.trim());
  if (!before && phoneItems.includes('Queue')) throw new Error('"Queue" is still in the phone menu');
  await drawer.getByRole('link', { name: 'Loan Approval' }).click();
  await page.waitForURL(`${base}/approval`);
  console.log(`[gate] ${tag}: phone menu "Loan Approval" opened /approval`);
  await settle(page);
  await page.screenshot({ path: join(shots, `${tag}-360-queue.png`), fullPage: true });
  const overflow = await page.evaluate(() => document.scrollingElement.scrollWidth - window.innerWidth);
  console.log(`[gate] ${tag}: horizontal overflow at 360 px: ${overflow > 0 ? overflow : 0} px`);
  log('PASSED');
} finally {
  await browser.close();
}
