/** F-19: nobody under 18 at the walk-in, at registration, on a changed date of birth, or at loan submission. DUMMY data only. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { completedYears } from '../src/common/age';
import { adminSession, agentSession, ownerQuery, startHarness, type Harness, type Session, setSetting } from './harness';
import { completeCustomer, fillSale, register, sendSale } from './loan-fixtures';

const today = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
/** The date `years` years before today, moved by `days`. */
const born = (years: number, days = 0) => {
  const d = new Date(`${today()}T00:00:00Z`);
  d.setUTCFullYear(d.getUTCFullYear() - years);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
const TOO_YOUNG = /must be at least 18 years old/;

let h: Harness;
let admin: Session;
let agentA: Session;
let mobile = 8_700_000_000;
const send = (s: Session, m: 'post' | 'patch' | 'put', path: string, body: object) => s.agent[m](`/api/v1${path}`).set('X-CSRF-Token', s.csrf).send(body);
const walkIn = (dob: string) => ({
  full_name: 'DUMMY Age Check', date_of_birth: dob, primary_mobile: String(++mobile), branch_id: h.ids.branch1,
  consent: { notice_version: 'DUMMY-v1', language: 'en', method: 'in_app' },
});

beforeAll(async () => {
  h = await startHarness('api_min_age');
  admin = await adminSession(h);
  agentA = await agentSession(h, 'agentA');
}, 120_000);
afterAll(async () => h?.close());

describe('completed years', () => {
  it('counts a birthday from the day itself', () => {
    expect(completedYears('2008-12-31', '2026-12-31')).toBe(18);
    expect(completedYears('2009-01-01', '2026-12-31')).toBe(17);
    expect(completedYears('2008-02-29', '2026-02-28')).toBe(17);
    expect(completedYears('2008-02-29', '2026-03-01')).toBe(18);
    expect(completedYears('1930-06-15', '2026-12-31')).toBe(96);
  });
});

describe('F-19: the server refuses a child', () => {
  it('at the walk-in form: 6 years and one day short of 18 refused, 18 today and 90 allowed', async () => {
    for (const dob of ['2020-01-01', born(18, 1)]) {
      const r = await send(agentA, 'post', '/walk-ins', walkIn(dob));
      expect(r.status, r.text).toBe(422);
      expect(r.body.errors).toEqual([{ field: 'date_of_birth', message: expect.stringMatching(TOO_YOUNG) }]);
    }
    for (const dob of [born(18), born(90)]) expect((await send(agentA, 'post', '/walk-ins', walkIn(dob))).status).toBe(201);
  });
  it('at registration, for a child whose walk-in was saved before the rule; 18 today and 90 are registered', async () => {
    const person = (dob: string) => ({ full_name: 'DUMMY Age Check', date_of_birth: dob, primary_mobile: String(++mobile), branch_id: h.ids.branch1 });
    for (const dob of ['2020-01-01', born(18, 1)]) {
      const p = person(born(30));
      const w = await send(agentA, 'post', '/walk-ins', walkIn(born(30)));
      const [c] = await ownerQuery(h, 'SELECT id FROM consent_records WHERE walk_in_id = $1', [w.body.data.id]);
      await ownerQuery(h, "INSERT INTO verifications (walk_in_id, verification_type, consent_id, status, method, reviewed_by, reviewed_at, review_remarks) VALUES ($1,'aadhaar',$2,'verified','manual',$3,now(),'DUMMY')", [w.body.data.id, c.id, admin.userId]);
      await ownerQuery(h, "UPDATE walk_ins SET status = 'verified', date_of_birth = $2, primary_mobile = $3 WHERE id = $1", [w.body.data.id, dob, p.primary_mobile]);
      const r = await send(agentA, 'post', `/walk-ins/${w.body.data.id}/convert`, {});
      expect(r.status, r.text).toBe(422);
      expect(r.body.errors).toEqual([{ field: 'date_of_birth', message: expect.stringMatching(TOO_YOUNG) }]);
    }
    for (const dob of [born(18), born(90)]) expect((await register(h, agentA, person(dob))).status).toBe(201);
  });
  it('when the date of birth is changed later', async () => {
    const c = await completeCustomer(h, 'DUMMY Changed Age', 'MA');
    const r = await send(agentA, 'patch', `/customers/${c.id}`, { version: 1, date_of_birth: born(17) });
    expect(r.status, r.text).toBe(422);
    expect(r.text).toMatch(TOO_YOUNG);
  });
  it('at loan submission, for a child registered before this rule', async () => {
    const c = await completeCustomer(h, 'DUMMY Old Record', 'MA');
    const product = (await ownerQuery(h, "SELECT id FROM loan_products WHERE code = 'DUMMY-IND'"))[0]!.id;
    const sale = { kind: 'individual' as const, productId: product, members: [{ id: c.id, amount: '10000', times: 10 }] };
    const made = await fillSale(h, agentA, sale);
    expect(made.status, made.text).toBe(200);
    await ownerQuery(h, 'UPDATE customers SET date_of_birth = $2 WHERE id = $1', [c.id, born(18, 1)]);
    const submit = () => sendSale(agentA, made.id);
    const no = await submit();
    expect(no.status, no.text).toBe(422);
    expect(no.body.errors).toContainEqual(expect.objectContaining({ field: 'member', message: expect.stringMatching(TOO_YOUNG), member_id: c.id }));
    // Nor can such a person be put on a new form, also not by calling the API directly.
    const again = await fillSale(h, agentA, sale);
    expect([again.status, again.body.errors?.[0]?.message], again.text).toEqual([422, expect.stringMatching(TOO_YOUNG)]);
    await ownerQuery(h, 'UPDATE customers SET date_of_birth = $2 WHERE id = $1', [c.id, born(18)]);
    expect((await submit()).text).not.toMatch(TOO_YOUNG);
  });
  it('the number is a setting', async () => {
    const [row] = await ownerQuery(h, "SELECT value, is_confirmed FROM settings WHERE key = 'minimum_customer_age_years'");
    expect(row).toEqual({ value: 18, is_confirmed: false });
    // The setting can go up, never below 18. Only the server command changes it (C-15).
    await expect(setSetting(h, 'minimum_customer_age_years', 17)).rejects.toThrow(/minimum_customer_age_years/);
    await setSetting(h, 'minimum_customer_age_years', 21);
    const [log] = await ownerQuery(h, "SELECT before_data, after_data, reason FROM audit_logs WHERE action = 'settings.change' AND entity_id = 'minimum_customer_age_years'");
    expect([log.before_data.value, log.after_data.value, log.after_data.by, log.reason]).toEqual([18, 21, 'DUMMY tester', 'DUMMY test']);
    await setSetting(h, 'minimum_customer_age_years', 18);
  });
});
