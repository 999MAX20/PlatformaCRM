import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { notificationsApi } from "../../api/notifications";
import { Card } from "../../components/ui/Card";
import { Switch } from "../../components/ui/Switch";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { useI18n } from "../../lib/i18n";
import { setNotificationCardsPreference, useNotificationCardsPreference } from "../../lib/notificationCards";
import type { Notification } from "../../types";
import { useAuth } from "../auth/AuthProvider";
import { SettingsFeedback } from "../settings/components/SettingsLayout";
import { SettingsQueryState } from "../settings/components/SettingsQueryState";

export function NotificationPreferencesCard() {
  const { business } = useActiveBusiness();
  const { user } = useAuth();
  return <PersonalPreferences key={`${business?.id}:${user?.id}`} />;
}

function PersonalPreferences() {
  const { t } = useI18n();
  const { business } = useActiveBusiness();
  const { user } = useAuth();
  const cache = useQueryClient();
  const cardsEnabled = useNotificationCardsPreference(user?.id, business?.id);
  const preferences = useQuery({
    queryKey: ["notification-preferences", business?.id, user?.id],
    queryFn: () => notificationsApi.personalPreferences(business!.id),
    enabled: Boolean(business && user),
  });
  const save = useMutation({
    mutationFn: ({ category, enabled }: { category: Notification["category"]; enabled: boolean }) => {
      if (!business || !user) throw new Error(t("account.businessRequired"));
      return notificationsApi.savePersonalPreference(business.id, category, enabled);
    },
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: ["notification-preferences"] });
      void cache.invalidateQueries({ queryKey: ["notifications"] });
      void cache.invalidateQueries({ queryKey: ["notifications-summary"] });
    },
  });
  return <Card id="notifications" padding="md" className="scroll-mt-36 lg:scroll-mt-24">
    <h2 className="mb-2 text-base font-bold">{t("account.notificationsEyebrow")}</h2>
    <p className="mb-4 text-sm leading-6 text-platforma-subtle">{t("settings.workflow.personalNotifications", { business: business?.name || "—" })}</p>
    {!business ? <p className="text-sm">{t("account.notificationsNoBusiness")}</p> : <>
      <div className="mb-3 flex items-center justify-between gap-4 border-b border-platforma-border pb-4">
        <label htmlFor="notification-cards-enabled" className="text-sm font-semibold">{t("notification.cardsEnabled")}<span className="mt-1 block text-xs font-normal text-platforma-subtle">{t("notification.cardsHint")}</span></label>
        <Switch id="notification-cards-enabled" label={t("notification.cardsEnabled")} checked={cardsEnabled}
          onChange={enabled => { if (user) setNotificationCardsPreference(user.id, business.id, enabled); }} />
      </div>
      <SettingsQueryState queries={[preferences]} />
      {preferences.isSuccess && <div className="divide-y divide-platforma-border">
        {preferences.data.map(item => {
          const enabled = item.in_app_enabled;
          const titleKey = `notification.category.${item.category === "ai_alerts" ? "aiAlerts" : item.category}`;
          const current = save.variables?.category === item.category;
          return <div key={item.category} className="py-3">
            <div className="flex min-h-11 items-center justify-between gap-4">
              <label htmlFor={`account-notification-${item.category}`} className="min-w-0 cursor-pointer">
                <span className="block text-sm font-semibold">{t(titleKey)}</span>
              </label>
              <Switch id={`account-notification-${item.category}`} label={t(titleKey)} checked={enabled}
                disabled={save.isPending || preferences.isFetching} isLoading={current && save.isPending}
                onChange={value => save.mutate({ category: item.category, enabled: value })} />
            </div>
            {current && <div className="mt-2"><SettingsFeedback error={save.error} saved={save.isSuccess} /></div>}
          </div>;
        })}
      </div>}
    </>}
  </Card>;
}
