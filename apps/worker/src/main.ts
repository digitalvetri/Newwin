import { writeFileSync } from 'node:fs';
import { assertNoMocksInProduction } from '@newwin/integrations';
import pg from 'pg';
import { loadConfig } from './config.js';
import { ClamdScanner, MockScanner, scanPending, type Scanner } from './scan.js';
import { makeScheduler } from './schedule.js';

const log = (level: 'info' | 'error', msg: string, extra: Record<string, unknown> = {}) =>
  process.stdout.write(`${JSON.stringify({ time: new Date().toISOString(), level, service: 'worker', msg, ...extra })}\n`);

/**
 * Worker: the same production refusals as the API, a database heartbeat, and (Slice 3) the virus
 * scan of uploaded files, and (Slice 6) the nightly interest demand and reconciliation jobs. The image's healthcheck reads the heartbeat file, so a worker that loses
 * the database turns unhealthy instead of failing silently (rule 8).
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

  const scanner: Scanner = config.scan.provider === 'clamd' ? new ClamdScanner(config.scan.host, config.scan.port) : new MockScanner();
  log('info', 'upload scanning on', { scanner: scanner.name, mock: scanner.name === 'mock' });
  let scanning = false;
  // After an error the next look waits 10 seconds, so a scanner that is down does not fill the log.
  let scanAfter = 0;
  const scanLog: typeof log = (level, msg, extra) => {
    if (level === 'error') scanAfter = Date.now() + 10_000;
    return log(level, msg, extra);
  };
  const scanTick = async () => {
    if (scanning || stopping || Date.now() < scanAfter) return;
    scanning = true;
    try {
      await scanPending(pool, scanner, config.scan.filesDir, scanLog, config.fieldKey);
    } catch (err) {
      scanLog('error', 'scan cycle failed', { error: (err as Error).message });
    } finally {
      scanning = false;
    }
  };
  const scanTimer = setInterval(() => void scanTick(), config.scan.intervalSeconds * 1000);

  // Slice 6: interest demand at 00:05 IST and reconciliation at 01:00 IST, checked every minute.
  const scheduled = makeScheduler(pool, log);
  void scheduled();
  const jobTimer = setInterval(() => {
    if (!stopping) void scheduled();
  }, 60_000);

  const stop = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    clearInterval(timer);
    clearInterval(scanTimer);
    clearInterval(jobTimer);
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
