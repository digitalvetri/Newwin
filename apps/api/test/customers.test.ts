/**
 * Slice 3 gate (Appendix C): duplicate PAN refused with no personal data in the agent's message;
 * unmasked Aadhaar image refused by the server; expired or altered file links refused, and every
 * view audited. Uses DUMMY data and DUMMY card images only (test/fixtures, scripts/make-test-cards.mjs).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CONFIG, type AppConfig } from '../src/config/config';
import { signLink } from '../src/modules/files/signed-link';
import { countAadhaarLike } from '../src/modules/files/aadhaar-check';
import { adminSession, agentSession, officeSession, ownerQuery, startHarness, type Harness, type Session, uploadFile } from './harness';
import { register as registerWalkIn } from './loan-fixtures';

const fixture = (name: string) => readFileSync(join(__dirname, 'fixtures', name));
const csrf = (s: Session) => ({ 'X-CSRF-Token': s.csrf });

let h: Harness;
let admin: Session;
let manager2: Session;
let agentA: Session;
let agentB: Session;

const register = (s: Session, body: Parameters<typeof registerWalkIn>[2]) => registerWalkIn(h, s, body);
const pan = (s: Session, id: string, number: string) => s.agent.put(`/api/v1/customers/${id}/id-card`).set(csrf(s)).send({ id_type: 'pan', number });

beforeAll(async () => {
  h = await startHarness('api_customers');
  admin = await adminSession(h);
  manager2 = await officeSession(h, 'manager', 'own');
  agentA = await agentSession(h, 'agentA');
  agentB = await agentSession(h, 'agentB');
  // Agent B shares center 3 with manager2, as centers shared before C-09 still are.
  await ownerQuery(h, "INSERT INTO agent_assignments (agent_id, center_id, assigned_by, reason) VALUES ($1, $2, $3, 'DUMMY')", [h.ids.agentB, h.ids.center3, h.ids.adminId]);
});
afterAll(async () => h?.close());

describe('registration (§9.3, §27.9)', () => {
  it('saves a draft with a customer code, and the new customer is in the creator’s scope only', async () => {
    const r = await register(agentA, { full_name: 'DUMMY Lakshmi', date_of_birth: '1990-01-01', primary_mobile: '8100000001', branch_id: h.ids.branch1 });
    expect(r.status).toBe(201);
    expect(r.body.data.customer_code).toMatch(/^NWC-\d{4}$/);
    const id = r.body.data.id;
    expect((await agentA.agent.get(`/api/v1/customers/${id}`)).body.data.readiness.first_open).toBe('personal');
    expect((await agentB.agent.get(`/api/v1/customers/${id}`)).status).toBe(404);
  });

  it('warns on same mobile and date of birth, and records a review when the agent goes on', async () => {
    const body = { full_name: 'DUMMY Meena', date_of_birth: '1988-05-05', primary_mobile: '8100000002', branch_id: h.ids.branch1 };
    expect((await register(agentA, body)).status).toBe(201);
    const again = await register(agentA, { ...body, full_name: 'DUMMY Meena Two' });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('duplicate_possible');
    expect(again.body.title).toBe('A customer with these details may already exist. Request a review.');
    const acked = await register(agentA, { ...body, full_name: 'DUMMY Meena Two', duplicate_ack: true });
    expect(acked.status).toBe(201);
    expect(acked.body.warnings.map((w: { code: string }) => w.code)).toEqual(['duplicate_possible']);
    const notes = await ownerQuery(h, "SELECT payload FROM notifications WHERE template_code = 'duplicate_review' AND payload->>'customer_id' = $1", [acked.body.data.id]);
    expect(notes.length).toBeGreaterThan(0);
  });

  it('refuses a stale version (409 version_conflict)', async () => {
    const r = await register(agentA, { full_name: 'DUMMY Version', date_of_birth: '1980-01-01', primary_mobile: '8100000003', branch_id: h.ids.branch1 });
    const id = r.body.data.id;
    expect((await agentA.agent.patch(`/api/v1/customers/${id}`).set(csrf(agentA)).send({ gender: 'female', version: 1 })).status).toBe(200);
    const stale = await agentA.agent.patch(`/api/v1/customers/${id}`).set(csrf(agentA)).send({ gender: 'male', version: 1 });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('version_conflict');
  });
});

describe('gate: duplicate PAN is refused and the agent’s message has no personal data', () => {
  it('blocks the second record; the agent outside scope learns nothing, nor does the manager of another branch; the manager of the branch gets the existing ID', async () => {
    const first = await register(agentA, { full_name: 'DUMMY Kavitha Raman', date_of_birth: '1985-03-03', primary_mobile: '8200000001', branch_id: h.ids.branch1 });
    const firstId = first.body.data.id;
    const firstCode = first.body.data.customer_code;
    const set = await pan(agentA, firstId, 'abcde1234f');
    expect(set.status).toBe(200);
    expect(set.body.data.masked).toBe('XXXXX1234X');

    const second = await register(agentB, { full_name: 'DUMMY Someone Else', date_of_birth: '1992-04-04', primary_mobile: '8200000002', branch_id: h.ids.branch2 });
    expect(second.status).toBe(201);
    const dup = await pan(agentB, second.body.data.id, 'ABCDE1234F');
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe('duplicate_strong');
    const text = JSON.stringify(dup.body);
    for (const secret of ['ABCDE1234F', '1234', 'Kavitha', 'Raman', firstCode, firstId, '8200000001', '1985-03-03', 'BR-01', 'Ganapathy']) {
      expect(text, `agent message leaks ${secret}`).not.toContain(secret);
    }
    expect(dup.body.existing_customer_id).toBeUndefined();
    console.log('[gate] duplicate PAN, agent outside scope sees:', text);

    // Someone who sees only their own customers cannot reach this one at all, and learns nothing from the refusal.
    const asManager2 = await pan(manager2, second.body.data.id, 'ABCDE1234F');
    expect(asManager2.status).toBe(404);
    expect(JSON.stringify(asManager2.body)).not.toContain(firstId);
    const manager = await officeSession(h, 'manager');
    const third = await register(manager, { full_name: 'DUMMY Third Person', date_of_birth: '1992-04-04', primary_mobile: '8200000022', branch_id: h.ids.branch1 });
    expect(third.status, JSON.stringify(third.body)).toBe(201);
    const asManager = await pan(manager, third.body.data.id, 'ABCDE1234F');
    expect([asManager.status, asManager.body.existing_customer_id]).toEqual([409, firstId]);

    const blocked = await ownerQuery(h, "SELECT count(*)::int AS n FROM audit_logs WHERE action = 'customer.duplicate_blocked' AND entity_id = $1", [second.body.data.id]);
    expect(blocked[0].n).toBe(1);
    // Only ciphertext, a keyed hash and the masked form are stored.
    const rows = await ownerQuery(h, "SELECT masked_value, value_enc IS NOT NULL AS enc, blind_index IS NOT NULL AS idx FROM customer_identifiers WHERE customer_id = $1", [firstId]);
    expect(rows).toEqual([{ masked_value: 'XXXXX1234X', enc: true, idx: true }]);
  });

  it('refuses a full 12-digit Aadhaar number and keeps only the last four', async () => {
    const r = await register(agentA, { full_name: 'DUMMY Aadhaar Test', date_of_birth: '1979-09-09', primary_mobile: '8200000003', branch_id: h.ids.branch1 });
    const id = r.body.data.id;
    const full = await agentA.agent.put(`/api/v1/customers/${id}/identifiers`).set(csrf(agentA)).send({ id_type: 'aadhaar', value: '2345 6789 0124' });
    expect(full.status).toBe(422);
    expect(full.body.code).toBe('full_aadhaar_refused');
    expect(JSON.stringify(full.body)).not.toContain('2345');
    const last4 = await agentA.agent.put(`/api/v1/customers/${id}/identifiers`).set(csrf(agentA)).send({ id_type: 'aadhaar', value: '0124' });
    expect(last4.body.data.masked).toBe('XXXXXXXX0124');
  });
});

describe('gate: an unmasked Aadhaar image is never stored', () => {
  it.each([
    ['card-unmasked.png', 'spaced 4-4-4 number'],
    ['card-unmasked-joined.png', '12 digits run together'],
    ['card-unmasked-photo.png', 'tilted, blurred phone photo'],
  ])('covers the first eight digits of %s (%s) before anything is stored', async (name) => {
    const up = await uploadFile(agentA, fixture(name));
    expect(up.put!.status, JSON.stringify(up.put!.body)).toBe(200);
    const f = (await ownerQuery(h, 'SELECT id, storage_key, is_encrypted FROM files WHERE id = $1', [up.put!.body.data.file_id]))[0] as { id: string; storage_key: string; is_encrypted: boolean };
    const { FileStorage } = await import('../src/modules/files/file-storage');
    const { AadhaarImageProcessor } = await import('../src/modules/walk-ins/aadhaar-image');
    const kept = await h.built.app.get(FileStorage, { strict: false }).open(f);
    const text = await h.built.app.get(AadhaarImageProcessor, { strict: false }).readText(kept, 'test');
    expect(countAadhaarLike(text)).toBe(0);
    expect(text).not.toMatch(/2345|6789/);
    console.log(`[gate] ${name}: stored with the number covered`);
  });

  it.each(['card-masked.png', 'card-masked-x.png'])('accepts the masked card %s', async (name) => {
    const up = await uploadFile(agentA, fixture(name));
    expect(up.put!.status).toBe(200);
    expect(up.put!.body.data.scan_status).toBe('pending');
    console.log(`[gate] ${name}: ${up.put!.status} scan_status=${up.put!.body.data.scan_status}`);
  });

  it('the detector counts groups and runs, and ignores a single group', () => {
    expect(countAadhaarLike('2345 6789 0124')).toBeGreaterThan(0);
    expect(countAadhaarLike('ID 234567890124')).toBe(1);
    expect(countAadhaarLike('XXXX XXXX 0124')).toBe(0);
    expect(countAadhaarLike('DOB 01/01/1990 0124')).toBe(0);
  });

  it('checks the real type, the size, and strips EXIF from images', async () => {
    const png = fixture('card-masked.png');
    const wrongType = await uploadFile(agentA, png, { mime: 'image/jpeg', name: 'card.jpg' });
    expect(wrongType.put!.status).toBe(415);
    const tooBig = await uploadFile(agentA, png, { declaredSize: 11 * 1024 * 1024 });
    expect(tooBig.link.status).toBe(413);
    expect((await uploadFile(agentA, png, { mime: 'image/gif' })).link.status).toBe(415);
    expect((await uploadFile(agentA, Buffer.from('%PDF-1.4 dummy'), { mime: 'application/pdf', classification: 'identity', name: 'x.pdf' })).link.status).toBe(415);

    const withExif = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#888' } })
      .jpeg()
      .withExif({ IFD0: { Copyright: 'DUMMY-EXIF-MARKER' } })
      .toBuffer();
    expect(withExif.includes(Buffer.from('DUMMY-EXIF-MARKER'))).toBe(true);
    const up = await uploadFile(agentA, withExif, { mime: 'image/jpeg', classification: 'photo', name: 'photo 234567890124.jpg' });
    expect(up.put!.status).toBe(200);
    const [row] = await ownerQuery(h, 'SELECT storage_key, original_name FROM files WHERE id = $1', [up.put!.body.data.file_id]);
    const dir = (h.built.app.get(CONFIG) as AppConfig).files.dir;
    const stored = readFileSync(join(dir, row.storage_key));
    expect(stored.includes(Buffer.from('DUMMY-EXIF-MARKER'))).toBe(false);
    expect((await sharp(stored).metadata()).exif).toBeUndefined();
    expect(row.original_name).not.toContain('234567890124');
  });
});

describe('gate: expired or altered links are refused, and each view is audited', () => {
  let fileId: string;
  let customerId: string;

  beforeAll(async () => {
    const r = await register(agentA, { full_name: 'DUMMY Documents', date_of_birth: '1987-07-07', primary_mobile: '8300000001', branch_id: h.ids.branch1 });
    customerId = r.body.data.id;
    const up = await uploadFile(agentA, fixture('card-masked-x.png'));
    fileId = up.put!.body.data.file_id;
    const att = await agentA.agent.post(`/api/v1/customers/${customerId}/documents`).set(csrf(agentA)).send({ document_type: 'aadhaar_front', file_id: fileId });
    expect(att.status).toBe(201);
  });

  it('a file still being scanned cannot be opened (409 file_not_ready)', async () => {
    const r = await agentA.agent.post(`/api/v1/files/${fileId}/view-link`).set(csrf(agentA)).send({ purpose: 'Review application' });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('file_not_ready');
  });

  it('a clean file opens through a 60-second link, every request audited; other agents get 404', async () => {
    await ownerQuery(h, "UPDATE files SET scan_status = 'clean' WHERE id = $1", [fileId]);
    expect((await agentB.agent.post(`/api/v1/files/${fileId}/view-link`).set(csrf(agentB)).send({ purpose: 'Probe' })).status).toBe(404);
    const link = await agentA.agent.post(`/api/v1/files/${fileId}/view-link`).set(csrf(agentA)).send({ purpose: 'Review application' });
    expect(link.status).toBe(200);
    expect(link.body.data.expires_in).toBe(60);
    const a = await agentA.agent.get(link.body.data.url).buffer(true);
    const b = await agentA.agent.get(link.body.data.url).buffer(true);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(a.headers['cache-control']).toContain('no-store');
    expect(a.headers['content-type']).toBe('image/png');
    const views = await ownerQuery(h, "SELECT actor_id, reason FROM audit_logs WHERE action = 'file.view' AND entity_id = $1", [fileId]);
    expect(views).toHaveLength(2);
    expect(views.every((v) => v.actor_id === agentA.userId && v.reason === 'Review application')).toBe(true);
    console.log(`[gate] view link opened twice -> ${views.length} file.view audit rows`);
  });

  it('refuses an expired, altered, other-user or wrong-purpose link with 410 link_expired, and audits none of them', async () => {
    const before = (await ownerQuery(h, "SELECT count(*)::int AS n FROM audit_logs WHERE action = 'file.view' AND entity_id = $1", [fileId]))[0].n;
    const key = (h.built.app.get(CONFIG) as AppConfig).keys.session;
    const expired = signLink(key, 'view', { f: fileId, u: agentA.userId, e: Math.floor(Date.now() / 1000) - 1 });
    const link = (await agentA.agent.post(`/api/v1/files/${fileId}/view-link`).set(csrf(agentA)).send({ purpose: 'Review application' })).body.data.url as string;
    const token = link.split('/').pop()!;
    const [payload, mac] = token.split('.');
    const claims = JSON.parse(Buffer.from(payload!, 'base64url').toString());
    const altered = `${Buffer.from(JSON.stringify({ ...claims, e: claims.e + 3600 })).toString('base64url')}.${mac}`;
    const uploadAsView = signLink(key, 'upload', { f: fileId, u: agentA.userId, e: Math.floor(Date.now() / 1000) + 60 });

    const results = {
      expired: await agentA.agent.get(`/api/v1/files/content/${expired}`),
      altered: await agentA.agent.get(`/api/v1/files/content/${altered}`),
      other_user: await agentB.agent.get(link),
      upload_token: await agentA.agent.get(`/api/v1/files/content/${uploadAsView}`),
    };
    for (const [name, r] of Object.entries(results)) {
      expect(r.status, name).toBe(410);
      expect(r.body.code, name).toBe('link_expired');
      console.log(`[gate] ${name} link -> ${r.status} ${r.body.code}`);
    }
    const after = (await ownerQuery(h, "SELECT count(*)::int AS n FROM audit_logs WHERE action = 'file.view' AND entity_id = $1", [fileId]))[0].n;
    expect(after).toBe(before);
  });

  it('upload links are single-use and bound to the user', async () => {
    const png = fixture('card-masked.png');
    const link = await agentA.agent.post('/api/v1/files/upload-url').set(csrf(agentA)).send({ file_name: 'a.png', mime_type: 'image/png', size_bytes: png.length, classification: 'identity' });
    const url = link.body.data.upload_url;
    expect((await agentB.agent.put(url).set(csrf(agentB)).set('Content-Type', 'application/octet-stream').send(png)).status).toBe(410);
    expect((await agentA.agent.put(url).set(csrf(agentA)).set('Content-Type', 'application/octet-stream').send(png)).status).toBe(200);
    expect((await agentA.agent.put(url).set(csrf(agentA)).set('Content-Type', 'application/octet-stream').send(png)).status).toBe(410);
  });

  it('lists documents with versions; a new upload of the same type becomes version 2', async () => {
    const up = await uploadFile(agentA, fixture('card-masked.png'));
    await agentA.agent.post(`/api/v1/customers/${customerId}/documents`).set(csrf(agentA)).send({ document_type: 'aadhaar_front', file_id: up.put!.body.data.file_id });
    const cur = await agentA.agent.get(`/api/v1/customers/${customerId}/documents`);
    expect(cur.body.data.map((d: { version: number }) => d.version)).toEqual([2]);
    const all = await agentA.agent.get(`/api/v1/customers/${customerId}/documents?include_old=true`);
    expect(all.body.data.map((d: { version: number }) => d.version)).toEqual([2, 1]);
  });
});

describe('consents and GPS (§8.2, §27.10)', () => {
  it('refuses an outdated notice, needs consent for GPS, and refuses a second withdrawal', async () => {
    const r = await register(agentA, { full_name: 'DUMMY Consent', date_of_birth: '1983-08-08', primary_mobile: '8400000001', branch_id: h.ids.branch1 });
    const id = r.body.data.id;
    const base = { customer_id: id, purpose: 'location_capture', language: 'ta', method: 'in_app' };
    const old = await agentA.agent.post('/api/v1/consents').set(csrf(agentA)).send({ ...base, notice_version: 'v0' });
    expect(old.status).toBe(422);
    expect(old.body.code).toBe('notice_outdated');
    const signed = await agentA.agent.post('/api/v1/consents').set(csrf(agentA)).send({ ...base, method: 'signature', notice_version: 'DUMMY-v1' });
    expect(signed.status).toBe(422);

    // The pin of the house (C-08) needs the same consent; without one it is refused, and it can be given in the same step.
    const pin = (body: object = {}) => agentA.agent.post(`/api/v1/customers/${id}/house-pin`).set(csrf(agentA)).send({ latitude: 11.0168, longitude: 76.9558, accuracy_m: 12, ...body });
    const noConsent = await pin();
    expect([noConsent.status, noConsent.body.code]).toEqual([422, 'consent_required']);
    expect((await pin({ consent: { notice_version: 'v0', language: 'ta' } })).body.code).toBe('notice_outdated');

    const ok = await agentA.agent.post('/api/v1/consents').set(csrf(agentA)).send({ ...base, notice_version: 'DUMMY-v1' });
    expect(ok.status).toBe(201);
    expect((await pin()).status).toBe(201);
    const w1 = await agentA.agent.post(`/api/v1/consents/${ok.body.data.id}/withdraw`).set(csrf(agentA)).send({ reason: 'Customer request' });
    expect(w1.status).toBe(200);
    const w2 = await agentA.agent.post(`/api/v1/consents/${ok.body.data.id}/withdraw`).set(csrf(agentA)).send({ reason: 'Customer request' });
    expect(w2.status).toBe(409);
    expect(w2.body.code).toBe('already_withdrawn');
    expect((await pin()).body.code).toBe('consent_required');
  });
});
