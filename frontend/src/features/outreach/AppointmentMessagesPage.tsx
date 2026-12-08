import { useQueryClient } from "@tanstack/react-query";
import { DraftGuard } from "../../components/actions/DraftGuard";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { useI18n } from "../../lib/i18n";
import { hasPermission } from "../../lib/permissions";
import { useAuth } from "../auth/AuthProvider";
import { AppointmentMessagesSection } from "../settings/sections/AppointmentMessagesSection";
import { useSettingsMessages } from "../settings/useSettingsMessages";

type Business = NonNullable<ReturnType<typeof useActiveBusiness>["business"]>;

export default function AppointmentMessagesPage() {
  const { business } = useActiveBusiness();
  const { user } = useAuth();
  if (!business || !user) return null;
  const canEdit = hasPermission(user, business.id, "clinic_messages", "update");
  return <AppointmentMessagesEditor key={`${user.id}:${business.id}:${canEdit}`} business={business} userId={user.id} hasUpdatePermission={canEdit} />;
}

function AppointmentMessagesEditor({ business, userId, hasUpdatePermission }: { business: Business; userId: number; hasUpdatePermission: boolean }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const messages = useSettingsMessages({ business, userId, queryClient });
  const canEdit = hasUpdatePermission && messages.appointmentMessageSettings.data?.can_edit === true;
  return <>
    <DraftGuard dirty={canEdit && Object.keys(messages.appointmentMessageDrafts).length > 0} pending={messages.appointmentMessageMutation.isPending} />
    <AppointmentMessagesSection t={t} canEdit={canEdit} {...messages} />
  </>;
}
