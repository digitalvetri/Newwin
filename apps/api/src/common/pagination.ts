import { AppError } from './errors';

/**
 * Lists return `data` and `meta.next_cursor` (§27.1). The cursor is opaque to clients.
 * Slice 1 lists (users, branches, centers, agents, assignments, settings) are small and ordered by
 * a stable key, so the cursor carries an offset. The audit log uses keyset paging on its id.
 */
export interface Page {
  limit: number;
  offset: number;
}

export function decodeOffsetCursor(cursor: string | undefined, limit: number): Page {
  if (!cursor) return { limit, offset: 0 };
  try {
    const v = JSON.parse(Buffer.from(cursor, 'base64url').toString()) as { o?: unknown };
    if (typeof v.o === 'number' && Number.isInteger(v.o) && v.o >= 0) return { limit, offset: v.o };
  } catch {
    /* fall through */
  }
  throw new AppError(422, 'validation_failed', { errors: [{ field: 'cursor', message: 'This cursor is not valid' }] });
}

export const encodeOffsetCursor = (offset: number) => Buffer.from(JSON.stringify({ o: offset })).toString('base64url');

export function pageResult<T>(rows: T[], page: Page, total: number) {
  const hasMore = page.offset + rows.length < total;
  return {
    data: rows,
    meta: { next_cursor: hasMore ? encodeOffsetCursor(page.offset + rows.length) : null, total },
  };
}

/** A LIKE/ILIKE "contains" pattern with %, _ and \\ escaped, so user input cannot widen the match. */
export function likePattern(input: string): string {
  return `%${input.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** Finds a mobile number by a part of it. Who sees only masked numbers must know the whole one, or the hidden digits could be tried out. */
export function mobileLike(principal: { permissions: ReadonlySet<string> }, input: string): string {
  const digits = input.replace(/\s/g, '');
  if (principal.permissions.has('customer.mobile')) return likePattern(digits);
  return /^\d{10}$/.test(digits) ? digits : '-';
}
