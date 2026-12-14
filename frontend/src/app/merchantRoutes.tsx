import { routeMetadata, merchantRoutePermission } from "./routeMetadata";
import { Navigate } from "react-router";
import { lazy } from "react";
const DentalDocumentsPage = lazy(() => import("../features/medical/documents/DentalDocumentsPage"));
const DocumentViewerPage = lazy(() => import("../features/medical/documents/DocumentViewerPage"));
const FileViewerPage = lazy(() => import("../features/medical/documents/DocumentViewerPage").then(module => ({ default: module.FileViewerPage })));
const Form057DocumentViewerPage = lazy(() => import("../features/medical/documents/DocumentViewerPage").then(module => ({ default: module.Form057DocumentViewerPage })));
const PaymentDocumentViewerPage = lazy(() => import("../features/medical/documents/DocumentViewerPage").then(module => ({ default: module.PaymentDocumentViewerPage })));
const BookingPrintablePage = lazy(() => import("../features/medical/documents/BookingPrintablePage"));
const ColleagueDataPage = lazy(() => import("../features/medical/ColleagueDataPage"));
const WaitlistPage = lazy(() => import("../features/calendar/WaitlistPage"));
const OutreachWorkspacePage = lazy(() => import("../features/outreach/OutreachWorkspacePage"));
const AgentTemplateCatalogPage = lazy(() => import("../features/assistant/AgentTemplateCatalogPage"));
const GoogleCallback = lazy(() => import("../features/integrations/GoogleCallback"));
const VoiceHistoryPage = lazy(() => import("../features/voice/VoiceHistoryPage"));
const ManagementPage = lazy(() => import("../features/management/ManagementPage").then(module => ({ default: module.ManagementPage })));
const CashShiftsPage = lazy(() => import("../features/payments/CashShiftsPage"));
const FinancialPeriodsPage = lazy(() => import("../features/payments/FinancialPeriodsPage"));
const FinancialReconciliationPage = lazy(() => import("../features/analytics/FinancialReconciliationPage"));
const BalanceRegisterPage = lazy(() => import("../features/analytics/BalanceRegisterPage"));
const CashflowPage = lazy(() => import("../features/analytics/CashflowPage"));
const MaterialCostsPage = lazy(() => import("../features/analytics/MaterialCostsPage"));
const FinanceOverviewPage = lazy(() => import("../features/analytics/FinanceOverviewPage"));
const FinanceReportsPage = lazy(() => import("../features/analytics/FinanceReportsPage"));
const ProfitLossPage = lazy(() => import("../features/analytics/ProfitLossPage"));
const FinanceSourcesPage = lazy(() => import("../features/analytics/FinanceSourcesPage"));
const BankTariffsPage = lazy(() => import("../features/payments/BankTariffsPage"));
const TaxRulesPage = lazy(() => import("../features/payments/TaxRulesPage"));
const FinanceAccountsPage = lazy(() => import("../features/payments/FinanceAccountsPage"));
const FinanceExpenseDraftsPage = lazy(() => import("../features/payments/FinanceExpenseDraftsPage"));
const FinanceTransferDraftsPage = lazy(() => import("../features/payments/FinanceTransferDraftsPage"));
const BudgetScenariosPage = lazy(() => import("../features/payments/BudgetScenariosPage"));
const PayablesPreviewPage = lazy(() => import("../features/payments/PayablesPreviewPage"));
const PayrollFixedTermsPage = lazy(() => import("../features/payments/PayrollFixedTermsPage"));
const FinanceMigrationPage = lazy(() => import("../features/payments/FinanceMigrationPage"));
const LoyaltyProgramsPage = lazy(() => import("../features/loyalty/LoyaltyProgramsPage"));
const LoyaltyAccountsPage = lazy(() => import("../features/loyalty/LoyaltyAccountsPage"));
const FinanceJournalPage = lazy(() => import("../features/analytics/FinanceJournalPage"));
const KpiRulesPage = lazy(() => import("../features/payments/KpiRulesPage"));
const KpiAccrualsPage = lazy(() => import("../features/payments/KpiAccrualsPage"));
const KpiPreviewPage = lazy(() => import("../features/payments/KpiPreviewPage"));
const PersonalKpiPage = lazy(() => import("../features/payments/PersonalKpiPage"));
const TeamKpiPage = lazy(() => import("../features/payments/TeamKpiPage"));
import { RecordsPage, LegacyRecordsPage, ImportWorkspacePage } from "./routeLoaders";

import { CashShiftsAccessRoute, AIAgentsAccessRoute, BusinessHomeRoute, BusinessSettingsAccessRoute, FormyAccessRoute, PageLoader, UserStartRedirect, BusinessRouteRedirect, SettingsAccessRoute, IntegrationsSettingsRedirect, StockAccessRoute } from "./routeGuards";
import { DashboardPage, AccountPage, ClientsPage, PaymentsPage, ClientWorkspacePage, TasksPage, TaskWorkspacePage, CalendarPage, AppointmentWorkspacePage, ConversationsPage, TimelinePage, BotsPage, BotDetailPage, PricingPage, AIAgentsPage, AutomationsPage, ResourcesPage, ServicesPage, BranchesPage, CompanyPage, BusinessPage, AnalyticsPage, SettingsPage, WorkingHoursPage, SupportListPage, SupportDetailPage } from "./routeLoaders";
export const merchantFeatureRoutes = [
  { path: routeMetadata.colleagueData.segment, element: <PageLoader><ColleagueDataPage /></PageLoader> },
  { path: routeMetadata.outreach.segment, element: <PageLoader><OutreachWorkspacePage /></PageLoader> },
  { path: `${routeMetadata.documents.segment}/:section?`, ...merchantRoutePermission("documents"), element: <PageLoader><DentalDocumentsPage /></PageLoader> },
  { path: "documents/view/:versionId", element: <PageLoader><DocumentViewerPage /></PageLoader> },
  { path: "documents/file/:fileId/:versionId", element: <PageLoader><FileViewerPage /></PageLoader> },
  { path: "documents/form-057/:draftId", element: <PageLoader><Form057DocumentViewerPage /></PageLoader> },
  { path: "documents/payment/:paymentId", ...merchantRoutePermission("payments"), element: <PageLoader><PaymentDocumentViewerPage /></PageLoader> },
  { path: "documents/booking/:kind/:sourceId", element: <PageLoader><BookingPrintablePage /></PageLoader> },
  { path: "patients", ...merchantRoutePermission("clients"), element: <PageLoader><ClientsPage /></PageLoader> },
  { path: "patients/:id/:section?", ...merchantRoutePermission("clients"), element: <PageLoader><ClientWorkspacePage /></PageLoader> },
  { path: "integrations/google/callback", resource: "integrations", permissionAction: "manage", element: <PageLoader><GoogleCallback /></PageLoader> },
  { path: "voice/history", element: <FormyAccessRoute><PageLoader><VoiceHistoryPage /></PageLoader></FormyAccessRoute> },
  { path: "settings/voice", element: <FormyAccessRoute><Navigate to="/app/account#formy-settings" replace /></FormyAccessRoute> },
{ path: "integrations/import", resource: "integrations", action: "manage", element: <PageLoader><ImportWorkspacePage /></PageLoader> },
{ path: routeMetadata.appointments.segment, ...merchantRoutePermission("appointments"), element: <PageLoader><RecordsPage /></PageLoader> },
{ path: "appointments/waitlist", resource: "appointments", element: <PageLoader><WaitlistPage /></PageLoader> },
{ path: "appointments/:id", resource: "appointments", element: <PageLoader><AppointmentWorkspacePage /></PageLoader> },
{ path: routeMetadata.support.segment, ...merchantRoutePermission("support"), element: <PageLoader><SupportListPage /></PageLoader> },
{ path: "support/:id", element: <PageLoader><SupportDetailPage /></PageLoader> },
{
    index: true,
    element: <UserStartRedirect />,
  },
{ path: routeMetadata.dashboard.segment, ...merchantRoutePermission("dashboard"), element: (
      <BusinessHomeRoute>
        <PageLoader><DashboardPage /></PageLoader>
      </BusinessHomeRoute>
    ) },
{ path: routeMetadata.account.segment, ...merchantRoutePermission("account"), element: (
      <PageLoader>
        <AccountPage />
      </PageLoader>
    ) },
{ path: routeMetadata.leads.segment, ...merchantRoutePermission("leads"), element: (
      <PageLoader>
        <LegacyRecordsPage kind="lead" />
      </PageLoader>
    ) },
{
    path: "leads/:id",
    resource: "leads",
    element: (
      <PageLoader>
        <LegacyRecordsPage kind="lead" />
      </PageLoader>
    ),
  },
{ path: routeMetadata.deals.segment, ...merchantRoutePermission("deals"), element: (
      <PageLoader>
        <LegacyRecordsPage kind="deal" />
      </PageLoader>
    ) },
{
    path: "deals/:id",
    resource: "deals",
    element: (
      <PageLoader>
        <LegacyRecordsPage kind="deal" />
      </PageLoader>
    ),
  },
{ path: routeMetadata.payments.segment, ...merchantRoutePermission("payments"), element: <PageLoader><PaymentsPage /></PageLoader> },
{ path: "finance/shifts", element: <CashShiftsAccessRoute><PageLoader><CashShiftsPage /></PageLoader></CashShiftsAccessRoute> },
{ path: "finance/accounts", resource: "payments", element: <PageLoader><FinanceAccountsPage /></PageLoader> },
{ path: "finance/expenses/drafts", resource: "payments", element: <PageLoader><FinanceExpenseDraftsPage /></PageLoader> },
{ path: "finance/transfers/drafts", resource: "payments", element: <PageLoader><FinanceTransferDraftsPage /></PageLoader> },
{ path: "finance/budgets", resource: "payments", element: <PageLoader><BudgetScenariosPage /></PageLoader> },
{ path: "finance/payables", resource: "payments", element: <PageLoader><PayablesPreviewPage /></PageLoader> },
{ path: "finance/payroll/terms", resource: "payments", action: "manage", element: <PageLoader><PayrollFixedTermsPage /></PageLoader> },
{ path: "finance/migration", resource: "payments", action: "manage", element: <PageLoader><FinanceMigrationPage /></PageLoader> },
{ path: "loyalty/programs", resource: "settings", element: <PageLoader><LoyaltyProgramsPage /></PageLoader> },
{ path: "loyalty/accounts", resource: "settings", element: <PageLoader><LoyaltyAccountsPage /></PageLoader> },
{ path: "finance/periods", resource: "analytics", element: <PageLoader><FinancialPeriodsPage /></PageLoader> },
{ path: "finance/reconciliation", resource: "analytics", element: <PageLoader><FinancialReconciliationPage /></PageLoader> },
{ path: "finance/receivables", resource: "analytics", element: <PageLoader><BalanceRegisterPage register="receivables" /></PageLoader> },
{ path: "finance/advances", resource: "analytics", element: <PageLoader><BalanceRegisterPage register="advances" /></PageLoader> },
{ path: "finance/cashflow", resource: "analytics", element: <PageLoader><CashflowPage /></PageLoader> },
{ path: "finance/costs", resource: "analytics", element: <PageLoader><MaterialCostsPage /></PageLoader> },
{ path: "finance", resource: "analytics", element: <PageLoader><FinanceOverviewPage /></PageLoader> },
{ path: "finance/reports", resource: "analytics", element: <PageLoader><FinanceReportsPage /></PageLoader> },
{ path: "finance/profit-loss", resource: "analytics", element: <PageLoader><ProfitLossPage /></PageLoader> },
{ path: "finance/settings/integrations", resource: "integrations", element: <PageLoader><FinanceSourcesPage /></PageLoader> },
{ path: "finance/settings/tariffs", resource: "payments", element: <PageLoader><BankTariffsPage /></PageLoader> },
{ path: "finance/settings/taxes", resource: "payments", element: <PageLoader><TaxRulesPage /></PageLoader> },
{ path: "finance/operations", resource: "analytics", element: <PageLoader><FinanceJournalPage /></PageLoader> },
{ path: "finance/kpi-preview", resource: "analytics", element: <PageLoader><KpiPreviewPage /></PageLoader> },
{ path: "kpi/me", element: <PageLoader><PersonalKpiPage /></PageLoader> },
{ path: "kpi/team", resource: "analytics", element: <PageLoader><TeamKpiPage /></PageLoader> },
{ path: "kpi/rules", resource: "analytics", element: <PageLoader><KpiRulesPage /></PageLoader> },
{ path: "kpi/accruals", resource: "analytics", element: <PageLoader><KpiAccrualsPage /></PageLoader> },
{ path: routeMetadata.clients.segment, ...merchantRoutePermission("clients"), element: (
      <PageLoader>
        <ClientsPage />
      </PageLoader>
    ) },
{
    path: "clients/:id",
    resource: "clients",
    element: (
      <PageLoader>
        <ClientWorkspacePage />
      </PageLoader>
    ),
  },
{ path: routeMetadata.tasks.segment, ...merchantRoutePermission("tasks"), element: (
      <PageLoader>
        <TasksPage />
      </PageLoader>
    ) },
{
    path: "tasks/:id",
    resource: "tasks",
    element: (
      <PageLoader>
        <TaskWorkspacePage />
      </PageLoader>
    ),
  },
{ path: routeMetadata.calendar.segment, ...merchantRoutePermission("calendar"), element: (
      <PageLoader>
        <CalendarPage />
      </PageLoader>
    ) },
{
    path: "calendar/:id",
    resource: "appointments",
    element: (
      <PageLoader>
        <AppointmentWorkspacePage />
      </PageLoader>
    ),
  },
{ path: routeMetadata.conversations.segment, ...merchantRoutePermission("conversations"), element: (
      <PageLoader>
        <ConversationsPage />
      </PageLoader>
    ) },
{
    path: "conversations/:id",
    resource: "conversations",
    element: (
      <PageLoader>
        <ConversationsPage />
      </PageLoader>
    ),
  },
{ path: routeMetadata.timeline.segment, ...merchantRoutePermission("timeline"), element: (
      <PageLoader>
        <TimelinePage />
      </PageLoader>
    ) },
{
    path: "bots",
    resource: "integrations",
    element: (
      <PageLoader>
        <BotsPage />
      </PageLoader>
    ),
  },
{
    path: "bots/:id",
    resource: "integrations",
    element: (
      <PageLoader>
        <BotDetailPage />
      </PageLoader>
    ),
  },
{ path: routeMetadata.integrations.segment, ...merchantRoutePermission("integrations"), element: (
      <PageLoader>
        <IntegrationsSettingsRedirect />
      </PageLoader>
    ) },
{
    path: "pricing",
    resource: "integrations",
    element: (
      <PageLoader>
        <PricingPage />
      </PageLoader>
    ),
  },
{
    path: "ai-assistant",
    element: (
      <PageLoader>
        <Navigate to="/app/ai-agents" replace />
      </PageLoader>
    ),
  },
{
    path: "ai",
    element: <Navigate to="/app/ai-agents" replace />,
  },
{
    path: "assistant",
    element: (
      <PageLoader>
        <Navigate to="/app/ai-agents" replace />
      </PageLoader>
    ),
  },
{
    path: "inbox",
    resource: "conversations",
    element: (
      <PageLoader>
        <ConversationsPage />
      </PageLoader>
    ),
  },
{ path: "ai-agents/templates", element: (
      <AIAgentsAccessRoute>
        <PageLoader><AgentTemplateCatalogPage /></PageLoader>
      </AIAgentsAccessRoute>
    ) },
{ path: "ai-agents/:id/templates", element: <Navigate to="/app/ai-agents/templates" replace /> },
{ path: routeMetadata.aiAgents.segment, ...merchantRoutePermission("aiAgents"), element: (
      <AIAgentsAccessRoute>
        <PageLoader>
          <AIAgentsPage />
        </PageLoader>
      </AIAgentsAccessRoute>
    ) },
{
    path: "ai-agents/:id",
    element: (
      <AIAgentsAccessRoute>
        <PageLoader>
          <AIAgentsPage />
        </PageLoader>
      </AIAgentsAccessRoute>
    ),
  },
{
    path: "ai-agents/:id/:section",
    element: (
      <AIAgentsAccessRoute>
        <PageLoader>
          <AIAgentsPage />
        </PageLoader>
      </AIAgentsAccessRoute>
    ),
  },
{
    path: "automations",
    resource: "automations",
    element: (
      <PageLoader>
        <AutomationsPage />
      </PageLoader>
    ),
  },
{ path: routeMetadata.business.segment, element: <BusinessRouteRedirect section="services" /> },
{ path: "business/company", element: <BusinessSettingsAccessRoute><PageLoader><CompanyPage /></PageLoader></BusinessSettingsAccessRoute> },
{ path: "business/staff", element: <BusinessSettingsAccessRoute><PageLoader><ManagementPage section="staff" /></PageLoader></BusinessSettingsAccessRoute> },
{ path: routeMetadata.services.segment, element: (
      <BusinessSettingsAccessRoute resource="clinic_services"><PageLoader>
        <ManagementPage section="services" />
      </PageLoader></BusinessSettingsAccessRoute>
    ) },
{
    path: "business/branches",
    element: <BusinessSettingsAccessRoute><PageLoader><ManagementPage section="branches" /></PageLoader></BusinessSettingsAccessRoute>,
  },
{ path: routeMetadata.resources.segment, element: (
      <BusinessSettingsAccessRoute resource="settings"><PageLoader>
        <ManagementPage section="resources" />
      </PageLoader></BusinessSettingsAccessRoute>
    ) },
{ path: routeMetadata.workingHours.segment, element: (
      <BusinessSettingsAccessRoute resource="clinic_schedule"><PageLoader>
        <ManagementPage section="working-hours" />
      </PageLoader></BusinessSettingsAccessRoute>
    ) },
{ path: "business/shifts", element: (
      <BusinessSettingsAccessRoute resource="clinic_schedule"><PageLoader>
        <ManagementPage section="shifts" />
      </PageLoader></BusinessSettingsAccessRoute>
    ) },
{ path: "business/stock", element: <StockAccessRoute><PageLoader><ManagementPage section="stock" /></PageLoader></StockAccessRoute> },
{
    path: "services",
    resource: "clinic_services",
    element: <BusinessRouteRedirect section="services" />,
  },
{
    path: "resources",
    resource: "settings",
    element: <BusinessRouteRedirect section="resources" />,
  },
{
    path: "working-hours",
    resource: "clinic_schedule",
    element: <BusinessRouteRedirect section="working-hours" />,
  },
{ path: routeMetadata.analytics.segment, ...merchantRoutePermission("analytics"), element: (
      <PageLoader>
        <AnalyticsPage />
      </PageLoader>
    ) },
{ path: routeMetadata.settings.segment, element: (
      <PageLoader>
        <SettingsAccessRoute><SettingsPage /></SettingsAccessRoute>
      </PageLoader>
    ) },
{
    path: "billing",
    resource: "settings",
    permissionAction: "update",
    element: <Navigate to="/app/settings#billing" replace />,
  }
];
