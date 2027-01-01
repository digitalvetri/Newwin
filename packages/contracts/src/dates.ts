import { z } from 'zod';

const real = (v: string) => { const t = Date.parse(`${v}T00:00:00Z`); return !Number.isNaN(t) && new Date(t).toISOString().startsWith(v); };
/** A day of the calendar. A date box also takes the years 26 and 20026, which nobody means. One reason at a time. */
export const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, { message: 'Choose a date', abort: true })
  .refine(real, { message: 'Choose a real date', abort: true })
  .refine((v) => v >= '1900' && v < '2100', { message: 'Check the year', abort: true });
export const pastDate = isoDate.refine((v) => v < new Date().toISOString().slice(0, 10), 'Must be in the past');
