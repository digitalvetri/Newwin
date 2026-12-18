/**
 * T-08: random loans. Each loan is checked three ways: principal parts add up to the loan exactly,
 * interest parts add up to total interest exactly, and no part is negative. An independent plain
 * reading of the §18.3 formulas (the oracle below) must also give the same parts. When the engine
 * refuses a loan as `rounding_unfit`, the oracle must confirm that a part really would be negative.
 */
import { Decimal } from 'decimal.js';
import fc from 'fast-check';
import { buildSchedule, FinanceEngineError, type LoanTerms, type RoundingMode } from '../src/index.js';
import { NO_HOLIDAYS } from './fixtures.js';

const DD = Decimal.clone({ precision: 60 });
const MODES: Record<RoundingMode, Decimal.Rounding> = { half_up: 4, half_even: 6, up: 0, down: 1 };

const loanArb = fc.record({
  paise: fc.integer({ min: 100_000, max: 50_000_000 }),
  basisPoints: fc.integer({ min: 0, max: 3600 }),
  weeks: fc.integer({ min: 1, max: 104 }),
  method: fc.constantFrom('flat' as const, 'reducing' as const),
  unit: fc.constantFrom('0.01', '1', '5', '10'),
  mode: fc.constantFrom<RoundingMode>('half_up', 'half_even', 'up', 'down'),
  interestMode: fc.constantFrom<RoundingMode>('half_up', 'half_even', 'up', 'down'),
});
type Loan = typeof loanArb extends fc.Arbitrary<infer T> ? T : never;

function toTerms(l: Loan): LoanTerms {
  return {
    version: 'DUMMY-property',
    principal: new DD(l.paise).div(100).toFixed(2),
    annualRatePercent: new DD(l.basisPoints).div(100).toFixed(2),
    method: l.method,
    weeks: l.weeks,
    periodsPerYear: 52,
    firstDueDate: '2027-01-11',
    instalmentRounding: { unit: l.unit, mode: l.mode },
    interestRounding: { unit: '0.01', mode: l.interestMode },
    holidayRule: 'no_shift',
  };
}

/** Plain reading of §18.3, written separately from the engine. */
function oracle(l: Loan): { principal: Decimal[]; interest: Decimal[] } {
  const P = new DD(l.paise).div(100);
  const r = new DD(l.basisPoints).div(10000);
  const n = l.weeks;
  const round = (x: Decimal, unit: string, mode: RoundingMode) => x.div(unit).toDecimalPlaces(0, MODES[mode]).mul(unit);
  const cents = (x: Decimal) => round(x, '0.01', l.interestMode);
  const principal: Decimal[] = [];
  const interest: Decimal[] = [];
  if (l.method === 'flat') {
    const total = cents(P.mul(r).mul(n).div(52));
    const inst = round(P.plus(total).div(n), l.unit, l.mode);
    const ip = cents(total.div(n));
    for (let k = 1; k < n; k++) {
      principal.push(inst.minus(ip));
      interest.push(ip);
    }
    interest.push(total.minus(ip.mul(n - 1)));
  } else {
    const i = r.div(52);
    const inst = round(i.isZero() ? P.div(n) : P.mul(i).div(new DD(1).minus(i.plus(1).pow(-n))), l.unit, l.mode);
    let open = P;
    for (let k = 1; k < n; k++) {
      const ik = cents(open.mul(r).div(52));
      principal.push(inst.minus(ik));
      interest.push(ik);
      open = open.minus(inst.minus(ik));
    }
    interest.push(cents(open.mul(r).div(52)));
  }
  principal.push(P.minus(principal.reduce((a, b) => a.plus(b), new DD(0))));
  return { principal, interest };
}

export interface PropertyResult {
  checked: number;
  schedules: number;
  refusedAsUnfit: number;
  principalFailures: number;
  interestFailures: number;
  negativeFailures: number;
  oracleMismatches: number;
  firstFailure?: string;
}

export function checkRandomLoans(runs: number, seed = 20_270_111): PropertyResult {
  const r: PropertyResult = { checked: 0, schedules: 0, refusedAsUnfit: 0, principalFailures: 0, interestFailures: 0, negativeFailures: 0, oracleMismatches: 0 };
  const fail = (key: keyof PropertyResult, loan: Loan) => {
    (r[key] as number) += 1;
    r.firstFailure ??= `${key}: ${JSON.stringify(loan)}`;
  };
  for (const loan of fc.sample(loanArb, { numRuns: runs, seed })) {
    r.checked += 1;
    const expected = oracle(loan);
    const oracleNegative = [...expected.principal, ...expected.interest].some((x) => x.isNegative()) ||
      expected.principal.reduce((acc, p) => {
        acc.left = acc.left.minus(p);
        acc.neg ||= acc.left.isNegative();
        return acc;
      }, { left: new DD(loan.paise).div(100), neg: false }).neg;
    let schedule;
    try {
      schedule = buildSchedule(toTerms(loan), NO_HOLIDAYS);
    } catch (error) {
      if (error instanceof FinanceEngineError && error.code === 'rounding_unfit' && oracleNegative) {
        r.refusedAsUnfit += 1;
        continue;
      }
      fail('oracleMismatches', loan);
      continue;
    }
    r.schedules += 1;
    if (oracleNegative) fail('oracleMismatches', loan);
    const parts = schedule.instalments;
    const principalSum = parts.reduce((a, p) => a.plus(p.principal), new DD(0));
    const interestSum = parts.reduce((a, p) => a.plus(p.interest), new DD(0));
    if (!principalSum.eq(schedule.principal)) fail('principalFailures', loan);
    if (!interestSum.eq(schedule.totalInterest)) fail('interestFailures', loan);
    if (parts.some((p) => new DD(p.principal).isNegative() || new DD(p.interest).isNegative() || new DD(p.principalLeft).isNegative())) {
      fail('negativeFailures', loan);
    }
    const same = parts.every((p, k) => expected.principal[k]!.eq(p.principal) && expected.interest[k]!.eq(p.interest));
    if (!same || parts.length !== loan.weeks) fail('oracleMismatches', loan);
  }
  return r;
}
