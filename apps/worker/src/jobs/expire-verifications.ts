import type pg from 'pg';

/**
 * §9 state "Expired: was verified; validity has ended [Q-54] — daily job". A verified check whose
 * valid_until is before the IST date becomes expired; a new check is then needed (E3). Checks
 * without valid_until (no confirmed validity period) never expire. Rerun-safe.
 */
export async function runExpireVerifications(pool: pg.Pool, istDate: string): Promise<{ expired: number }> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const r = await client.query<{ id: string; customer_id: string; verification_type: string; valid_until: string }>(
      `UPDATE verifications SET status = 'expired', updated_at = now()
        WHERE status = 'verified' AND valid_until IS NOT NULL AND valid_until < $1::date
        RETURNING id, customer_id, verification_type, valid_until::text`,
      [istDate],
    );
    for (const v of r.rows) {
      await client.query(
        `INSERT INTO audit_logs (action, entity_type, entity_id, before_data, after_data) VALUES ('verification.expire', 'verification', $1, $2, $3)`,
        [v.id, JSON.stringify({ status: 'verified', valid_until: v.valid_until }), JSON.stringify({ status: 'expired', run_date: istDate })],
      );
    }
    await client.query('COMMIT');
    return { expired: r.rowCount ?? 0 };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
