import { ActualVisitEntry } from "./ActualVisitEntry";
import { ReadyForPrint } from "./documents/ReadyForPrint";
import { useAuth } from "../auth/AuthProvider";
import { patientCardActions } from "../../lib/permissions";
import { DocumentIssuanceEntry } from "./DocumentIssuanceEntry";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useImperativeHandle, useRef, useState, type Ref } from "react";
import { medicalPatientsApi } from "../../api/medicalPatients";
import { Select } from "../../components/ui/Select";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";
import { ClientClinicalEntry } from "./ClientClinicalEntry";
import type { ClinicalEntryHandle } from "./ClinicalAppointmentEntry";
import { PatientParticipationEntry } from "./ParticipationEntry";

export function DentalClientClinical({ businessId, clientId, userId, navigationRef, onDirtyChange, initialTab, documentsOnly = false }: {
  documentsOnly?: boolean;
  initialTab?: "documents"; businessId: number; clientId: number; userId: number; navigationRef: Ref<ClinicalEntryHandle>; onDirtyChange: (dirty: boolean) => void;
}) {
  const { t } = useI18n();
  const { user } = useAuth();
  const actions = patientCardActions(user, businessId);
  const [branch, setBranch] = useState("");
  const clinical = useRef<ClinicalEntryHandle>(null);
  const actualOpen = useRef(false);
  const onActualOpen = useCallback((value: boolean) => { actualOpen.current = value; onDirtyChange(value); }, [onDirtyChange]);
  useImperativeHandle(navigationRef, () => ({ beforeLeave: () => actualOpen.current ? Promise.resolve(false) : clinical.current?.beforeLeave() ?? Promise.resolve(true) }));
  const query = useQuery({ queryKey: ["patient-card-branches", businessId, userId],
    queryFn: ({ signal }) => medicalPatientsApi.cardBranches(businessId, signal) });
  const available = query.data ?? [];
  const selected = branch || (available.length === 1 ? String(available[0].id) : "");
  const valid = available.some(item => String(item.id) === selected);
  if (query.isPending) return <LoadingState />;
  if (query.error) return <ErrorState error={query.error} onReadRetry={() => query.refetch({ cancelRefetch: false })} retrying={query.isFetching} />;
  if (!available.length) return <p role="status" className="text-sm text-platforma-subtle">{t("settings.table.noClinicalBranches")}</p>;
  return <div className="space-y-4">
    <Select label={t("medical.branch")} value={selected} options={[
      { value: "", label: t("medical.selectBranch") }, ...available.map(item => ({ value: item.id, label: item.name })),
    ]} onChange={event => { const next = event.target.value; void (async () => {
      if (await (clinical.current?.beforeLeave() ?? Promise.resolve(true))) setBranch(next);
    })(); }} />
    {valid ? <>
      {actions.print && <ReadyForPrint businessId={businessId} clientId={clientId} branchId={Number(selected)} />}
      {actions.issue && <DocumentIssuanceEntry key={`issue:${selected}`} businessId={businessId} clientId={clientId} branchId={Number(selected)} beforeOpen={() => clinical.current?.beforeLeave() ?? Promise.resolve(true)} onOpenChange={onActualOpen} />}
      {!documentsOnly && actions.visit && <ActualVisitEntry key={`actual:${selected}`} scope={{ business_id: businessId, client_id: clientId, branch_id: Number(selected) }}
        beforeOpen={() => clinical.current?.beforeLeave() ?? Promise.resolve(true)} onOpenChange={onActualOpen} />}
      {!documentsOnly && actions.records && <ClientClinicalEntry key={selected} businessId={businessId} clientId={clientId} branchId={Number(selected)} embedded initialTab={initialTab} navigationRef={clinical} onDirtyChange={onDirtyChange} />}
      {!documentsOnly && actions.team && <div className="border-t border-platforma-border pt-4">
        <PatientParticipationEntry key={`team:${selected}`} businessId={businessId} clientId={clientId} branchId={Number(selected)} />
      </div>}
    </> : <p className="text-sm text-platforma-subtle">{t("medical.selectBranch")}</p>}
  </div>;
}
