import { Body, Controller, Get, HttpCode, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import {
  aadhaarAddressRequest,
  addressPutRequest,
  branchMoveRequest,
  coBorrowerRequest,
  creditPullRequest,
  customerListQuery,
  customerMapQuery,
  customerPatchRequest,
  familyIncomeRequest,
  housePinRequest,
  idCardRequest,
  identifierPutRequest,
  tryLoanQuery,
} from '@newwin/contracts';
import type { z } from 'zod';
import { Ctx, RequirePermission, type AppRequest, type RequestContext } from '../../common/access';
import { documentPassword } from '../../common/document-password';
import { UuidParam, ZodPipe } from '../../common/zod.pipe';
import { CustomersService } from './customers.service';

/** §27.9 Customers. Merge and reveal are later slices (docs/later.md). */
@Controller('customers')
export class CustomersController {
  constructor(private readonly customers: CustomersService) {}

  @Get()
  @RequirePermission('customer.read')
  list(@Ctx() ctx: RequestContext, @Query(new ZodPipe(customerListQuery)) q: z.infer<typeof customerListQuery>) {
    return this.customers.list(ctx.principal!, q);
  }

  /** Pins of the customers in scope (C-08). Before ':id', which would take the word for an ID. */
  @Get('map')
  @RequirePermission('customer.read')
  async map(@Ctx() ctx: RequestContext, @Query(new ZodPipe(customerMapQuery)) q: z.infer<typeof customerMapQuery>) {
    return { data: await this.customers.map(ctx, q) };
  }

  /** Can they repay this loan (C-05)? Nothing is saved. */
  @Get(':id/try-loan')
  @RequirePermission('verification.read')
  async tryLoan(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Query(new ZodPipe(tryLoanQuery)) q: z.infer<typeof tryLoanQuery>) {
    return { data: await this.customers.tryLoan(ctx, id, q) };
  }

  @Get(':id')
  @RequirePermission('customer.read')
  async get(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string) {
    return { data: await this.customers.get(ctx, id) };
  }

  @Patch(':id')
  @RequirePermission('customer.write')
  async patch(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(customerPatchRequest)) b: z.infer<typeof customerPatchRequest>) {
    return { data: await this.customers.patch(ctx, id, b) };
  }

  @Put(':id/address')
  @RequirePermission('customer.write')
  address(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(addressPutRequest)) b: z.infer<typeof addressPutRequest>) {
    return this.customers.putAddress(ctx, id, b);
  }

  @Put(':id/identifiers')
  @RequirePermission('customer.write')
  identifiers(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(identifierPutRequest)) b: z.infer<typeof identifierPutRequest>) {
    return this.customers.putIdentifier(ctx, id, b);
  }

  @Put(':id/aadhaar-address')
  @RequirePermission('customer.write')
  async aadhaarAddress(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(aadhaarAddressRequest)) b: z.infer<typeof aadhaarAddressRequest>) {
    return { data: await this.customers.putAadhaarAddress(ctx, id, b) };
  }

  @Post(':id/house-pin')
  @RequirePermission('customer.write')
  async housePin(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(housePinRequest)) b: z.infer<typeof housePinRequest>) {
    return { data: await this.customers.pinHouse(ctx, id, b) };
  }

  @Post(':id/nothing-changed')
  @RequirePermission('customer.write')
  async nothingChanged(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string) {
    return { data: await this.customers.nothingChanged(ctx, id) };
  }

  @Post(':id/branch')
  @RequirePermission('customer.branch')
  async branch(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(branchMoveRequest)) b: z.infer<typeof branchMoveRequest>) {
    return { data: await this.customers.moveBranch(ctx, id, b) };
  }

  @Put(':id/family-income')
  @RequirePermission('customer.write')
  familyIncome(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(familyIncomeRequest)) b: z.infer<typeof familyIncomeRequest>) {
    return this.customers.putFamily(ctx, id, b);
  }

  @Put(':id/co-borrower')
  @RequirePermission('customer.write')
  async coBorrower(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(coBorrowerRequest)) b: z.infer<typeof coBorrowerRequest>) {
    return { data: await this.customers.putCoBorrower(ctx, id, b) };
  }

  @Put(':id/id-card')
  @RequirePermission('customer.write')
  async idCard(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(idCardRequest)) b: z.infer<typeof idCardRequest>) {
    return { data: await this.customers.putIdCard(ctx, id, b) };
  }

  /** Raw PDF body; the password in X-Document-Password. */
  @Post(':id/bank-statement')
  @RequirePermission('customer.write')
  async statement(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Req() req: AppRequest) {
    return { data: await this.customers.addStatement(ctx, id, req.body, documentPassword(req)) };
  }

  @Get(':id/history')
  @RequirePermission('customer.read')
  async history(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string) {
    return { data: await this.customers.history(ctx.principal!, id) };
  }

  @Post(':id/credit-report/pull')
  @RequirePermission('verification.paid')
  @HttpCode(200)
  async pullCreditReport(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(creditPullRequest)) b: z.infer<typeof creditPullRequest>) {
    return { data: await this.customers.pullCreditReport(ctx, id, b) };
  }

  @Get(':id/credit-report')
  @RequirePermission('customer.read')
  async latestCreditReport(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string) {
    return { data: await this.customers.creditOverview(ctx, id) };
  }
}
