import { type IsoDate, toDay } from './dates.js';
import { HOLIDAY_RULES, type HolidayRule } from './holidays.js';
import { checkRounding, type Rounding } from './rounding.js';
import { oneOf, parseInteger, parseMoney, parseNumber, required } from './validate.js';

export const METHODS = ['flat', 'reducing'] as const;
export type Method = (typeof METHODS)[number];

/** The longest loan the engine accepts, in weeks (ten years). A guard against runaway input, not a policy. */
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
  readonly holidayRule: HolidayRule;
}

/** The terms frozen onto one loan at sanction (§18.1). A later policy version never changes them. */
export interface LoanTerms extends SchedulePolicy {
  readonly principal: string;
  readonly weeks: number;
  readonly firstDueDate: IsoDate;
}

export interface LoanFacts {
  readonly principal: string;
  readonly weeks: number;
  readonly firstDueDate: IsoDate;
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
    holidayRule: p.holidayRule,
    principal: l.principal,
    weeks: l.weeks,
    firstDueDate: l.firstDueDate,
  };
  checkTerms(terms);
  return Object.freeze(terms);
}

export function checkTerms(value: LoanTerms | undefined) {
  const t = required(value, 'terms');
  return {
    principal: parseMoney(t.principal, 'principal', false),
    rate: parseNumber(t.annualRatePercent, 'annualRatePercent'),
    method: oneOf(t.method, 'method', METHODS),
    weeks: parseInteger(t.weeks, 'weeks', 1, MAX_WEEKS),
    periodsPerYear: parseInteger(t.periodsPerYear, 'periodsPerYear', 1, 366),
    firstDueDay: toDay(t.firstDueDate, 'firstDueDate'),
    instalmentRounding: checkRounding(t.instalmentRounding, 'instalmentRounding'),
    interestRounding: checkRounding(t.interestRounding, 'interestRounding'),
    holidayRule: oneOf(t.holidayRule, 'holidayRule', HOLIDAY_RULES),
  };
}
