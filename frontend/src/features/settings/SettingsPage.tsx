import { useSectionQueryFailure } from "../../components/ui/SectionReadFailure";
import { Navigate, useLocation } from "react-router";
import { DraftGuard } from "../../components/actions/DraftGuard";
import { ForbiddenState, LoadingState } from "../../components/ui/StateViews";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { useAuth } from "../auth/AuthProvider";
import { SettingsNavigation } from "./components/SettingsNavigation";
import { SettingsQueryState } from "./components/SettingsQueryState";
import { BillingSection } from "./sections/BillingSection";
import { BusinessProfileSection } from "./sections/BusinessProfileSection";
import { CustomFieldsSection } from "./sections/CustomFieldsSection";
import { QuickRepliesSection } from "./sections/QuickRepliesSection";
import { SecuritySection } from "./sections/SecuritySection";
import { EmployeeAccessSection } from "./sections/EmployeeAccessSection";
import { UsageSection } from "./sections/UsageSection";
import { useSettingsModel } from "./useSettingsModel";
import { IntegrationsSection } from "./sections/IntegrationsSection";
import { MedicalTemplatesSection } from "./sections/MedicalTemplatesSection";
import { MedicalCredentialsSection } from "./sections/MedicalCredentialsSection";
import { FinanceCapabilitiesSection } from "./sections/FinanceCapabilitiesSection";

const sections = [
  ["integrations", IntegrationsSection],
  ["business-profile", BusinessProfileSection],
  ["finance-capabilities", FinanceCapabilitiesSection],
  ["team-access", EmployeeAccessSection],
  ["medical-templates", MedicalTemplatesSection],
  ["medical-credentials", MedicalCredentialsSection],
  ["security-center", SecuritySection],
  ["quick-replies", QuickRepliesSection],
  ["custom-fields", CustomFieldsSection],
  ["billing", BillingSection],
  ["usage", UsageSection],
] as const;

export function SettingsPage() {
  const { hash, pathname, search } = useLocation();
  const { user } = useAuth();
  const businessQuery = useActiveBusiness();
  const { business } = businessQuery;
  const sectionFailure = useSectionQueryFailure(businessQuery);
  if (sectionFailure) return sectionFailure;
  if (hash === "#notification-preferences") return <Navigate to="/app/account#notifications" replace />;
  if (hash === "#voice-input") return <Navigate to="/app/settings/voice" replace />;
  if (hash === "#roles") {
    return <Navigate to={{ pathname, search, hash: "#team-access" }} replace />;
  }
  if (!business && businessQuery.isError) return <SettingsQueryState queries={[businessQuery]} />;
  return <BusinessSettingsPage key={`${user?.id ?? "no-user"}:${business?.id ?? "no-business"}`} />;
}
function BusinessSettingsPage() {
  const model = useSettingsModel();
  if (model.isLoading) return <LoadingState scope="page" />;
  if (!model.business) return <p className="p-5 text-sm text-platforma-subtle">{model.t("settings.redesign.noBusiness")}</p>;
  if (!model.allowedSettingsSections.length) return <ForbiddenState />;
  return <div data-testid="settings-workspace-ready" className={model.activeSettingsSection === "finance-capabilities"
    ? "settings-workspace min-w-0" : "settings-workspace grid items-start gap-4 lg:grid-cols-[216px_minmax(0,1fr)]"}>
    <DraftGuard allowHashNavigation dirty={model.credentialDraftState.dirty || model.profileDraftState.dirty || model.templateDraftState.dirty || model.employeeDraftState.dirty}
      pending={model.credentialDraftState.pending || model.profileDraftState.pending || model.templateDraftState.pending || model.employeeDraftState.pending} />
    {model.activeSettingsSection !== "finance-capabilities" && <SettingsNavigation activeSettingsSection={model.activeSettingsSection} navigationTitle={model.t("settings.navigationTitle")}
      setActiveSettingsSection={model.setActiveSettingsSection} employeeDraft={model.employeeDraftState}
      translatedSettingsGroups={model.translatedSettingsGroups}
      translatedSettingsSections={model.translatedSettingsSections} />}
    <div className="min-w-0" data-testid="settings-section-content">
      {sections.map(([id, Section]) => {
        if (!model.allowedSettingsSectionIds.has(id)) return null;
        return <Section key={id} model={model} />;
      })}
    </div>
  </div>;
}
