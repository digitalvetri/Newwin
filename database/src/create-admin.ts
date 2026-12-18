import { createHash, randomBytes } from 'node:crypto';
import type pg from 'pg';

/**
 * Creates the first admin on a new installation (there is no admin yet to use POST /users).
 * The account starts as `invited` with an unusable password. A one-time invite token is printed
 * once to the operator's terminal; the admin sets a password with it at /reset-password and must
 * then set up TOTP before any other page opens (§4.4, §4.5).
 */
export async function createAdmin(
  client: pg.ClientBase,
  input: { fullName: string; phone: string; email?: string },
): Promise<{ userId: string; inviteToken: string }> {
  if (!/^[6-9]\d{9}$/.test(input.phone)) throw new Error('phone must be a 10-digit mobile number');
  if (input.fullName.trim().length < 2) throw new Error('name is required');
  const token = randomBytes(32).toString('base64url');
  const unusable = `!invited:${randomBytes(16).toString('hex')}`;
  await client.query('BEGIN');
  try {
    const org = await client.query<{ id: string }>('SELECT id FROM organizations ORDER BY created_at LIMIT 1');
    if (!org.rows[0]) throw new Error('Run migrations and seeds first');
    const role = await client.query<{ id: string }>("SELECT id FROM roles WHERE code = 'ADMIN'");
    const user = await client.query<{ id: string }>(
      `INSERT INTO users (organization_id, full_name, phone, email, password_hash, status)
       VALUES ($1,$2,$3,$4,$5,'invited') RETURNING id`,
      [org.rows[0].id, input.fullName.trim(), input.phone, input.email ?? null, unusable],
    );
    const userId = user.rows[0]!.id;
    await client.query('INSERT INTO user_roles (user_id, role_id) VALUES ($1,$2)', [userId, role.rows[0]!.id]);
    await client.query(
      `INSERT INTO auth_tokens (user_id, purpose, token_hash, expires_at) VALUES ($1,'invite',$2, now() + interval '72 hours')`,
      [userId, createHash('sha256').update(token).digest('hex')],
    );
    await client.query(
      `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, after_data, reason)
       VALUES (NULL,'user.bootstrap_admin','user',$1,$2,'First admin created from the server console')`,
      [userId, JSON.stringify({ full_name: input.fullName.trim(), roles: ['ADMIN'] })],
    );
    await client.query('COMMIT');
    return { userId, inviteToken: token };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  }
}
