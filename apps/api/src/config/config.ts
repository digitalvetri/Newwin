import { readFileSync } from 'node:fs';

/**
 * Typed configuration, checked once at start-up (§31 "config: typed config, checked at start-up").
 * A missing or malformed value stops the process with a clear message; nothing falls back silently.
 */

export const APP_ENVS = ['development', 'test', 'staging', 'production'] as const;
export type AppEnv = (typeof APP_ENVS)[number];

/** Provider modes. Slice 1 ships no real adapter, so only mock and off exist yet (§8.7). */
export const PROVIDER_NAMES = ['aadhaar', 'pan', 'credit_bureau', 'messaging'] as const;
export type ProviderName = (typeof PROVIDER_NAMES)[number];
export type ProviderMode = 'mock' | 'off';

export interface AppConfig {
  env: AppEnv;
  port: number;
  database: { connectionString?: string; host?: string; port: number; database: string; user: string; password?: string; ssl: boolean };
  keys: { field: Buffer; session: Buffer; index: Buffer };
  providers: Record<ProviderName, ProviderMode>;
  cookieSecure: boolean;
  trustProxy: boolean;
  argon2: { memoryCost: number; timeCost: number };
  /** Private file storage (§26.5): a disk path outside any web root, mounted at /files in Compose. */
  files: { dir: string };
  /** OCR used for the Aadhaar masking check at upload (Slice 3 decision: Tesseract inside the API image). */
  ocr: { command: string; timeoutMs: number };
  /** poppler's pdftoppm, used to render an e-Aadhaar PDF in memory (decision 0011). */
  pdfRender: { command: string; timeoutMs: number };
  /** poppler's pdftotext, for bank statements, and pdftocairo, which saves a copy without its password (C-05). */
  pdfText: { textCommand: string; unlockCommand: string; timeoutMs: number };
  /**
   * Aadhaar Secure QR check (decision 0022). UIDAI's certificates are in the image. testSignerPem is
   * the public key of a DUMMY signer for tests and the sample copy: refused in production, and every
   * result it gives is labelled DUMMY (rule 6).
   */
  aadhaarQr: { testSignerPem: string | null };
  /** PDF service on the internal data network (§23.2, §34.3). */
  pdf: { url: string; timeoutMs: number };
}

export class ConfigError extends Error {}

function env(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined || v === '') throw new ConfigError(`${name} is not set`);
  return v;
}

function secret(name: string, minBytes: number): Buffer {
  const path = env(`${name}_FILE`);
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8').trim();
  } catch (err) {
    throw new ConfigError(`${name}_FILE (${path}) cannot be read: ${(err as Error).message}`);
  }
  const buf = /^[0-9a-f]+$/i.test(raw) && raw.length % 2 === 0 ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64');
  if (buf.length < minBytes) throw new ConfigError(`${name} must be at least ${minBytes} bytes (hex or base64)`);
  return buf;
}

function bool(name: string, fallback: boolean): boolean {
  const v = process.env[name];
  if (v === undefined) return fallback;
  if (v === 'true') return true;
  if (v === 'false') return false;
  throw new ConfigError(`${name} must be true or false`);
}

export function loadConfig(): AppConfig {
  const appEnv = env('APP_ENV') as AppEnv;
  if (!APP_ENVS.includes(appEnv)) throw new ConfigError(`APP_ENV must be one of ${APP_ENVS.join(', ')}`);
  const testSigner = process.env.AADHAAR_QR_TEST_SIGNER_FILE;
  if (testSigner && appEnv === 'production') throw new ConfigError('AADHAAR_QR_TEST_SIGNER_FILE is a DUMMY test key and cannot be set in production');

  const providers = {} as Record<ProviderName, ProviderMode>;
  for (const p of PROVIDER_NAMES) {
    const key = `PROVIDER_${p.toUpperCase()}`;
    const mode = env(key);
    if (mode !== 'mock' && mode !== 'off') {
      throw new ConfigError(`${key} must be "mock" or "off"; no real ${p} adapter exists yet (Slice 11)`);
    }
    providers[p] = mode;
  }

  const url = process.env.DATABASE_URL;
  const passwordFile = process.env.APP_DB_PASSWORD_FILE;
  const database = url
    ? { connectionString: url, port: 5432, database: '', user: '', ssl: bool('DATABASE_SSL', false) }
    : {
        host: env('PGHOST'),
        port: Number(env('PGPORT', '5432')),
        database: env('PGDATABASE', 'newwin'),
        user: env('PGUSER', 'newwin_app'),
        password: passwordFile ? readFileSync(passwordFile, 'utf8').trim() : undefined,
        ssl: bool('DATABASE_SSL', false),
      };
  if (!url && !database.password) throw new ConfigError('APP_DB_PASSWORD_FILE is not set');

  return {
    env: appEnv,
    port: Number(env('PORT', '3000')),
    database,
    keys: { field: secret('FIELD_KEY', 32), session: secret('SESSION_KEY', 32), index: secret('INDEX_KEY', 32) },
    providers,
    cookieSecure: bool('COOKIE_SECURE', true),
    trustProxy: bool('TRUST_PROXY', true),
    // §4.4: Argon2id, at least 19 MiB and 2 iterations; raise on the office computer once measured.
    argon2: {
      memoryCost: Math.max(19456, Number(env('ARGON2_MEMORY_KIB', '19456'))),
      timeCost: Math.max(2, Number(env('ARGON2_ITERATIONS', '2'))),
    },
    files: { dir: env('FILES_DIR', '/files') },
    ocr: { command: env('OCR_COMMAND', 'tesseract'), timeoutMs: Number(env('OCR_TIMEOUT_MS', '20000')) },
    pdfRender: { command: env('PDF_RENDER_COMMAND', 'pdftoppm'), timeoutMs: Number(env('PDF_RENDER_TIMEOUT_MS', '20000')) },
    pdfText: { textCommand: env('PDF_TEXT_COMMAND', 'pdftotext'), unlockCommand: env('PDF_UNLOCK_COMMAND', 'pdftocairo'), timeoutMs: Number(env('PDF_RENDER_TIMEOUT_MS', '20000')) },
    aadhaarQr: { testSignerPem: testSigner ? readFileSync(testSigner, 'utf8') : null },
    pdf: { url: env('PDF_SERVICE_URL', 'http://pdf:3100'), timeoutMs: Number(env('PDF_TIMEOUT_MS', '45000')) },
  };
}

export const CONFIG = Symbol('CONFIG');
