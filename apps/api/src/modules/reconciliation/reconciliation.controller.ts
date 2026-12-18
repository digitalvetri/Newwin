import { Controller, Get, Inject, Param, Query } from '@nestjs/common';
import { reconciliationListQuery } from '@newwin/contracts';
import type { z } from 'zod';
import { RequirePermission } from '../../common/access';
import { notFound } from '../../common/errors';
import { decodeOffsetCursor, pageResult } from '../../common/pagination';
import { UuidParam, ZodPipe } from '../../common/zod.pipe';
import { DATABASE, type Database } from '../../db/database';

/** §33.3 nightly reconciliation results, written by the worker (decision 0004). Read only. */
@Controller('reconciliation')
export class ReconciliationController {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  @Get('runs')
  @RequirePermission('disbursement.authorise')
  async runs(@Query(new ZodPipe(reconciliationListQuery)) q: z.infer<typeof reconciliationListQuery>) {
    const page = decodeOffsetCursor(q.cursor, q.limit);
    const [rows, total] = await Promise.all([
      this.db.selectFrom('reconciliation_runs').selectAll().orderBy('started_at', 'desc').limit(page.limit).offset(page.offset).execute(),
      this.db.selectFrom('reconciliation_runs').select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirstOrThrow(),
    ]);
    return pageResult(rows, page, Number(total.n));
  }

  @Get('runs/:id')
  @RequirePermission('disbursement.authorise')
  async run(@Param('id', UuidParam) id: string) {
    const run = await this.db.selectFrom('reconciliation_runs').selectAll().where('id', '=', id).executeTakeFirst();
    if (!run) throw notFound();
    const findings = await this.db
      .selectFrom('reconciliation_findings as f')
      .leftJoin('loans as l', 'l.id', 'f.loan_id')
      .select(['f.id', 'f.check_code', 'f.loan_id', 'f.instalment_id', 'f.detail', 'f.expected', 'f.actual', 'l.loan_no'])
      .where('f.run_id', '=', id)
      .orderBy('f.id')
      .execute();
    return { data: { ...run, findings: findings.map((f) => ({ ...f, id: String(f.id) })) } };
  }
}
