/**
 * R-01, R-04 and "Aadhaar first" (A6): who may finish an Aadhaar check, what it is called on screen, and
 * that no loan is submitted without one. DUMMY people only; QRs are signed with a key made here.
 */
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CONFIG, type AppConfig } from '../src/config/config';
import { shownAs } from '../src/modules/verifications/shown';
import { VerificationsService } from '../src/modules/verifications/verifications.service';
import { adminSession, officeSession, ownerQuery, startHarness, type Harness, type Session } from './harness';
import { askPanCheck, aadhaarByHand, cleanFile, completeCustomer, reauth } from './loan-fixtures';
import { cardBack, dummySigner, secureQrText } from './secure-qr';

const signer = dummySigner();
let h: Harness;
let admin: Session;
let manager: Session;
let credit: Session;
let blank: Buffer;
let qrBack: Buffer;

const post = (s: Session, path: string, body: object = {}) => s.agent.post(`/api/v1${path}`).set('X-CSRF-Token', s.csrf).send(body);
const upload = (s: Session, id: string, part: string, bytes: Buffer) => s.agent.put(`/api/v1/walk-ins/${id}/aadhaar?part=${part}`).set('X-CSRF-Token', s.csrf).set('Content-Type', 'application/octet-stream').send(bytes);
let mobile = 9830000000;

async function walkIn(over: object = {}) {
  const res = await post(manager, '/walk-ins', {
    full_name: 'DUMMY Meena Kumari', date_of_birth: '1989-06-15', gender: 'female', primary_mobile: String(++mobile), branch_id: h.ids.branch1,
    consent: { notice_version: 'DUMMY-v1', language: 'ta', method: 'in_app' }, ...over,
  });
  expect(res.status, res.text).toBe(201);
  return res.body.data.id as string;
}
async function sendForCheck(id: string, back: Buffer, photo_matches = true) {
  for (const [part, bytes] of [['front', blank], ['back', back]] as const) {
    const up = await upload(manager, id, part, bytes);
    expect(up.status, up.text).toBe(200);
  }
  const res = await post(manager, `/walk-ins/${id}/aadhaar/submit`, { photo_matches });
  expect(res.status, res.text).toBe(202);
  return res.body.data;
}
const look = async (s: Session, id: string) => (await s.agent.get(`/api/v1/walk-ins/${id}`)).body.data;

beforeAll(async () => {
  h = await startHarness('api_aadhaar_first', { aadhaarQr: { testSignerPem: signer.publicPem } });
  await askPanCheck(h);
  admin = await adminSession(h);
  manager = await officeSession(h, 'manager');
  credit = await officeSession(h, 'credit');
  blank = await sharp({ create: { width: 800, height: 500, channels: 3, background: '#ffffff' } }).png().toBuffer();
  qrBack = await cardBack(await secureQrText(signer.privatePem));
}, 120_000);
afterAll(async () => h?.close());

describe('R-01: who finishes the Aadhaar check', () => {
  it('the Branch Manager finishes it alone when the QR is read', async () => {
    const id = await walkIn();
    expect(await sendForCheck(id, qrBack)).toMatchObject({ status: 'verified', walk_in_status: 'verified', reason: 'qr_genuine' });
    expect(await look(manager, id)).toMatchObject({ status: 'verified', aadhaar_masked: 'XXXXXXXX4321' });
    expect((await post(manager, `/walk-ins/${id}/convert`)).status).toBe(201);
  });

  it('when it is not read, only the Admin accepts, with the last four digits, and it says "checked by hand"', async () => {
    const id = await walkIn();
    expect(await sendForCheck(id, blank)).toMatchObject({ status: 'manual_review', reason: 'no_secure_qr_found' });
    const accept = { decision: 'accept', remarks: 'DUMMY: card compared' };
    for (const s of [manager, credit]) expect((await post(s, `/walk-ins/${id}/aadhaar/review`, { ...accept, aadhaar_last4: '8642' })).status).toBe(403);
    expect((await post(manager, `/walk-ins/${id}/convert`)).body.code).toBe('aadhaar_not_verified');

    // A picture with no QR and no number read is never enough by itself.
    const none = await post(admin, `/walk-ins/${id}/aadhaar/review`, accept);
    expect([none.status, none.body.errors[0].field]).toEqual([422, 'aadhaar_last4']);
    expect((await post(admin, `/walk-ins/${id}/aadhaar/review`, { ...accept, aadhaar_last4: '234567890124' })).status).toBe(422);

    expect((await post(admin, `/walk-ins/${id}/aadhaar/review`, { ...accept, aadhaar_last4: '8642' })).status).toBe(200);
    expect(await look(manager, id)).toMatchObject({ status: 'verified', shown: 'checked_by_hand', aadhaar_masked: 'XXXXXXXX8642' });
    const row = (await manager.agent.get('/api/v1/walk-ins?status=verified')).body.data.find((r: { id: string }) => r.id === id);
    expect(row.shown).toBe('checked_by_hand');
    const [log] = await ownerQuery(h, "SELECT after_data FROM audit_logs WHERE entity_id = $1 AND action = 'walk_in.aadhaar_accept'", [id]);
    expect(log.after_data).toMatchObject({ checked: 'by_hand', last4_typed: true });
    expect(JSON.stringify(log)).not.toContain('8642');
  });

  it('digits signed in the QR cannot be typed over', async () => {
    const id = await walkIn({ full_name: 'DUMMY Someone Else' });
    expect(await sendForCheck(id, qrBack)).toMatchObject({ status: 'manual_review', reason: 'details_mismatch' });
    const res = await post(admin, `/walk-ins/${id}/aadhaar/review`, { decision: 'accept', remarks: 'DUMMY: married name', aadhaar_last4: '9999' });
    expect([res.status, res.body.errors[0].field]).toEqual([422, 'aadhaar_last4']);
  });

  it('a check is named after who settled it, and a MOCK result is "not checked"', () => {
    const at = (status: string, reviewed_by: string | null, is_mock = false) => shownAs({ status, reviewed_by, is_mock });
    expect(at('verified', null)).toBe('verified');
    expect(at('verified', 'admin')).toBe('checked_by_hand');
    expect(at('rejected', 'admin')).toBe('rejected');
    expect(at('manual_review', null, true)).toBe('manual_review');
    expect(at('verified', null, true)).toBe('not_checked');
    expect(at('failed', null, true)).toBe('not_checked');
  });
});

describe('Aadhaar first: no loan is submitted without a checked Aadhaar', () => {
  /** A borrower with everything else in place; only the Aadhaar check is taken away. */
  async function borrower(name: string) {
    const c = await completeCustomer(h, name, 'AF');
    await ownerQuery(h, "DELETE FROM verifications WHERE customer_id = $1 AND verification_type = 'aadhaar'", [c.id]);
    await ownerQuery(h, "DELETE FROM customer_identifiers WHERE customer_id = $1 AND id_type = 'aadhaar'", [c.id]);
    const [product] = await ownerQuery(h, "SELECT id FROM loan_products WHERE loan_type = 'individual' AND is_active");
    const made = await post(manager, '/applications', { product_id: product.id, customer_id: c.id, requested_total: '10000', tenure_weeks: 10, purpose: 'DUMMY loan' });
    expect(made.status, made.text).toBe(201);
    return { id: c.id, app: made.body.data.id as string };
  }
  const submit = async (app: string) => {
    const [a] = await ownerQuery(h, 'SELECT version FROM loan_applications WHERE id = $1', [app]);
    return post(manager, `/applications/${app}/submit`, { version: a.version });
  };
  const problem = async (app: string) => {
    const r = await submit(app);
    expect([r.status, r.body.code]).toEqual([422, 'submission_incomplete']);
    return r.body.errors.filter((e: { field: string }) => e.field === 'aadhaar').map((e: { message: string }) => e.message);
  };
  const profile = async (id: string) => (await manager.agent.get(`/api/v1/customers/${id}`)).body.data;

  it('refuses pictures alone, waits for the Admin, and needs the last four digits', async () => {
    const b = await borrower('DUMMY Pictures Only');
    // Both sides of the card are on file, yet that is never enough by itself.
    expect((await profile(b.id)).documents.map((d: { document_type: string }) => d.document_type)).toEqual(expect.arrayContaining(['aadhaar_front', 'aadhaar_back']));
    expect(await problem(b.app)).toEqual(['DUMMY Pictures Only: the Aadhaar is not checked yet. Its QR must be read, or the Admin must look at the card']);
    expect((await profile(b.id)).aadhaar_check).toMatchObject({ shown: 'not_submitted', enough: false });

    const [consent] = await ownerQuery(h, "SELECT id FROM consent_records WHERE customer_id = $1 AND purpose = 'aadhaar_verification'", [b.id]);
    const [front] = await ownerQuery(h, "SELECT id FROM customer_documents WHERE customer_id = $1 AND document_type = 'aadhaar_front' AND is_current", [b.id]);
    const start = await post(manager, '/verifications', { customer_id: b.id, verification_type: 'aadhaar', consent_id: consent.id, subject_document_id: front.id });
    expect(start.status, start.text).toBe(202);
    const check = `/verifications/${start.body.data.id}/review`;
    expect(await problem(b.app)).toEqual(['DUMMY Pictures Only: the Admin has not looked at the Aadhaar card yet']);

    const ok = { decision: 'verified', remarks: 'DUMMY: card compared' };
    for (const s of [manager, credit]) expect((await post(s, check, { ...ok, aadhaar_last4: '8642' })).status).toBe(403);
    const none = await post(admin, check, ok);
    expect([none.status, none.body.errors[0].field]).toEqual([422, 'aadhaar_last4']);
    expect((await post(admin, check, { ...ok, aadhaar_last4: '8642' })).status).toBe(200);
    const p = await profile(b.id);
    expect(p.aadhaar_check).toEqual({ shown: 'checked_by_hand', enough: true, why: null });
    expect(p.identifiers.find((i: { type: string; current: boolean }) => i.type === 'aadhaar' && i.current).masked).toBe('XXXXXXXX8642');
    const sent = await submit(b.app);
    expect(sent.status, sent.text).toBe(200);
  });

  it('a card the Admin refused does not carry a loan', async () => {
    const b = await borrower('DUMMY Refused Card');
    await aadhaarByHand(h, b.id);
    await ownerQuery(h, "UPDATE verifications SET status = 'rejected' WHERE customer_id = $1 AND verification_type = 'aadhaar'", [b.id]);
    expect(await problem(b.app)).toEqual(['DUMMY Refused Card: the Admin did not accept the Aadhaar card']);
  });

  it.each([
    ['the last four digits', (id: string) => manager.agent.put(`/api/v1/customers/${id}/identifiers`).set('X-CSRF-Token', manager.csrf).send({ id_type: 'aadhaar', value: '1111' })],
    ['the date of birth', async (id: string) => manager.agent.patch(`/api/v1/customers/${id}`).set('X-CSRF-Token', manager.csrf).send({ version: (await profile(id)).version, date_of_birth: '1991-02-03' })],
    ['the picture of the card', async (id: string) => post(manager, `/customers/${id}/documents`, { document_type: 'aadhaar_back', file_id: await cleanFile(h, h.ids.managerId, 'identity') })],
  ])('a change to %s sends the card back to be checked', async (what, change) => {
    const b = await borrower(`DUMMY Changed ${what}`);
    await aadhaarByHand(h, b.id);
    expect((await profile(b.id)).aadhaar_check.enough).toBe(true);
    const r = await change(b.id);
    expect(r.status, r.text).toBeLessThan(300);
    expect((await profile(b.id)).aadhaar_check).toMatchObject({ shown: 'pending', enough: false });
    expect(await problem(b.app)).toHaveLength(1);
  });

  it('a customer registered from a walk-in with a read QR needs nothing more', async () => {
    const id = await walkIn();
    await sendForCheck(id, qrBack);
    const conv = await post(manager, `/walk-ins/${id}/convert`, { duplicate_ack: true });
    expect(conv.status, conv.text).toBe(201);
    expect((await profile(conv.body.data.customer_id)).aadhaar_check).toMatchObject({ enough: true, why: null });
  });

  it('takes the date of birth from the QR, and refuses a person under 18 by it', async () => {
    const id = await walkIn({ date_of_birth: '1980-01-01' });
    expect(await sendForCheck(id, qrBack)).toMatchObject({ status: 'manual_review', reason: 'details_mismatch' });
    expect(String((await look(admin, id)).date_of_birth).slice(0, 10)).toBe('1989-06-15');

    const young = `${new Date().getFullYear() - 15}-01-02`;
    const child = await cardBack(await secureQrText(signer.privatePem, { fields: { dob: young.split('-').reverse().join('-') } }));
    const typedOlder = await walkIn();
    const up = await upload(manager, typedOlder, 'back', child);
    expect([up.status, up.body.errors?.[0]?.field]).toEqual([422, 'date_of_birth']);
    expect(await ownerQuery(h, 'SELECT 1 FROM walk_in_documents WHERE walk_in_id = $1', [typedOlder])).toEqual([]);
  });
});

describe('R-04: a MOCK result is "Not checked", and production refuses it', () => {
  const inProduction = async (fn: () => Promise<void>) => {
    const config = h.built.app.get<AppConfig>(CONFIG);
    const before = config.env;
    await ownerQuery(h, 'UPDATE settings SET is_confirmed = true');
    config.env = 'production';
    try {
      await fn();
    } finally {
      config.env = before;
    }
  };
  const drain = () => h.built.app.get(VerificationsService).drain();
  let app: string;
  let customer: string;
  let check: string;

  it('shows the MOCK PAN result as not checked on every page that lists it', async () => {
    const c = await completeCustomer(h, 'DUMMY Mock Pan', 'AF');
    customer = c.id;
    const [product] = await ownerQuery(h, "SELECT id FROM loan_products WHERE loan_type = 'individual' AND is_active");
    app = (await post(manager, '/applications', { product_id: product.id, customer_id: c.id, requested_total: '10000', tenure_weeks: 10, purpose: 'DUMMY loan' })).body.data.id;
    const start = await post(manager, '/verifications', { customer_id: c.id, verification_type: 'pan', consent_id: c.panConsent });
    expect(start.status, start.text).toBe(202);
    check = start.body.data.id;
    await drain();
    const [v] = await ownerQuery(h, 'SELECT v.status, a.version FROM verifications v, loan_applications a WHERE v.id = $1 AND a.id = $2', [check, app]);
    expect(v.status).toBe('verified');
    expect((await manager.agent.get(`/api/v1/verifications/${check}`)).body.data.shown).toBe('not_checked');
    expect((await manager.agent.get(`/api/v1/verifications?customer_id=${c.id}&type=pan`)).body.data[0].shown).toBe('not_checked');
    expect((await manager.agent.get(`/api/v1/applications/${app}`)).body.data.members[0].checks).toEqual([
      { type: 'aadhaar', status: 'verified', shown: 'checked_by_hand' },
      { type: 'pan', status: 'verified', shown: 'not_checked' },
    ]);
    expect((await post(manager, `/applications/${app}/submit`, { version: v.version })).body.data.status).toBe('verification_completed');
    const checks = (await admin.agent.get(`/api/v1/approvals/${app}`)).body.data.members[0].checks;
    expect(checks.find((x: { verification_type: string }) => x.verification_type === 'pan').shown).toBe('not_checked');
  });

  it('production does not count it, does not approve on it, and lets the real check start', async () => {
    let [a] = await ownerQuery(h, 'SELECT version FROM loan_applications WHERE id = $1', [app]);
    expect((await post(admin, `/applications/${app}/start-review`, { version: a.version })).status).toBe(200);
    [a] = await ownerQuery(h, 'SELECT version FROM loan_applications WHERE id = $1', [app]);
    const [m] = await ownerQuery(h, 'SELECT id FROM application_members WHERE application_id = $1', [app]);
    const [policy] = await ownerQuery(h, "SELECT id FROM interest_policies WHERE status = 'approved' LIMIT 1");
    await reauth(admin);
    await inProduction(async () => {
      expect((await manager.agent.get(`/api/v1/applications/${app}`)).body.data.members[0].checks[1]).toEqual({ type: 'pan', status: 'not_submitted', shown: 'not_checked' });
      const no = await post(admin, `/applications/${app}/approve`, { version: a.version, interest_policy_id: policy.id, tenure_weeks: 10, members: [{ application_member_id: m.id, decision: 'approved', sanctioned_amount: '10000' }] });
      expect([no.status, no.body.code, no.body.errors?.[0]?.message]).toEqual([422, 'submission_incomplete', 'DUMMY Mock Pan: the pan check was a MOCK and does not count']);
      // The MOCK itself does not run in production either: the check may start again, but only with a real provider.
      const [consent] = await ownerQuery(h, "SELECT id FROM consent_records WHERE customer_id = $1 AND purpose = 'pan_verification'", [customer]);
      expect((await post(manager, '/verifications', { customer_id: customer, verification_type: 'pan', consent_id: consent.id })).status).toBeGreaterThanOrEqual(500);
      expect(await ownerQuery(h, 'SELECT count(*)::int AS n FROM verification_attempts WHERE verification_id = $1', [check])).toEqual([{ n: 1 }]);
    });
  });

  it('a card signed with the DUMMY key registers nobody in production', async () => {
    const checked = await walkIn();
    await sendForCheck(checked, qrBack);
    expect((await look(manager, checked)).shown).toBe('not_checked');
    expect((await manager.agent.get('/api/v1/walk-ins?status=verified')).body.data.find((r: { id: string }) => r.id === checked).shown).toBe('not_checked');
    const next = await walkIn();
    for (const [part, bytes] of [['front', blank], ['back', qrBack]] as const) await upload(manager, next, part, bytes);
    await inProduction(async () => {
      expect((await post(manager, `/walk-ins/${checked}/convert`, { duplicate_ack: true })).body.code).toBe('aadhaar_not_verified');
      expect((await post(manager, `/walk-ins/${next}/aadhaar/submit`, { photo_matches: true })).body.code).toBe('aadhaar_not_ready');
    });
    // Outside production the DUMMY card still works, so the flow can be tried.
    expect((await post(manager, `/walk-ins/${checked}/convert`, { duplicate_ack: true })).status).toBe(201);
  });
});
