/**
 * §33.2 financial test cases T-01 to T-12 and T-16 to T-18, as data. The vitest suite asserts them
 * and `pnpm cases` prints them, so the printed table and the test run are the same computation.
 */
import {
  buildSchedule,
  closureQuote,
  effectiveAnnualRate,
  FinanceEngineError,
  freezeTerms,
  groupSchedules,
  loanState,
  type Payment,
  type SchedulePolicy,
} from '../src/index.js';
import { DUMMY_POLICY, dummyTerms, INTEREST_FIRST, NO_HOLIDAYS } from './fixtures.js';
import { checkRandomLoans } from './property.js';

export interface CaseRow {
  readonly check: string;
  readonly expected: string;
  readonly actual: string;
}

export interface FinanceCase {
  readonly id: string;
  readonly title: string;
  run(): CaseRow[];
}

const flat = (weeks: number, extra = {}) => buildSchedule(dummyTerms({ method: 'flat', weeks, ...extra }), NO_HOLIDAYS);
const reducing = (weeks: number, extra = {}) => buildSchedule(dummyTerms({ method: 'reducing', weeks, ...extra }), NO_HOLIDAYS);

function shape(weeks: number, build: (w: number) => ReturnType<typeof flat>, interest: string, regular: string, last: string): CaseRow[] {
  const s = build(weeks);
  const regulars = s.instalments.slice(0, -1);
  return [
    { check: 'total interest', expected: interest, actual: s.totalInterest },
    {
      check: `instalments 1 to ${weeks - 1}`,
      expected: `${weeks - 1} of ${regular}`,
      actual: regulars.every((i) => i.total === regulars[0]!.total) ? `${regulars.length} of ${regulars[0]!.total}` : 'not equal',
    },
    { check: `instalment ${weeks}`, expected: last, actual: s.instalments.at(-1)!.total },
  ];
}

/** Example 4: weeks 1 and 2 paid on time; week 3 ₹600; week 4 nothing; week 5 ₹2,469. */
export const EXAMPLE_4_PAYMENTS: Payment[] = [
  { date: '2027-01-11', amount: '1023.00' },
  { date: '2027-01-18', amount: '1023.00' },
  { date: '2027-01-25', amount: '600.00' },
  { date: '2027-02-08', amount: '2469.00' },
];

const state = (asOf: string, payments: Payment[], excessPolicy: 'not_set' | 'hold_as_advance' | 'pay_next_instalments' = 'not_set') =>
  loanState({ schedule: flat(10), payments, asOf, allocationOrder: INTEREST_FIRST, excessPolicy });

function refusal(run: () => unknown): string {
  try {
    run();
    return 'accepted';
  } catch (error) {
    return error instanceof FinanceEngineError ? `refused: ${error.code}` : `crashed: ${String(error)}`;
  }
}

const shiftedDates = (holidays: string[], rule: 'no_shift' | 'next_working_day' | 'previous_working_day', weeks = 3) =>
  buildSchedule(dummyTerms({ weeks, holidayRule: rule }), { holidays, weeklyOffDays: [0] })
    .instalments.map((i) => i.dueDate)
    .join(', ');

export const CASES: FinanceCase[] = [
  { id: 'T-01', title: 'Flat, 10,000, 12%, 10 weeks, ₹1 rounding', run: () => shape(10, flat, '230.77', '1023.00', '1023.77') },
  { id: 'T-02', title: 'Flat, 10,000, 12%, 50 weeks', run: () => shape(50, flat, '1153.85', '223.00', '226.85') },
  { id: 'T-03', title: 'Reducing, 10,000, 12%, 10 weeks', run: () => shape(10, reducing, '127.33', '1013.00', '1010.33') },
  { id: 'T-04', title: 'Reducing, 10,000, 12%, 50 weeks', run: () => shape(50, reducing, '599.52', '212.00', '211.52') },
  {
    id: 'T-05',
    title: 'Effective rate of T-01',
    run: () => [
      { check: 'no fee', expected: '21.68', actual: effectiveAnnualRate(flat(10), { type: 'none' }, 52).annualPercent },
      {
        check: '₹100 fee deducted',
        expected: '31.30',
        actual: effectiveAnnualRate(flat(10), { type: 'fixed', amount: '100.00', collection: 'deducted' }, 52).annualPercent,
      },
    ],
  },
  {
    id: 'T-06',
    title: 'Zero interest',
    run: () => [
      { check: 'flat, 3 weeks: interest', expected: '0.00', actual: flat(3, { annualRatePercent: '0' }).totalInterest },
      {
        check: 'flat, 3 weeks: instalments',
        expected: '3333.00, 3333.00, 3334.00',
        actual: flat(3, { annualRatePercent: '0' }).instalments.map((i) => i.total).join(', '),
      },
      {
        check: 'reducing, 3 weeks: instalments',
        expected: '3333.00, 3333.00, 3334.00',
        actual: reducing(3, { annualRatePercent: '0' }).instalments.map((i) => i.total).join(', '),
      },
    ],
  },
  {
    id: 'T-07',
    title: 'One instalment',
    run: () => [
      { check: 'flat: the one instalment', expected: '10023.08', actual: flat(1).instalments.map((i) => i.total).join(', ') },
      { check: 'reducing: the one instalment', expected: '10023.08', actual: reducing(1).instalments.map((i) => i.total).join(', ') },
    ],
  },
  {
    id: 'T-08',
    title: '10,000 random loans (property test)',
    run: () => {
      const r = checkRandomLoans(10_000);
      return [
        { check: 'loans checked', expected: '10000', actual: String(r.checked) },
        {
          check: `accounted for: ${r.schedules} schedules built, ${r.refusedAsUnfit} refused as rounding_unfit (each confirmed by the oracle)`,
          expected: '10000',
          actual: String(r.schedules + r.refusedAsUnfit),
        },
        { check: 'principal parts add up to the loan', expected: '0 failures', actual: `${r.principalFailures} failures` },
        { check: 'interest parts add up to total interest', expected: '0 failures', actual: `${r.interestFailures} failures` },
        { check: 'no negative part', expected: '0 failures', actual: `${r.negativeFailures} failures` },
        { check: 'engine matches an independent reading of §18.3', expected: '0 mismatches', actual: `${r.oracleMismatches} mismatches` },
      ];
    },
  },
  {
    id: 'T-09',
    title: 'Partial payment, Example 4',
    run: () => {
      const final = state('2027-02-08', EXAMPLE_4_PAYMENTS);
      const week3 = final.allocations[2]!;
      const week5 = final.allocations[3]!;
      return [
        { check: '₹600 on 25-01 splits interest / principal', expected: '23.08 / 576.92', actual: `${week3.interest} / ${week3.principal}` },
        { check: 'overdue on 26-01', expected: '423.00', actual: state('2027-01-26', EXAMPLE_4_PAYMENTS).overdueAmount },
        { check: 'overdue on 02-02', expected: '1446.00', actual: state('2027-02-02', EXAMPLE_4_PAYMENTS).overdueAmount },
        { check: 'owed on 08-02 before paying', expected: '2469.00', actual: state('2027-02-08', EXAMPLE_4_PAYMENTS.slice(0, 3)).dueToDate },
        { check: '₹2,469 on 08-02 splits interest / principal', expected: '46.16 / 2422.84', actual: `${week5.interest} / ${week5.principal}` },
        { check: 'overdue after paying on 08-02', expected: '0.00', actual: final.overdueAmount },
        { check: 'principal left after week 5', expected: '5000.40', actual: final.principalLeft },
      ];
    },
  },
  {
    id: 'T-10',
    title: 'Payment of exactly the overdue amount',
    run: () => {
      const before = state('2027-02-02', EXAMPLE_4_PAYMENTS.slice(0, 3));
      const after = state('2027-02-02', [...EXAMPLE_4_PAYMENTS.slice(0, 3), { date: '2027-02-02', amount: before.overdueAmount }]);
      return [
        { check: 'overdue before', expected: '1446.00, 8 days', actual: `${before.overdueAmount}, ${before.daysOverdue} days` },
        { check: 'overdue after paying it', expected: '0.00, 0 days', actual: `${after.overdueAmount}, ${after.daysOverdue} days` },
      ];
    },
  },
  {
    id: 'T-11',
    title: 'Payment above dues with no policy',
    run: () => [
      {
        check: '₹1,100 on 11-01 when ₹1,023 is due',
        expected: 'refused: excess_payment_refused',
        actual: refusal(() => state('2027-01-11', [{ date: '2027-01-11', amount: '1100.00' }])),
      },
    ],
  },
  {
    id: 'T-12',
    title: 'Early closure, Example 5',
    run: () => {
      const paidThrough4 = state('2027-02-01', EXAMPLE_4_PAYMENTS.slice(0, 2).concat([
        { date: '2027-01-25', amount: '1023.00' },
        { date: '2027-02-01', amount: '1023.00' },
      ]));
      return [
        { check: 'principal left', expected: '6000.32', actual: paidThrough4.principalLeft },
        { check: 'interest not yet due', expected: '138.45', actual: paidThrough4.futureInterest },
        { check: 'future interest dropped', expected: '6000.32', actual: closureQuote(paidThrough4, 'drop').total },
        { check: 'future interest charged in full', expected: '6138.77', actual: closureQuote(paidThrough4, 'charge_in_full').total },
      ];
    },
  },
  {
    id: 'T-16',
    title: 'Due date on a holiday, each rule (Sundays off)',
    run: () => [
      { check: 'holiday Mon 18-01, no shift', expected: '2027-01-11, 2027-01-18, 2027-01-25', actual: shiftedDates(['2027-01-18'], 'no_shift') },
      { check: 'holiday Mon 18-01, next working day', expected: '2027-01-11, 2027-01-19, 2027-01-25', actual: shiftedDates(['2027-01-18'], 'next_working_day') },
      {
        check: 'holiday Mon 18-01, previous working day (Sun 17 off)',
        expected: '2027-01-11, 2027-01-16, 2027-01-25',
        actual: shiftedDates(['2027-01-18'], 'previous_working_day'),
      },
      {
        check: 'next: 11-01 to 17-01 closed, lands on 18-01, so the next one moves on',
        expected: '2027-01-18, 2027-01-19, 2027-01-25',
        actual: shiftedDates(['2027-01-11', '2027-01-12', '2027-01-13', '2027-01-14', '2027-01-15', '2027-01-16'], 'next_working_day'),
      },
      {
        check: 'previous: 12-01 to 18-01 closed, would land on 11-01, so it moves on',
        expected: '2027-01-11, 2027-01-19, 2027-01-25',
        actual: shiftedDates(['2027-01-12', '2027-01-13', '2027-01-14', '2027-01-15', '2027-01-16', '2027-01-18'], 'previous_working_day'),
      },
    ],
  },
  {
    id: 'T-17',
    title: 'Group with five different allocations (flat, 10 weeks)',
    run: () => {
      const g = groupSchedules(
        ['5000.00', '8000.00', '10000.00', '12000.00', '15000.00'].map((principal, k) => ({
          memberId: `DUMMY-M${k + 1}`,
          terms: dummyTerms({ principal }),
        })),
        NO_HOLIDAYS,
      );
      return [
        { check: 'schedules', expected: '5', actual: String(g.members.length) },
        {
          check: 'member interest',
          expected: '115.38, 184.62, 230.77, 276.92, 346.15',
          actual: g.members.map((m) => m.schedule.totalInterest).join(', '),
        },
        { check: 'group principal / interest / payable', expected: '50000.00 / 1153.84 / 51153.84', actual: `${g.totals.principal} / ${g.totals.interest} / ${g.totals.payable}` },
      ];
    },
  },
  {
    id: 'T-18',
    title: 'Policy changed after sanction',
    run: () => {
      const policy: SchedulePolicy = { ...DUMMY_POLICY, version: 'DUMMY-v1' };
      const sanctioned = freezeTerms(policy, { principal: '10000.00', weeks: 10, firstDueDate: '2027-01-11' });
      const before = JSON.stringify(buildSchedule(sanctioned, NO_HOLIDAYS));
      const v2: SchedulePolicy = { ...policy, version: 'DUMMY-v2', annualRatePercent: '18' };
      Object.assign(policy, { annualRatePercent: '18' });
      const newLoan = freezeTerms(v2, { principal: '10000.00', weeks: 10, firstDueDate: '2027-01-11' });
      return [
        { check: 'old loan interest after the policy change', expected: '230.77', actual: buildSchedule(sanctioned, NO_HOLIDAYS).totalInterest },
        { check: 'old loan schedule unchanged', expected: 'identical', actual: JSON.stringify(buildSchedule(sanctioned, NO_HOLIDAYS)) === before ? 'identical' : 'changed' },
        { check: 'frozen terms cannot be edited', expected: 'TypeError', actual: refusalOfEdit(sanctioned) },
        { check: 'new loan on v2 (18%)', expected: '346.15', actual: buildSchedule(newLoan, NO_HOLIDAYS).totalInterest },
      ];
    },
  },
];

function refusalOfEdit(terms: object): string {
  try {
    (terms as { annualRatePercent: string }).annualRatePercent = '18';
    return 'edited';
  } catch (error) {
    return (error as Error).name;
  }
}
