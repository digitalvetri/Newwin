/** C-24 and C-26 on the screen: the forms of a customer's loan, a signed copy, and the loan card. DUMMY data. */
import sharp from 'sharp';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { AppConfig } from '../src/config/config';
import { DocumentsService } from '../src/modules/documents/documents.service';
import { adminSession, agentSession, DEMO, ownerQuery, startHarness, startPdfService, type Harness, type Session } from './harness';
import { activeGroupLoans, csrf } from './loan-fixtures';
import { shotBoth, startScreens, type Screens } from './screens';

let h: Harness;
let pdf: Awaited<ReturnType<typeof startPdfService>>;
let screens: Screens;
let agentA: Session;
let customerId: string;

beforeAll(async () => {
  pdf = await startPdfService();
  h = await startHarness('screens_forms', { pdf: { url: pdf.url, timeoutMs: 30000 } } as Partial<AppConfig>);
  const admin = await adminSession(h);
  agentA = await agentSession(h, 'agentA');
  const { loans } = await activeGroupLoans(h, { admin, agentA }, { names: ['A', 'B', 'C', 'D', 'E'].map((n) => `DUMMY Screen ${n}`), amount: '10000.00', weeks: 20, disbursedAt: new Date(Date.now() - 22 * 86_400_000).toISOString(), groupName: 'DUMMY Screen Group', prefix: 'SFO' });
  const [l] = await ownerQuery(h, 'SELECT customer_id FROM loans WHERE id = $1', [loans[0]!.id]);
  customerId = l.customer_id;
  // The first week in full and 100 of the second.
  const r = await agentA.agent.post('/api/v1/collections').set(csrf(agentA)).set('Idempotency-Key', randomUUID()).send({ client_uuid: randomUUID(), loan_id: loans[0]!.id, amount: '623.00', payment_mode: 'cash', collected_at: new Date().toISOString() });
  expect(r.status, r.text).toBe(201);
  await h.built.app.get(DocumentsService).drain();
  screens = await startScreens(h);
}, 240_000);
afterAll(async () => {
  await screens?.close();
  if (h) await h.built.app.get(DocumentsService).drain();
  await h?.close();
  await pdf?.close();
});

it('shows the forms, takes a signed copy, and fills the card from the payments', async () => {
  const page = await screens.open(DEMO.agentA.phone, `/customers/${customerId}`);
  await page.getByText('Terms and loan form (Tamil)').first().waitFor();
  await page.getByRole('button', { name: 'Upload the signed Loan application of DUMMY Screen A' }).click();
  await page.getByLabel('Photo or PDF of the signed page').setInputFiles({ name: 'signed.png', mimeType: 'image/png', buffer: await sharp({ create: { width: 200, height: 280, channels: 3, background: '#ffffff' } }).png().toBuffer() });
  // The virus check runs in another program; here its answer is written down once the page has asked for it.
  const asked = page.waitForResponse((r) => r.url().includes('/signed-copies') && r.status() === 409);
  await page.getByRole('button', { name: 'Save signed copy' }).click();
  await asked;
  await ownerQuery(h, "UPDATE files SET scan_status = 'clean' WHERE classification = 'signed_document'");
  await page.getByText('Uploaded', { exact: true }).waitFor();

  await page.getByRole('button', { name: 'Show the payments' }).click();
  const card = page.getByRole('region', { name: /^Loan card/ });
  await card.getByText('Part paid 100, due 423').waitFor();
  expect(await card.getByText('Overdue', { exact: true }).count()).toBe(1);
  expect(await card.getByText('Next', { exact: true }).count()).toBe(1);
  await shotBoth(page, 'forms-customer');

  const [tab] = await Promise.all([page.waitForEvent('popup'), card.getByRole('button', { name: 'View the loan card' }).click()]);
  // This browser has no PDF page of its own, so the PDF that would be shown in the new tab arrives as a file.
  expect((await tab.waitForEvent('download')).url()).toMatch(/^blob:/);
  const [file2] = await Promise.all([page.waitForEvent('download'), card.getByRole('button', { name: 'Download the loan card' }).click()]);
  expect(file2.suggestedFilename()).toMatch(/^loan-card-NWL-.*\.pdf$/);
  await page.context().close();
});
