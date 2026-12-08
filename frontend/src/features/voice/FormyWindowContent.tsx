import { lazy, Suspense, type RefObject } from "react";
import { useQuery } from "@tanstack/react-query";
import { speechApi } from "../../api/speech";
import { Button } from "../../components/ui/Button";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";
import type { voiceCardContext } from "./context";
import { useFormyPlacement } from "./useFormyPlacement";

const VoicePanel = lazy(() => import("./VoicePanel").then(module => ({ default: module.VoicePanel })));

export function FormyWindowContent({ userId, businessId, currentEntity, currentBranch, initialConversation, panel }: {
  userId: Id; businessId: Id; currentEntity?: ReturnType<typeof voiceCardContext>;
  currentBranch?: number; initialConversation?: string; panel: RefObject<HTMLElement | null>;
}) {
  const { t } = useI18n();
  const status = useQuery({ queryKey: ["voice-status", userId, businessId], queryFn: () => speechApi.status(businessId), retry: false, staleTime: 0 });
  useFormyPlacement(panel);
  return <>
    {status.isLoading && <LoadingState />}
    {status.error && <ErrorState error={status.error} action={<Button onClick={() => status.refetch()}>{t("common.retry")}</Button>} />}
    {!status.isError && status.data && <Suspense fallback={<LoadingState />}><VoicePanel key={status.data.business} userId={userId} status={status.data} currentEntity={currentEntity} currentBranch={currentBranch} initialConversation={initialConversation} /></Suspense>}
  </>;
}
