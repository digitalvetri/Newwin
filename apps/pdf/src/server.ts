import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { Renderer } from './renderer.js';

const log = (level: 'info' | 'error', msg: string, extra: Record<string, unknown> = {}) =>
  process.stdout.write(`${JSON.stringify({ time: new Date().toISOString(), level, service: 'pdf', msg, ...extra })}\n`);

function int(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} must be a positive whole number`);
  return n;
}

const MAX_BODY = 8 * 1024 * 1024;

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error('body too large'), { status: 413 }));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}

/**
 * POST /render {"html": "<!DOCTYPE html>..."} → application/pdf
 * GET /healthz → 200 while Chromium is connected.
 * The HTML is never logged: it holds borrower details.
 */
export function makeServer(renderer: Renderer) {
  return createServer((req, res) => {
    void (async () => {
      try {
        if (req.method === 'GET' && req.url === '/healthz') {
          return send(res, renderer.ready ? 200 : 503, { ok: renderer.ready });
        }
        if (req.method !== 'POST' || req.url !== '/render') return send(res, 404, { error: 'not_found' });
        if (!String(req.headers['content-type']).startsWith('application/json')) return send(res, 415, { error: 'json_required' });
        const raw = await readBody(req);
        let html: unknown;
        try {
          html = (JSON.parse(raw.toString('utf8')) as { html?: unknown }).html;
        } catch {
          return send(res, 400, { error: 'malformed_json' });
        }
        if (typeof html !== 'string' || !html.startsWith('<!DOCTYPE html>')) return send(res, 422, { error: 'html_document_required' });
        const started = Date.now();
        const { pdf, blocked } = await renderer.pdf({ html });
        if (blocked.length) log('error', 'page tried to load resources; all were refused', { count: blocked.length, first: blocked[0]?.url });
        log('info', 'rendered', { bytes: pdf.length, ms: Date.now() - started });
        res.writeHead(200, { 'content-type': 'application/pdf', 'content-length': pdf.length, 'x-blocked-requests': String(blocked.length) }).end(pdf);
      } catch (err) {
        const status = (err as { status?: number }).status ?? 500;
        log('error', 'render failed', { error: (err as Error).message.split('\n')[0] });
        if (!res.headersSent) send(res, status, { error: status === 413 ? 'too_large' : 'render_failed' });
      }
    })();
  });
}

async function main() {
  const port = int('PORT', 3100);
  const renderer = new Renderer({ concurrency: int('PDF_CONCURRENCY', 2), timeoutMs: int('PDF_TIMEOUT_MS', 30000) });
  await renderer.start();
  const server = makeServer(renderer);
  server.listen(port, () => log('info', 'pdf service listening', { port }));
  const stop = () => {
    server.close();
    void renderer.stop().then(() => process.exit(0));
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  main().catch((err: unknown) => {
    log('error', 'pdf service failed to start', { error: (err as Error).message });
    process.exit(1);
  });
}
