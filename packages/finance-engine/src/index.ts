/**
 * @newwin/finance-engine (§18): pure calculation. No database, no network and no clock; every
 * policy value is a required input with no default (Appendix C, slice 2).
 */
export { FinanceEngineError, type FinanceErrorCode } from './errors.js';
export { firstDueDate, type IsoDate } from './dates.js';
export { ROUNDING_MODES, type Rounding, type RoundingMode } from './rounding.js';
export { HOLIDAY_RULES, MAX_SHIFT_DAYS, type HolidayRule, type WorkingCalendar } from './holidays.js';
export { freezeTerms, MAX_WEEKS, METHODS, type LoanFacts, type LoanTerms, type Method, type SchedulePolicy } from './terms.js';
export { buildSchedule, type Instalment, type Schedule } from './schedule.js';
export { FEE_COLLECTIONS, type Fee, type FeeCollection } from './fees.js';
export { effectiveAnnualRate, type EffectiveRate } from './ear.js';
export {
  COMPONENTS,
  EXCESS_POLICIES,
  INSTALMENT_STATUSES,
  loanState,
  type Allocation,
  type Component,
  type ExcessPolicy,
  type InstalmentState,
  type InstalmentStatus,
  type LoanState,
  type LoanStateInput,
  type Payment,
} from './loan-state.js';
export { closureQuote, FUTURE_INTEREST_POLICIES, type ClosureQuote, type FutureInterestPolicy } from './closure.js';
export { groupSchedules, type GroupMember, type GroupSchedules } from './group.js';
