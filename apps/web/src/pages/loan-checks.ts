/**
 * What a loan product's required checks ask of the customer before they can run. The consent for
 * each check mirrors the server's verification_consent_purposes setting; the server stays the
 * judge and answers consent_required when one is missing.
 */
export const CONSENT_FOR: Record<string, string> = { aadhaar: 'aadhaar_verification', pan: 'pan_verification', credit_bureau: 'credit_bureau', voter_id: 'loan_processing', bank_account: 'loan_processing', business_document: 'loan_processing' };
export const CHECK_NAME: Record<string, string> = { aadhaar: 'Aadhaar', pan: 'PAN', credit_bureau: 'credit bureau', voter_id: 'voter ID', bank_account: 'bank account', business_document: 'business document' };

interface ProductChecks { loan_type: string; is_active: boolean; required_verifications: string[] }

/** Check types required by the active products (of one loan type, when given). Every loan needs the Aadhaar. */
export function requiredChecks(products: ProductChecks[], loanType?: string): string[] {
  return [...new Set(['aadhaar', ...products.filter((p) => p.is_active && (!loanType || p.loan_type === loanType)).flatMap((p) => p.required_verifications)])];
}

/** Consent purposes those checks need, beyond loan processing (asked for anyway), with the check each serves. */
export function neededConsents(checks: string[]): { purpose: string; check: string }[] {
  const out = new Map<string, string>();
  for (const c of checks) {
    const purpose = CONSENT_FOR[c];
    if (purpose && purpose !== 'loan_processing' && !out.has(purpose)) out.set(purpose, c);
  }
  return [...out].map(([purpose, check]) => ({ purpose, check }));
}
