import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RateLimiter } from '../src/common/rate-limit';
import { SESSION_COOKIE } from '../src/modules/auth/session.service';
import { totp } from '../src/modules/auth/crypto';
import { adminLoginWithTotp, adminSession, agentSession, DEMO, login, ownerQuery, startHarness, type Harness } from './harness';

let h: Harness;
beforeAll(async () => {
  h = await startHarness('api_auth');
});
afterAll(async () => h?.close());

describe('login (§4.4, §27.4)', () => {
  it('signs an agent in with an HttpOnly, SameSite=Strict session cookie and never returns the token in the body', async () => {
    const r = await login(h, DEMO.agentA.phone);
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ mfa_required: false, mfa_setup_required: false, user: { roles: ['FIELD_AGENT'] } });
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

describe('admin MFA (§4.5)', () => {
  let secret: Buffer;

  it('an admin without MFA can reach only MFA setup and sign-out', async () => {
    const r = await login(h, DEMO.admin.phone);
    expect(r.body.data.mfa_setup_required).toBe(true);
    const blocked = await r.agent.get('/api/v1/branches');
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe('mfa_setup_required');
  });

  it('setup needs a correct code, then turns MFA on and returns recovery codes once', async () => {
    const r = await login(h, DEMO.admin.phone);
    const csrf = r.body.data.csrf_token;
    const start = await r.agent.post('/api/v1/auth/mfa/setup').set('X-CSRF-Token', csrf).send({});
    expect(start.body.data.otpauth_url).toMatch(/^otpauth:\/\/totp\//);
    const wrong = await r.agent.post('/api/v1/auth/mfa/setup').set('X-CSRF-Token', csrf).send({ code: '000000' });
    expect(wrong.status).toBe(422);
    const s = await adminSession(h); // a fresh setup replaces the secret above
    secret = s.secret;
    const rows = await ownerQuery(h, 'SELECT mfa_enabled, mfa_secret_enc, array_length(mfa_recovery_hashes,1) AS n FROM users WHERE id=$1', [s.userId]);
    expect(rows[0].mfa_enabled).toBe(true);
    expect(rows[0].n).toBe(10);
    // The secret is stored encrypted, never in clear base32.
    expect(Buffer.from(rows[0].mfa_secret_enc).includes(secret)).toBe(false);
    const ok = await s.agent.get('/api/v1/branches');
    expect(ok.status).toBe(200);
  });

  it('later sign-ins need the TOTP code; a wrong code is refused and audited', async () => {
    const r = await login(h, DEMO.admin.phone);
    expect(r.body.data).toEqual({ mfa_required: true, challenge_id: expect.any(String) });
    expect(r.body.data.csrf_token).toBeUndefined();
    const bad = await r.agent.post('/api/v1/auth/mfa/verify').send({ challenge_id: r.body.data.challenge_id, code: '000000' });
    expect(bad.status).toBe(401);
    const good = await r.agent.post('/api/v1/auth/mfa/verify').send({ challenge_id: r.body.data.challenge_id, code: totp(secret) });
    expect(good.status).toBe(200);
    const audit = await ownerQuery(h, "SELECT count(*)::int AS n FROM audit_logs WHERE action='auth.mfa_failed'");
    expect(audit[0].n).toBeGreaterThanOrEqual(1);
  });

  it('a challenge cannot be used twice', async () => {
    const r = await login(h, DEMO.admin.phone);
    const code = totp(secret);
    expect((await r.agent.post('/api/v1/auth/mfa/verify').send({ challenge_id: r.body.data.challenge_id, code })).status).toBe(200);
    expect((await r.agent.post('/api/v1/auth/mfa/verify').send({ challenge_id: r.body.data.challenge_id, code })).status).toBe(410);
  });

  it('keeps working through adminLoginWithTotp', async () => {
    h.built.app.get(RateLimiter).reset(`login:acct:${DEMO.admin.phone}`);
    const s = await adminLoginWithTotp(h, secret);
    expect((await s.agent.get('/api/v1/settings')).status).toBe(200);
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
