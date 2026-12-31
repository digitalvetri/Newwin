import type { SecondIdType } from '@newwin/contracts';
import { AppError, invalid } from '../../common/errors';

/**
 * Identity numbers (§8.3, §27.9). Aadhaar: only the last four digits are ever accepted; the full
 * number is refused before it reaches any log or table (CLAUDE.md rule 5). Every other ID is
 * stored encrypted with a keyed hash (blind index) for duplicate checks and a masked copy for display.
 */
export type IdType = 'aadhaar' | SecondIdType;

export interface NormalizedId {
  idType: IdType;
  masked: string;
  /** Plain value to encrypt and index. Null for Aadhaar, which is never stored in full. */
  plain: string | null;
}

export const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

/** The check digit UIDAI uses (Verhoeff). 12 digits that pass it and do not start with 0 or 1 may be an Aadhaar number. */
export function looksLikeAadhaar(v: string): boolean {
  const d = v.replace(/[\s-]/g, '');
  if (!/^[2-9]\d{11}$/.test(d)) return false;
  const mul = [[0,1,2,3,4,5,6,7,8,9],[1,2,3,4,0,6,7,8,9,5],[2,3,4,0,1,7,8,9,5,6],[3,4,0,1,2,8,9,5,6,7],[4,0,1,2,3,9,5,6,7,8],[5,9,8,7,6,0,4,3,2,1],[6,5,9,8,7,1,0,4,3,2],[7,6,5,9,8,2,1,0,4,3],[8,7,6,5,9,3,2,1,0,4],[9,8,7,6,5,4,3,2,1,0]];
  const per = [[0,1,2,3,4,5,6,7,8,9],[1,5,7,6,2,8,3,0,9,4],[5,8,0,3,7,9,6,1,4,2],[8,9,1,6,0,4,3,5,2,7],[9,4,5,3,1,2,6,8,7,0],[4,2,8,6,5,7,3,9,0,1],[2,7,9,3,8,0,6,4,1,5],[7,0,4,6,9,1,3,2,5,8]];
  return [...d].reverse().reduce((c, n, i) => mul[c]![per[i % 8]![Number(n)]!]!, 0) === 0;
}

const hide = (v: string) => `${'X'.repeat(Math.max(0, v.length - 4))}${v.slice(-4)}`;

/** Only the shape is checked where the issuer publishes no rule New Win has seen; reading a card is not verifying it. */
const SHAPE: Record<Exclude<SecondIdType, 'pan'>, { re: RegExp; say: string }> = {
  voter_id: { re: /^[A-Z0-9]{6,20}$/, say: 'Enter the Voter ID number as printed' },
  driving_licence: { re: /^[A-Z]{2}\d{2}[A-Z0-9]{5,14}$/, say: 'Enter the licence number as printed, such as TN37 20110001234' },
  ration_card: { re: /^[A-Z0-9/]{6,20}$/, say: 'Enter the ration card number as printed' },
  passport: { re: /^[A-Z]\d{7}$/, say: 'Enter the passport number, one letter and seven digits' },
};

export function normalizeIdentifier(idType: IdType, raw: string): NormalizedId {
  const compact = raw.replace(/[\s-]/g, '').toUpperCase();
  if (idType === 'aadhaar') {
    if (/^\d{12}$/.test(compact)) throw new AppError(422, 'full_aadhaar_refused', { errors: [{ field: 'value', message: 'Enter only the last four digits' }] });
    if (!/^\d{4}$/.test(compact)) throw invalid('value', 'Enter the last four digits of the Aadhaar number');
    return { idType, masked: `XXXXXXXX${compact}`, plain: null };
  }
  // Rule 5: an Aadhaar number typed into the wrong box is never kept.
  if (looksLikeAadhaar(compact)) throw new AppError(422, 'full_aadhaar_refused', { errors: [{ field: 'number', message: 'This looks like an Aadhaar number. Do not type it here' }] });
  if (idType === 'pan') {
    if (!PAN_RE.test(compact)) throw invalid('number', 'Enter a PAN such as ABCDE1234F');
    return { idType, masked: `XXXXX${compact.slice(5, 9)}X`, plain: compact };
  }
  if (!SHAPE[idType].re.test(compact)) throw invalid('number', SHAPE[idType].say);
  return { idType, masked: hide(compact), plain: compact };
}

/** Casefolds, strips punctuation, removes single-letter tokens (initials), keeps only [a-z] words. */
function tokenize(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2);
}

/** Damerau-Levenshtein distance; small since names are short. */
function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const m: number[][] = Array.from({ length: a.length + 1 }, () => Array(b.length + 1).fill(0));
  for (let i = 0; i <= a.length; i++) m[i]![0] = i;
  for (let j = 0; j <= b.length; j++) m[0]![j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      m[i]![j] = Math.min(m[i - 1]![j]! + 1, m[i]![j - 1]! + 1, m[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) m[i]![j] = Math.min(m[i]![j]!, m[i - 2]![j - 2]! + 1);
    }
  }
  return m[a.length]![b.length]!;
}

/** Whether two spellings are the same person's name. Single letters (initials) do not count. */
export function nameSimilarity(a: string, b: string): 'match' | 'partial' | 'mismatch' {
  const ta = tokenize(a);
  const tb = tokenize(b);
  if (!ta.length || !tb.length) return 'mismatch';
  // Require every token in the shorter name to appear (exactly or with a small typo) in the longer name.
  const [short, long] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  let exact = 0;
  let close = 0;
  for (const w of short) {
    if (long.includes(w)) exact += 1;
    else if (long.some((x) => editDistance(x, w) <= Math.max(1, Math.floor(w.length / 4)))) close += 1;
  }
  const covered = exact + close;
  if (covered === short.length && close === 0) return 'match';
  if (covered >= Math.max(1, short.length - 1)) return 'partial';
  return 'mismatch';
}
