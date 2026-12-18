// Slice 4 screen check: Settings > Document templates as the DUMMY Admin, at 360 px and at desktop width.
// Lists the loaded drafts, opens the sandboxed DUMMY preview, makes a PDF preview, and shows that
// the Tamil undertaking cannot be activated while its text is PENDING. Activates nothing.
// Runs against the local Compose stack from a fresh start (the admin has not set up TOTP yet).
// Usage: node tests/e2e/templates-screen.mjs [baseUrl] [screenshotDir]
import { createRequire } from 'node:module';
import { createHmac } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const here = dirname(fileURLToPath(import.meta.url));
const base = process.argv[2] ?? 'http://127.0.0.1:8080';
const shots = process.argv[3] ?? join(here, 'screenshots');
mkdirSync(shots, { recursive: true });

const ADMIN = { identifier: '9000000001', password: 'Dummy-Passw0rd-2026' }; // DUMMY demo login
const log = (m) => console.log(`[templates] ${m}`);

function base32Decode(s) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const c of s.replace(/=+$/, '').toUpperCase()) bits += alphabet.indexOf(c).toString(2).padStart(5, '0');
  const out = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(out);
}
function totp(secret) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const mac = createHmac('sha1', secret).update(msg).digest();
  const o = mac[mac.length - 1] & 0x0f;
  return String((((mac[o] & 0x7f) << 24) | (mac[o + 1] << 16) | (mac[o + 2] << 8) | mac[o + 3]) % 1_000_000).padStart(6, '0');
}

/** Calls the API from inside the page, so the browser keeps the session cookie as it would for a user. */
async function api(page, method, path, csrf, body) {
  const r = await page.evaluate(async ([method, url, csrf, body]) => {
    const res = await fetch(url, { method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json', ...(csrf ? { 'X-CSRF-Token': csrf } : {}) }, body: JSON.stringify(body) });
    return { status: res.status, text: await res.text() };
  }, [method, `/api/v1${path}`, csrf, body]);
  if (r.status >= 300) throw new Error(`${method} ${path}: ${r.status} ${r.text}`);
  return r.text ? JSON.parse(r.text).data : null;
}

/** Signs the admin in (first sign-in sets up TOTP), so the browser context holds the session. */
async function signIn(ctx) {
  const page = await ctx.newPage();
  await page.goto(`${base}/login`);
  const s = await api(page, 'POST', '/auth/login', null, ADMIN);
  if (s.challenge_id) throw new Error('admin already has TOTP from an earlier run; start the stack fresh (dev:down, dev:up)');
  if (s.mfa_setup_required) {
    const setup = await api(page, 'POST', '/auth/mfa/setup', s.csrf_token, {});
    await api(page, 'POST', '/auth/mfa/setup', s.csrf_token, { code: totp(base32Decode(setup.secret)) });
    log('admin TOTP set up');
  }
  await page.close();
}

let n = 0;
async function shot(page, name, width) {
  const file = join(shots, `${String(++n).padStart(2, '0')}-${name}.png`);
  await page.screenshot({ path: file, fullPage: true });
  const overflow = await page.evaluate(() => document.scrollingElement.scrollWidth - window.innerWidth);
  if (overflow > 0) throw new Error(`${name}: page is ${overflow}px wider than the ${width}px screen`);
  log(`screenshot ${file} (no horizontal overflow)`);
}

const browser = await chromium.launch();
try {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
  await signIn(ctx);
  for (const [label, viewport] of [['desktop', { width: 1280, height: 900 }], ['360px', { width: 360, height: 740 }]]) {
    const page = await ctx.newPage();
    await page.setViewportSize(viewport);
    page.on('pageerror', (e) => { throw e; });
    await page.goto(`${base}/settings/templates`);
    await page.getByRole('heading', { name: 'Document templates' }).waitFor();
    const codes = await page.locator('td button[aria-pressed]').allInnerTexts();
    log(`${label}: ${codes.length} templates listed`);
    if (codes.length !== 12) throw new Error(`expected 12 templates, saw ${codes.length}`);

    await page.getByRole('button', { name: /^INCOME_GEN_APPLICATION/ }).click();
    const frame = page.frameLocator('iframe[title^="DUMMY preview of INCOME_GEN_APPLICATION"]');
    await frame.getByText('APPLICATION FOR INCOME GENERATION LOAN').waitFor();
    const sandbox = await page.locator('iframe[title^="DUMMY preview"]').getAttribute('sandbox');
    log(`${label}: preview frame loaded, sandbox="${sandbox}"`);
    if (sandbox !== '') throw new Error('preview frame is not fully sandboxed');
    await page.getByRole('button', { name: 'Activate version 1' }).waitFor();
    if (label === 'desktop') {
      await page.getByRole('button', { name: 'Make PDF preview' }).click();
      await page.getByRole('link', { name: 'Save PDF preview' }).waitFor();
      log('desktop: PDF preview made');
    }
    await shot(page, `${label}-application-preview`, viewport.width);

    await page.getByRole('button', { name: /^TAMIL_UNDERTAKING/ }).click();
    const reason = page.getByRole('status').filter({ hasText: 'PENDING' });
    await reason.waitFor();
    log(`${label}: undertaking -> "${(await reason.innerText()).trim()}"`);
    if (await page.getByRole('button', { name: /^Activate version/ }).count()) throw new Error('undertaking offers activation');
    await shot(page, `${label}-undertaking-blocked`, viewport.width);
    await page.close();
  }
  log('done');
} finally {
  await browser.close();
}
