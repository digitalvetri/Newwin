import type pg from 'pg';
import { istNow } from './ist.js';
import { runExpireVerifications } from './jobs/expire-verifications.js';
import { runInterestDemand } from './jobs/interest-demand.js';
import { runReconciliation } from './jobs/reconciliation.js';

type Log = (level: 'info' | 'error', msg: string, extra?: Record<string, unknown>) => void;

/** Minutes after IST midnight at which each job becomes due (§18.6: 00:05; §33.3 nightly: 01:00). */
export const INTEREST_AT = 5;
export const RECONCILE_AT = 60;

/**
 * Called every minute. Interest demand is rerun-safe, so it runs once per IST day after 00:05 and
 * once at start-up (catching up a night the worker was down). Reconciliation runs once per IST
 * day after 01:00 unless a scheduled run for that date is already stored. Failures are logged as
 * errors and retried on the next tick; nothing is skipped silently.
 */
export function makeScheduler(pool: pg.Pool, log: Log) {
  let interestDoneFor: string | null = null;
  let expiryDoneFor: string | null = null;
  let busy = false;
  return async function tick(now = new Date()) {
    if (busy) return;
    busy = true;
    const { date, minutes } = istNow(now);
    try {
      if (minutes >= INTEREST_AT && interestDoneFor !== date) {
        const r = await runInterestDemand(pool, date);
        interestDoneFor = date;
        log('info', 'interest demand posted', { ...r });
      }
      // §9 daily job: verified checks past valid_until become expired (Q-54). Rerun-safe.
      if (minutes >= INTEREST_AT && expiryDoneFor !== date) {
        const r = await runExpireVerifications(pool, date);
        expiryDoneFor = date;
        log('info', 'verification expiry checked', { ...r });
      }
      if (minutes >= RECONCILE_AT) {
        const done = await pool.query(`SELECT 1 FROM reconciliation_runs WHERE run_date = $1 AND triggered_by = 'schedule' LIMIT 1`, [date]);
        if (!done.rowCount) {
          const r = await runReconciliation(pool, date, 'schedule');
          log(r.findings.length ? 'error' : 'info', r.findings.length ? 'reconciliation found differences' : 'reconciliation clean', { run_id: r.runId, loans_checked: r.loansChecked, findings: r.findings.length });
        }
      }
    } catch (err) {
      log('error', 'scheduled job failed', { error: (err as Error).message });
    } finally {
      busy = false;
    }
  };
}
