import { Inject, Injectable } from '@nestjs/common';
import { PAY_WAYS, type LoanPreview, type tryLoanQuery } from '@newwin/contracts';
import Decimal from 'decimal.js';
import { DATABASE, type Database, type Executor } from '../../db/database';
import { crmLoans, monthlyTotal } from '../loans/obligations';
import type { z } from 'zod';
import { ProductsService } from '../products/products.service';
import { SettingsService } from '../settings/settings.service';
import { repayment, type Repayment, type RepaymentRules } from './repayment';
import { columnOf, type Subject } from './subject';

/** Gathers what is known about a person for the result of C-05. */
@Injectable()
export class RepaymentService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly settings: SettingsService,
    private readonly products: ProductsService,
  ) {}

  /** The result with a loan nobody has asked for yet. Saves nothing. */
  async tryLoan(s: Subject, q: z.infer<typeof tryLoanQuery>): Promise<{ repayment: Repayment; loan: LoanPreview }> {
    const [loan] = await this.products.previewLoans({ product_id: q.product_id, loans: [{ amount: q.amount, times: q.times }] });
    const monthly = new Decimal(loan!.each).mul(PAY_WAYS[loan!.way].periods).div(12).toFixed(2);
    return { repayment: await this.of(s, { monthly }), loan: loan! };
  }

  /** `loan`: the loan being asked for, a month, and its application member, whose own loan is not counted twice. */
  async of(s: Subject, loan: { monthly: string; memberId?: string } | null = null, db: Executor = this.db): Promise<Repayment> {
    const rules = await this.settings.get<RepaymentRules>('repayment_rules', db);
    const col = columnOf(s);
    // One after the other: inside a transaction there is one connection.
    const st = await db.selectFrom('bank_statements').select(['status', 'average_money_in', 'loan_payments_monthly', 'bounced', 'bounced_recent', 'name_match']).where(col, '=', s.id).where('is_current', '=', true).executeTakeFirst();
    const cards = await db.selectFrom('id_cards').select(['name_match', 'dob_match']).where(col, '=', s.id).where('is_current', '=', true).execute();
    const bureau = await db.selectFrom('credit_reports').select(['monthly_obligation', 'late_loan_count']).where(col, '=', s.id).orderBy('pulled_at', 'desc').executeTakeFirst();
    const income = s.kind === 'customer' ? await db.selectFrom('income_assessments').select(['household_monthly_income', 'household_annual_income', 'existing_monthly_obligations']).where('customer_id', '=', s.id).orderBy('assessed_at', 'desc').executeTakeFirst() : undefined;
    const own = s.kind === 'customer' ? (await crmLoans(db, [s.id])).filter((l) => l.application_member_id !== loan?.memberId) : [];
    return repayment(
      {
        statement: st && st.status !== 'unreadable' ? { average_money_in: st.average_money_in!, loan_payments_monthly: st.loan_payments_monthly ?? '0.00', bounced: st.bounced!, bounced_recent: st.bounced_recent ?? 0, name_match: st.name_match, may_be_changed: st.status === 'changed' } : null,
        // Saved before the form asked by the month: the year's figure over twelve.
        household_monthly_income: income ? (income.household_monthly_income ?? new Decimal(income.household_annual_income ?? 0).div(12).toFixed(2)) : null,
        typed_loan_payments: income?.existing_monthly_obligations ?? null,
        bureau_loan_payments: bureau?.monthly_obligation ?? null,
        crm_loan_payments: monthlyTotal(own).toFixed(2),
        late_loans: own.filter((l) => l.days_overdue > 0).map((l) => ({ loan_no: l.loan_no, days: l.days_overdue })),
        bureau_late_loans: bureau?.late_loan_count ?? null,
        id_differs: cards.some((c) => c.name_match === false || c.dob_match === false),
        this_loan: loan?.monthly ?? null,
      },
      rules,
    );
  }
}
