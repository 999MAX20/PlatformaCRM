from apps.billing.commerce_views import merchant_orders, merchant_card, platform_orders, platform_payment_action, card_notification
from apps.accounts.avatar_views import CurrentUserAvatarView
from apps.accounts.session_views import AccountSessionsView, RevokeAccountSessionView
from apps.accounts.email_change_views import EmailChangeRequestView, EmailChangeConfirmView
from django.contrib import admin
from django.urls import include, path
from apps.integrations.ycloud.api import YCloudSetupView, YCloudWebhookView
from apps.integrations.google_api import GoogleOAuthView, GoogleDisconnectView, GoogleSheetsView
from apps.integrations.google_calendar_api import GoogleCalendarView
from rest_framework.routers import DefaultRouter
from apps.medical.views import PatientAdministrationViewSet
from apps.medical.correction_access_views import CorrectionAccessViewSet
from apps.medical.encounter_views import MedicalEncounterViewSet
from apps.medical.file_views import MedicalFileViewSet
from apps.medical.template_views import MedicalDocumentTemplateViewSet
from apps.medical.credential_views import MedicalCredentialViewSet
from apps.medical.document_views import MedicalDocumentViewSet
from apps.medical.issuance_views import MedicalDocumentGrantViewSet, MedicalDocumentPortalView, MedicalDocumentPortalArchiveView
from apps.medical.patient_sms_views import PatientEgovSigningView, PatientSmsInviteView, PatientSmsSendLinkView, PatientSmsView
from apps.medical.assistant_views import AppointmentAssistantViewSet
from apps.medical.reception_views import ReceptionBookingRequestViewSet
from apps.procurement.views import PurchaseRequestViewSet
from apps.procurement.stock_views import StockViewSet
from apps.procurement.stock_count_views import StockCountDraftViewSet
from apps.procurement.stock_transfer_views import StockTransferViewSet
from apps.procurement.stock_receipt_preview_views import stock_receipt_match_view, stock_receipt_post_view, stock_receipt_preview_view
from apps.medical.procurement_prompt_views import MedicalProcurementPromptViewSet
from apps.medical.assistance_views import MedicalAssistanceViewSet
from apps.medical.document_rule_views import MedicalDocumentKindViewSet
from apps.medical.order_views import MedicalOrderViewSet
from apps.medical.record_views import MedicalRecordViewSet
from apps.medical.tooth_views import ToothObservationViewSet
from apps.medical.participation_views import TreatmentParticipationViewSet
from apps.medical.role_views import ReceptionDutyViewSet

from apps.accounts.auth_views import LogoutView, ThrottledTokenObtainPairView, ThrottledTokenRefreshView
from apps.accounts.csrf import auth_csrf
from apps.accounts.mfa_views import (
    MfaDisableView,
    MfaEnrollmentConfirmView,
    MfaEnrollmentStartView,
    MfaRecoveryCodesView,
    MfaRevokeSessionsView,
    MfaStatusView,
    MfaStepUpView,
    MfaVerifyView,
)
from apps.accounts.views import ChangePasswordView, CurrentUserLoginHistoryView, CurrentUserView, OwnerSignupView, PasswordResetConfirmView, PasswordResetRequestView, SocialAuthView
from apps.accounts.google_auth import GoogleStartView, GoogleVerifyView, GoogleFlowView, GoogleSignupView, GoogleLinkView
from apps.accounts.recovery_views import platform_recovery, platform_recovery_action, recovery_confirmations, recovery_decision, public_recovery
from apps.businesses.employee_access_views import (
    platform_employee_access, platform_employee_access_action, employee_access_confirmations, employee_access_decision,
)
from apps.activities.views import ActivityEventViewSet, NoteViewSet, SegmentFilterViewSet, SegmentViewSet, TaggedObjectViewSet, TagViewSet
from apps.ai_core.views import (
    AIAnalystBriefView,
    AIJobViewSet,
    AIOwnerDailyBriefView,
    AIAssistantChatView,
    AIAssistantStatusView,
    AIToolExecuteView,
    AIToolSuggestView,
    AIRequestLogViewSet,
    AgentProfileViewSet,
    ApprovalRequestViewSet,
    BusinessKnowledgeItemViewSet,
)
from apps.ai_core.crm_views import AIHistoryView, CRMReadView, CRMPlanView
from apps.ai_core.agent_views import AIRuntimeAgentsView
from apps.ai_core.speech_views import SpeechView, SpeechSessionView
from apps.ai_core.formy_tts import FormyTurnSpeechView
from apps.ai_core.formy_schedule_views import FormyInboxScheduleView
from apps.ai_core.conversation_views import (
    AgentConversationListView, AgentConversationDetailView, AgentConversationTurnsView,
    AgentConversationResetView, AgentTurnCancelView, AgentTurnRetryView, AgentTurnConfirmView,
)
from apps.analytics.views import (
    AnalyticsEventViewSet, ReportWidgetViewSet, ScheduledReportViewSet, owner_dashboard,
    report_accrual_register, report_export, report_financial_reconciliation, report_summary,
)
from apps.payments.cash_views import CashShiftViewSet
from apps.payments.balance_views import balance_register
from apps.payments.cashflow_views import cashflow_report, cashflow_shift_check
from apps.analytics.tax_preview_views import tax_example_view
from apps.procurement.visit_cost_views import visit_cost_report
from apps.analytics.finance_overview_views import finance_overview
from apps.analytics.finance_sources_views import finance_sources_view
from apps.analytics.finance_capabilities_views import finance_capabilities_view, payroll_visibility_view
from apps.payments.period_views import FinancialPeriodViewSet
from apps.payments.kpi_views import kpi_simulation
from apps.payments.kpi_rule_views import KPIRewardRuleViewSet
from apps.payments.bank_tariff_views import BankTariffViewSet
from apps.payments.finance_account_views import FinanceAccountViewSet
from apps.payments.finance_expense_views import FinanceExpenseDraftViewSet
from apps.payments.finance_transfer_views import FinanceTransferDraftViewSet
from apps.payments.budget_views import BudgetScenarioViewSet
from apps.payments.payables_views import payables_preview, payables_preview_csv
from apps.payments.payroll_terms_views import payroll_fixed_terms_view
from apps.payments.payroll_preview_views import payroll_example_view
from apps.payments.payroll_contract_views import payroll_contract_download, payroll_contract_review, payroll_contracts_view
from apps.payments.tax_rule_views import TaxRulesViewSet
from apps.payments.journal_views import journal_report
from apps.analytics.workspace_records import report_crm_entities, report_records
from apps.payments.kpi_attribution_views import kpi_attribution_view
from apps.loyalty.views import LoyaltyProgramViewSet
from apps.analytics.profit_loss_views import profit_loss_report
from apps.payments.migration_preview_views import migration_preview
from apps.payments.receivable_terms_views import receivable_terms_view
from apps.payments.personal_kpi_views import personal_kpi_view
from apps.payments.team_kpi_views import team_kpi_view
from apps.payments.kpi_target_preview import preview_kpi_target
from apps.automations.views import AutomationActionViewSet, AutomationConditionViewSet, AutomationRuleViewSet, AutomationRunViewSet
from apps.billing.views import CurrentSubscriptionViewSet, EntitlementSummaryViewSet, SubscriptionPlanViewSet, UsageSummaryViewSet
from apps.bots.views import (
    BotChannelViewSet,
    BotConversationViewSet,
    BotMessageViewSet,
    BotViewSet,
    PublicWebsiteChatChannelView,
    PublicWebsiteChatConversationCreateView,
    PublicWebsiteChatMessageCreateView,
)
from apps.businesses.views import (
    BusinessMemberViewSet,
    BusinessCapabilityViewSet,
    BusinessInvitationViewSet,
    BusinessViewSet,
    RoutingPolicyViewSet,
    TeamMembershipViewSet,
    TeamMemberManagementViewSet,
    TeamViewSet,
    team_performance,
    team_permissions_catalog,
)
from apps.clients.views import ClientViewSet
from apps.branches.views import BranchViewSet
from apps.branches.management_views import ManagementViewSet
from apps.payments.views import PaymentViewSet
from apps.medical.colleague_data_view import ColleagueDataView
from apps.conversations.inbox_views import InboxConversationViewSet
from apps.conversations.views import ConversationViewSet, MessageViewSet, QuickReplyTemplateViewSet
from apps.core.file_views import private_media_file
from apps.core.file_attachment_views import FileAttachmentViewSet
from apps.core.custom_field_views import CustomFieldDefinitionViewSet, CustomFieldValueViewSet
from apps.core.import_workspace.views import ImportWorkspaceViewSet
from apps.core.import_export_views import ExportJobViewSet, ImportJobViewSet, export_entity, import_template, manual_catalog_item, manual_sale
from apps.core.pilot_views import PilotReadinessView
from apps.core.platform_worklists import platform_worklist
from apps.ai_core.platform_views import platform_ai_rules, platform_ai_calls
from apps.core.platform_crm_views import platform_clinic_records, platform_clinic_record, platform_clinic_record_section, platform_clinic_access_log
from apps.core.platform_details_views import platform_business_details
from apps.businesses.ownership_views import (
    platform_business_ownership, platform_ownership_action,
    account_ownership_transfers, account_ownership_decision,
)
from apps.core.platform_views import (
    platform_activate_landing,
    platform_merchants,
    platform_merchant_detail,
    platform_merchant_support_action,
    platform_overview,
    platform_operations_health_view,
)
from apps.core.security_views import SupportAccessGrantViewSet, security_audit, security_login_history, security_risk_summary
from apps.core.views import health, health_db, platform_ping, readiness, work_queues
from apps.core.service_status_views import service_status
from apps.crm.views import DealViewSet, PipelineStageViewSet, PipelineViewSet, StageTransitionViewSet
from apps.integrations.views import (
    ApiTokenViewSet,
    BusinessConnectorViewSet,
    BusinessEventViewSet,
    ConnectorCredentialViewSet,
    ConnectorSyncRunViewSet,
    IntegrationEventLogViewSet,
    InstagramWebhookView,
    PublicApiClientsView,
    TelegramWebhookView,
    WebhookDeliveryLogViewSet,
    WebhookEndpointViewSet,
    WhatsAppWebhookView,
)
from apps.pricing.views import KaspiCompetitorOfferViewSet, KaspiPriceChangeLogViewSet, KaspiPricingAlertViewSet, KaspiPricingControlViewSet, KaspiPricingRecommendationViewSet, KaspiPricingRuleViewSet, PricingCatalogItemViewSet
from apps.leads.views import (
    LeadFormFieldViewSet,
    LeadFormSubmissionErrorViewSet,
    LeadFormSubmissionViewSet,
    LeadFormViewSet,
    LeadViewSet,
    PublicLeadFormSubmitView,
    PublicLeadFormView,
)
from apps.notifications.views import NotificationPreferenceViewSet, NotificationViewSet
from apps.onboarding.views import apply_onboarding_template, onboarding_demo_data, onboarding_first_message, onboarding_setup_channel, onboarding_status, onboarding_templates
from apps.onboarding.formy import formy_progress
from apps.outreach.views import OutreachCampaignViewSet, OutreachConsentViewSet, OutreachRecipientViewSet, OutreachTemplateViewSet
from apps.scheduling.views import AppointmentMessageSettingViewSet, AppointmentViewSet, ResourceViewSet, WorkingHoursViewSet
from apps.scheduling.waitlist_views import WaitlistViewSet
from apps.scheduling.plan_views import VisitPlanViewSet
from apps.scheduling.schedule_views import ScheduleExceptionViewSet
from apps.services.views import ServiceViewSet
from apps.tasks.views import TaskViewSet


router = DefaultRouter()
router.register("medical/patients", PatientAdministrationViewSet, basename="medical-patient")
router.register("medical/correction-access", CorrectionAccessViewSet, basename="medical-correction-access")
router.register("medical/encounters", MedicalEncounterViewSet, basename="medical-encounter")
router.register("medical/files", MedicalFileViewSet, basename="medical-file")
router.register("medical/document-templates", MedicalDocumentTemplateViewSet, basename="medical-document-template")
router.register("medical/credentials", MedicalCredentialViewSet, basename="medical-credential")
router.register("medical/documents", MedicalDocumentViewSet, basename="medical-document")
router.register("medical/document-grants", MedicalDocumentGrantViewSet, basename="medical-document-grant")
router.register("medical/appointment-assistants", AppointmentAssistantViewSet, basename="medical-appointment-assistant")
router.register("reception/booking-requests", ReceptionBookingRequestViewSet, basename="reception-booking-request")
router.register("procurement/requests", PurchaseRequestViewSet, basename="purchase-request")
router.register("stock", StockViewSet, basename="stock")
router.register("stock-count-drafts", StockCountDraftViewSet, basename="stock-count-draft")
router.register("stock-transfers", StockTransferViewSet, basename="stock-transfer")
router.register("medical/purchase-prompts", MedicalProcurementPromptViewSet, basename="medical-purchase-prompt")
router.register("medical/assistance", MedicalAssistanceViewSet, basename="medical-assistance")
router.register("medical/document-kinds", MedicalDocumentKindViewSet, basename="medical-document-kind")
router.register("medical/orders", MedicalOrderViewSet, basename="medical-order")
router.register("medical/records", MedicalRecordViewSet, basename="medical-record")
router.register("medical/tooth-observations", ToothObservationViewSet, basename="medical-tooth-observation")
router.register("medical/participations", TreatmentParticipationViewSet, basename="medical-participation")
router.register("medical/reception-duty", ReceptionDutyViewSet, basename="medical-reception-duty")
router.register("branches", BranchViewSet, basename="branch")
router.register("management", ManagementViewSet, basename="management")
router.register("businesses", BusinessViewSet, basename="business")
router.register("business-members", BusinessMemberViewSet, basename="business-member")
router.register("business-capabilities", BusinessCapabilityViewSet, basename="business-capability")
router.register("routing-policies", RoutingPolicyViewSet, basename="routing-policy")
router.register("team/members", TeamMemberManagementViewSet, basename="team-member")
router.register("team/invitations", BusinessInvitationViewSet, basename="team-invitation")
router.register("team/departments", TeamViewSet, basename="team-department")
router.register("team/department-members", TeamMembershipViewSet, basename="team-department-member")
router.register("clients", ClientViewSet, basename="client")
router.register("visit-plans", VisitPlanViewSet, basename="visit-plan")
router.register("client-payments", PaymentViewSet, basename="client-payment")
router.register("cash-shifts", CashShiftViewSet, basename="cash-shift")
router.register("financial-periods", FinancialPeriodViewSet, basename="financial-period")
router.register("kpi-rule-drafts", KPIRewardRuleViewSet, basename="kpi-rule-draft")
router.register("tax-rule-drafts", TaxRulesViewSet, basename="tax-rule-draft")
router.register("pipelines", PipelineViewSet, basename="pipeline")
router.register("bank-tariffs", BankTariffViewSet, basename="bank-tariff")
router.register("finance-accounts", FinanceAccountViewSet, basename="finance-account")
router.register("finance-expense-drafts", FinanceExpenseDraftViewSet, basename="finance-expense-draft")
router.register("finance-transfer-drafts", FinanceTransferDraftViewSet, basename="finance-transfer-draft")
router.register("finance-budget-scenarios", BudgetScenarioViewSet, basename="finance-budget-scenario")
router.register("loyalty-programs", LoyaltyProgramViewSet, basename="loyalty-program")
router.register("pipeline-stages", PipelineStageViewSet, basename="pipeline-stage")
router.register("stage-transitions", StageTransitionViewSet, basename="stage-transition")
router.register("deals", DealViewSet, basename="deal")
router.register("services", ServiceViewSet, basename="service")
router.register("leads", LeadViewSet, basename="lead")
router.register("lead-forms", LeadFormViewSet, basename="lead-form")
router.register("lead-form-fields", LeadFormFieldViewSet, basename="lead-form-field")
router.register("lead-form-submissions", LeadFormSubmissionViewSet, basename="lead-form-submission")
router.register("lead-form-submission-errors", LeadFormSubmissionErrorViewSet, basename="lead-form-submission-error")
router.register("resources", ResourceViewSet, basename="resource")
router.register("working-hours", WorkingHoursViewSet, basename="working-hours")
router.register("schedule-exceptions", ScheduleExceptionViewSet, basename="schedule-exception")
router.register("appointments", AppointmentViewSet, basename="appointment")
router.register("appointment-message-settings", AppointmentMessageSettingViewSet, basename="appointment-message-setting")
router.register("appointment-waitlist", WaitlistViewSet, basename="appointment-waitlist")
router.register("conversations", ConversationViewSet, basename="conversation")
router.register("messages", MessageViewSet, basename="message")
router.register("quick-replies", QuickReplyTemplateViewSet, basename="quick-reply")
router.register("notifications", NotificationViewSet, basename="notification")
router.register("notification-preferences", NotificationPreferenceViewSet, basename="notification-preference")
router.register("outreach/templates", OutreachTemplateViewSet, basename="outreach-template")
router.register("outreach/campaigns", OutreachCampaignViewSet, basename="outreach-campaign")
router.register("outreach/recipients", OutreachRecipientViewSet, basename="outreach-recipient")
router.register("outreach/consents", OutreachConsentViewSet, basename="outreach-consent")
router.register("analytics-events", AnalyticsEventViewSet, basename="analytics-event")
router.register("report-widgets", ReportWidgetViewSet, basename="report-widget")
router.register("scheduled-reports", ScheduledReportViewSet, basename="scheduled-report")
router.register("activity-events", ActivityEventViewSet, basename="activity-event")
router.register("notes", NoteViewSet, basename="note")
router.register("tags", TagViewSet, basename="tag")
router.register("tagged-objects", TaggedObjectViewSet, basename="tagged-object")
router.register("segments", SegmentViewSet, basename="segment")
router.register("segment-filters", SegmentFilterViewSet, basename="segment-filter")
router.register("custom-fields", CustomFieldDefinitionViewSet, basename="custom-field")
router.register("custom-field-values", CustomFieldValueViewSet, basename="custom-field-value")
router.register("import-jobs", ImportJobViewSet, basename="import-job")
router.register("import-workspaces", ImportWorkspaceViewSet, basename="import-workspace")
router.register("export-jobs", ExportJobViewSet, basename="export-job")
router.register("file-attachments", FileAttachmentViewSet, basename="file-attachment")
router.register("security/support-grants", SupportAccessGrantViewSet, basename="security-support-grant")
router.register("tasks", TaskViewSet, basename="task")
router.register("automation-rules", AutomationRuleViewSet, basename="automation-rule")
router.register("automation-conditions", AutomationConditionViewSet, basename="automation-condition")
router.register("automation-actions", AutomationActionViewSet, basename="automation-action")
router.register("automation-runs", AutomationRunViewSet, basename="automation-run")
router.register("billing/plans", SubscriptionPlanViewSet, basename="billing-plan")
router.register("billing/current-subscription", CurrentSubscriptionViewSet, basename="current-subscription")
router.register("billing/usage-summary", UsageSummaryViewSet, basename="usage-summary")
router.register("billing/entitlements", EntitlementSummaryViewSet, basename="billing-entitlement")
router.register("bots", BotViewSet, basename="bot")
router.register("bot-channels", BotChannelViewSet, basename="bot-channel")
router.register("bot-conversations", BotConversationViewSet, basename="bot-conversation")
router.register("bot-messages", BotMessageViewSet, basename="bot-message")
router.register("inbox/conversations", InboxConversationViewSet, basename="inbox-conversation")
router.register("ai/request-logs", AIRequestLogViewSet, basename="ai-request-log")
router.register("ai/jobs", AIJobViewSet, basename="ai-job")
router.register("ai/knowledge-items", BusinessKnowledgeItemViewSet, basename="ai-knowledge-item")
router.register("ai/agent-profiles", AgentProfileViewSet, basename="ai-agent-profile")
router.register("ai/approval-requests", ApprovalRequestViewSet, basename="ai-approval-request")
router.register("integration-event-logs", IntegrationEventLogViewSet, basename="integration-event-log")
router.register("business-connectors", BusinessConnectorViewSet, basename="business-connector")
router.register("connector-credentials", ConnectorCredentialViewSet, basename="connector-credential")
router.register("business-events", BusinessEventViewSet, basename="business-event")
router.register("connector-sync-runs", ConnectorSyncRunViewSet, basename="connector-sync-run")
router.register("api-tokens", ApiTokenViewSet, basename="api-token")
router.register("webhook-endpoints", WebhookEndpointViewSet, basename="webhook-endpoint")
router.register("webhook-deliveries", WebhookDeliveryLogViewSet, basename="webhook-delivery")
router.register("pricing/kaspi/rules", KaspiPricingRuleViewSet, basename="kaspi-pricing-rule")
router.register("pricing/kaspi/catalog", PricingCatalogItemViewSet, basename="kaspi-pricing-catalog")
router.register("pricing/kaspi/control", KaspiPricingControlViewSet, basename="kaspi-pricing-control")
router.register("pricing/kaspi/alerts", KaspiPricingAlertViewSet, basename="kaspi-pricing-alert")
router.register("pricing/kaspi/competitor-offers", KaspiCompetitorOfferViewSet, basename="kaspi-competitor-offer")
router.register("pricing/kaspi/recommendations", KaspiPricingRecommendationViewSet, basename="kaspi-pricing-recommendation")
router.register("pricing/kaspi/change-logs", KaspiPriceChangeLogViewSet, basename="kaspi-price-change-log")

urlpatterns = [
    path("api/stock/receipt-preview/", stock_receipt_preview_view, name="stock_receipt_preview"),
    path("api/stock/receipt-preview/match/", stock_receipt_match_view, name="stock_receipt_match"),
    path("api/stock/receipt-preview/post/", stock_receipt_post_view, name="stock_receipt_post"),
    path("api/medical/portal/<slug:business_slug>/", MedicalDocumentPortalView.as_view(), name="medical-document-portal"),
    path("api/medical/documents/versions/<int:version_id>/invite-patient-sms/", PatientSmsInviteView.as_view(), name="medical-patient-sms-invite"),
    path("api/medical/documents/versions/<int:version_id>/send-patient-sms-link/", PatientSmsSendLinkView.as_view(), name="medical-patient-sms-link"),
    path("api/medical/patient-signing/<slug:action>/", PatientSmsView.as_view(), name="medical-patient-sms"),
    path("api/medical/patient-egov/<slug:action>/", PatientEgovSigningView.as_view(), name="medical-patient-egov"),
    path("api/medical/portal/<slug:business_slug>/archive/", MedicalDocumentPortalArchiveView.as_view(), name="medical-document-portal-archive"),
    path("api/medical/portal/<slug:business_slug>/files/<uuid:public_id>/", MedicalDocumentPortalView.as_view(), name="medical-document-portal-pdf"),
    path("api/billing/businesses/<int:business_id>/orders/", merchant_orders),
    path("api/billing/businesses/<int:business_id>/orders/<uuid:order_id>/<slug:action>/", merchant_card),
    path("api/billing/card-notifications/<slug:provider>/", card_notification),
    path("api/platform/merchants/<int:business_id>/billing-orders/", platform_orders),
    path("api/platform/merchants/<int:business_id>/billing-orders/<uuid:order_id>/<slug:action>/", platform_payment_action),

    path("health/", health, name="health"),
    path("api/service-status/", service_status, name="service_status"),
    path("health/db/", health_db, name="health_db"),
    path("ready/", readiness, name="readiness"),
    path("admin/", admin.site.urls),
    path("api/auth/csrf/", auth_csrf, name="auth_csrf"),
    path("api/auth/token/", ThrottledTokenObtainPairView.as_view(), name="token_obtain_pair"),
    path("api/auth/token/refresh/", ThrottledTokenRefreshView.as_view(), name="token_refresh"),
    path("api/auth/logout/", LogoutView.as_view(), name="auth_logout"),
    path("api/auth/social/", SocialAuthView.as_view(), name="auth_social"),
    path("api/auth/google/start/", GoogleStartView.as_view(), name="google_start"),
    path("api/auth/google/verify/", GoogleVerifyView.as_view(), name="google_verify"),
    path("api/auth/google/flow/", GoogleFlowView.as_view(), name="google_flow"),
    path("api/auth/google/signup/", GoogleSignupView.as_view(), name="google_signup"),
    path("api/auth/google/link/", GoogleLinkView.as_view(), name="google_link"),
    path("api/auth/signup/owner/", OwnerSignupView.as_view(), name="auth_signup_owner"),
    path("api/auth/password-reset/request/", PasswordResetRequestView.as_view(), name="auth_password_reset_request"),
    path("api/auth/account-recovery/", public_recovery),
    path("api/auth/recovery-confirmations/", recovery_confirmations),
    path("api/auth/recovery-confirmations/<uuid:recovery_id>/", recovery_decision),
    path("api/platform/merchants/<int:business_id>/employee-access/", platform_employee_access),
    path("api/platform/merchants/<int:business_id>/employee-access/<uuid:repair_id>/", platform_employee_access_action),
    path("api/auth/employee-access-confirmations/", employee_access_confirmations),
    path("api/auth/employee-access-confirmations/<uuid:repair_id>/", employee_access_decision),
    path("api/platform/merchants/<int:business_id>/account-recovery/", platform_recovery),
    path("api/platform/merchants/<int:business_id>/account-recovery/<uuid:recovery_id>/", platform_recovery_action),
    path("api/auth/password-reset/confirm/", PasswordResetConfirmView.as_view(), name="auth_password_reset_confirm"),
    path("api/auth/me/avatar/", CurrentUserAvatarView.as_view(), name="auth_me_avatar"),
    path("api/auth/me/", CurrentUserView.as_view(), name="auth_me"),
    path("api/auth/ownership-transfers/", account_ownership_transfers),
    path("api/auth/ownership-transfers/<uuid:transfer_id>/decision/", account_ownership_decision),
    path("api/auth/change-password/", ChangePasswordView.as_view(), name="auth_change_password"),
    path("api/auth/sessions/", AccountSessionsView.as_view(), name="auth_sessions"),
    path("api/auth/sessions/<uuid:session_id>/revoke/", RevokeAccountSessionView.as_view(), name="auth_session_revoke"),
    path("api/auth/change-email/request/", EmailChangeRequestView.as_view(), name="auth_email_change_request"),
    path("api/auth/change-email/confirm/", EmailChangeConfirmView.as_view(), name="auth_email_change_confirm"),
    path("api/auth/login-history/", CurrentUserLoginHistoryView.as_view(), name="auth_login_history"),
    path("api/auth/mfa/status/", MfaStatusView.as_view(), name="auth_mfa_status"),
    path("api/auth/mfa/enrollment/start/", MfaEnrollmentStartView.as_view(), name="auth_mfa_enrollment_start"),
    path("api/auth/mfa/enrollment/confirm/", MfaEnrollmentConfirmView.as_view(), name="auth_mfa_enrollment_confirm"),
    path("api/auth/mfa/verify/", MfaVerifyView.as_view(), name="auth_mfa_verify"),
    path("api/auth/mfa/step-up/", MfaStepUpView.as_view(), name="auth_mfa_step_up"),
    path("api/auth/mfa/recovery-codes/", MfaRecoveryCodesView.as_view(), name="auth_mfa_recovery_codes"),
    path("api/auth/mfa/disable/", MfaDisableView.as_view(), name="auth_mfa_disable"),
    path("api/auth/mfa/sessions/revoke/", MfaRevokeSessionsView.as_view(), name="auth_mfa_revoke_sessions"),
    path("api/team/permissions/catalog/", team_permissions_catalog, name="team_permissions_catalog"),
    path("api/team/performance/", team_performance, name="team_performance"),
    path("api/export/<str:entity_type>/", export_entity, name="export_entity"),
    path("api/import-templates/<str:entity_type>/", import_template, name="import_template"),
    path("api/data/sales/", manual_sale, name="manual_sale"),
    path("api/data/catalog-items/", manual_catalog_item, name="manual_catalog_item"),
    path("api/security/audit/", security_audit, name="security_audit"),
    path("api/security/login-history/", security_login_history, name="security_login_history"),
    path("api/security/risk-summary/", security_risk_summary, name="security_risk_summary"),
    path("api/analytics/owner-dashboard/", owner_dashboard, name="owner_dashboard"),
    path("api/analytics/reports/summary/", report_summary, name="analytics_report_summary"),
    path("api/analytics/reports/records/", report_records, name="analytics_report_records"),
    path("api/analytics/reports/crm-entities/", report_crm_entities, name="analytics_report_crm_entities"),
    path("api/analytics/reports/accruals/", report_accrual_register, name="analytics_report_accruals"),
    path("api/analytics/reports/reconciliation/", report_financial_reconciliation, name="financial_reconciliation"),
    path("api/analytics/reports/balances/<str:register>/", balance_register, name="financial_balance_register"),
    path("api/analytics/reports/cashflow/", cashflow_report, name="financial_cashflow_report"),
    path("api/analytics/reports/cashflow/cash-shift-check/", cashflow_shift_check, name="cashflow_shift_check"),
    path("api/payments/payables-preview/", payables_preview, name="supplier_payables_preview"),
    path("api/payments/payables-preview/csv/", payables_preview_csv, name="supplier_payables_preview_csv"),
    path("api/payroll/fixed-terms/", payroll_fixed_terms_view, name="payroll_fixed_terms"),
    path("api/payroll/example/", payroll_example_view, name="payroll_example"),
    path("api/payroll/contracts/", payroll_contracts_view, name="payroll_contracts"),
    path("api/payroll/contracts/<int:contract_id>/download/", payroll_contract_download, name="payroll_contract_download"),
    path("api/payroll/contracts/<int:contract_id>/review/", payroll_contract_review, name="payroll_contract_review"),
    path("api/analytics/reports/material-costs/", visit_cost_report, name="financial_material_costs"),
    path("api/analytics/reports/finance-overview/", finance_overview, name="financial_overview"),
    path("api/analytics/reports/profit-loss/", profit_loss_report, name="financial_profit_loss"),
    path("api/analytics/reports/tax-example/", tax_example_view, name="financial_tax_example"),
    path("api/financial-history-preview/", migration_preview, name="financial_history_preview"),
    path("api/receivables/<int:fact>/terms/", receivable_terms_view, name="receivable_terms"),
    path("api/analytics/reports/finance-sources/", finance_sources_view, name="financial_sources_report"),
    path("api/analytics/reports/finance-journal/", journal_report, name="financial_operations_report"),
    path("api/analytics/finance-capabilities/", finance_capabilities_view, name="finance_capabilities"),
    path("api/analytics/finance-capabilities/payroll-visibility/", payroll_visibility_view, name="payroll_visibility"),
    path("api/analytics/reports/kpi-preview/", kpi_simulation, name="analytics_kpi_preview"),
    path("api/analytics/reports/personal-kpi/", personal_kpi_view, name="personal_kpi"),
    path("api/analytics/reports/team-kpi/", team_kpi_view, name="team_kpi"),
    path("api/analytics/reports/kpi-target-preview/", preview_kpi_target, name="kpi_target_preview"),
    path("api/analytics/reports/export/", report_export, name="analytics_report_export"),
    path("api/analytics/reports/kpi-attribution/", kpi_attribution_view, name="analytics_kpi_attribution"),
    path("api/platform/ping/", platform_ping, name="platform_ping"),
    path("api/work-queues/", work_queues, name="work_queues"),
    path("api/platform/overview/", platform_overview, name="platform_overview"),
    path("api/platform/operations-health/", platform_operations_health_view, name="platform_operations_health"),
    path("api/platform/operations-worklist/", platform_worklist, name="platform_operations_worklist"),
    path("api/platform/ai/rules/", platform_ai_rules, name="platform_ai_rules"),
    path("api/platform/ai/calls/", platform_ai_calls, name="platform_ai_calls"),
    path("api/platform/merchants/", platform_merchants, name="platform_merchants"),
    path("api/platform/merchants/<int:business_id>/", platform_merchant_detail, name="platform_merchant_detail"),
    path("api/platform/merchants/<int:business_id>/crm/<str:kind>/", platform_clinic_records),
    path("api/platform/merchants/<int:business_id>/crm/<str:kind>/<int:record_id>/", platform_clinic_record),
    path("api/platform/merchants/<int:business_id>/crm/<str:kind>/<int:record_id>/<str:section>/", platform_clinic_record_section),
    path("api/platform/merchants/<int:business_id>/crm-access-log/", platform_clinic_access_log),
    path("api/platform/merchants/<int:business_id>/details/", platform_business_details),
    path("api/platform/merchants/<int:business_id>/ownership/", platform_business_ownership),
    path("api/platform/merchants/<int:business_id>/ownership/<uuid:transfer_id>/", platform_ownership_action),
    path("api/platform/merchants/<int:business_id>/support-actions/", platform_merchant_support_action, name="platform_merchant_support_action"),
    path("api/platform/activate-landing/", platform_activate_landing, name="platform_activate_landing"),
    path("api/pilot/readiness/", PilotReadinessView.as_view(), name="pilot_readiness"),
    path("api/onboarding/templates/", onboarding_templates, name="onboarding_templates"),
    path("api/onboarding/status/", onboarding_status, name="onboarding_status"),
    path("api/onboarding/formy-progress/", formy_progress, name="formy_progress"),
    path("api/onboarding/apply-template/", apply_onboarding_template, name="apply_onboarding_template"),
    path("api/onboarding/demo-data/", onboarding_demo_data, name="onboarding_demo_data"),
    path("api/onboarding/setup-channel/", onboarding_setup_channel, name="onboarding_setup_channel"),
    path("api/onboarding/first-message/", onboarding_first_message, name="onboarding_first_message"),
    path("api/files/private/<path:file_path>/", private_media_file, name="private_media_file"),
    path("api/public/website-chat/<uuid:public_token>/", PublicWebsiteChatChannelView.as_view(), name="public_website_chat_channel"),
    path("api/public/forms/<uuid:public_id>/", PublicLeadFormView.as_view(), name="public_lead_form"),
    path("api/public/forms/<uuid:public_id>/submit/", PublicLeadFormSubmitView.as_view(), name="public_lead_form_submit"),
    path(
        "api/public/website-chat/<uuid:public_token>/conversations/",
        PublicWebsiteChatConversationCreateView.as_view(),
        name="public_website_chat_conversation_create",
    ),
    path(
        "api/public/website-chat/<uuid:public_token>/conversations/<uuid:conversation_id>/messages/",
        PublicWebsiteChatMessageCreateView.as_view(),
        name="public_website_chat_message_create",
    ),
    path("api/integrations/google/", GoogleOAuthView.as_view()),
    path("api/integrations/google/<str:operation>/", GoogleOAuthView.as_view()),
    path("api/integrations/google/connections/<int:pk>/disconnect/", GoogleDisconnectView.as_view()),
    path("api/integrations/google/connections/<int:pk>/sheets/<str:operation>/", GoogleSheetsView.as_view()),
    path("api/integrations/google/connections/<int:pk>/calendar/<str:operation>/", GoogleCalendarView.as_view()),
    path("api/integrations/telegram/webhook/", TelegramWebhookView.as_view(), name="telegram_webhook"),
    path("api/integrations/ycloud/channels/<int:pk>/", YCloudSetupView.as_view(), name="ycloud_setup"),
    path("api/integrations/ycloud/webhook/", YCloudWebhookView.as_view(), name="ycloud_webhook"),
    path("api/integrations/whatsapp/webhook/", WhatsAppWebhookView.as_view(), name="whatsapp_webhook"),
    path("api/integrations/instagram/webhook/", InstagramWebhookView.as_view(), name="instagram_webhook"),
    path("api/public-api/clients/", PublicApiClientsView.as_view(), name="public_api_clients"),
    path("api/ai/agents/", AIRuntimeAgentsView.as_view(), name="ai_runtime_agents"),
    path("api/ai/speech/", SpeechView.as_view(), name="ai_speech"),
    path("api/ai/formy/inbox-schedule/", FormyInboxScheduleView.as_view(), name="formy_inbox_schedule"),
    path("api/ai/speech/session/", SpeechSessionView.as_view(), name="ai_speech_session"),
    path("api/ai/conversations/", AgentConversationListView.as_view(), name="ai_conversations"),
    path("api/ai/conversations/<uuid:conversation_id>/", AgentConversationDetailView.as_view(), name="ai_conversation"),
    path("api/ai/conversations/<uuid:conversation_id>/turns/", AgentConversationTurnsView.as_view(), name="ai_conversation_turns"),
    path("api/ai/conversations/<uuid:conversation_id>/turns/<int:turn_id>/speech/", FormyTurnSpeechView.as_view(), name="ai_formy_turn_speech"),
    path("api/ai/conversations/<uuid:conversation_id>/reset-memory/", AgentConversationResetView.as_view(), name="ai_conversation_reset"),
    path("api/ai/conversations/<uuid:conversation_id>/turns/<int:turn_id>/cancel/", AgentTurnCancelView.as_view(), name="ai_turn_cancel"),
    path("api/ai/conversations/<uuid:conversation_id>/turns/<int:turn_id>/retry/", AgentTurnRetryView.as_view(), name="ai_turn_retry"),
    path("api/ai/conversations/<uuid:conversation_id>/turns/<int:turn_id>/confirm/", AgentTurnConfirmView.as_view(), name="ai_turn_confirm"),
    path("api/ai/assistant/status/", AIAssistantStatusView.as_view(), name="ai_assistant_status"),
    path("api/ai/assistant/chat/", AIAssistantChatView.as_view(), name="ai_assistant_chat"),
    path("api/ai/analyst/brief/", AIAnalystBriefView.as_view(), name="ai_analyst_brief"),
    path("api/ai/analyst/history/", AIHistoryView.as_view(), name="ai_analyst_history"),
    path("api/ai/crm/read/", CRMReadView.as_view(), name="ai_crm_read"),
    path("api/ai/crm/plan/", CRMPlanView.as_view(), name="ai_crm_plan"),
    path("api/ai/owner-brief/daily/", AIOwnerDailyBriefView.as_view(), name="ai_owner_daily_brief"),
    path("api/ai/tools/suggest/", AIToolSuggestView.as_view(), name="ai_tools_suggest"),
    path("api/ai/tools/<int:log_id>/execute/", AIToolExecuteView.as_view(), name="ai_tools_execute"),
    path("api/", include("apps.support.urls")),
    path("api/dental/colleague-data/", ColleagueDataView.as_view(), name="dental-colleague-data"),
    path("api/client-payments/", include("apps.payments.visit_price_correction_api")),
    path("api/", include(router.urls)),
]
