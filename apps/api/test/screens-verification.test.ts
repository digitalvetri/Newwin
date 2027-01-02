/** The Verification pages say what is missing and what to do next (decision 0029). DUMMY data only. */
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminSession, DEMO, officeSession, startHarness, type Harness, type Session } from './harness';
import { csrf } from './loan-fixtures';
import { shotBoth, startScreens, type Screens } from './screens';

let h: Harness;
let ui: Screens;
let admin: Session;
let manager: Session;
let blank: Buffer;
const id: Record<string, string> = {};

const add = async (s: Session, name: string, mobile: string, parts: string[] = [], by: Session = s) => {
  const made = await s.agent.post('/api/v1/walk-ins').set(csrf(s)).send({ full_name: name, date_of_birth: '1989-06-15', gender: 'female', primary_mobile: mobile, branch_id: h.ids.branch1, consent: { notice_version: 'DUMMY-v1', language: 'ta', method: 'in_app' } });
  expect(made.status, made.text).toBe(201);
  for (const part of parts) await put(by, made.body.data.id, part);
  return made.body.data.id as string;
};
const put = async (s: Session, walkIn: string, part: string) => {
  const r = await s.agent.put(`/api/v1/walk-ins/${walkIn}/aadhaar?part=${part}`).set(csrf(s)).set('Content-Type', 'application/octet-stream').send(blank);
  expect(r.status, r.text).toBe(200);
};
const send = async (s: Session, walkIn: string) => expect((await s.agent.post(`/api/v1/walk-ins/${walkIn}/aadhaar/submit`).set(csrf(s)).send({})).status).toBe(202);
const answer = async (walkIn: string, decision: string) => {
  const r = await admin.agent.post(`/api/v1/walk-ins/${walkIn}/aadhaar/review`).set(csrf(admin)).send({ decision, remarks: 'DUMMY looked at the card', ...(decision === 'accept' ? { aadhaar_last4: '8642' } : {}) });
  expect(r.status, r.text).toBe(200);
};
const read = async (s: Session, walkIn: string) => (await s.agent.get(`/api/v1/walk-ins/${walkIn}`)).body.data;

beforeAll(async () => {
  h = await startHarness('api_screens_verification');
  [admin, manager] = [await adminSession(h), await officeSession(h, 'manager')];
  blank = await sharp({ create: { width: 800, height: 500, channels: 3, background: '#ffffff' } }).png().toBuffer();
  id.none = await add(manager, 'DUMMY No Card', '9820000401');
  id.front = await add(manager, 'DUMMY Front Only', '9820000402', ['front'], admin);
  id.back = await add(manager, 'DUMMY Back Only', '9820000403', ['back']);
  id.both = await add(manager, 'DUMMY Both Sides', '9820000404', ['front', 'back']);
  id.sent = await add(manager, 'DUMMY Was Sent', '9820000405', ['front', 'back']);
  id.passed = await add(manager, 'DUMMY Was Accepted', '9820000406', ['front', 'back']);
  id.refused = await add(manager, 'DUMMY Was Refused', '9820000407', ['front', 'back']);
  for (const k of ['sent', 'passed', 'refused']) await send(manager, id[k]!);
  await answer(id.passed, 'accept');
  await answer(id.refused, 'reject');
  ui = await startScreens(h);
}, 180_000);
afterAll(async () => { await ui?.close(); await h?.close(); });

const WORDS: [string, string, string][] = [
  ['none', 'Aadhaar not uploaded', 'Upload Aadhaar'],
  ['front', 'Back photo missing', 'Upload back'],
  ['back', 'Front photo missing', 'Upload front'],
  ['both', 'Not sent for checking', 'Check now'],
  ['sent', 'Admin must check', 'Open'],
  ['passed', 'Checked by hand – ready', 'Register'],
  ['refused', 'Refused', 'Upload again'],
];

describe('what is missing', () => {
  it('is the same in the list and on the page of the person', async () => {
    const rows = (await manager.agent.get('/api/v1/walk-ins?limit=100')).body.data as { id: string; missing: string | null }[];
    const want: Record<string, string | null> = { none: 'card', front: 'back', back: 'front', both: null, sent: null, passed: null, refused: null };
    for (const [k, v] of Object.entries(want)) {
      expect([k, rows.find((r) => r.id === id[k])!.missing]).toEqual([k, v]);
      expect([k, (await read(manager, id[k]!)).missing]).toEqual([k, v]);
    }
  });

  it('is said in the list in plain words, with one button for the next step, on a computer and a phone', async () => {
    const p = await ui.open(DEMO.manager.phone, '/verification');
    for (const width of [1280, 375]) {
      await p.setViewportSize({ width, height: 900 });
      for (const [k, label, button] of WORDS) {
        const row = p.locator(width > 1000 ? 'tbody tr' : 'main li').filter({ has: p.locator(`a[href^="/verification/${id[k]}"]`) });
        await row.getByText(label, { exact: true }).waitFor();
        const a = row.getByRole('link', { name: new RegExp(`^${button}: `) });
        expect((await a.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      }
      expect(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      // No column is hidden behind the status.
      if (width > 1000) expect(await p.locator('main table').evaluate((t) => t.scrollWidth - t.parentElement!.clientWidth)).toBeLessThanOrEqual(0);
    }
    expect(await p.getByText('Waiting', { exact: true }).count()).toBe(0);
    await shotBoth(p, '0029-list');
    await p.context().close();
  });

  it('the buttons open the right place', async () => {
    const p = await ui.open(DEMO.manager.phone, '/verification');
    await p.setViewportSize({ width: 1280, height: 700 });
    await p.getByRole('link', { name: /^Upload back: / }).locator('visible=true').click();
    await p.getByText('Upload the back photo, then press “Check the Aadhaar”.').waitFor();
    await p.getByText('✓ Front photo saved. Press to change').waitFor();
    await expect.poll(() => p.locator('#upload').evaluate((e) => { const b = e.getBoundingClientRect(); return b.top >= 0 && b.top < window.innerHeight; })).toBe(true);
    await p.goBack();
    await p.getByRole('link', { name: /^Register: / }).locator('visible=true').click();
    await p.getByRole('button', { name: 'Register as customer' }).waitFor();
    await p.context().close();
  });

  it('from a missing side to the Admin: upload it, check, and the words follow', async () => {
    const p = await ui.open(DEMO.manager.phone, `/verification/${id.back}`);
    await p.getByText('Front photo missing').first().waitFor();
    expect(await p.getByRole('button', { name: 'Check the Aadhaar' }).count()).toBe(0);
    await p.getByLabel('Front photo').setInputFiles({ name: 'front.png', mimeType: 'image/png', buffer: blank });
    await p.getByText('Not sent for checking').first().waitFor();
    await shotBoth(p, '0029-page');
    await p.getByRole('button', { name: 'Check the Aadhaar' }).click();
    await p.getByText('Waiting for the Admin to look at the card.').waitFor();
    await p.getByText('Admin must check').waitFor();
    await p.context().close();
  });
});

describe('an Admin is told before sending that somebody else must accept the card', () => {
  const open = async (walkIn: string) => ui.open(DEMO.admin.phone, `/verification/${walkIn}`);

  it('before uploading, after uploading, and when they added the person', async () => {
    let p = await open(id.none!);
    await p.getByText('If you upload or send this card yourself, somebody else must accept it, unless its QR proves it.').waitFor();
    await p.context().close();

    p = await open(id.front!);
    await p.getByText(/You uploaded this card, so somebody else must check the Aadhaar, unless its QR proves it\. Another Admin can accept it, or somebody else uploads the card again/).waitFor();
    await shotBoth(p, '0029-admin-warned');
    await p.context().close();

    const own = await add(admin, 'DUMMY Admin Own', '9820000408');
    p = await open(own);
    await p.getByText(/You added this person, so somebody else must check the Aadhaar, unless its QR proves it\. Another Admin can accept it\.$/).waitFor();
    await p.context().close();
  });

  it('what the page advises works: the Branch Manager uploads both sides again, and the same Admin accepts', async () => {
    await put(manager, id.front!, 'front');
    await put(manager, id.front!, 'back');
    await send(manager, id.front!);
    expect((await read(admin, id.front!)).cannot_review).toBeNull();
    await answer(id.front!, 'accept');
    expect((await read(admin, id.front!)).status).toBe('verified');
  });

  it('the Branch Manager does not see this note', async () => {
    const p = await ui.open(DEMO.manager.phone, `/verification/${id.none}`);
    await p.getByText('Aadhaar not uploaded').first().waitFor();
    expect(await p.getByRole('note').count()).toBe(0);
    await p.context().close();
  });
});
