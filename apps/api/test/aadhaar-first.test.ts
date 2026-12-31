/**
 * R-01 and "Aadhaar first" (A6): who may finish an Aadhaar check, what it is called on screen, and
 * that no loan is submitted without one. DUMMY people only; QRs are signed with a key made here.
 */
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { shownAs } from '../src/modules/verifications/shown';
import { adminSession, officeSession, ownerQuery, startHarness, type Harness, type Session } from './harness';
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
    full_name: 'DUMMY Meena Kumari', date_of_birth: '1989-06-15', gender: 'female', primary_mobile: String(++mobile), branch_id: h.ids.branch1, center_id: h.ids.center1,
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

  it('only a check a person settled is called "checked by hand"', () => {
    expect(shownAs({ status: 'verified', reviewed_by: null })).toBe('verified');
    expect(shownAs({ status: 'verified', reviewed_by: 'admin' })).toBe('checked_by_hand');
    expect(shownAs({ status: 'rejected', reviewed_by: 'admin' })).toBe('rejected');
    expect(shownAs({ status: 'manual_review', reviewed_by: null })).toBe('manual_review');
  });
});
