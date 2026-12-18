import pg from 'pg';
import { loadConfig } from './config.js';
import { istNow } from './ist.js';
import { runInterestDemand } from './jobs/interest-demand.js';
import { runReconciliation } from './jobs/reconciliation.js';

/**
 * Runs one job now: `pnpm --filter @newwin/worker job:run <interest-demand|reconciliation> [--as-of YYYY-MM-DD]`.
 * --as-of lets staging post demands for a future date when rehearsing; production refuses a
 * future date, because that would charge interest before it is due.
 */
async function main() {
  const [name, ...rest] = process.argv.slice(2);
  const i = rest.indexOf('--as-of');
  const asOfArg = i >= 0 ? rest[i + 1] : undefined;
  if (asOfArg !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(asOfArg)) throw new Error('--as-of must be YYYY-MM-DD');
  const config = loadConfig();
  const today = istNow().date;
  const asOf = asOfArg ?? today;
  if (config.env === 'production' && asOf > today) throw new Error(`--as-of ${asOf} is in the future; refused in production`);
  const pool = new pg.Pool({ ...config.database, max: 2 });
  try {
    if (name === 'interest-demand') {
      console.log(JSON.stringify({ job: name, ...(await runInterestDemand(pool, asOf)) }));
    } else if (name === 'reconciliation') {
      const r = await runReconciliation(pool, asOf, 'manual');
      console.log(JSON.stringify({ job: name, run_id: r.runId, run_date: r.runDate, loans_checked: r.loansChecked, findings: r.findings.length }));
      for (const f of r.findings) console.log(JSON.stringify(f));
      if (r.findings.length) process.exitCode = 2;
    } else {
      throw new Error('Usage: job:run <interest-demand|reconciliation> [--as-of YYYY-MM-DD]');
    }
  } finally {
    await pool.end();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
