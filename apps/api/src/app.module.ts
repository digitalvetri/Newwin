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
import { ConsentsController } from './modules/consents/consents.controller';
import { ConsentsService } from './modules/consents/consents.service';
import { PdfClient } from './modules/templates/pdf.client';
import { TemplatesController } from './modules/templates/templates.controller';
import { TemplatesService } from './modules/templates/templates.service';
import { CustomersController } from './modules/customers/customers.controller';
import { CustomersService } from './modules/customers/customers.service';
import { AadhaarMaskCheck } from './modules/files/aadhaar-check';
import { FileStorage } from './modules/files/file-storage';
import { FilesController } from './modules/files/files.controller';
import { FilesService } from './modules/files/files.service';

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

@Module({ controllers: [FilesController], providers: [FilesService, FileStorage, AadhaarMaskCheck], exports: [FilesService] })
class FilesModule {}

@Module({ imports: [FilesModule], controllers: [CustomersController], providers: [CustomersService] })
class CustomersModule {}

@Module({ imports: [FilesModule], controllers: [ConsentsController], providers: [ConsentsService] })
class ConsentsModule {}

@Module({ imports: [FilesModule], controllers: [TemplatesController], providers: [TemplatesService, PdfClient] })
class TemplatesModule {}

/** Modular monolith (§26.1, §26.3). Slice 1: auth, users, organization, agents, settings, audit. Slice 3: files, customers, consents. Slice 4: templates. */
@Module({})
export class AppModule {
  static forRoot(config: AppConfig, db: Database): DynamicModule {
    return {
      module: AppModule,
      imports: [CoreModule.forRoot(config, db), DiscoveryModule, AuthModule, UsersModule, OrganizationModule, AgentsModule, SettingsModule, FilesModule, CustomersModule, ConsentsModule, TemplatesModule],
      providers: [
        { provide: APP_GUARD, useClass: AccessGuard },
        { provide: APP_FILTER, useClass: ProblemFilter },
      ],
    };
  }
}
