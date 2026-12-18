import { ERROR_TITLES, type ErrorCode, type FieldError } from '@newwin/contracts';

/** An expected failure with a status and a code from §27.1. Thrown by services; rendered by ProblemFilter. */
export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    readonly options: { errors?: FieldError[]; detail?: string; headers?: Record<string, string>; existingCustomerId?: string } = {},
  ) {
    super(options.detail ?? ERROR_TITLES[code]);
  }
}

export const notFound = () => new AppError(404, 'not_found');
export const forbidden = () => new AppError(403, 'forbidden');
export const conflict = (code: ErrorCode, detail?: string) => new AppError(409, code, { detail });
export const invalid = (field: string, message: string) =>
  new AppError(422, 'validation_failed', { errors: [{ field, message }] });

/** PostgreSQL error with the fields we map; see https://www.postgresql.org/docs/16/errcodes-appendix.html */
export interface PgError {
  code?: string;
  constraint?: string;
  message: string;
}

export function isUniqueViolation(err: unknown, constraint?: string): boolean {
  const e = err as PgError;
  return e?.code === '23505' && (constraint === undefined || e.constraint === constraint);
}
