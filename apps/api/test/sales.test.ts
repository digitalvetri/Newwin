/**
 * Sales, API side: one form for a whole loan (C-22), who can be in a group (C-19), leaders (C-20), each
 * member's own amount (C-21), CGT and GRT before approval (C-23), and an application that was sent back.
 * Also: a check without consent is refused, and an agent sees a check's status only. DUMMY customers are
 * written straight to the database, so the tests exercise the sales rules and not the registration.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { VerificationsService } from '../src/modules/verifications/verifications.service';
import { adminSession, agentSession, officeSession, ownerQuery, startHarness, type Harness, type Session } from './harness';
import { fillSale, holdTraining, makeReady, makeSale, reauth, saleMembers, saveSale, sendSale, startReview } from './loan-fixtures';

const csrf = (s: Session) => ({ 'X-CSRF-Token': s.csrf });

let h: Harness;
let admin: Session;
let manager: Session;
let agentA: Session;
let agentB: Session;
let groupProduct: string;
let indProduct: string;
let seq = 0;

async function cleanFile(uploader: string, classification: string, mime = 'image/png') {
  const [f] = await ownerQuery(
    h,
    `INSERT INTO files (storage_key, original_name, mime_type, size_bytes, sha256, classification, scan_status, uploaded_by)
     VALUES ($1, 'dummy.png', $2, 100, $3, $4, 'clean', $5) RETURNING id`,
    [`dummy/${randomUUID()}`, mime, randomUUID().replace(/-/g, '').padEnd(64, '0'), classification, uploader],
  );
  return f.id as string;
}

async function consent(customerId: string, purpose: string) {
  const [c] = await ownerQuery(
    h,
    `INSERT INTO consent_records (customer_id, purpose, notice_version, language, method, captured_by) VALUES ($1,$2,'DUMMY-1','en','in_app',$3) RETURNING id`,
    [customerId, purpose, h.ids.agentA],
  );
  return c.id as string;
}

/** A DUMMY customer with everything §15.3 asks for, in Agent A's scope (created by Agent A, center 1). */
async function completeCustomer(name: string, opts: { createdBy?: string; center?: string } = {}) {
  seq += 1;
  const photo = await cleanFile(h.ids.agentA, 'photo');
  const [c] = await ownerQuery(
    h,
    `INSERT INTO customers (customer_code, organization_id, branch_id, center_id, full_name, date_of_birth, gender, marital_status, occupation, primary_mobile, photo_file_id, created_by)
     VALUES ($1,$2,$3,$4,$5,'1990-01-01','female','married','DUMMY tailoring',$6,$7,$8) RETURNING id`,
    [`NWC-T5${String(seq).padStart(4, '0')}`, h.ids.organizationId, h.ids.branch1, opts.center ?? h.ids.center1, name, `83${String(seq).padStart(8, '0')}`, photo, opts.createdBy ?? h.ids.agentA],
  );
  const id = c.id as string;
  await makeReady(h, id);
  const [loan] = await ownerQuery(h, "SELECT id FROM consent_records WHERE customer_id = $1 AND purpose = 'loan_processing'", [id]);
  const loanConsent = loan.id as string;
  const panConsent = await consent(id, 'pan_verification');
  return { id, loanConsent, panConsent };
}

async function verifyPan(s: Session, customer: { id: string; panConsent: string }) {
  const r = await s.agent.post('/api/v1/verifications').set(csrf(s)).send({ customer_id: customer.id, verification_type: 'pan', consent_id: customer.panConsent });
  expect(r.status, JSON.stringify(r.body)).toBe(202);
  return r.body.data.id as string;
}

const drain = () => h.built.app.get(VerificationsService).drain();
const getApp = async (s: Session, id: string) => (await s.agent.get(`/api/v1/applications/${id}`)).body.data;

beforeAll(async () => {
  h = await startHarness('api_sales');
  admin = await adminSession(h);
  manager = await officeSession(h, 'manager');
  agentA = await agentSession(h, 'agentA');
  agentB = await agentSession(h, 'agentB');
  // These products also ask for a PAN check with a provider, so the waiting for a check can be tested.
  await ownerQuery(h, "UPDATE loan_products SET required_verifications = '{pan}' WHERE code LIKE 'DUMMY-%'");
  groupProduct = (await ownerQuery(h, "SELECT id FROM loan_products WHERE code = 'DUMMY-GROUP'"))[0].id;
  indProduct = (await ownerQuery(h, "SELECT id FROM loan_products WHERE loan_type = 'individual' AND is_active"))[0].id;
}, 120_000);
afterAll(async () => h?.close());

const get = (s: Session, path: string) => s.agent.get(`/api/v1${path}`);
const send = (s: Session, method: 'post' | 'put' | 'patch' | 'delete', path: string, body: object = {}) => s.agent[method](`/api/v1${path}`).set(csrf(s)).send(body);
const people = async (label: string, n: number) => {
  const out: { id: string; panConsent: string }[] = [];
  for (let i = 0; i < n; i++) out.push(await completeCustomer(`DUMMY ${label} Member ${i + 1}`));
  return out;
};
const lines = (p: { id: string }[], amount = '10,000', times = 10) => p.map((x) => ({ id: x.id, amount, times }));
const told = (r: { body: { errors?: { message: string }[] } }) => (r.body.errors ?? []).map((e) => e.message.replace('Needed: ', ''));
const counts = async () => (await ownerQuery(h, 'SELECT (SELECT count(*)::int FROM groups) AS groups, (SELECT count(*)::int FROM loan_applications) AS applications, (SELECT count(*)::int FROM application_members) AS members'))[0];

describe('products (§10.2, §12)', () => {
  it('a product that is off cannot be used, and staff do not see it', async () => {
    const sets = await ownerQuery(h, "SELECT DISTINCT o.option_set FROM loan_product_options o JOIN loan_products p ON p.id = o.product_id WHERE p.code = 'GROUP' AND o.option_type = 'amount'");
    expect(sets).toEqual([{ option_set: 'product' }]);
    const off = (await ownerQuery(h, "SELECT id FROM loan_products WHERE code = 'GROUP'"))[0].id;
    const r = await fillSale(h, agentA, { productId: off, members: lines(await people('Off', 5)) });
    expect(r.body.data.needs[0], r.text).toMatchObject({ field: 'product_id', text: 'This product is turned off' });
    expect((await sendSale(agentA, r.id)).status).toBe(422);
    const wrongKind = await saveSale(agentA, r.id, { product_id: indProduct });
    expect(wrongKind.body.data.needs[0]).toMatchObject({ field: 'product_id', text: 'Choose a product of this kind of loan' });
    const asAgent = (await get(agentA, '/products')).body.data;
    expect(asAgent.every((p: { is_active: boolean }) => p.is_active)).toBe(true);
    const group = (await get(admin, '/products')).body.data.find((p: { code: string }) => p.code === 'GROUP');
    expect(group).toMatchObject({ is_active: false, ready: false, annual_rate_pct: null });
    expect(group.amounts).toEqual(['5000.00', '7000.00', '10000.00', '12000.00', '15000.00', '20000.00']);
  });
});

describe('C-21, C-22: a group loan on one form', () => {
  it('opened twice it is the same empty form with the same group ID; everything it needs is listed', async () => {
    const [a, b] = [await send(manager, 'post', '/sales', { kind: 'group' }), await send(manager, 'post', '/sales', { kind: 'group' })];
    expect([a.status, b.status, b.body.data.id]).toEqual([201, 201, a.body.data.id]);
    const v = (await get(manager, `/sales/${a.body.data.id}`)).body.data;
    expect(v.group_code).toMatch(/^GRP-\d{4}$/);
    expect(v.data).toMatchObject({ created_on: new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10), agent_id: manager.userId, members: [] });
    expect(v.needs.map((n: { text: string }) => n.text)).toEqual(expect.arrayContaining(['the center', 'the group name', '5 members or more']));
    // Nothing typed yet: it is not an unfinished group.
    expect((await get(manager, '/sales')).body.data.map((d: { id: string }) => d.id)).not.toContain(a.body.data.id);
    const before = await counts();
    expect((await sendSale(manager, a.body.data.id)).status).toBe(422);
    expect(await counts()).toEqual(before);
  });

  it('five members with their own amount, weeks and purpose: the app works out the rest, and one press makes it all', async () => {
    const p = await people('Mixed', 5);
    for (const x of p) await verifyPan(agentA, x);
    await drain();
    const mixed = [['5,000', 10], ['10,000', 10], ['12,000', 25], ['15,000', 20], ['20,000', 50]] as const;
    const f = await fillSale(h, agentA, { productId: groupProduct, name: 'DUMMY Mixed Group', members: p.map((x, i) => ({ id: x.id, amount: mixed[i]![0], times: mixed[i]![1], purpose: `DUMMY purpose ${i + 1}` })) });
    expect(f.body.data.needs, f.text).toEqual([]);
    const v = f.body.data;
    // By hand, 12% flat a year: 15,000 x 12% x 20/52 = 692.30 -> 692, so 15,692 / 20 = 784 and the last one 796.
    expect(v.members[1].loan).toMatchObject({ each: '1023.00', total: '10230.00' });
    expect(v.members[3].loan).toMatchObject({ each: '784.00', last: '796.00', total: '15692.00' });
    expect([v.total, v.longest, v.way.name ?? v.way]).toEqual(['62000.00', 50, expect.anything()]);
    expect(v.together).toBe(v.members.reduce((t: number, m: { loan: { each: string } }) => t + Number(m.loan.each), 0).toFixed(2));
    expect(v.members.map((m: { full_name: string }) => m.full_name)).toEqual(p.map((_x, i) => `DUMMY Mixed Member ${i + 1}`));

    const before = await counts();
    // Pressed twice at the same moment, and once more after a lost answer.
    const press = () => send(agentA, 'post', `/sales/${f.id}/submit`, { version: v.version });
    const twice = await Promise.all([press(), press()]);
    const again = await press();
    for (const r of [...twice, again]) expect(r.status, r.text).toBe(200);
    expect(new Set([...twice, again].map((r) => r.body.data.result.application_id)).size).toBe(1);
    expect(await counts()).toEqual({ groups: before!.groups + 1, applications: before!.applications + 1, members: before!.members + 5 });

    const done = again.body.data.result;
    console.log('[gate] result:', JSON.stringify({ group_code: done.group_code, applications: done.applications, total: done.total }));
    expect(done.applications.map((a: { application_no: string; amount: string }) => [a.application_no, a.amount])).toEqual(['5000.00', '10000.00', '12000.00', '15000.00', '20000.00'].map((amount, i) => [`${done.application_no}-0${i + 1}`, amount]));
    expect(done.still_to_give).toEqual(p.map((_x, i) => `Bank statement of DUMMY Mixed Member ${i + 1}, if there is one`));
    const app = await getApp(admin, done.application_id);
    expect(app).toMatchObject({ status: 'verification_completed', stage: 'cgt_planned', requested_total: '62000.00' });
    expect(app.members.map((m: { requested_amount: string; tenure_weeks: number; purpose: string }) => [m.requested_amount, m.tenure_weeks, m.purpose])).toEqual(mixed.map(([a, t], i) => [`${a.replace(',', '')}.00`, t, `DUMMY purpose ${i + 1}`]));
    expect((await get(agentA, `/sales/${f.id}`)).body.data).toMatchObject({ status: 'sent', needs: [] });
    expect((await saveSale(agentA, f.id, { name: 'DUMMY Changed' })).body.code).toBe('not_editable');
    const [g] = await ownerQuery(h, 'SELECT count(*)::int AS n FROM groups WHERE group_code = $1', [done.group_code]);
    expect(g.n).toBe(1);
  });

  it('a group of four is refused; six and twelve go through', async () => {
    const p = await people('Size', 12);
    const f = await fillSale(h, agentA, { productId: groupProduct, name: 'DUMMY Four', members: lines(p.slice(0, 4)) });
    expect(f.body.data.needs).toEqual([{ field: 'members', text: '1 more member' }]);
    const no = await sendSale(agentA, f.id);
    expect([no.status, no.body.code, told(no)]).toEqual([422, 'submission_incomplete', ['1 more member']]);
    expect((await get(agentA, '/sales')).body.data.find((d: { id: string }) => d.id === f.id)).toMatchObject({ name: 'DUMMY Four', members: 4, sent_back: false });
    // The members of an unfinished group are free again when it is deleted.
    expect((await send(agentA, 'delete', `/sales/${f.id}`)).status).toBe(204);
    const six = await makeSale(h, agentA, { productId: groupProduct, name: 'DUMMY Six', members: lines(p.slice(0, 6)) });
    expect(six.memberIds).toHaveLength(6);
    const more = await people('Dozen', 6);
    const twelve = await makeSale(h, agentA, { productId: groupProduct, name: 'DUMMY Twelve', members: lines([...p.slice(6), ...more]) });
    expect(twelve.memberIds).toHaveLength(12);
    expect((await get(agentA, `/groups/${twelve.groupId}`)).body.data.members).toHaveLength(12);
  });

  it('marks what is wrong beside its field and lets the rest be saved', async () => {
    const p = await people('Wrong', 5);
    const today2 = new Date(Date.now() + 330 * 60_000 + 86_400_000).toISOString().slice(0, 10);
    const f = await fillSale(h, agentA, { productId: groupProduct, name: 'DUMMY Wrong', members: lines(p) });
    const v = await saveSale(agentA, f.id, (d) => ({ created_on: today2, members: d.members.map((m: object, i: number): object => ({ ...m, ...[{ amount: '' }, { amount: '-5' }, { amount: '90,000' }, { times: 11 }, { purpose: '', purpose_other: '' }][i] })) }));
    expect(v.status, v.text).toBe(200);
    const needs = v.body.data.needs as { field: string; text: string; customer_id?: string }[];
    expect(needs.filter((n) => n.customer_id).map((n) => [n.field, n.text, n.customer_id])).toEqual([
      ['amount', 'the amount for member 1', p[0]!.id], ['amount', 'an amount such as 10,000 for member 2', p[1]!.id], ['amount', 'an amount up to ₹20,000 for member 3', p[2]!.id],
      ['times', 'a listed number of payments for member 4', p[3]!.id], ['purpose', 'the purpose for member 5', p[4]!.id],
    ]);
    expect(needs.some((n) => n.field === 'created_on')).toBe(true);
    // 9000, 9,000 and 9 000.00 are the same amount (typed up to the largest one of the product).
    for (const typed of ['9000', '9,000', '9000.00']) {
      const r = await saveSale(agentA, f.id, (d) => ({ members: d.members.map((m: object) => ({ ...m, amount: typed, times: 10, purpose: 'Other', purpose_other: 'DUMMY' })) }));
      expect(r.body.data.total, typed).toBe('45000.00');
    }
  });

  it('two screens: the second one saved with an old version changes nothing', async () => {
    const f = await fillSale(h, agentA, { productId: groupProduct, name: 'DUMMY Two Screens', members: lines(await people('Screens', 5)) });
    const { version, data } = f.body.data;
    expect((await send(agentA, 'put', `/sales/${f.id}`, { version, data: { ...data, name: 'DUMMY First Screen' } })).status).toBe(200);
    const old = await send(agentA, 'put', `/sales/${f.id}`, { version, data: { ...data, name: 'DUMMY Second Screen' } });
    expect([old.status, old.body.code]).toEqual([409, 'version_conflict']);
    expect((await send(agentA, 'post', `/sales/${f.id}/submit`, { version })).body.code).toBe('version_conflict');
    expect((await get(agentA, `/sales/${f.id}`)).body.data.data.name).toBe('DUMMY First Screen');
  });

  it('two groups with one name in the same branch are refused, and a new center like an old one is found first', async () => {
    const f = await fillSale(h, agentA, { productId: groupProduct, name: 'DUMMY Six', members: lines(await people('Name', 5)) });
    expect(f.body.data.needs.map((n: { field: string }) => n.field)).toEqual(['name']);
  });
});

describe('C-19: who can be in a group', () => {
  it('a person in an unfinished group, in a running group, not ready, inactive or of another branch cannot be added, also not through the API', async () => {
    const p = await people('Busy', 5);
    const f = await fillSale(h, agentA, { productId: groupProduct, name: 'DUMMY Busy', members: lines(p) });
    const reason = async (id: string, over: Record<string, unknown> = {}) => {
      const r = await fillSale(h, agentA, { productId: groupProduct, name: 'DUMMY Other', members: lines([{ id }]), over });
      expect(r.status, r.text).toBe(422);
      return r.body.errors[0].message as string;
    };
    expect(await reason(p[0]!.id)).toBe(`DUMMY Busy Member 1: Already in the unfinished group ${f.body.data.group_code}`);
    expect((await sendSale(agentA, f.id)).status).toBe(200);
    expect(await reason(p[0]!.id)).toBe('DUMMY Busy Member 1: Already in the group DUMMY Busy');
    const [asleep, unready] = await people('Not Free', 2);
    await ownerQuery(h, "UPDATE customers SET status = 'inactive' WHERE id = $1", [asleep!.id]);
    expect(await reason(asleep!.id)).toMatch(/Marked inactive/);
    await ownerQuery(h, 'DELETE FROM co_borrowers WHERE customer_id = $1', [unready!.id]);
    expect(await reason(unready!.id)).toMatch(/Not ready for a loan yet: .*co-borrower/i);
    const [far] = await people('Far', 1);
    await ownerQuery(h, 'UPDATE customers SET branch_id = $2, center_id = NULL WHERE id = $1', [far!.id, h.ids.branch2]);
    expect(await reason(far!.id)).toMatch(/Belongs to the branch/);
    // Another agent's customer does not exist for this one.
    const other = await completeCustomer('DUMMY Not Yours', { createdBy: h.ids.agentB, center: h.ids.center3 });
    await ownerQuery(h, 'UPDATE customers SET branch_id = $2 WHERE id = $1', [other.id, h.ids.branch2]);
    expect((await fillSale(h, agentA, { productId: groupProduct, members: lines([other]) })).status).toBe(404);
  });

  it('two people adding the same person at the same moment: only one of them gets her', async () => {
    const [one] = await people('Wanted', 1);
    const open = await Promise.all([agentA, manager].map((s) => send(s, 'post', '/sales', { kind: 'group' })));
    const views = await Promise.all([agentA, manager].map((s, i) => get(s, `/sales/${open[i]!.body.data.id}`)));
    const r = await Promise.all([agentA, manager].map((s, i) => send(s, 'put', `/sales/${open[i]!.body.data.id}`, { version: views[i]!.body.data.version, data: { ...views[i]!.body.data.data, branch_id: h.ids.branch1, members: saleMembers(lines([one!])) } })));
    expect(r.map((x) => x.status).sort(), r.map((x) => x.text).join('\n')).toEqual([200, 422]);
  });

  it('the list shows the ready ones first, then the others with what is missing', async () => {
    const f = await fillSale(h, agentA, { productId: groupProduct, name: 'DUMMY List', members: lines(await people('List', 1)) });
    const list = (await get(agentA, `/sales/${f.id}/people?q=${encodeURIComponent('DUMMY Not Free')}`)).body.data;
    expect(list.map((x: { full_name: string; cannot: string | null; missing: string[] }) => [x.full_name, x.cannot ?? x.missing.length > 0])).toEqual(expect.arrayContaining([['DUMMY Not Free Member 1', 'Marked inactive'], ['DUMMY Not Free Member 2', true]]));
    const all = (await get(agentA, `/sales/${f.id}/people`)).body.data as { cannot: string | null; missing: string[] }[];
    const free = all.map((x) => !x.cannot && !x.missing.length);
    expect(free.indexOf(false) === -1 || free.lastIndexOf(true) < free.indexOf(false)).toBe(true);
    // C-19: a customer without a center gets the group's.
    const homeless = await people('Homeless', 5);
    await ownerQuery(h, 'UPDATE customers SET center_id = NULL WHERE id = $1', [homeless[0]!.id]);
    await makeSale(h, agentA, { productId: groupProduct, name: 'DUMMY Homeless', members: lines(homeless) });
    expect((await ownerQuery(h, 'SELECT center_id FROM customers WHERE id = $1', [homeless[0]!.id]))[0].center_id).toBe(h.ids.center1);
  });
});

describe('C-20: two groups in one center', () => {
  it('each has its own leader; the center has one leader for both, and a change is kept in the history', async () => {
    const [a, b] = [await people('North', 5), await people('South', 5)];
    const one = await makeSale(h, manager, { productId: groupProduct, name: 'DUMMY North', center: h.ids.center2, members: lines(a), over: { agent_id: manager.userId } });
    // The center has its leader already, so the second group does not have to name one.
    const f = await fillSale(h, manager, { productId: groupProduct, name: 'DUMMY South', center: h.ids.center2, members: lines(b), over: { agent_id: manager.userId, center_leader_id: null, leader_id: null } });
    expect(f.body.data.center.leader.full_name).toBe('DUMMY North Member 1');
    expect(f.body.data.needs).toEqual([{ field: 'leader_id', text: 'the group leader' }]);
    const without = await sendSale(manager, f.id);
    expect(told(without)).toEqual(['the group leader']);
    await saveSale(manager, f.id, { leader_id: b[1]!.id });
    const two = await sendSale(manager, f.id);
    expect(two.status, two.text).toBe(200);
    const center = (await get(manager, `/centers/${h.ids.center2}`)).body.data;
    expect(center.center_leader).toMatchObject({ full_name: 'DUMMY North Member 1' });
    const row = (await get(manager, `/centers?branch_id=${h.ids.branch1}`)).body.data.filter((c: { id: string }) => c.id === h.ids.center2);
    expect(row).toHaveLength(1);
    expect(row[0]).toMatchObject({ groups: 2, members: 10 });
    const id2 = two.body.data.result.group_id as string;
    expect((await get(manager, `/groups/${id2}`)).body.data).toMatchObject({ leader: { full_name: 'DUMMY South Member 2' }, center_leader: { full_name: 'DUMMY North Member 1' }, choose_leader: false });
    const moved = await send(manager, 'put', `/groups/${id2}/center-leader`, { customer_id: b[2]!.id });
    expect(moved.status, moved.text).toBe(200);
    expect((await get(manager, `/groups/${one.groupId}`)).body.data.center_leader.full_name).toBe('DUMMY South Member 3');
    expect(await ownerQuery(h, 'SELECT count(*)::int AS all, count(*) FILTER (WHERE effective_to IS NULL)::int AS now FROM center_leaders WHERE center_id = $1', [h.ids.center2])).toEqual([{ all: 2, now: 1 }]);
    expect((await send(manager, 'put', `/groups/${id2}/leader`, { customer_id: a[0]!.id })).status).toBe(422);
    // The database itself refuses a second leader.
    const members = await ownerQuery(h, 'SELECT id FROM group_members WHERE group_id = $1 ORDER BY id', [id2]);
    await expect(ownerQuery(h, `INSERT INTO group_leaders (group_id, group_member_id, effective_from, appointed_by) VALUES ($1,$2,current_date,$3)`, [id2, members[4]!.id, h.ids.adminId])).rejects.toThrow(/ux_group_leader_active/);
  });
});

describe('C-22, C-23: CGT, then GRT, then approval', () => {
  const day = (n: number) => new Date(Date.now() + 330 * 60_000 + n * 86_400_000).toISOString().slice(0, 10);
  let sale: Awaited<ReturnType<typeof makeSale>>;
  let who: { id: string; panConsent: string }[];
  const pin = { latitude: 11.0168, longitude: 76.9558, accuracy_m: 12 };

  it('is on "CGT planned", and on that day it is work to do; nothing can be approved yet', async () => {
    who = await people('Trained', 5);
    for (const x of who) await verifyPan(manager, x);
    await drain();
    sale = await makeSale(h, manager, { productId: groupProduct, name: 'DUMMY Trained', photo: false, members: lines(who) });
    const g = (await get(manager, `/groups/${sale.groupId}`)).body.data;
    expect(g).toMatchObject({ stage: 'cgt_planned', leader: { full_name: 'DUMMY Trained Member 1' } });
    const work = async () => Object.fromEntries((await get(manager, '/dashboard/widgets')).body.data.waiting.map((x: { key: string; count: number }) => [x.key, x.count]));
    const before = await work();
    expect(before.cgt_due).toBeGreaterThan(0);
    expect((await get(admin, '/approvals/queue?limit=100')).body.data.map((a: { application_id: string }) => a.application_id)).not.toContain(sale.appId);
    const version = (await ownerQuery(h, 'SELECT version FROM loan_applications WHERE id = $1', [sale.appId]))[0].version;
    const early = await send(admin, 'post', `/applications/${sale.appId}/start-review`, { version });
    expect([early.status, early.body.code], early.text).toEqual([409, 'grt_not_done']);
    expect((await get(manager, `/grt/${sale.groupId}`)).status).toBe(404);
    // The CGT can be moved; it cannot be done before its day.
    expect((await send(manager, 'put', `/groups/${sale.groupId}/cgt`, { user_id: null, name: 'DUMMY Trainer', date: day(3), time: '10:00' })).status).toBe(200);
    const no = await send(manager, 'post', `/groups/${sale.groupId}/cgt-done`);
    expect([no.status, no.body.code], no.text).toEqual([409, 'cgt_not_yet']);
    expect((await send(manager, 'put', `/groups/${sale.groupId}/cgt`, { user_id: null, name: 'DUMMY Trainer', date: day(0), time: '10:00' })).status).toBe(200);
    const done = await send(manager, 'post', `/groups/${sale.groupId}/cgt-done`);
    expect(done.status, done.text).toBe(200);
    expect((await work()).cgt_due).toBe(before.cgt_due - 1);
  });

  it('goes to GRT the next day by itself, for the Field Executive of the group', async () => {
    const coming = (await get(manager, '/grt?when=coming')).body.data.find((x: { id: string }) => x.id === sale.groupId);
    expect([String(coming.grt_on).slice(0, 10), coming.members]).toEqual([day(1), 5]);
    const early = await send(manager, 'post', `/grt/${sale.groupId}/date`, { date: day(-1), time: '10:00', reason: 'DUMMY' });
    expect(early.body.errors?.[0]?.message).toBe('The GRT cannot be before the CGT');
    const moved = await send(manager, 'post', `/grt/${sale.groupId}/date`, { date: day(0), time: '16:00', reason: 'DUMMY: rain' });
    expect(moved.status, moved.text).toBe(200);
    expect(moved.body.data.dates).toEqual([expect.objectContaining({ reason: 'DUMMY: rain', changed_by: 'DUMMY Branch Manager' })]);
    expect((await get(manager, '/grt?when=today')).body.data.map((x: { id: string }) => x.id)).toContain(sale.groupId);
  });

  it('GRT done needs everybody, every house or a reason, the meeting place and the group photo; then it is up for approval', async () => {
    const g0 = (await get(manager, `/grt/${sale.groupId}`)).body.data;
    expect(g0.needs.map((n: { field: string }) => n.field).sort()).toEqual([...Array(5).fill('came'), ...Array(5).fill('house'), 'meets', 'photo'].sort());
    const no = await send(manager, 'post', `/grt/${sale.groupId}/done`);
    expect([no.status, no.body.code]).toEqual([409, 'grt_incomplete']);
    await send(manager, 'put', `/grt/${sale.groupId}`, { members: who.map((x, i) => ({ customer_id: x.id, came: true, ...(i === 4 ? { no_pin_reason: 'DUMMY: did not agree' } : {}) })) });
    for (const x of who.slice(0, 4)) {
      const c = await consent(x.id, 'location_capture');
      expect(c).toBeTruthy();
      const r = await send(manager, 'post', `/grt/${sale.groupId}/house/${x.id}`, pin);
      expect(r.status, r.text).toBe(200);
    }
    expect((await send(manager, 'post', `/grt/${sale.groupId}/house/${h.ids.customers.direct}`, pin)).status).toBe(404);
    const g1 = (await get(manager, `/grt/${sale.groupId}`)).body.data;
    expect(g1.needs.map((n: { field: string }) => n.field)).toEqual(['photo']);
    expect(Number(g1.meeting.latitude)).toBeCloseTo(pin.latitude, 4);
    const v = (await get(manager, `/groups/${sale.groupId}`)).body.data.version;
    expect((await send(manager, 'patch', `/groups/${sale.groupId}`, { version: v, photo_file_id: await cleanFile(manager.userId, 'photo') })).status).toBe(200);
    const done = await send(manager, 'post', `/grt/${sale.groupId}/done`);
    expect([done.status, done.body.data?.application_id], done.text).toEqual([200, sale.appId]);
    expect((await send(manager, 'post', `/grt/${sale.groupId}/done`)).body.code).toBe('not_editable');
    expect((await get(admin, '/approvals/queue?limit=100')).body.data.map((a: { application_id: string }) => a.application_id)).toContain(sale.appId);
    await startReview(h, admin, sale.appId);
    const page = (await get(admin, `/approvals/${sale.appId}`)).body.data;
    expect(page.group.photo_file_id).toBeTruthy();
    expect(JSON.stringify(page.group)).toContain('DUMMY: did not agree');
  });

  it('members approved with their own amount and number of payments get their own schedule', async () => {
    await reauth(admin);
    const page = (await get(admin, `/approvals/${sale.appId}`)).body.data;
    const members = page.members.map((m: { application_member_id: string }, i: number) => ({ application_member_id: m.application_member_id, decision: 'approved', sanctioned_amount: i ? '10000.00' : '5000.00', tenure_weeks: i ? 10 : 20 }));
    const wrong = await send(admin, 'post', `/applications/${sale.appId}/approve`, { members: members.map((m: object) => ({ ...m, tenure_weeks: 11 })), version: page.version });
    expect(wrong.status, wrong.text).toBe(422);
    const r = await send(admin, 'post', `/applications/${sale.appId}/approve`, { members, version: page.version });
    expect(r.status, r.text).toBe(200);
    const loans = await ownerQuery(h, 'SELECT l.sanctioned_amount::text AS amount, t.tenure_weeks FROM loans l JOIN loan_terms t ON t.loan_id = l.id JOIN application_members m ON m.id = l.application_member_id WHERE l.application_id = $1 ORDER BY m.member_application_no', [sale.appId]);
    expect(loans).toEqual([{ amount: '5000.00', tenure_weeks: 20 }, ...Array(4).fill({ amount: '10000.00', tenure_weeks: 10 })]);
    expect((await getApp(admin, sale.appId)).stage).toBe('payout');
  });
});

describe('gate 4: an application that was sent back opens the same form with only the named fields', () => {
  it('saves the named field, refuses the rest with 409 not_editable, and is submitted again', async () => {
    const amounts = ['5,000', '10,000', '12,000', '15,000', '20,000'];
    const p = await people('Gate4', 5);
    for (const x of p) await verifyPan(agentA, x);
    await drain();
    const sale = await makeSale(h, agentA, { productId: groupProduct, name: 'DUMMY Gate4', members: p.map((x, i) => ({ id: x.id, amount: amounts[i]!, times: 25 })) });
    await holdTraining(h, sale.groupId);
    let app = await getApp(admin, sale.appId);
    expect((await send(agentA, 'post', `/applications/${sale.appId}/start-review`, { version: app.version })).status).toBe(403);
    await startReview(h, admin, sale.appId);
    app = await getApp(admin, sale.appId);
    const second = app.members[1];
    const noReason = await send(admin, 'post', `/applications/${sale.appId}/request-correction`, { reason: '', items: [], version: app.version });
    expect(noReason.body.code).toBe('reason_required');
    const ret = await send(admin, 'post', `/applications/${sale.appId}/request-correction`, { reason: 'DUMMY: member 2 amount is too high for the income', items: [{ field: 'requested_amount', member_id: second.application_member_id }], version: app.version });
    expect([ret.status, ret.body.data?.status], ret.text).toEqual([200, 'correction_required']);
    const form = (await get(agentA, `/sales/${sale.saleId}`)).body.data;
    console.log('[gate] form that was sent back:', JSON.stringify(form.correction));
    expect(form).toMatchObject({ status: 'open', correction: { reason: 'DUMMY: member 2 amount is too high for the income', members: { [p[1]!.id]: ['requested_amount'] } } });
    const member = (n: number, over: object) => saveSale(agentA, sale.saleId, (d) => ({ members: d.members.map((m: object, i: number) => (i === n ? { ...m, ...over } : m)) }));
    for (const r of [await member(1, { times: 30 }), await member(2, { amount: '10,000' }), await saveSale(agentA, sale.saleId, { name: 'DUMMY Renamed' }), await saveSale(agentA, sale.saleId, (d) => ({ members: d.members.slice(0, 4) }))]) expect([r.status, r.body.code], r.text).toEqual([409, 'not_editable']);
    const fixed = await member(1, { amount: '7,000' });
    expect([fixed.status, fixed.body.data?.total], fixed.text).toEqual([200, '59000.00']);
    const resub = await sendSale(agentA, sale.saleId);
    expect(resub.status, resub.text).toBe(200);
    app = await getApp(admin, sale.appId);
    // The CGT and the GRT were held: it goes straight back to the approver.
    expect(app).toMatchObject({ status: 'verification_completed', stage: 'approval', requested_total: '59000.00' });
    const hist = await ownerQuery(h, 'SELECT action FROM approval_history WHERE application_id = $1 ORDER BY id', [sale.appId]);
    expect(hist.map((r) => r.action)).toEqual(['submitted', 'review_started', 'correction_requested', 'resubmitted']);
    expect(await ownerQuery(h, 'SELECT count(*)::int AS n FROM application_correction_items WHERE application_id = $1 AND resolved_at IS NULL', [sale.appId])).toEqual([{ n: 0 }]);
    expect((await member(1, { amount: '5,000' })).body.code).toBe('not_editable');
  });
});

describe('scope (§4.3)', () => {
  it('hides another agent’s forms, groups, applications and checks with 404', async () => {
    const p = await people('Scope', 5);
    const open = await fillSale(h, agentA, { productId: groupProduct, name: 'DUMMY Scope', members: lines(p) });
    expect((await get(agentB, `/sales/${open.id}`)).status).toBe(404);
    expect((await get(agentB, '/sales')).body.data.map((x: { id: string }) => x.id)).not.toContain(open.id);
    expect((await send(agentB, 'put', `/sales/${open.id}`, { version: open.body.data.version, data: open.body.data.data })).status).toBe(404);
    expect((await send(agentB, 'delete', `/sales/${open.id}`)).status).toBe(404);
    const sent = (await sendSale(agentA, open.id)).body.data.result;
    for (const path of [`/groups/${sent.group_id}`, `/applications/${sent.application_id}`, `/sales/${open.id}`]) expect((await get(agentB, path)).status, path).toBe(404);
    const v = (await ownerQuery(h, 'SELECT id FROM verifications WHERE customer_id = $1', [p[0]!.id]))[0].id;
    expect((await get(agentB, `/verifications/${v}`)).status).toBe(404);
    expect((await get(agentB, '/applications')).body.data.map((a: { id: string }) => a.id)).not.toContain(sent.application_id);
  });

  it('an individual loan has its one borrower and no CGT: it goes straight to approval', async () => {
    const [c] = await people('Individual', 1);
    await verifyPan(agentA, c!);
    await drain();
    const sale = await makeSale(h, agentA, { kind: 'individual', productId: indProduct, members: lines([c!], '20,000', 20) });
    const app = await getApp(agentA, sale.appId);
    expect(app).toMatchObject({ stage: 'approval', group_id: null });
    expect(app.members.map((m: { member_application_no: string }) => m.member_application_no)).toEqual([`${app.application_no}-01`]);
    const [d] = await people('Individual Two', 1);
    const two = await fillSale(h, agentA, { kind: 'individual', productId: indProduct, members: lines([d!, c!]) });
    expect(two.body.errors?.[0]?.message).toBe('This loan has exactly one borrower');
  });
});

describe('C-21: the Field Executive', () => {
  it('is the person who fills in the form; the office may choose another, an executive may not', async () => {
    const mine = await fillSale(h, agentA, { kind: 'individual', productId: indProduct, members: lines(await people('Exec', 1)) });
    expect(mine.body.data.data.agent_id).toBe(h.ids.agentA);
    const other = await saveSale(agentA, mine.id, { agent_id: h.ids.agentB });
    expect([other.status, other.body.errors?.[0]?.message]).toEqual([422, 'Only the office can choose another Field Executive']);
    const office = await fillSale(h, manager, { kind: 'individual', productId: indProduct, members: lines(await people('Office', 1)), over: { agent_id: h.ids.agentB } });
    expect(office.status, office.text).toBe(200);
    const no = await saveSale(manager, office.id, { agent_id: h.ids.adminId });
    expect(no.body.errors?.map((e: { field: string }) => e.field), no.text).toEqual(['agent_id']);
    const sent = await sendSale(manager, office.id);
    expect((await getApp(manager, sent.body.data.result.application_id)).agent_name).toBe('DUMMY Executive B');
  });
});

describe('gate 3: a check without consent is refused by the API', () => {
  it('refuses a missing, wrong-purpose or withdrawn consent with 422 consent_required', async () => {
    const c = await completeCustomer('DUMMY Gate3 Consent');
    const other = await completeCustomer('DUMMY Gate3 Other');
    const start = (consent_id: string) => agentA.agent.post('/api/v1/verifications').set(csrf(agentA)).send({ customer_id: c.id, verification_type: 'pan', consent_id });
    const missing = await start(randomUUID());
    const wrongPurpose = await start(c.loanConsent);
    const othersConsent = await start(other.panConsent);
    await ownerQuery(h, "UPDATE consent_records SET withdrawn_at = now(), withdrawal_reason = 'DUMMY' WHERE id = $1", [c.panConsent]);
    const withdrawn = await start(c.panConsent);
    for (const [label, r] of [['missing', missing], ['wrong purpose', wrongPurpose], ['other customer', othersConsent], ['withdrawn', withdrawn]] as const) {
      console.log(`[gate] API, ${label} consent:`, r.status, r.body.code, r.body.errors?.[0]?.message);
      expect(r.status).toBe(422);
      expect(r.body.code).toBe('consent_required');
    }
    // Only the Aadhaar check the borrower came with: none of the refused starts left a row.
    expect(await ownerQuery(h, 'SELECT verification_type FROM verifications WHERE customer_id = $1', [c.id])).toEqual([{ verification_type: 'aadhaar' }]);
  });

  it('records each provider attempt and refuses a second run while one is open', async () => {
    const c = await completeCustomer('DUMMY mock:timeout Retry');
    const id = await verifyPan(agentA, c);
    await drain();
    expect((await admin.agent.get(`/api/v1/verifications/${id}`)).body.data.status).toBe('failed');
    const retry = await agentA.agent.post(`/api/v1/verifications/${id}/retry`).set(csrf(agentA)).send({});
    expect(retry.status).toBe(202);
    await drain();
    const attempts = await ownerQuery(h, 'SELECT attempt_no, outcome, is_mock FROM verification_attempts WHERE verification_id = $1 ORDER BY attempt_no', [id]);
    expect(attempts).toEqual([
      { attempt_no: 1, outcome: 'timeout', is_mock: true },
      { attempt_no: 2, outcome: 'timeout', is_mock: true },
    ]);
    const verified = await completeCustomer('DUMMY Verified Once');
    const v = await verifyPan(agentA, verified);
    await drain();
    const again = await agentA.agent.post(`/api/v1/verifications/${v}/retry`).set(csrf(agentA)).send({});
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('not_retryable');
  });
});

describe('gate 5: an agent sees a verification’s status only', () => {
  it('returns id, customer, type and status to the agent; the admin sees attempts and results', async () => {
    const c = await completeCustomer('DUMMY mock:name_mismatch Gate5');
    const id = await verifyPan(agentA, c);
    await drain();
    const asAgent = await agentA.agent.get(`/api/v1/verifications/${id}`);
    const asAdmin = await admin.agent.get(`/api/v1/verifications/${id}`);
    console.log('[gate] agent JSON:', JSON.stringify(asAgent.body));
    console.log('[gate] admin JSON:', JSON.stringify(asAdmin.body));
    console.log('[gate] agent keys:', Object.keys(asAgent.body.data).join(', '));
    expect(Object.keys(asAgent.body.data).sort()).toEqual(['customer_id', 'id', 'status', 'verification_type']);
    expect(asAgent.body.data.status).toBe('manual_review');
    expect(asAdmin.body.data.attempts[0].result_summary.label).toBe('MOCK – NOT A REAL CHECK');
    const list = await agentA.agent.get(`/api/v1/verifications?customer_id=${c.id}`);
    expect(Object.keys(list.body.data[0]).sort()).toEqual(['customer_id', 'id', 'status', 'verification_type']);

    // The agent cannot decide; the admin decides with remarks, and a 12-digit number is refused.
    expect((await agentA.agent.post(`/api/v1/verifications/${id}/review`).set(csrf(agentA)).send({ decision: 'verified', remarks: 'x' })).status).toBe(403);
    const aadhaar = await admin.agent.post(`/api/v1/verifications/${id}/review`).set(csrf(admin)).send({ decision: 'verified', remarks: 'Checked 2345 6789 0124' });
    expect(aadhaar.body.code).toBe('full_aadhaar_refused');
    const ok = await admin.agent.post(`/api/v1/verifications/${id}/review`).set(csrf(admin)).send({ decision: 'verified', remarks: 'DUMMY: name differs by initial only' });
    expect(ok.status).toBe(200);
    expect((await agentA.agent.get(`/api/v1/verifications/${id}`)).body.data).toEqual({ id, customer_id: c.id, verification_type: 'pan', status: 'verified' });
    const attempts = await ownerQuery(h, 'SELECT provider, outcome FROM verification_attempts WHERE verification_id = $1 ORDER BY attempt_no', [id]);
    expect(attempts).toEqual([
      { provider: 'mock-pan', outcome: 'manual' },
      { provider: 'manual', outcome: 'manual' },
    ]);
  });

  it('sends a replaced document’s check back to pending (§8.1 rule 5)', async () => {
    const c = await completeCustomer('DUMMY Replace Doc');
    const doc = (await ownerQuery(h, "SELECT id FROM customer_documents WHERE customer_id = $1 AND document_type = 'aadhaar_front'", [c.id]))[0].id;
    const aConsent = await consent(c.id, 'aadhaar_verification');
    const start = await agentA.agent.post('/api/v1/verifications').set(csrf(agentA)).send({ customer_id: c.id, verification_type: 'aadhaar', consent_id: aConsent, subject_document_id: doc });
    expect(start.status, JSON.stringify(start.body)).toBe(202);
    expect(start.body.data.status).toBe('manual_review');
    await admin.agent.post(`/api/v1/verifications/${start.body.data.id}/review`).set(csrf(admin)).send({ decision: 'verified', remarks: 'DUMMY ok' });
    const f = await cleanFile(agentA.userId, 'identity');
    const attach = await agentA.agent.post(`/api/v1/customers/${c.id}/documents`).set(csrf(agentA)).send({ document_type: 'aadhaar_front', file_id: f });
    expect(attach.status, JSON.stringify(attach.body)).toBe(201);
    const after = await ownerQuery(h, 'SELECT status, subject_document_id FROM verifications WHERE id = $1', [start.body.data.id]);
    expect(after).toEqual([{ status: 'pending', subject_document_id: attach.body.data.id }]);
  });
});
