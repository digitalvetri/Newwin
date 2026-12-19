/**
 * Decision 0015: the Loan products screen (§27.15 PATCH /products/{id}, PUT /products/{id}/options).
 * Covers: admin only; turning on is refused until the product has an approved policy and options;
 * the two option lists never mix; emptying a list of an active product is refused; agents see only
 * active products; every change is audited. DUMMY policy only.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminSession, agentSession, ownerQuery, startHarness, type Harness, type Session } from './harness';

let h: Harness;
let admin: Session;
let agent: Session;
let group: string;
let individual: string;
let business: string;
let draftPolicy: string;
let approvedPolicy: string;
const patch = (s: Session, id: string, body: object) => s.agent.patch(`/api/v1/products/${id}`).set('X-CSRF-Token', s.csrf).send(body);
const put = (s: Session, id: string, body: object) => s.agent.put(`/api/v1/products/${id}/options`).set('X-CSRF-Token', s.csrf).send(body);
const options = async (id: string) =>
  (await admin.agent.get('/api/v1/products')).body.data.find((p: { id: string }) => p.id === id) as { is_active: boolean; options: Record<string, { amount: string[]; tenure_weeks: number[] }>; missing: { field: string }[] };

beforeAll(async () => {
  h = await startHarness('api_products');
  admin = await adminSession(h);
  agent = await agentSession(h, 'agentA');
  const id = async (code: string) => (await ownerQuery(h, 'SELECT id FROM loan_products WHERE code = $1', [code]))[0].id as string;
  [group, individual, business] = [await id('GROUP'), await id('INDIVIDUAL'), await id('BUSINESS')];
  draftPolicy = (await ownerQuery(h, "SELECT id FROM interest_policies WHERE code = 'DUMMY-FLAT'"))[0].id;
  // A second DUMMY policy, approved directly as a test fixture (the approval flow has its own tests).
  const file = (await ownerQuery(h, "INSERT INTO files (storage_key, original_name, mime_type, size_bytes, sha256, classification, uploaded_by, scan_status) VALUES ('t/p1','DUMMY decision.pdf','application/pdf',1,repeat('b',64),'financial',$1,'clean') RETURNING id", [admin.userId]))[0].id;
  approvedPolicy = (
    await ownerQuery(
      h,
      `INSERT INTO interest_policies (code, version, method, annual_rate_pct, periods_per_year, processing_fee_type, allocation_order, rounding_unit, rounding_mode, holiday_rule, created_by, status, approved_by, approval_document_file_id, effective_from)
       VALUES ('DUMMY-PRODUCTS',1,'flat',12.0000,52,'none','{penalty,fee,interest,principal}',1.00,'half_up','no_shift',$1,'approved',$1,$2,'2027-01-01') RETURNING id`,
      [admin.userId, file],
    )
  )[0].id;
}, 120_000);
afterAll(async () => h?.close());

describe('Loan products screen (decision 0015)', () => {
  it('field agents cannot edit products', async () => {
    expect((await patch(agent, group, { is_active: true })).status).toBe(403);
    expect((await put(agent, group, { option_set: 'crm_requested', option_type: 'amount', values: ['10000'] })).status).toBe(403);
  });

  it('admins see what each product still needs', async () => {
    const g = await options(group);
    expect(g.is_active).toBe(false);
    expect(g.missing.map((m) => m.field)).toEqual(['default_interest_policy_id']);
    const i = await options(individual);
    expect(i.missing.map((m) => m.field)).toEqual(['default_interest_policy_id', 'options.amount']);
  });

  it('turning on is refused without an approved policy (409 product_incomplete)', async () => {
    const r = await patch(admin, group, { is_active: true });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('product_incomplete');
    expect(r.body.errors[0].field).toBe('default_interest_policy_id');
  });

  it('a draft policy cannot be chosen', async () => {
    const r = await patch(admin, group, { default_interest_policy_id: draftPolicy });
    expect(r.status).toBe(422);
    expect(r.body.errors[0].field).toBe('default_interest_policy_id');
  });

  it('with an approved policy the group product turns on, and agents then see it', async () => {
    expect((await agent.agent.get('/api/v1/products')).body.data.map((p: { id: string }) => p.id)).not.toContain(group);
    const r = await patch(admin, group, { default_interest_policy_id: approvedPolicy, is_active: true, guarantor_required: false });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.data).toMatchObject({ is_active: true, default_interest_policy_id: approvedPolicy, guarantor_required: false });
    expect((await agent.agent.get('/api/v1/products')).body.data.map((p: { id: string }) => p.id)).toContain(group);
  });

  it('replaces one list without touching the other; old values are switched off, not deleted', async () => {
    const r = await put(admin, group, { option_set: 'crm_requested', option_type: 'amount', values: ['15000', '10000.5'] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const g = await options(group);
    expect(g.options.crm_requested!.amount).toEqual(['10000.50', '15000.00']);
    expect(g.options.legacy_form!.amount).toHaveLength(6);
    expect(g.options.crm_requested!.tenure_weeks).toEqual([10, 15, 20, 25, 30, 35, 40, 50]);
    const kept = await ownerQuery(h, "SELECT count(*)::int n FROM loan_product_options WHERE product_id = $1 AND option_set = 'crm_requested' AND option_type = 'amount' AND NOT is_active", [group]);
    expect(kept[0].n).toBe(10); // the 11 seeded amounts, less 15000 which stays on
  });

  it('refuses bad values, repeats, and weeks on the paper-form list', async () => {
    expect((await put(admin, group, { option_set: 'crm_requested', option_type: 'amount', values: ['10,000'] })).status).toBe(422);
    expect((await put(admin, group, { option_set: 'crm_requested', option_type: 'amount', values: ['10000', '10000.00'] })).status).toBe(422);
    expect((await put(admin, group, { option_set: 'crm_requested', option_type: 'tenure_weeks', values: ['10.5'] })).status).toBe(422);
    expect((await put(admin, group, { option_set: 'legacy_form', option_type: 'tenure_weeks', values: ['10'] })).status).toBe(422);
  });

  it('an active product cannot lose its last amount or its policy', async () => {
    const r = await put(admin, group, { option_set: 'crm_requested', option_type: 'amount', values: [] });
    expect(r.status).toBe(409);
    expect((await options(group)).options.crm_requested!.amount).toEqual(['10000.50', '15000.00']);
    expect((await patch(admin, group, { default_interest_policy_id: null })).status).toBe(409);
  });

  it('turning off always works; business loans cannot be turned on', async () => {
    expect((await patch(admin, group, { is_active: false })).body.data.is_active).toBe(false);
    const b = await patch(admin, business, { is_active: true });
    expect(b.status).toBe(409);
    expect(b.body.errors.map((e: { message: string }) => e.message)).toContain('Business loans are coming later');
  });

  it('writes every change to the audit log', async () => {
    const rows = await ownerQuery(h, "SELECT action FROM audit_logs WHERE entity_type = 'loan_product' ORDER BY id");
    expect(rows.map((r) => r.action)).toEqual(['product.activate', 'product.options', 'product.deactivate']);
  });

  it('unknown product is 404', async () => {
    expect((await patch(admin, '00000000-0000-4000-8000-000000000000', { name: 'DUMMY' })).status).toBe(404);
  });
});
