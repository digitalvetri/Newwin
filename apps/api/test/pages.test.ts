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

describe.each(['admin', 'manager', 'credit', 'agentA'] as const)('%s', (who) => {
  it('opens every page at 375, 768 and 1440 px', async () => {
    const wrong: string[] = [];
    for (const path of PAGES()[who]) {
      const p = await ui.open(DEMO[who].phone, '/profile', 1440);
      p.on('console', (m) => { if (m.type() === 'error') wrong.push(`${path}: console ${m.text().slice(0, 160)}`); });
      p.on('pageerror', (e) => wrong.push(`${path}: ${String(e).slice(0, 160)}`));
      await p.goto(path);
      await p.waitForLoadState('networkidle');
      for (const width of [1440, 768, 375]) {
        await p.setViewportSize({ width, height: width < 500 ? 812 : 900 });
        await p.waitForTimeout(120);
        const over = await p.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth');
        if ((over as number) > 1) wrong.push(`${path} at ${width}: ${over} px too wide`);
        await shot(p, `${who}${path.replace(/[0-9a-f-]{36}/g, 'id').replace(/\//g, '-')}-${width}`);
      }
      const text = await p.locator('body').innerText();
      for (const bad of [/\bundefined\b/, /\bnull\b/, /\bNaN\b/, /Something went wrong/, /\[object/, /\bagents?\b/i, /\bQ-\d+\b/, /\b20\d\d-\d\d-\d\d\b/, /§/]) if (bad.test(text)) wrong.push(`${path}: shows ${bad} (${(new RegExp(`.{0,40}${bad.source}.{0,20}`, bad.flags).exec(text) ?? [''])[0]})`);
      await p.context().close();
    }
    expect(wrong).toEqual([]);
  }, 240_000);
});
