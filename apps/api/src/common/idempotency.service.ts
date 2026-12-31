import { Inject, Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { DATABASE, type Database, type Executor } from '../db/database';
import type { RequestContext } from './access';
import { AppError, isUniqueViolation } from './errors';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const KEEP_HOURS = 24;

/**
 * Retry safety for money endpoints (§27.1 "Money endpoints need an Idempotency-Key (UUID)
 * header"). The key row is written in the same transaction as the money change, so a request
 * that fails leaves no key behind and can be sent again; one that succeeded answers a repeat with
 * the stored response, and never posts twice. The same key with different content is refused.
 */
@Injectable()
export class IdempotencyService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  static key(header: string | string[] | undefined): string {
    const v = Array.isArray(header) ? header[0] : header;
    if (!v || !UUID_RE.test(v)) throw new AppError(400, 'idempotency_key_required');
    return v.toLowerCase();
  }

  /** For an entry whose form sends a key: with one, the same press sent again saves nothing new. Without one it is saved as it comes. */
  async once<T>(ctx: RequestContext, endpoint: string, header: string | undefined, body: unknown, fn: (trx: Executor) => Promise<T>): Promise<T> {
    if (header === undefined) return this.db.transaction().execute(fn);
    return (await this.run(ctx, endpoint, IdempotencyService.key(header), body, fn)).data;
  }

  async run<T>(ctx: RequestContext, endpoint: string, key: string, body: unknown, fn: (trx: Executor) => Promise<T>): Promise<{ replayed: boolean; data: T }> {
    const userId = ctx.principal!.userId;
    const hash = createHash('sha256').update(JSON.stringify(body ?? null)).digest('hex');
    const stored = async () => {
      const prior = await this.db
        .selectFrom('idempotency_keys')
        .select(['request_hash', 'response_status', 'response_body'])
        .where('user_id', '=', userId)
        .where('endpoint', '=', endpoint)
        .where('key', '=', key)
        .executeTakeFirst();
      if (!prior) return null;
      if (prior.request_hash !== hash) throw new AppError(422, 'idempotency_mismatch');
      return { replayed: true, data: prior.response_body as T };
    };
    const before = await stored();
    if (before) return before;
    try {
      const data = await this.db.transaction().execute(async (trx) => {
        await trx
          .insertInto('idempotency_keys')
          .values({ key, user_id: userId, endpoint, request_hash: hash, expires_at: new Date(Date.now() + KEEP_HOURS * 3600_000) })
          .execute();
        const out = await fn(trx);
        await trx
          .updateTable('idempotency_keys')
          .set({ response_status: 200, response_body: JSON.stringify(out) })
          .where('user_id', '=', userId)
          .where('endpoint', '=', endpoint)
          .where('key', '=', key)
          .execute();
        return out;
      });
      return { replayed: false, data };
    } catch (err) {
      // A parallel request with the same key committed first: answer with its result.
      if (isUniqueViolation(err, 'idempotency_keys_pkey')) {
        const after = await stored();
        if (after) return after;
      }
      throw err;
    }
  }
}
