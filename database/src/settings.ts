import { SETTINGS, SETTINGS_BY_KEY, validateSettingValue } from '@newwin/contracts';
import type pg from 'pg';

/** Changed on their own page (Settings, Integrations), so this command leaves them alone. */
const onScreen = (key: string) => key.startsWith('integration_');

/** All system values in one table: what is stored now and what a new installation starts with. */
export async function listSettings(client: pg.ClientBase): Promise<{ key: string; value: unknown; start: unknown; confirmed: boolean; description: string }[]> {
  const { rows } = await client.query<{ key: string; value: unknown; is_confirmed: boolean }>('SELECT key, value, is_confirmed FROM settings');
  const now = new Map(rows.map((r) => [r.key, r]));
  return SETTINGS.filter((s) => !onScreen(s.key)).map((s) => ({ key: s.key, value: now.get(s.key)?.value ?? null, start: s.value, confirmed: now.get(s.key)?.is_confirmed ?? false, description: s.description }));
}

/**
 * Changes one system value from the server console (NEWWIN_FINAL C-15). No API does this. The old
 * and the new value go to the audit log, with who ran the command and why.
 */
export async function setSetting(client: pg.ClientBase, input: { key: string; value: unknown; confirmed?: boolean; by: string; reason: string }): Promise<{ before: unknown; after: unknown }> {
  const def = SETTINGS_BY_KEY.get(input.key);
  if (!def) throw new Error(`There is no setting ${input.key}. Run "setting list" to see them all`);
  if (onScreen(input.key)) throw new Error('Change this one in the app, under Settings, Integrations');
  if (input.by.trim().length < 2) throw new Error('--by is required: the name of the person making the change');
  if (input.reason.trim().length < 3) throw new Error('--reason is required');
  const problem = validateSettingValue(def, input.value);
  if (problem) throw new Error(`${input.key}: ${problem}`);
  if (input.confirmed && input.value === null) throw new Error('A confirmed setting needs a value');
  await client.query('BEGIN');
  try {
    const before = (await client.query<{ value: unknown; is_confirmed: boolean }>('SELECT value, is_confirmed FROM settings WHERE key = $1 FOR UPDATE', [input.key])).rows[0];
    if (!before) throw new Error(`Setting ${input.key} is missing; run the seeds`);
    const confirmed = input.confirmed ?? before.is_confirmed;
    await client.query('UPDATE settings SET value = $2::jsonb, is_confirmed = $3, updated_by = NULL, updated_at = now() WHERE key = $1', [input.key, JSON.stringify(input.value), confirmed]);
    await client.query(
      `INSERT INTO audit_logs (actor_id, action, entity_type, entity_id, before_data, after_data, reason) VALUES (NULL,'settings.change','setting',$1,$2,$3,$4)`,
      [input.key, JSON.stringify(before), JSON.stringify({ value: input.value, is_confirmed: confirmed, by: input.by.trim(), from: 'server command' }), input.reason.trim()],
    );
    await client.query('COMMIT');
    return { before: before.value, after: input.value };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  }
}
