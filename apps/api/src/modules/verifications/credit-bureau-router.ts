import { Logger } from '@nestjs/common';
import {
  MockVerificationProvider,
  SurepassCreditBureauProvider,
  type SurepassBureau,
  type VerificationInput,
  type VerificationProvider,
  type VerificationResult,
} from '@newwin/integrations';
import type { SettingsService } from '../settings/settings.service';

/**
 * Routes credit_bureau checks to whichever provider admin has configured in Settings → Integrations.
 * Reads settings on every call so flipping the provider / credentials takes effect without a restart.
 * Falls back to the labelled mock when no provider is enabled.
 */
export class CreditBureauRouter implements VerificationProvider {
  readonly isMock = false;
  readonly name = 'credit_bureau_router';
  private readonly log = new Logger('CreditBureauRouter');

  constructor(private readonly settings: SettingsService, private readonly fallback: MockVerificationProvider) {}

  async verify(input: VerificationInput): Promise<VerificationResult> {
    const enabled = await this.safeGet<boolean>('integration_credit_bureau_enabled');
    const providerKey = await this.safeGet<string>('integration_credit_bureau_provider');
    if (!enabled || !providerKey || providerKey === 'none') {
      return this.fallback.verify(input);
    }
    if (providerKey.startsWith('surepass_')) {
      const bureau = providerKey.slice('surepass_'.length) as SurepassBureau;
      if (bureau !== 'cibil' && bureau !== 'experian' && bureau !== 'equifax') {
        return this.errorResult('provider_misconfigured', `Unsupported SurePass bureau: ${bureau}`);
      }
      const apiKey = await this.safeGet<string>('integration_credit_bureau_api_key');
      if (!apiKey) return this.errorResult('provider_misconfigured', 'Credit bureau API key is not configured');
      const baseUrl = (await this.safeGet<string>('integration_credit_bureau_base_url')) || 'https://kyc-api.surepass.io';
      const provider = new SurepassCreditBureauProvider({ bureau, baseUrl, apiKey });
      return provider.verify(input);
    }
    this.log.warn(`Credit bureau provider '${providerKey}' is set but no adapter exists for it; falling back to mock`);
    return this.fallback.verify(input);
  }

  private async safeGet<T>(key: string): Promise<T | null> {
    try {
      return await this.settings.getOrNull<T>(key as never);
    } catch (e) {
      this.log.warn(`Could not read setting ${key}: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    }
  }

  private errorResult(code: string, message: string): VerificationResult {
    return {
      outcome: 'error',
      providerReference: null,
      nameMatchScore: null,
      summary: { label: 'credit bureau router', error: message.slice(0, 500) },
      errorCode: code,
    };
  }
}
