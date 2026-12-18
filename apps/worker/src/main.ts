import { writeFileSync } from 'node:fs';
import { assertNoMocksInProduction } from '@newwin/integrations';
import pg from 'pg';
import { loadConfig } from './config.js';

const log = (level: 'info' | 'error', msg: string, extra: Record<string, unknown> = {}) =>
  process.stdout.write(`${JSON.stringify({ time: new Date().toISOString(), level, service: 'worker', msg, ...extra })}\n`);

/**
 * Slice 1 worker: the same production refusals as the API, then a database heartbeat.
 * The image's healthcheck reads the heartbeat file, so a worker that loses the database
 * turns unhealthy instead of failing silently (rule 8). Jobs arrive in later slices.
 */
async function main(): Promise<void> {
  const config = loadConfig();
  assertNoMocksInProduction(config.env, config.providers);
  const pool = new pg.Pool({ ...config.database, max: 2 });
  await pool.query('SELECT 1');
  log('info', 'worker started', { env: config.env, providers: config.providers });

  let stopping = false;
  const beat = async () => {
    try {
      await pool.query('SELECT 1');
      writeFileSync(config.heartbeatFile, String(Date.now()));
    } catch (err) {
      log('error', 'database heartbeat failed', { error: (err as Error).message });
    }
  };
  await beat();
  const timer = setInterval(() => void beat(), config.heartbeatSeconds * 1000);

  const stop = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    clearInterval(timer);
    log('info', 'worker stopping', { signal });
    await pool.end();
    process.exit(0);
  };
  process.on('SIGTERM', () => void stop('SIGTERM'));
  process.on('SIGINT', () => void stop('SIGINT'));
}

main().catch((err: unknown) => {
  log('error', 'worker failed to start', { error: err instanceof Error ? err.message : String(err) });
  process.exit(1);
});
