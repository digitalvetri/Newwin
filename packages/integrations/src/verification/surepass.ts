import type {
  CreditSummary,
  ProviderOutcome,
  VerificationInput,
  VerificationProvider,
  VerificationResult,
} from './verification.js';

/** Which bureau to pull through SurePass's wrapper. */
export type SurepassBureau = 'equifax' | 'experian' | 'cibil';

export interface SurepassCreditBureauConfig {
  bureau: SurepassBureau;
  baseUrl: string;
  apiKey: string;
  /** Request timeout in milliseconds. */
  timeoutMs?: number;
}

const ENDPOINTS: Record<SurepassBureau, string> = {
  equifax: '/api/v1/credit-report-equifax/credit-report',
  experian: '/api/v1/credit-report-experian/credit-report',
  cibil: '/api/v1/credit-report-cibil/credit-report',
};

const CONSENT_TEXT =
  'I hereby give my consent to the lender to use my demographic details, including PAN and mobile number, to pull my credit report from the credit bureau through its authorised technology partner.';

/**
 * SurePass credit-bureau adapter. Calls the SurePass hosted KYC API (https://surepass.io) which
 * wraps CIBIL / Experian / Equifax pulls. Caller is responsible for consent capture; this adapter
 * only sends the pull. Secrets are injected by the caller — never stored inside the adapter.
 *
 * Response shapes vary slightly across bureaus; we extract the credit score and a small redacted
 * summary (never the full report body) for storage.
 */
export class SurepassCreditBureauProvider implements VerificationProvider {
  readonly isMock = false;
  readonly name: string;

  constructor(private readonly config: SurepassCreditBureauConfig) {
    this.name = `surepass_${config.bureau}`;
  }

  async verify(input: VerificationInput): Promise<VerificationResult> {
    if (input.check !== 'credit_bureau') {
      return this.errorResult('wrong_check', 'The SurePass credit bureau adapter only handles credit_bureau checks');
    }
    if (!input.pan || !/^[A-Z]{5}\d{4}[A-Z]$/.test(input.pan.trim().toUpperCase())) {
      return this.errorResult('missing_pan', 'A valid PAN is needed for a credit bureau pull');
    }
    const baseUrl = this.config.baseUrl.replace(/\/$/, '');
    const url = `${baseUrl}${ENDPOINTS[this.config.bureau]}`;
    const body = {
      name: input.fullName,
      pan: input.pan.trim().toUpperCase(),
      ...(input.mobile ? { mobile: input.mobile } : {}),
      ...(input.dateOfBirth ? { date_of_birth: input.dateOfBirth } : {}),
      ...(input.gender ? { gender: input.gender === 'female' ? 'F' : input.gender === 'male' ? 'M' : 'O' } : {}),
      consent: 'Y',
      consent_text: CONSENT_TEXT,
      client_id: input.attemptReference,
    };
    let response: Response;
    try {
      response = await this.fetchWithTimeout(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          authorization: `Bearer ${this.config.apiKey}`,
        },
        body: JSON.stringify(body),
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return this.errorResult(/aborted|timeout/i.test(msg) ? 'timeout' : 'network_error', msg);
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      return this.errorResult('bad_response', `SurePass returned status ${response.status} without a JSON body`);
    }
    if (!response.ok) {
      const providerMessage = this.pickString(payload, ['message', 'error', 'detail']) ?? `SurePass returned HTTP ${response.status}`;
      const code = response.status === 404 ? 'not_found' : response.status === 429 ? 'rate_limited' : `http_${response.status}`;
      const outcome: ProviderOutcome = response.status === 404 ? 'no_match' : 'error';
      return {
        outcome,
        providerReference: null,
        nameMatchScore: null,
        summary: { label: `SurePass / ${this.config.bureau}`, bureau: this.config.bureau, http_status: response.status, provider_message: providerMessage.slice(0, 500) },
        errorCode: code,
      };
    }
    return this.mapOk(payload);
  }

  private mapOk(payload: unknown): VerificationResult {
    const data = this.pickObject(payload, 'data') ?? (typeof payload === 'object' && payload !== null ? (payload as Record<string, unknown>) : {});
    const reference = this.pickString(data, ['client_id', 'reference_id', 'pan']) ?? null;
    const scoreRaw = this.pickNumeric(data, ['credit_score', 'score', 'cibil_score', 'experian_score', 'equifax_score']);
    const scoreNote = this.pickString(data, ['score_name', 'score_type']) ?? `SurePass / ${this.config.bureau}`;
    const activeLoanCount = this.pickNumeric(data, ['active_loan_count', 'active_accounts', 'open_accounts']);
    const payments = this.pickNumeric(data, ['total_monthly_payment_amount', 'monthly_payment_amount', 'total_emi', 'monthly_obligation']);
    const late = this.pickNumeric(data, ['overdue_accounts', 'overdue_account_count', 'late_accounts', 'delinquent_accounts']);
    const noHistory = scoreRaw === null;
    const credit: CreditSummary | undefined =
      scoreRaw === null && activeLoanCount === null && !reference
        ? undefined
        : {
            reference: reference ?? `SUREPASS-${this.config.bureau.toUpperCase()}`,
            score: scoreRaw === null ? null : Math.round(scoreRaw),
            scoreNote,
            activeLoanCount: activeLoanCount === null ? null : Math.max(0, Math.round(activeLoanCount)),
            monthlyPayments: payments === null ? null : Math.max(0, payments).toFixed(2),
            lateLoanCount: late === null ? null : Math.max(0, Math.round(late)),
          };
    return {
      outcome: noHistory ? 'no_match' : 'verified',
      providerReference: reference,
      nameMatchScore: null,
      summary: {
        label: `SurePass / ${this.config.bureau}`,
        bureau: this.config.bureau,
        score: scoreRaw === null ? null : Math.round(scoreRaw),
        score_note: scoreNote,
        active_loans: activeLoanCount === null ? null : Math.max(0, Math.round(activeLoanCount)),
      },
      errorCode: null,
      ...(credit ? { credit } : {}),
    };
  }

  private async fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
    const timeout = this.config.timeoutMs ?? 20_000;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      return await fetch(url, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  private errorResult(code: string, message: string): VerificationResult {
    return {
      outcome: 'error',
      providerReference: null,
      nameMatchScore: null,
      summary: { label: `SurePass / ${this.config.bureau}`, bureau: this.config.bureau, error: message.slice(0, 500) },
      errorCode: code,
    };
  }

  private pickString(payload: unknown, keys: string[]): string | null {
    if (!payload || typeof payload !== 'object') return null;
    const obj = payload as Record<string, unknown>;
    for (const k of keys) {
      const v = obj[k];
      if (typeof v === 'string' && v.trim()) return v.trim();
    }
    return null;
  }

  private pickNumeric(payload: unknown, keys: string[]): number | null {
    if (!payload || typeof payload !== 'object') return null;
    const obj = payload as Record<string, unknown>;
    for (const k of keys) {
      const v = obj[k];
      if (typeof v === 'number' && Number.isFinite(v)) return v;
      if (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim())) return Number(v.trim());
    }
    return null;
  }

  private pickObject(payload: unknown, key: string): Record<string, unknown> | null {
    if (!payload || typeof payload !== 'object') return null;
    const v = (payload as Record<string, unknown>)[key];
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
  }
}
