// Drives the real UI and saves the Slice 1 gate screenshots (360 px and 1280 px).
// Usage: BASE_URL=http://localhost:8080 node scripts/screenshots.mjs <out-dir>
// Needs the DUMMY demo data (development or staging only).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';

// The machine's own Playwright install (CI installs it the same way); not a project dependency.
const { chromium } = createRequire(import.meta.url)('playwright');

const BASE = process.env.BASE_URL ?? 'http://localhost:5173';
const OUT = process.argv[2] ?? 'screenshots';
const PASSWORD = 'Dummy-Passw0rd-2026'; // DUMMY demo password, development only
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();
const shots = [];
async function shoot(page, name) {
  const file = join(OUT, `${name}.png`);
  await page.waitForLoadState('networkidle');
  await page.screenshot({ path: file, fullPage: true });
  shots.push(file);
}
async function signIn(page, phone) {
  await page.goto(`${BASE}/login`);
  await page.getByLabel('Mobile number or email').fill(phone);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

// ---- Admin, desktop 1280 ----
const adminCtx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
const a = await adminCtx.newPage();
await signIn(a, '9000000001');
await a.waitForURL(`${BASE}/`);
await shoot(a, 'admin-1280-home');
for (const [path, name] of [['/settings/branches', 'branches'], ['/agents', 'agents'], ['/settings/system', 'system-settings'], ['/agents/assignments', 'assignments']]) {
  await a.goto(`${BASE}${path}`);
  await shoot(a, `admin-1280-${name}`);
}

// ---- Admin, phone 360 (drawer) ----
await a.setViewportSize({ width: 360, height: 780 });
await a.goto(`${BASE}/settings/branches`);
await shoot(a, 'admin-360-branches');
await a.getByRole('button', { name: 'Open menu' }).click();
await shoot(a, 'admin-360-drawer');

// ---- Admin at 1024 (icon rail) ----
await a.setViewportSize({ width: 1024, height: 700 });
await a.goto(`${BASE}/agents`);
await shoot(a, 'admin-1024-icon-rail');

// ---- Agent ----
const agentCtx = await browser.newContext({ viewport: { width: 360, height: 780 }, deviceScaleFactor: 2 });
const g = await agentCtx.newPage();
await g.goto(`${BASE}/login`);
await shoot(g, 'login-360');
await signIn(g, '9000000002');
await g.waitForURL(`${BASE}/`);
await shoot(g, 'agent-360-home');
await g.getByRole('link', { name: 'More' }).click();
await shoot(g, 'agent-360-more');
await g.setViewportSize({ width: 1280, height: 800 });
await g.goto(`${BASE}/`);
await shoot(g, 'agent-1280-home');
// An agent opening an admin page gets "not found", never the data.
await g.goto(`${BASE}/settings/system`);
await g.getByText('Page not found').waitFor();
await shoot(g, 'agent-1280-admin-page-blocked');

await browser.close();
console.log(shots.join('\n'));
