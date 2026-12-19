/**
 * Decides what happens to a submitted Aadhaar (decision 0011).
 *
 * Automatic verification needs UIDAI's secure QR format and the signing certificate in use. UIDAI
 * publishes neither the byte format nor which of its listed certificates signs current QR codes,
 * and the Secure QR certificates it lists have expired. Rule 1 forbids guessing a format, so no
 * signature check exists yet: every submission goes to an admin for manual review. See
 * docs/later.md ("Aadhaar secure QR signature check").
 *
 * The result is labelled DUMMY and is_mock = true, so it is never mistaken for a UIDAI check, and
 * PROVIDER_AADHAAR=mock cannot start in production (CLAUDE.md rule 6).
 */
export type AadhaarCheckOutcome = 'verified' | 'failed' | 'manual';

export interface AadhaarCheckResult {
  outcome: AadhaarCheckOutcome;
  provider: string;
  isMock: boolean;
  /** Short reason for the reviewer. Never contains digits of the number. */
  reason: 'qr_signature_check_not_available' | 'no_secure_qr_found';
}

export interface AadhaarVerifier {
  check(input: { qrFound: boolean }): AadhaarCheckResult;
}

export class DummyAadhaarVerifier implements AadhaarVerifier {
  check(input: { qrFound: boolean }): AadhaarCheckResult {
    return {
      outcome: 'manual',
      provider: 'DUMMY-offline-qr',
      isMock: true,
      reason: input.qrFound ? 'qr_signature_check_not_available' : 'no_secure_qr_found',
    };
  }
}
