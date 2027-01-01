import { describe, expect, it } from 'vitest';
import { buildSchedule, effectiveAnnualRate, firstDueDate, freezeTerms, type SchedulePolicy } from '../src/index.js';

/** C-14 and C-26: the three ways to pay, New Win's rounding, and due dates one day earlier for a holiday. */
const policy = (periodsPerYear: number): SchedulePolicy => ({
  version: 'DUMMY-LP', annualRatePercent: '12', method: 'flat', periodsPerYear,
  instalmentRounding: { unit: '1', mode: 'down' }, interestRounding: { unit: '0.01', mode: 'down' }, totalInterestRounding: { unit: '1', mode: 'down' },
  holidayRule: 'previous_working_day',
});
const make = (periods: number, weeks: number, principal = '12000.00', givenOn = '2027-01-04', holidays: string[] = []) =>
  buildSchedule({ ...policy(periods), principal, weeks, givenOn, firstDueDate: firstDueDate(givenOn, periods) }, { holidays, weeklyOffDays: [] });
const totals = (s: ReturnType<typeof make>) => s.instalments.map((i) => Number(i.total));
const dates = (s: ReturnType<typeof make>) => s.instalments.map((i) => i.dueDate);

describe('C-14: ₹12,000 at 12% flat', () => {
  it.each([[52, 12, '332.00', 1027, 1035], [26, 6, '332.00', 2055, 2057], [12, 3, '360.00', 4120, 4120]] as const)(
    '%i a year, %i payments: interest %s, total exact', (periods, n, interest, regular, last) => {
      const s = make(periods, n);
      expect(s.totalInterest).toBe(interest);
      expect(totals(s)).toEqual([...Array<number>(n - 1).fill(regular), last]);
      expect(totals(s).reduce((a, b) => a + b, 0)).toBe(12000 + Number(interest));
      expect(Number(s.totalPayable)).toBe(12000 + Number(interest));
    });

  it('₹10,000 for 10 weeks is ten of ₹1,023; ₹15,000 for 20 weeks is 19 of ₹784 and a last ₹796 (C-21)', () => {
    expect(totals(make(52, 10, '10000.00'))).toEqual(Array(10).fill(1023));
    expect(totals(make(52, 20, '15000.00'))).toEqual([...Array(19).fill(784), 796]);
  });

  it('the yearly cost is right for each way: the payments discounted at it give back what was received', () => {
    for (const [periods, n] of [[52, 12], [26, 6], [12, 3]] as const) {
      const s = make(periods, n);
      const e = effectiveAnnualRate(s, { type: 'fixed', amount: '100.00', collection: 'paid_separately' }, periods);
      const r = Number(e.periodRate);
      expect(totals(s).reduce((a, t, k) => a + t / (1 + r) ** (k + 1), 0)).toBeCloseTo(11900, 4);
      expect(Number(e.annualPercent)).toBeCloseTo(r * periods * 100, 1);
    }
  });
});

describe('C-14: due dates', () => {
  it('7 days, 14 days, and the same date each month', () => {
    expect(dates(make(52, 3))).toEqual(['2027-01-11', '2027-01-18', '2027-01-25']);
    expect(dates(make(26, 3))).toEqual(['2027-01-18', '2027-02-01', '2027-02-15']);
    expect(dates(make(12, 3))).toEqual(['2027-02-04', '2027-03-04', '2027-04-04']);
  });

  it('money given on the 31st: a short month uses its last day and the next month goes back to the 31st', () => {
    expect(dates(make(12, 3, '12000.00', '2027-01-31'))).toEqual(['2027-02-28', '2027-03-31', '2027-04-30']);
    expect(dates(make(12, 1, '12000.00', '2028-01-31'))).toEqual(['2028-02-29']);
  });

  it('C-26 term 4: a due date on a holiday is one day earlier, and one more when that is a holiday too; the rest do not move', () => {
    expect(dates(make(52, 3, '12000.00', '2027-01-04', ['2027-01-18', '2027-01-17']))).toEqual(['2027-01-11', '2027-01-16', '2027-01-25']);
    expect(dates(make(12, 2, '12000.00', '2027-01-04', ['2027-02-04']))).toEqual(['2027-02-03', '2027-03-04']);
  });

  it('a first due date that does not follow from the payout day is refused', () => {
    expect(() => buildSchedule({ ...policy(12), principal: '12000.00', weeks: 3, givenOn: '2027-01-04', firstDueDate: '2027-01-11' }, { holidays: [], weeklyOffDays: [] })).toThrow(/firstDueDate|follow/);
  });
});

describe('terms keep the day the money was given', () => {
  it('freezes it beside the first due date', () => {
    const terms = freezeTerms(policy(12), { principal: '12000.00', weeks: 3, givenOn: '2026-11-30', firstDueDate: '2026-12-30' });
    expect(terms).toMatchObject({ givenOn: '2026-11-30', firstDueDate: '2026-12-30' });
  });
});
