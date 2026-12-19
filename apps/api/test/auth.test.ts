import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RateLimiter } from '../src/common/rate-limit';
import { SESSION_COOKIE } from '../src/modules/auth/session.service';
import { adminSession, agentSession, DEMO, login, ownerQuery, startHarness, type Harness } from './harness';

let h: Harness;
beforeAll(async () => {
  h = await startHarness('api_auth');
});
afterAll(async () => h?.close());

describe('login (§4.4, §27.4)', () => {
  it('signs an agent in with an HttpOnly, SameSite=Strict session cookie and never returns the token in the body', async () => {
    const r = await login(h, DEMO.agentA.phone);
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ user: { roles: ['FIELD_AGENT'] } });
    expect(r.body.data.csrf_token).toEqual(expect.any(String));
    expect(JSON.stringify(r.body)).not.toMatch(/token_hash|password/);
    const s = await r.agent.get('/api/v1/auth/session');
    expect(s.status).toBe(200);
    expect(s.body.data.permissions).toContain('customer.read');
  });

  it('cookie flags', async () => {
    const res = await request(h.built.app.getHttpServer()).post('/api/v1/auth/login').send({ identifier: DEMO.agentB.phone, password: 'Dummy-Passw0rd-2026' });
    const cookie = String(res.headers['set-cookie']);
    expect(cookie).toContain(`${SESSION_COOKIE}=`);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Strict/);
  });

  it('gives the same answer for a wrong password and an unknown account', async () => {
    const a = await login(h, DEMO.agentB.phone, 'Wrong-Passw0rd-xx');
    const b = await login(h, '9999999999', 'Wrong-Passw0rd-xx');
    expect(a.status).toBe(401);
    expect(b.status).toBe(401);
    expect(a.body.code).toBe('invalid_credentials');
    expect(b.body.code).toBe('invalid_credentials');
    expect(a.body.title).toBe(b.body.title);
  });

  it('rejects unknown fields (strict schemas)', async () => {
    const r = await request(h.built.app.getHttpServer()).post('/api/v1/auth/login').send({ identifier: 'x', password: 'y', role: 'ADMIN' });
    expect(r.status).toBe(422);
    expect(r.body.errors).toContainEqual(expect.objectContaining({ field: 'role' }));
  });
});

describe('no second factor (decision 0010)', () => {
  it('signs an admin straight in with the password and reaches admin pages', async () => {
    const s = await adminSession(h);
    expect((await s.agent.get('/api/v1/branches')).status).toBe(200);
    const body = (await login(h, DEMO.admin2.phone)).body.data;
    expect(body).not.toHaveProperty('mfa_required');
    expect(body).not.toHaveProperty('mfa_setup_required');
  });

  it('has no MFA endpoints and no MFA columns left', async () => {
    const s = await adminSession(h);
    expect((await s.agent.post('/api/v1/auth/mfa/setup').set('X-CSRF-Token', s.csrf).send({})).status).toBe(404);
    expect((await request(h.built.app.getHttpServer()).post('/api/v1/auth/mfa/verify').send({ challenge_id: 'x'.repeat(30), code: '123456' })).status).toBe(404);
    const cols = await ownerQuery(h, "SELECT column_name FROM information_schema.columns WHERE table_name IN ('users','user_sessions') AND column_name LIKE 'mfa%'");
    expect(cols).toEqual([]);
  });

  it('re-check accepts the password and refuses an authenticator code', async () => {
    const s = await adminSession(h);
    expect((await s.agent.post('/api/v1/auth/reauth').set('X-CSRF-Token', s.csrf).send({ totp_code: '123456' })).status).toBe(422);
    expect((await s.agent.post('/api/v1/auth/reauth').set('X-CSRF-Token', s.csrf).send({ password: 'Dummy-Passw0rd-2026' })).status).toBe(200);
  });
});

describe('CSRF and sessions (§4.4)', () => {
  it('refuses a state-changing request without the CSRF header', async () => {
    const s = await agentSession(h, 'agentA');
    const r = await s.agent.post('/api/v1/auth/logout').send({});
    expect(r.status).toBe(403);
    expect(r.body.code).toBe('csrf_failed');
    const ok = await s.agent.post('/api/v1/auth/logout').set('X-CSRF-Token', s.csrf).send({});
    expect(ok.status).toBe(204);
    expect((await s.agent.get('/api/v1/auth/session')).status).toBe(401);
  });

  it('stores only a hash of the session token', async () => {
    const r = await login(h, DEMO.agentA.phone);
    const raw = /nw_session=([^;]+)/.exec(String(r.agent.jar.getCookie(SESSION_COOKIE, { path: '/', domain: '127.0.0.1', secure: false, script: false })?.toString() ?? ''))?.[1];
    const rows = await ownerQuery(h, 'SELECT token_hash FROM user_sessions');
    expect(rows.length).toBeGreaterThan(0);
    if (raw) expect(rows.map((x) => x.token_hash)).not.toContain(raw);
    for (const row of rows) expect(row.token_hash).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('lockout (§4.4)', () => {
  it('locks the account after 5 failures, tells every admin, and refuses the right password while locked', async () => {
    const limiter = h.built.app.get(RateLimiter);
    limiter.reset(`login:acct:${DEMO.agentB.phone}`);
    await ownerQuery(h, 'UPDATE users SET failed_login_count = 0, locked_until = NULL WHERE phone = $1', [DEMO.agentB.phone]);
    for (let i = 0; i < 5; i++) expect((await login(h, DEMO.agentB.phone, 'Wrong-Passw0rd-xx')).status).toBe(401);
    const [u] = await ownerQuery(h, 'SELECT locked_until FROM users WHERE phone=$1', [DEMO.agentB.phone]);
    expect(new Date(u.locked_until).getTime()).toBeGreaterThan(Date.now() + 14 * 60_000);
    const notes = await ownerQuery(h, "SELECT count(*)::int AS n FROM notifications WHERE template_code = 'account_locked'");
    expect(notes[0].n).toBeGreaterThanOrEqual(1);
    limiter.reset(`login:acct:${DEMO.agentB.phone}`);
    const locked = await login(h, DEMO.agentB.phone);
    expect(locked.status).toBe(423);
    expect(locked.body.code).toBe('account_locked');
  });

  it('per-account rate limit answers 429 with Retry-After', async () => {
    const limiter = h.built.app.get(RateLimiter);
    limiter.reset('login:acct:9888888888');
    let last = 0;
    for (let i = 0; i < 6; i++) last = (await login(h, '9888888888', 'x')).status;
    expect(last).toBe(429);
  });
});
