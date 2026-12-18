import { D, type Dec } from './decimal.js';
import { FinanceEngineError } from './errors.js';

const MONEY = /^\d{1,12}(\.\d{1,2})?$/;
const NUMBER = /^\d{1,12}(\.\d{1,10})?$/;

export function required<T>(value: T | undefined | null, field: string): T {
  if (value === undefined || value === null) {
    throw new FinanceEngineError('missing_value', field, 'is required; the engine has no default');
  }
  return value;
}

/** A rupee amount with at most two decimals, given as a string so it never passes through a float. */
export function parseMoney(value: unknown, field: string, allowZero: boolean): Dec {
  const raw = required(value, field);
  if (typeof raw !== 'string' || !MONEY.test(raw)) {
    throw new FinanceEngineError('invalid_input', field, 'must be a decimal string with at most 2 decimals, such as "10000.00"');
  }
  const parsed = new D(raw);
  if (!allowZero && parsed.isZero()) {
    throw new FinanceEngineError('invalid_input', field, 'must be more than zero');
  }
  return parsed;
}

/** A non-negative decimal (a rate or a percentage), given as a string. */
export function parseNumber(value: unknown, field: string): Dec {
  const raw = required(value, field);
  if (typeof raw !== 'string' || !NUMBER.test(raw)) {
    throw new FinanceEngineError('invalid_input', field, 'must be a non-negative decimal string, such as "12" or "12.5"');
  }
  return new D(raw);
}

export function parseInteger(value: unknown, field: string, min: number, max: number): number {
  const raw = required(value, field);
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < min || raw > max) {
    throw new FinanceEngineError('invalid_input', field, `must be a whole number from ${min} to ${max}`);
  }
  return raw;
}

export function oneOf<T extends string>(value: unknown, field: string, options: readonly T[]): T {
  const raw = required(value, field);
  if (!options.includes(raw as T)) {
    throw new FinanceEngineError('invalid_input', field, `must be one of ${options.join(', ')}`);
  }
  return raw as T;
}
