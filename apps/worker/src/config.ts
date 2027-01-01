import { readFileSync } from 'node:fs';

const APP_ENVS = ['development', 'test', 'staging', 'production'] as const;
const PROVIDERS = ['aadhaar', 'pan', 'credit_bureau', 'messaging'] as const;
export type AppEnv = (typeof APP_ENVS)[number];

export interface WorkerConfig {
  env: AppEnv;
  providers: Record<string, 'mock' | 'off'>;
  database: { host: string; port: number; database: string; user: string; password: string };
  /** Opens files kept encrypted, so the virus scan sees the real bytes. */
  fieldKey: Buffer;
  heartbeatFile: string;
  heartbeatSeconds: number;
  /** Slice 3: virus scan of uploads. "mock" is for development and tests and is refused in production. */
  scan: { provider: 'clamd' | 'mock'; host: string; port: number; intervalSeconds: number; filesDir: string };
}

function need(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined || v === '') throw new Error(`${name} is not set`);
  return v;
}

function secret(name: string): string {
  const path = need(name);
  try {
    return readFileSync(path, 'utf8').trim();
  } catch (err) {
    throw new Error(`${name} (${path}) cannot be read: ${(err as Error).message}`);
  }
}

/** Same variables as the API (.env.app), so one file configures both (§34.3). */
export function loadConfig(): WorkerConfig {
  const env = need('APP_ENV') as AppEnv;
  if (!APP_ENVS.includes(env)) throw new Error(`APP_ENV must be one of ${APP_ENVS.join(', ')}`);
  const providers: Record<string, 'mock' | 'off'> = {};
  for (const p of PROVIDERS) {
    const mode = need(`PROVIDER_${p.toUpperCase()}`);
    if (mode !== 'mock' && mode !== 'off') throw new Error(`PROVIDER_${p.toUpperCase()} must be "mock" or "off"`);
    providers[p] = mode;
  }
  const password = secret('APP_DB_PASSWORD_FILE');
  const rawKey = secret('FIELD_KEY_FILE');
  const fieldKey = /^[0-9a-f]+$/i.test(rawKey) && rawKey.length % 2 === 0 ? Buffer.from(rawKey, 'hex') : Buffer.from(rawKey, 'base64');
  if (fieldKey.length !== 32) throw new Error('FIELD_KEY must be exactly 32 bytes (hex or base64)');
  return {
    env,
    providers,
    database: { host: need('PGHOST'), port: Number(need('PGPORT', '5432')), database: need('PGDATABASE', 'newwin'), user: need('PGUSER', 'newwin_app'), password },
    fieldKey,
    heartbeatFile: need('WORKER_HEARTBEAT_FILE', '/tmp/worker-heartbeat'),
    heartbeatSeconds: Number(need('WORKER_HEARTBEAT_SECONDS', '15')),
    scan: scanConfig(env),
  };
}

export function scanConfig(env: AppEnv): WorkerConfig['scan'] {
  const provider = need('SCAN_PROVIDER');
  if (provider !== 'clamd' && provider !== 'mock') throw new Error('SCAN_PROVIDER must be "clamd" or "mock"');
  if (provider === 'mock' && env === 'production') throw new Error('SCAN_PROVIDER=mock is not allowed in production (rule 6)');
  return {
    provider,
    host: need('CLAMD_HOST', 'scan'),
    port: Number(need('CLAMD_PORT', '3310')),
    intervalSeconds: Number(need('SCAN_INTERVAL_SECONDS', '10')),
    filesDir: need('FILES_DIR', '/files'),
  };
}
