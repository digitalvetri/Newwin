import { readFileSync } from 'node:fs';

// Healthy when the last successful database heartbeat is recent.
const file = process.env.WORKER_HEARTBEAT_FILE ?? '/tmp/worker-heartbeat';
const maxAge = Number(process.env.WORKER_HEARTBEAT_SECONDS ?? '15') * 3 * 1000;
try {
  const age = Date.now() - Number(readFileSync(file, 'utf8'));
  if (!(age >= 0 && age < maxAge)) {
    console.error(`heartbeat is ${Math.round(age / 1000)} s old`);
    process.exit(1);
  }
} catch (err) {
  console.error(`no heartbeat: ${(err as Error).message}`);
  process.exit(1);
}
