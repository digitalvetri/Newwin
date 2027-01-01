import type { ArgumentMetadata, PipeTransform } from '@nestjs/common';
import { LIKE_AADHAAR } from '@newwin/contracts';
import { z } from 'zod';
import { looksLikeAadhaar } from '../modules/customers/identifiers';
import { AppError } from './errors';

/** What staff read when a rule has no words of its own. Never the library's English about types. */
export function plainMessage(i: z.core.$ZodRawIssue): string | undefined {
  const empty = i.input === undefined || i.input === null || i.input === '';
  const money = (v: unknown) => Number(v).toLocaleString('en-IN');
  switch (i.code) {
    case 'invalid_type': return empty ? 'Fill this in' : i.expected === 'int' ? 'Type a whole number' : i.expected === 'number' ? 'Type a number' : i.expected === 'date' ? 'Choose a date' : 'This is not in the right form';
    case 'invalid_value': case 'invalid_union': return empty ? 'Choose one' : 'Choose one from the list';
    case 'too_small':
      if (i.origin === 'string') return empty || i.minimum === 1 ? 'Fill this in' : `Type at least ${i.minimum} characters`;
      if (i.origin === 'array' || i.origin === 'set') return `Choose at least ${i.minimum}`;
      return `${i.inclusive === false ? 'It must be more than' : 'The least is'} ${money(i.minimum)}`;
    case 'too_big':
      if (i.origin === 'string') return `Too long. At most ${i.maximum} characters`;
      if (i.origin === 'array' || i.origin === 'set') return `At most ${i.maximum}`;
      return `${i.inclusive === false ? 'It must be less than' : 'The most is'} ${money(i.maximum)}`;
    case 'not_multiple_of': return 'Too many numbers after the point';
    case 'invalid_format':
      if (empty) return 'Fill this in';
      return i.format === 'date' ? 'Choose a real date' : i.format === 'datetime' ? 'Choose a date and time' : i.format === 'email' ? 'This is not an email address' : i.format === 'url' ? 'This is not a web address' : i.format === 'uuid' ? 'Choose one from the list' : 'This is not in the right form';
    default: return undefined;
  }
}
z.config({ customError: plainMessage });

/** Of a form that can be filled in two ways, what is wrong with the way that fits best, at its own boxes. */
const atBoxes = (issues: readonly z.core.$ZodIssue[], at: PropertyKey[] = []): { path: PropertyKey[]; issue: z.core.$ZodIssue }[] =>
  issues.flatMap((i) => {
    const path = [...at, ...i.path];
    const ways = i.code === 'invalid_union' ? i.errors.filter((e) => e.length > 0 && !e.some((x) => x.code === 'unrecognized_keys')) : [];
    const best = [...ways].sort((a, b) => a.length - b.length)[0];
    return best ? atBoxes(best, path) : [{ path, issue: i }];
  });

/** Boxes that hold another long number, or are never kept: an account, a transfer, a phone, a password. */
const OTHER_NUMBER = /(?<!door_)number|reference|phone|mobile|whatsapp|amount|_no$|_id$|upi|uuid|password|token|check|qr_text|file_name|^value$/;
const UUID = /[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi;
/** Every place where 12 digits may start, in groups of four or not. An amount with paise and a mobile after +91 are something else. */
const TWELVE = /(?<!\d|\d\.)(?<!\+(?=91[6-9]))(?=(\d{4}[\s.\-–—]{0,3}\d{4}[\s.\-–—]{0,3}\d{4})(?!\d|\.\d))/g;
/** Rule 5: the box where somebody typed a full Aadhaar number into words that would be kept. */
export function aadhaarAt(v: unknown, at: string[] = []): string | null {
  if (typeof v === 'string') return [...v.replace(UUID, '').matchAll(TWELVE)].some((m) => looksLikeAadhaar(m[1]!.replace(/\D/g, ''))) ? at.join('.') : null;
  if (v === null || typeof v !== 'object') return null;
  for (const [k, x] of Object.entries(v)) {
    const found = OTHER_NUMBER.test(k) ? null : aadhaarAt(x, [...at, k]);
    if (found !== null) return found;
  }
  return null;
}

/** Validates a body or query with a shared contract schema; unknown fields are refused (§29.2). */
export class ZodPipe<S extends z.ZodType> implements PipeTransform<unknown, z.infer<S>> {
  constructor(private readonly schema: S) {}

  transform(value: unknown, meta?: ArgumentMetadata): z.infer<S> {
    const result = this.schema.safeParse(value ?? {});
    if (result.success) {
      const field = meta?.type === 'body' ? aadhaarAt(result.data) : null;
      if (field !== null) throw new AppError(422, 'full_aadhaar_refused', { errors: [{ field, message: LIKE_AADHAAR }] });
      return result.data;
    }
    throw new AppError(422, 'validation_failed', {
      errors: atBoxes(result.error.issues).map(({ path, issue: i }) => ({
        field: path.join('.') || (i.code === 'unrecognized_keys' ? (i as { keys?: string[] }).keys?.join(', ') ?? '' : ''),
        message: i.code === 'unrecognized_keys' ? 'This field is not accepted' : i.message,
      })),
    });
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Path IDs that are not UUIDs cannot exist, so they are reported as 404, the same as any unknown ID. */
export class UuidParam implements PipeTransform<string, string> {
  transform(value: string): string {
    if (!UUID_RE.test(value)) throw new AppError(404, 'not_found');
    return value.toLowerCase();
  }
}
