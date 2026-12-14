import { useContext, useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { medicalClinicalApi, type ClinicalReadScope } from "../../api/medicalClinical";
import { medicalPatientsApi } from "../../api/medicalPatients";
import { normalizeAppError } from "../../api/appError";
import { Button } from "../../components/ui/Button";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";
import { DocumentPanel } from "../dentalWorkspace/DocumentPanels";
import { Form058, type PrintGap } from "../dentalWorkspace/Form058";
import { PatientScope } from "../dentalWorkspace/PatientScope";
import { VisitScope } from "../dentalWorkspace/VisitScope";
import { hasPermission } from "../../lib/permissions";
import { useAuth } from "../auth/AuthProvider";
import { ClinicalViewNavigationProvider } from "./clinicalViewNavigation";
import { PatientDiary } from "./PatientDiary";
import { PatientToothChart } from "./ToothChart";
import { documentViewerPath } from "./documents/documentViewerRoute";

type AppointmentSource = { encounterId: number; appointmentId: number; branchId: number; versionId: number; finalized: boolean; startedAt: string };
const profileFieldIds: Record<string, string> = {
  "medical.iin": "iin", "medical.fullName": "full_name", "medical.birth": "date_of_birth",
  "medical.sex": "sex", "medical.address": "address",
};

export function PatientRecordPreview({ scope, clientId, returnTo, appointmentSource: supplied }: {
  scope: ClinicalReadScope; clientId?: number; returnTo: string;
  appointmentSource?: AppointmentSource;
}) {
  const { t } = useI18n();
  const { user } = useAuth();
  const location = useLocation();
  const panel = useContext(DocumentPanel);
  const patient = useContext(PatientScope);
  const page = useContext(VisitScope);
  const selected = panel ? page?.visit ?? patient?.selected.visit : undefined;
  const [chartError, setChartError] = useState<unknown>(null);
  const [pdfError, setPdfError] = useState<unknown>(null);
  const [pdfPending, setPdfPending] = useState(false);
  const [saved, setSaved] = useState<{ version_id: number; revision: number; source: number } | null>(null);
  const savedStatus = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (saved) savedStatus.current?.focus(); }, [saved]);
  const canPrepare = !!panel && hasPermission(user, scope.business_id, "medical_documents", "create");
  const query = useQuery({
    queryKey: ["patient-form-058-preview", user?.id, scope, clientId, supplied, selected?.id, selected?.branch, selected?.updated_at, canPrepare],
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      const [overview, completed] = await Promise.all([
        medicalClinicalApi.overview(scope, signal),
        supplied || panel && !selected ? null : medicalClinicalApi.workspace(selected ?
          { ...scope, history_appointment_id: selected.id } : { ...scope, state: "finalized", limit: 1 }, signal),
      ]);
      if (overview.patient_id !== scope.patient_id || completed && completed.patient_id !== scope.patient_id) {
        throw new Error("Patient scope changed");
      }
      const latest = selected ? completed?.encounters.find(item =>
        item.appointment_id === selected.id && (!selected.branch || item.branch_id === selected.branch)) : completed?.encounters[0];
      const branchId = supplied?.branchId ?? latest?.branch_id ?? (panel ? selected?.branch : overview.latest_encounter?.branch_id);
      const versionId = supplied?.versionId ?? latest?.version_id;
      const [exam, identity] = await Promise.all([
        versionId ? medicalClinicalApi.version(versionId, scope, signal) : null,
        branchId && clientId ? readPatientIdentity(scope, branchId, clientId, signal) : null,
      ]);
      if (exam && (exam.encounter_id !== (supplied?.encounterId ?? latest?.id) || exam.version_id !== versionId)) {
        throw new Error("Exam source changed");
      }
      let participation = scope.participation_id;
      if (!participation && canPrepare && latest?.state === "finalized" && selected) {
        try {
          const basis = await medicalClinicalApi.completedForm058Scope({
            business_id: scope.business_id, appointment_id: selected.id,
          }, signal);
          if (basis.patient_id !== scope.patient_id || basis.encounter_id !== latest.id || basis.version_id !== latest.version_id) {
            throw new Error("Exam source changed");
          }
          participation = basis.participation_id;
        } catch (error) {
          // Read-only access to a chart is not permission to prepare its forms.
          if (![403, 404].includes(normalizeAppError(error).status ?? 0)) throw error;
        }
      }
      return { overview, latest, exam, identity, participation };
    },
  });
  const completed = query.data?.latest;
  const appointmentSource = supplied ?? (panel && selected && completed ? {
    encounterId: completed.id, appointmentId: selected.id, branchId: completed.branch_id,
    versionId: completed.version_id, finalized: completed.state === "finalized", startedAt: completed.started_at,
  } : undefined);
  const completedSource = appointmentSource
    ? appointmentSource.finalized ? appointmentSource : null
    : completed && { encounterId: completed.id, appointmentId: completed.appointment_id, versionId: completed.version_id };
  const participationId = query.data?.participation;
  const checkSource = panel ? appointmentSource : completedSource;
  const checkAllowed = !!checkSource && (appointmentSource?.finalized === false || !!participationId) &&
    (!panel || hasPermission(user, scope.business_id, "medical_documents", "create"));
  const checks = useQuery({
    queryKey: ["form-058-readiness", user?.id, scope, checkSource],
    enabled: checkAllowed, gcTime: 0, retry: false,
    queryFn: ({ signal }) => medicalClinicalApi.form058Readiness(checkSource!.encounterId, {
      business_id: scope.business_id, patient_id: scope.patient_id,
      participation_id: appointmentSource?.finalized === false ? undefined : participationId,
      appointment_id: checkSource!.appointmentId,
    }, signal),
  });
  if (query.isPending) return <LoadingState />;
  if (query.error) return <ErrorState error={query.error}
    action={<Button variant="secondary" onClick={() => void query.refetch()}>{t("common.retry")}</Button>} />;
  const { overview, latest, exam, identity } = query.data!;
  const demographics = identity?.demographics;
  const address = demographics && [demographics.region, demographics.district, demographics.locality, demographics.street,
    demographics.house, demographics.apartment].filter(Boolean).join(", ");
  const birth = overview.date_of_birth;
  const today = new Date(appointmentSource?.startedAt ?? latest?.started_at ?? Date.now());
  const todayIso = [today.getFullYear(), String(today.getMonth() + 1).padStart(2, "0"), String(today.getDate()).padStart(2, "0")].join("-");
  const age = birth ? today.getFullYear() - Number(birth.slice(0, 4)) - Number(todayIso.slice(5) < birth.slice(5)) : null;
  const patientRows: [string, string | null | undefined][] = [
    ["medical.iin", identity?.iin],
    ["medical.fullName", overview.full_name],
    ["medical.birth", overview.date_of_birth],
    ["medical.sex", demographics?.sex === "male" || demographics?.sex === "female" ? t(`medical.form058.${demographics.sex}`) : null],
    ["medical.patientAge", age === null ? null : String(age)],
    ["medical.settlement_type", demographics?.settlement_type],
    ["medical.nationality", demographics?.nationality],
    ["medical.address", address || demographics?.address],
    ["medical.workplace", demographics?.workplace],
    ["medical.position", demographics?.position],
    ["medical.education", demographics?.education],
    ["medical.insurer", demographics?.insurer],
    ["medical.policy_number", demographics?.policy_number],
  ];
  const examRows = [
    ["medical.diary.diagnosis", "diagnosis"], ["medical.clinical.complaints", "complaints"],
    ["medical.clinical.concomitant_conditions", "concomitant_conditions"], ["medical.page.presentIllness", "anamnesis"],
    ["medical.page.externalExam", "examination"], ["medical.clinical.bite", "bite"],
    ["medical.clinical.oral_tissues", "oral_tissues"], ["medical.clinical.investigation_results", "investigation_results"],
  ] as const;

  const requiredProfile = new Set(["medical.iin", "medical.fullName", "medical.birth", "medical.sex", "medical.address"]);
  const missingProfile = patientRows.filter(([label, value]) => requiredProfile.has(label)
    && (identity || label === "medical.fullName" || label === "medical.birth") && !value?.trim());
  const checkedExamRows = [
    ...examRows,
    ["medical.clinical.allergies", "allergies"],
    ["medical.clinical.contraindications", "contraindications"],
    ["medical.clinical.procedures", "procedures"],
    ["medical.clinical.plan", "plan"],
    ["medical.clinical.epicrisis", "epicrisis"],
  ] as const;
  const missingExam = exam ? checkedExamRows.filter(([, field]) =>
    !exam.content[field]?.trim() && ((field === "diagnosis" || field === "examination") || !exam.content.not_applicable?.[field]?.trim())
    && !(field === "procedures" && exam.content.procedure_items?.length)
    && !(field === "plan" && exam.content.plan_steps?.some(step => step.description.trim() || step.visit_step))) : [];
  const missingAuthor = !!latest && (!latest.primary_clinician_id || !latest.primary_clinician_name?.trim());
  const profilePath = clientId ? `/app/patients/${clientId}/patient-data` : null;
  const appointment = latest ?? overview.latest_encounter;
  const examPath = appointmentSource ? `/app/appointments/${appointmentSource.appointmentId}` : appointment ? `/app/appointments/${appointment.appointment_id}${latest ? "?tab=timeline" : ""}`
    : clientId ? `/app/patients/${clientId}/visits` : returnTo;
  const hasGaps = !identity || !overview.active_record?.number || !!missingProfile.length
    || !exam || !!missingExam.length || missingAuthor;
  const currentReadiness = checkAllowed && !checks.error && checks.data?.source_version_id === checkSource?.versionId ? checks.data : null;
  const savedSource = currentReadiness && (completedSource?.versionId === saved?.source ? saved : currentReadiness.saved_version);
  const showCompleted = !!completedSource && !!participationId;
  const canSave = currentReadiness?.ready && !savedSource && !checks.isFetching;
  const checkedProfileFields = { iin: "medical.iin", full_name: "medical.fullName", date_of_birth: "medical.birth",
    sex: "medical.sex", address: "medical.address" } as Record<string, string>;

  function profileField(label: string) {
    return profilePath ? <Link className="entity-text-link" to={`${profilePath}#patient-field-${profileFieldIds[label]}`}>{t(label)}</Link> : t(label);
  }

  function missingFieldLink(key: string) {
    const [group, field] = key.split(".");
    if (group === "patient" && checkedProfileFields[field]) {
      return profileField(checkedProfileFields[field]);
    }
    if (group === "clinical") return <Link className="entity-text-link" to={examPath} state={{ recordReturnTo: returnTo }}>
      {t(checkedExamRows.find(([, name]) => name === field)?.[0] ?? `medical.clinical.${field}`)}
    </Link>;
    return t(field === "doctor" ? "medical.form058.authorMissing" : "medical.form058.recordMissing");
  }

  async function saveVersion() {
    if (!completedSource || !participationId || !canSave || !checks.data || pdfPending) return;
    setPdfPending(true);
    setPdfError(null);
    try {
      const result = await medicalClinicalApi.saveForm058(completedSource.encounterId, {
        business_id: scope.business_id, patient_id: scope.patient_id, participation_id: participationId,
        appointment_id: completedSource.appointmentId, expected_source_version_id: completedSource.versionId,
        expected_patient_revision: checks.data.patient_revision,
      });
      setSaved({ ...result, source: completedSource.versionId });
    } catch (error) { setPdfError(error); }
    finally { setPdfPending(false); }
  }

  async function downloadPreview() {
    if (!appointmentSource || appointmentSource.finalized || (panel ? !currentReadiness?.ready : hasGaps) || pdfPending) return;
    setPdfPending(true);
    setPdfError(null);
    try {
      const blob = await medicalClinicalApi.form058PreviewPdf(appointmentSource.encounterId, {
        business_id: scope.business_id, patient_id: scope.patient_id, appointment_id: appointmentSource.appointmentId,
      });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "058u-draft.pdf";
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) { setPdfError(error); }
    finally { setPdfPending(false); }
  }

  const contents = <article className="space-y-4">
    <section className="appointment-summary-card space-y-3">
      <h2>{t("medical.form058.title")}</h2>
      {overview.active_record && <p>№ {overview.active_record.number}</p>}
      {!panel && <>
      <section className="space-y-2 rounded-control border border-platforma-border p-4"
        aria-label={t("medical.form058.checkTitle")}>
        <h3 className="font-semibold">{t("medical.form058.checkTitle")}</h3>
        {showCompleted ? checks.isPending ? <LoadingState /> : checks.error ?
          <ErrorState error={checks.error} onReadRetry={() => checks.refetch({ cancelRefetch: false })} retrying={checks.isFetching} /> :
          checks.data?.missing_fields.length ? <ul className="list-disc space-y-1 pl-5">
            {checks.data.missing_fields.map(field => <li key={field}>{missingFieldLink(field)}</li>)}
          </ul> : <p>{t("medical.form058.checkPassed")}</p> :
          hasGaps ? <ul className="list-disc space-y-1 pl-5">
          {!identity && <li>{t("medical.form058.identityUnavailable")}{profilePath && <> · <Link className="entity-text-link" to={profilePath}>{t("medical.pagePatientData")}</Link></>}</li>}
          {!overview.active_record?.number && <li>{profilePath ? <Link className="entity-text-link" to={profilePath}>{t("medical.form058.recordMissing")}</Link> : t("medical.form058.recordMissing")}</li>}
          {missingProfile.map(([label]) => <li key={label}>{profileField(label)}</li>)}
          {!exam && <li><Link className="entity-text-link" to={examPath} state={{ recordReturnTo: returnTo }}>{t("medical.history.empty")}</Link></li>}
          {missingAuthor && <li><Link className="entity-text-link" to={examPath} state={{ recordReturnTo: returnTo }}>{t("medical.form058.authorMissing")}</Link></li>}
          {missingExam.map(([label, field]) => <li key={label}><Link className="entity-text-link"
            to={appointmentSource && !appointmentSource.finalized ? `${examPath}#clinical-field-${field}` : examPath}
            state={{ recordReturnTo: returnTo }}>{t(label)}</Link></li>)}
        </ul> : <p>{t("medical.form058.checkPassed")}</p>}
        {appointmentSource && !appointmentSource.finalized && <p role="status" className="text-sm text-platforma-subtle">
          {t("medical.form058.finishFirst")}
        </p>}
        {showCompleted && !savedSource && <Button type="button"
          disabled={!canSave} isLoading={pdfPending} onClick={() => void saveVersion()}>
          {t("medical.form058.saveVersion")}
        </Button>}
        {savedSource && participationId && <>
          <p ref={savedStatus} tabIndex={-1} role="status">{t("medical.form058.savedVersion", { revision: savedSource.revision })}</p>
          <Link className="entity-text-link platforma-focus-ring inline-flex min-h-11 items-center"
            to={documentViewerPath({ patient_id: scope.patient_id, participation_id: participationId }, savedSource.version_id, { form058: true })}
            state={{ documentReturnTo: location.pathname + location.search + location.hash, documentOriginState: location.state }}>
            {t("medical.documents.pdfPreview")}
          </Link>
          <Link className="entity-text-link" to="/app/documents/patients">{t("medical.documents.patientSection")}</Link>
        </>}
        {appointmentSource && !appointmentSource.finalized && <Button variant="secondary"
          disabled={hasGaps} isLoading={pdfPending} onClick={() => void downloadPreview()}>
          {t("medical.form058.downloadDraft")}
        </Button>}
        {pdfError ? <ErrorState error={pdfError} /> : null}
      </section></>}
      <h3 className="font-semibold">{t("medical.pagePatientData")}</h3>
      {!identity && <p className="text-sm text-platforma-subtle">{t("medical.form058.identityRestricted")}</p>}
      <dl className="divide-y divide-platforma-border">
        {(identity ? patientRows : patientRows.slice(1, 3)).map(([label, value]) =>
          <div key={label} className="grid gap-1 py-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] sm:gap-3">
            <dt className="font-semibold">{t(label)}</dt><dd className="whitespace-pre-wrap break-words">{value || "—"}</dd>
          </div>)}
      </dl>
    </section>
    <section className="appointment-summary-card space-y-3">
      <h2>{t("medical.page.exam")}</h2>
      {exam ? <dl className="divide-y divide-platforma-border">
        {([...checkedExamRows, ["medical.clinical.recommendations", "recommendations"]] as const).map(([label, field]) => <div key={field} className="grid gap-1 py-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] sm:gap-3">
          <dt className="font-semibold">{t(label)}</dt><dd className="whitespace-pre-wrap break-words">{[
            exam.content[field]?.trim(),
            field === "procedures" ? exam.content.procedure_items?.map(item => [item.service_name, item.teeth.join(", "), item.description].filter(Boolean).join(" · ")).join("\n") : null,
            field === "plan" ? exam.content.plan_steps?.map(step => [step.description || step.visit_step?.service_name, step.teeth?.join(", ")].filter(Boolean).join(" · ")).join("\n") : null,
            exam.content.not_applicable?.[field] ? `${t("medical.clinical.notApplicable")} · ${exam.content.not_applicable[field]}` : null,
          ].filter(Boolean).join("\n") || "—"}</dd>
        </div>)}
      </dl> : <p className="entity-empty">{t("medical.history.empty")}</p>}
    </section>
    {(latest?.ended_at || appointmentSource && !appointmentSource.finalized) && <section className="appointment-summary-card">
      {chartError ? <ErrorState message={t("medical.denied")} /> :
        <ClinicalViewNavigationProvider key={latest?.ended_at ?? appointmentSource?.versionId}>
          <PatientToothChart scope={scope} initialAsOf={latest?.ended_at ?? undefined} onDenied={setChartError} />
        </ClinicalViewNavigationProvider>}
    </section>}
    <PatientDiary scope={scope} returnTo={returnTo} preview />
  </article>;
  if (!panel) return contents;

  const issues: PrintGap[] = [];
  const fields = currentReadiness?.missing_fields ?? [];
  if (!appointmentSource) {
    if (!overview.active_record?.number) issues.push({ key: "record", label: t("dental.page.formMissingCard") });
    issues.push({ key: "encounter", label: t("dental.page.noExamination") });
    for (const [key] of missingProfile) issues.push({ key, profile: profileFieldIds[key], label: t(key) });
  }
  for (const key of fields) {
    const [group, field] = key.split(".");
    if (group === "patient" && checkedProfileFields[field]) issues.push({ key, profile: field, label: t(checkedProfileFields[field]) });
    else if (group === "clinical") issues.push({ key, clinical: field,
      label: t(checkedExamRows.find(([, name]) => name === field)?.[0] ?? "medical.page.exam") });
    else issues.push({ key, label: t(field === "doctor" ? "medical.form058.authorMissing" : "medical.form058.recordMissing") });
  }
  if (identity && !demographics?.workplace?.trim() && !fields.includes("patient.workplace")) {
    issues.push({ key: "job", profile: "workplace", label: t("dental.page.formJob"), optional: true });
  }
  const failed = !!appointmentSource && (!checkAllowed || !!checks.error);
  const printScope = participationId ? { business_id: scope.business_id, patient_id: scope.patient_id, participation_id: participationId } : scope;
  return <Form058 scope={printScope} version={appointmentSource?.versionId} issues={issues}
    draft={appointmentSource?.finalized === false} checking={checkAllowed && checks.isFetching}
    failed={failed} failure={checks.error || pdfError} changed={!!checks.data && !currentReadiness && !failed}
    ready={currentReadiness?.ready} pending={pdfPending} saved={savedSource}
    retry={() => {
      setPdfError(null);
      void query.refetch();
      if (checkAllowed) void checks.refetch();
    }}
    create={showCompleted && checkAllowed && !savedSource && currentReadiness?.ready ? saveVersion : undefined}
    download={appointmentSource && !appointmentSource.finalized && checkAllowed ? downloadPreview : undefined}>
    {contents}
  </Form058>;
}

async function readPatientIdentity(scope: ClinicalReadScope, branchId: number, clientId: number, signal: AbortSignal) {
  const branch = { business_id: scope.business_id, branch_id: branchId };
  try {
    const access = await medicalPatientsApi.access(branch, signal);
    if (!access.actions.view) return null;
    const identity = await medicalPatientsApi.byClient(clientId, branch, signal);
    return identity.id === scope.patient_id ? identity : null;
  } catch (error) {
    if ([403, 404].includes(normalizeAppError(error).status ?? 0)) return null;
    throw error;
  }
}
