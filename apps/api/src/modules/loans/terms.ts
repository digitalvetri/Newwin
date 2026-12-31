import { buildSchedule, effectiveAnnualRate, freezeTerms, FinanceEngineError, type Fee, type Schedule, type SchedulePolicy, type WorkingCalendar } from '@newwin/finance-engine';
import Decimal from 'decimal.js';
import type { Executor } from '../../db/database';
import { addDays } from '../../common/dates';
import { AppError } from '../../common/errors';
import type { SettingsService } from '../settings/settings.service';

/** The engine release recorded on each schedule (repayment_schedules.engine_version). */
export const ENGINE_VERSION = 'finance-engine@0.2.0';

/** New Win's rule for new loans (F-09, 31 Dec 2026): the first instalment is due 7 days after the money is given, then every 7 days. */
export const firstDueOn = (givenOn: string) => addDays(givenOn, 7);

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

export function feeOf(p: PolicyRow): Fee {
  const collection = (p.processing_fee_collection ?? 'deducted') as 'deducted' | 'paid_separately';
  if (p.processing_fee_type === 'fixed') return { type: 'fixed', amount: new Decimal(p.processing_fee_value).toFixed(2), collection };
  if (p.processing_fee_type === 'percent') return { type: 'percentage', percent: new Decimal(p.processing_fee_value).toString(), rounding: { unit: '0.01', mode: p.rounding_mode as 'half_up' }, collection };
  return { type: 'none' };
}

/**
 * The weekly days off (holidays were removed by decision 0014). The days off are a company
 * answer (Q-27): a policy that keeps due dates where they fall does not need them, so it works
 * without; a policy that moves due dates is refused until the setting is filled in.
 */
export async function workingCalendar(db: Executor, settings: SettingsService, branchId: string | null, holidayRule: string): Promise<WorkingCalendar> {
  // Decision 0014: the company keeps no holiday list, so no due date moves for a holiday.
  void db;
  void branchId;
  const holidays: string[] = [];
  if (holidayRule === 'no_shift') return { holidays, weeklyOffDays: [] };
  const off = await settings.getOrNull<number[]>('weekly_off_days');
  if (!off) throw new AppError(409, 'calendar_unconfirmed', { detail: 'Set weekly_off_days (Q-27) before using a policy that moves due dates' });
  return { holidays, weeklyOffDays: off };
}

/** The fee in rupees for this principal, whether it is deducted or paid separately. */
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
  new AppError(409, 'terms_missing', { detail: 'The interest rate and number of weeks were never approved for this loan, so it cannot be paid. An admin must approve a new application for this customer.' });

export interface BuiltTerms {
  schedule: Schedule;
  effectiveAnnualRatePct: string;
  processingFee: string;
  amountReceived: string;
}

/** Frozen terms → schedule and effective rate. Engine input errors become 422 with the engine's words. */
export function build(policy: PolicyRow, principal: string, weeks: number, firstDueDate: string, calendar: WorkingCalendar): BuiltTerms {
  try {
    const terms = freezeTerms(schedulePolicy(policy), { principal, weeks, firstDueDate });
    const schedule = buildSchedule(terms, calendar);
    const ear = effectiveAnnualRate(schedule, feeOf(policy), policy.periods_per_year);
    return { schedule, effectiveAnnualRatePct: ear.annualPercent, processingFee: feeAmount(policy, principal), amountReceived: ear.amountReceived };
  } catch (e) {
    if (e instanceof FinanceEngineError) throw new AppError(422, 'validation_failed', { detail: e.message, errors: [{ field: e.field, message: e.message }] });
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
