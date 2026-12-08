import { useTemplateAccess } from "../medical/templates/useTemplateAccess";
import { useCredentialAccess } from "../medical/credentials/useCredentialAccess";
import { useSettingsQuickReplies } from "./useSettingsQuickReplies";
import { useSettingsCustomFields } from "./useSettingsCustomFields";
import { useSettingsSecurity } from "./useSettingsSecurity";
import { useSettingsBilling } from "./useSettingsBilling";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";

import { businessesApi } from "../../api/businesses";

import { useActionConfirm } from "../../components/actions/ActionConfirmProvider";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { useI18n } from "../../lib/i18n";
import { canOpenFinanceSettings, hasPermission } from "../../lib/permissions";
import type { Business } from "../../types";
import { useAuth } from "../auth/AuthProvider";
import { useSettingsSectionNavigation } from "./hooks/useSettingsSectionNavigation";
import {
  settingsGroupOrder,
  settingsSections,
} from "./settingsConfig";

export function useSettingsModel() {
  const templateAccess = useTemplateAccess();
  const credentialAccess = useCredentialAccess();
  const [credentialDraftState, setCredentialDraftState] = useState({ dirty: false, pending: false });
  const [templateDraftState, setTemplateDraftState] = useState({ dirty: false, pending: false });
  const [profileDraftState, setProfileDraftState] = useState({ dirty: false, pending: false });
  const [employeeDraftState, setEmployeeDraftState] = useState({ dirty: false, pending: false });
  const { t, language } = useI18n();

  const confirmAction = useActionConfirm();

  const queryClient = useQueryClient();

  const { business, isLoading } = useActiveBusiness();

  const { user } = useAuth();

  const canViewBilling = hasPermission(user, business?.id, "billing", "view");

  const canViewTeam = hasPermission(user, business?.id, "team", "view");

  const canGrantEmployeeAccess = Boolean(business && user && !user.is_platform_user && String(business.owner) === String(user.id));

  const canManageTeam = hasPermission(user, business?.id, "team", "manage");

  const canViewAudit = hasPermission(user, business?.id, "audit_logs", "view");


  const canManageSettings = hasPermission(
    user,
    business?.id,
    "settings",
    "update",
  );

  const canManageConversations = hasPermission(
    user,
    business?.id,
    "conversations",
    "manage",
  );

  async function confirmDelete(label: string, action = "settings.delete") {
    const result = await confirmAction({
      title: t(action),
      description: label ? `${t(action)}: ${label}` : t(action),
      confirmLabel: t(action),
      tone: "danger",
    });
    return result.confirmed;
  }

  const allowedSettingsSections = useMemo(
    () =>
      settingsSections.filter((section) => {
        if (section.hidden) return false;
        if (section.id === "finance-capabilities") return canOpenFinanceSettings(user, business?.id);
        if (section.id === "medical-templates") return templateAccess.allowed;
        if (section.id === "medical-credentials") return credentialAccess.allowed;
        if (
          section.id === "business-profile" ||
          section.id === "custom-fields"
        )
          return canManageSettings;
        if (section.id === "team-access") return canViewTeam;
        if (section.id === "security-center") return canViewAudit;
        if (section.id === "quick-replies") return canManageConversations;
        if (section.id === "billing" || section.id === "usage")
          return canViewBilling;
        return hasPermission(
          user,
          business?.id,
          section.resource,
          section.action || "view",
        );
      }),
    [
      business?.id,
      business?.owner,
      business?.business_type,
      canManageConversations,
      canManageSettings,
      canManageTeam,
      canViewAudit,
      canViewBilling,
      canViewTeam,
      templateAccess.allowed,
      credentialAccess.allowed,
      user,
    ],
  );

  const {
    activeSettingsSection,
    allowedSettingsSectionIds,
    setActiveSettingsSection,
  } = useSettingsSectionNavigation(allowedSettingsSections, !templateAccess.checking && !credentialAccess.checking);

  const {
    quickReplyForm,
    setQuickReplyForm,
    editingQuickReplyId,
    setEditingQuickReplyId,
    quickReplyEditForm,
    setQuickReplyEditForm,
    quickReplies,
    quickReplyMutation,
    updateQuickReplyMutation,
    removeQuickReplyMutation,
    startEditingQuickReply,
    quickReplyChannelOptions,
  } = useSettingsQuickReplies({
    business,
    canManageConversations,
    activeSettingsSection,
    queryClient,
    t,
  });
  const { customFields, updateCustomFieldMutation, removeCustomFieldMutation } =
    useSettingsCustomFields({
      business,
      canManageSettings,
      activeSettingsSection,
      allowedSettingsSectionIds,
      queryClient,
    });
  const { auditLogs, loginHistory, supportGrants, securityFilters, setSecurityFilters } = useSettingsSecurity({
    business,
    canViewAudit,
    activeSettingsSection,
  });
  const { entitlements } = useSettingsBilling({
    business,
    canViewBilling: canViewBilling && allowedSettingsSectionIds.has("usage"),
    activeSettingsSection,
  });
  const mutation = useMutation({
    mutationFn: (payload: Partial<Business>) =>
      business
        ? businessesApi.update({ id: business.id, payload })
        : businessesApi.create(payload),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: ["businesses"] }),
  });

  const translatedSettingsSections = allowedSettingsSections
    .map((section) => ({
      ...section,
      label: t(section.id === "integrations" ? "nav.integrations"
        : section.id === "team-access" ? "settings.redesign.employees"
        : `settings.section.${section.id}`),
      group:
        section.group || "business",
    }));

  const translatedSettingsGroups = settingsGroupOrder
    .map((groupKey) => ({
      key: groupKey,
      label: t(`settings.group.${groupKey}`),
      sections: translatedSettingsSections.filter(
        (section) => section.group === groupKey,
      ),
    }))
    .filter((item) => item.sections.length);

  const locale =
    language === "kk" ? "kk-KZ" : language === "en" ? "en-US" : "ru-RU";

  return {
    securityFilters,
    setSecurityFilters,
    profileDraftState,
    setProfileDraftState,
    employeeDraftState,
    setEmployeeDraftState,
    activeSettingsSection,
    allowedSettingsSectionIds,
    allowedSettingsSections,
    auditLogs,
    business,
    canManageTeam,
    confirmDelete,
    customFields,
    editingQuickReplyId,
    entitlements,
    isLoading: isLoading || templateAccess.checking || credentialAccess.checking,
    templateDraftState,
    credentialDraftState,
    setCredentialDraftState,
    setTemplateDraftState,
    locale,
    canGrantEmployeeAccess,
    loginHistory,
    mutation,
    quickReplies,
    quickReplyChannelOptions,
    quickReplyEditForm,
    quickReplyForm,
    quickReplyMutation,
    removeCustomFieldMutation,
    removeQuickReplyMutation,
    setActiveSettingsSection,
    setEditingQuickReplyId,
    setQuickReplyEditForm,
    setQuickReplyForm,
    startEditingQuickReply,
    supportGrants,
    t,
    translatedSettingsGroups,
    translatedSettingsSections,
    updateCustomFieldMutation,
    updateQuickReplyMutation,
  };
}
export type SettingsModel = ReturnType<typeof useSettingsModel>;
