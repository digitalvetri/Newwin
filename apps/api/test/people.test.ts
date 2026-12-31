/**
 * C-04 to C-08 of docs/NEWWIN_FINAL.md, through the server: the scanned Aadhaar, the second ID, the bank
 * statement, customer numbers, branch moves, locked fields, the house pin, the map and the co-borrower.
 * DUMMY people only; QRs are signed with a key made for this run.
 */
import { createHash, randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { statementPages, SAMPLE } from './dummy-statement';
import { adminSession, agentSession, officeSession, ownerQuery, startHarness, uploadFile, type Harness, type Session } from './harness';
import { activeIndividualLoan, cleanFile, completeCustomer, familyIncome, register } from './loan-fixtures';
import { cardBack, dummySigner, OLD_XML_QR, secureQrText } from './secure-qr';

const signer = dummySigner();
const stranger = dummySigner();
let h: Harness;
let admin: Session;
let manager: Session;
let manager2: Session;
let agentA: Session;
let mobile = 9_770_000_000;
const next = () => String(++mobile);
const send = (s: Session, m: 'post' | 'put' | 'patch', path: string, body: object = {}) => s.agent[m](`/api/v1${path}`).set('X-CSRF-Token', s.csrf).send(body);
const get = (s: Session, path: string) => s.agent.get(`/api/v1${path}`);
const consent = { notice_version: 'DUMMY-v1', language: 'ta', method: 'in_app' };
const notice = { notice_version: 'DUMMY-v1', language: 'ta' };
const scan = (s: Session, qr_text: string) => s.agent.post('/api/v1/walk-ins/scan').set('X-CSRF-Token', s.csrf).set('X-Aadhaar-Consent', 'given').send({ qr_text });

type Seal = (bytes: Buffer, object: number) => Buffer;
/** A DUMMY PDF with one text line per row, so pdftotext gives the rows back. */
function pdf(pages: string[], lock?: { seal: Seal; trailer: string }): Buffer {
  const esc = (t: string) => t.replace(/[\\()]/g, (m) => `\\${m}`);
  const objs: Buffer[] = ['<</Type/Catalog/Pages 2 0 R>>', `<</Type/Pages/Kids[${pages.map((_p, i) => `${4 + i * 2} 0 R`).join(' ')}]/Count ${pages.length}>>`, '<</Type/Font/Subtype/Type1/BaseFont/Courier>>'].map((o) => Buffer.from(o));
  for (const [i, p] of pages.entries()) {
    const plain = Buffer.from(`BT /F 7 Tf 9 TL 20 820 Td ${p.split('\n').map((l) => `(${esc(l)}) Tj T*`).join(' ')} ET`, 'latin1');
    const c = lock ? lock.seal(plain, 5 + i * 2) : plain;
    objs.push(Buffer.from(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 700 842]/Contents ${5 + i * 2} 0 R/Resources<</Font<</F 3 0 R>>>>>>`));
    objs.push(Buffer.concat([Buffer.from(`<</Length ${c.length}>>stream\n`), c, Buffer.from('\nendstream')]));
  }
  let out = Buffer.from('%PDF-1.4\n');
  const at = objs.map((o, i) => { const n = out.length; out = Buffer.concat([out, Buffer.from(`${i + 1} 0 obj\n`), o, Buffer.from('\nendobj\n')]); return n; });
  const x = out.length;
  return Buffer.concat([out, Buffer.from(`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size ${objs.length + 1}/Root 1 0 R${lock?.trailer ?? ''}>>\nstartxref\n${x}\n%%EOF`)]);
}
/** The same PDF behind a password: the PDF standard's oldest lock (RC4, 40 bits), short enough to write here. */
function lockedPdf(pages: string[], password: string): Buffer {
  const md5 = (...b: Buffer[]) => createHash('md5').update(Buffer.concat(b)).digest();
  const rc4 = (key: Buffer, data: Buffer) => {
    const s = Array.from({ length: 256 }, (_x, i) => i);
    for (let i = 0, j = 0; i < 256; i++) { j = (j + s[i]! + key[i % key.length]!) & 255; [s[i], s[j]] = [s[j]!, s[i]!]; }
    let a = 0; let b = 0;
    return Buffer.from(data.map((v) => { a = (a + 1) & 255; b = (b + s[a]!) & 255; [s[a], s[b]] = [s[b]!, s[a]!]; return v ^ s[(s[a]! + s[b]!) & 255]!; }));
  };
  const fill = Buffer.from('28BF4E5E4E758A4164004E56FFFA01082E2E00B6D0683E802F0CA9FE6453697A', 'hex');
  const pw = Buffer.concat([Buffer.from(password), fill]).subarray(0, 32);
  const id = md5(Buffer.from('DUMMY'));
  const owner = rc4(md5(pw).subarray(0, 5), pw);
  const key = md5(pw, owner, Buffer.from([0xfc, 0xff, 0xff, 0xff]), id).subarray(0, 5);
  const seal: Seal = (bytes, n) => rc4(md5(key, Buffer.from([n & 255, n >> 8, 0, 0, 0])).subarray(0, 10), bytes);
  return pdf(pages, { seal, trailer: `/ID[<${id.toString('hex')}><${id.toString('hex')}>]/Encrypt<</Filter/Standard/V 1/R 2/P -4/O<${owner.toString('hex')}>/U<${rc4(key, fill).toString('hex')}>>>` });
}
const statement = (s: Session, path: string, bytes: Buffer, password?: string) => {
  const r = s.agent.post(`/api/v1${path}/bank-statement`).set('X-CSRF-Token', s.csrf).set('Content-Type', 'application/octet-stream');
  return (password ? r.set('X-Document-Password', password) : r).send(bytes);
};
async function walkIn(s: Session, over: object = {}): Promise<string> {
  const r = await send(s, 'post', '/walk-ins', { full_name: 'DUMMY Meena Ravi', date_of_birth: '1990-05-05', primary_mobile: next(), branch_id: h.ids.branch1, consent, ...over });
  expect(r.status, r.text).toBe(201);
  return r.body.data.id;
}
const person = (full_name: string, over: object = {}) => ({ full_name, date_of_birth: '1990-05-05', primary_mobile: next(), branch_id: h.ids.branch1, ...over });

beforeAll(async () => {
  h = await startHarness('api_people', { aadhaarQr: { testSignerPem: signer.publicPem } });
  [admin, manager, manager2, agentA] = [await adminSession(h), await officeSession(h, 'manager'), await officeSession(h, 'manager', 'own'), await agentSession(h, 'agentA')];
}, 120_000);
afterAll(async () => h?.close());

describe('C-04: scanning the Aadhaar', () => {
  it('fills every field from the QR, says whether the mobile matches, and is checked in the same step', async () => {
    const own = next();
    const qr = await secureQrText(signer.privatePem, { mobile: own });
    const read = await scan(manager, qr);
    expect(read.status, read.text).toBe(200);
    expect(read.body.data).toMatchObject({ full_name: 'DUMMY Meena Kumari', date_of_birth: '1989-06-15', gender: 'female', spouse_name: 'DUMMY Selvam', address: { door_number: '12/4 A', pin_code: '641009' }, qr: { status: 'genuine', aadhaar_masked: 'XXXXXXXX4321', photo: expect.stringMatching(/^data:image\/jpeg/) } });
    const check = read.body.data.qr.mobile_check as string;
    expect(check).not.toContain(own);
    expect((await send(manager, 'post', '/walk-ins/mobile-match', { check, mobile: own })).body.data).toEqual({ matches: true });
    expect((await send(manager, 'post', '/walk-ins/mobile-match', { check, mobile: '9000000001' })).body.data).toEqual({ matches: false });

    // What the screen sends about the person does not count: the signed QR does.
    const made = await send(manager, 'post', '/walk-ins', { full_name: 'DUMMY Typed Over', date_of_birth: '1999-01-01', primary_mobile: own, branch_id: h.ids.branch1, consent, qr_text: qr, photo_matches: true });
    expect(made.status, made.text).toBe(201);
    expect(made.body.data.check).toMatchObject({ status: 'verified', walk_in_status: 'verified', reason: 'qr_genuine' });
    const w = (await get(manager, `/walk-ins/${made.body.data.id}`)).body.data;
    expect(w).toMatchObject({ full_name: 'DUMMY Meena Kumari', mobile_matches_aadhaar: true, aadhaar_masked: 'XXXXXXXX4321', aadhaar_fields: ['full_name', 'date_of_birth', 'gender', 'spouse_name', 'address'] });
    expect(JSON.stringify(await ownerQuery(h, 'SELECT * FROM walk_ins WHERE id = $1', [w.id]))).not.toContain(qr.slice(0, 40));
  });
  it('refuses a changed QR, a QR signed by someone else, an old card and any other QR, each with a reason', async () => {
    for (const bad of [await secureQrText(signer.privatePem, { tamper: true }), await secureQrText(stranger.privatePem)]) {
      const r = await scan(manager, bad);
      expect([r.status, r.body.code], r.text).toEqual([422, 'aadhaar_qr_refused']);
      expect((await send(manager, 'post', '/walk-ins', { primary_mobile: next(), branch_id: h.ids.branch1, consent, qr_text: bad })).body.code).toBe('aadhaar_qr_refused');
    }
    const old = await scan(manager, OLD_XML_QR);
    expect([old.body.code, old.body.detail]).toEqual(['aadhaar_qr_unreadable', expect.stringContaining('old card')]);
    expect((await scan(manager, 'https://example.test/not-an-aadhaar')).body.detail).toContain('not the QR of an Aadhaar card');
  });
  it('needs the consent first', async () => {
    const r = await send(manager, 'post', '/walk-ins/scan', { qr_text: await secureQrText(signer.privatePem) });
    expect([r.status, r.body.code]).toEqual([422, 'consent_required']);
  });
  it('refuses a person under 18 at once, before anything is typed', async () => {
    const r = await scan(manager, await secureQrText(signer.privatePem, { fields: { dob: '15-06-2015' } }));
    expect([r.status, r.body.errors[0].field]).toEqual([422, 'date_of_birth']);
  });
  it('says at once that the person may already be a customer', async () => {
    await register(h, manager, { ...person('DUMMY Kavitha Again'), date_of_birth: '1981-02-03' });
    const r = await scan(manager, await secureQrText(signer.privatePem, { fields: { name: 'DUMMY Kavitha Again', dob: '03-02-1981' } }));
    expect(r.body.data.possible_customer.customer_code).toMatch(/^NWC-\d{4}$/);
    // Somebody who cannot see that customer hears only that there may be one.
    expect((await scan(manager2, await secureQrText(signer.privatePem, { fields: { name: 'DUMMY Kavitha Again', dob: '03-02-1981' } }))).body.data.possible_customer).toEqual({ id: null, customer_code: null });
  });
  it.each([12, -9])('reads a photo of the card taken at an angle of %i degrees', async (angle) => {
    const photo = await sharp(await cardBack(await secureQrText(signer.privatePem))).rotate(angle, { background: '#777777' }).jpeg({ quality: 85 }).toBuffer();
    const r = await manager.agent.post('/api/v1/walk-ins/read-aadhaar?part=back').set('X-CSRF-Token', manager.csrf).set('X-Aadhaar-Consent', 'given').set('Content-Type', 'application/octet-stream').send(photo);
    expect(r.body.data?.qr.status, r.text).toBe('genuine');
  });
});

describe('C-05: the second ID', () => {
  const cards = [
    ['pan', ['INCOME TAX DEPARTMENT', 'DUMMY MEENA RAVI', 'DUMMY SELVAM', '05/05/1990', 'ABCPM1234Q'], { number: 'ABCPM1234Q', name_on_card: 'DUMMY MEENA RAVI', date_of_birth: '1990-05-05' }],
    ['voter_id', ['ELECTION COMMISSION OF INDIA', 'XYZ1234567', 'Name : DUMMY MEENA RAVI', 'Husband Name : DUMMY SELVAM', 'Date of Birth : 05/05/1990'], { number: 'XYZ1234567', name_on_card: 'DUMMY MEENA RAVI', date_of_birth: '1990-05-05' }],
    ['driving_licence', ['DRIVING LICENCE TAMIL NADU', 'DL No : TN37 20150001234', 'Name : DUMMY MEENA RAVI', 'DOB : 05/05/1990', 'Valid Till : 04/05/2040'], { name_on_card: 'DUMMY MEENA RAVI', valid_until: '2040-05-04' }],
  ] as const;
  it.each(cards)('a photo of a %s fills its own boxes', async (id_type, lines, want) => {
    const rows = lines.map((l, i) => `<text x="40" y="${80 + i * 70}" font-family="DejaVu Sans, Arial" font-size="40">${l}</text>`).join('');
    const photo = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1100" height="${120 + lines.length * 70}"><rect width="100%" height="100%" fill="#fff"/>${rows}</svg>`)).png().toBuffer();
    const up = await uploadFile(manager, photo);
    const r = await send(manager, 'post', '/id-cards/read', { id_type, file_id: up.put!.body.data.file_id });
    expect(r.status, r.text).toBe(200);
    expect(r.body.data, r.text).toMatchObject(want);
  });
  it('says whether the card belongs to the person, keeps the number encrypted and shows it masked', async () => {
    const id = await walkIn(manager);
    const same = await send(manager, 'put', `/walk-ins/${id}/id-card`, { id_type: 'voter_id', number: 'ABD1234567', name_on_card: 'DUMMY MEENA RAVI', date_of_birth: '1990-05-05' });
    expect(same.body.data, same.text).toMatchObject({ name_match: true, dob_match: true });
    const other = await send(manager, 'put', `/walk-ins/${id}/id-card`, { id_type: 'voter_id', number: 'ABD1234567', name_on_card: 'DUMMY Somebody Else', date_of_birth: '1980-05-05' });
    expect(other.body.data).toMatchObject({ name_match: false, dob_match: false });
    expect(JSON.stringify((await get(manager, `/walk-ins/${id}`)).body)).not.toContain('ABD1234567');
    expect(JSON.stringify(await ownerQuery(h, 'SELECT masked_value, value_enc::text FROM id_cards WHERE walk_in_id = $1', [id]))).not.toContain('ABD1234567');
    const late = await send(manager, 'put', `/walk-ins/${id}/id-card`, { id_type: 'passport', number: 'K1234567', valid_until: '2020-01-01' });
    expect([late.status, late.body.errors[0].field]).toEqual([422, 'valid_until']);
  });
  it('a loan is sent for approval with a Voter ID and no PAN; a product that needs a PAN asks for one', async () => {
    const c = await completeCustomer(h, 'DUMMY Voter Only', 'PV');
    await ownerQuery(h, "DELETE FROM customer_identifiers WHERE customer_id = $1 AND id_type = 'pan'", [c.id]);
    await ownerQuery(h, "DELETE FROM customer_documents WHERE customer_id = $1 AND document_type = 'pan'", [c.id]);
    const [product] = await ownerQuery(h, "SELECT id FROM loan_products WHERE code = 'DUMMY-IND'");
    const made = await send(agentA, 'post', '/applications', { product_id: product.id, customer_id: c.id, requested_total: '10000', tenure_weeks: 10, purpose: 'DUMMY tailoring' });
    expect(made.status, made.text).toBe(201);
    const submit = async () => send(agentA, 'post', `/applications/${made.body.data.id}/submit`, { version: (await ownerQuery(h, 'SELECT version FROM loan_applications WHERE id = $1', [made.body.data.id]))[0].version });
    expect((await submit()).status).toBe(422);
    expect((await send(agentA, 'put', `/customers/${c.id}/id-card`, { id_type: 'voter_id', number: 'DUM1234567', name_on_card: 'DUMMY Voter Only', file_id: await cleanFile(h, agentA.userId, 'identity') })).status).toBe(200);
    await ownerQuery(h, 'UPDATE loan_products SET pan_needed = true WHERE id = $1', [product.id]);
    const no = await submit();
    expect([no.status, JSON.stringify(no.body.errors)]).toEqual([422, expect.stringMatching(/PAN/)]);
    await ownerQuery(h, 'UPDATE loan_products SET pan_needed = false WHERE id = $1', [product.id]);
    const yes = await submit();
    expect(yes.body.data?.status, yes.text).toBe('verification_completed');
  });
});

describe('C-05: the bank statement', () => {
  it('gives the figures of the hand sheet, keeps the PDF encrypted and says the result', async () => {
    const id = await walkIn(manager);
    const r = await statement(manager, `/walk-ins/${id}`, pdf(statementPages()));
    expect([r.status, r.body.data?.status], r.text).toEqual([201, 'read']);
    const w = (await get(manager, `/walk-ins/${id}`)).body.data;
    expect(w.statement).toMatchObject({ months_covered: 6, average_money_in: SAMPLE.figures.average_money_in, lowest_balance: SAMPLE.figures.lowest_balance, bounced: 1, loan_payments_monthly: SAMPLE.figures.loan_payments_monthly, name_match: true, problems: [] });
    expect(w.repayment.result).toBe('check'); // one payment came back
    // A loan tried out before anybody asks for one: 10 weekly payments of 1,023 are 1,023 x 52 / 12 = 4,433 a month.
    const [p] = await ownerQuery(h, "SELECT id FROM loan_products WHERE code = 'DUMMY-IND'");
    const t = (await get(manager, `/walk-ins/${id}/try-loan?product_id=${p.id}&amount=10000&times=10`)).body.data;
    expect([t.loan.each, t.repayment.this_loan]).toEqual(['1023.00', '4433.00']);
    expect(t.repayment.ratio_pct).toBe(((Number(SAMPLE.figures.loan_payments_monthly) + 4433) / Number(SAMPLE.figures.average_money_in) * 100).toFixed(1));
    expect((await get(manager, `/walk-ins/${id}`)).body.data.repayment.this_loan).toBeNull();
    const [f] = await ownerQuery(h, 'SELECT f.is_encrypted, f.classification FROM bank_statements b JOIN files f ON f.id = b.file_id WHERE b.walk_in_id = $1', [id]);
    expect(f).toEqual({ is_encrypted: true, classification: 'financial' });
  });
  it('catches a statement that was changed and sends it to the Admin', async () => {
    const id = await walkIn(manager);
    const r = await statement(manager, `/walk-ins/${id}`, pdf(statementPages({ change: (t) => t.replace('16,000.00', '26,000.00') })));
    expect(r.body.data?.status, r.text).toBe('changed');
    expect((await get(manager, `/walk-ins/${id}`)).body.data.repayment.reasons.join(' ')).toMatch(/changed/i);
    const [n] = await ownerQuery(h, "SELECT count(*)::int AS n FROM notifications WHERE template_code = 'statement_review' AND payload->>'walk_in_id' = $1", [id]);
    expect(n.n).toBeGreaterThan(0);
    expect((await send(manager, 'post', `/bank-statements/${r.body.data.id}/review`, { remarks: 'DUMMY looked at it' })).status).toBe(403);
    expect((await send(admin, 'post', `/bank-statements/${r.body.data.id}/review`, { remarks: 'DUMMY looked at it' })).status).toBe(200);
  });
  it('a statement with no text is kept for a check by hand; fewer than three months are refused', async () => {
    const id = await walkIn(manager);
    expect((await statement(manager, `/walk-ins/${id}`, pdf(['']))).body.data?.status).toBe('unreadable');
    const short = await statement(manager, `/walk-ins/${id}`, pdf(statementPages({ from: 10 })));
    expect([short.status, short.body.code]).toEqual([422, 'statement_too_short']);
  });
  it('asks for the password of a locked PDF and never keeps it', async () => {
    const locked = lockedPdf(statementPages(), 'DUMMYpw7');
    const id = await walkIn(manager);
    for (const pw of [undefined, 'wrong']) expect((await statement(manager, `/walk-ins/${id}`, locked, pw)).body.code).toBe('wrong_pdf_password');
    const ok = await statement(manager, `/walk-ins/${id}`, locked, 'DUMMYpw7');
    expect(ok.body.data?.status, ok.text).toBe('read');
    for (const t of ['audit_logs', 'bank_statements', 'files']) expect(JSON.stringify(await ownerQuery(h, `SELECT * FROM ${t}`))).not.toContain('DUMMYpw7');
  });
});

describe('C-06: customer numbers', () => {
  it('50 registrations at the same moment get 50 different IDs, short and in order', async () => {
    const rs = await Promise.all(Array.from({ length: 50 }, (_x, i) => register(h, manager, person(`DUMMY Many ${String.fromCharCode(65 + (i % 26))}${String.fromCharCode(65 + Math.floor(i / 26))}`, { date_of_birth: `19${60 + (i % 40)}-0${1 + (i % 9)}-1${i % 10}` }))));
    expect(rs.filter((r) => r.status !== 201).map((r) => r.text)).toEqual([]);
    const codes = new Set(rs.map((r) => r.body.data.customer_code as string));
    expect(codes.size).toBe(50);
    for (const c of codes) expect(c).toMatch(/^NWC-\d{4}$/);
  }, 60_000);
  it('is found by its ID in any form, by the mobile and by a part of the name', async () => {
    const p = person('DUMMY Zubeida Searchable');
    const code = (await register(h, manager, p)).body.data.customer_code as string;
    const digits = code.slice(4);
    const m = p.primary_mobile;
    for (const q of [code, code.toLowerCase(), `nwc${digits}`, digits, m, `${m.slice(0, 5)} ${m.slice(5)}`, 'zubei']) {
      const found = (await get(manager, `/customers?q=${encodeURIComponent(q)}`)).body.data.map((c: { customer_code: string }) => c.customer_code);
      expect(found, q).toContain(code);
    }
  });
  it('nobody can add a customer without a checked Aadhaar', async () => {
    expect((await send(manager, 'post', '/customers', person('DUMMY Side Door'))).status).toBe(404);
  });
});

describe('C-07: moving a customer to another branch', () => {
  it('only the Admin, with a reason; the ID, the loan and past collections stay as they were', async () => {
    const day = (n: number) => new Date(Date.now() - n * 86_400_000);
    const loan = await activeIndividualLoan(h, { admin, agentA }, { name: 'DUMMY Moving', amount: '10000.00', weeks: 10, disbursedAt: day(18).toISOString(), prefix: 'PM' });
    const credit = await officeSession(h, 'credit');
    const pay = await credit.agent.post('/api/v1/collections').set({ 'X-CSRF-Token': credit.csrf, 'Idempotency-Key': randomUUID() }).send({ client_uuid: randomUUID(), loan_id: loan.loan.id, amount: '500.00', payment_mode: 'cash', collected_at: new Date().toISOString() });
    expect(pay.status, pay.text).toBe(201);
    const month = `from=${day(40).toISOString().slice(0, 10)}&to=${new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)}`;
    const collected = async (branch: string) => (await get(admin, `/reports/collections?${month}&branch_id=${branch}`)).body;
    const before = [await collected(h.ids.branch1), await collected(h.ids.branch2)].map((x) => JSON.stringify(x.data));
    const was = (await get(admin, `/customers/${loan.customerId}`)).body.data;
    const outstanding = async () => (await get(admin, `/loans/${loan.loan.id}`)).body.data;
    const o1 = await outstanding();

    const body = { branch_id: h.ids.branch2, center_id: null, reason: 'DUMMY moved house' };
    expect((await send(manager, 'post', `/customers/${loan.customerId}/branch`, body)).status).toBe(403);
    expect((await send(admin, 'post', `/customers/${loan.customerId}/branch`, { ...body, reason: '' })).status).toBe(422);
    const moved = await send(admin, 'post', `/customers/${loan.customerId}/branch`, body);
    expect(moved.body.data, moved.text).toMatchObject({ loans_moved: 1 });
    const now = (await get(admin, `/customers/${loan.customerId}`)).body.data;
    expect([now.customer_code, now.branch_id, now.center_id]).toEqual([was.customer_code, h.ids.branch2, null]);
    const o2 = await outstanding();
    expect(o2.outstanding ?? o2.balances ?? o2.principal_outstanding).toEqual(o1.outstanding ?? o1.balances ?? o1.principal_outstanding);
    expect([await collected(h.ids.branch1), await collected(h.ids.branch2)].map((x) => JSON.stringify(x.data))).toEqual(before);
    const [log] = await ownerQuery(h, "SELECT reason, after_data FROM audit_logs WHERE action = 'customer.branch_move'");
    expect([log.reason, log.after_data.loans_moved]).toEqual(['DUMMY moved house', 1]);
  });
});

describe('C-08: the registration form', () => {
  let id: string;
  beforeAll(async () => {
    const w = await send(manager, 'post', '/walk-ins', { primary_mobile: next(), branch_id: h.ids.branch1, consent, loan_processing_notice_version: 'DUMMY-v1', qr_text: await secureQrText(signer.privatePem, { fields: { name: 'DUMMY Form Person', dob: '05-05-1985' } }), photo_matches: true });
    const c = await send(manager, 'post', `/walk-ins/${w.body.data.id}/convert`, {});
    expect(c.status, c.text).toBe(201);
    id = c.body.data.customer_id;
  });
  const read = async () => (await get(manager, `/customers/${id}`)).body.data;

  it('starts with the Aadhaar photo and what the QR gave, and says which parts are open', async () => {
    const c = await read();
    expect(c.photo_file_id).toBe(c.aadhaar_photo_file_id);
    expect(c.readiness).toMatchObject({ is_ready: false, parts: 5, first_open: 'personal' });
  });
  it('a field from the Aadhaar needs a written reason to change; the reason is kept', async () => {
    const c = await read();
    const no = await send(manager, 'patch', `/customers/${id}`, { version: c.version, full_name: 'DUMMY Form Persona' });
    expect([no.status, no.body.code], no.text).toEqual([422, 'aadhaar_locked']);
    expect((await send(manager, 'put', `/customers/${id}/identifiers`, { id_type: 'aadhaar', value: '9999' })).body.code).toBe('aadhaar_locked');
    const yes = await send(manager, 'patch', `/customers/${id}`, { version: c.version, full_name: 'DUMMY Form Persona', correction_reason: 'DUMMY spelling on the card' });
    expect(yes.status, yes.text).toBe(200);
    const [log] = await ownerQuery(h, "SELECT reason FROM audit_logs WHERE entity_id = $1 AND action = 'customer.update' ORDER BY id DESC LIMIT 1", [id]);
    expect(log.reason).toBe('DUMMY spelling on the card');
  });
  it('takes the five parts one by one until the customer is ready for a loan', async () => {
    const photo = await cleanFile(h, manager.userId, 'photo');
    const c = await read();
    expect((await send(manager, 'patch', `/customers/${id}`, { version: c.version, marital_status: 'married', occupation: 'DUMMY tailoring', photo_file_id: photo, extra_mobiles: ['9770099001'] })).status).toBe(200);
    expect((await read()).readiness.first_open).toBe('documents');
    expect((await send(manager, 'put', `/customers/${id}/id-card`, { id_type: 'voter_id', number: 'DUF1234567', name_on_card: 'DUMMY Form Persona', file_id: await cleanFile(h, manager.userId, 'identity') })).status).toBe(200);
    expect((await read()).readiness.first_open).toBe('address');
    expect((await send(manager, 'put', `/customers/${id}/address`, { same_as_aadhaar: true, residence_years: 5, ownership_status: 'rented' })).status).toBe(200);
    expect((await read()).readiness.first_open).toBe('family');

    const less = await send(manager, 'put', `/customers/${id}/family-income`, familyIncome({ customer_monthly_income: '9000', household_monthly_income: '8000' }));
    expect([less.status, less.body.errors[0].field]).toEqual([422, 'household_monthly_income']);
    const loans = { has_existing_loans: true, existing_loans: [{ lender: 'DUMMY Bank', loan_amount: '20,000', instalment: '1,250.50' }, { lender: 'DUMMY SHG', loan_amount: '5000', instalment: '500' }] };
    expect((await send(manager, 'put', `/customers/${id}/family-income`, familyIncome(loans))).status).toBe(200);
    const [income] = await ownerQuery(h, 'SELECT existing_monthly_obligations, household_annual_income, household_monthly_income FROM income_assessments WHERE customer_id = $1 ORDER BY assessed_at DESC LIMIT 1', [id]);
    expect(income.existing_monthly_obligations).toBe('1750.50');
    expect(Number(income.household_annual_income)).toBe(Number(income.household_monthly_income) * 12);

    const co = { full_name: 'DUMMY Selvam', relationship: 'Husband', age: 42, phone: '9770099002', agreed: true, is_nominee: true };
    expect((await send(manager, 'put', `/customers/${id}/co-borrower`, { ...co, age: 17 })).status).toBe(422);
    expect((await send(manager, 'put', `/customers/${id}/co-borrower`, { ...co, agreed: false })).status).toBe(422);
    expect((await send(manager, 'put', `/customers/${id}/co-borrower`, co)).status).toBe(200);
    // Saved, but no loan goes for approval without the photo of the ID and the signature.
    expect((await read()).readiness).toMatchObject({ is_ready: false, missing: ['co_borrower_id', 'co_borrower_signature'] });
    const files = { id_type: 'pan', id_file_id: await cleanFile(h, manager.userId, 'identity'), signature_file_id: await cleanFile(h, manager.userId, 'signed_document') };
    expect((await send(manager, 'put', `/customers/${id}/co-borrower`, { ...co, ...files })).status).toBe(200);
    const ready = await read();
    expect(ready.readiness).toMatchObject({ is_ready: true, missing: [], parts_done: ['personal', 'documents', 'address', 'family', 'co_borrower'] });
    expect(ready.nominees[0]).toMatchObject({ full_name: 'DUMMY Selvam' });
    expect(ready.photo_file_id).toBe(photo);
    expect(ready.aadhaar_photo_file_id).not.toBe(photo);
    expect((await get(manager, `/customers?ready=yes&q=${ready.customer_code}`)).body.data).toHaveLength(1);
    expect((await get(manager, `/customers?ready=no&q=${ready.customer_code}`)).body.data).toHaveLength(0);
  });
  it('pins the house only with consent; the map shows it to those who may see the customer, and every opening is on record', async () => {
    const pin = { latitude: 11.0168, longitude: 76.9558, accuracy_m: 12 };
    expect((await send(manager, 'post', `/customers/${id}/house-pin`, pin)).body.code).toBe('consent_required');
    expect((await send(manager, 'post', `/customers/${id}/house-pin`, { ...pin, consent: notice })).status).toBe(201);
    expect((await read()).house_pin).toMatchObject({ latitude: '11.016800', longitude: '76.955800' });
    const map = (await get(manager, '/customers/map')).body.data;
    expect(map.find((p: { id: string }) => p.id === id)).toMatchObject({ full_name: 'DUMMY Form Persona', state: 'nothing_due', amount_due: '0.00' });
    expect((await get(manager2, '/customers/map')).body.data).toEqual([]);
    const [n] = await ownerQuery(h, "SELECT count(*)::int AS n FROM audit_logs WHERE action = 'customer.map_view'");
    expect(n.n).toBe(2);
    expect(JSON.stringify(await ownerQuery(h, "SELECT after_data FROM audit_logs WHERE action = 'customer.house_pin'"))).not.toContain('11.0168');
  });
});

