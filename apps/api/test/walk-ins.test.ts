/**
 * Walk-in verification before registration (decision 0011). DUMMY people and DUMMY card images
 * only (test/fixtures). Covers: masking on upload, QR blackout, the PDF path, manual review,
 * conversion to a customer, agent scope (404), and that no full number is stored or audited.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isPasswordError, parseTsv, planMask } from '../src/modules/walk-ins/aadhaar-image';
import { adminSession, agentSession, ownerQuery, startHarness, type Harness, type Session } from './harness';

const fixture = (name: string) => readFileSync(join(__dirname, 'fixtures', name));
let h: Harness;
let admin: Session;
let agentA: Session;
let agentB: Session;

const consent = { notice_version: 'DUMMY-v1', language: 'ta', method: 'in_app' };
const person = (mobile: string) => ({ full_name: 'DUMMY Walk In', date_of_birth: '1990-01-01', primary_mobile: mobile, branch_id: h.ids.branch1, center_id: h.ids.center1, consent });

async function create(s: Session, mobile: string): Promise<string> {
  const res = await s.agent.post('/api/v1/walk-ins').set('X-CSRF-Token', s.csrf).send(person(mobile));
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  expect(res.body.data.walk_in_code).toMatch(/^NWW-\d{6}$/);
  return res.body.data.id;
}
const upload = (s: Session, id: string, part: string, bytes: Buffer) =>
  s.agent.put(`/api/v1/walk-ins/${id}/aadhaar?part=${part}`).set('X-CSRF-Token', s.csrf).set('Content-Type', 'application/octet-stream').send(bytes);
const post = (s: Session, path: string, body: object = {}) => s.agent.post(path).set('X-CSRF-Token', s.csrf).send(body);

/** A DUMMY one-page PDF with the number as text, so pdftoppm renders it and OCR reads it. */
function dummyPdf(): Buffer {
  const c = 'BT /F1 28 Tf 40 120 Td (DUMMY E-AADHAAR TEST) Tj ET BT /F1 36 Tf 40 50 Td (2345 6789 0124) Tj ET';
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 420 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>', `<< /Length ${c.length} >>\nstream\n${c}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  let out = '%PDF-1.4\n';
  const offs: number[] = [];
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const x = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer << /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/** A DUMMY card back with a QR code (zxing writer) and the number printed under it. */
async function cardWithQr(): Promise<Buffer> {
  const w = await import('zxing-wasm/writer');
  const wasm = readFileSync(join(require.resolve('zxing-wasm/writer'), '..', '..', '..', 'writer', 'zxing_writer.wasm'));
  w.prepareZXingModule({ overrides: { wasmBinary: wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) as ArrayBuffer } });
  const out = await w.writeBarcode('DUMMY TEST QR - NOT A REAL AADHAAR', { format: 'QRCode', scale: 6 });
  const qr = Buffer.from(await out.image!.arrayBuffer());
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="760" height="460"><rect width="760" height="460" fill="#fafaf5"/><text x="40" y="60" font-family="DejaVu Sans" font-size="22">DUMMY TEST CARD BACK</text><text x="40" y="420" font-family="DejaVu Sans" font-weight="bold" font-size="40">2345 6789 0124</text></svg>`;
  return sharp(Buffer.from(svg)).composite([{ input: qr, left: 480, top: 100 }]).png().toBuffer();
}

beforeAll(async () => {
  h = await startHarness('api_walk_ins');
  admin = await adminSession(h);
  agentA = await agentSession(h, 'agentA');
  agentB = await agentSession(h, 'agentB');
}, 120_000);
afterAll(async () => h?.close());

describe('masking plan (unit)', () => {
  const word = (text: string, left: number, line = 'a') => ({ text, left, top: 10, width: 40, height: 20, line });
  it('masks the first two groups of a 4-4-4 number and keeps the last four', () => {
    const p = planMask([word('2345', 0), word('6789', 50), word('0124', 100)]);
    expect(p.boxes.map((b) => b.left)).toEqual([0, 50]);
    expect(p.last4).toBe('0124');
  });
  it('masks both groups when only two were read, and keeps no last four', () => {
    const p = planMask([word('6789', 50), word('0124', 100)]);
    expect(p.boxes).toHaveLength(2);
    expect(p.last4).toBeNull();
  });
  it('masks most of a 12-digit word and leaves a year alone', () => {
    const p = planMask([word('234567890124', 0), word('1990', 0, 'b')]);
    expect(p.boxes).toHaveLength(1);
    expect(p.boxes[0]!.width).toBe(30);
    expect(p.last4).toBe('0124');
  });
  it('reads tesseract TSV words', () => {
    const tsv = 'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n5\t1\t1\t1\t1\t1\t10\t20\t30\t40\t95\t2345\n';
    expect(parseTsv(tsv)).toEqual([{ line: '1-1-1-1', left: 10, top: 20, width: 30, height: 40, text: '2345' }]);
  });
  it('recognises the poppler password error', () => {
    expect(isPasswordError('Command Line Error: Incorrect password')).toBe(true);
    expect(isPasswordError('Syntax Error: Couldn\'t read xref table')).toBe(false);
  });
});

describe('walk-in to customer', () => {
  let id: string;

  it('refuses a walk-in without the current consent notice', async () => {
    const res = await post(agentA, '/api/v1/walk-ins', { ...person('9800000001'), consent: { ...consent, notice_version: 'OLD' } });
    expect([res.status, res.body.code]).toEqual([422, 'notice_outdated']);
  });

  it('an agent records a walk-in with consent', async () => {
    id = await create(agentA, '9800000002');
    const rows = await ownerQuery(h, 'SELECT purpose, customer_id FROM consent_records WHERE walk_in_id=$1', [id]);
    expect(rows).toEqual([{ purpose: 'aadhaar_verification', customer_id: null }]);
  });

  it('records the loan-processing consent too when the person agreed at the walk-in; an old notice is refused', async () => {
    const old = await post(agentA, '/api/v1/walk-ins', { ...person('9800000009'), loan_processing_notice_version: 'OLD' });
    expect([old.status, old.body.code, old.body.errors?.[0]?.field]).toEqual([422, 'notice_outdated', 'loan_processing_notice_version']);
    const res = await post(agentA, '/api/v1/walk-ins', { ...person('9800000010'), loan_processing_notice_version: 'DUMMY-v1' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const rows = await ownerQuery(h, 'SELECT purpose, notice_version, method FROM consent_records WHERE walk_in_id=$1 ORDER BY purpose', [res.body.data.id]);
    expect(rows).toEqual([
      { purpose: 'aadhaar_verification', notice_version: 'DUMMY-v1', method: 'in_app' },
      { purpose: 'loan_processing', notice_version: 'DUMMY-v1', method: 'in_app' },
    ]);
  });

  it('cannot be submitted or converted before the Aadhaar is uploaded and verified', async () => {
    expect((await post(agentA, `/api/v1/walk-ins/${id}/aadhaar/submit`)).body.code).toBe('aadhaar_not_ready');
    expect((await post(agentA, `/api/v1/walk-ins/${id}/convert`)).body.code).toBe('aadhaar_not_verified');
  });

  it('masks an unmasked card on upload and stores only the masked image', async () => {
    const res = await upload(agentA, id, 'front', fixture('card-unmasked.png'));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toMatchObject({ part: 'front', last4_read: true });
    const [w] = await ownerQuery(h, 'SELECT aadhaar_last4 FROM walk_ins WHERE id=$1', [id]);
    expect(w.aadhaar_last4).toMatch(/^\d{4}$/);
    const [f] = await ownerQuery(h, "SELECT f.mime_type, f.original_name FROM walk_in_documents d JOIN files f ON f.id=d.file_id WHERE d.walk_in_id=$1 AND d.document_type='aadhaar_front'", [id]);
    expect(f).toEqual({ mime_type: 'image/jpeg', original_name: 'aadhaar-front-masked.jpg' });
  });

  it('blacks out a QR code on the back', async () => {
    const res = await upload(agentA, id, 'back', await cardWithQr());
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toMatchObject({ part: 'back', qr_found: true, last4_read: true });
  });

  it('refuses the wrong file type for a part', async () => {
    const res = await upload(agentA, id, 'pdf', fixture('card-masked.png'));
    expect([res.status, res.body.code]).toEqual([415, 'unsupported_type']);
  });

  it('agent B cannot see, upload to or submit agent A’s walk-in (404)', async () => {
    expect((await agentB.agent.get(`/api/v1/walk-ins/${id}`)).status).toBe(404);
    expect((await upload(agentB, id, 'front', fixture('card-masked.png'))).status).toBe(404);
    expect((await post(agentB, `/api/v1/walk-ins/${id}/aadhaar/submit`)).status).toBe(404);
    const list = await agentB.agent.get('/api/v1/walk-ins');
    expect(list.body.data.map((r: { id: string }) => r.id)).not.toContain(id);
  });

  it('a QR that is not an Aadhaar QR goes to an admin', async () => {
    const res = await post(agentA, `/api/v1/walk-ins/${id}/aadhaar/submit`);
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    expect(res.body.data).toMatchObject({ status: 'manual_review', walk_in_status: 'in_review', reason: 'not_aadhaar_qr', is_mock: false });
    const [a] = await ownerQuery(h, 'SELECT a.provider, a.is_mock, a.outcome FROM verification_attempts a JOIN verifications v ON v.id=a.verification_id WHERE v.walk_in_id=$1', [id]);
    expect(a).toEqual({ provider: 'uidai-secure-qr', is_mock: false, outcome: 'manual' });
    const notes = await ownerQuery(h, "SELECT count(*)::int AS n FROM notifications WHERE template_code='aadhaar_review'");
    expect(notes[0].n).toBeGreaterThan(0);
  });

  it('uploads are locked while in review', async () => {
    const res = await upload(agentA, id, 'front', fixture('card-masked.png'));
    expect([res.status, res.body.code]).toEqual([409, 'walk_in_locked']);
  });

  it('an agent cannot decide the review; an admin can, with remarks', async () => {
    expect((await post(agentA, `/api/v1/walk-ins/${id}/aadhaar/review`, { decision: 'accept', remarks: 'Looks right to me' })).status).toBe(403);
    expect((await post(admin, `/api/v1/walk-ins/${id}/aadhaar/review`, { decision: 'accept', remarks: '' })).status).toBe(422);
    expect((await post(admin, `/api/v1/walk-ins/${id}/aadhaar/review`, { decision: 'accept', remarks: 'Card says 2345 6789 0124' })).body.code).toBe('full_aadhaar_refused');
    const res = await post(admin, `/api/v1/walk-ins/${id}/aadhaar/review`, { decision: 'accept', remarks: 'Name, DOB and photo match' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toEqual({ walk_in_status: 'verified', verification_status: 'verified' });
  });

  it('the agent registers the verified walk-in as a customer, once', async () => {
    const res = await post(agentA, `/api/v1/walk-ins/${id}/convert`);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const customerId = res.body.data.customer_id;
    const [c] = await ownerQuery(h, 'SELECT full_name, date_of_birth::text AS dob FROM customers WHERE id=$1', [customerId]);
    expect(c).toEqual({ full_name: 'DUMMY Walk In', dob: '1990-01-01' });
    const [ident] = await ownerQuery(h, "SELECT masked_value FROM customer_identifiers WHERE customer_id=$1 AND id_type='aadhaar'", [customerId]);
    expect(ident.masked_value).toMatch(/^X{8}\d{4}$/);
    const v = await ownerQuery(h, 'SELECT status, customer_id FROM verifications WHERE walk_in_id=$1', [id]);
    expect(v).toEqual([{ status: 'verified', customer_id: customerId }]);
    expect((await ownerQuery(h, 'SELECT method FROM verifications WHERE walk_in_id=$1', [id]))[0].method).toBe('manual');
    const docs = await ownerQuery(h, 'SELECT document_type, is_masked FROM customer_documents WHERE customer_id=$1 ORDER BY document_type', [customerId]);
    expect(docs).toEqual([{ document_type: 'aadhaar_back', is_masked: true }, { document_type: 'aadhaar_front', is_masked: true }]);
    expect((await post(agentA, `/api/v1/walk-ins/${id}/convert`)).body.code).toBe('already_converted');
  });

  it('the database refuses a conversion without a verified Aadhaar check', async () => {
    const other = await create(agentA, '9800000003');
    await expect(ownerQuery(h, "UPDATE walk_ins SET status='converted', customer_id=$2 WHERE id=$1", [other, h.ids.customers.nobody])).rejects.toThrow(/no verified Aadhaar check/);
  });

  it('never stores or audits the full number', async () => {
    // Record ids (UUIDs) are removed first: their random hex can form 12 digits by chance.
    const audit = await ownerQuery(h, "SELECT count(*)::int AS n FROM audit_logs WHERE entity_type='walk_in' AND regexp_replace(coalesce(after_data::text,'') || coalesce(before_data::text,''), '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', '', 'g') ~ '\\d{4}\\D?\\d{4}\\D?\\d{4}'");
    expect(audit[0].n).toBe(0);
    // The test number's digits never appear at all.
    const digits = await ownerQuery(h, "SELECT count(*)::int AS n FROM audit_logs WHERE (coalesce(after_data::text,'') || coalesce(before_data::text,'')) ~ '2345\\D?6789'");
    expect(digits[0].n).toBe(0);
  });
});

describe('e-Aadhaar PDF', () => {
  it('renders the PDF in memory, masks it and stores one masked page', async () => {
    const id = await create(agentA, '9800000004');
    const res = await upload(agentA, id, 'pdf', dummyPdf());
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toMatchObject({ part: 'pdf', last4_read: true });
    const docs = await ownerQuery(h, 'SELECT d.document_type, f.mime_type FROM walk_in_documents d JOIN files f ON f.id=d.file_id WHERE d.walk_in_id=$1', [id]);
    expect(docs).toEqual([{ document_type: 'aadhaar_pdf_page', mime_type: 'image/jpeg' }]);
    const sub = await post(agentA, `/api/v1/walk-ins/${id}/aadhaar/submit`);
    expect(sub.body.data).toMatchObject({ status: 'manual_review', reason: 'no_secure_qr_found' });
  });

  it('refuses a broken PDF with a clear message', async () => {
    const id = await create(agentA, '9800000005');
    const res = await upload(agentA, id, 'pdf', Buffer.from('%PDF-1.4\nnot really a pdf'));
    expect([res.status, res.body.code]).toEqual([422, 'file_unusable']);
  });
});

/** DUMMY card sides with English text laid out like an Aadhaar card. Not a real person. */
function dummySide(lines: string[]): Promise<Buffer> {
  const rows = lines.map((l, i) => `<text x="40" y="${70 + i * 52}" font-family="DejaVu Sans" font-size="30">${l}</text>`).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1100" height="${120 + lines.length * 52}"><rect width="100%" height="100%" fill="#ffffff"/>${rows}</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}
const read = (s: Session, part: string, bytes: Buffer, consentGiven = true) => {
  const r = s.agent.post(`/api/v1/walk-ins/read-aadhaar?part=${part}`).set('X-CSRF-Token', s.csrf).set('Content-Type', 'application/octet-stream');
  return (consentGiven ? r.set('X-Aadhaar-Consent', 'given') : r).send(bytes);
};

describe('reading the details from the Aadhaar (decision 0012)', () => {
  let front: Buffer;
  let back: Buffer;
  beforeAll(async () => {
    front = await dummySide(['Government of India', 'DUMMY Meena Kumari', 'DOB: 15/06/1989', 'FEMALE', '2345 6789 0124']);
    back = await dummySide(['Address:', 'W/O: DUMMY Selvam, 12/4 A, Gandhi Street,', 'Ram Nagar, PO: Ram Nagar, DIST:', 'Coimbatore, Tamil Nadu - 641009', '2345 6789 0124']);
  });

  it('needs the consent first, and stores nothing', async () => {
    const before = await ownerQuery(h, 'SELECT (SELECT count(*) FROM files)::int AS f, (SELECT count(*) FROM walk_ins)::int AS w');
    const res = await read(agentA, 'front', front, false);
    expect([res.status, res.body.code]).toEqual([422, 'consent_required']);
    expect((await read(agentA, 'front', front)).status).toBe(200);
    expect(await ownerQuery(h, 'SELECT (SELECT count(*) FROM files)::int AS f, (SELECT count(*) FROM walk_ins)::int AS w')).toEqual(before);
  });

  it('reads name, birth date and gender from the front, and the address from the back, never the number', async () => {
    const f = await read(agentA, 'front', front);
    expect(f.status, JSON.stringify(f.body)).toBe(200);
    expect(f.body.data).toMatchObject({ full_name: 'DUMMY Meena Kumari', date_of_birth: '1989-06-15', gender: 'female' });
    const b = await read(agentA, 'back', back);
    expect(b.body.data.address).toMatchObject({ door_number: '12/4 A', street: 'Gandhi Street', district: 'Coimbatore', state: 'Tamil Nadu', pin_code: '641009' });
    expect(b.body.data.fields_read).toContain('address.pin_code');
    for (const r of [f, b]) expect(JSON.stringify(r.body)).not.toMatch(/2345|6789/);
    // W/O names the husband, so the form is filled with it (decision 0022).
    expect(b.body.data.spouse_name).toBe('DUMMY Selvam');
    expect(b.body.data.qr).toEqual({ status: 'none' });
  });

  it('refuses a PDF sent as a photo', async () => {
    expect((await read(agentA, 'front', Buffer.from('%PDF-1.4 x'))).status).toBe(415);
  });

  it('the checked address carries over to the customer on registration', async () => {
    const address = { door_number: '12/4 A', street: 'Gandhi Street', area: 'Ram Nagar', city: 'Coimbatore', district: 'Coimbatore', state: 'Tamil Nadu', pin_code: '641009' };
    const res = await agentA.agent.post('/api/v1/walk-ins').set('X-CSRF-Token', agentA.csrf).send({ ...person('9800000021'), full_name: 'DUMMY Meena Kumari', gender: 'female', address });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const id = res.body.data.id;
    expect((await agentA.agent.get(`/api/v1/walk-ins/${id}`)).body.data.address).toEqual(address);
    expect((await agentA.agent.post('/api/v1/walk-ins').set('X-CSRF-Token', agentA.csrf).send({ ...person('9800000022'), address: { street: 'x', pin_code: '041009' } })).status).toBe(422);
    expect((await upload(agentA, id, 'front', fixture('card-unmasked.png'))).status).toBe(200);
    expect((await upload(agentA, id, 'back', await cardWithQr())).status).toBe(200);
    expect((await post(agentA, `/api/v1/walk-ins/${id}/aadhaar/submit`)).status).toBe(202);
    expect((await post(admin, `/api/v1/walk-ins/${id}/aadhaar/review`, { decision: 'accept', remarks: 'Name, DOB, address match' })).status).toBe(200);
    const conv = await post(agentA, `/api/v1/walk-ins/${id}/convert`);
    expect(conv.status, JSON.stringify(conv.body)).toBe(201);
    const cid = conv.body.data.customer_id;
    const [c] = await ownerQuery(h, 'SELECT full_name, gender, primary_mobile FROM customers WHERE id=$1', [cid]);
    expect(c).toEqual({ full_name: 'DUMMY Meena Kumari', gender: 'female', primary_mobile: '9800000021' });
    const addrs = await ownerQuery(h, 'SELECT address_type, door_number, street, area, city, district, state, pin_code, is_current FROM customer_addresses WHERE customer_id=$1 ORDER BY address_type', [cid]);
    expect(addrs).toEqual(['permanent', 'present'].map((address_type) => ({ address_type, ...address, is_current: true })));
    // The address step stays open for years at the address and ownership.
    const prof = (await agentA.agent.get(`/api/v1/customers/${cid}`)).body.data;
    expect(prof.readiness.steps.find((x: { step: string }) => x.step === 'address').done).toBe(false);
  });

  it('the database refuses an Aadhaar number inside the address', async () => {
    await expect(ownerQuery(h, `UPDATE walk_ins SET address='{"street":"2345 6789 0124"}' WHERE id=(SELECT id FROM walk_ins LIMIT 1)`)).rejects.toThrow(/walk_ins_address_check/);
  });
});
