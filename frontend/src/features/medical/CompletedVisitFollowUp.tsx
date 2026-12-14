import { useCallback, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import axios from "axios";
import { medicalReceptionApi } from "../../api/medicalReception";
import { getApiErrorMessage } from "../../api/client";
import { Button } from "../../components/ui/Button";
import { Modal } from "../../components/ui/Modal";
import { ErrorState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";
import { ClinicalFollowUp } from "./ClinicalFollowUp";
import { ClinicalFollowUpResults } from "./ClinicalFollowUpResults";

export function CompletedVisitFollowUp({ businessId, appointmentId, userId }: {
  businessId: number; appointmentId: number; userId?: string | number;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [resultsRevision, setResultsRevision] = useState(0);
  const closeControl = useRef<{ close: () => void }>(null);
  const access = useQuery({
    queryKey: ["medical-completed-follow-up", userId, businessId, appointmentId],
    queryFn: ({ signal }) => medicalReceptionApi.completedScope({ business_id: businessId, appointment_id: appointmentId }, signal),
    retry: false, gcTime: 0,
  });
  const refetch = access.refetch;
  const refresh = useCallback(() => {
    setOpen(false);
    void refetch();
  }, [refetch]);
  if (axios.isAxiosError(access.error) && [401, 403, 404].includes(access.error.response?.status ?? 0)) return null;
  if (access.error) return <ErrorState message={getApiErrorMessage(access.error)}
    action={<Button variant="secondary" onClick={refresh}>{t("common.retry")}</Button>} />;
  if (!access.data) return null;
  const { revision, plan_version_id: planVersionId, plan_steps: planSteps, ...scope } = access.data;
  return <>
    <Button id="completed-visit-follow-up" type="button" variant="secondary" title={t("medical.reception.request")}
      onClick={() => setOpen(true)}>{t("medical.reception.repeatVisit")}</Button>
    <ClinicalFollowUpResults key={resultsRevision} scope={{ business_id: businessId, ...scope }}
      planSteps={planSteps} planVersionId={planVersionId} onDenied={refresh} unsaved={false} appointmentPage />
    <Modal open={open} title={t("medical.reception.request")} onClose={() => closeControl.current?.close()}
      closeOnBackdrop={false} focusReturnId="completed-visit-follow-up" size="md"
      className="[&>header]:h-auto [&>header]:min-h-16 [&>header]:py-3 [&>header>h2]:whitespace-normal">
      {open && <ClinicalFollowUp scope={{ business_id: businessId, ...scope }} revision={revision} planSteps={planSteps}
        onClose={() => { setOpen(false); setResultsRevision(value => value + 1); }} onDenied={refresh} onReload={refresh} closeControl={closeControl} />}
    </Modal>
  </>;
}
