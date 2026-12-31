import { FinanceEngineError } from './errors.js';
import { required } from './validate.js';

/** A calendar date as YYYY-MM-DD. The engine never reads the clock: "today" is always an input. */
export type IsoDate = string;

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 86_400_000;

/** Days since 1970-01-01 for a calendar date. Pure arithmetic; no time zones are involved. */
export function toDay(value: unknown, field: string): number {
  const raw = required(value, field);
  const match = typeof raw === 'string' ? ISO.exec(raw) : null;
  if (match) {
    const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
    const date = new Date(Date.UTC(y, m - 1, d));
    if (date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d) {
      return date.getTime() / MS_PER_DAY;
    }
  }
  throw new FinanceEngineError('invalid_input', field, 'must be a real calendar date written YYYY-MM-DD');
}

export function fromDay(day: number): IsoDate {
  return new Date(day * MS_PER_DAY).toISOString().slice(0, 10);
}

/** The same date some months later; a month without that date gives its last day (31 Jan, 28 Feb, 31 Mar). */
export function addMonths(day: number, months: number): number {
  const d = new Date(day * MS_PER_DAY);
  const [y, m] = [d.getUTCFullYear(), d.getUTCMonth() + months];
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return Date.UTC(y, m, Math.min(d.getUTCDate(), last)) / MS_PER_DAY;
}

/**
 * C-14: the date of payment number k, counted from the day the money is given. The number of periods
 * a year says how the loan is paid: 26 is every 2 weeks, 12 is monthly, anything else is weekly.
 * Every date is counted from the start, never from the date before it.
 */
export function dueDay(givenDay: number, periodsPerYear: number, k: number): number {
  if (periodsPerYear === 12) return addMonths(givenDay, k);
  return givenDay + (periodsPerYear === 26 ? 14 : 7) * k;
}

/** The first due date of a loan given on this day, before any holiday. */
export const firstDueDate = (givenOn: IsoDate, periodsPerYear: number): IsoDate => fromDay(dueDay(toDay(givenOn, 'givenOn'), periodsPerYear, 1));

/** 0 is Sunday, 6 is Saturday. */
export function weekday(day: number): number {
  return new Date(day * MS_PER_DAY).getUTCDay();
}
