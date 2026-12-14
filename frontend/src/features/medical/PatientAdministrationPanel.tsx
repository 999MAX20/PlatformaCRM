import { useContext } from "react";
import { PatientScope as PageScope } from "../dentalWorkspace/PatientScope";
import { Field } from "../dentalWorkspace/controls";
import { Block } from "../dentalWorkspace/elements";
import { useCrmConfirm } from "../../components/actions/useCrmConfirm";
import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useSearchParams } from "react-router";
import axios from "axios";
import { medicalPatientsApi, type PatientAdministration, type PatientAdministrationAccess, type PatientScope } from "../../api/medicalPatients";
import { getApiErrorMessage } from "../../api/client";
import { Button } from "../../components/ui/Button";
import { Select } from "../../components/ui/Select";
import { Modal } from "../../components/ui/Modal";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { useUnsavedEntryWarning } from "../auth/useUnsavedEntryWarning";
import { useI18n } from "../../lib/i18n";
import { PatientIdentityForm, type PatientEditMode } from "./PatientIdentityForm";
import { branchesApi } from "../../api/branches";
import { PatientIdentityCorrections } from "./PatientIdentityCorrections";
import { PatientRepresentatives } from "./PatientRepresentatives";
import type { ClinicalEntryHandle } from "./ClinicalAppointmentEntry";

export function PatientAdministrationPanel({ businessId, clientId, clientName, userId, navigationRef, onDirtyChange, reviewsOnly = false, sectionNavigation = false }: {
  businessId: number; clientId: number; clientName: string; userId: number;
  navigationRef?: Ref<ClinicalEntryHandle>; onDirtyChange?: (dirty: boolean) => void;
  sectionNavigation?: boolean; reviewsOnly?: boolean;
}) {
  const confirmCrm = useCrmConfirm();
  const { t } = useI18n();
  const [search] = useSearchParams();
  const { state } = useLocation();
  const page = useContext(PageScope);
  const visit = sectionNavigation ? page?.selected.visit : undefined;
  const inFlight = useRef(false);
  const operationsOpen = useRef(false);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  useUnsavedEntryWarning(hasUnsavedChanges);
  const beforeLeave = useCallback(async () => !inFlight.current &&
    (!operationsOpen.current || (await confirmCrm(t("medical.clinical.discard")))), [t, confirmCrm]);
  useImperativeHandle(navigationRef, () => ({ beforeLeave }), [beforeLeave]);
  const onOperationOpen = useCallback((open: boolean, pending = false) => {
    operationsOpen.current = open;
    inFlight.current = pending;
    setHasUnsavedChanges(open);
    onDirtyChange?.(open);
  }, [onDirtyChange]);
  const [branch, setBranch] = useState("");
  const [revoked, setRevoked] = useState(false);
  const onDenied = useCallback(() => { setRevoked(true); onOperationOpen(false); }, [onOperationOpen]);
  const branches = useQuery({ queryKey: ["medical-reception-access", userId, businessId],
    queryFn: ({ signal }) => medicalPatientsApi.searchAccess(businessId, signal), retry: false, gcTime: 0, enabled: !reviewsOnly });
  const requestedBranch = sectionNavigation ? search.get("branch") : null;
  const fixed = visit?.branch ? String(visit.branch) : requestedBranch;
  const reviewRegistry = page?.tabs.some(tab => tab.value === "medical");
  const reviewBranches = useQuery({
    queryKey: ["patient-review-branches", userId, businessId, reviewRegistry],
    enabled: reviewsOnly && !fixed, gcTime: 0, retry: false,
    queryFn: ({ signal }) => reviewRegistry
      ? medicalPatientsApi.cardBranches(businessId, signal)
      : branchesApi.listAll({ business: businessId }).then(rows =>
        rows.filter(row => row.business === businessId && row.is_active)),
  });
  const available = reviewsOnly ? reviewBranches.data ?? [] : branches.data?.branches ?? [];
  const appointment = state?.patientPreparationAppointment;
  const linkedBranch = available.find(item => String(item.id) === requestedBranch);
  const selected = branch || (linkedBranch ? String(linkedBranch.id) : available.length === 1 ? String(available[0].id) : "");
  const valid = available.some(item => String(item.id) === selected);
  if (page && sectionNavigation) {
    const chosen = fixed || selected;
    // The corrections endpoint authorizes the exact branch, patient and reviewer.
    // A scoped review link requires neither a calendar directory nor access to the clinical record.
    const scopedReview = reviewsOnly && !!fixed && /^[1-9]\d*$/.test(fixed) && Number.isSafeInteger(Number(fixed));
    const mismatch = !!(visit?.branch && requestedBranch && requestedBranch !== String(visit.branch));
    const source = reviewsOnly ? reviewBranches : branches;
    if (source.isLoading) return <LoadingState />;
    if ((!scopedReview && source.error) || revoked) return <div data-testid="patient-administration" className="pv-native"><ErrorState inFlow
      message={revoked ? t("medical.denied") : getApiErrorMessage(source.error)}
      action={<Button variant="secondary" onClick={() => { setRevoked(false); if (!scopedReview) void source.refetch(); }}>{t("common.retry")}</Button>} /></div>;
    if (mismatch || (!scopedReview && (!available.length || (fixed && !available.some(row => String(row.id) === fixed))))) return <Block>
      <p role="alert">{t(!available.length ? "settings.table.noClinicalBranches" : "dental.page.invalidBranch")}</p>
    </Block>;
    return <section aria-label={t(reviewsOnly ? "medical.correction.title" : "medical.title")} data-testid="patient-administration">
      {!fixed && available.length > 1 && <div className="toolbar">
        <Field label={t("medical.branch")} value={chosen} options={[["", t("medical.selectBranch")], ...available.map(row => [row.id, row.name] as const)]}
          onChange={async next => { if (await beforeLeave()) { setBranch(next); onOperationOpen(false); } }} /></div>}
      {(scopedReview || available.some(row => String(row.id) === chosen)) && (reviewsOnly ?
        <Block><div className="pv-native">
          <PatientIdentityCorrections key={[businessId, clientId, userId, chosen].join("/")}
            scope={{ business_id: businessId, branch_id: Number(chosen) }} clientId={clientId}
            onDenied={onDenied} onDraftChange={onOperationOpen} standalone />
        </div></Block> : <PatientInBranch key={[businessId, clientId, userId, chosen].join("/")}
        clientId={clientId} clientName={clientName} scope={{ business_id: businessId, branch_id: Number(chosen) }}
        onDirtyChange={onOperationOpen} onAccessDenied={onDenied} sectionNavigation />)}
    </section>;
  }
  return <section className={`space-y-4 rounded-card border border-platforma-border bg-surface-card p-4 sm:p-5 w-full max-w-2xl${sectionNavigation ? " patient-data-profile" : ""}`} aria-label={t("medical.title")} data-testid="patient-administration">
    {!sectionNavigation && <h2 className="text-base font-semibold text-platforma-text">{t("medical.title")}</h2>}
    {sectionNavigation && typeof appointment === "number" && Number.isSafeInteger(appointment) && appointment > 0 &&
      <Link className="entity-text-link platforma-focus-ring" to={`/app/appointments/${appointment}`}>{t("medical.page.backToAppointment")}</Link>}
    {branches.isLoading ? <LoadingState /> : branches.error ? <ErrorState message={getApiErrorMessage(branches.error)} action={<Button variant="secondary" onClick={() => void branches.refetch()}>{t("common.retry")}</Button>} />
      : !available.length ? <p role="status" className="text-sm text-platforma-subtle">{t("settings.table.noClinicalBranches")}</p> : <>
      {available.length !== 1 && <Select label={t("medical.branch")} value={selected} onChange={async event => { const next = event.target.value; if (await beforeLeave()) { setBranch(next); setRevoked(false); onOperationOpen(false); } }} options={[
        { value: "", label: t("medical.selectBranch") }, ...available.map(item => ({ value: item.id, label: item.name })),
      ]} />}
      {valid && revoked ? <ErrorState message={t("medical.denied")} action={<Button variant="secondary" onClick={() => setRevoked(false)}>{t("common.retry")}</Button>} /> : valid ? <>
        <PatientInBranch key={`${businessId}:${clientId}:${userId}:${selected}`} clientId={clientId} clientName={clientName} scope={{ business_id: businessId, branch_id: Number(selected) }} onDirtyChange={onOperationOpen} onAccessDenied={onDenied} sectionNavigation={sectionNavigation} />
      </> : <p className="text-sm text-platforma-subtle">{t("medical.selectBranch")}</p>}
    </>}
  </section>;
}

function PatientInBranch({ scope, clientId, clientName, onDirtyChange, onAccessDenied, sectionNavigation }: { scope: PatientScope; clientId: number; clientName: string; onDirtyChange: (dirty: boolean, pending?: boolean) => void; onAccessDenied: () => void; sectionNavigation: boolean }) {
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
        if (result && (result.business_id !== scope.business_id || result.client_id !== clientId || !permissions.actions.view)) {
          if (!controller.signal.aborted) onAccessDenied();
          return;
        }
        if (!controller.signal.aborted) { setAccess(permissions); setPatient(result); }
      } catch (cause) { if (!controller.signal.aborted) setError(cause); }
      finally { if (!controller.signal.aborted) setLoading(false); }
    }
    void load();
    return () => controller.abort();
  }, [scope.business_id, scope.branch_id, clientId, refresh]);
  const [inlineDraft, handleDraft] = useState({ dirty: false, pending: false });
  useEffect(() => {
    onDirtyChange(inlineDraft.dirty || inlineDraft.pending || formState.dirty || formState.pending, inlineDraft.pending || formState.pending);
  }, [inlineDraft, formState, onDirtyChange]);
  function reloadSaved() {
    setMode(null);
    setFormState({ dirty: false, pending: false }); handleDraft({ dirty: false, pending: false });
    for (const key of ["client-medical-overview", "patient-page-identity", "visit-profile-summary", "patient-page-readiness", "patient-clinical-scope", "dental-representatives"]) {
      void queryClient.invalidateQueries({ queryKey: [key] });
    }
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
  const canChange = patient ? !!actions?.update && patient.identity_status !== "verified" : !!actions?.create;
  if (sectionNavigation && !patient && !canChange) return <Block><p role="status">{t("medical.denied")}</p></Block>;
  return <div className={sectionNavigation ? undefined : "space-y-4"}>
    {!sectionNavigation && saved ? <p role="status" className="text-sm text-platforma-text">{t("common.saved")}</p> : null}
    {!sectionNavigation && patient && actions?.approve && <div className="flex flex-wrap gap-2">
      {patient.identity_status === "unverified" ? <Button type="button" variant="secondary" onClick={() => setMode("verify")}>{t("medical.verify")}</Button> : actions.update && <>
        <Button type="button" variant="secondary" onClick={() => setMode("correct")}>{t("medical.correct")}</Button>
        <Button type="button" variant="secondary" onClick={() => setMode("correctIin")}>{t("medical.correctIin")}</Button>
      </>}
    </div>}
    <PatientIdentityForm key={patient?.revision ?? "new"} inline sectionNavigation={sectionNavigation} patient={patient} clientId={clientId} clientName={clientName} scope={scope}
      mode={patient ? "preliminary" : "create"}
      readOnly={!canChange}
      onDraft={handleDraft} onSaved={reloadSaved} onDenied={denied} onCancel={() => { setSaved(false); setRefresh(value => value + 1); }}
      profile={sectionNavigation ? {
        canChange, saved,
        representatives: patient && actions?.view ? <div className="pv-native"><PatientRepresentatives patient={patient}
          scope={scope} canApprove={!!actions.approve} onDenied={denied} /></div> : undefined,
        verify: patient && actions?.approve && patient.identity_status === "unverified" ? () => setMode("verify") : undefined,
        correct: patient?.identity_status === "verified" && actions?.approve && actions.update ? () => setMode("correct") : undefined,
        correctIin: patient?.identity_status === "verified" && actions?.approve && actions.update ? () => setMode("correctIin") : undefined,
      } : undefined} />
    {sectionNavigation && patient?.identity_status === "verified" && actions?.view && <Block>
      <div className="pv-native"><PatientIdentityCorrections scope={scope} clientId={clientId}
        onDenied={onAccessDenied} onDraftChange={onDirtyChange} /></div>
    </Block>}
    {!sectionNavigation && patient && actions?.view && <PatientRepresentatives patient={patient} scope={scope} canApprove={!!actions.approve} onDenied={denied} />}
    <Modal title={t(`medical.${mode ?? "title"}`)} open={mode !== null} onClose={close} size="lg" closeOnBackdrop={false}>
      {mode ? <PatientIdentityForm key={mode} mode={mode} patient={patient} clientId={clientId} clientName={clientName} scope={scope} onDenied={denied}
        onDraft={setFormState}
        onCancel={close}
        inline={mode === "correct"} onSaved={reloadSaved} /> : null}
    </Modal>
  </div>;
}
