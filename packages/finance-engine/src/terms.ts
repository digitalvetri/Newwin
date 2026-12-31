import { dueDay, type IsoDate, toDay } from './dates.js';
import { FinanceEngineError } from './errors.js';
import { HOLIDAY_RULES, type HolidayRule } from './holidays.js';
import { checkRounding, type Rounding } from './rounding.js';
import { oneOf, parseInteger, parseMoney, parseNumber, required } from './validate.js';

export const METHODS = ['flat', 'reducing'] as const;
export type Method = (typeof METHODS)[number];

/** The most payments the engine accepts (ten years of weeks). A guard against runaway input, not a policy. */
export const MAX_WEEKS = 520;

/**
 * A loan policy version (§18.2). Every value is required and has no default; the company's
 * answers to Q-23, Q-24, Q-27 and Q-32 fill it in. Staging may use DUMMY values.
 */
export interface SchedulePolicy {
  readonly version: string;
  readonly annualRatePercent: string;
  readonly method: Method;
  readonly periodsPerYear: number;
  readonly instalmentRounding: Rounding;
  readonly interestRounding: Rounding;
  /**
   * Flat interest only. When given, the total interest is rounded this way before the schedule is built,
   * so every instalment, the last one too, is a whole number of these units. The principal and the
   * instalment rounding must then be whole numbers of them as well.
   */
  readonly totalInterestRounding?: Rounding;
  readonly holidayRule: HolidayRule;
}

/** The terms frozen onto one loan at sanction (§18.1). A later policy version never changes them. */
export interface LoanTerms extends SchedulePolicy {
  readonly principal: string;
  /** How many payments: weeks for a weekly loan, months for a monthly one (see `dueDay`). */
  readonly weeks: number;
  readonly firstDueDate: IsoDate;
  /** The day the money is given. Monthly dates are counted from it, so a loan of 31 January is due 28 February and 31 March. */
  readonly givenOn?: IsoDate;
}

export interface LoanFacts {
  readonly principal: string;
  readonly weeks: number;
  readonly firstDueDate: IsoDate;
  readonly givenOn?: IsoDate;
}

/** Checks every value and returns a deep-frozen copy, so later edits to the policy cannot reach the loan (T-18). */
export function freezeTerms(policy: SchedulePolicy, loan: LoanFacts): LoanTerms {
  const p = required(policy, 'policy');
  const l = required(loan, 'loan');
  const terms: LoanTerms = {
    version: required(p.version, 'version'),
    annualRatePercent: p.annualRatePercent,
    method: p.method,
    periodsPerYear: p.periodsPerYear,
    instalmentRounding: Object.freeze({ ...required(p.instalmentRounding, 'instalmentRounding') }),
    interestRounding: Object.freeze({ ...required(p.interestRounding, 'interestRounding') }),
    ...(p.totalInterestRounding ? { totalInterestRounding: Object.freeze({ ...p.totalInterestRounding }) } : {}),
    holidayRule: p.holidayRule,
    principal: l.principal,
    weeks: l.weeks,
    firstDueDate: l.firstDueDate,
    ...(l.givenOn ? { givenOn: l.givenOn } : {}),
  };
  checkTerms(terms);
  return Object.freeze(terms);
}

export function checkTerms(value: LoanTerms | undefined) {
  const t = required(value, 'terms');
  const checked = {
    principal: parseMoney(t.principal, 'principal', false),
    rate: parseNumber(t.annualRatePercent, 'annualRatePercent'),
    method: oneOf(t.method, 'method', METHODS),
    weeks: parseInteger(t.weeks, 'weeks', 1, MAX_WEEKS),
    periodsPerYear: parseInteger(t.periodsPerYear, 'periodsPerYear', 1, 366),
    firstDueDay: toDay(t.firstDueDate, 'firstDueDate'),
    instalmentRounding: checkRounding(t.instalmentRounding, 'instalmentRounding'),
    interestRounding: checkRounding(t.interestRounding, 'interestRounding'),
    totalInterestRounding: t.totalInterestRounding ? checkRounding(t.totalInterestRounding, 'totalInterestRounding') : null,
    holidayRule: oneOf(t.holidayRule, 'holidayRule', HOLIDAY_RULES),
  };
  if (t.givenOn && dueDay(toDay(t.givenOn, 'givenOn'), checked.periodsPerYear, 1) !== checked.firstDueDay) {
    throw new FinanceEngineError('invalid_input', 'firstDueDate', 'does not follow from the day the money is given');
  }
  const whole = checked.totalInterestRounding;
  if (whole) {
    if (checked.method !== 'flat') throw new FinanceEngineError('invalid_input', 'totalInterestRounding', 'only flat interest has a total to round before the schedule');
    if (!checked.principal.mod(whole.unit).isZero()) throw new FinanceEngineError('invalid_input', 'principal', `must be a whole multiple of ${whole.unit.toString()}`);
    if (!checked.instalmentRounding.unit.mod(whole.unit).isZero()) throw new FinanceEngineError('invalid_input', 'instalmentRounding.unit', `must be a whole multiple of ${whole.unit.toString()}`);
  }
  return { ...checked, givenDay: t.givenOn ? toDay(t.givenOn, 'givenOn') : null };
}
