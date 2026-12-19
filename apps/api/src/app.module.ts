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
import { ProductsController } from './modules/products/products.controller';
import { GroupsController } from './modules/groups/groups.controller';
import { GroupsService } from './modules/groups/groups.service';
import { ApplicationsController } from './modules/applications/applications.controller';
import { ApplicationsService } from './modules/applications/applications.service';
import { SecureQrService } from './modules/verifications/secure-qr.service';
import { UidaiOfflineEkycService } from './modules/verifications/uidai.service';
import { VerificationsController } from './modules/verifications/verifications.controller';
import { VerificationsService } from './modules/verifications/verifications.service';
import { ApprovalsController } from './modules/applications/approvals.controller';
import { ApprovalsService } from './modules/applications/approvals.service';
import { DisbursementsController } from './modules/disbursements/disbursements.controller';
import { DisbursementsService } from './modules/disbursements/disbursements.service';
import { DocumentsController } from './modules/documents/documents.controller';
import { DocumentsService } from './modules/documents/documents.service';
import { LoansController } from './modules/loans/loans.controller';
import { LoansService } from './modules/loans/loans.service';
import { PoliciesController } from './modules/policies/policies.controller';
import { PoliciesService } from './modules/policies/policies.service';
import { ReconciliationController } from './modules/reconciliation/reconciliation.controller';
import { IdempotencyService } from './common/idempotency.service';
import { CollectionsController, OverdueController, ReceiptsController, ReversalsController } from './modules/collections/collections.controller';
import { CollectionsService } from './modules/collections/collections.service';
import { DashboardController, JobsController, ReportsController } from './modules/reports/reports.controller';
import { DashboardService } from './modules/reports/dashboard.service';
import { ExportsService } from './modules/reports/exports.service';
import { ReportsService } from './modules/reports/reports.service';
import { OverdueService } from './modules/collections/overdue.service';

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

@Module({ controllers: [FilesController], providers: [FilesService, FileStorage, AadhaarMaskCheck], exports: [FilesService, FileStorage] })
class FilesModule {}

@Module({ imports: [FilesModule], controllers: [CustomersController], providers: [CustomersService] })
class CustomersModule {}

@Module({ imports: [FilesModule], controllers: [ConsentsController], providers: [ConsentsService] })
class ConsentsModule {}

@Module({ imports: [FilesModule], controllers: [TemplatesController], providers: [TemplatesService, PdfClient] })
class TemplatesModule {}

@Module({ controllers: [ProductsController] })
class ProductsModule {}

@Module({ imports: [FilesModule], controllers: [GroupsController], providers: [GroupsService] })
class GroupsModule {}

/** Modular monolith (§26.1, §26.3). Slice 1: auth, users, organization, agents, settings, audit. Slice 3: files, customers, consents. Slice 4: templates. Slice 5: groups, applications, verifications. Slice 6: policies, approvals, loans, disbursements, documents, reconciliation. */
@Module({ imports: [FilesModule], controllers: [PoliciesController], providers: [PoliciesService] })
class PoliciesModule {}

@Module({ imports: [FilesModule], controllers: [DocumentsController], providers: [DocumentsService, PdfClient], exports: [DocumentsService] })
class DocumentsModule {}

@Module({ imports: [DocumentsModule], controllers: [ApplicationsController], providers: [ApplicationsService], exports: [ApplicationsService] })
class ApplicationsModule {}

@Module({ imports: [ApplicationsModule], controllers: [VerificationsController], providers: [VerificationsService, UidaiOfflineEkycService, SecureQrService], exports: [VerificationsService] })
class VerificationsModule {}

@Module({ imports: [DocumentsModule], controllers: [ApprovalsController], providers: [ApprovalsService] })
class ApprovalsModule {}

@Module({ controllers: [LoansController, ReconciliationController], providers: [LoansService] })
class LoansModule {}

@Module({ imports: [FilesModule, DocumentsModule], controllers: [DisbursementsController], providers: [DisbursementsService, IdempotencyService] })
class DisbursementsModule {}

/** Slice 7: collection, receipts, reversals, overdue and follow-ups. */
@Module({ imports: [FilesModule, DocumentsModule], controllers: [CollectionsController, ReversalsController, ReceiptsController, OverdueController], providers: [CollectionsService, OverdueService, IdempotencyService] })
class CollectionsModule {}

/** Slice 8: dashboards, reports with reconciliation, PDF and Excel exports. */
@Module({ imports: [FilesModule], controllers: [DashboardController, ReportsController, JobsController], providers: [DashboardService, ReportsService, ExportsService, PdfClient] })
class ReportsModule {}

@Module({})
export class AppModule {
  static forRoot(config: AppConfig, db: Database): DynamicModule {
    return {
      module: AppModule,
      imports: [CoreModule.forRoot(config, db), DiscoveryModule, AuthModule, UsersModule, OrganizationModule, AgentsModule, SettingsModule, FilesModule, CustomersModule, ConsentsModule, TemplatesModule, ProductsModule, GroupsModule, ApplicationsModule, VerificationsModule, PoliciesModule, DocumentsModule, ApprovalsModule, LoansModule, DisbursementsModule, CollectionsModule, ReportsModule],
      providers: [
        { provide: APP_GUARD, useClass: AccessGuard },
        { provide: APP_FILTER, useClass: ProblemFilter },
      ],
    };
  }
}
