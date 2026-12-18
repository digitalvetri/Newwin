import { Inject, Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { CONFIG, type AppConfig } from '../../config/config';

/**
 * Private files on the local disk (§26.5). Keys are random (two-level fan-out), never derived from
 * names or customer data, and the directory is outside any web root: bytes leave only through
 * GET /files/content/{token}. Writes go to a temporary name first, so a crash leaves no half file
 * under a real key.
 */
@Injectable()
export class FileStorage {
  constructor(@Inject(CONFIG) private readonly config: AppConfig) {}

  newKey(ext: string): string {
    const r = randomBytes(18).toString('hex');
    return `${r.slice(0, 2)}/${r.slice(2, 4)}/${r}.${ext}`;
  }

  private path(key: string): string {
    const root = resolve(this.config.files.dir);
    const full = resolve(root, key);
    if (!full.startsWith(root + sep)) throw new Error('storage key escapes the files directory');
    return full;
  }

  async write(key: string, bytes: Buffer): Promise<void> {
    const full = this.path(key);
    await mkdir(dirname(full), { recursive: true, mode: 0o700 });
    const tmp = `${full}.part-${randomBytes(4).toString('hex')}`;
    await writeFile(tmp, bytes, { mode: 0o600, flag: 'wx' });
    await rename(tmp, full);
  }

  read(key: string): Promise<Buffer> {
    return readFile(this.path(key));
  }

  async remove(key: string): Promise<void> {
    await rm(this.path(key), { force: true });
  }

}
