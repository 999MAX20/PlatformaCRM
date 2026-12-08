import { useCrmConfirm } from "../../components/actions/useCrmConfirm";
import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useSearchParams } from "react-router";
import axios from "axios";
import { branchesApi } from "../../api/branches";
import { medicalPatientsApi, type PatientAdministration, type PatientAdministrationAccess, type PatientScope } from "../../api/medicalPatients";
import { getApiErrorMessage } from "../../api/client";
import { Button } from "../../components/ui/Button";
import { Select } from "../../components/ui/Select";
import { Modal } from "../../components/ui/Modal";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { useUnsavedEntryWarning } from "../auth/useUnsavedEntryWarning";
import { useI18n } from "../../lib/i18n";
import { PatientIdentityForm, type PatientEditMode } from "./PatientIdentityForm";
import { PatientRepresentatives } from "./PatientRepresentatives";
import type { ClinicalEntryHandle } from "./ClinicalAppointmentEntry";

export function PatientAdministrationPanel({ businessId, clientId, clientName, userId, navigationRef, onDirtyChange, sectionNavigation = false }: {
  businessId: number; clientId: number; clientName: string; userId: number;
  navigationRef?: Ref<ClinicalEntryHandle>; onDirtyChange?: (dirty: boolean) => void;
  sectionNavigation?: boolean;
}) {
  const confirmCrm = useCrmConfirm();
  const { t } = useI18n();
  const [search] = useSearchParams();
  const { state } = useLocation();
  const operationsOpen = useRef(false);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  useUnsavedEntryWarning(hasUnsavedChanges);
  const beforeLeave = useCallback(async () => !operationsOpen.current || (await confirmCrm(t("medical.clinical.discard"))), [t, confirmCrm]);
  useImperativeHandle(navigationRef, () => ({ beforeLeave }), [beforeLeave]);
  const onOperationOpen = useCallback((open: boolean) => { operationsOpen.current = open; setHasUnsavedChanges(open); onDirtyChange?.(open); }, [onDirtyChange]);
  const [branch, setBranch] = useState("");
  const [revoked, setRevoked] = useState(false);
  const onDenied = useCallback(() => setRevoked(true), []);
  const branches = useQuery({ queryKey: ["medical-branch-options", businessId, userId], queryFn: () => branchesApi.listAll({ business: businessId }) });
  const available = (branches.data ?? []).filter(item => item.is_active && !item.archived_at && item.can_work);
  const requestedBranch = sectionNavigation ? search.get("branch") : null;
  const appointment = state?.patientPreparationAppointment;
  const linkedBranch = available.find(item => String(item.id) === requestedBranch);
  const selected = branch || (linkedBranch ? String(linkedBranch.id) : available.length === 1 ? String(available[0].id) : "");
  const valid = available.some(item => String(item.id) === selected);
  return <section className={`space-y-4 rounded-card border border-platforma-border bg-surface-card p-4 sm:p-5 w-full max-w-2xl${sectionNavigation ? " patient-data-profile" : ""}`} aria-label={t("medical.title")} data-testid="patient-administration">
    {!sectionNavigation && <h2 className="text-base font-semibold text-platforma-text">{t("medical.title")}</h2>}
    {sectionNavigation && typeof appointment === "number" && Number.isSafeInteger(appointment) && appointment > 0 &&
      <Link className="entity-text-link platforma-focus-ring" to={`/app/appointments/${appointment}`}>{t("medical.page.backToAppointment")}</Link>}
    {branches.isLoading ? <LoadingState /> : branches.error ? <ErrorState message={getApiErrorMessage(branches.error)} action={<Button variant="secondary" onClick={() => void branches.refetch()}>{t("common.retry")}</Button>} /> : <>
      {available.length !== 1 && <Select label={t("medical.branch")} value={selected} onChange={async event => { const next = event.target.value; if (await beforeLeave()) { setBranch(next); setRevoked(false); onOperationOpen(false); } }} options={[
        { value: "", label: t("medical.selectBranch") }, ...available.map(item => ({ value: item.id, label: item.name })),
      ]} />}
      {valid && revoked ? <ErrorState message={t("medical.denied")} action={<Button variant="secondary" onClick={() => setRevoked(false)}>{t("common.retry")}</Button>} /> : valid ? <>
        <PatientInBranch key={`${businessId}:${clientId}:${userId}:${selected}`} clientId={clientId} clientName={clientName} scope={{ business_id: businessId, branch_id: Number(selected) }} onDirtyChange={onOperationOpen} onAccessDenied={onDenied} sectionNavigation={sectionNavigation} />
      </> : <p className="text-sm text-platforma-subtle">{t("medical.selectBranch")}</p>}
    </>}
  </section>;
}

function PatientInBranch({ scope, clientId, clientName, onDirtyChange, onAccessDenied, sectionNavigation }: { scope: PatientScope; clientId: number; clientName: string; onDirtyChange: (dirty: boolean) => void; onAccessDenied: () => void; sectionNavigation: boolean }) {
  const confirmCrm = useCrmConfirm();
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [patient, setPatient] = useState<PatientAdministration | null>(null);
  const [access, setAccess] = useState<PatientAdministrationAccess | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [mode, setMode] = useState<PatientEditMode | null>(null);
  const [saved, setSaved] = useState(false);
  const [formState, setFormState] = useState({ dirty: false, pending: false });
  async function close() {
    if (formState.pending || (formState.dirty && !(await confirmCrm(t("medical.clinical.discard"))))) return;
    setMode(null); setFormState({ dirty: false, pending: false });
  }
  function denied() {
    setMode(null); setPatient(null); setAccess(null); setLoading(false);
    setError(new Error("medical_access_revoked"));
    onAccessDenied();
  }
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError(null); setPatient(null); setAccess(null);
    async function load() {
      try {
        const permissions = await medicalPatientsApi.access(scope, controller.signal);
        let result: PatientAdministration | null;
        try { result = await medicalPatientsApi.byClient(clientId, scope, controller.signal); }
        catch (cause) {
          if (axios.isAxiosError(cause) && cause.response?.status === 404) result = null;
          else throw cause;
        }
        if (!controller.signal.aborted) { setAccess(permissions); setPatient(result); }
      } catch (cause) { if (!controller.signal.aborted) setError(cause); }
      finally { if (!controller.signal.aborted) setLoading(false); }
    }
    void load();
    return () => controller.abort();
  }, [scope.business_id, scope.branch_id, clientId, refresh]);
  const handleDraft = useCallback(({ dirty, pending }: { dirty: boolean; pending: boolean }) => onDirtyChange(dirty || pending), [onDirtyChange]);
  function reloadSaved() {
    setMode(null);
    setSaved(true);
    setRefresh(value => value + 1);
    onDirtyChange(false);
    void queryClient.invalidateQueries({ queryKey: ["crm-card", "client", clientId, scope.business_id] });
    void queryClient.invalidateQueries({ queryKey: ["clients"] });
    void queryClient.invalidateQueries({ queryKey: ["appointment-patient-preparation", scope.business_id] });
  }
  if (loading) return <LoadingState />;
  if (error) return <ErrorState message={error instanceof Error && error.message === "medical_access_revoked" ? t("medical.denied") : getApiErrorMessage(error)} action={<Button variant="secondary" onClick={() => setRefresh(value => value + 1)}>{t("common.retry")}</Button>} />;
  const actions = access?.actions;
  return <div className="space-y-4">
    {saved ? <p role="status" className="text-sm text-platforma-text">{t("common.saved")}</p> : null}
    {patient && actions?.approve && <div className="flex flex-wrap gap-2">
      {patient.identity_status === "unverified" ? <Button type="button" variant="secondary" onClick={() => setMode("verify")}>{t("medical.verify")}</Button> : actions.update && <>
        <Button type="button" variant="secondary" onClick={() => setMode("correct")}>{t("medical.correct")}</Button>
        <Button type="button" variant="secondary" onClick={() => setMode("correctIin")}>{t("medical.correctIin")}</Button>
      </>}
    </div>}
    <PatientIdentityForm key={patient?.revision ?? "new"} inline sectionNavigation={sectionNavigation} patient={patient} clientId={clientId} clientName={clientName} scope={scope}
      mode={patient ? "preliminary" : "create"}
      readOnly={patient ? !actions?.update || patient.identity_status === "verified" : !actions?.create}
      onDraft={handleDraft} onSaved={reloadSaved} onDenied={denied} onCancel={() => undefined} />
    {patient && actions?.view && <PatientRepresentatives patient={patient} scope={scope} canApprove={!!actions.approve} onDenied={denied} />}
    <Modal title={t(`medical.${mode ?? "title"}`)} open={mode !== null} onClose={close} size="lg" closeOnBackdrop={false}>
      {mode ? <PatientIdentityForm key={mode} mode={mode} patient={patient} clientId={clientId} clientName={clientName} scope={scope} onDenied={denied}
        onDraft={setFormState}
        onCancel={close}
        inline={mode === "correct"} onSaved={reloadSaved} /> : null}
    </Modal>
  </div>;
}
