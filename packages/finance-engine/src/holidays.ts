import { FinanceEngineError } from './errors.js';
import { toDay, weekday, type IsoDate } from './dates.js';
import { oneOf, parseInteger, required } from './validate.js';

export const HOLIDAY_RULES = ['no_shift', 'next_working_day', 'previous_working_day'] as const;
export type HolidayRule = (typeof HOLIDAY_RULES)[number];

/**
 * What counts as a working day. Both lists are required: the engine assumes no weekly day off
 * and no holiday of its own.
 */
export interface WorkingCalendar {
  /** Dates from the `holidays` table. */
  readonly holidays: readonly IsoDate[];
  /** Weekly days off, 0 = Sunday to 6 = Saturday. An empty list means every weekday is worked. */
  readonly weeklyOffDays: readonly number[];
}

export interface CheckedCalendar {
  isWorkingDay(day: number): boolean;
}

/** The furthest a due date may move before the calendar is judged unusable. */
export const MAX_SHIFT_DAYS = 366;

export function checkCalendar(value: WorkingCalendar | undefined): CheckedCalendar {
  const calendar = required(value, 'calendar');
  const holidays = new Set(
    required(calendar.holidays, 'calendar.holidays').map((d, i) => toDay(d, `calendar.holidays[${i}]`)),
  );
  const offDays = new Set(
    required(calendar.weeklyOffDays, 'calendar.weeklyOffDays').map((d, i) =>
      parseInteger(d, `calendar.weeklyOffDays[${i}]`, 0, 6),
    ),
  );
  if (offDays.size === 7) {
    throw new FinanceEngineError('calendar_unusable', 'calendar.weeklyOffDays', 'leaves no working day in the week');
  }
  return { isWorkingDay: (day) => !holidays.has(day) && !offDays.has(weekday(day)) };
}

function forward(from: number, isFree: (day: number) => boolean): number {
  for (let day = from; day < from + MAX_SHIFT_DAYS; day++) {
    if (isFree(day)) return day;
  }
  throw new FinanceEngineError(
    'calendar_unusable',
    'calendar.holidays',
    `no working day within ${MAX_SHIFT_DAYS} days to move a due date to`,
  );
}

/**
 * Moves each due date by the holiday rule (§18.2, T-16). Dates stay strictly increasing, so no two
 * instalments share a date: if a shift would land on or before an earlier instalment, the engine
 * moves to the next free working day instead (§33.2, note under the table). Only dates move; the
 * amounts are not recalculated (approved Slice 2 assumption 1).
 */
export function shiftDueDates(original: readonly number[], ruleValue: HolidayRule, calendar: CheckedCalendar): number[] {
  const rule = oneOf(ruleValue, 'holidayRule', HOLIDAY_RULES);
  const result: number[] = [];
  for (const due of original) {
    const previous = result.at(-1);
    const floor = previous ?? due - 7;
    const isFree = (day: number) => day > floor && calendar.isWorkingDay(day);
    let shifted: number | undefined;
    if (rule === 'no_shift') {
      shifted = due;
    } else if (rule === 'previous_working_day') {
      for (let day = due; day > floor && shifted === undefined; day--) {
        if (calendar.isWorkingDay(day)) shifted = day;
      }
    }
    result.push(shifted ?? forward(Math.max(due, floor + 1), isFree));
  }
  return result;
}
