/**
 * NEWWIN_FINAL A5 step 17: 5,000 made-up customers and 2,000 loans. Every list, the dashboard, search and every
 * report is opened in the real browser and timed until its rows are on the screen, with nothing still loading.
 * Pages under 2 seconds, reports under 3. DUMMY people only, copied by SQL in this test's own throw-away database.
 */
import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { REPORT_CODES, REPORTS } from '@newwin/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminSession, agentSession, DEMO, officeSession, ownerQuery, startHarness, type Harness, type Session } from './harness';
import { activeGroupLoans, activeIndividualLoan, completeCustomer, csrf } from './loan-fixtures';
import { shot, startScreens, type Page, type Screens } from './screens';

const DAY = 86_400_000;
let h: Harness;
let ui: Screens;
const one = async (sql: string, params: unknown[] = []) => Number(Object.values((await ownerQuery(h, sql, params))[0]!)[0]);
const say = (line: string) => {
  console.log(`[gate] step 17 ${line}`);
  if (process.env.TIMINGS) appendFileSync(process.env.TIMINGS, `${line}\n`);
};

/** The tables of a customer, a sale and a loan, parents first. */
const TABLES = [
  'customers', 'groups', 'loan_applications', 'application_members', 'loans', 'customer_addresses', 'customer_identifiers', 'nominees', 'co_borrowers', 'income_assessments', 'consent_records', 'customer_documents',
  'group_members', 'group_leaders', 'agent_assignments', 'sales_drafts', 'loan_members', 'loan_cycles', 'loan_terms', 'repayment_schedules', 'repayment_instalments', 'disbursements', 'disbursement_transactions', 'payments', 'payment_allocations',
  'collection_receipts', 'loan_ledger', 'savings_ledger', 'approvals', 'approval_history', 'application_documents', 'verifications', 'grt_members', 'grt_dates', 'followups', 'collection_assignments', 'generated_documents', 'walk_ins',
];

/**
 * Copies everything that hangs on the given IDs `times` times. Each copy gets its own IDs, numbers, phone numbers,
 * center and dates moved by up to 13 days. Triggers are off for this: a copy is as valid as the first.
 */
async function copies(roots: string[], times: number, mark: string) {
  const cols = await ownerQuery(h, "SELECT table_name AS t, column_name AS c, data_type AS d FROM information_schema.columns WHERE table_schema = 'public' AND table_name = ANY($1) AND is_generated = 'NEVER' AND is_identity = 'NO' ORDER BY ordinal_position", [TABLES]);
  const single = new Set((await ownerQuery(h, "SELECT t.relname || '.' || a.attname AS k FROM pg_index i JOIN pg_class t ON t.oid = i.indrelid JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = i.indkey[0] WHERE i.indisunique AND i.indnkeyatts = 1")).map((x) => x.k as string));
  const ids = new Set(roots);
  const steps: string[] = [];
  for (const t of TABLES) {
    const own = cols.filter((c) => c.t === t);
    const uuids = own.filter((c) => c.d === 'uuid').map((c) => c.c as string);
    const where = `(${uuids.map((c) => `t.${c} = ANY($1)`).join(' OR ')})`;
    const key = uuids.includes('id');
    const found = await ownerQuery(h, `SELECT ${key ? 't.id' : '1 AS id'} FROM ${t} t WHERE ${where}`, [[...ids]]);
    if (!found.length) continue;
    if (key) for (const f of found) ids.add(f.id as string);
    const value = (c: { c: string; d: string }) => {
      const x = `t.${c.c}`;
      if (c.c === 'branch_id') return `(SELECT ids[1 + n % 2] FROM bulk_branches)`;
      if (c.c === 'center_id') return `CASE WHEN ${x} IS NULL THEN NULL ELSE (SELECT ids[1 + n % 40] FROM bulk_centers) END`;
      if (c.c === 'agent_id' && t === 'agent_assignments') return `(SELECT ids[1 + (n / 2) % 2] FROM bulk_agents)`;
      if (c.c === 'client_uuid') return `md5(${x}::text || n || '${mark}')::uuid`;
      if (c.d === 'uuid') return `CASE WHEN ${x} IN (SELECT id FROM bulk_ids) THEN md5(${x}::text || n || '${mark}')::uuid ELSE ${x} END`;
      if (c.c === 'full_name') return `'DUMMY Many ' || substr(md5(${x} || n || '${mark}'), 1, 6) || ' ' || n`;
      if (c.c === 'primary_mobile') return `'7' || lpad((abs(hashtext(${x} || n || '${mark}')) % 1000000000)::text, 9, '0')`;
      if (c.c === 'due_date' || c.c === 'value_date') return `${x} - n % 14`;
      if (c.d === 'text' && c.c === 'blind_index') return `md5(${x} || n || '${mark}') || md5(n || ${x})`;
      if (c.d === 'bytea' && c.c === 'blind_index') return `sha256(${x} || convert_to(n || '${mark}', 'UTF8'))`;
      if (c.d === 'text' && (single.has(`${t}.${c.c}`) || c.c === 'name')) return `${x} || '-${mark}' || n`;
      return x;
    };
    steps.push(`INSERT INTO ${t} (${own.map((c) => c.c).join(', ')}) SELECT ${own.map((c) => value(c as { c: string; d: string })).join(', ')} FROM ${t} t CROSS JOIN generate_series(1, ${times}) n WHERE ${where.replaceAll('$1', `ARRAY(SELECT id FROM bulk_ids)`)}`);
  }
  await ownerQuery(h, [
    'BEGIN', 'SET LOCAL session_replication_role = replica',
    // The rows to copy: the first ones, never a copy.
    'CREATE TEMP TABLE bulk_ids (id uuid PRIMARY KEY) ON COMMIT DROP', `INSERT INTO bulk_ids SELECT unnest('{${[...ids].join(',')}}'::uuid[])`,
    `CREATE TEMP TABLE bulk_branches ON COMMIT DROP AS SELECT ARRAY['${h.ids.branch1}', '${h.ids.branch2}']::uuid[] AS ids`,
    `CREATE TEMP TABLE bulk_agents ON COMMIT DROP AS SELECT ARRAY['${h.ids.agentA}', '${h.ids.agentB}']::uuid[] AS ids`,
    "CREATE TEMP TABLE bulk_centers ON COMMIT DROP AS SELECT array_agg(id ORDER BY substr(code, 5)::int) AS ids FROM centers WHERE code LIKE 'BULK%'",
    ...steps, 'COMMIT',
  ].join(';\n'));
}

const post = async (s: Session, path: string, body: object) => {
  const r = await s.agent.post(`/api/v1${path}`).set(csrf(s)).set('Idempotency-Key', randomUUID()).send(body);
  expect(r.status, `${path} ${r.text}`).toBeLessThan(300);
  return r.body.data;
};

beforeAll(async () => {
  h = await startHarness('api_break_speed');
  const s = { admin: await adminSession(h), agentA: await agentSession(h, 'agentA') };
  const credit = await officeSession(h, 'credit');
  // 40 centers; branch n % 2 has the centers n % 40 with the same rest.
  await ownerQuery(h, `INSERT INTO centers (branch_id, code, name) SELECT CASE WHEN n % 2 = 0 THEN $1::uuid ELSE $2::uuid END, 'BULK' || n, 'DUMMY Center ' || n FROM generate_series(0, 39) n`, [h.ids.branch1, h.ids.branch2]);
  // Given 36 days ago: five weeks are due. Four people paid four, one paid two, one paid today.
  const given = new Date(Date.now() - 36 * DAY);
  const at = (week: number) => new Date(given.getTime() + week * 7 * DAY).toISOString();
  const g = await activeGroupLoans(h, s, { names: ['A', 'B', 'C', 'D', 'E'].map((x) => `DUMMY Speed ${x}`), amount: '10000.00', weeks: 10, disbursedAt: given.toISOString(), groupName: 'DUMMY Speed', prefix: 'SP' });
  const i = await activeIndividualLoan(h, s, { name: 'DUMMY Speed Alone', amount: '10000.00', weeks: 10, disbursedAt: given.toISOString(), prefix: 'SQ' });
  const pay = (loan: string, collected_at: string, amount = '1023.00') => post(credit, '/collections', { client_uuid: randomUUID(), loan_id: loan, amount, payment_mode: 'cash', collected_at });
  for (const [n, l] of [...g.loans, i.loan].entries()) for (let w = 1; w <= (n === 4 ? 2 : 4); w++) await pay(l.id, at(w));
  await pay(g.loans[0]!.id, new Date().toISOString(), '1073.00');
  // A part of what is due.
  await pay(g.loans[1]!.id, new Date().toISOString(), '500.00');
  await post(s.agentA, '/followups', { loan_id: g.loans[4]!.id, channel: 'phone', outcome: 'promise_to_pay', contacted_at: `${new Date(Date.now() - DAY).toISOString().slice(0, 10)}T11:00:00+05:30`, promised_date: new Date(Date.now() + 2 * DAY).toISOString().slice(0, 10), promised_amount: '1000.00' });
  const free = await completeCustomer(h, 'DUMMY Speed Free', 'SR');
  const walkIn = await post(s.agentA, '/walk-ins', { full_name: 'DUMMY Speed Walk In', date_of_birth: '1990-01-01', primary_mobile: '9876500900', branch_id: h.ids.branch1, consent: { notice_version: 'DUMMY-v1', language: 'ta', method: 'in_app' } });
  const [app] = await ownerQuery(h, 'SELECT application_id AS id, group_id FROM loans WHERE id = $1', [g.loans[0]!.id]);
  const people = await ownerQuery(h, 'SELECT customer_id AS id FROM loans WHERE id = ANY($1)', [g.loans.map((l) => l.id)]);
  await copies([app!.id, app!.group_id, ...people.map((x) => x.id), ...g.loans.map((l) => l.id)] as string[], 300, 'G');
  await copies([i.applicationId, i.customerId, i.loan.id], 500, 'P');
  await copies([free.id], 3000, 'F');
  await copies([walkIn.id], 1500, 'W');
  await ownerQuery(h, `INSERT INTO agent_assignments (agent_id, center_id, assigned_by, reason) SELECT CASE WHEN substr(code, 5)::int / 2 % 2 = 0 THEN $1::uuid ELSE $2::uuid END, id, $3, 'DUMMY speed' FROM centers WHERE code LIKE 'BULK%'`, [h.ids.agentA, h.ids.agentB, h.ids.adminId]);
  await ownerQuery(h, 'ANALYZE');
  ui = await startScreens(h);
}, 300_000);
afterAll(async () => { await ui?.close(); await h?.close(); });

/** Milliseconds from the address to the content: the words are there and nothing is loading any more. */
async function timed(p: Page, go: () => Promise<unknown>, words: string | RegExp): Promise<number> {
  const t = performance.now();
  await go();
  await p.locator('main').getByText(words).filter({ visible: true }).first().waitFor({ timeout: 20_000 });
  await p.waitForFunction("!document.querySelector('main [aria-busy=true]')", undefined, { timeout: 20_000 });
  return Math.round(performance.now() - t);
}

describe('5,000 customers and 2,000 loans', () => {
  it('are really there, for the office and for a Field Executive', async () => {
    const seen = async (id: string, sql: string) => one(sql, [id]);
    const [customers, loans, instalments, payments, walkIns] = [await one('SELECT count(*) FROM customers'), await one("SELECT count(*) FROM loans WHERE status = 'active'"), await one('SELECT count(*) FROM repayment_instalments'), await one("SELECT count(*) FROM payments WHERE status = 'posted'"), await one('SELECT count(*) FROM walk_ins')];
    say(`rows: ${customers} customers, ${loans} active loans, ${instalments} instalments, ${payments} payments, ${walkIns} walk-ins`);
    expect(customers).toBeGreaterThanOrEqual(5000);
    expect(loans).toBeGreaterThanOrEqual(2000);
    expect(instalments).toBeGreaterThanOrEqual(20_000);
    expect(payments).toBeGreaterThanOrEqual(7000);
    // A copied loan still points at its own copied customer, application, schedule and payments.
    expect(await one('SELECT count(*) FROM loans l LEFT JOIN customers c ON c.id = l.customer_id LEFT JOIN loan_applications a ON a.id = l.application_id LEFT JOIN repayment_schedules s ON s.loan_id = l.id AND s.is_current WHERE l.id <> ALL($1) AND (c.id IS NULL OR a.id IS NULL OR s.id IS NULL)', [[h.ids.loanViaCollection]])).toBe(0);
    expect(await one('SELECT count(DISTINCT customer_id) FROM loans')).toBeGreaterThanOrEqual(2000);
    expect(await seen(h.ids.agentA, 'SELECT count(*) FROM customers c JOIN agent_assignments a ON a.center_id = c.center_id AND a.effective_to IS NULL WHERE a.agent_id = $1')).toBeGreaterThan(2000);
  });

  const PAGES: [string, string, RegExp][] = [
    ['dashboard', '/', /₹[1-9]/],
    ['customers', '/customers', /DUMMY Many/],
    ['verification', '/verification', /DUMMY Many/],
    ['sales', '/sales', /DUMMY/],
    ['groups', '/sales/groups', /DUMMY Speed/],
    ['centers', '/sales/centers', /DUMMY Center/],
    ['grt', '/grt', /DUMMY|Nothing|No /],
    ['loans', '/disbursement/loans', /DUMMY Many/],
    ['disbursement, paid', '/disbursement?tab=paid', /DUMMY/],
    ['collection', '/collection', /DUMMY Many/],
    ['collection, collected', '/collection?tab=collected', /DUMMY Many/],
    ['collection, overdue', '/collection?tab=overdue', /DUMMY Many/],
    ['collection, part paid', '/collection?tab=part_paid', /DUMMY Many/],
    ['collection, promises', '/collection?tab=promises', /DUMMY Many/],
    ['customer search by name', '/customers?q=DUMMY Many a', /DUMMY Many/],
    ['collection search', '/collection?q=Many a', /DUMMY Many a/],
  ];
  for (const [who, phone] of [['Admin', DEMO.admin.phone], ['Branch Manager', DEMO.manager.phone], ['Field Executive', DEMO.agentA.phone]] as const) {
    it(`every list opens in less than 2 seconds: ${who}`, async () => {
      const p = await ui.open(phone, '/profile', who === 'Field Executive' ? 375 : 1280);
      const slow: string[] = [];
      for (const [name, path, words] of PAGES) {
        // Only the Admin and the Branch Credit Manager see payouts.
        if (path.startsWith('/disbursement?') && who !== 'Admin') continue;
        const ms = await timed(p, () => p.goto(path), words).catch(async (e: Error) => { await shot(p, `FAILED-speed-${who}-${name}`); slow.push(`${name}: ${e.message.split('\n')[0]}`); return -1; });
        say(`${who}, ${name}: ${ms} ms`);
        if (ms >= 2000) slow.push(`${name} ${ms} ms`);
      }
      await p.context().close();
      expect(slow).toEqual([]);
    }, 300_000);
  }

  it('typing in the search box finds a person in less than 2 seconds', async () => {
    // Another person each time, so the row of the search before cannot pass for the answer.
    const c = await ownerQuery(h, "SELECT full_name, customer_code, primary_mobile FROM customers WHERE full_name LIKE 'DUMMY Many % 3000' OR full_name LIKE 'DUMMY Many % 2999' OR full_name LIKE 'DUMMY Many % 2998' ORDER BY full_name");
    const p = await ui.open(DEMO.admin.phone, '/customers');
    const box = p.getByLabel('Search by name, customer ID or mobile');
    await box.waitFor();
    for (const [n, by] of (['full_name', 'customer_code', 'primary_mobile'] as const).entries()) {
      const ms = await timed(p, async () => { await box.fill(c[n]![by] as string); await box.press('Enter'); }, c[n]!.full_name as string);
      say(`Admin, customer search by ${by}: ${ms} ms`);
      expect(await p.locator('main tbody tr').count(), by).toBe(1);
      expect(ms, by).toBeLessThan(2000);
    }
    await p.context().close();
  }, 60_000);

  it('a slow answer to the question before never covers the new list', async () => {
    const p = await ui.open(DEMO.admin.phone, '/profile');
    await p.route((u) => u.pathname.endsWith('/api/v1/customers') && !u.searchParams.has('q'), async (r) => { const answer = await r.fetch(); await new Promise((done) => setTimeout(done, 1500)); await r.fulfill({ response: answer }).catch(() => undefined); });
    await p.goto('/customers');
    await p.getByLabel('Search by name, customer ID or mobile').fill('DUMMY Speed Alone');
    const late = p.waitForResponse((r) => r.url().endsWith('/customers?limit=50'));
    await p.getByRole('button', { name: 'Search', exact: true }).click();
    await p.locator('main tbody').getByText('DUMMY Speed Alone').waitFor();
    await late;
    await p.waitForTimeout(500);
    expect(await p.locator('main tbody tr').count()).toBe(1);
    await p.context().close();
  }, 30_000);

  for (const [who, phone] of [['Admin', DEMO.admin.phone], ['Field Executive', DEMO.agentA.phone]] as const) {
    it(`every report opens in less than 3 seconds: ${who}`, async () => {
      const p = await ui.open(phone, '/reports');
      await p.locator('main').getByRole('link').first().waitFor();
      const mine = await p.locator('main a[href^="/reports/"]').evaluateAll((all) => all.map((a) => (a as unknown as { getAttribute: (n: string) => string }).getAttribute('href').split('/').pop()!));
      const codes = REPORT_CODES.filter((c) => mine.some((m) => m.startsWith(c)));
      if (who === 'Admin') expect(codes).toHaveLength(REPORT_CODES.length);
      const slow: string[] = [];
      for (const code of codes) {
        const t = performance.now();
        await p.goto(`/reports/${code}${REPORTS[code].period ? `?from=${new Date(Date.now() - 60 * DAY).toISOString().slice(0, 10)}&to=${new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)}` : ''}`);
        const ok = await p.getByRole('list', { name: 'Main figures' }).waitFor({ timeout: 20_000 }).then(() => p.waitForFunction("!document.querySelector('main [aria-busy=true]')", undefined, { timeout: 20_000 })).then(() => true, () => false);
        const ms = Math.round(performance.now() - t);
        const rows = await p.locator('main tbody tr').count();
        say(`${who}, report ${code}: ${ms} ms, ${rows} rows on the page`);
        if (!ok) await shot(p, `FAILED-speed-report-${code}`);
        if (!ok || ms >= 3000) slow.push(`${code} ${ms} ms`);
      }
      await p.context().close();
      expect(slow).toEqual([]);
    }, 300_000);
  }
});
