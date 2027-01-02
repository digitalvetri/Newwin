/**
 * Aadhaar Secure QR check, PAN and credit score on a walk-in, encrypted API key (decision 0022).
 * DUMMY people only. QRs are signed with a key made for this run.
 */
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadUidaiCertificates, readAadhaarQr } from '../src/modules/walk-ins/aadhaar-qr';
import { readRelative } from '../src/modules/walk-ins/aadhaar-qr-details';
import { adminSession, agentSession, officeSession, ownerQuery, startHarness, type Harness, type Session } from './harness';
import { loadConfig } from '../src/config/config';
import { cardBack, dummySigner, eAadhaarPdf, OLD_XML_QR, secureQrText } from './secure-qr';

const signer = dummySigner();
const stranger = dummySigner();
let h: Harness;
let admin: Session;
let manager: Session;
let agentA: Session;
let bureau: Server;
const asked: { auth: string | undefined; body: Record<string, unknown> }[] = [];
let bureauStatus = 200;

const front = readFileSync(join(__dirname, 'fixtures', 'card-masked.png'));
const post = (s: Session, path: string, body: object = {}) => s.agent.post(`/api/v1${path}`).set('X-CSRF-Token', s.csrf).send(body);
const put = (s: Session, path: string, body: object) => s.agent.put(`/api/v1${path}`).set('X-CSRF-Token', s.csrf).send(body);
const raw = (s: Session, method: 'post' | 'put', path: string, bytes: Buffer) => s.agent[method](`/api/v1${path}`).set('X-CSRF-Token', s.csrf).set('X-Aadhaar-Consent', 'given').set('Content-Type', 'application/octet-stream').send(bytes);
const setting = async (key: string, value: unknown) => expect((await put(admin, `/settings/${key}`, { value, is_confirmed: false, reason: 'DUMMY test change' })).status).toBe(200);

let mobile = 9810000000;
async function walkIn(over: object = {}): Promise<string> {
  const res = await post(agentA, '/walk-ins', {
    full_name: 'DUMMY Meena Kumari', date_of_birth: '1989-06-15', gender: 'female', primary_mobile: String(++mobile), branch_id: h.ids.branch1,
    consent: { notice_version: 'DUMMY-v1', language: 'ta', method: 'in_app' }, spouse_name: 'DUMMY Selvam',
    address: { door_number: '12/4 A', street: 'Gandhi Street', area: 'Ram Nagar', city: 'Coimbatore', state: 'Tamil Nadu', pin_code: '641009' },
    ...over,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data.id;
}
/** Uploads both sides and sends them for checking. */
async function check(id: string, back: Buffer, photo_matches = true, frontSide = front) {
  expect((await raw(agentA, 'put', `/walk-ins/${id}/aadhaar?part=front`, frontSide)).status).toBe(200);
  const up = await raw(agentA, 'put', `/walk-ins/${id}/aadhaar?part=back`, back);
  expect(up.status, JSON.stringify(up.body)).toBe(200);
  const res = await post(agentA, `/walk-ins/${id}/aadhaar/submit`, { photo_matches });
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  return { upload: up.body.data, result: res.body.data };
}

let genuine: Buffer;
beforeAll(async () => {
  h = await startHarness('api_aadhaar_qr', { aadhaarQr: { testSignerPem: signer.publicPem } });
  admin = await adminSession(h);
  manager = await officeSession(h, 'manager');
  agentA = await agentSession(h, 'agentA');
  genuine = await cardBack(await secureQrText(signer.privatePem));
  bureau = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      asked.push({ auth: req.headers.authorization, body: JSON.parse(body) });
      res.writeHead(bureauStatus, { 'content-type': 'application/json' });
      res.end(JSON.stringify(bureauStatus === 200 ? { data: { client_id: 'DUMMY-REF-1', credit_score: '712', active_accounts: 2 } } : { message: 'DUMMY provider refused' }));
    });
  });
  await new Promise<void>((r) => bureau.listen(0, '127.0.0.1', r));
}, 120_000);
afterAll(async () => {
  bureau?.close();
  await h?.close();
});

/** The reply as text, without its random IDs: those can hold any three digits, so a search for a score hit one by chance. */
const withoutIds = (body: unknown) => JSON.stringify(body).replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, '');

describe('the QR reader (unit)', () => {
  it('ships UIDAI’s certificates and trusts nobody else', async () => {
    const uidai = loadUidaiCertificates();
    expect(uidai).toHaveLength(9);
    const r = readAadhaarQr(await secureQrText(signer.privatePem), uidai);
    expect(r.ok && r.signature).toBe('INVALID');
  });
  it('accepts the right signature and refuses one changed letter', async () => {
    const good = readAadhaarQr(await secureQrText(signer.privatePem), [signer.publicPem]);
    expect(good.ok && [good.signature, good.decoded.data.name, good.decoded.data.dob, good.decoded.data.aadhaarLast4, good.decoded.data.qrMadeOn]).toEqual(['VALID', 'DUMMY Meena Kumari', '1989-06-15', '4321', '2024-06-15']);
    const bad = readAadhaarQr(await secureQrText(signer.privatePem, { tamper: true }), [signer.publicPem]);
    expect(bad.ok && bad.signature).toBe('INVALID');
  });
  it('never reads the old QR, which holds the full number', () => {
    expect(readAadhaarQr(OLD_XML_QR, [signer.publicPem])).toMatchObject({ ok: false, reason: 'OLD_XML_QR' });
    expect(readAadhaarQr('https://example.test', [])).toMatchObject({ ok: false, reason: 'NOT_SECURE_QR' });
  });
  it('knows father from husband and does not guess C/O', () => {
    expect(readRelative('D/O: DUMMY Raman')).toEqual({ father_name: 'DUMMY Raman' });
    expect(readRelative('S/O DUMMY Raman')).toEqual({ father_name: 'DUMMY Raman' });
    expect(readRelative('W/O: DUMMY Selvam')).toEqual({ spouse_name: 'DUMMY Selvam' });
    expect(readRelative('C/O: DUMMY Someone')).toEqual({});
  });
});

it('production refuses the DUMMY signing key (rule 6)', () => {
  const before = { ...process.env };
  Object.assign(process.env, { APP_ENV: 'production', DATABASE_URL: 'postgres://x@127.0.0.1/x', AADHAAR_QR_TEST_SIGNER_FILE: '/any.pem' });
  try {
    expect(() => loadConfig()).toThrow(/AADHAAR_QR_TEST_SIGNER_FILE/);
  } finally {
    process.env = before;
  }
});

describe('reading a genuine card', () => {
  it('fills every detail and the photo, labels the DUMMY signer, and stores nothing', async () => {
    const before = await ownerQuery(h, 'SELECT count(*)::int AS n FROM files');
    const res = await raw(agentA, 'post', '/walk-ins/read-aadhaar?part=back', genuine);
    expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(200);
    expect(res.body.data).toMatchObject({
      full_name: 'DUMMY Meena Kumari', date_of_birth: '1989-06-15', gender: 'female', spouse_name: 'DUMMY Selvam',
      address: { door_number: '12/4 A', street: 'Gandhi Street', area: 'Ram Nagar', village: 'Coimbatore', city: 'Coimbatore', district: 'Coimbatore', state: 'Tamil Nadu', pin_code: '641009', landmark: 'Near DUMMY Temple, PO Ram Nagar' },
      qr: { status: 'genuine', is_test: true, aadhaar_masked: 'XXXXXXXX4321', made_on: '2024-06-15' },
    });
    const jpeg = Buffer.from(res.body.data.qr.photo.split(',')[1], 'base64');
    expect(await sharp(jpeg).metadata()).toMatchObject({ format: 'jpeg', width: 48, height: 60 });
    expect(await ownerQuery(h, 'SELECT count(*)::int AS n FROM files')).toEqual(before);
  });
  it('reads a sideways phone photo too', async () => {
    const res = await raw(agentA, 'post', '/walk-ins/read-aadhaar?part=back', await sharp(genuine).rotate(90).jpeg({ quality: 80 }).toBuffer());
    expect(res.body.data.qr.status).toBe('genuine');
  });
});

describe('checking a walk-in', () => {
  it('a genuine QR and the photo tick verify the person; the customer form is filled from the Aadhaar', async () => {
    const id = await walkIn();
    const { upload, result } = await check(id, genuine);
    expect(upload).toMatchObject({ qr_found: true, qr_status: 'genuine', mismatch: [], last4_read: true });
    expect(result).toMatchObject({ status: 'verified', walk_in_status: 'verified', reason: 'qr_genuine', is_mock: true });
    expect((await ownerQuery(h, 'SELECT method, status FROM verifications WHERE walk_in_id=$1', [id]))[0]).toEqual({ method: 'offline_qr', status: 'verified' });
    const seen = (await agentA.agent.get(`/api/v1/walk-ins/${id}`)).body.data;
    expect(seen.aadhaar_masked).toBe('XXXXXXXX4321');
    const photo = seen.documents.find((d: { photo_file_id: string | null }) => d.photo_file_id).photo_file_id;
    const agentB = await agentSession(h, 'agentB');
    expect((await post(agentB, `/files/${photo}/view-link`, { purpose: 'DUMMY test' })).status).toBe(404);

    const conv = await post(agentA, `/walk-ins/${id}/convert`);
    expect(conv.status, JSON.stringify(conv.body)).toBe(201);
    const c = (await agentA.agent.get(`/api/v1/customers/${conv.body.data.customer_id}`)).body.data;
    expect(c).toMatchObject({ full_name: 'DUMMY Meena Kumari', gender: 'female', spouse_name: 'DUMMY Selvam', father_name: null, photo_file_id: photo });
    expect(c.readiness.missing).not.toContain('aadhaar');
  });

  it('the stored back image has no readable QR left', async () => {
    const id = await walkIn();
    await check(id, genuine);
    const [f] = await ownerQuery(h, "SELECT f.id, f.storage_key, f.is_encrypted FROM walk_in_documents d JOIN files f ON f.id=d.file_id WHERE d.walk_in_id=$1 AND d.document_type='aadhaar_back'", [id]);
    const { FileStorage } = await import('../src/modules/files/file-storage');
    const stored = await h.built.app.get(FileStorage, { strict: false }).open(f as { id: string; storage_key: string; is_encrypted: boolean });
    const again = await raw(agentA, 'post', '/walk-ins/read-aadhaar?part=back', stored);
    expect(again.body.data.qr.status).toBe('none');
  });

  it('an e-Aadhaar PDF verifies the person too, and both its QRs are blacked out in the stored page', async () => {
    const id = await walkIn();
    const up = await raw(agentA, 'put', `/walk-ins/${id}/aadhaar?part=pdf`, await eAadhaarPdf(await secureQrText(signer.privatePem)));
    expect(up.body.data, JSON.stringify(up.body)).toMatchObject({ qr_status: 'genuine', mismatch: [] });
    expect((await post(agentA, `/walk-ins/${id}/aadhaar/submit`, { photo_matches: true })).body.data).toMatchObject({ status: 'verified', reason: 'qr_genuine' });
    const [f] = await ownerQuery(h, 'SELECT f.id, f.storage_key, f.is_encrypted FROM walk_in_documents d JOIN files f ON f.id=d.file_id WHERE d.walk_in_id=$1', [id]);
    const { FileStorage } = await import('../src/modules/files/file-storage');
    const stored = await h.built.app.get(FileStorage, { strict: false }).open(f as { id: string; storage_key: string; is_encrypted: boolean });
    const { width, height } = await sharp(stored).metadata();
    // The middle of each QR, as a share of the page: black means covered.
    for (const [x, y] of [[(1630 + 335) / 4960, (2920 + 335) / 7016], [(3840 + 335) / 4960, (4540 + 335) / 7016]] as const) {
      const box = await sharp(stored).extract({ left: Math.round(x * width!) - 20, top: Math.round(y * height!) - 20, width: 40, height: 40 }).greyscale().raw().toBuffer();
      expect(Math.max(...box)).toBeLessThan(40);
    }
    const conv = await post(agentA, `/walk-ins/${id}/convert`);
    const c = (await agentA.agent.get(`/api/v1/customers/${conv.body.data.customer_id}`)).body.data;
    expect(c.readiness.missing).not.toContain('aadhaar');
  });

  const manual: [string, () => Promise<{ over?: object; back: Buffer; tick?: boolean }>, object][] = [
    ['no photo tick', async () => ({ back: genuine, tick: false }), { reason: 'photo_not_confirmed' }],
    ['a QR signed by someone else', async () => ({ back: await cardBack(await secureQrText(stranger.privatePem)) }), { reason: 'qr_not_genuine' }],
    ['a QR changed after signing', async () => ({ back: await cardBack(await secureQrText(signer.privatePem, { tamper: true })) }), { reason: 'qr_not_genuine' }],
    ['the old QR', async () => ({ back: await cardBack(OLD_XML_QR, '2345 6789 4321', 8) }), { reason: 'old_qr' }],
    ['a name that differs from the card', async () => ({ over: { full_name: 'DUMMY Someone Else' }, back: genuine }), { reason: 'details_mismatch' }],
    ['a birth date that differs from the card', async () => ({ over: { date_of_birth: '1990-06-15' }, back: genuine }), { reason: 'details_mismatch' }],
    ['a QR and a printed number of different people', async () => ({ back: await cardBack(await secureQrText(signer.privatePem), '2345 6789 0124') }), { reason: 'details_mismatch' }],
    ['a QR without a photo', async () => ({ back: await cardBack(await secureQrText(signer.privatePem, { photo: false })) }), { reason: 'no_photo_in_qr' }],
  ];
  it.each(manual)('%s goes to an admin', async (_n, make, want) => {
    const { over, back, tick } = await make();
    const { result } = await check(await walkIn(over), back, tick ?? true);
    expect(result).toMatchObject({ status: 'manual_review', walk_in_status: 'in_review', ...want });
  });

  it('with the check switched off, every Aadhaar goes to an admin', async () => {
    await setting('integration_aadhaar_qr_enabled', false);
    try {
      expect((await check(await walkIn(), genuine)).result).toMatchObject({ status: 'manual_review', reason: 'qr_check_off' });
    } finally {
      await setting('integration_aadhaar_qr_enabled', true);
    }
  });
});

/** Takes the right to open credit reports away from the person's role, or gives it back. */
const mayOpenReports = (who: Session, yes: boolean) =>
  ownerQuery(h, yes ? "INSERT INTO role_permissions (role_id, permission_code) SELECT role_id, 'credit_report.view' FROM user_roles WHERE user_id = $1 ON CONFLICT DO NOTHING" : "DELETE FROM role_permissions WHERE permission_code = 'credit_report.view' AND role_id IN (SELECT role_id FROM user_roles WHERE user_id = $1)", [who.userId]);

describe('PAN and credit score before registration', () => {
  const KEY = 'DUMMY-key-for-tests';
  let id: string;

  it('the API key is encrypted, never sent back and never audited', async () => {
    await setting('integration_credit_bureau_api_key', KEY);
    const row = (await admin.agent.get('/api/v1/settings')).body.data.find((s: { key: string }) => s.key === 'integration_credit_bureau_api_key');
    expect(row).toMatchObject({ value: null, is_secret: true, is_set: true });
    expect(JSON.stringify(await ownerQuery(h, 'SELECT value FROM settings'))).not.toContain(KEY);
    expect(JSON.stringify(await ownerQuery(h, 'SELECT before_data, after_data FROM audit_logs'))).not.toContain(KEY);
  });

  const pull = (s: Session, path: string, over: object = {}) => post(s, `${path}/credit-report/pull`, { request_key: randomUUID(), buy_new: false, ...over });
  const pan = (s: Session, who: string, number: string) => put(s, `/walk-ins/${who}/id-card`, { id_type: 'pan', number });

  it('needs the PAN, a provider that is on, and the person’s consent', async () => {
    id = await walkIn();
    expect((await pull(agentA, `/walk-ins/${id}`)).body.errors[0].field).toBe('pan');
    expect((await pan(agentA, id, 'ABC')).status).toBe(422);
    expect((await pan(agentA, id, 'ABCDE1234F')).body.data).toMatchObject({ id_type: 'pan', masked: 'XXXXX1234X' });
    expect((await pull(agentA, `/walk-ins/${id}`)).body.code).toBe('provider_not_configured');
    await setting('integration_credit_bureau_base_url', `http://127.0.0.1:${(bureau.address() as AddressInfo).port}`);
    await setting('integration_credit_bureau_provider', 'surepass_cibil');
    await setting('integration_credit_bureau_enabled', true);
    expect((await pull(agentA, `/walk-ins/${id}`)).body.code).toBe('consent_required');
    expect((await pull(agentA, `/walk-ins/${id}`, { consent: { notice_version: 'OLD', language: 'ta' } })).body.code).toBe('notice_outdated');
    expect(asked).toHaveLength(0);
  });

  /** C-29: each paid check is one counted expense of the branch. */
  const costs = async () => (await ownerQuery(h, "SELECT e.amount::text AS amount FROM v_expenses e JOIN paid_checks p ON p.id = e.source_id WHERE e.source = 'credit_check' AND e.is_counted AND p.walk_in_id = $1", [id])).map((x) => x.amount);

  it('two presses at the same moment buy one report (C-05)', async () => {
    const body = { request_key: randomUUID(), buy_new: false, consent: { notice_version: 'DUMMY-v1', language: 'ta' } };
    const [a, b] = await Promise.all([post(agentA, `/walk-ins/${id}/credit-report/pull`, body), post(agentA, `/walk-ins/${id}/credit-report/pull`, body)]);
    expect([a.status, b.status].sort(), a.text + b.text).toEqual([200, 409]);
    expect(asked).toHaveLength(1);
    // The same press again later gives the first answer.
    expect((await post(agentA, `/walk-ins/${id}/credit-report/pull`, body)).body.data).toMatchObject({ bought: false, failed: false, report: { bureau: 'cibil' } });
    expect(asked).toHaveLength(1);
    expect(await ownerQuery(h, 'SELECT status, charged FROM paid_checks WHERE walk_in_id = $1', [id])).toEqual([{ status: 'done', charged: true }]);
    expect(await costs()).toEqual(['98.00']);
  });

  it('whoever may not open credit reports sees only that it was done; the admin and the managers see the score', async () => {
    expect(asked[0]!.auth).toBe(`Bearer ${KEY}`);
    await mayOpenReports(agentA, false);
    const forAgent = await agentA.agent.get(`/api/v1/walk-ins/${id}`);
    expect(forAgent.body.data.credit).toMatchObject({ available: true, consent: true, report: { restricted: true } });
    expect(forAgent.body.data.credit.report).not.toHaveProperty('score');
    // A clock time may end in .712 seconds; that is not the score.
    expect(withoutIds(forAgent.body).replace(/T\d\d:\d\d:\d\d\.\d{3}Z/g, '')).not.toContain('712');
    await mayOpenReports(agentA, true);
    for (const who of [admin, manager]) expect((await who.agent.get(`/api/v1/walk-ins/${id}`)).body.data.credit.report).toMatchObject({ score: 712, active_loan_count: 2, restricted: false });
    expect((await ownerQuery(h, "SELECT provider, outcome FROM integration_logs WHERE operation='credit_report_cibil'"))).toHaveLength(1);
  });

  it('a report of the last 30 days is shown free; a new one is bought only when asked for', async () => {
    expect((await pull(manager, `/walk-ins/${id}`)).body.data).toMatchObject({ bought: false, report: { score: 712, free: true } });
    expect(asked).toHaveLength(1);
    expect((await pull(manager, `/walk-ins/${id}`, { buy_new: true })).body.data).toMatchObject({ bought: true });
    expect(asked).toHaveLength(2);
    expect(await costs()).toEqual(['98.00', '98.00']);
  });

  it('a refusal by the provider is shown, not hidden, and counted as "not known if paid"', async () => {
    bureauStatus = 402;
    const res = await pull(manager, `/walk-ins/${id}`, { buy_new: true });
    bureauStatus = 200;
    expect(res.body.data).toMatchObject({ bought: false, failed: true, charged: null, message: 'DUMMY provider refused' });
    const month = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 7);
    const list = (await admin.agent.get(`/api/v1/paid-checks?month=${month}`)).body.data;
    expect(list).toMatchObject({ not_known: 1 });
    expect(list.rows).toHaveLength(3);
    expect(withoutIds(list)).not.toMatch(/ABCDE1234F|"score"/);
    expect((await manager.agent.get(`/api/v1/paid-checks?month=${month}`)).status).toBe(403);
  });

  it('PAN, consent and report carry over on registration', async () => {
    await check(id, genuine);
    const conv = await post(agentA, `/walk-ins/${id}/convert`);
    expect(conv.status, JSON.stringify(conv.body)).toBe(201);
    const cid = conv.body.data.customer_id;
    const c = (await agentA.agent.get(`/api/v1/customers/${cid}`)).body.data;
    expect(c.identifiers.find((i: { type: string }) => i.type === 'pan').masked).toBe('XXXXX1234X');
    expect((await admin.agent.get(`/api/v1/customers/${cid}/credit-report`)).body.data).toMatchObject({ consent: true, report: { score: 712 } });
    await mayOpenReports(agentA, false);
    expect((await agentA.agent.get(`/api/v1/customers/${cid}/credit-report`)).body.data.report).toMatchObject({ restricted: true });
    await mayOpenReports(agentA, true);
    // The stored PAN still opens after moving to the customer.
    expect((await pull(manager, `/customers/${cid}`, { buy_new: true })).body.data.bought).toBe(true);
    expect(asked.at(-1)!.body).toEqual(expect.objectContaining({ pan: 'ABCDE1234F' }));
    // The same PAN cannot be used for another person.
    expect((await pan(agentA, await walkIn(), 'ABCDE1234F')).body.code).toBe('duplicate_strong');
  });
});

it('no QR content or PAN reaches the audit log', async () => {
  const audit = JSON.stringify(await ownerQuery(h, "SELECT after_data, before_data FROM audit_logs WHERE entity_type='walk_in'"));
  expect(audit).not.toContain('432120240615103000123');
  expect(audit).not.toContain('ABCDE1234F');
  expect(audit).not.toContain('"score":');
});
