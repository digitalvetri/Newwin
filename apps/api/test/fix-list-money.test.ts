/**
 * The 31 December fix list, money and loans (docs/NEW_WIN_FIX_ALL.md). Every test here failed on
 * the code it was written against; docs/NEW_WIN_FIX_LOG.md records the before and after.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminSession, loadShippedTemplates, ownerQuery, startHarness, type Harness, type Session } from './harness';

let h: Harness;
let admin: Session;
const get = (s: Session, path: string) => s.agent.get(`/api/v1${path}`);
const post = (s: Session, path: string, body: object = {}) => s.agent.post(`/api/v1${path}`).set('X-CSRF-Token', s.csrf).send(body);

beforeAll(async () => {
  h = await startHarness('api_fix_money');
  await loadShippedTemplates(h);
  admin = await adminSession(h);
  await ownerQuery(h, "UPDATE document_templates SET status = 'active', approved_by = $1, approved_at = now() WHERE code = 'INCOME_GEN_APPLICATION'", [admin.userId]);
}, 120_000);
afterAll(async () => h?.close());

describe('F-01: a loan with no approved terms', () => {
  it('opens, and says the terms are missing', async () => {
    const r = await get(admin, `/loans/${h.ids.loanViaCollection}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.data).toMatchObject({ terms_missing: true, policy_code: null, tenure_weeks: null, is_dummy_policy: false });
    expect(r.body.data.balances.principal_outstanding).toBe('0.00');
  });

  it('every step that needs the terms answers with that reason, never "Something went wrong"', async () => {
    const id = h.ids.loanViaCollection;
    const answers = [
      await get(admin, `/disbursements/readiness?loan_id=${id}`),
      await post(admin, '/disbursements', { loan_id: id, net_amount: '10000.00', deductions: [], payment_method: 'cash', beneficiary_name: 'DUMMY' }),
      await get(admin, `/loans/${id}/closure-quote`),
      await post(admin, '/documents/generate', { template_code: 'INCOME_GEN_APPLICATION', loan_id: id }),
    ];
    for (const r of answers) {
      expect(r.status, JSON.stringify(r.body)).toBe(409);
      expect(r.body.code).toBe('terms_missing');
      expect(r.body.title).toBe('This loan has no approved terms');
      expect(r.body.detail).toContain('interest rate and number of weeks were never approved');
    }
  });

  it('a loan with terms still opens as before', async () => {
    const list = (await get(admin, '/loans?limit=100')).body.data as { id: string }[];
    for (const l of list) expect((await get(admin, `/loans/${l.id}`)).status).toBe(200);
  });
});
