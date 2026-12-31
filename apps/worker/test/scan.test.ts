import { createCipheriv, randomBytes } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { scanConfig } from '../src/config.js';
import { ClamdScanner, MockScanner, parseReply, scanPending } from '../src/scan.js';
import { freshDatabase } from '../../../database/tests/helpers.js';

/** A fake clamd that speaks INSTREAM, decodes the chunks and answers like the real daemon. */
function fakeClamd(answer: (bytes: Buffer) => string): Promise<{ server: Server; port: number; received: Buffer[] }> {
  const received: Buffer[] = [];
  const server = createServer((sock) => {
    let buf = Buffer.alloc(0);
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      const cmd = 'zINSTREAM\0';
      if (buf.length < cmd.length || buf.subarray(0, cmd.length).toString() !== cmd) return;
      let off = cmd.length;
      const parts: Buffer[] = [];
      while (off + 4 <= buf.length) {
        const len = buf.readUInt32BE(off);
        if (len === 0) {
          const all = Buffer.concat(parts);
          received.push(all);
          sock.end(`stream: ${answer(all)}\0`);
          return;
        }
        if (off + 4 + len > buf.length) return;
        parts.push(buf.subarray(off + 4, off + 4 + len));
        off += 4 + len;
      }
    });
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ server, port: (server.address() as { port: number }).port, received })));
}

describe('clamd INSTREAM client', () => {
  it('streams the bytes in length-prefixed chunks and reads OK and FOUND replies', async () => {
    const fake = await fakeClamd((b) => (b.includes(Buffer.from('EICAR')) ? 'Eicar-Signature FOUND' : 'OK'));
    const scanner = new ClamdScanner('127.0.0.1', fake.port, 2000);
    const big = Buffer.alloc(200_000, 7);
    expect(await scanner.scan(big)).toEqual({ status: 'clean' });
    expect(fake.received[0]!.equals(big)).toBe(true);
    expect(await scanner.scan(Buffer.from(MockScanner.EICAR))).toEqual({ status: 'infected', signature: 'Eicar-Signature' });
    fake.server.close();
  });

  it('turns an error reply or a dead daemon into a thrown error, never a verdict', async () => {
    expect(() => parseReply('stream: INSTREAM size limit exceeded. ERROR')).toThrow(/clamd error/);
    const fake = await fakeClamd(() => 'INSTREAM size limit exceeded. ERROR');
    await expect(new ClamdScanner('127.0.0.1', fake.port, 2000).scan(Buffer.from('x'))).rejects.toThrow(/clamd error/);
    fake.server.close();
    await expect(new ClamdScanner('127.0.0.1', 1, 2000).scan(Buffer.from('x'))).rejects.toThrow();
  });

  it('refuses the mock scanner in production (rule 6)', () => {
    process.env.SCAN_PROVIDER = 'mock';
    expect(() => scanConfig('production')).toThrow(/not allowed in production/);
    expect(scanConfig('development').provider).toBe('mock');
  });
});

const KEY = randomBytes(32);
/** As the API keeps it (FieldCipher). */
function seal(bytes: Buffer, id: string): Buffer {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', KEY, iv);
  c.setAAD(Buffer.from(`file:${id}`));
  const body = Buffer.concat([c.update(bytes), c.final()]);
  return Buffer.concat([Buffer.from([1]), iv, c.getAuthTag(), body]);
}

describe('scanPending', () => {
  let drop: (() => Promise<void>) | undefined;
  afterAll(async () => drop?.());

  it('marks clean files clean, deletes infected bytes, leaves files pending when the scanner fails, and audits each verdict', async () => {
    const db = await freshDatabase('worker_scan');
    drop = db.drop;
    const pool = new pg.Pool({ connectionString: db.url, max: 2 });
    const dir = mkdtempSync(join(tmpdir(), 'nw-scan-'));
    mkdirSync(join(dir, 'aa'), { recursive: true });
    const put = async (key: string, bytes: Buffer) => {
      writeFileSync(join(dir, key), bytes);
      const r = await pool.query(
        `INSERT INTO files (storage_key, original_name, mime_type, size_bytes, sha256, classification) VALUES ($1, 'DUMMY', 'image/png', $2, $3, 'general') RETURNING id`,
        [key, bytes.length, 'a'.repeat(64)],
      );
      return r.rows[0].id as string;
    };
    const clean = await put('aa/clean.png', Buffer.from('DUMMY clean bytes'));
    const bad = await put('aa/eicar.png', Buffer.from(MockScanner.EICAR));
    const logs: string[] = [];
    const log = (_l: string, msg: string) => void logs.push(msg);

    const failing = { name: 'broken', scan: async () => { throw new Error('daemon down'); } };
    expect(await scanPending(pool, failing, dir, log, KEY)).toBe(0);
    expect(logs.filter((m) => m.includes('stays pending'))).toHaveLength(2);
    expect((await pool.query(`SELECT count(*)::int AS n FROM files WHERE scan_status = 'pending'`)).rows[0].n).toBe(2);

    expect(await scanPending(pool, new MockScanner(), dir, log, KEY)).toBe(2);
    const rows = (await pool.query(`SELECT id, scan_status, deleted_at IS NOT NULL AS deleted FROM files ORDER BY scan_status`)).rows;
    expect(rows).toEqual([
      { id: clean, scan_status: 'clean', deleted: false },
      { id: bad, scan_status: 'infected', deleted: true },
    ]);
    expect(existsSync(join(dir, 'aa/eicar.png'))).toBe(false);
    expect(existsSync(join(dir, 'aa/clean.png'))).toBe(true);
    const audit = (await pool.query(`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'file.scan'`)).rows[0].n;
    expect(audit).toBe(2);

    // A file kept encrypted is opened first: its sealed bytes would always look clean.
    const sealedId = '00000000-0000-4000-8000-00000000000a';
    writeFileSync(join(dir, 'aa/sealed.pdf'), seal(Buffer.from(MockScanner.EICAR), sealedId));
    await pool.query(`INSERT INTO files (id, storage_key, original_name, mime_type, size_bytes, sha256, classification, is_encrypted) VALUES ($1, 'aa/sealed.pdf', 'DUMMY', 'application/pdf', 10, $2, 'financial', true)`, [sealedId, 'b'.repeat(64)]);
    expect(await scanPending(pool, new MockScanner(), dir, log, KEY)).toBe(1);
    expect((await pool.query(`SELECT scan_status FROM files WHERE id = $1`, [sealedId])).rows[0].scan_status).toBe('infected');
    await pool.end();
  });
});
