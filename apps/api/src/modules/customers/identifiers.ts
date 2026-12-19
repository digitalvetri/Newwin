import { AppError, invalid } from '../../common/errors';

/**
 * Identity numbers (§8.3, §27.9). Aadhaar: only the last four digits are ever accepted; the full
 * number is refused before it reaches any log or table (CLAUDE.md rule 5). PAN and Voter ID are
 * stored encrypted with a keyed hash (blind index) for duplicate checks and a masked copy for display.
 */
export type IdType = 'aadhaar' | 'pan' | 'voter_id';

export interface NormalizedId {
  idType: IdType;
  masked: string;
  /** Plain value to encrypt and index. Null for Aadhaar, which is never stored in full. */
  plain: string | null;
}

export const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

export function normalizeIdentifier(idType: IdType, raw: string): NormalizedId {
  const compact = raw.replace(/[\s-]/g, '').toUpperCase();
  if (idType === 'aadhaar') {
    if (/^\d{12}$/.test(compact)) throw new AppError(422, 'full_aadhaar_refused', { errors: [{ field: 'value', message: 'Enter only the last four digits' }] });
    if (!/^\d{4}$/.test(compact)) throw invalid('value', 'Enter the last four digits of the Aadhaar number');
    return { idType, masked: `XXXXXXXX${compact}`, plain: null };
  }
  if (idType === 'pan') {
    if (!PAN_RE.test(compact)) throw invalid('value', 'Enter a PAN such as ABCDE1234F');
    return { idType, masked: `XXXXX${compact.slice(5, 9)}X`, plain: compact };
  }
  // The EPIC number format is not given in the spec, so only a shape check is applied (Q-49 covers checks).
  if (!/^[A-Z0-9]{6,20}$/.test(compact)) throw invalid('value', 'Enter the Voter ID number as printed');
  return { idType, masked: `${'X'.repeat(compact.length - 4)}${compact.slice(-4)}`, plain: compact };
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

function nameSimilarity(a: string, b: string): 'match' | 'partial' | 'mismatch' {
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

function fatherSimilarity(a: string | null, b: string | null): 'match' | 'partial' | 'mismatch' | 'skipped' {
  if (!a || !b) return 'skipped';
  const s = nameSimilarity(a, b);
  return s;
}

export interface PanMatchInput {
  name: string;
  dob: string;
  father: string | null;
}

export interface PanMatchOutput {
  name_match: 'match' | 'partial' | 'mismatch';
  dob_match: 'match' | 'mismatch';
  father_name_match: 'match' | 'partial' | 'mismatch' | 'skipped';
  verdict: 'match' | 'review_needed' | 'mismatch';
  reasons: string[];
}

/**
 * Compare PAN-card demographics to the customer's current record (which came from Aadhaar). Name and
 * DOB must match within tolerance; father is a weak signal. Address is never compared — people move.
 */
export function matchPanAgainstCustomer(pan: PanMatchInput, customer: PanMatchInput): PanMatchOutput {
  const name_match = nameSimilarity(pan.name, customer.name);
  const dobPan = String(pan.dob).slice(0, 10);
  const dobCust = String(customer.dob).slice(0, 10);
  const dob_match: 'match' | 'mismatch' = dobPan === dobCust ? 'match' : 'mismatch';
  const father_name_match = fatherSimilarity(pan.father, customer.father);

  const reasons: string[] = [];
  if (name_match === 'partial') reasons.push('Name differs slightly between PAN and Aadhaar');
  if (name_match === 'mismatch') reasons.push('Name on PAN does not match the Aadhaar name');
  if (dob_match === 'mismatch') reasons.push(`DOB mismatch: PAN ${dobPan} vs Aadhaar ${dobCust}`);
  if (father_name_match === 'mismatch') reasons.push('Father/guardian name on PAN does not match');

  const verdict: 'match' | 'review_needed' | 'mismatch' =
    name_match === 'mismatch' || dob_match === 'mismatch'
      ? 'mismatch'
      : name_match === 'partial' || father_name_match === 'mismatch' || father_name_match === 'partial'
      ? 'review_needed'
      : 'match';

  return { name_match, dob_match, father_name_match, verdict, reasons };
}
