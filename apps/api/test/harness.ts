import { readAllTemplates } from '@newwin/documents';
import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import request from 'supertest';
import { DEMO, DEMO_PASSWORD, loadDemo, type DemoIds } from '../../../database/demo/demo';
import { setAppRolePassword } from '../../../database/src/migrate';
import { freshDatabase } from '../../../database/tests/helpers';
import { setSetting as commandSetSetting } from '../../../database/src/settings';
import { loadTemplates } from '../../../database/src/templates';
import { codesOfTicks, START_TICKS } from '@newwin/contracts';
import { buildApp, type BuiltApp } from '../src/app.factory';
import type { AppConfig } from '../src/config/config';

export { DEMO, DEMO_PASSWORD };

export function testConfig(overrides: Partial<AppConfig> = {}): Omit<AppConfig, 'database'> {
  return {
    env: 'test',
    port: 0,
    keys: { field: randomBytes(32), session: randomBytes(32), index: randomBytes(32) },
    providers: { aadhaar: 'mock', pan: 'mock', credit_bureau: 'mock', messaging: 'mock' },
    cookieSecure: false,
    trustProxy: false,
    argon2: { memoryCost: 19456, timeCost: 2 },
    files: { dir: mkdtempSync(join(tmpdir(), 'newwin-files-')) },
    ocr: { command: process.env.OCR_COMMAND ?? 'tesseract', timeoutMs: 20000 },
    pdfRender: { command: process.env.PDF_RENDER_COMMAND ?? 'pdftoppm', timeoutMs: 20000 },
    pdfText: { textCommand: process.env.PDF_TEXT_COMMAND ?? 'pdftotext', unlockCommand: process.env.PDF_UNLOCK_COMMAND ?? 'pdftocairo', timeoutMs: 20000 },
    aadhaarQr: { testSignerPem: null },
    // No pdf service unless a test starts one (startPdfService); port 9 refuses, so a render fails loudly.
    pdf: { url: process.env.PDF_SERVICE_URL ?? 'http://127.0.0.1:9', timeoutMs: 30000 },
    ...overrides,
  };
}

/**
 * The Field Executive starts with collections only (C-12). In the tests the Admin has also ticked
 * verification, customers, sales and reports for the role, as New Win may do on the Roles page, so
 * every rule about "only the customers given to them" is tested on those pages too. What the role
 * starts with is tested in users-roles.test.ts.
 */
export const FIELD_WITH_SALES = [...START_TICKS.FIELD_AGENT, 'verification.edit', 'verification.paid', 'customers.edit', 'sales.edit', 'reports.export'];

async function setRole(client: pg.ClientBase, code: string, ticks: string[], seesAll: boolean) {
  await client.query('DELETE FROM role_permissions WHERE role_id = (SELECT id FROM roles WHERE code = $1)', [code]);
  await client.query('INSERT INTO role_permissions (role_id, permission_code) SELECT r.id, c FROM roles r, unnest($2::text[]) c WHERE r.code = $1', [code, codesOfTicks(ticks, seesAll)]);
  await client.query('UPDATE roles SET sees_all = $2, edited_at = now() WHERE code = $1', [code, seesAll]);
}

/** Changes a system value the way DigitalVetri does on the server: no API can (C-15). */
export async function setSetting(h: Harness, key: string, value: unknown) {
  const c = new pg.Client({ connectionString: h.ownerUrl });
  await c.connect();
  try {
    await commandSetSetting(c, { key, value, by: 'DUMMY tester', reason: 'DUMMY test' });
  } finally {
    await c.end();
  }
}

export interface Harness {
  built: BuiltApp;
  ids: DemoIds;
  ownerUrl: string;
  appUrl: string;
  close: () => Promise<void>;
}

/** Fresh migrated, seeded database with DUMMY demo data; the API connects as the limited newwin_app role. */
export async function startHarness(prefix: string, overrides: Partial<AppConfig> = {}): Promise<Harness> {
  const db = await freshDatabase(prefix);
  const client = new pg.Client({ connectionString: db.url });
  await client.connect();
  const appPassword = randomBytes(18).toString('hex');
  await setAppRolePassword(client, appPassword);
  const ids = await loadDemo(client, 'test', () => undefined);
  await setRole(client, 'FIELD_AGENT', FIELD_WITH_SALES, false);
  await client.end();
  const appUrl = new URL(db.url);
  appUrl.username = 'newwin_app';
  appUrl.password = appPassword;
  const built = await buildApp({ ...testConfig(overrides), database: { connectionString: appUrl.toString(), port: 5432, database: '', user: '', ssl: false } } as AppConfig);
  return {
    built,
    ids,
    ownerUrl: db.url,
    appUrl: appUrl.toString(),
    close: async () => {
      await built.app.close();
      await built.db.destroy();
      await db.drop();
    },
  };
}

export interface Session {
  agent: ReturnType<typeof request.agent>;
  csrf: string;
  userId: string;
}

export async function login(h: Harness, identifier: string, password = DEMO_PASSWORD): Promise<{ status: number; body: any; agent: ReturnType<typeof request.agent> }> {
  const agent = request.agent(h.built.app.getHttpServer());
  const res = await agent.post('/api/v1/auth/login').send({ identifier, password });
  return { status: res.status, body: res.body, agent };
}

/** Signs in a demo agent. */
export async function agentSession(h: Harness, who: 'agentA' | 'agentB'): Promise<Session> {
  const r = await login(h, DEMO[who].phone);
  if (r.status !== 200) throw new Error(`agent login failed: ${r.status} ${JSON.stringify(r.body)}`);
  return { agent: r.agent, csrf: r.body.data.csrf_token, userId: r.body.data.user.id };
}

/** Signs in a demo admin (password only: decision 0010 removed MFA). */
export async function adminSession(h: Harness, phone: string = DEMO.admin.phone): Promise<Session> {
  const r = await login(h, phone);
  if (r.status !== 200) throw new Error(`admin login failed: ${r.status} ${JSON.stringify(r.body)}`);
  return { agent: r.agent, csrf: r.body.data.csrf_token, userId: r.body.data.user.id };
}

const officeCache = new WeakMap<Harness, Map<string, Promise<Session>>>();

/**
 * Signs in the demo's Branch Manager or Branch Credit Manager. They see every branch. With `own`,
 * a DUMMY person whose role has the same ticks but sees only the customers given to them: center 3,
 * in branch 2. The same session is given back each time.
 */
export function officeSession(h: Harness, who: 'manager' | 'credit', own?: 'own'): Promise<Session> {
  const made = officeCache.get(h) ?? new Map<string, Promise<Session>>();
  officeCache.set(h, made);
  const key = `${who}${own ?? ''}`;
  let s = made.get(key);
  if (!s) {
    s = (async () => {
      if (!own) return adminSession(h, DEMO[who].phone);
      const [phone, base] = who === 'manager' ? (['9000000015', 'BRANCH_MANAGER'] as const) : (['9000000016', 'CREDIT_MANAGER'] as const);
      await ownerQuery(
        h,
        `WITH r AS (INSERT INTO roles (code, name, base_role, sees_all, is_system) SELECT 'OWN_' || code, name || ', own customers', 'CUSTOM', false, false FROM roles WHERE code = $1 RETURNING id),
         p AS (INSERT INTO role_permissions (role_id, permission_code) SELECT r.id, c FROM r, unnest($2::text[]) c),
         u AS (INSERT INTO users (organization_id, full_name, phone, password_hash, status) SELECT organization_id, full_name || ' Own', $3, password_hash, 'active' FROM users WHERE phone = $4 RETURNING id),
         g AS (INSERT INTO user_roles (user_id, role_id) SELECT u.id, r.id FROM u, r)
         INSERT INTO agent_assignments (agent_id, center_id, assigned_by, reason) SELECT u.id, $5, $6, 'DUMMY' FROM u`,
        [base, codesOfTicks(START_TICKS[base], false), phone, DEMO[who].phone, h.ids.center3, h.ids.adminId],
      );
      return adminSession(h, phone);
    })();
    made.set(key, s);
  }
  return s;
}

export async function ownerQuery<T extends pg.QueryResultRow = any>(h: Harness, sql: string, params: unknown[] = []): Promise<T[]> {
  const c = new pg.Client({ connectionString: h.ownerUrl });
  await c.connect();
  try {
    return (await c.query<T>(sql, params)).rows;
  } finally {
    await c.end();
  }
}

/** Two-step upload (§27.11): asks for a link, then PUTs the bytes. Returns both responses. */
export interface UploadResult {
  link: { status: number; body: any };
  put: { status: number; body: any } | null;
}

export async function uploadFile(s: Session, bytes: Buffer, opts: { name?: string; mime?: string; classification?: string; declaredSize?: number } = {}): Promise<UploadResult> {
  const link = await s.agent
    .post('/api/v1/files/upload-url')
    .set('X-CSRF-Token', s.csrf)
    .send({ file_name: opts.name ?? 'card.png', mime_type: opts.mime ?? 'image/png', size_bytes: opts.declaredSize ?? bytes.length, classification: opts.classification ?? 'identity' });
  if (link.status !== 200) return { link, put: null };
  const put = await s.agent.put(link.body.data.upload_url).set('X-CSRF-Token', s.csrf).set('Content-Type', 'application/octet-stream').send(bytes);
  return { link, put };
}

/** The real pdf service (apps/pdf) on a free local port, with the Chromium Playwright provides. */
export async function startPdfService(): Promise<{ url: string; close: () => Promise<void> }> {
  const { Renderer } = await import('../../pdf/src/renderer');
  const { makeServer } = await import('../../pdf/src/server');
  const renderer = new Renderer({ concurrency: 2, timeoutMs: 30000 });
  await renderer.start();
  const server = makeServer(renderer);
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const { port } = server.address() as import('node:net').AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: async () => {
      server.close();
      await renderer.stop();
    },
  };
}

/** Loads the shipped templates as drafts, as `pnpm templates:load` does. */
/**
 * The shipped templates plus, as TEST FIXTURES only, the nine retired by decision 0014
 * (docs/archive/templates-removed-0014). The receipt, sanction and closure code paths still exist
 * and stay tested; the product ships no such template, so none is printed for real.
 */
export async function loadShippedTemplates(h: Harness) {
  const client = new pg.Client({ connectionString: h.ownerUrl });
  await client.connect();
  try {
    const retired = readAllTemplates(join(__dirname, '..', '..', '..', 'docs', 'archive', 'templates-removed-0014'));
    return await loadTemplates(client, 'test', () => undefined, [...readAllTemplates(), ...retired].sort((a, b) => a.code.localeCompare(b.code)));
  } finally {
    await client.end();
  }
}
