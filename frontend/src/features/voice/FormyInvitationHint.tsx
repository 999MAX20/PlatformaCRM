import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { teamApi } from "../../api/team";
import { Button } from "../../components/ui/Button";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";
import { FormyAvatar } from "./FormyAvatar";
import { invitationStatus } from "./invitationStatus";

export function FormyInvitationHint({ business, email, canViewStatus }: { business: Id; email: string; canViewStatus: boolean }) {
  const { t, language } = useI18n();
  const locale = language === "kk" ? "kk-KZ" : language === "en" ? "en-US" : "ru-RU";
  const [opened, setOpened] = useState(false);
  const query = useQuery({ queryKey: ["formy-invitation-status", business, email],
    queryFn: () => teamApi.allInvitations(business), enabled: opened && canViewStatus,
    staleTime: 0, gcTime: 0, retry: false });
  const current = invitationStatus(query.data || [], business, email);
  return <section className="mb-4 space-y-2 rounded-control border border-platforma-border p-3" aria-label={t("voice.formy")}>
    <div className="flex items-start gap-3"><FormyAvatar portrait /><div className="min-w-0">
      <p className="text-sm font-semibold">{t("voice.formy")}</p>
      <p role="status" className="text-sm leading-6">{t("voice.invitationExists")}</p>
    </div></div>
    {canViewStatus && <Button type="button" variant="secondary" className="min-h-11" aria-expanded={opened} onClick={() => setOpened(value => !value)}>{t(opened ? "voice.invitationHideStatus" : "voice.invitationOpenStatus")}</Button>}
    {canViewStatus && opened && <div className="space-y-2">
      {query.isFetching ? <LoadingState /> : query.error ? <ErrorState error={query.error} action={<Button type="button" onClick={() => void query.refetch()}>{t("common.retry")}</Button>} />
        : current ? <div className="space-y-1 text-sm" role="status">
          <p className="break-all">{current.email}</p>
          <p>{t("voice.invitationCurrentStatus", { status: t(`status.${current.status}`) })}</p>
          {current.status === "pending" && <time dateTime={current.expires_at}>{t("voice.invitationExpires", { date: new Date(current.expires_at).toLocaleString(locale) })}</time>}
        </div> : <p role="status" className="text-sm">{t("voice.invitationNotFound")}</p>}
    </div>}
  </section>;
}
