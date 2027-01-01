import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { idCardReadRequest, statementReviewRequest } from '@newwin/contracts';
import { z } from 'zod';
import { Ctx, RequirePermission, type RequestContext } from '../../common/access';
import { todayIst } from '../../common/dates';
import { UuidParam, ZodPipe } from '../../common/zod.pipe';
import { CreditBureauService } from '../credit/credit-bureau.service';
import { IdCardsService } from './id-cards.service';
import { StatementsService } from './statements.service';

const monthQuery = z.strictObject({ month: z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM').optional() });

/** What belongs to neither a walk-in nor a customer alone (C-05). */
@Controller()
export class PeopleController {
  constructor(
    private readonly idCards: IdCardsService,
    private readonly statements: StatementsService,
    private readonly credit: CreditBureauService,
  ) {}

  /** Reads the words on the photo of a card the caller has just uploaded. Free, and saves nothing. */
  @Post('id-cards/read')
  @HttpCode(200)
  @RequirePermission('document.upload')
  async read(@Ctx() ctx: RequestContext, @Body(new ZodPipe(idCardReadRequest)) b: z.infer<typeof idCardReadRequest>) {
    return { data: await this.idCards.read(ctx, b) };
  }

  @Post('bank-statements/:id/review')
  @HttpCode(200)
  @RequirePermission('verification.review')
  async review(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(statementReviewRequest)) b: z.infer<typeof statementReviewRequest>) {
    return { data: await this.statements.review(ctx, id, b.remarks) };
  }

  /** Who ran each paid check, for whom, and what the month costs. */
  @Get('paid-checks')
  @RequirePermission('settings.manage')
  async paidChecks(@Query(new ZodPipe(monthQuery)) q: z.infer<typeof monthQuery>) {
    return { data: await this.credit.month(q.month ?? todayIst().slice(0, 7)) };
  }
}
