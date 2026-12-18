import { Decimal } from 'decimal.js';

/**
 * The engine's own Decimal: 50 significant digits for every intermediate step, so rounding happens
 * only where a policy says it does (CLAUDE.md rule 2: no floating point).
 */
export const D = Decimal.clone({ precision: 50, rounding: Decimal.ROUND_HALF_UP, toExpNeg: -60, toExpPos: 60 });
export type Dec = Decimal;

export const ZERO = new D(0);

export function money(value: Dec): string {
  return value.toFixed(2);
}

export function sum(values: readonly Dec[]): Dec {
  return values.reduce<Dec>((acc, v) => acc.plus(v), ZERO);
}
