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
