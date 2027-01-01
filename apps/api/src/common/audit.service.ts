import { Inject, Injectable } from '@nestjs/common';
import { DATABASE, type Database, type Executor } from '../db/database';
import type { RequestContext } from './access';
import { maskText, maskValue } from './masking';

export interface AuditEntry {
  action: string;
  entityType: string;
  entityId: string;
  before?: unknown;
  after?: unknown;
  reason?: string | null;
}

/**
 * Append-only audit log (§29.2 "Audit"). Values are masked before writing. Pass the open
 * transaction so the audit row commits or rolls back with the change it describes.
 */
@Injectable()
export class AuditService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async write(ctx: RequestContext | null, entry: AuditEntry, executor: Executor = this.db): Promise<void> {
    await executor
      .insertInto('audit_logs')
      .values({
        actor_id: ctx?.principal?.userId ?? null,
        action: entry.action,
        entity_type: entry.entityType,
        entity_id: entry.entityId,
        before_data: entry.before === undefined ? null : JSON.stringify(maskValue(entry.before)),
        after_data: entry.after === undefined ? null : JSON.stringify(maskValue(entry.after)),
        reason: entry.reason ? maskText(entry.reason) : null,
        ip_address: ctx?.ip ?? null,
        request_id: ctx?.requestId ?? null,
      })
      .execute();
  }
}
