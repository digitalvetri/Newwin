import type { PipeTransform } from '@nestjs/common';
import type { z } from 'zod';
import { AppError } from './errors';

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
