import { WalkInDetailPage, WalkInNewPage, WalkInsPage } from './pages/walk-ins';
import { VerificationDetailPage, VerificationPage } from './pages/verification';
import './styles.css';
import { StrictMode, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { firstPage } from '@newwin/contracts';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router';
import { AppShell } from './components/AppShell';
import { PaperBox, startPhoneApp } from './components/phone-app';
import { ErrorState, Skeleton } from './components/ui';
import { CustomerMapPage } from './pages/customer-map';
import { CustomerFormPage, CustomerProfilePage, CustomersPage, OldFormAddress } from './pages/customers';
import { BranchesPage, BranchPage, CompanyPage } from './pages/organization';
import { RolesPage, UserDetailPage, UsersPage } from './pages/users';
import { ProfilePage } from './pages/profile';
import { AttendancePage } from './pages/attendance';
import { SalaryPage } from './pages/salary';
import { IntegrationsPage } from './pages/integrations';
import { ExpensesPage } from './pages/expenses';
import { ProductsPage } from './pages/products';
import { GrtGroupPage, GrtPage } from './pages/grt';
import { NewSalePage, SaleFormPage } from './pages/sale-form';
import { ApplicationPage, CentersPage, GroupPage, GroupsPage, SalesPage } from './pages/sales';
import { ApprovalQueuePage, ApprovalWorkspacePage } from './pages/approval';
import { LoanDetailPage, LoansPage } from './pages/disbursement';
import { DisbursementsPage, PayoutPage } from './pages/payouts';
import { AuditLogPage } from './pages/audit-log';
import { LoginPage, ResetPasswordPage } from './pages/auth';
import { CollectionPage, OldCollectionLink } from './pages/collection';
import { PaymentDetailPage, ReceiptPage } from './pages/payment';
import { NotFoundPage } from './pages/common';
import { DashboardPage } from './pages/dashboard';
import { ReportsPage } from './pages/reports';
import { SessionProvider, useSession } from './session';

/** Signed-in area: redirects to sign-in, and hides pages the user lacks permission for. */
function Protected({ children, anyOf = [] }: { children: ReactNode; anyOf?: string[] }) {
  const { session, loading, error, refresh, can } = useSession();
  if (loading && !session) return <div className="p-6"><Skeleton /></div>;
  if (error) return <div className="p-6"><ErrorState error={error} onRetry={refresh} /></div>;
  if (!session) return <Navigate to="/login" replace />;
  return <AppShell>{can(...anyOf) ? children : <NotFoundPage />}</AppShell>;
}

/** The Dashboard; a role without it lands on the first page of its menu. */
function FirstPage() {
  const { can } = useSession();
  return can('dashboard.view') ? <DashboardPage /> : <Navigate to={firstPage(can)} replace />;
}

function App() {
  const p = (el: ReactNode, anyOf: string[] = []) => <Protected anyOf={anyOf}>{el}</Protected>;
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route path="/" element={p(<FirstPage />)} />
      <Route path="/verification" element={p(<WalkInsPage />, ['verification.read'])} />
      <Route path="/verification/new" element={p(<WalkInNewPage />, ['verification.initiate'])} />
      <Route path="/verification/checks" element={p(<VerificationPage />, ['verification.read'])} />
      <Route path="/verification/checks/:id" element={p(<VerificationDetailPage />, ['verification.read'])} />
      <Route path="/verification/:id" element={p(<WalkInDetailPage />, ['verification.read'])} />
      <Route path="/customers" element={p(<CustomersPage />, ['customer.read'])} />
      <Route path="/customers/new" element={<Navigate to="/verification/new" replace />} />
      <Route path="/customers/map" element={p(<CustomerMapPage />, ['customer.read'])} />
      <Route path="/customers/:id/form" element={p(<CustomerFormPage />, ['customer.write'])} />
      <Route path="/customers/:id/register" element={p(<OldFormAddress />, ['customer.write'])} />
      <Route path="/customers/:id/complete" element={p(<OldFormAddress />, ['customer.write'])} />
      <Route path="/customers/:id" element={p(<CustomerProfilePage />, ['customer.read'])} />
      <Route path="/sales" element={p(<SalesPage />, ['application.read', 'application.write'])} />
      <Route path="/sales/new/:kind" element={p(<NewSalePage />, ['application.write'])} />
      <Route path="/sales/forms/:id" element={p(<SaleFormPage />, ['application.read'])} />
      <Route path="/sales/applications/:id" element={p(<ApplicationPage />, ['application.read'])} />
      <Route path="/sales/centers" element={p(<CentersPage />, ['application.read'])} />
      <Route path="/sales/groups" element={p(<GroupsPage />, ['group.read'])} />
      <Route path="/sales/groups/:id" element={p(<GroupPage />, ['group.read'])} />
      <Route path="/grt" element={p(<GrtPage />, ['grt.read'])} />
      <Route path="/grt/:id" element={p(<GrtGroupPage />, ['grt.read'])} />
      <Route path="/approval" element={p(<ApprovalQueuePage />, ['approval.read'])} />
      <Route path="/approval/:id" element={p(<ApprovalWorkspacePage />, ['approval.read'])} />
      <Route path="/disbursement" element={p(<DisbursementsPage />, ['disbursement.read'])} />
      <Route path="/disbursement/loans" element={p(<LoansPage />, ['loan.read'])} />
      <Route path="/disbursement/loans/:id" element={p(<LoanDetailPage />, ['loan.read'])} />
      <Route path="/disbursement/applications/:id" element={p(<PayoutPage />, ['disbursement.read'])} />
      {/* Old links: Reconciliation, and the page of one payout. */}
      <Route path="/disbursement/reconciliation" element={<Navigate to="/disbursement" replace />} />
      <Route path="/disbursement/:id" element={<Navigate to="/disbursement?tab=paid" replace />} />
      <Route path="/collection" element={p(<CollectionPage />, ['collection.read', 'collection.record', 'overdue.read'])} />
      <Route path="/collection/payments/:id" element={p(<PaymentDetailPage />, ['collection.read'])} />
      <Route path="/collection/receipts/:no" element={p(<ReceiptPage />, ['collection.read'])} />
      {/* Old links: everything is on the one Collection page (C-28). */}
      <Route path="/collection/today" element={<Navigate to="/collection" replace />} />
      <Route path="/collection/payments" element={<Navigate to="/collection?tab=collected" replace />} />
      <Route path="/collection/groups/:id" element={<OldCollectionLink as="group_id" />} />
      <Route path="/collection/loans/:id" element={<OldCollectionLink as="collect" />} />
      <Route path="/overdue" element={<Navigate to="/collection?tab=overdue" replace />} />
      <Route path="/overdue/loans/:id" element={<OldCollectionLink as="followup" tab="overdue" />} />
      <Route path="/reports" element={p(<ReportsPage />, ['report.run'])} />
      <Route path="/reports/:code" element={p(<ReportsPage />, ['report.run'])} />
      <Route path="/expenses" element={p(<ExpensesPage />, ['expense.read'])} />
      <Route path="/attendance" element={p(<AttendancePage />, ['attendance.read'])} />
      <Route path="/salary" element={p(<SalaryPage />, ['salary.manage'])} />
      <Route path="/settings" element={<Navigate to="/settings/company" replace />} />
      <Route path="/settings/company" element={p(<CompanyPage />, ['settings.manage'])} />
      <Route path="/settings/branches" element={p(<BranchesPage />, ['branch.manage'])} />
      <Route path="/settings/branches/:id" element={p(<BranchPage />, ['branch.manage'])} />
      <Route path="/settings/users" element={p(<UsersPage />, ['user.manage'])} />
      <Route path="/settings/users/:id" element={p(<UserDetailPage />, ['user.manage'])} />
      <Route path="/settings/roles" element={p(<RolesPage />, ['user.manage'])} />
      {/* Addresses from before (bookmarks) */}
      <Route path="/agents" element={<Navigate to="/settings/users" replace />} />
      <Route path="/agents/assignments" element={<Navigate to="/settings/company" replace />} />
      <Route path="/settings/organization" element={<Navigate to="/settings/company" replace />} />
      <Route path="/approval/policies" element={<Navigate to="/settings/products" replace />} />
      <Route path="/settings/system" element={<Navigate to="/settings/company" replace />} />
      <Route path="/more" element={<Navigate to="/profile" replace />} />
      <Route path="/settings/integrations" element={p(<IntegrationsPage />, ['settings.manage'])} />
      <Route path="/settings/products" element={p(<ProductsPage />, ['product.manage'])} />
      <Route path="/settings/audit" element={p(<AuditLogPage />, ['audit.read'])} />
      <Route path="/profile" element={p(<ProfilePage />)} />
      <Route path="*" element={p(<NotFoundPage />)} />
    </Routes>
  );
}

startPhoneApp();
const root = document.getElementById('root');
if (!root) throw new Error('#root missing from index.html');
createRoot(root).render(
  <StrictMode>
    <BrowserRouter>
      <SessionProvider>
        <App />
        <PaperBox />
      </SessionProvider>
    </BrowserRouter>
  </StrictMode>,
);
