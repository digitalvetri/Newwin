import type { PipeTransform } from '@nestjs/common';
import { z } from 'zod';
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

/** Validates a body or query with a shared contract schema; unknown fields are refused (§29.2). */
export class ZodPipe<S extends z.ZodType> implements PipeTransform<unknown, z.infer<S>> {
  constructor(private readonly schema: S) {}

  transform(value: unknown): z.infer<S> {
    const result = this.schema.safeParse(value ?? {});
    if (result.success) return result.data;
    throw new AppError(422, 'validation_failed', {
      errors: result.error.issues.map((i) => ({
        field: i.path.join('.') || (i.code === 'unrecognized_keys' ? (i as { keys?: string[] }).keys?.join(', ') ?? '' : ''),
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
