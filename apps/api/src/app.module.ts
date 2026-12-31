import { Module, type DynamicModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, DiscoveryModule } from '@nestjs/core';
import { AccessGuard } from './common/access.guard';
import { ProblemFilter } from './common/problem.filter';
import type { AppConfig } from './config/config';
import { CoreModule } from './core.module';
import type { Database } from './db/database';
import { AgentsController } from './modules/agents/agents.controller';
import { AgentsService } from './modules/agents/agents.service';
import { AttendanceController } from './modules/attendance/attendance.controller';
import { AttendanceService } from './modules/attendance/attendance.service';
import { SalaryController } from './modules/salary/salary.controller';
import { SalaryService } from './modules/salary/salary.service';
import { AuthController } from './modules/auth/auth.controller';
import { AuthService } from './modules/auth/auth.service';
import { OrganizationController } from './modules/organization/organization.controller';
import { CompanyService } from './modules/organization/company.service';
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
import { WalkInsController } from './modules/walk-ins/walk-ins.controller';
import { ExpensesController } from './modules/expenses/expenses.controller';
import { ExpensesService } from './modules/expenses/expenses.service';
import { WalkInsService } from './modules/walk-ins/walk-ins.service';
import { AadhaarImageProcessor } from './modules/walk-ins/aadhaar-image';
import { AadhaarMaskCheck } from './modules/files/aadhaar-check';
import { FileStorage } from './modules/files/file-storage';
import { FilesController } from './modules/files/files.controller';
import { CreditBureauService } from './modules/credit/credit-bureau.service';
import { FilesService } from './modules/files/files.service';
import { DuplicatesService } from './modules/people/duplicates.service';
import { IdCardsService } from './modules/people/id-cards.service';
import { PeopleController } from './modules/people/people.controller';
import { RepaymentService } from './modules/people/repayment.service';
import { StatementsService } from './modules/people/statements.service';
import { ProductsController } from './modules/products/products.controller';
import { ProductsService } from './modules/products/products.service';
import { GroupsController, GrtController } from './modules/groups/groups.controller';
import { GrtService } from './modules/groups/grt.service';
import { GroupsService } from './modules/groups/groups.service';
import { ApplicationsController } from './modules/applications/applications.controller';
import { SalesController } from './modules/applications/sales.controller';
import { SalesService } from './modules/applications/sales.service';
import { ApplicationsService } from './modules/applications/applications.service';
import { ApprovalsController } from './modules/applications/approvals.controller';
import { ApprovalsService } from './modules/applications/approvals.service';
import { DisbursementsController } from './modules/disbursements/disbursements.controller';
import { DisbursementsService } from './modules/disbursements/disbursements.service';
import { DocumentsController } from './modules/documents/documents.controller';
import { DocumentsService } from './modules/documents/documents.service';
import { FormDataService } from './modules/documents/form-data.service';
import { LoansController } from './modules/loans/loans.controller';
import { LoansService } from './modules/loans/loans.service';
import { ReconciliationController } from './modules/reconciliation/reconciliation.controller';
import { IdempotencyService } from './common/idempotency.service';
import { CollectionsController, SavingsController, OverdueController, ReceiptsController, ReversalsController } from './modules/collections/collections.controller';
import { CollectionsService } from './modules/collections/collections.service';
import { DashboardController, JobsController, ReportsController } from './modules/reports/reports.controller';
import { DashboardService } from './modules/reports/dashboard.service';
import { ExportsService } from './modules/reports/exports.service';
import { MoreReportsService } from './modules/reports/more-reports.service';
import { ReportsService } from './modules/reports/reports.service';
import { OverdueService } from './modules/collections/overdue.service';
import { DeskService } from './modules/collections/desk.service';
import { FiguresService } from './modules/collections/figures.service';
import { SavingsService } from './modules/collections/savings.service';
import { VerificationsController } from './modules/verifications/verifications.controller';
import { VerificationsService } from './modules/verifications/verifications.service';

@Module({ controllers: [AuthController], providers: [AuthService] })
class AuthModule {}

@Module({ controllers: [AgentsController], providers: [AgentsService], exports: [AgentsService] })
class AgentsModule {}

@Module({ imports: [AgentsModule], controllers: [OrganizationController], providers: [OrganizationService, CompanyService], exports: [CompanyService] })
class OrganizationModule {}

@Module({ controllers: [AttendanceController], providers: [AttendanceService], exports: [AttendanceService] })
class AttendanceModule {}

/** C-31: salaries and pay slips. */
@Module({ imports: [AttendanceModule, OrganizationModule], controllers: [SalaryController], providers: [SalaryService, PdfClient, IdempotencyService], exports: [SalaryService] })
class SalaryModule {}

@Module({ controllers: [SettingsController] })
class SettingsModule {}

@Module({ controllers: [FilesController], providers: [FilesService, FileStorage, AadhaarMaskCheck, AadhaarImageProcessor], exports: [FilesService, FileStorage, AadhaarMaskCheck, AadhaarImageProcessor] })
class FilesModule {}

@Module({ imports: [FilesModule], controllers: [UsersController], providers: [UsersService] })
class UsersModule {}

@Module({ providers: [CreditBureauService], exports: [CreditBureauService] })
class CreditModule {}

@Module({ controllers: [ProductsController], providers: [ProductsService], exports: [ProductsService] })
class ProductsModule {}

/** Second ID, bank statement and the repayment result (C-05), for walk-ins, customers and approvals. */
@Module({ imports: [FilesModule, CreditModule, ProductsModule], controllers: [PeopleController], providers: [IdCardsService, StatementsService, RepaymentService, DuplicatesService], exports: [IdCardsService, StatementsService, RepaymentService, DuplicatesService] })
class PeopleModule {}

@Module({ imports: [FilesModule, CreditModule, PeopleModule], controllers: [CustomersController], providers: [CustomersService], exports: [CustomersService] })
class CustomersModule {}

@Module({ imports: [FilesModule, CustomersModule, CreditModule, PeopleModule], controllers: [WalkInsController], providers: [WalkInsService], exports: [WalkInsService] })
class WalkInsModule {}

/** Decision 0014: expenses and the monthly profit and loss. */
@Module({ imports: [FilesModule], controllers: [ExpensesController], providers: [ExpensesService, IdempotencyService] })
class ExpensesModule {}

@Module({ imports: [FilesModule], controllers: [ConsentsController], providers: [ConsentsService] })
class ConsentsModule {}

@Module({ imports: [FilesModule], controllers: [TemplatesController], providers: [TemplatesService, PdfClient] })
class TemplatesModule {}

@Module({ imports: [FilesModule, CustomersModule], controllers: [GroupsController, GrtController], providers: [GroupsService, GrtService], exports: [GroupsService] })
class GroupsModule {}

/** Modular monolith (§26.1, §26.3). Slice 1: auth, users, organization, agents, settings, audit. Slice 3: files, customers, consents. Slice 4: templates. Slice 5: groups, applications, verifications. Slice 6: approvals, loans, disbursements, documents, reconciliation. */
@Module({ imports: [FilesModule, OrganizationModule], controllers: [DocumentsController], providers: [DocumentsService, FormDataService, PdfClient], exports: [DocumentsService] })
class DocumentsModule {}

@Module({ imports: [DocumentsModule, GroupsModule, ProductsModule, FilesModule], controllers: [ApplicationsController, SalesController], providers: [ApplicationsService, SalesService], exports: [ApplicationsService] })
class ApplicationsModule {}

/** Slice 5: checks on registered customers (§8, §27.17). Walk-in checks belong to WalkInsModule. */
@Module({ imports: [ApplicationsModule], controllers: [VerificationsController], providers: [VerificationsService] })
class VerificationsModule {}

@Module({ imports: [DocumentsModule, CreditModule, PeopleModule], controllers: [ApprovalsController], providers: [ApprovalsService], exports: [ApprovalsService] })
class ApprovalsModule {}

@Module({ controllers: [LoansController, ReconciliationController], providers: [LoansService] })
class LoansModule {}

@Module({ imports: [FilesModule, DocumentsModule], controllers: [DisbursementsController], providers: [DisbursementsService, IdempotencyService], exports: [DisbursementsService] })
class DisbursementsModule {}

/** Slice 7: collection, receipts, reversals, overdue and follow-ups. */
@Module({ imports: [FilesModule, DocumentsModule], controllers: [SavingsController,
        CollectionsController, ReversalsController, ReceiptsController, OverdueController], providers: [CollectionsService, DeskService,
        FiguresService,
        SavingsService,
        OverdueService, IdempotencyService], exports: [DeskService, FiguresService] })
class CollectionsModule {}

/** Slice 8: dashboards, reports with reconciliation, PDF and Excel exports. */
@Module({ imports: [FilesModule, OrganizationModule, CollectionsModule, ApprovalsModule, WalkInsModule, DisbursementsModule, AttendanceModule, SalaryModule], controllers: [DashboardController, ReportsController, JobsController], providers: [DashboardService, ReportsService, ExportsService, PdfClient, MoreReportsService] })
class ReportsModule {}

@Module({})
export class AppModule {
  static forRoot(config: AppConfig, db: Database): DynamicModule {
    return {
      module: AppModule,
      imports: [CoreModule.forRoot(config, db), DiscoveryModule, AuthModule, UsersModule, OrganizationModule, AgentsModule, AttendanceModule, SalaryModule, SettingsModule, FilesModule, PeopleModule, CustomersModule, WalkInsModule, ConsentsModule, TemplatesModule, ProductsModule, GroupsModule, ApplicationsModule, VerificationsModule, DocumentsModule, ApprovalsModule, LoansModule, DisbursementsModule, CollectionsModule, ReportsModule, ExpensesModule],
      providers: [
        { provide: APP_GUARD, useClass: AccessGuard },
        { provide: APP_FILTER, useClass: ProblemFilter },
      ],
    };
  }
}
