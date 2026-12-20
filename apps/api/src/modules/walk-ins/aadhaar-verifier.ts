/**
 * Decides what happens to a submitted Aadhaar (decision 0022, replacing the DUMMY check of 0011).
 *
 * Verified without an admin only when all of these hold: UIDAI signed the QR, its name, date of
 * birth, gender and last four digits match the walk-in and the other side of the card, and the agent
 * confirmed that the person is the one in the QR's photo. Anything else goes to an admin, with the
 * reason. A result signed by the DUMMY test key is labelled so and is_mock = true; production cannot
 * have that key (rule 6).
 */
export type AadhaarCheckReason =
  | 'qr_genuine'
  | 'qr_check_off'
  | 'uploaded_before_check'
  | 'no_secure_qr_found'
  | 'not_aadhaar_qr'
  | 'old_qr'
  | 'qr_unreadable'
  | 'qr_not_genuine'
  | 'details_mismatch'
  | 'no_photo_in_qr'
  | 'photo_not_confirmed';

export interface AadhaarCheckResult {
  outcome: 'verified' | 'manual';
  method: 'offline_qr' | 'manual';
  provider: string;
  isMock: boolean;
  /** For the reviewer. Never contains a value from the card. */
  reason: AadhaarCheckReason;
  /** Names of the fields that differ, when they do. */
  mismatch: string[];
}

export interface CheckedSide {
  qr_found: boolean;
  qr_status: string | null;
  qr_is_test: boolean;
  qr_last4: string | null;
  printed_last4: string | null;
  qr_mismatch: string[] | null;
  photo_file_id: string | null;
}

export function checkAadhaar(sides: CheckedSide[], opts: { enabled: boolean; photoMatches: boolean }): AadhaarCheckResult {
  const manual = (reason: AadhaarCheckReason, mismatch: string[] = [], isMock = false): AadhaarCheckResult => ({ outcome: 'manual', method: 'manual', provider: isMock ? 'DUMMY-secure-qr' : 'uidai-secure-qr', isMock, reason, mismatch });
  if (!opts.enabled) return manual('qr_check_off');
  // Uploaded before decision 0022: the QR was blacked out then without being checked.
  if (sides.length > 0 && sides.every((s) => s.qr_status === null)) return manual('uploaded_before_check');
  // A side claiming to be signed by UIDAI but failing the check outweighs a genuine other side.
  if (sides.some((s) => s.qr_status === 'not_genuine')) return manual('qr_not_genuine');
  const genuine = sides.filter((s) => s.qr_status === 'genuine');
  if (genuine.length === 0) {
    const has = (status: string) => sides.some((s) => s.qr_status === status);
    if (has('old_format')) return manual('old_qr');
    if (has('unreadable')) return manual('qr_unreadable');
    if (has('not_aadhaar') || sides.some((s) => s.qr_found)) return manual('not_aadhaar_qr');
    return manual('no_secure_qr_found');
  }
  const isMock = genuine.some((s) => s.qr_is_test);
  const last4 = genuine[0]!.qr_last4;
  const mismatch = new Set(genuine.flatMap((s) => s.qr_mismatch ?? []));
  // The other side may be someone else's card.
  if (sides.some((s) => [s.qr_last4, s.printed_last4].some((d) => d !== null && d !== last4))) mismatch.add('aadhaar_last4');
  if (mismatch.size) return manual('details_mismatch', [...mismatch], isMock);
  if (!genuine.some((s) => s.photo_file_id)) return manual('no_photo_in_qr', [], isMock);
  if (!opts.photoMatches) return manual('photo_not_confirmed', [], isMock);
  return { outcome: 'verified', method: 'offline_qr', provider: isMock ? 'DUMMY-secure-qr' : 'uidai-secure-qr', isMock, reason: 'qr_genuine', mismatch: [] };
}
