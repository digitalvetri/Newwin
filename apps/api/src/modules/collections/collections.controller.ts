import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query, Res } from '@nestjs/common';
import {
  collectionDueQuery,
  confirmPaymentRequest,
  DESK_TABS,
  deskExportQuery,
  deskListQuery,
  deskQuery,
  followupRequest,
  groupCollectionRequest,
  groupSheetQuery,
  notPaidRequest,
  overdueQuery,
  overdueSummaryQuery,
  paymentListQuery,
  paymentQuoteQuery,
  paymentRequest,
  printLinkRequest,
  reversalDecisionRequest,
  reversalListQuery,
  reversalRequest,
  savingsReturnDecision,
  savingsReturnListQuery,
  savingsReturnPayment,
  savingsReturnRequest,
  type DeskTab,
} from '@newwin/contracts';
import type { Response } from 'express';
import { z } from 'zod';
import { Ctx, RequirePermission, type RequestContext } from '../../common/access';
import { AuditService } from '../../common/audit.service';
import { notFound } from '../../common/errors';
import { IdempotencyService } from '../../common/idempotency.service';
import { UuidParam, ZodPipe } from '../../common/zod.pipe';
import { CollectionsService } from './collections.service';
import { DeskService } from './desk.service';
import { SavingsService } from './savings.service';
import { OverdueService } from './overdue.service';

/** NWR-<branch code>-YYYY-NNNNNN; branch codes may hold hyphens (BR-01). */
const RECEIPT_NO = /^NWR-[A-Z0-9][A-Z0-9-]{0,19}-\d{4}-\d{6}$/;
const receiptNo = (v: string) => {
  if (!RECEIPT_NO.test(v)) throw notFound();
  return v;
};
const followupListQuery = z.strictObject({ limit: z.coerce.number().int().min(1).max(100).default(50), cursor: z.string().max(200).optional() });

/** §27.22 collections. Agents work on the loans they collect; confirmation is admin-only. */
@Controller('collections')
export class CollectionsController {
  constructor(
    private readonly collections: CollectionsService,
    private readonly desk: DeskService,
    private readonly audit: AuditService,
  ) {}

  /** C-28: the boxes and the number on every tab. */
  @Get('desk')
  @RequirePermission('collection.read')
  async head(@Ctx() ctx: RequestContext, @Query(new ZodPipe(deskQuery)) q: z.infer<typeof deskQuery>) {
    return { data: await this.desk.head(ctx.principal!, q) };
  }

  @Get('desk/:tab')
  @RequirePermission('collection.read')
  deskList(@Ctx() ctx: RequestContext, @Param('tab') tab: string, @Query(new ZodPipe(deskListQuery)) q: z.infer<typeof deskListQuery>) {
    if (!(DESK_TABS as readonly string[]).includes(tab)) throw notFound();
    return this.desk.list(ctx.principal!, tab as DeskTab, q);
  }

  @Get('desk/:tab/export')
  @RequirePermission('collection.read')
  async deskExport(@Ctx() ctx: RequestContext, @Param('tab') tab: string, @Query(new ZodPipe(deskExportQuery)) q: z.infer<typeof deskExportQuery>, @Res() res: Response): Promise<void> {
    if (!(DESK_TABS as readonly string[]).includes(tab)) throw notFound();
    const x = await this.desk.export(ctx.principal!, tab as DeskTab, q);
    await this.audit.write(ctx, { action: 'collection.export', entityType: 'collection', entityId: tab, after: { tab, rows: x.rows } });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${x.name}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(x.file);
  }

  /** How an amount would be split between the loan and savings. Saves nothing. */
  @Get('quote/:loanId')
  @RequirePermission('collection.record')
  async quote(@Ctx() ctx: RequestContext, @Param('loanId', UuidParam) loanId: string, @Query(new ZodPipe(paymentQuoteQuery)) q: z.infer<typeof paymentQuoteQuery>) {
    return { data: await this.collections.quote(ctx.principal!, loanId, q) };
  }

  /** "Did not pay" on a row. */
  @Post('not-paid')
  @RequirePermission('collection.record')
  async notPaid(@Ctx() ctx: RequestContext, @Headers('idempotency-key') key: string | undefined, @Body(new ZodPipe(notPaidRequest)) b: z.infer<typeof notPaidRequest>) {
    return { data: await this.collections.notPaid(ctx, key, b) };
  }

  @Get('due')
  @RequirePermission('collection.read')
  due(@Ctx() ctx: RequestContext, @Query(new ZodPipe(collectionDueQuery)) q: z.infer<typeof collectionDueQuery>) {
    return this.collections.due(ctx.principal!, q);
  }

  @Get('groups/:groupId/sheet')
  @RequirePermission('collection.read')
  async sheet(@Ctx() ctx: RequestContext, @Param('groupId', UuidParam) groupId: string, @Query(new ZodPipe(groupSheetQuery)) q: z.infer<typeof groupSheetQuery>) {
    return { data: await this.collections.sheet(ctx.principal!, groupId, q.date) };
  }

  @Post()
  @RequirePermission('collection.record')
  async record(@Ctx() ctx: RequestContext, @Headers('idempotency-key') key: string | undefined, @Body(new ZodPipe(paymentRequest)) b: z.infer<typeof paymentRequest>) {
    return { data: await this.collections.record(ctx, IdempotencyService.key(key), b) };
  }

  /** 201 when every line saved, 207 when some failed (each line says why). */
  @Post('group')
  @RequirePermission('collection.record')
  async group(@Ctx() ctx: RequestContext, @Res({ passthrough: true }) res: Response, @Body(new ZodPipe(groupCollectionRequest)) b: z.infer<typeof groupCollectionRequest>) {
    const r = await this.collections.recordGroup(ctx, b);
    res.status(r.status);
    return { data: r.data };
  }

  @Get()
  @RequirePermission('collection.read')
  list(@Ctx() ctx: RequestContext, @Query(new ZodPipe(paymentListQuery)) q: z.infer<typeof paymentListQuery>) {
    return this.collections.list(ctx.principal!, q);
  }

  @Get(':id')
  @RequirePermission('collection.read')
  async get(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string) {
    return { data: await this.collections.get(ctx.principal!, id) };
  }

  @Post(':id/confirm')
  @RequirePermission('collection.confirm')
  @HttpCode(200)
  async confirm(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(confirmPaymentRequest)) b: z.infer<typeof confirmPaymentRequest>) {
    return { data: await this.collections.confirm(ctx, id, b) };
  }

  @Post(':id/reversal-requests')
  @RequirePermission('reversal.request')
  async requestReversal(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(reversalRequest)) b: z.infer<typeof reversalRequest>) {
    return { data: await this.collections.requestReversal(ctx, id, b) };
  }
}

@Controller('reversal-requests')
export class ReversalsController {
  constructor(private readonly collections: CollectionsService) {}

  @Get()
  @RequirePermission('collection.read')
  list(@Ctx() ctx: RequestContext, @Query(new ZodPipe(reversalListQuery)) q: z.infer<typeof reversalListQuery>) {
    return this.collections.listReversals(ctx.principal!, q);
  }

  @Post(':id/decide')
  @RequirePermission('reversal.decide')
  @HttpCode(200)
  async decide(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(reversalDecisionRequest)) b: z.infer<typeof reversalDecisionRequest>) {
    return { data: await this.collections.decideReversal(ctx, id, b) };
  }
}

/** §27.23 receipts. */
@Controller('receipts')
export class ReceiptsController {
  constructor(private readonly collections: CollectionsService) {}

  @Get(':receiptNo')
  @RequirePermission('collection.read')
  async get(@Ctx() ctx: RequestContext, @Param('receiptNo') no: string) {
    return { data: await this.collections.receipt(ctx.principal!, receiptNo(no)) };
  }

  // A7: whoever records collections prints the receipts; the others see the receipt on the screen.
  @Post(':receiptNo/print-link')
  @RequirePermission('collection.record')
  @HttpCode(200)
  async printLink(@Ctx() ctx: RequestContext, @Param('receiptNo') no: string, @Body(new ZodPipe(printLinkRequest)) b: z.infer<typeof printLinkRequest>) {
    return { data: await this.collections.printLink(ctx, receiptNo(no), b) };
  }
}

/** §27.24 overdue and follow-ups. */
@Controller()
export class OverdueController {
  constructor(
    private readonly overdue: OverdueService,
    private readonly collections: CollectionsService,
  ) {}

  @Get('overdue')
  @RequirePermission('overdue.read')
  list(@Ctx() ctx: RequestContext, @Query(new ZodPipe(overdueQuery)) q: z.infer<typeof overdueQuery>) {
    return this.overdue.list(ctx.principal!, q);
  }

  @Get('overdue/summary')
  @RequirePermission('overdue.read')
  summary(@Ctx() ctx: RequestContext, @Query(new ZodPipe(overdueSummaryQuery)) q: z.infer<typeof overdueSummaryQuery>) {
    return this.overdue.summary(ctx.principal!, q);
  }

  @Get('loans/:id/followups')
  @RequirePermission('overdue.read')
  followups(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Query(new ZodPipe(followupListQuery)) q: z.infer<typeof followupListQuery>) {
    return this.collections.followups(ctx.principal!, id, q);
  }

  @Post('followups')
  @RequirePermission('followup.write')
  async record(@Ctx() ctx: RequestContext, @Headers('idempotency-key') key: string | undefined, @Body(new ZodPipe(followupRequest)) b: z.infer<typeof followupRequest>) {
    return { data: await this.collections.recordFollowup(ctx, key, b) };
  }
}

/** C-02: savings given back when a loan is closed. */
@Controller('savings')
export class SavingsController {
  constructor(private readonly savings: SavingsService) {}

  @Get('loans/:id')
  @RequirePermission('collection.read')
  async ofLoan(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string) {
    return { data: await this.savings.ofLoan(ctx.principal!, id) };
  }

  @Get('customers/:id')
  @RequirePermission('customer.read')
  async ofCustomer(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string) {
    return { data: await this.savings.ofCustomer(ctx.principal!, id) };
  }

  @Get('returns')
  @RequirePermission('collection.read')
  returns(@Ctx() ctx: RequestContext, @Query(new ZodPipe(savingsReturnListQuery)) q: z.infer<typeof savingsReturnListQuery>) {
    return this.savings.returns(ctx.principal!, q);
  }

  @Post('returns')
  @RequirePermission('disbursement.prepare')
  async request(@Ctx() ctx: RequestContext, @Body(new ZodPipe(savingsReturnRequest)) b: z.infer<typeof savingsReturnRequest>) {
    return { data: await this.savings.request(ctx, b.loan_id) };
  }

  @Post('returns/:id/decide')
  @RequirePermission('disbursement.authorise')
  @HttpCode(200)
  async decide(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(savingsReturnDecision)) b: z.infer<typeof savingsReturnDecision>) {
    return { data: await this.savings.decide(ctx, id, b) };
  }

  @Post('returns/:id/pay')
  @RequirePermission('disbursement.prepare')
  @HttpCode(200)
  async pay(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Headers('idempotency-key') key: string | undefined, @Body(new ZodPipe(savingsReturnPayment)) b: z.infer<typeof savingsReturnPayment>) {
    return { data: await this.savings.pay(ctx, id, key, b) };
  }
}
