/**
 * The app attacked on purpose (decision 0031): a stranger at the sign-in page, a stolen phone,
 * altered links and harmful files. What a role may reach is attacked in endpoints, roles and a7-table.
 */
import { createHash, randomUUID } from 'node:crypto';
import { deflateSync, crc32 } from 'node:zlib';
import request from 'supertest';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { RateLimiter } from '../src/common/rate-limit';
import { FileStorage } from '../src/modules/files/file-storage';
import { adminSession, agentSession, DEMO, DEMO_PASSWORD, officeSession, ownerQuery, startHarness, type Harness, type Session } from './harness';
import { activeIndividualLoan, completeCustomer, csrf, give, makeSale, panChecks, startReview } from './loan-fixtures';

let h: Harness;
let admin: Session;
let manager: Session;
let agentB: Session;
/** As on the server: the visitor, then Coolify's proxy, then our own proxy, which is the one that connects. */
const from = (visitor: string) => `${visitor}, 172.16.12.2`;
const signIn = (who: string, password: string, forwarded: string) =>
  request(h.built.app.getHttpServer()).post('/api/v1/auth/login').set('X-Forwarded-For', forwarded).send({ identifier: who, password });
const forget = () => (h.built.app.get(RateLimiter) as unknown as { windows: Map<string, unknown> }).windows.clear();

beforeAll(async () => {
  h = await startHarness('attack', { trustProxy: true });
  admin = await adminSession(h);
  manager = await officeSession(h, 'manager');
  agentB = await agentSession(h, 'agentB');
});
afterAll(() => h.close());
beforeEach(forget);

describe('a stranger at the sign-in page', () => {
  it('is stopped after 20 tries, and nobody else is', async () => {
    const seen: number[] = [];
    for (let i = 0; i < 21; i++) seen.push((await signIn(`98${String(i).padStart(8, '0')}`, 'guess', from('203.0.113.5'))).status);
    expect(seen.slice(0, 20).every((s) => s === 401)).toBe(true);
    expect(seen[20]).toBe(429);
    expect((await signIn(DEMO.admin.phone, DEMO_PASSWORD, from('198.51.100.7'))).status).toBe(200);
  }, 120_000);

  it('cannot pretend to come from a new place each time', async () => {
    let last = 0;
    for (let i = 0; i < 21; i++) last = (await signIn(`97${String(i).padStart(8, '0')}`, 'guess', `192.0.2.${i + 1}, ${from('203.0.113.6')}`)).status;
    expect(last).toBe(429);
  }, 120_000);

  it('the list of signed-in devices and the audit log show where a person really came from', async () => {
    await signIn(DEMO.agentA.phone, DEMO_PASSWORD, from('198.51.100.20')).expect(200);
    const [s] = await ownerQuery(h, 'SELECT host(ip_address) AS ip FROM user_sessions WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1', [h.ids.agentA]);
    expect(s.ip).toBe('198.51.100.20');
    const [a] = await ownerQuery(h, "SELECT host(ip_address) AS ip FROM audit_logs WHERE action = 'auth.login' AND actor_id = $1 ORDER BY id DESC LIMIT 1", [h.ids.agentA]);
    expect(a.ip).toBe('198.51.100.20');
  });

  it('an office of 25 people behind one address can all sign in', async () => {
    const seen = new Set<number>();
    for (let i = 0; i < 25; i++) {
      // The limit of one person is a different one and is tested in auth.test.ts.
      for (const d of [DEMO.agentA, DEMO.agentB]) h.built.app.get(RateLimiter).reset(`login:acct:${d.phone}`);
      seen.add((await signIn(i % 2 ? DEMO.agentA.phone : DEMO.agentB.phone, DEMO_PASSWORD, from('198.51.100.30'))).status);
    }
    expect([...seen]).toEqual([200]);
  }, 120_000);
});

describe('a phone left open, or a stolen session', () => {
  it('the password cannot be guessed through "Change password", and each wrong try is written down', async () => {
    const victim = await agentSession(h, 'agentA');
    const seen: number[] = [];
    for (let i = 0; i < 6; i++) seen.push((await victim.agent.post('/api/v1/auth/password/change').set(csrf(victim)).send({ current_password: `Wrong-guess-${i}-xx`, new_password: 'Another-Long-Pass-77' })).status);
    expect(seen).toEqual([401, 401, 401, 401, 401, 429]);
    const [n] = await ownerQuery(h, "SELECT count(*)::int AS n FROM audit_logs WHERE action = 'auth.reauth_failed' AND actor_id = $1", [h.ids.agentA]);
    expect(n.n).toBe(5);
    // The same limit holds for the other box that asks for the password.
    expect((await victim.agent.post('/api/v1/auth/reauth').set(csrf(victim)).send({ password: 'Wrong-guess-7-xx' })).status).toBe(429);
  });

  it('a copied cookie is dead after signing out', async () => {
    const r = await signIn(DEMO.agentB.phone, DEMO_PASSWORD, from('198.51.100.40'));
    const cookie = (r.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    const http = request(h.built.app.getHttpServer());
    await http.get('/api/v1/auth/session').set('Cookie', cookie).expect(200);
    await http.post('/api/v1/auth/logout').set('Cookie', cookie).set('X-CSRF-Token', r.body.data.csrf_token).expect(204);
    await http.get('/api/v1/auth/session').set('Cookie', cookie).expect(401);
  });

  it("the security code of one person does not work in another person's session", async () => {
    const r = await agentB.agent.patch('/api/v1/users/me').set('X-CSRF-Token', manager.csrf).send({});
    expect([r.status, r.body.code]).toEqual([403, 'csrf_failed']);
  });

  it("nobody ends another person's session", async () => {
    const [s] = await ownerQuery(h, 'SELECT id FROM user_sessions WHERE user_id = $1 AND revoked_at IS NULL LIMIT 1', [h.ids.adminId]);
    expect((await agentB.agent.delete(`/api/v1/auth/sessions/${s.id}`).set(csrf(agentB))).status).toBe(404);
  });

  it('nobody gives themself another role', async () => {
    for (const more of [{ role_ids: [randomUUID()] }, { base_role: 'ADMIN' }, { status: 'active' }]) {
      expect((await agentB.agent.patch('/api/v1/users/me').set(csrf(agentB)).send(more)).status).toBe(422);
    }
    expect((await agentB.agent.get('/api/v1/auth/session')).body.data.base_role).not.toBe('ADMIN');
  });
});

const link = async (s: Session, bytes: Buffer, mime: string, classification = 'photo') => {
  const r = await s.agent.post('/api/v1/files/upload-url').set(csrf(s)).send({ file_name: 'dummy', mime_type: mime, size_bytes: bytes.length, classification });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.data as { file_id: string; upload_url: string };
};
const put = (s: Session, url: string, bytes: Buffer, mime: string) => s.agent.put(url).set(csrf(s)).set('Content-Type', mime).send(bytes);
const photo = () => sharp({ create: { width: 80, height: 80, channels: 3, background: '#a08060' } });

/** A tiny file that says it is a picture of 30,000 x 30,000 points: opened, it would fill the memory. */
function pictureBomb(): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(30_000, 0);
  head.writeUInt32BE(30_000, 4);
  head.set([8, 0, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.alloc(30_001 * 200))), chunk('IEND', Buffer.alloc(0))]);
}

describe('harmful files and altered links', () => {
  it('a small file that opens into a giant picture is refused, and the app goes on', async () => {
    const bomb = pictureBomb();
    expect(bomb.length).toBeLessThan(50_000);
    const l = await link(manager, bomb, 'image/png');
    const at = Date.now();
    const r = await put(manager, l.upload_url, bomb, 'image/png');
    expect([r.status, r.body.code]).toEqual([422, 'file_unusable']);
    expect(Date.now() - at).toBeLessThan(5_000);
    expect((await manager.agent.get('/api/v1/healthz')).status).toBe(200);
  });

  it('a web page or a drawing with a script inside is no photo and no PDF', async () => {
    for (const text of ['<html><script>alert(1)</script></html>', '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>']) {
      for (const [mime, kind] of [['image/png', 'photo'], ['application/pdf', 'general']] as const) {
        const bytes = Buffer.from(text);
        const l = await link(manager, bytes, mime, kind);
        expect((await put(manager, l.upload_url, bytes, mime)).status).toBe(415);
      }
    }
  });

  it('a script hidden behind a real photo, and the place it was taken, are not kept', async () => {
    const real = await photo().withExif({ IFD0: { ImageDescription: 'DUMMY-HIDDEN-NOTE' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '11/1 1/1 0/1' } }).jpeg().toBuffer();
    expect(real.includes('DUMMY-HIDDEN-NOTE')).toBe(true);
    const bytes = Buffer.concat([real, Buffer.from('<script>alert("DUMMY-TAIL")</script>')]);
    const l = await link(manager, bytes, 'image/jpeg');
    expect((await put(manager, l.upload_url, bytes, 'image/jpeg')).status).toBe(200);
    const [f] = await ownerQuery(h, 'SELECT storage_key FROM files WHERE id = $1', [l.file_id]);
    const kept = await h.built.app.get(FileStorage).read(f.storage_key);
    expect(kept.includes('DUMMY-TAIL')).toBe(false);
    expect(kept.includes('DUMMY-HIDDEN-NOTE')).toBe(false);
    expect((await sharp(kept).metadata()).exif).toBeUndefined();
  });

  it('an upload link works once, for one person, for the file it was made for', async () => {
    const bytes = await photo().png().toBuffer();
    const l = await link(manager, bytes, 'image/png');
    expect((await put(agentB, l.upload_url, bytes, 'image/png')).status).toBe(410);
    const [payload, mac] = l.upload_url.split('/').pop()!.split('.') as [string, string];
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString());
    const altered = `${Buffer.from(JSON.stringify({ ...claims, c: 'general', s: 9_999 })).toString('base64url')}.${mac}`;
    expect((await put(manager, `/api/v1/files/upload/${altered}`, bytes, 'image/png')).status).toBe(410);
    expect((await put(manager, l.upload_url, bytes, 'image/png')).status).toBe(200);
    expect((await put(manager, l.upload_url, bytes, 'image/png')).status).toBe(410);
    // An upload link is no link to look at the file.
    expect((await manager.agent.get(l.upload_url.replace('/upload/', '/content/'))).status).toBe(410);
  });

  it('a link to look at a file is useless to another person, and the file cannot act as a page', async () => {
    const bytes = await photo().png().toBuffer();
    const l = await link(admin, bytes, 'image/png');
    expect((await put(admin, l.upload_url, bytes, 'image/png')).status).toBe(200);
    await ownerQuery(h, "UPDATE files SET scan_status = 'clean' WHERE id = $1", [l.file_id]);
    const v = await admin.agent.post(`/api/v1/files/${l.file_id}/view-link`).set(csrf(admin)).send({ purpose: 'DUMMY look' });
    expect(v.status, JSON.stringify(v.body)).toBe(200);
    expect((await agentB.agent.get(v.body.data.url)).status).toBe(410);
    const r = await admin.agent.get(v.body.data.url);
    expect(r.status).toBe(200);
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['content-security-policy']).toContain("default-src 'none'");
    expect(r.headers['cache-control']).toContain('no-store');
    expect(createHash('sha256').update(r.body).digest('hex')).toHaveLength(64);
  });
});

describe('words that try to be commands', () => {
  it('a search with database or page commands in it finds nothing and breaks nothing', async () => {
    for (const q of ["' OR '1'='1", "'; DROP TABLE customers; --", '%', '_', '<script>alert(1)</script>', '\\']) {
      const r = await agentB.agent.get('/api/v1/customers').query({ q });
      expect([q, r.status < 500]).toEqual([q, true]);
      if (r.status === 200) expect(r.body.data.every((c: { id: string }) => c.id === h.ids.customers.agentB || !Object.values(h.ids.customers).includes(c.id))).toBe(true);
    }
    const [n] = await ownerQuery(h, 'SELECT count(*)::int AS n FROM customers');
    expect(n.n).toBeGreaterThan(0);
  });

  it('a faulty request never answers with the inside of the program', async () => {
    const http = request(h.built.app.getHttpServer());
    for (const r of [
      await http.post('/api/v1/auth/login').set('Content-Type', 'application/json').send('{"identifier":'),
      await http.post('/api/v1/auth/login').set('Content-Type', 'application/json').send(`{"identifier":"${'a'.repeat(200_000)}"}`),
      await http.get('/api/v1/customers/%00'),
      await http.get('/api/v1/%2e%2e/%2e%2e/etc/passwd'),
    ]) {
      expect(r.status).toBeGreaterThanOrEqual(400);
      expect(r.status).toBeLessThan(500);
      expect(r.text).not.toMatch(/node_modules|at \w+ \(|SELECT |root:/);
    }
  });
});

describe('skipping a step on the way to the money', () => {
  const now = () => new Date().toISOString();
  const collect = (s: Session, loan: string, amount: unknown) =>
    s.agent.post('/api/v1/collections').set(csrf(s)).set('Idempotency-Key', randomUUID()).send({ client_uuid: randomUUID(), loan_id: loan, amount, payment_mode: 'cash', collected_at: now() });
  let credit: Session;
  let agentA: Session;
  const count = async (loan: string) => (await ownerQuery(h, 'SELECT count(*)::int AS n FROM payments WHERE loan_id = $1', [loan]))[0].n as number;
  beforeAll(async () => {
    forget();
    credit = await officeSession(h, 'credit');
    agentA = await agentSession(h, 'agentA');
  });

  it('no approval before the review was started, and no approval by the one who applied', async () => {
    const who = await completeCustomer(h, 'DUMMY Skip Review', 'AT');
    await panChecks(h, agentA, [who]);
    const product = (await ownerQuery(h, "SELECT id FROM loan_products WHERE loan_type = 'individual' AND is_active"))[0].id;
    const { appId, memberIds } = await makeSale(h, agentA, { kind: 'individual', productId: product, members: [{ id: who.id, amount: '10000.00', times: 10 }] });
    const approve = async (s: Session) => {
      const [a] = await ownerQuery(h, 'SELECT version FROM loan_applications WHERE id = $1', [appId]);
      return s.agent.post(`/api/v1/applications/${appId}/approve`).set(csrf(s)).send({ members: [{ application_member_id: memberIds[0], decision: 'approved', tenure_weeks: 10, sanctioned_amount: '10000.00' }], remarks: 'DUMMY', version: a.version });
    };
    const early = await approve(admin);
    expect(early.status, early.text).toBe(409);
    await startReview(h, admin, appId);
    expect((await approve(agentA)).status).toBe(403);
    expect((await ownerQuery(h, 'SELECT count(*)::int AS n FROM loans WHERE application_id = $1', [appId]))[0].n).toBe(0);
  }, 60_000);

  it('a loan that is approved but not paid out takes no payment, and is not paid out without the signed papers', async () => {
    const { loan } = await activeIndividualLoan(h, { admin, agentA }, { name: 'DUMMY Skip Payout', amount: '10000.00', weeks: 10, disbursedAt: now(), prefix: 'AU', payLater: true });
    const r = await collect(credit, loan.id, '100.00');
    expect([409, 422], r.text).toContain(r.status);
    expect(await count(loan.id)).toBe(0);
    await ownerQuery(h, `UPDATE settings SET value = '["LOAN_APPLICATION"]'::jsonb WHERE key = 'disbursement_required_signed_documents'`);
    const g = await give(credit, { loan_id: loan.id, payment_method: 'cash', given_at: now() });
    expect([g.status, g.body.code], g.text).toEqual([409, 'documents_unsigned']);
    expect((await ownerQuery(h, 'SELECT status FROM loans WHERE id = $1', [loan.id]))[0].status).toBe('sanctioned');
  }, 60_000);

  it("no payment of nothing, of less than nothing or of no number, and none on another person's loan", async () => {
    const { loan } = await activeIndividualLoan(h, { admin, agentA }, { name: 'DUMMY Skip Amount', amount: '10000.00', weeks: 10, disbursedAt: new Date(Date.now() - 7 * 86_400_000).toISOString(), prefix: 'AV' });
    for (const amount of ['0', '0.00', '-100.00', '0.001', 'NaN', 'Infinity', '1e5', '', null, -100]) expect([amount, (await collect(credit, loan.id, amount)).status]).toEqual([amount, 422]);
    expect((await collect(agentB, loan.id, '100.00')).status).toBe(404);
    expect(await count(loan.id)).toBe(0);
    const good = await collect(agentA, loan.id, '100.00');
    expect(good.status, good.text).toBeLessThan(300);
    expect(await count(loan.id)).toBe(1);
  }, 60_000);
});
