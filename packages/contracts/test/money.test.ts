/** F-05: every amount box and every amount field reads what people type, and never guesses. */
import { describe, expect, it } from 'vitest';
import { addMoney, paymentRequest, expenseCreateRequest, familyIncomeRequest, isMoneyAboveZero, moneyString, parseMoney, typedMoney } from '../src/index';

describe('F-05: typed amounts', () => {
  it.each([
    ['9000', '9000.00'], ['9,000', '9000.00'], ['9000.00', '9000.00'], ['9,000.00', '9000.00'], ['9000.5', '9000.50'],
    ['1,00,000', '100000.00'], ['100,000', '100000.00'], ['12,34,567.89', '1234567.89'], ['₹ 1,023', '1023.00'], [' 500 ', '500.00'],
    ['0', '0.00'], ['007', '7.00'], ['999999999999.99', '999999999999.99'],
  ])('%s is %s', (typed, want) => {
    expect(parseMoney(typed)).toBe(want);
    expect(moneyString.parse(typed)).toBe(want);
    expect(typedMoney(typed)).toBe(want);
  });

  it.each(['', '-5', '9,00', '1,0,000', ',500', '500,', '9000.123', '9.000,00', '1e3', 'abc', '10 20', '1000000000000', 'NaN'])('"%s" is refused, not guessed', (typed) => {
    expect(parseMoney(typed)).toBeNull();
    expect(moneyString.safeParse(typed).success).toBe(false);
    // What the server is sent is what was typed, so its message is about that.
    expect(typedMoney(typed)).toBe(typed.trim());
  });

  it('adds without floating point', () => {
    expect(addMoney(['0.10', '0.20'])).toBe('0.30');
    expect(addMoney(['999999999.99', '0.01', '1,023'])).toBe('1000001023.00');
    expect(addMoney([])).toBe('0.00');
    expect(isMoneyAboveZero('0.01')).toBe(true);
    expect(isMoneyAboveZero('0')).toBe(false);
    expect(isMoneyAboveZero('x')).toBe(false);
  });

  it('the forms accept all three spellings', () => {
    const id = '00000000-0000-4000-8000-000000000000';
    for (const amount of ['9000', '9,000', '9000.00']) {
      expect(paymentRequest.parse({ client_uuid: id, loan_id: id, amount, payment_mode: 'cash', collected_at: '2026-12-31T10:00:00+05:30' }).amount).toBe('9000.00');
      expect(expenseCreateRequest.parse({ branch_id: id, category_id: id, expense_date: '2026-12-31', amount }).amount).toBe('9000.00');
      const family = familyIncomeRequest.parse({ area_type: 'urban', family: [], customer_monthly_income: amount, household_monthly_income: amount, has_existing_loans: true, existing_loans: [{ lender: 'DUMMY', loan_amount: amount, instalment: amount }] });
      expect([family.customer_monthly_income, family.household_monthly_income, family.existing_loans[0]!.loan_amount, family.existing_loans[0]!.instalment]).toEqual(['9000.00', '9000.00', '9000.00', '9000.00']);
    }
    expect(expenseCreateRequest.safeParse({ branch_id: id, category_id: id, expense_date: '2026-12-31', amount: '0' }).success).toBe(false);
  });
});
