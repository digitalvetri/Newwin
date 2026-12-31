import { Body, Controller, Get, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import {
  addressPutRequest,
  bankAccountRequest,
  customerCreateRequest,
  customerListQuery,
  customerPatchRequest,
  guarantorRequest,
  householdPutRequest,
  identifierPutRequest,
  incomeAssessmentRequest,
  nomineeRequest,
  creditPullRequest,
  panCaptureRequest,
} from '@newwin/contracts';
import type { z } from 'zod';
import { Ctx, RequirePermission, type RequestContext } from '../../common/access';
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

  @Post()
  @RequirePermission('customer.write')
  create(@Ctx() ctx: RequestContext, @Body(new ZodPipe(customerCreateRequest)) b: z.infer<typeof customerCreateRequest>) {
    return this.customers.create(ctx, b);
  }

  @Get(':id')
  @RequirePermission('customer.read')
  async get(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string) {
    return { data: await this.customers.get(ctx.principal!, id) };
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

  @Put(':id/household')
  @RequirePermission('customer.write')
  async household(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(householdPutRequest)) b: z.infer<typeof householdPutRequest>) {
    return { data: await this.customers.putHousehold(ctx, id, b) };
  }

  @Post(':id/income-assessments')
  @RequirePermission('customer.write')
  async income(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(incomeAssessmentRequest)) b: z.infer<typeof incomeAssessmentRequest>) {
    return { data: await this.customers.addIncome(ctx, id, b) };
  }

  @Post(':id/nominees')
  @RequirePermission('customer.write')
  async nominee(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(nomineeRequest)) b: z.infer<typeof nomineeRequest>) {
    return { data: await this.customers.addNominee(ctx, id, b) };
  }

  @Post(':id/guarantors')
  @RequirePermission('customer.write')
  async guarantor(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(guarantorRequest)) b: z.infer<typeof guarantorRequest>) {
    return { data: await this.customers.addGuarantor(ctx, id, b) };
  }

  @Post(':id/bank-accounts')
  @RequirePermission('customer.write')
  async bank(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(bankAccountRequest)) b: z.infer<typeof bankAccountRequest>) {
    return { data: await this.customers.addBankAccount(ctx, id, b) };
  }

  @Get(':id/history')
  @RequirePermission('customer.read')
  async history(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string) {
    return { data: await this.customers.history(ctx.principal!, id) };
  }

  @Post(':id/pan-capture')
  @RequirePermission('customer.write')
  async panCapture(@Ctx() ctx: RequestContext, @Param('id', UuidParam) id: string, @Body(new ZodPipe(panCaptureRequest)) b: z.infer<typeof panCaptureRequest>) {
    return { data: await this.customers.capturePan(ctx, id, b) };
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
    return { data: await this.customers.creditOverview(ctx.principal!, id) };
  }
}
