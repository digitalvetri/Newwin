/**
 * Slice 1 gate: every endpoint tested against both roles (§29.2, §32.4).
 * The CASES table must list every route in the catalogue; a new route without a case fails here.
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminSession, agentSession, ownerQuery, startHarness, type Harness, type Session } from './harness';

let h: Harness;
let admin: Session;
let agentA: Session;
let agentB: Session;
const made: Record<string, string> = {};

type Req = { path: string; body?: unknown };
interface Case {
  /** What an admin sends, built when the case runs (so it can use rows made by earlier cases). */
  admin: () => Req | Promise<Req>;
  adminStatus: number;
  /** Field agent's expected status: 403 for admin-only routes; otherwise the scoped answer. */
  agent: () => Req;
  agentStatus: number;
}

const reason = 'Slice 1 endpoint test';
const unique = () => String(Date.now()).slice(-6) + Math.floor(Math.random() * 10);

const CASES: Record<string, Case> = {
  'GET /api/v1/healthz': { admin: () => ({ path: '/api/v1/healthz' }), adminStatus: 200, agent: () => ({ path: '/api/v1/healthz' }), agentStatus: 200 },
  'GET /api/v1/auth/session': { admin: () => ({ path: '/api/v1/auth/session' }), adminStatus: 200, agent: () => ({ path: '/api/v1/auth/session' }), agentStatus: 200 },
  'GET /api/v1/auth/sessions': { admin: () => ({ path: '/api/v1/auth/sessions' }), adminStatus: 200, agent: () => ({ path: '/api/v1/auth/sessions' }), agentStatus: 200 },
  // Another user's session id is answered as not found, never revoked.
  'DELETE /api/v1/auth/sessions/:id': {
    admin: async () => ({ path: `/api/v1/auth/sessions/${(await ownerQuery(h, 'SELECT id FROM user_sessions WHERE user_id=$1 LIMIT 1', [agentB.userId]))[0].id}` }),
    adminStatus: 404,
    agent: () => ({ path: `/api/v1/auth/sessions/${made.adminSessionId}` }),
    agentStatus: 404,
  },
  'POST /api/v1/auth/login': { admin: () => ({ path: '/api/v1/auth/login', body: { identifier: '9111111111', password: 'not-it-at-all' } }), adminStatus: 401, agent: () => ({ path: '/api/v1/auth/login', body: { identifier: '9111111111', password: 'not-it-at-all' } }), agentStatus: 401 },
  'POST /api/v1/auth/mfa/verify': { admin: () => ({ path: '/api/v1/auth/mfa/verify', body: { challenge_id: 'x'.repeat(43), code: '123456' } }), adminStatus: 410, agent: () => ({ path: '/api/v1/auth/mfa/verify', body: { challenge_id: 'x'.repeat(43), code: '123456' } }), agentStatus: 410 },
  'POST /api/v1/auth/mfa/setup': { admin: () => ({ path: '/api/v1/auth/mfa/setup', body: {} }), adminStatus: 409, agent: () => ({ path: '/api/v1/auth/mfa/setup', body: {} }), agentStatus: 200 },
  'POST /api/v1/auth/password/change': { admin: () => ({ path: '/api/v1/auth/password/change', body: { current_password: 'wrong-current-1', new_password: 'Another-long-passphrase-9' } }), adminStatus: 401, agent: () => ({ path: '/api/v1/auth/password/change', body: { current_password: 'wrong-current-1', new_password: 'Another-long-passphrase-9' } }), agentStatus: 401 },
  'POST /api/v1/auth/password/reset-request': { admin: () => ({ path: '/api/v1/auth/password/reset-request', body: { identifier: '9111111111' } }), adminStatus: 200, agent: () => ({ path: '/api/v1/auth/password/reset-request', body: { identifier: '9111111111' } }), agentStatus: 200 },
  'POST /api/v1/auth/password/reset': { admin: () => ({ path: '/api/v1/auth/password/reset', body: { token: 'y'.repeat(43), new_password: 'Another-long-passphrase-9' } }), adminStatus: 410, agent: () => ({ path: '/api/v1/auth/password/reset', body: { token: 'y'.repeat(43), new_password: 'Another-long-passphrase-9' } }), agentStatus: 410 },

  'GET /api/v1/branches': { admin: () => ({ path: '/api/v1/branches' }), adminStatus: 200, agent: () => ({ path: '/api/v1/branches' }), agentStatus: 200 },
  'POST /api/v1/branches': {
    admin: () => ({ path: '/api/v1/branches', body: { organization_id: h.ids.organizationId, code: `BT-${unique()}`, name: 'DUMMY Test Branch', city: 'Erode' } }),
    adminStatus: 201,
    agent: () => ({ path: '/api/v1/branches', body: { organization_id: h.ids.organizationId, code: 'BT-AGENT', name: 'x', city: 'x' } }),
    agentStatus: 403,
  },
  'GET /api/v1/branches/:id': { admin: () => ({ path: `/api/v1/branches/${h.ids.branch2}` }), adminStatus: 200, agent: () => ({ path: `/api/v1/branches/${h.ids.branch1}` }), agentStatus: 200 },
  'PATCH /api/v1/branches/:id': { admin: () => ({ path: `/api/v1/branches/${h.ids.branch2}`, body: { district: 'Tiruppur' } }), adminStatus: 200, agent: () => ({ path: `/api/v1/branches/${h.ids.branch1}`, body: { district: 'x' } }), agentStatus: 403 },
  'GET /api/v1/centers': { admin: () => ({ path: '/api/v1/centers' }), adminStatus: 200, agent: () => ({ path: '/api/v1/centers' }), agentStatus: 200 },
  'POST /api/v1/centers': {
    admin: () => ({ path: '/api/v1/centers', body: { branch_id: h.ids.branch2, code: `CT-${unique()}`, name: 'DUMMY Test Center', meeting_weekday: 2, meeting_time: '09:30' } }),
    adminStatus: 201,
    agent: () => ({ path: '/api/v1/centers', body: { branch_id: h.ids.branch1, code: 'CT-AGENT', name: 'x' } }),
    agentStatus: 403,
  },
  'GET /api/v1/centers/:id': { admin: () => ({ path: `/api/v1/centers/${h.ids.center3}` }), adminStatus: 200, agent: () => ({ path: `/api/v1/centers/${h.ids.center2}` }), agentStatus: 200 },
  'PATCH /api/v1/centers/:id': { admin: () => ({ path: `/api/v1/centers/${h.ids.center3}`, body: { meeting_place: 'DUMMY Temple hall' } }), adminStatus: 200, agent: () => ({ path: `/api/v1/centers/${h.ids.center2}`, body: { meeting_place: 'x' } }), agentStatus: 403 },

  'GET /api/v1/agents': { admin: () => ({ path: '/api/v1/agents' }), adminStatus: 200, agent: () => ({ path: '/api/v1/agents' }), agentStatus: 200 },
  'POST /api/v1/agents': {
    admin: () => ({ path: '/api/v1/agents', body: { full_name: 'DUMMY Agent C', phone: `97${unique().padEnd(8, '1').slice(0, 8)}`, agent_code: `AG-${unique()}`, branch_id: h.ids.branch2 } }),
    adminStatus: 201,
    agent: () => ({ path: '/api/v1/agents', body: { full_name: 'x', phone: '9700000000', agent_code: 'AG-X', branch_id: h.ids.branch1 } }),
    agentStatus: 403,
  },
  'GET /api/v1/agents/:id': { admin: () => ({ path: `/api/v1/agents/${h.ids.agentA}` }), adminStatus: 200, agent: () => ({ path: `/api/v1/agents/${h.ids.agentA}` }), agentStatus: 200 },
  'PATCH /api/v1/agents/:id': { admin: () => ({ path: `/api/v1/agents/${made.agentC}`, body: { full_name: 'DUMMY Agent C renamed' } }), adminStatus: 200, agent: () => ({ path: `/api/v1/agents/${h.ids.agentA}`, body: { full_name: 'x' } }), agentStatus: 403 },
  'POST /api/v1/agents/:id/deactivate': { admin: () => ({ path: `/api/v1/agents/${made.agentC}/deactivate`, body: { reason } }), adminStatus: 200, agent: () => ({ path: `/api/v1/agents/${h.ids.agentA}/deactivate`, body: { reason } }), agentStatus: 403 },
  'GET /api/v1/assignments': { admin: () => ({ path: `/api/v1/assignments?agent_id=${h.ids.agentA}` }), adminStatus: 200, agent: () => ({ path: '/api/v1/assignments' }), agentStatus: 403 },
  'POST /api/v1/assignments': {
    admin: () => ({ path: '/api/v1/assignments', body: { agent_id: h.ids.agentB, targets: [{ type: 'center', id: h.ids.center3 }], reason } }),
    adminStatus: 200,
    agent: () => ({ path: '/api/v1/assignments', body: { agent_id: h.ids.agentA, targets: [{ type: 'center', id: h.ids.center3 }], reason } }),
    agentStatus: 403,
  },

  'GET /api/v1/users': { admin: () => ({ path: '/api/v1/users' }), adminStatus: 200, agent: () => ({ path: '/api/v1/users' }), agentStatus: 403 },
  'POST /api/v1/users': {
    admin: async () => ({ path: '/api/v1/users', body: { full_name: 'DUMMY Admin Two', phone: `96${unique().padEnd(8, '2').slice(0, 8)}`, role_ids: [(await ownerQuery(h, "SELECT id FROM roles WHERE code='ADMIN'"))[0].id] } }),
    adminStatus: 201,
    agent: () => ({ path: '/api/v1/users', body: { full_name: 'x', phone: '9600000000', role_ids: [h.ids.adminId] } }),
    agentStatus: 403,
  },
  'PATCH /api/v1/users/:id': { admin: () => ({ path: `/api/v1/users/${made.user2}`, body: { email: 'admin2@dummy.test' } }), adminStatus: 200, agent: () => ({ path: `/api/v1/users/${h.ids.agentA}`, body: { email: 'a@dummy.test' } }), agentStatus: 403 },
  'POST /api/v1/users/:id/deactivate': { admin: () => ({ path: `/api/v1/users/${made.user2}/deactivate`, body: { reason } }), adminStatus: 200, agent: () => ({ path: `/api/v1/users/${h.ids.adminId}/deactivate`, body: { reason } }), agentStatus: 403 },
  'GET /api/v1/roles': { admin: () => ({ path: '/api/v1/roles' }), adminStatus: 200, agent: () => ({ path: '/api/v1/roles' }), agentStatus: 403 },

  'GET /api/v1/organizations': { admin: () => ({ path: '/api/v1/organizations' }), adminStatus: 200, agent: () => ({ path: '/api/v1/organizations' }), agentStatus: 403 },
  'PATCH /api/v1/organizations/:id': { admin: () => ({ path: `/api/v1/organizations/${h.ids.organizationId}`, body: { display_name: 'New Win Microfinance' } }), adminStatus: 200, agent: () => ({ path: `/api/v1/organizations/${h.ids.organizationId}`, body: { display_name: 'x' } }), agentStatus: 403 },
  'GET /api/v1/holidays/:year': { admin: () => ({ path: '/api/v1/holidays/2027' }), adminStatus: 200, agent: () => ({ path: '/api/v1/holidays/2027' }), agentStatus: 403 },
  'PUT /api/v1/holidays/:year': { admin: () => ({ path: '/api/v1/holidays/2027', body: { branch_id: null, dates: [{ date: '2027-01-26', name: 'DUMMY Holiday' }] } }), adminStatus: 200, agent: () => ({ path: '/api/v1/holidays/2027', body: { branch_id: null, dates: [] } }), agentStatus: 403 },
  'GET /api/v1/settings': { admin: () => ({ path: '/api/v1/settings' }), adminStatus: 200, agent: () => ({ path: '/api/v1/settings' }), agentStatus: 403 },
  'PUT /api/v1/settings/:key': { admin: () => ({ path: '/api/v1/settings/expected_branch_count', body: { value: 3, is_confirmed: false, reason } }), adminStatus: 200, agent: () => ({ path: '/api/v1/settings/expected_branch_count', body: { value: 3, is_confirmed: false, reason } }), agentStatus: 403 },
  'GET /api/v1/system/health': { admin: () => ({ path: '/api/v1/system/health' }), adminStatus: 200, agent: () => ({ path: '/api/v1/system/health' }), agentStatus: 403 },
  'GET /api/v1/audit-logs': { admin: () => ({ path: '/api/v1/audit-logs' }), adminStatus: 200, agent: () => ({ path: '/api/v1/audit-logs' }), agentStatus: 403 },
  // Signing out is checked last for each role so the sessions above stay valid.
  'POST /api/v1/auth/logout': { admin: () => ({ path: '/api/v1/auth/logout', body: {} }), adminStatus: 204, agent: () => ({ path: '/api/v1/auth/logout', body: {} }), agentStatus: 204 },
};

async function send(s: Session | null, method: string, r: Req) {
  const target = s ? s.agent : request(h.built.app.getHttpServer());
  const m = method.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete';
  let req = target[m](r.path);
  if (s && method !== 'GET') req = req.set('X-CSRF-Token', s.csrf);
  return r.body === undefined ? req : req.send(r.body as object);
}

beforeAll(async () => {
  h = await startHarness('api_endpoints');
  admin = await adminSession(h);
  agentA = await agentSession(h, 'agentA');
  agentB = await agentSession(h, 'agentB');
  made.adminSessionId = (await ownerQuery(h, 'SELECT id FROM user_sessions WHERE user_id=$1 LIMIT 1', [admin.userId]))[0].id;
});
afterAll(async () => h?.close());

describe('route catalogue', () => {
  it('has a test case for every route, and no case for a route that does not exist', () => {
    const routes = h.built.routes.map((r) => `${r.method} ${r.path}`).sort();
    expect(Object.keys(CASES).sort()).toEqual(routes);
  });

  it('every route declares an access rule (§29.2)', () => {
    expect(h.built.routes.filter((r) => !r.access)).toEqual([]);
  });
});

describe('anonymous', () => {
  it('every route that is not public answers 401 without a session', async () => {
    const results: string[] = [];
    for (const r of h.built.routes) {
      if (r.access?.kind === 'public') continue;
      const key = `${r.method} ${r.path}`;
      const res = await send(null, r.method, await CASES[key]!.agent());
      if (res.status !== 401) results.push(`${key} -> ${res.status}`);
    }
    expect(results).toEqual([]);
  });
});

describe('admin', () => {
  it('gets the expected answer from every route', async () => {
    const wrong: string[] = [];
    // Run creates before the patch/deactivate cases that use their rows; logout last.
    const order = Object.keys(CASES).sort((a, b) => rank(a) - rank(b));
    for (const key of order) {
      const c = CASES[key]!;
      const r = await c.admin();
      const res = await send(admin, key.split(' ')[0]!, r);
      if (res.status !== c.adminStatus) wrong.push(`${key} ${r.path} -> ${res.status} ${JSON.stringify(res.body).slice(0, 200)}`);
      if (key === 'POST /api/v1/agents' && res.status === 201) made.agentC = res.body.data.id;
      if (key === 'POST /api/v1/users' && res.status === 201) made.user2 = res.body.data.id;
    }
    expect(wrong).toEqual([]);
  });
});

describe('field agent', () => {
  it('gets the expected answer from every route (403 on admin-only routes)', async () => {
    const wrong: string[] = [];
    const order = Object.keys(CASES).sort((a, b) => rank(a) - rank(b));
    for (const key of order) {
      const c = CASES[key]!;
      const r = c.agent();
      const res = await send(agentA, key.split(' ')[0]!, r);
      if (res.status !== c.agentStatus) wrong.push(`${key} ${r.path} -> ${res.status} ${JSON.stringify(res.body).slice(0, 200)}`);
    }
    expect(wrong).toEqual([]);
  });
});

describe('agent scope: outside scope is 404 (§4.3, rule 4)', () => {
  it("Agent B asking for Agent A's agent, branch and center records gets 404", async () => {
    for (const path of [`/api/v1/agents/${h.ids.agentA}`, `/api/v1/branches/${h.ids.branch1}`, `/api/v1/centers/${h.ids.center1}`, `/api/v1/centers/${h.ids.center2}`]) {
      const res = await agentB.agent.get(path);
      expect([path, res.status, res.body.code]).toEqual([path, 404, 'not_found']);
    }
  });

  it('Agent B sees its own records', async () => {
    expect((await agentB.agent.get(`/api/v1/agents/${h.ids.agentB}`)).status).toBe(200);
    expect((await agentB.agent.get(`/api/v1/branches/${h.ids.branch2}`)).status).toBe(200);
  });

  it('lists hold only in-scope rows', async () => {
    const agents = (await agentB.agent.get('/api/v1/agents')).body.data.map((a: { id?: string; user_id?: string }) => a.id ?? a.user_id);
    expect(agents).toEqual([h.ids.agentB]);
    const branches = (await agentB.agent.get('/api/v1/branches')).body.data.map((b: { id: string }) => b.id);
    expect(branches).toEqual([h.ids.branch2]);
    const centers = (await agentB.agent.get('/api/v1/centers')).body.data.map((c: { id: string }) => c.id);
    expect(centers).not.toContain(h.ids.center1);
    expect(centers).not.toContain(h.ids.center2);
  });

  it('a 404 for out of scope looks the same as a 404 for a row that does not exist', async () => {
    const out = await agentB.agent.get(`/api/v1/agents/${h.ids.agentA}`);
    const none = await agentB.agent.get('/api/v1/agents/00000000-0000-4000-8000-000000000000');
    const bad = await agentB.agent.get('/api/v1/agents/not-a-uuid');
    for (const r of [out, none, bad]) {
      expect(r.status).toBe(404);
      expect(r.body.title).toBe(out.body.title);
    }
  });
});

describe('audit', () => {
  it('writes an audit row for each admin change, with masked values', async () => {
    const expected = ['agent.create', 'agent.update', 'assignment.bulk', 'branch.create', 'branch.update', 'center.create', 'center.update', 'holidays.replace', 'organization.update', 'settings.change', 'user.create', 'user.deactivate'];
    const rows = await ownerQuery(h, 'SELECT DISTINCT action FROM audit_logs WHERE action = ANY($1)', [expected]);
    expect(rows.map((r) => r.action).sort()).toEqual([...expected].sort());
    // Masking: no audit row holds a raw session token, password or TOTP secret.
    const leaks = await ownerQuery(h, "SELECT count(*)::int AS n FROM audit_logs WHERE (coalesce(before_data::text,'') || coalesce(after_data::text,'')) ~* '(password|token_hash|mfa_secret)\\\":\\s*\\\"[^*]'");
    expect(leaks[0].n).toBe(0);
  });
});

function rank(key: string): number {
  if (key.endsWith('/auth/logout')) return 9;
  if (key.startsWith('POST') && !key.includes(':id') && !key.includes('/auth/')) return 0;
  if (key.includes('deactivate')) return 2;
  return 1;
}
