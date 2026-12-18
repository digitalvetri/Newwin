import type { LoanTerms, SchedulePolicy, WorkingCalendar } from '../src/index.js';

/**
 * DUMMY ASSUMPTIONS, not company policy (§18.4): 12% a year, 52 periods a year, instalments to the
 * nearest ₹1, interest to the nearest paisa, no fees, first due 11-01-2027.
 */
export const DUMMY_POLICY: SchedulePolicy = {
  version: 'DUMMY-§18.4',
  annualRatePercent: '12',
  method: 'flat',
  periodsPerYear: 52,
  instalmentRounding: { unit: '1', mode: 'half_up' },
  interestRounding: { unit: '0.01', mode: 'half_up' },
  holidayRule: 'no_shift',
};

export const NO_HOLIDAYS: WorkingCalendar = { holidays: [], weeklyOffDays: [] };

export function dummyTerms(overrides: Partial<LoanTerms> = {}): LoanTerms {
  return { ...DUMMY_POLICY, principal: '10000.00', weeks: 10, firstDueDate: '2027-01-11', ...overrides };
}

export const INTEREST_FIRST = ['penalty', 'fee', 'interest', 'principal'] as const;
