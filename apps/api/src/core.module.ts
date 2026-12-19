import { Global, Module } from '@nestjs/common';
import { DisabledMessaging, MockMessaging, MockVerificationProvider, MOCK_SCENARIOS, type MockScenario, type VerificationInput } from '@newwin/integrations';
import { AuditService } from './common/audit.service';
import { RateLimiter } from './common/rate-limit';
import { ScopeService } from './common/scope.service';
import { CONFIG, type AppConfig } from './config/config';
import { DATABASE } from './db/database';
import { MESSAGING } from './modules/auth/auth.service';
import { PasswordService } from './modules/auth/password.service';
import { SessionService } from './modules/auth/session.service';
import { SettingsService } from './modules/settings/settings.service';
import { CreditBureauRouter } from './modules/verifications/credit-bureau-router';
import { VERIFICATION_PROVIDERS, type VerificationProviders } from './modules/verifications/verifications.service';
import type { Database } from './db/database';

/**
 * DUMMY data picks a mock scenario by putting "mock:<scenario>" in the customer's name; anything
 * else is "match" (§8.7). Only the labelled mock reads this.
 */
function scenarioFor(input: VerificationInput): MockScenario {
  const m = /mock:([a-z_]+)/.exec(input.fullName);
  return m && (MOCK_SCENARIOS as readonly string[]).includes(m[1]!) ? (m[1] as MockScenario) : 'match';
}

/** Cross-cutting providers shared by every feature module. */
@Global()
@Module({})
export class CoreModule {
  static forRoot(config: AppConfig, db: Database) {
    return {
      module: CoreModule,
      providers: [
        { provide: CONFIG, useValue: config },
        { provide: DATABASE, useValue: db },
        { provide: MESSAGING, useValue: config.providers.messaging === 'mock' ? new MockMessaging() : new DisabledMessaging() },
        {
          provide: VERIFICATION_PROVIDERS,
          useFactory: (settings: SettingsService): VerificationProviders => ({
            pan: config.providers.pan === 'mock' ? new MockVerificationProvider('mock-pan', scenarioFor) : null,
            credit_bureau:
              config.providers.credit_bureau === 'mock'
                ? new CreditBureauRouter(settings, new MockVerificationProvider('mock-bureau', scenarioFor))
                : null,
          }),
          inject: [SettingsService],
        },
        AuditService,
        RateLimiter,
        ScopeService,
        SettingsService,
        SessionService,
        PasswordService,
      ],
      exports: [CONFIG, DATABASE, MESSAGING, VERIFICATION_PROVIDERS, AuditService, RateLimiter, ScopeService, SettingsService, SessionService, PasswordService],
    };
  }
}
