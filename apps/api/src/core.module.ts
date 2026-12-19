import { Global, Module } from '@nestjs/common';
import { DisabledMessaging, MockMessaging } from '@newwin/integrations';
import { AuditService } from './common/audit.service';
import { RateLimiter } from './common/rate-limit';
import { ScopeService } from './common/scope.service';
import { CONFIG, type AppConfig } from './config/config';
import { DATABASE } from './db/database';
import { MESSAGING } from './modules/auth/auth.service';
import { PasswordService } from './modules/auth/password.service';
import { SessionService } from './modules/auth/session.service';
import { SettingsService } from './modules/settings/settings.service';
import type { Database } from './db/database';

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
        AuditService,
        RateLimiter,
        ScopeService,
        SettingsService,
        SessionService,
        PasswordService,
      ],
      exports: [CONFIG, DATABASE, MESSAGING, AuditService, RateLimiter, ScopeService, SettingsService, SessionService, PasswordService],
    };
  }
}
