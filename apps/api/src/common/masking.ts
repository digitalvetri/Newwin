/**
 * Automatic masking for logs and audit rows (§29.2 "Logging"): 12-digit numbers (Aadhaar), PAN,
 * account-like numbers and phone numbers. CLAUDE.md rule 5: a full Aadhaar number is never logged.
 */

const PATTERNS: Array<[RegExp, (m: string) => string]> = [
  // Aadhaar: 12 digits, possibly grouped 4-4-4.
  [/\b\d{4}[ -]?\d{4}[ -]?\d{4}\b/g, (m) => `XXXXXXXX${m.replace(/\D/g, '').slice(-4)}`],
  // PAN: AAAAA9999A
  [/\b[A-Z]{5}\d{4}[A-Z]\b/g, (m) => `XXXXX${m.slice(5, 9)}X`],
  // Account numbers: 9 to 18 digits (after Aadhaar, so 12-digit runs are already masked).
  [/\b\d{11}\b|\b\d{13,18}\b|\b\d{9}\b/g, (m) => `${'X'.repeat(m.length - 4)}${m.slice(-4)}`],
  // Indian mobile numbers.
  [/\b[6-9]\d{9}\b/g, (m) => `XXXXXX${m.slice(-4)}`],
];

export function maskText(text: string): string {
  let out = text;
  for (const [re, fn] of PATTERNS) out = out.replace(re, fn);
  return out;
}

const SECRET_KEYS = /password|token|secret|recovery|otp|totp|cookie|authorization|mfa_code/i;
/** Identifier fields are UUIDs or codes, never personal numbers; masking them would corrupt references. */
const ID_KEYS = /(^|_)id$|_ids?$/;

/** Deep-masks a JSON-like value. Secret-looking keys are removed entirely. */
export function maskValue(value: unknown, depth = 0): unknown {
  if (depth > 8) return '[depth]';
  if (typeof value === 'string') return maskText(value);
  if (Array.isArray(value)) return value.map((v) => maskValue(v, depth + 1));
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SECRET_KEYS.test(k) ? '[removed]' : ID_KEYS.test(k) ? v : maskValue(v, depth + 1);
    }
    return out;
  }
  return value;
}
