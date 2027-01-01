import { Inject, Injectable } from '@nestjs/common';
import type { Principal, RequestContext } from '../../common/access';
import { notifyAdmins } from '../../common/admins';
import { AuditService } from '../../common/audit.service';
import { AppError } from '../../common/errors';
import { ScopeService } from '../../common/scope.service';
import { DATABASE, type Database, type Executor } from '../../db/database';

/** The duplicate rules of §9.4, for the customer form and the ID cards. */
@Injectable()
export class DuplicatesService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly scope: ScopeService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Records a medium signal for admin review: an audit row and an in-app note to each active admin.
   * The agent only ever sees the generic warning text.
   */
  async raiseReview(ctx: RequestContext, trx: Executor, customerId: string, signal: string, matchIds: string[]) {
    await this.audit.write(ctx, { action: 'customer.duplicate_review', entityType: 'customer', entityId: customerId, after: { signal, possible_match_ids: matchIds } }, trx);
    await notifyAdmins(trx, 'duplicate_review', { customer_id: customerId, signal, possible_match_ids: matchIds });
  }

  /** The existing ID goes back only when the caller may already see that customer (§9.4). */
  async inScopeId(principal: Principal, ids: string[], trx: Executor): Promise<string | undefined> {
    for (const id of ids) if ((await this.scope.customerAccess(principal, id, trx)) === 'full') return id;
    return undefined;
  }

  /**
   * A strong match blocks the save (§9.4). The blocked attempt is recorded outside the failed
   * transaction so the admin still sees it. The agent's error carries no personal data.
   */
  async strong(ctx: RequestContext, subject: { kind: 'customer' | 'walk_in'; id: string }, idType: string, existingId: string): Promise<AppError> {
    await this.db.transaction().execute(async (t) => {
      await this.audit.write(ctx, { action: `${subject.kind}.duplicate_blocked`, entityType: subject.kind, entityId: subject.id, after: { id_type: idType, existing_customer_id: existingId } }, t);
      if (subject.kind === 'customer') await this.raiseReview(ctx, t, subject.id, `same_${idType}`, [existingId]);
    });
    return new AppError(409, 'duplicate_strong', { existingCustomerId: await this.inScopeId(ctx.principal!, [existingId], this.db) });
  }
}
