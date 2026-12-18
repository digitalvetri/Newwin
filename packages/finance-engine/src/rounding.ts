import type { Decimal } from 'decimal.js';
import { D, type Dec } from './decimal.js';
import { oneOf, parseMoney, required } from './validate.js';

export const ROUNDING_MODES = ['half_up', 'half_even', 'up', 'down'] as const;
export type RoundingMode = (typeof ROUNDING_MODES)[number];

/** A rounding policy: round to a multiple of `unit` (for example "1" or "0.01") in `mode`. */
export interface Rounding {
  readonly unit: string;
  readonly mode: RoundingMode;
}

export interface CheckedRounding {
  readonly unit: Dec;
  readonly mode: Decimal.Rounding;
}

const MODE: Record<RoundingMode, Decimal.Rounding> = {
  half_up: D.ROUND_HALF_UP,
  half_even: D.ROUND_HALF_EVEN,
  up: D.ROUND_UP,
  down: D.ROUND_DOWN,
};

export function checkRounding(value: Rounding | undefined, field: string): CheckedRounding {
  const rounding = required(value, field);
  return {
    unit: parseMoney(rounding.unit, `${field}.unit`, false),
    mode: MODE[oneOf(rounding.mode, `${field}.mode`, ROUNDING_MODES)],
  };
}

export function roundTo(value: Dec, rounding: CheckedRounding): Dec {
  return value.div(rounding.unit).toDecimalPlaces(0, rounding.mode).mul(rounding.unit);
}
