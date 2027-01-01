import { z } from 'zod';

/**
 * Rupee amounts as people type them (F-05). Text in, text out: an amount is never a floating point
 * number on the way (CLAUDE.md rule 2). Used by every amount box and by the server.
 *
 * "9000", "9,000", "1,00,000", "9000.5" and "₹ 9,000.00" are read. Anything that could mean two
 * things ("9,00", "9.000,00") is refused.
 */
export function parseMoney(typed: string): string | null {
  const m = /^(?:₹\s*)?(\d+|\d{1,3}(?:,\d{2,3})*,\d{3})(?:\.(\d{1,2}))?$/.exec(typed.trim());
  if (!m) return null;
  const rupees = m[1]!.replace(/,/g, '').replace(/^0+(?=\d)/, '');
  return rupees.length > 12 ? null : `${rupees}.${(m[2] ?? '').padEnd(2, '0')}`;
}

/** What a screen sends: the amount when it can be read, otherwise what was typed, which the server refuses with its reason. */
export const typedMoney = (typed: string): string => parseMoney(typed) ?? typed.trim();

/** An amount is readable and more than ₹0.00. */
export const isMoneyAboveZero = (typed: string): boolean => /[1-9]/.test(parseMoney(typed) ?? '');

/** Adds amounts in paise. One that cannot be read counts as nothing, so a running total never shows NaN. */
export function addMoney(amounts: string[]): string {
  const paise = amounts.reduce((t, a) => t + BigInt((parseMoney(a) ?? '0.00').replace('.', '')), 0n).toString().padStart(3, '0');
  return `${paise.slice(0, -2)}.${paise.slice(-2)}`;
}

/** An amount in a request, as text with two decimals. */
export const moneyString = z.preprocess(
  (v) => (typeof v === 'string' ? (parseMoney(v) ?? v) : v),
  z.string().regex(/^(0|[1-9]\d{0,11})\.\d{2}$/, 'Enter an amount such as 1500 or 1,500.00'),
);

/** Money that is taken, given or promised. */
export const moneyAbove = moneyString.refine(isMoneyAboveZero, 'Enter an amount above zero');

/** "1 loan", "2 loans", "1 person", "3 people" (F-17). `many` only when it is not one + s. */
export const counted = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** ₹1,02,300 or ₹1,02,300.50: paise only when there are any. Works on the text, so no digit is lost. */
export const rupees = (v: { toString(): string } | null | undefined): string => {
  if (v === null || v === undefined) return '—';
  const [, sign, whole = '0', paise = ''] = /^(-?)(\d+)(?:\.(\d+))?$/.exec(v.toString()) ?? [];
  const cents = paise.padEnd(2, '0').slice(0, 2);
  const grouped = whole.length > 3 ? `${whole.slice(0, -3).replace(/\B(?=(\d\d)+$)/g, ',')},${whole.slice(-3)}` : whole;
  return `${sign && /[1-9]/.test(v.toString()) ? '-' : ''}₹${grouped}${cents === '00' ? '' : `.${cents}`}`;
};

export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
/** 31 Dec 2026, from "2026-12-31". */
export const dateWords = (d: string): string => `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;
