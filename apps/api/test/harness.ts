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
import { loadTemplates } from '../../../database/src/templates';
import { buildApp, type BuiltApp } from '../src/app.factory';
import type { AppConfig } from '../src/config/config';
import { base32Decode, totp } from '../src/modules/auth/crypto';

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
    // No pdf service unless a test starts one (startPdfService); port 9 refuses, so a render fails loudly.
    pdf: { url: process.env.PDF_SERVICE_URL ?? 'http://127.0.0.1:9', timeoutMs: 30000 },
    ...overrides,
  };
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
  if (r.status !== 200 || r.body.data.mfa_required) throw new Error(`agent login failed: ${r.status} ${JSON.stringify(r.body)}`);
  return { agent: r.agent, csrf: r.body.data.csrf_token, userId: r.body.data.user.id };
}

/** Signs in the demo admin and completes first-time TOTP setup (§4.5). Returns the TOTP secret too. */
export async function adminSession(h: Harness, phone: string = DEMO.admin.phone): Promise<Session & { secret: Buffer }> {
  const r = await login(h, phone);
  if (r.status !== 200 || !r.body.data.mfa_setup_required) throw new Error(`admin login unexpected: ${r.status} ${JSON.stringify(r.body)}`);
  const csrf = r.body.data.csrf_token;
  const step1 = await r.agent.post('/api/v1/auth/mfa/setup').set('X-CSRF-Token', csrf).send({});
  if (step1.status !== 200) throw new Error(`mfa setup step 1: ${step1.status} ${JSON.stringify(step1.body)}`);
  const secret = base32Decode(step1.body.data.secret);
  const step2 = await r.agent.post('/api/v1/auth/mfa/setup').set('X-CSRF-Token', csrf).send({ code: totp(secret) });
  if (step2.status !== 200) throw new Error(`mfa setup step 2: ${step2.status} ${JSON.stringify(step2.body)}`);
  return { agent: r.agent, csrf, userId: r.body.data.user.id, secret };
}

/** Signs in an admin whose MFA is already on: password, then TOTP challenge. */
export async function adminLoginWithTotp(h: Harness, secret: Buffer): Promise<Session> {
  const r = await login(h, DEMO.admin.phone);
  if (!r.body.data?.mfa_required) throw new Error(`expected an MFA challenge: ${JSON.stringify(r.body)}`);
  const v = await r.agent.post('/api/v1/auth/mfa/verify').send({ challenge_id: r.body.data.challenge_id, code: totp(secret) });
  if (v.status !== 200) throw new Error(`mfa verify: ${v.status} ${JSON.stringify(v.body)}`);
  return { agent: r.agent, csrf: v.body.data.csrf_token, userId: v.body.data.user.id };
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
export async function loadShippedTemplates(h: Harness) {
  const client = new pg.Client({ connectionString: h.ownerUrl });
  await client.connect();
  try {
    return await loadTemplates(client, 'test', () => undefined);
  } finally {
    await client.end();
  }
}
