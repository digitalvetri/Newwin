export type FinanceErrorCode =
  /** A required input or policy value was not given. The engine never supplies a default. */
  | 'missing_value'
  /** A value was given but is malformed or out of range. */
  | 'invalid_input'
  /** The rounding policy would make a part of the schedule negative for this loan. */
  | 'rounding_unfit'
  /** A payment is above what is due and no policy allows the excess. */
  | 'excess_payment_refused'
  /** The calendar leaves no working day to move a due date to. */
  | 'calendar_unusable';

/** Every failure of the engine is one of these: nothing fails silently (CLAUDE.md rule 8). */
export class FinanceEngineError extends Error {
  constructor(
    readonly code: FinanceErrorCode,
    readonly field: string,
    detail: string,
  ) {
    super(`${code} (${field}): ${detail}`);
    this.name = 'FinanceEngineError';
  }
}
