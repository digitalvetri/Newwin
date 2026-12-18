import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Renderer } from '../src/renderer.js';
import { makeServer } from '../src/server.js';

const text = (pdf: Buffer) => {
  const f = join(mkdtempSync(join(tmpdir(), 'pdf-')), 'a.pdf');
  writeFileSync(f, pdf);
  return execFileSync('pdftotext', ['-layout', f, '-'], { encoding: 'utf8' });
};

const doc = (body: string) => `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>${body}</body></html>`;

describe('pdf renderer (§23.2)', () => {
  const r = new Renderer({ concurrency: 2, timeoutMs: 15000 });
  let hits = 0;
  const outside = createServer((_q, s) => {
    hits++;
    s.end('x');
  });
  let url = '';
  beforeAll(async () => {
    await r.start();
    await new Promise<void>((ok) => outside.listen(0, '127.0.0.1', ok));
    url = `http://127.0.0.1:${(outside.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await r.stop();
    outside.close();
  });

  it('turns HTML into a PDF whose text can be copied', async () => {
    const { pdf, blocked } = await r.pdf({ html: doc('<h1>DUMMY Receipt 0001</h1><p>₹1,00,000.00</p>') });
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(blocked).toEqual([]);
    const t = text(pdf);
    expect(t).toContain('DUMMY Receipt 0001');
    expect(t).toContain('₹1,00,000.00');
  });

  it('refuses every outside request, even to a server it could reach', async () => {
    const { pdf, blocked } = await r.pdf({
      html: doc(`<img src="${url}/a.png"><link rel="stylesheet" href="${url}/b.css"><p style="background:url(${url}/c.png)">body</p>`),
    });
    expect(pdf.length).toBeGreaterThan(0);
    expect(blocked.length).toBeGreaterThanOrEqual(2);
    expect(hits).toBe(0);
  });

  it('runs no JavaScript', async () => {
    const { pdf } = await r.pdf({ html: doc('<p id="p">static</p><script>document.getElementById("p").textContent="SCRIPT RAN"</script>') });
    const t = text(pdf);
    expect(t).toContain('static');
    expect(t).not.toContain('SCRIPT RAN');
  });

  it('serves POST /render and refuses anything that is not a whole HTML document', async () => {
    const server = makeServer(r);
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const ok = await fetch(`${base}/render`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ html: doc('<p>hi</p>') }) });
      expect(ok.status).toBe(200);
      expect(ok.headers.get('content-type')).toBe('application/pdf');
      const bad = await fetch(`${base}/render`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ html: '<p>x</p>' }) });
      expect(bad.status).toBe(422);
      expect((await fetch(`${base}/healthz`)).status).toBe(200);
    } finally {
      server.close();
    }
  });
});
