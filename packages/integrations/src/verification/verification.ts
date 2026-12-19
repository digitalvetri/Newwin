/**
 * Verification provider interface (§8.7). One interface for the provider-backed checks (PAN and
 * credit bureau in Slice 5). Real adapters arrive once providers are chosen (Q-49, Q-50); until
 * then only the labelled mock and "off" exist, and production refuses the mock (guard.ts).
 */
export type ProviderCheck = 'pan' | 'credit_bureau';

export interface VerificationInput {
  check: ProviderCheck;
  /** Our own reference for the attempt, sent to the provider. Never an identity number. */
  attemptReference: string;
  fullName: string;
  dateOfBirth: string;
  /** PAN of the subject; bureau APIs need it. Not sent to providers that don't need it. */
  pan?: string;
  /** Mobile number of the subject; some bureau providers need it for consent. */
  mobile?: string;
  /** Gender, for name match hinting. 'female' / 'male' / 'other'. */
  gender?: string;
}

/** Outcomes as stored in verification_attempts.outcome. */
export type ProviderOutcome = 'verified' | 'no_match' | 'error' | 'timeout' | 'manual';

export interface CreditSummary {
  reference: string;
  /** Never filled in when the bureau gives none (§24.3 credit_reports). */
  score: number | null;
  scoreNote: string;
  activeLoanCount: number | null;
}

export interface VerificationResult {
  outcome: ProviderOutcome;
  providerReference: string | null;
  nameMatchScore: number | null;
  /** Already redacted: safe to store in result_summary (§24.3). */
  summary: Record<string, string | number | boolean | null>;
  errorCode: string | null;
  credit?: CreditSummary;
}

export interface VerificationProvider {
  readonly name: string;
  readonly isMock: boolean;
  verify(input: VerificationInput): Promise<VerificationResult>;
}

/** §8.7 scenarios. */
export const MOCK_SCENARIOS = ['match', 'name_mismatch', 'not_found', 'timeout', 'provider_error', 'no_history'] as const;
export type MockScenario = (typeof MOCK_SCENARIOS)[number];

/**
 * Labelled mock. It never invents a result that looks real: references start with MOCK-, a credit
 * score is always null, and the scenario is named in the summary (§8.7).
 */
export class MockVerificationProvider implements VerificationProvider {
  readonly isMock = true;
  constructor(
    readonly name: string,
    private readonly scenarioFor: (input: VerificationInput) => MockScenario = () => 'match',
  ) {}

  async verify(input: VerificationInput): Promise<VerificationResult> {
    const scenario = this.scenarioFor(input);
    const ref = `MOCK-${input.check.toUpperCase()}-${input.attemptReference.slice(0, 8)}`;
    const base = { mock: true, scenario, label: 'MOCK – NOT A REAL CHECK' } as const;
    switch (scenario) {
      case 'match':
      case 'no_history':
        return {
          outcome: 'verified',
          providerReference: ref,
          nameMatchScore: input.check === 'pan' ? 100 : null,
          summary: { ...base },
          errorCode: null,
          ...(input.check === 'credit_bureau'
            ? { credit: { reference: ref, score: null, scoreNote: 'MOCK – no real report', activeLoanCount: scenario === 'no_history' ? 0 : null } }
            : {}),
        };
      case 'name_mismatch':
        return { outcome: 'manual', providerReference: ref, nameMatchScore: 40, summary: { ...base }, errorCode: null };
      case 'not_found':
        return { outcome: 'no_match', providerReference: ref, nameMatchScore: null, summary: { ...base }, errorCode: 'not_found' };
      case 'timeout':
        return { outcome: 'timeout', providerReference: null, nameMatchScore: null, summary: { ...base }, errorCode: 'timeout' };
      case 'provider_error':
        return { outcome: 'error', providerReference: null, nameMatchScore: null, summary: { ...base }, errorCode: 'provider_error' };
    }
  }
}

/** Provider switched off: the API answers 503 provider_not_configured before calling this. */
export class ProviderNotConfiguredError extends Error {
  constructor(check: string) {
    super(`No provider is configured for ${check} checks`);
  }
}
