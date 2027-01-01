import { Inject, Injectable } from '@nestjs/common';
import type { ConsentPurpose, consentRequest } from '@newwin/contracts';
import type { z } from 'zod';
import type { RequestContext } from '../../common/access';
import { AuditService } from '../../common/audit.service';
import { AppError, invalid, notFound } from '../../common/errors';
import { ScopeService } from '../../common/scope.service';
import { DATABASE, type Database } from '../../db/database';
import { FilesService } from '../files/files.service';
import { SettingsService } from '../settings/settings.service';

/**
 * Consent records (§8.2, §27.10). One purpose per record. The notice version must be the current
 * one from the consent_notice_versions setting, which ships as DUMMY versions marked unconfirmed:
 * production refuses to start until real notices are confirmed (Q-53, CLAUDE.md rules 1 and 7).
 */
@Injectable()
export class ConsentsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly scope: ScopeService,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
    private readonly files: FilesService,
  ) {}

  async record(ctx: RequestContext, b: z.infer<typeof consentRequest>) {
    const versions = await this.settings.get<Record<ConsentPurpose, string>>('consent_notice_versions');
    if (versions[b.purpose] !== b.notice_version) {
      throw new AppError(422, 'notice_outdated', { errors: [{ field: 'notice_version', message: `The current notice is ${versions[b.purpose] ?? 'not set'}` }] });
    }
    return this.db.transaction().execute(async (trx) => {
      if ((await this.scope.customerAccess(ctx.principal!, b.customer_id, trx)) !== 'full') throw notFound();
      if (b.evidence_file_id) {
        const f = await this.files.visible(ctx.principal!, b.evidence_file_id, trx);
        if (!f || !f.mime_type.startsWith('image/')) throw invalid('evidence_file_id', 'Attach the signed or thumb-printed image');
      }
      const row = await trx
        .insertInto('consent_records')
        .values({
          customer_id: b.customer_id,
          purpose: b.purpose,
          notice_version: b.notice_version,
          language: b.language,
          method: b.method,
          evidence_file_id: b.evidence_file_id ?? null,
          captured_by: ctx.principal!.userId,
        })
        .returning(['id', 'granted_at'])
        .executeTakeFirstOrThrow();
      await this.audit.write(ctx, { action: 'consent.grant', entityType: 'customer', entityId: b.customer_id, after: { ...b, consent_id: row.id } }, trx);
      return { id: row.id, granted_at: row.granted_at };
    });
  }

  /**
   * Withdrawal stops processing for that purpose (§9.5). No checks run yet in this slice; the
   * verification slices read withdrawn_at before starting one.
   */
  async withdraw(ctx: RequestContext, id: string, reason: string) {
    return this.db.transaction().execute(async (trx) => {
      const c = await trx.selectFrom('consent_records').select(['id', 'customer_id', 'walk_in_id', 'purpose', 'withdrawn_at']).where('id', '=', id).forUpdate().executeTakeFirst();
      if (!c) throw notFound();
      const visible = c.customer_id
        ? (await this.scope.customerAccess(ctx.principal!, c.customer_id, trx)) === 'full'
        : await this.scope.walkInVisible(ctx.principal!, c.walk_in_id!, trx);
      if (!visible) throw notFound();
      if (c.withdrawn_at) throw new AppError(409, 'already_withdrawn');
      const at = new Date();
      await trx.updateTable('consent_records').set({ withdrawn_at: at, withdrawal_reason: reason }).where('id', '=', id).execute();
      await this.audit.write(ctx, { action: 'consent.withdraw', entityType: c.customer_id ? 'customer' : 'walk_in', entityId: (c.customer_id ?? c.walk_in_id)!, after: { consent_id: id, purpose: c.purpose }, reason }, trx);
      return { id, withdrawn_at: at };
    });
  }

  /** The current notice versions, so the screen shows the notice the server will accept. */
  async notices() {
    return this.settings.get<Record<ConsentPurpose, string>>('consent_notice_versions');
  }
}
