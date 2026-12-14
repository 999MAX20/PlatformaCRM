import { useQuery } from "@tanstack/react-query";
import { DocumentPanels } from "../../dentalWorkspace/DocumentPanels";
import { VisitScope } from "../../dentalWorkspace/VisitScope";
import { OtherVisits } from "../../dentalWorkspace/DocumentRows";
import { MedicalFilesWorkspace, type MedicalFilesState } from "../files/MedicalFilesWorkspace";
import { useContext, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { medicalClinicalApi } from "../../../api/medicalClinical";
import { normalizeAppError } from "../../../api/appError";
import { ErrorState, ForbiddenState, LoadingState } from "../../../components/ui/StateViews";
import { useI18n } from "../../../lib/i18n";
import { useAuth } from "../../auth/AuthProvider";
import { ReadyForPrint } from "./ReadyForPrint";
import { hasPermission } from "../../../lib/permissions";
import { DocumentIssuanceEntry } from "../DocumentIssuanceEntry";
import { PatientRecordPreview } from "../PatientRecordPreview";
import { CompletedEncounterDocumentList, HeadDocumentsWorkspace, documentStateKey } from "./DocumentWorkspace";
import { documentViewerPath } from "./documentViewerRoute";

export function CompletedVisitDocuments({ businessId, branchId, clientId, appointmentId, userId, onIssuanceOpen, bookingPresentation, onFileState }: {
  bookingPresentation?: boolean;
  onFileState?: (state: MedicalFilesState) => void;
  businessId: number; branchId: number; clientId?: number | null; appointmentId: number; userId?: number;
  onIssuanceOpen?: (open: boolean) => void;
}) {
  const { t } = useI18n();
  const { user } = useAuth();
  const [denied, setDenied] = useState<unknown>(null);
  const [params] = useSearchParams();
  const formPath = `/app/appointments/${appointmentId}?tab=documents&form=058`;
  const documentsPath = `/app/appointments/${appointmentId}?tab=documents`;
  const entity = !!useContext(VisitScope) && !bookingPresentation;
  const section = params.get("section");
  const preview = params.get("form") === "058" || (entity && (section === "form" || section === "form058"));
  const readForms = hasPermission(user, businessId, "medical_documents");
  const readFiles = entity && hasPermission(user, businessId, "medical_files");
  const canReadRecords = user?.capabilities?.[String(businessId)]?.medical_workspace?.record_registry === true;
  const issuanceOnly = Boolean(clientId) && !canReadRecords;
  const canPrepare = readForms && hasPermission(user, businessId, "medical_documents", "create");
  const unavailable = clientId && !preview && (!entity || section !== "files") && hasPermission(user, businessId, "medical_documents", "issue")
    ? <DocumentIssuanceEntry businessId={businessId} branchId={branchId} clientId={clientId}
        onOpenChange={onIssuanceOpen} unavailable={<ForbiddenState />} />
    : <ForbiddenState />;
  const query = useQuery({
    queryKey: ["completed-visit-documents", userId, businessId, branchId, clientId, appointmentId, entity, canPrepare, readFiles],
    enabled: !issuanceOnly, retry: false, gcTime: 0,
    queryFn: async ({ signal }) => {
      if (!clientId) {
        const access = await medicalClinicalApi.completedForm058Scope({ business_id: businessId, appointment_id: appointmentId }, signal);
        return {
          head: undefined,
          scope: { business_id: businessId, patient_id: access.patient_id, participation_id: access.participation_id },
          encounter: { id: access.encounter_id, version_id: access.version_id, started_at: access.started_at },
        };
      }
      const access = await medicalClinicalApi.clientAppointments({ business_id: businessId, client_id: clientId, branch_id: branchId }, signal);
      // The director’s registry grant and a clinician’s permission to work on this
      // particular encounter are independent. Only the server can provide the latter.
      const head = access.head_documents?.patient_id;
      let participation = access.participation;
      if (!participation && head && entity && (canPrepare || readFiles)) {
        try {
          const basis = await medicalClinicalApi.completedHistoryScope({ business_id: businessId, appointment_id: appointmentId }, signal);
          if (basis.patient_id !== head) return null;
          participation = { id: basis.participation_id, patient_id: basis.patient_id };
        } catch (error) {
          if (![403, 404].includes(normalizeAppError(error).status ?? 0)) throw error;
        }
      }
      if (!participation) return head ? { head } : null;
      const scope = { business_id: businessId, patient_id: participation.patient_id, participation_id: participation.id };
      const history = await medicalClinicalApi.workspace({ ...scope, state: "finalized", history_appointment_id: appointmentId }, signal);
      const encounter = history.encounters[0];
      if (!encounter || history.patient_id !== scope.patient_id || encounter.branch_id !== branchId ||
          encounter.appointment_id !== appointmentId || encounter.state !== "finalized") return null;
      return { scope, encounter, head: entity ? head : undefined };
    },
  });
  const resolved = !query.error && query.data && "scope" in query.data && query.data.scope ? query.data : null;
  const filesScope = useMemo(() => resolved ? { ...resolved.scope, encounter_id: resolved.encounter.id } : null, [resolved]);
  const readiness = useQuery({
    queryKey: ["completed-visit-form-058", userId, businessId, branchId, appointmentId, resolved?.scope.participation_id, resolved?.encounter.version_id],
    enabled: !!resolved && !preview && !entity, retry: false, gcTime: 0,
    queryFn: ({ signal }) => medicalClinicalApi.form058Readiness(resolved!.encounter.id, { ...resolved!.scope, appointment_id: appointmentId }, signal),
  });

  if (issuanceOnly && clientId && user?.capabilities?.[String(businessId)]?.medical_workspace?.print_ready && !preview) {
    return <><ReadyForPrint businessId={businessId} branchId={branchId} clientId={clientId} appointmentId={appointmentId} />
      {hasPermission(user, businessId, "medical_documents", "issue") && <DocumentIssuanceEntry
        businessId={businessId} branchId={branchId} clientId={clientId} onOpenChange={onIssuanceOpen} />}</>;
  }
  if (issuanceOnly) return unavailable;
  if (query.isPending) return <LoadingState />;
  const error = query.error || denied;
  if (error && normalizeAppError(error).category === "permission") return unavailable;
  if (error) return <ErrorState error={error} onReadRetry={async () => { setDenied(null); await query.refetch(); }} />;
  if (entity && (section === "files" && !readFiles || (preview || section === "medical") && !readForms)) return <ForbiddenState />;
  if (entity && query.data?.head && !resolved) {
    if (!readForms || preview || section === "files") return unavailable;
    return <DocumentPanels>
      <HeadDocumentsWorkspace businessId={businessId} branchId={branchId} patientId={query.data.head}
        sourceAppointmentId={appointmentId} onDenied={setDenied} onEditor={onIssuanceOpen} />
      <OtherVisits stateKey={documentStateKey} />
    </DocumentPanels>;
  }
  if (!entity && query.data?.head) return <HeadDocumentsWorkspace businessId={businessId} branchId={branchId}
    patientId={query.data.head} sourceAppointmentId={appointmentId} onDenied={setDenied} onEditor={onIssuanceOpen}
    bookingAppointmentId={bookingPresentation ? appointmentId : undefined} />;
  if (!resolved) return unavailable;
  const { scope, encounter } = resolved;
  if (entity) {
    const files = readFiles && filesScope && onFileState && <MedicalFilesWorkspace scope={filesScope} active
      initialCurrentEncounter entityPage patientPresentation initialTooth={Number(params.get("tooth")) || undefined}
      onState={onFileState} onDenied={setDenied} />;
    if (!readForms && !files) return unavailable;
    return <section data-testid="completed-visit-documents">
      <DocumentPanels files={files}
        forms={readForms && <PatientRecordPreview scope={scope} clientId={clientId ?? undefined} returnTo={formPath}
          appointmentSource={{ encounterId: encounter.id, appointmentId, branchId, versionId: encounter.version_id,
            finalized: true, startedAt: encounter.started_at }} />}>
        {!!clientId && readForms && <>
          {resolved.head ? <HeadDocumentsWorkspace businessId={businessId} branchId={branchId} patientId={resolved.head}
            sourceAppointmentId={appointmentId} onDenied={setDenied} onEditor={onIssuanceOpen} /> :
            <CompletedEncounterDocumentList scope={scope} encounterId={encounter.id} clientId={clientId} branchId={branchId}
              onDenied={setDenied} onIssuanceOpen={onIssuanceOpen} />}
          <OtherVisits stateKey={documentStateKey} />
        </>}
      </DocumentPanels>
    </section>;
  }
  const saved = !readiness.error && readiness.data?.source_version_id === encounter.version_id ? readiness.data.saved_version : null;
  const canSeeForm = !readiness.error || normalizeAppError(readiness.error).category !== "permission";
  return <section data-testid="completed-visit-documents" className="space-y-4">
    {preview ? <><Link className="entity-text-link platforma-focus-ring" to={documentsPath}>{t("medical.documents.title")}</Link>
      <PatientRecordPreview scope={scope} clientId={clientId ?? undefined} returnTo={formPath}
      appointmentSource={{ encounterId: encounter.id, appointmentId, branchId, versionId: encounter.version_id,
        finalized: true, startedAt: encounter.started_at }} /></> : <>
      {canSeeForm && <section data-testid="completed-visit-form-058" className="appointment-summary-card space-y-3">
        <h2>058/у</h2>
        {readiness.isPending ? <LoadingState /> : readiness.error ?
          <ErrorState error={readiness.error} onReadRetry={() => readiness.refetch()} /> : saved ? <>
            <p>{t("medical.form058.savedVersion", { revision: saved.revision })}</p>
            <Link className="entity-text-link platforma-focus-ring"
              to={documentViewerPath(scope, saved.version_id, { form058: true })} state={{ documentReturnTo: documentsPath }}>
              {t("medical.registry.openVersion")}
            </Link>
          </> : <Link className="entity-text-link platforma-focus-ring" to={formPath}>{t("medical.form058.prepare")}</Link>}
      </section>}
      {clientId ? <CompletedEncounterDocumentList scope={scope} encounterId={encounter.id} clientId={clientId} branchId={branchId}
        onDenied={setDenied} onIssuanceOpen={onIssuanceOpen} bookingAppointmentId={bookingPresentation ? appointmentId : undefined} /> : null}
    </>}
  </section>;
}
