import { createDecipheriv } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { connect } from 'node:net';
import { resolve, sep } from 'node:path';
import type pg from 'pg';

/**
 * Virus scan for uploaded files (§26.5, §29.2 "Files"). Files start `pending`; this loop marks them
 * `clean` or `infected`. Infected bytes are deleted from disk and the row is soft-deleted, so the
 * file can never be opened. A scanner that cannot answer leaves the file pending and logs an error
 * every cycle (rule 8): nothing is marked clean without a scan.
 */
export type ScanVerdict = { status: 'clean' } | { status: 'infected'; signature: string };

export interface Scanner {
  readonly name: string;
  scan(bytes: Buffer): Promise<ScanVerdict>;
}

/** clamd INSTREAM protocol: "zINSTREAM\0", length-prefixed chunks, a zero-length chunk, then one reply. */
export class ClamdScanner implements Scanner {
  readonly name = 'clamd';
  constructor(
    private readonly host: string,
    private readonly port: number,
    private readonly timeoutMs = 30_000,
  ) {}

  scan(bytes: Buffer): Promise<ScanVerdict> {
    return new Promise((resolvePromise, reject) => {
      const socket = connect({ host: this.host, port: this.port });
      const chunks: Buffer[] = [];
      let done = false;
      const finish = (err: Error | null, v?: ScanVerdict) => {
        if (done) return;
        done = true;
        socket.destroy();
        if (err) reject(err);
        else resolvePromise(v!);
      };
      socket.setTimeout(this.timeoutMs, () => finish(new Error(`clamd did not answer within ${this.timeoutMs} ms`)));
      socket.on('error', (err) => finish(err));
      socket.on('data', (d) => {
        chunks.push(d);
        const text = Buffer.concat(chunks).toString('utf8');
        if (!text.includes('\0')) return;
        try {
          finish(null, parseReply(text.slice(0, text.indexOf('\0'))));
        } catch (err) {
          finish(err as Error);
        }
      });
      socket.on('end', () => finish(new Error('clamd closed the connection without a verdict')));
      socket.on('connect', () => {
        socket.write('zINSTREAM\0');
        const CHUNK = 64 * 1024;
        for (let i = 0; i < bytes.length; i += CHUNK) {
          const part = bytes.subarray(i, i + CHUNK);
          const len = Buffer.alloc(4);
          len.writeUInt32BE(part.length);
          socket.write(len);
          socket.write(part);
        }
        socket.write(Buffer.alloc(4));
      });
    });
  }
}

/** Throws on an error reply, so the caller logs it and retries; returns a verdict otherwise. */
export function parseReply(reply: string): ScanVerdict {
  const body = reply.replace(/^stream:\s*/, '').trim();
  if (body === 'OK') return { status: 'clean' };
  const found = /^(.*) FOUND$/.exec(body);
  if (found) return { status: 'infected', signature: found[1]!.trim() };
  throw new Error(`clamd error: ${body}`);
}

/**
 * MOCK scanner for local development and tests only (CLAUDE.md rule 6): flags the standard EICAR
 * test string and passes everything else. Refused in production by loadConfig.
 */
export class MockScanner implements Scanner {
  readonly name = 'mock';
  /** The industry EICAR test string, kept in two halves so antivirus on a developer machine does not quarantine this source file. */
  static readonly EICAR = ['X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR', '-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*'].join('');
  async scan(bytes: Buffer): Promise<ScanVerdict> {
    return bytes.includes(Buffer.from(MockScanner.EICAR)) ? { status: 'infected', signature: 'MOCK-Eicar-Test-Signature' } : { status: 'clean' };
  }
}

type Log = (level: 'info' | 'error', msg: string, extra?: Record<string, unknown>) => void;

/** Opens a file kept encrypted. The same layout as the API's FieldCipher: version, IV, tag, bytes. */
export function openSealed(blob: Buffer, key: Buffer, fileId: string): Buffer {
  if (blob[0] !== 1) throw new Error(`unknown field key version ${blob[0]}`);
  const d = createDecipheriv('aes-256-gcm', key, blob.subarray(1, 13));
  d.setAAD(Buffer.from(`file:${fileId}`));
  d.setAuthTag(blob.subarray(13, 29));
  return Buffer.concat([d.update(blob.subarray(29)), d.final()]);
}

/** Scans up to `limit` pending files. Returns how many were decided. */
export async function scanPending(pool: pg.Pool, scanner: Scanner, filesDir: string, log: Log, fieldKey: Buffer, limit = 20): Promise<number> {
  const root = resolve(filesDir);
  const { rows } = await pool.query<{ id: string; storage_key: string; is_encrypted: boolean }>(
    `SELECT id, storage_key, is_encrypted FROM files WHERE scan_status = 'pending' AND deleted_at IS NULL ORDER BY created_at LIMIT $1`,
    [limit],
  );
  let decided = 0;
  for (const f of rows) {
    const path = resolve(root, f.storage_key);
    if (!path.startsWith(root + sep)) {
      log('error', 'file key escapes the files directory; marked failed', { file_id: f.id });
      await mark(pool, f.id, 'failed', { reason: 'bad storage key' });
      continue;
    }
    let bytes: Buffer;
    try {
      bytes = await readFile(path);
    } catch (err) {
      log('error', 'file bytes missing; marked failed', { file_id: f.id, error: (err as Error).message });
      await mark(pool, f.id, 'failed', { reason: 'bytes missing' });
      decided++;
      continue;
    }
    let verdict: ScanVerdict;
    try {
      // The scanner must see what was uploaded: encrypted bytes always look clean.
      if (f.is_encrypted) bytes = openSealed(bytes, fieldKey, f.id);
      verdict = await scanner.scan(bytes);
    } catch (err) {
      log('error', 'scan failed; file stays pending', { file_id: f.id, scanner: scanner.name, error: (err as Error).message });
      continue;
    }
    if (verdict.status === 'infected') {
      await rm(path, { force: true });
      await mark(pool, f.id, 'infected', { signature: verdict.signature, scanner: scanner.name });
      log('error', 'infected upload removed', { file_id: f.id, signature: verdict.signature });
    } else {
      await mark(pool, f.id, 'clean', { scanner: scanner.name });
    }
    decided++;
  }
  return decided;
}

async function mark(pool: pg.Pool, fileId: string, status: 'clean' | 'infected' | 'failed', detail: Record<string, unknown>) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const r = await client.query(
      `UPDATE files SET scan_status = $2, deleted_at = CASE WHEN $2 = 'infected' THEN now() ELSE deleted_at END
        WHERE id = $1 AND scan_status = 'pending'`,
      [fileId, status],
    );
    if (r.rowCount) {
      await client.query(
        `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, after_data, reason) VALUES (NULL, 'file.scan', 'file', $1, $2, NULL)`,
        [fileId, JSON.stringify({ scan_status: status, ...detail })],
      );
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
