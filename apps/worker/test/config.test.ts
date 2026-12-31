import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

const dir = mkdtempSync(join(tmpdir(), 'nw-worker-'));
const pw = join(dir, 'pw');
writeFileSync(pw, 'x'.repeat(24));
const key = join(dir, 'key');
writeFileSync(key, 'ab'.repeat(32));

beforeEach(() => {
  Object.assign(process.env, { APP_ENV: 'development', PGHOST: 'db', APP_DB_PASSWORD_FILE: pw, FIELD_KEY_FILE: key, PROVIDER_AADHAAR: 'mock', PROVIDER_PAN: 'off', PROVIDER_CREDIT_BUREAU: 'off', PROVIDER_MESSAGING: 'mock', SCAN_PROVIDER: 'mock' });
});

describe('worker config', () => {
  it('reads the shared .env.app variables', () => {
    const c = loadConfig();
    expect(c.providers).toEqual({ aadhaar: 'mock', pan: 'off', credit_bureau: 'off', messaging: 'mock' });
    expect(c.database.user).toBe('newwin_app');
  });
  it('refuses an unknown provider mode', () => {
    process.env.PROVIDER_PAN = 'live';
    expect(() => loadConfig()).toThrow(/PROVIDER_PAN/);
  });
  it('refuses a field key that is missing or too short', () => {
    writeFileSync(join(dir, 'short'), 'abcd');
    process.env.FIELD_KEY_FILE = join(dir, 'short');
    expect(() => loadConfig()).toThrow(/32 bytes/);
    process.env.FIELD_KEY_FILE = join(dir, 'missing');
    expect(() => loadConfig()).toThrow(/cannot be read/);
  });
  it('refuses a missing password file', () => {
    process.env.APP_DB_PASSWORD_FILE = join(dir, 'missing');
    expect(() => loadConfig()).toThrow(/cannot be read/);
  });
});
