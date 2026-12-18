import { readFileSync } from 'node:fs';

const APP_ENVS = ['development', 'test', 'staging', 'production'] as const;
const PROVIDERS = ['aadhaar', 'pan', 'credit_bureau', 'messaging'] as const;
export type AppEnv = (typeof APP_ENVS)[number];

export interface WorkerConfig {
  env: AppEnv;
  providers: Record<string, 'mock' | 'off'>;
  database: { host: string; port: number; database: string; user: string; password: string };
  heartbeatFile: string;
  heartbeatSeconds: number;
}

function need(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined || v === '') throw new Error(`${name} is not set`);
  return v;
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
  const pwFile = need('APP_DB_PASSWORD_FILE');
  let password: string;
  try {
    password = readFileSync(pwFile, 'utf8').trim();
  } catch (err) {
    throw new Error(`APP_DB_PASSWORD_FILE (${pwFile}) cannot be read: ${(err as Error).message}`);
  }
  return {
    env,
    providers,
    database: { host: need('PGHOST'), port: Number(need('PGPORT', '5432')), database: need('PGDATABASE', 'newwin'), user: need('PGUSER', 'newwin_app'), password },
    heartbeatFile: need('WORKER_HEARTBEAT_FILE', '/tmp/worker-heartbeat'),
    heartbeatSeconds: Number(need('WORKER_HEARTBEAT_SECONDS', '15')),
  };
}
