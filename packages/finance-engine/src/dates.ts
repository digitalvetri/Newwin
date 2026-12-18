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

/** 0 is Sunday, 6 is Saturday. */
export function weekday(day: number): number {
  return new Date(day * MS_PER_DAY).getUTCDay();
}
