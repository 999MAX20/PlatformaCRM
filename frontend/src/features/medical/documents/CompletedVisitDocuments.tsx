import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { medicalClinicalApi } from "../../../api/medicalClinical";
import { normalizeAppError } from "../../../api/appError";
import { ErrorState, ForbiddenState, LoadingState } from "../../../components/ui/StateViews";
import { useI18n } from "../../../lib/i18n";
import { useAuth } from "../../auth/AuthProvider";
import { DocumentIssuanceEntry } from "../DocumentIssuanceEntry";
import { PatientRecordPreview } from "../PatientRecordPreview";
import { CompletedEncounterDocumentList, HeadDocumentsWorkspace } from "./DocumentWorkspace";
import { DocumentPdf } from "./DocumentPdf";

export function CompletedVisitDocuments({ businessId, branchId, clientId, appointmentId, userId, onIssuanceOpen }: {
  businessId: number; branchId: number; clientId?: number | null; appointmentId: number; userId?: number;
  onIssuanceOpen?: (open: boolean) => void;
}) {
  const { t } = useI18n();
  const { user } = useAuth();
  const [denied, setDenied] = useState<unknown>(null);
  const [params] = useSearchParams();
  const formPath = `/app/appointments/${appointmentId}?tab=documents&form=058`;
  const documentsPath = `/app/appointments/${appointmentId}?tab=documents`;
  const preview = params.get("form") === "058";
  const canReadRecords = user?.capabilities?.[String(businessId)]?.medical_workspace?.record_registry === true;
  const issuanceOnly = Boolean(clientId) && !canReadRecords;
  const unavailable = clientId && !preview
    ? <DocumentIssuanceEntry businessId={businessId} branchId={branchId} clientId={clientId}
        onOpenChange={onIssuanceOpen} unavailable={<ForbiddenState />} />
    : <ForbiddenState />;
  const query = useQuery({
    queryKey: ["completed-visit-documents", userId, businessId, branchId, clientId, appointmentId],
    enabled: !issuanceOnly, retry: false, gcTime: 0,
    queryFn: async ({ signal }) => {
      if (!clientId) {
        const access = await medicalClinicalApi.completedForm058Scope({ business_id: businessId, appointment_id: appointmentId }, signal);
        return {
          scope: { business_id: businessId, patient_id: access.patient_id, participation_id: access.participation_id },
          encounter: { id: access.encounter_id, version_id: access.version_id, started_at: access.started_at },
        };
      }
      const access = await medicalClinicalApi.clientAppointments({ business_id: businessId, client_id: clientId, branch_id: branchId }, signal);
      if (!access.participation) return access.head_documents ? { head: access.head_documents.patient_id } : null;
      const scope = { business_id: businessId, patient_id: access.participation.patient_id, participation_id: access.participation.id };
      const history = await medicalClinicalApi.workspace({ ...scope, state: "finalized", history_appointment_id: appointmentId }, signal);
      const encounter = history.encounters[0];
      if (!encounter) return null;
      return { scope, encounter };
    },
  });
  const resolved = !query.error && query.data && "scope" in query.data && query.data.scope ? query.data : null;
  const readiness = useQuery({
    queryKey: ["completed-visit-form-058", userId, businessId, branchId, appointmentId, resolved?.scope.participation_id, resolved?.encounter.version_id],
    enabled: !!resolved && !preview, retry: false, gcTime: 0,
    queryFn: ({ signal }) => medicalClinicalApi.form058Readiness(resolved!.encounter.id, { ...resolved!.scope, appointment_id: appointmentId }, signal),
  });

  if (issuanceOnly) return unavailable;
  if (query.isPending) return <LoadingState />;
  const error = query.error || denied;
  if (error && normalizeAppError(error).category === "permission") return unavailable;
  if (error) return <ErrorState error={error} onReadRetry={async () => { setDenied(null); await query.refetch(); }} />;
  if (query.data?.head) return <HeadDocumentsWorkspace businessId={businessId} branchId={branchId}
    patientId={query.data.head} sourceAppointmentId={appointmentId} onDenied={setDenied} />;
  if (!resolved) return unavailable;
  const { scope, encounter } = resolved;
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
            <DocumentPdf scope={scope} versionId={saved.version_id} title="058/у" pdfLanguage="ru" allowPrintWithoutExport
              onDenied={setDenied} />
          </> : <Link className="entity-text-link platforma-focus-ring" to={formPath}>{t("medical.form058.prepare")}</Link>}
      </section>}
      {clientId ? <CompletedEncounterDocumentList scope={scope} encounterId={encounter.id} clientId={clientId} branchId={branchId}
        onDenied={setDenied} onIssuanceOpen={onIssuanceOpen} /> : null}
    </>}
  </section>;
}
