import { Inject, Injectable } from '@nestjs/common';
import { NO_AADHAAR, SETTINGS, SETTINGS_BY_KEY, validateSettingValue, type SettingKey } from '@newwin/contracts';
import type { RequestContext } from '../../common/access';
import { AuditService } from '../../common/audit.service';
import { AppError } from '../../common/errors';
import { aadhaarAt } from '../../common/zod.pipe';
import { CONFIG, type AppConfig } from '../../config/config';
import { DATABASE, type Database, type Executor } from '../../db/database';
import { FieldCipher } from '../auth/crypto';

const onScreen = (key: string) => key.startsWith('integration_') || key === 'aadhaar_ovse_registration';

export class UnconfirmedSettingError extends AppError {
  constructor(key: string, questionRef: string | null) {
    super(503, 'setting_unconfirmed', { detail: `Setting ${key} awaits a company answer (${questionRef ?? 'no reference'})` });
  }
}

/**
 * Reads settings (§27.28). Only the Integrations page may show or change any (C-15): every other system
 * value is changed with the server command `setting` (database/src/settings.ts). In production an unconfirmed value is never used:
 * reading one throws, so a TBD policy can never fall back silently to a default (rule 2 of
 * "How to read this document").
 */
@Injectable()
export class SettingsService {
  private readonly cipher: FieldCipher;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly audit: AuditService,
  ) {
    this.cipher = new FieldCipher(config.keys.field);
  }

  /** A secret setting (an API key) is stored as { enc }; only this method opens it. */
  private open(key: string, value: unknown): unknown {
    if (!SETTINGS_BY_KEY.get(key)?.secret || value === null) return value;
    const enc = (value as { enc?: unknown }).enc;
    if (typeof enc !== 'string') throw new Error(`Setting ${key} is not stored encrypted; save it again under Settings → Integrations`);
    return this.cipher.decrypt(Buffer.from(enc, 'base64'), `setting:${key}`).toString('utf8');
  }

  /** Inside a transaction pass it as `db`, so the read does not wait for a second pool connection. */
  async get<T>(key: SettingKey, db: Executor = this.db): Promise<T> {
    const row = await db.selectFrom('settings').select(['value', 'is_confirmed', 'question_ref']).where('key', '=', key).executeTakeFirst();
    if (!row) throw new Error(`Setting ${key} is missing; run the seeds`);
    if (!row.is_confirmed && this.config.env === 'production') throw new UnconfirmedSettingError(key, row.question_ref);
    if (row.value === null) throw new UnconfirmedSettingError(key, row.question_ref);
    return this.open(key, row.value) as T;
  }

  /**
   * Like get, but an unset value outside production is null so the caller can warn and go on
   * (for example group size, Q-33). Production still refuses anything unconfirmed.
   */
  async getOrNull<T>(key: SettingKey, db: Executor = this.db): Promise<T | null> {
    const row = await db.selectFrom('settings').select(['value', 'is_confirmed', 'question_ref']).where('key', '=', key).executeTakeFirst();
    if (!row) throw new Error(`Setting ${key} is missing; run the seeds`);
    if (!row.is_confirmed && this.config.env === 'production') throw new UnconfirmedSettingError(key, row.question_ref);
    return this.open(key, row.value ?? null) as T | null;
  }

  /** The settings of the Integrations page. */
  async list() {
    const rows = await this.db.selectFrom('settings').selectAll().orderBy('key').execute();
    // A setting that a later version dropped stays in the table and off the screen.
    return rows.filter((r) => SETTINGS_BY_KEY.has(r.key) && onScreen(r.key)).map((r) => ({
      key: r.key,
      // A secret never goes back to a screen: only whether one is saved.
      value: SETTINGS_BY_KEY.get(r.key)?.secret ? null : r.value,
      is_secret: SETTINGS_BY_KEY.get(r.key)?.secret ?? false,
      is_set: r.value !== null,
      value_type: r.value_type,
      is_confirmed: r.is_confirmed,
      question_ref: r.question_ref,
      description: SETTINGS_BY_KEY.get(r.key)?.description ?? null,
      updated_at: r.updated_at,
    }));
  }

  async put(ctx: RequestContext, key: string, value: unknown, isConfirmed: boolean, reason: string) {
    const def = SETTINGS_BY_KEY.get(key);
    if (!def || !onScreen(key)) throw new AppError(404, 'unknown_setting');
    const problem = validateSettingValue(def, value);
    if (problem) throw new AppError(422, 'wrong_type', { errors: [{ field: 'value', message: problem }] });
    // Rule 5: an Aadhaar number typed into a setting is never kept.
    if (def.type === 'text' && !def.secret && typeof value === 'string' && aadhaarAt(value) !== null) throw new AppError(422, 'full_aadhaar_refused', { errors: [{ field: 'value', message: NO_AADHAAR }] });
    if (isConfirmed && value === null) {
      throw new AppError(422, 'validation_failed', { errors: [{ field: 'value', message: 'A confirmed setting needs a value' }] });
    }
    const stored = def.secret && typeof value === 'string' ? { enc: this.cipher.encrypt(value.trim(), `setting:${key}`).toString('base64') } : value;
    return this.db.transaction().execute(async (trx) => {
      const before = await trx.selectFrom('settings').select(['value', 'is_confirmed']).where('key', '=', key).forUpdate().executeTakeFirstOrThrow();
      await trx
        .updateTable('settings')
        .set({ value: JSON.stringify(stored), is_confirmed: isConfirmed, updated_by: ctx.principal!.userId, updated_at: new Date() })
        .where('key', '=', key)
        .execute();
      const hide = <T extends { value: unknown }>(v: T) => (def.secret ? { ...v, value: v.value === null ? null : '(hidden)' } : v);
      await this.audit.write(ctx, { action: 'settings.change', entityType: 'setting', entityId: key, before: hide(before), after: hide({ value, is_confirmed: isConfirmed }), reason }, trx);
      return { key, is_confirmed: isConfirmed };
    });
  }

  /** Keys that block a production start while unconfirmed. */
  async unconfirmedStartupKeys(): Promise<string[]> {
    const required = SETTINGS.filter((s) => s.requiredAtStartup).map((s) => s.key as string);
    const rows = await this.db.selectFrom('settings').select(['key', 'is_confirmed']).where('key', 'in', required).execute();
    const confirmed = new Set(rows.filter((r) => r.is_confirmed).map((r) => r.key));
    return required.filter((k) => !confirmed.has(k));
  }
}
