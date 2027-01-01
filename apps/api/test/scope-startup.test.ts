import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Principal } from '../src/common/access';
import { ScopeService } from '../src/common/scope.service';
import { buildApp } from '../src/app.factory';
import type { AppConfig } from '../src/config/config';
import { StartupRefusal } from '../src/config/startup-checks';
import { ownerQuery, startHarness, testConfig, type Harness } from './harness';

let h: Harness;
let scope: ScopeService;
beforeAll(async () => {
  h = await startHarness('api_scope');
  scope = h.built.app.get(ScopeService);
});
afterAll(async () => h?.close());

const principal = (userId: string, baseRole: 'ADMIN' | 'FIELD_AGENT'): Principal => ({
  userId,
  sessionId: 'x',
  fullName: 'x',
  baseRole,
  roles: [baseRole],
  permissions: new Set(),
  roleName: baseRole,
  seesAll: baseRole === 'ADMIN',
  coverUntil: null,
  agentId: baseRole === 'FIELD_AGENT' ? userId : null,
  expiresAt: new Date(Date.now() + 60_000),
  csrfToken: 'x',
});

describe('ScopeService customer rules (§4.3)', () => {
  it('Agent A: rules 1 to 4 give the full profile, rule 5 gives collection only, others nothing', async () => {
    const A = principal(h.ids.agentA, 'FIELD_AGENT');
    const c = h.ids.customers;
    const got = {
      direct: await scope.customerAccess(A, c.direct),
      viaGroup: await scope.customerAccess(A, c.viaGroup),
      viaCenter: await scope.customerAccess(A, c.viaCenter),
      createdBy: await scope.customerAccess(A, c.createdBy),
      viaLoan: await scope.customerAccess(A, c.viaLoan),
      agentB: await scope.customerAccess(A, c.agentB),
      nobody: await scope.customerAccess(A, c.nobody),
    };
    expect(got).toEqual({ direct: 'full', viaGroup: 'full', viaCenter: 'full', createdBy: 'full', viaLoan: 'collection_only', agentB: null, nobody: null });
  });

  it('Agent B reaches only its own customer', async () => {
    const B = principal(h.ids.agentB, 'FIELD_AGENT');
    const c = h.ids.customers;
    for (const [k, id] of Object.entries(c)) expect([k, await scope.customerAccess(B, id)]).toEqual([k, k === 'agentB' ? 'full' : null]);
  });

  it('rule 4 ends once the customer is assigned to someone', async () => {
    const A = principal(h.ids.agentA, 'FIELD_AGENT');
    await ownerQuery(h, "INSERT INTO agent_assignments (agent_id, customer_id, assigned_by, reason) VALUES ($1,$2,$3,'DUMMY test')", [h.ids.agentB, h.ids.customers.createdBy, h.ids.adminId]);
    expect(await scope.customerAccess(A, h.ids.customers.createdBy)).toBeNull();
  });

  it('an admin reaches every customer; an unknown id is null', async () => {
    const admin = principal(h.ids.adminId, 'ADMIN');
    expect(await scope.customerAccess(admin, h.ids.customers.nobody)).toBe('full');
    expect(await scope.customerAccess(admin, '00000000-0000-4000-8000-000000000000')).toBeNull();
  });

  it('rule 5 shows only the loan the agent collects', async () => {
    expect(await scope.loanVisible(principal(h.ids.agentA, 'FIELD_AGENT'), h.ids.loanViaCollection)).toBe(true);
    expect(await scope.loanVisible(principal(h.ids.agentB, 'FIELD_AGENT'), h.ids.loanViaCollection)).toBe(false);
  });
});

describe('production start-up refusals (rule 1, rule 6)', () => {
  const dbConfig = () => ({ connectionString: h.appUrl, port: 5432, database: '', user: '', ssl: false });
  const prod = (o: Partial<AppConfig> = {}) => ({ ...testConfig({ env: 'production', cookieSecure: true, ...o }), database: dbConfig() }) as AppConfig;
  const off = { aadhaar: 'off', pan: 'off', credit_bureau: 'off', messaging: 'off' } as const;

  it('refuses to start with a mock provider', async () => {
    await expect(buildApp(prod({ providers: { ...off, aadhaar: 'mock' } }))).rejects.toThrow(/mock/i);
  });

  it('refuses to start while start-up settings are unconfirmed, naming them', async () => {
    const err = await buildApp(prod({ providers: { ...off } })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StartupRefusal);
    expect(String(err)).toMatch(/unconfirmed settings: .*session_admin_idle_minutes/);
  });

  it('refuses to start while DUMMY demo data is present, once settings are confirmed', async () => {
    await ownerQuery(h, 'UPDATE settings SET is_confirmed = true WHERE value IS NOT NULL');
    await ownerQuery(h, "UPDATE settings SET value = '1'::jsonb, is_confirmed = true WHERE value IS NULL OR value = 'null'::jsonb");
    const err = await buildApp(prod({ providers: { ...off } })).catch((e: unknown) => e);
    expect(String(err)).toMatch(/DUMMY demo users exist/);
  });

  it('the same configuration starts outside production', async () => {
    const built = await buildApp({ ...testConfig({ env: 'staging', keys: { field: randomBytes(32), session: randomBytes(32), index: randomBytes(32) } }), database: dbConfig() } as AppConfig);
    await built.app.close();
    await built.db.destroy();
  });
});
