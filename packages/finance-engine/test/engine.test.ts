import { describe, expect, it } from 'vitest';
import {
  buildSchedule,
  closureQuote,
  effectiveAnnualRate,
  FinanceEngineError,
  freezeTerms,
  groupSchedules,
  loanState,
  type LoanTerms,
  type Payment,
  type WorkingCalendar,
} from '../src/index.js';
import { DUMMY_POLICY, dummyTerms, INTEREST_FIRST, NO_HOLIDAYS } from './fixtures.js';

function codeOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof FinanceEngineError) return `${error.code} ${error.field}`;
    throw error;
  }
  throw new Error('expected a FinanceEngineError');
}

const flat10 = () => buildSchedule(dummyTerms(), NO_HOLIDAYS);
const stateOf = (payments: Payment[], asOf: string, excessPolicy: 'not_set' | 'hold_as_advance' | 'pay_next_instalments', schedule = flat10()) =>
  loanState({ schedule, payments, asOf, allocationOrder: INTEREST_FIRST, excessPolicy });

describe('inputs: every value is required and checked', () => {
  const broken = (overrides: Record<string, unknown>) => () =>
    buildSchedule({ ...dummyTerms(), ...overrides } as unknown as LoanTerms, NO_HOLIDAYS);

  it.each([
    [{ principal: undefined }, 'missing_value principal'],
    [{ principal: null }, 'missing_value principal'],
    [{ principal: 10000 }, 'invalid_input principal'],
    [{ principal: '10000.001' }, 'invalid_input principal'],
    [{ principal: '0.00' }, 'invalid_input principal'],
    [{ annualRatePercent: undefined }, 'missing_value annualRatePercent'],
    [{ annualRatePercent: '-1' }, 'invalid_input annualRatePercent'],
    [{ method: 'balloon' }, 'invalid_input method'],
    [{ weeks: 0 }, 'invalid_input weeks'],
    [{ weeks: 2.5 }, 'invalid_input weeks'],
    [{ weeks: '10' }, 'invalid_input weeks'],
    [{ weeks: 521 }, 'invalid_input weeks'],
    [{ periodsPerYear: undefined }, 'missing_value periodsPerYear'],
    [{ firstDueDate: '11-01-2027' }, 'invalid_input firstDueDate'],
    [{ firstDueDate: '2027-02-30' }, 'invalid_input firstDueDate'],
    [{ firstDueDate: 20270111 }, 'invalid_input firstDueDate'],
    [{ instalmentRounding: undefined }, 'missing_value instalmentRounding'],
    [{ instalmentRounding: { unit: '0', mode: 'half_up' } }, 'invalid_input instalmentRounding.unit'],
    [{ interestRounding: { unit: '0.01', mode: 'bankers' } }, 'invalid_input interestRounding.mode'],
    [{ holidayRule: undefined }, 'missing_value holidayRule'],
  ])('%j is refused as %s', (overrides, expected) => {
    expect(codeOf(broken(overrides))).toBe(expected);
  });

  it('refuses a missing terms object and a missing calendar', () => {
    expect(codeOf(() => buildSchedule(undefined as unknown as LoanTerms, NO_HOLIDAYS))).toBe('missing_value terms');
    expect(codeOf(() => buildSchedule(dummyTerms(), undefined as unknown as WorkingCalendar))).toBe('missing_value calendar');
  });

  it('refuses a bad calendar', () => {
    expect(codeOf(() => buildSchedule(dummyTerms(), { holidays: ['2027-13-01'], weeklyOffDays: [] }))).toBe('invalid_input calendar.holidays[0]');
    expect(codeOf(() => buildSchedule(dummyTerms(), { holidays: [], weeklyOffDays: [7] }))).toBe('invalid_input calendar.weeklyOffDays[0]');
    expect(codeOf(() => buildSchedule(dummyTerms(), { holidays: [], weeklyOffDays: [0, 1, 2, 3, 4, 5, 6] }))).toBe(
      'calendar_unusable calendar.weeklyOffDays',
    );
    expect(codeOf(() => buildSchedule(dummyTerms(), { holidays: undefined, weeklyOffDays: [] } as unknown as WorkingCalendar))).toBe(
      'missing_value calendar.holidays',
    );
  });

  it('gives up with calendar_unusable when a year of holidays leaves nowhere to move', () => {
    const start = Date.UTC(2027, 0, 11);
    const year = Array.from({ length: 400 }, (_, k) => new Date(start + k * 86_400_000).toISOString().slice(0, 10));
    expect(codeOf(() => buildSchedule(dummyTerms({ holidayRule: 'next_working_day' }), { holidays: year, weeklyOffDays: [] }))).toBe(
      'calendar_unusable calendar.holidays',
    );
  });
});

describe('rounding', () => {
  const regular = (mode: 'half_up' | 'half_even' | 'up' | 'down', unit = '1', principal = '10000.00') =>
    buildSchedule(dummyTerms({ principal, instalmentRounding: { unit, mode } }), NO_HOLIDAYS).regularInstalment;

  it('applies each mode to the instalment', () => {
    // 10,230.77 / 10 = 1,023.077
    expect([regular('half_up'), regular('half_even'), regular('up'), regular('down')]).toEqual(['1023.00', '1023.00', '1024.00', '1023.00']);
    // ₹5 unit: 1,023.077 / 5 = 204.6 -> 205 x 5
    expect(regular('half_up', '5')).toBe('1025.00');
  });

  it('half_even and half_up differ on an exact half', () => {
    // Zero interest, ₹10,005 over 2 weeks: 5,002.5 per week to the nearest ₹1.
    const terms = (mode: 'half_up' | 'half_even') =>
      dummyTerms({ principal: '10005.00', weeks: 2, annualRatePercent: '0', instalmentRounding: { unit: '1', mode } });
    expect(buildSchedule(terms('half_up'), NO_HOLIDAYS).regularInstalment).toBe('5003.00');
    expect(buildSchedule(terms('half_even'), NO_HOLIDAYS).regularInstalment).toBe('5002.00');
  });

  it('keeps an exact half paisa of reducing interest exact (found by the property test)', () => {
    // 10,835.50 x 12% / 52 = 25.005 exactly, although 12% / 52 itself never ends.
    const s = buildSchedule(dummyTerms({ method: 'reducing', principal: '10835.50' }), NO_HOLIDAYS);
    expect(s.instalments[0]!.interest).toBe('25.01');
  });

  it('refuses a rounding unit that would make a part negative', () => {
    // ₹1,000 over 104 weeks: 9.62 a week rounds to ₹10, and 103 x 10 is more than the loan.
    for (const method of ['flat', 'reducing'] as const) {
      expect(codeOf(() => buildSchedule(dummyTerms({ method, principal: '1000.00', weeks: 104, annualRatePercent: '0' }), NO_HOLIDAYS))).toBe(
        'rounding_unfit instalmentRounding',
      );
    }
  });
});

describe('effective annual rate', () => {
  it('is 12.00% for a reducing loan and labels the method unconfirmed', () => {
    const r = effectiveAnnualRate(buildSchedule(dummyTerms({ method: 'reducing' }), NO_HOLIDAYS), { type: 'none' }, 52);
    expect(r).toMatchObject({ annualPercent: '12.00', amountReceived: '10000.00', method: 'periodic_irr', methodConfirmed: false });
  });

  it('treats a percentage fee paid separately like a deducted one', () => {
    const fee = { type: 'percentage', percent: '1', rounding: { unit: '1', mode: 'half_up' } } as const;
    const separate = effectiveAnnualRate(flat10(), { ...fee, collection: 'paid_separately' }, 52);
    const fixed = effectiveAnnualRate(flat10(), { type: 'fixed', amount: '100.00', collection: 'deducted' }, 52);
    expect(separate.amountReceived).toBe('9900.00');
    expect(separate.annualPercent).toBe(fixed.annualPercent);
  });

  it('copes with a very high rate', () => {
    const r = effectiveAnnualRate(flat10(), { type: 'fixed', amount: '9999.00', collection: 'deducted' }, 52);
    expect(Number(r.annualPercent)).toBeGreaterThan(5200);
  });

  it('refuses a bad fee or period count', () => {
    expect(codeOf(() => effectiveAnnualRate(flat10(), { type: 'fixed', amount: '10000.00', collection: 'deducted' }, 52))).toBe(
      'invalid_input fee (fixed)',
    );
    expect(codeOf(() => effectiveAnnualRate(flat10(), { type: 'fixed', amount: '100.00' } as never, 52))).toBe('missing_value fee.collection');
    expect(codeOf(() => effectiveAnnualRate(flat10(), { type: 'waived' } as never, 52))).toBe('invalid_input fee.type');
    expect(codeOf(() => effectiveAnnualRate(flat10(), undefined as never, 52))).toBe('missing_value fee');
    expect(codeOf(() => effectiveAnnualRate(flat10(), { type: 'none' }, 0))).toBe('invalid_input periodsPerYear');
    expect(codeOf(() => effectiveAnnualRate(undefined as never, { type: 'none' }, 52))).toBe('missing_value schedule');
  });
});

describe('payments, status and overdue', () => {
  it('works out every status', () => {
    const s = stateOf([{ date: '2027-01-11', amount: '1023.00' }, { date: '2027-01-25', amount: '1500.00' }], '2027-01-25', 'pay_next_instalments');
    // Week 1 paid; week 2 (18-01) unpaid until the 25-01 payment clears it; week 3 is due today and
    // takes what is left; week 4 is still upcoming.
    expect(s.instalments.slice(0, 4).map((i) => i.status)).toEqual(['paid', 'paid', 'due_today', 'upcoming']);
    const overdue = stateOf([{ date: '2027-01-11', amount: '500.00' }], '2027-01-18', 'not_set');
    expect(overdue.instalments.slice(0, 3).map((i) => i.status)).toEqual(['overdue', 'due_today', 'upcoming']);
    expect(overdue.daysOverdue).toBe(7);
    const ahead = stateOf([{ date: '2027-01-11', amount: '1100.00' }], '2027-01-12', 'pay_next_instalments');
    expect(ahead.instalments[1]!.status).toBe('partially_paid');
    expect(ahead.allocations[0]).toMatchObject({ interest: '46.16', principal: '1053.84', advance: '0.00' });
  });

  it('leaves out payments dated after asOf and sorts the rest by date', () => {
    const s = stateOf([{ date: '2027-01-18', amount: '1023.00' }, { date: '2027-01-11', amount: '1023.00' }, { date: '2027-02-01', amount: '1.00' }], '2027-01-18', 'not_set');
    expect(s.allocations.map((a) => a.date)).toEqual(['2027-01-11', '2027-01-18']);
    expect(s.overdueAmount).toBe('0.00');
  });

  it('holds an excess as advance, and refuses more than the whole loan', () => {
    const s = stateOf([{ date: '2027-01-11', amount: '1500.00' }], '2027-01-11', 'hold_as_advance');
    expect(s.advance).toBe('477.00');
    expect(s.instalments[1]!.status).toBe('upcoming');
    expect(codeOf(() => stateOf([{ date: '2027-01-11', amount: '20000.00' }], '2027-01-11', 'hold_as_advance'))).toBe(
      'excess_payment_refused payments',
    );
    expect(codeOf(() => stateOf([{ date: '2027-01-11', amount: '20000.00' }], '2027-01-11', 'pay_next_instalments'))).toBe(
      'excess_payment_refused payments',
    );
  });

  it('pays principal before interest when the policy says so', () => {
    const s = loanState({
      schedule: flat10(),
      payments: [{ date: '2027-01-11', amount: '1000.00' }],
      asOf: '2027-01-11',
      allocationOrder: ['principal', 'interest', 'fee', 'penalty'],
      excessPolicy: 'not_set',
    });
    expect(s.allocations[0]).toMatchObject({ principal: '999.92', interest: '0.08', penalty: '0.00', fee: '0.00' });
  });

  it('refuses a bad allocation order or policy', () => {
    const base = { schedule: flat10(), payments: [], asOf: '2027-01-11', excessPolicy: 'not_set' as const };
    expect(codeOf(() => loanState({ ...base, allocationOrder: ['interest', 'principal'] }))).toBe('invalid_input allocationOrder');
    expect(codeOf(() => loanState({ ...base, allocationOrder: ['interest', 'interest', 'fee', 'penalty'] }))).toBe('invalid_input allocationOrder');
    expect(codeOf(() => loanState({ ...base, allocationOrder: ['interest', 'tax', 'fee', 'penalty'] as never }))).toBe(
      'invalid_input allocationOrder[1]',
    );
    expect(codeOf(() => loanState({ ...base, allocationOrder: INTEREST_FIRST, excessPolicy: undefined as never }))).toBe('missing_value excessPolicy');
    expect(codeOf(() => loanState({ ...base, allocationOrder: INTEREST_FIRST, payments: [{ date: '2027-01-11', amount: '0.00' }] }))).toBe(
      'invalid_input payments[0].amount',
    );
    expect(codeOf(() => loanState({ ...base, allocationOrder: INTEREST_FIRST, schedule: undefined as never }))).toBe('missing_value schedule');
    expect(codeOf(() => loanState(undefined as never))).toBe('missing_value input');
  });
});

describe('closure quote', () => {
  it('owes a refund when the advance is more than closure needs', () => {
    // Everything but the last week's interest paid ahead, closing with future interest dropped.
    const s = stateOf([{ date: '2027-01-11', amount: '10230.00' }], '2027-01-11', 'hold_as_advance');
    const q = closureQuote(s, 'drop');
    expect(q).toMatchObject({ principalLeft: '9000.08', interestDue: '0.00', futureInterest: '207.69', advanceCredit: '9207.00', total: '0.00', refundDue: '206.92' });
    expect(closureQuote(s, 'charge_in_full')).toMatchObject({ total: '0.77', refundDue: '0.00' });
  });

  it('refuses a bad policy', () => {
    expect(codeOf(() => closureQuote(stateOf([], '2027-01-11', 'not_set'), 'waive' as never))).toBe('invalid_input futureInterestPolicy');
    expect(codeOf(() => closureQuote(undefined as never, 'drop'))).toBe('missing_value state');
  });
});

describe('group and frozen terms', () => {
  it('refuses an empty group or a repeated member', () => {
    expect(codeOf(() => groupSchedules([], NO_HOLIDAYS))).toBe('invalid_input members');
    const m = { memberId: 'DUMMY-M1', terms: dummyTerms() };
    expect(codeOf(() => groupSchedules([m, m], NO_HOLIDAYS))).toBe('invalid_input members');
    expect(codeOf(() => groupSchedules([{ terms: dummyTerms() } as never], NO_HOLIDAYS))).toBe('missing_value members[0].memberId');
    expect(codeOf(() => groupSchedules(undefined as never, NO_HOLIDAYS))).toBe('missing_value members');
  });

  it('refuses to freeze terms without a policy version or loan facts', () => {
    const loan = { principal: '10000.00', weeks: 10, firstDueDate: '2027-01-11' };
    expect(codeOf(() => freezeTerms({ ...DUMMY_POLICY, version: undefined } as never, loan))).toBe('missing_value version');
    expect(codeOf(() => freezeTerms(undefined as never, loan))).toBe('missing_value policy');
    expect(codeOf(() => freezeTerms(DUMMY_POLICY, undefined as never))).toBe('missing_value loan');
    expect(codeOf(() => freezeTerms({ ...DUMMY_POLICY, interestRounding: undefined } as never, loan))).toBe('missing_value interestRounding');
    expect(codeOf(() => freezeTerms(DUMMY_POLICY, { ...loan, weeks: 0 }))).toBe('invalid_input weeks');
  });
});

describe('whole-rupee total interest (New Win, F-08): worked out by hand', () => {
  const RUPEE_DOWN = { unit: '1', mode: 'down' } as const;
  const whole = (o: Partial<LoanTerms> = {}) => buildSchedule(dummyTerms({ totalInterestRounding: RUPEE_DOWN, ...o }), NO_HOLIDAYS);

  it('₹10,000, 10 weeks, 12% flat: ₹230.77 becomes ₹230, ten instalments of ₹1,023.00', () => {
    const s = whole();
    expect([s.totalInterest, s.totalPayable]).toEqual(['230.00', '10230.00']);
    expect(s.instalments.map((i) => `${i.principal}+${i.interest}=${i.total}`)).toEqual(Array(10).fill('1000.00+23.00=1023.00'));
  });

  it('₹15,000, 12 weeks: ₹415.38 becomes ₹415; the last week takes the remainder, in whole rupees', () => {
    // 15415 / 12 = 1284.58, rounded to 1285; 11 x 1285 = 14135; 15415 - 14135 = 1280.
    // 415 / 12 = 34.583, shared as 34.58; 415 - 11 x 34.58 = 34.62.
    const s = whole({ principal: '15000.00', weeks: 12 });
    expect(s.totalInterest).toBe('415.00');
    expect(s.instalments.map((i) => i.total)).toEqual([...Array(11).fill('1285.00'), '1280.00']);
    expect([s.instalments[0]!.interest, s.instalments[11]!.interest]).toEqual(['34.58', '34.62']);
  });

  it('every size and length gives whole rupees, exact totals and never more than the agreed interest', () => {
    for (const principal of ['5000.00', '9999.00', '10000.00', '25000.00', '50000.00']) {
      for (let weeks = 1; weeks <= 104; weeks++) {
        const s = whole({ principal, weeks });
        const p = BigInt(principal.slice(0, -3));
        // floor(P x 12 x weeks / 5200), in whole numbers only.
        const interest = (p * 12n * BigInt(weeks)) / 5200n;
        expect(s.totalInterest).toBe(`${interest}.00`);
        expect(s.instalments.every((i) => i.total.endsWith('.00'))).toBe(true);
        expect(s.instalments.reduce((t, i) => t + BigInt(i.total.slice(0, -3)), 0n)).toBe(p + interest);
        expect(s.instalments.at(-1)!.principalLeft).toBe('0.00');
      }
    }
  });

  it('is refused where it cannot give whole rupees', () => {
    // 1000 + 119 interest over 52 weeks is 21.5, rounded to 22; 51 x 22 = 1122 is already more than 1119.
    expect(codeOf(() => whole({ principal: '1000.00', weeks: 52 }))).toBe('rounding_unfit instalmentRounding');
    expect(codeOf(() => whole({ principal: '10000.50' }))).toBe('invalid_input principal');
    expect(codeOf(() => whole({ instalmentRounding: { unit: '0.50', mode: 'half_up' } }))).toBe('invalid_input instalmentRounding.unit');
    expect(codeOf(() => whole({ method: 'reducing' }))).toBe('invalid_input totalInterestRounding');
    expect(codeOf(() => whole({ totalInterestRounding: { unit: '0', mode: 'down' } }))).toBe('invalid_input totalInterestRounding.unit');
  });

  it('is frozen with the other terms, and terms without it are unchanged', () => {
    const loan = { principal: '10000.00', weeks: 10, firstDueDate: '2027-01-11' };
    expect(freezeTerms({ ...DUMMY_POLICY, totalInterestRounding: RUPEE_DOWN }, loan).totalInterestRounding).toEqual(RUPEE_DOWN);
    expect('totalInterestRounding' in freezeTerms(DUMMY_POLICY, loan)).toBe(false);
    expect(flat10().totalInterest).toBe('230.77');
  });
});
