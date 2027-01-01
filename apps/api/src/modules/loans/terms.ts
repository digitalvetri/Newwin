import { buildSchedule, effectiveAnnualRate, firstDueDate, freezeTerms, FinanceEngineError, type Fee, type Schedule, type SchedulePolicy, type WorkingCalendar } from '@newwin/finance-engine';
import Decimal from 'decimal.js';
import { sql } from 'kysely';
import type { Executor } from '../../db/database';
import { AppError } from '../../common/errors';
import { log } from '../../common/logger';
import type { SettingsService } from '../settings/settings.service';

/** The engine release recorded on each schedule (repayment_schedules.engine_version). */
export const ENGINE_VERSION = 'finance-engine@0.3.0';

/** C-14: the first due date is 7 days after the money is given (weekly), 14 days (every 2 weeks) or the same date next month (monthly). */
export const firstDueOn = (givenOn: string, periodsPerYear: number) => firstDueDate(givenOn, periodsPerYear);

export interface PolicyRow {
  id: string;
  code: string;
  version: number;
  method: string;
  annual_rate_pct: string;
  periods_per_year: number;
  processing_fee_type: string;
  processing_fee_value: string;
  processing_fee_collection: string | null;
  document_charge: string;
  allocation_order: string[];
  rounding_unit: string;
  rounding_mode: string;
  holiday_rule: string;
  penal_rule: unknown;
  prepayment_rule: unknown;
  status: string;
  effective_from: string | null;
}

/**
 * New Win's rule for new loans (F-08, 31 Dec 2026): the total interest of a flat loan is rounded down to
 * a whole rupee before the schedule is built, so every instalment is a whole rupee and the borrower never
 * pays more than the agreed rate. A schedule already saved is never rebuilt, so old loans keep theirs.
 */
export const FLAT_TOTAL_INTEREST = { unit: '1', mode: 'down' } as const;

/**
 * Policy row to engine inputs (§18.1). The instalment is rounded by the policy (§18.2 "Rounding:
 * unit and mode"); the interest part of each instalment is rounded to the paisa, in the policy's
 * mode (§18.3 "rounded to the paisa"). A percentage fee is rounded to the paisa the same way.
 * F-08: with flat interest, the total interest is first rounded down to a whole rupee.
 */
export function schedulePolicy(p: PolicyRow): SchedulePolicy {
  return {
    version: `${p.code}-v${p.version}`,
    annualRatePercent: new Decimal(p.annual_rate_pct).toString(),
    method: p.method as SchedulePolicy['method'],
    periodsPerYear: p.periods_per_year,
    instalmentRounding: { unit: new Decimal(p.rounding_unit).toString(), mode: p.rounding_mode as 'half_up' },
    interestRounding: { unit: '0.01', mode: p.rounding_mode as 'half_up' },
    ...(p.method === 'flat' ? { totalInterestRounding: FLAT_TOTAL_INTEREST } : {}),
    holidayRule: p.holiday_rule as SchedulePolicy['holidayRule'],
  };
}

/** Both charges together, for the yearly cost: what the borrower pays for the loan apart from interest. */
function feeOf(p: PolicyRow, principal: string): Fee {
  const amount = new Decimal(feeAmount(p, principal)).plus(p.document_charge);
  if (amount.isZero()) return { type: 'none' };
  return { type: 'fixed', amount: amount.toFixed(2), collection: (p.processing_fee_collection ?? 'paid_separately') as 'deducted' | 'paid_separately' };
}

/**
 * The days a due date cannot fall on. C-26 term 4: a due date on a holiday is one day earlier, and one more
 * while that is a holiday too; only the Admin's holiday list counts, the same list Attendance uses. The rule
 * "next working day" belongs to old policies and still needs the weekly days off (Q-27).
 */
export async function workingCalendar(db: Executor, settings: SettingsService, branchId: string | null, holidayRule: string): Promise<WorkingCalendar> {
  if (holidayRule === 'no_shift') return { holidays: [], weeklyOffDays: [] };
  const rows = await db.selectFrom('holidays').select('holiday_date').where((eb) => (branchId ? eb.or([eb('branch_id', 'is', null), eb('branch_id', '=', branchId)]) : eb('branch_id', 'is', null))).execute();
  const holidays = rows.map((h) => String(h.holiday_date).slice(0, 10));
  if (holidayRule === 'previous_working_day') return { holidays, weeklyOffDays: [] };
  const off = await settings.getOrNull<number[]>('weekly_off_days');
  if (!off) throw new AppError(409, 'calendar_unconfirmed', { detail: 'The weekly days off are not set, so the due dates of this loan cannot be worked out' });
  return { holidays, weeklyOffDays: off };
}

/** The processing charge in rupees for this principal, whether it is deducted or paid separately. */
export function feeAmount(p: PolicyRow, principal: string): string {
  if (p.processing_fee_type === 'fixed') return new Decimal(p.processing_fee_value).toFixed(2);
  if (p.processing_fee_type === 'percent') {
    const mode = p.rounding_mode === 'up' ? Decimal.ROUND_UP : p.rounding_mode === 'down' ? Decimal.ROUND_DOWN : Decimal.ROUND_HALF_UP;
    return new Decimal(principal).mul(p.processing_fee_value).div(100).toDecimalPlaces(2, mode).toFixed(2);
  }
  return '0.00';
}

/**
 * F-01: a loan can exist without approved terms (a DUMMY sample, or data brought in from elsewhere).
 * It must open and say so. Terms are never invented for it, so it cannot be paid either.
 */
export const termsMissing = () =>
  new AppError(409, 'terms_missing', { detail: 'The interest rate and number of payments were never approved for this loan, so it cannot be paid. An admin must approve a new application for this customer.' });

export interface BuiltTerms {
  schedule: Schedule;
  effectiveAnnualRatePct: string;
  processingFee: string;
  amountReceived: string;
}

/** The words of the calculation, for the person who typed the numbers. */
const plain = (e: FinanceEngineError) =>
  e.field.startsWith('fee') ? { field: 'processing_charge', message: 'The charges must be less than the loan' }
  : e.field === 'weeks' ? { field: 'times', message: 'Type a number of payments from 1 to 520' }
  : e.code === 'calendar_unusable' ? { field: 'calendar', message: 'The holidays and weekly days off leave no day for a payment. The Admin can change them in Settings' }
  : e.code === 'rounding_unfit' ? { field: 'amount', message: 'The amount is too small for this many payments' }
  : { field: e.field, message: 'These numbers do not make a loan. Check the amount, the interest and the number of payments' };

/** Frozen terms → schedule and effective rate, for money given on this day. `times` is the number of payments. Engine input errors become 422 in plain words. */
export function build(policy: PolicyRow, principal: string, times: number, givenOn: string, calendar: WorkingCalendar): BuiltTerms {
  try {
    const terms = freezeTerms(schedulePolicy(policy), { principal, weeks: times, givenOn, firstDueDate: firstDueOn(givenOn, policy.periods_per_year) });
    const schedule = buildSchedule(terms, calendar);
    const ear = effectiveAnnualRate(schedule, feeOf(policy, principal), policy.periods_per_year);
    return { schedule, effectiveAnnualRatePct: ear.annualPercent, processingFee: feeAmount(policy, principal), amountReceived: ear.amountReceived };
  } catch (e) {
    if (e instanceof FinanceEngineError) {
      log.warn('a loan could not be worked out', { code: e.code, field: e.field, error: e.message });
      throw new AppError(422, 'validation_failed', { errors: [plain(e)] });
    }
    throw e;
  }
}

export const POLICY_COLUMNS = [
  'id',
  'code',
  'version',
  'method',
  'annual_rate_pct',
  'periods_per_year',
  'processing_fee_type',
  'processing_fee_value',
  'processing_fee_collection',
  'document_charge',
  'allocation_order',
  'rounding_unit',
  'rounding_mode',
  'holiday_rule',
  'penal_rule',
  'prepayment_rule',
  'status',
  'effective_from',
] as const;

export async function loadPolicy(db: Executor, id: string): Promise<PolicyRow | null> {
  const p = await db.selectFrom('interest_policies').select([...POLICY_COLUMNS]).where('id', '=', id).executeTakeFirst();
  return p ? ({ ...p, effective_from: p.effective_from ? String(p.effective_from).slice(0, 10) : null } as PolicyRow) : null;
}

/** SQL: payments a year of application `a` of product `p`: its own copy of the terms, or the product's while it is a draft. */
export const periodsOf = sql<number | null>`(SELECT ip.periods_per_year FROM interest_policies ip WHERE ip.id = coalesce(a.interest_policy_id, p.default_interest_policy_id))`;
