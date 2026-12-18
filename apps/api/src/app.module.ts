import { Module, type DynamicModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, DiscoveryModule } from '@nestjs/core';
import { AccessGuard } from './common/access.guard';
import { ProblemFilter } from './common/problem.filter';
import type { AppConfig } from './config/config';
import { CoreModule } from './core.module';
import type { Database } from './db/database';
import { AgentsController } from './modules/agents/agents.controller';
import { AgentsService } from './modules/agents/agents.service';
import { AuthController } from './modules/auth/auth.controller';
import { AuthService } from './modules/auth/auth.service';
import { OrganizationController } from './modules/organization/organization.controller';
import { OrganizationService } from './modules/organization/organization.service';
import { SettingsController } from './modules/settings/settings.controller';
import { UsersController } from './modules/users/users.controller';
import { UsersService } from './modules/users/users.service';

@Module({ controllers: [AuthController], providers: [AuthService] })
class AuthModule {}

@Module({ controllers: [UsersController], providers: [UsersService], exports: [UsersService] })
class UsersModule {}

@Module({ controllers: [OrganizationController], providers: [OrganizationService] })
class OrganizationModule {}

@Module({ imports: [UsersModule], controllers: [AgentsController], providers: [AgentsService] })
class AgentsModule {}

@Module({ controllers: [SettingsController] })
class SettingsModule {}

/** Modular monolith (§26.1, §26.3). Slice 1 modules: auth, users, organization, agents, settings, audit. */
@Module({})
export class AppModule {
  static forRoot(config: AppConfig, db: Database): DynamicModule {
    return {
      module: AppModule,
      imports: [CoreModule.forRoot(config, db), DiscoveryModule, AuthModule, UsersModule, OrganizationModule, AgentsModule, SettingsModule],
      providers: [
        { provide: APP_GUARD, useClass: AccessGuard },
        { provide: APP_FILTER, useClass: ProblemFilter },
      ],
    };
  }
}
