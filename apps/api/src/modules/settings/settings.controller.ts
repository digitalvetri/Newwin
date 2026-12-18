import { Body, Controller, Get, Inject, Param, Put, Query } from '@nestjs/common';
import { listQuery, settingPutRequest } from '@newwin/contracts';
import { sql } from 'kysely';
import { z } from 'zod';
import { Ctx, Public, RequirePermission, type RequestContext } from '../../common/access';
import { AppError } from '../../common/errors';
import { ZodPipe } from '../../common/zod.pipe';
import { DATABASE, type Database } from '../../db/database';
import { SettingsService } from './settings.service';

const auditQuery = listQuery.extend({
  actor_id: z.uuid().optional(),
  entity_type: z.string().max(60).optional(),
  entity_id: z.string().max(100).optional(),
  action: z.string().max(80).optional(),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
});

/** Settings, audit log and system health (§27.28). */
@Controller()
export class SettingsController {
  constructor(
    private readonly settings: SettingsService,
    @Inject(DATABASE) private readonly db: Database,
  ) {}

  @Get('settings')
  @RequirePermission('settings.manage')
  async list() {
    const rows = await this.settings.list();
    return { data: rows, meta: { next_cursor: null, total: rows.length } };
  }

  @Put('settings/:key')
  @RequirePermission('settings.manage')
  async put(@Ctx() ctx: RequestContext, @Param('key') key: string, @Body(new ZodPipe(settingPutRequest)) b: z.infer<typeof settingPutRequest>) {
    if (!/^[a-z0-9_]{1,80}$/.test(key)) throw new AppError(404, 'unknown_setting');
    return { data: await this.settings.put(ctx, key, b.value ?? null, b.is_confirmed, b.reason) };
  }

  /** Read-only, keyset-paged on the identity column (newest first). */
  @Get('audit-logs')
  @RequirePermission('audit.read')
  async auditLogs(@Query(new ZodPipe(auditQuery)) q: z.infer<typeof auditQuery>) {
    if (q.cursor && !/^\d{1,19}$/.test(q.cursor)) throw new AppError(422, 'validation_failed', { errors: [{ field: 'cursor', message: 'This cursor is not valid' }] });
    let base = this.db.selectFrom('audit_logs as a').leftJoin('users as u', 'u.id', 'a.actor_id');
    if (q.actor_id) base = base.where('a.actor_id', '=', q.actor_id);
    if (q.entity_type) base = base.where('a.entity_type', '=', q.entity_type);
    if (q.entity_id) base = base.where('a.entity_id', '=', q.entity_id);
    if (q.action) base = base.where('a.action', '=', q.action);
    if (q.from) base = base.where('a.occurred_at', '>=', new Date(q.from));
    if (q.to) base = base.where('a.occurred_at', '<', new Date(q.to));
    const total = Number((await base.select((eb) => eb.fn.countAll().as('n')).executeTakeFirstOrThrow()).n);
    let page = base;
    if (q.cursor) page = page.where('a.id', '<', q.cursor);
    const rows = await page
      .select(['a.id', 'a.actor_id', 'u.full_name as actor', 'a.action', 'a.entity_type', 'a.entity_id', 'a.before_data', 'a.after_data', 'a.reason', 'a.request_id', 'a.occurred_at', sql<string>`host(a.ip_address)`.as('ip_address')])
      .orderBy('a.id', 'desc')
      .limit(q.limit + 1)
      .execute();
    const more = rows.length > q.limit;
    const data = rows.slice(0, q.limit);
    return { data, meta: { next_cursor: more ? data[data.length - 1]!.id : null, total } };
  }

  /**
   * Backup age, disks and queue (§27.28). Backups and the job queue arrive in Slice 9 and Slice 7;
   * until then this reports them as not configured rather than inventing a healthy value.
   */
  @Get('system/health')
  @RequirePermission('settings.manage')
  async health() {
    const started = Date.now();
    await sql`SELECT 1`.execute(this.db);
    return {
      data: {
        database: { status: 'ok', latency_ms: Date.now() - started },
        last_full_backup_at: null,
        last_wal_copy_at: null,
        second_disk: 'not_configured',
        failed_jobs: null,
        drive_copies: 'not_configured',
        unconfirmed_startup_settings: await this.settings.unconfirmedStartupKeys(),
      },
    };
  }

  /** Liveness for Docker health checks. Public, and reveals nothing but "ok". */
  @Get('healthz')
  @Public()
  async healthz() {
    await sql`SELECT 1`.execute(this.db);
    return { status: 'ok' };
  }
}
