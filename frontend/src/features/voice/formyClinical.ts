import { normalizeAppError } from "../../api/appError";
import { appointmentsApi } from "../../api/appointments";
import { resolveClientClinicalScope } from "../../api/clientMedicalSummary";
import { medicalAssistantsApi } from "../../api/medicalAssistants";
import { clinicalFields, medicalClinicalApi, type ClinicalReadScope, type EncounterSummary } from "../../api/medicalClinical";
import { medicalDocumentsApi, type DocumentHeadGaps, type DocumentHeadQueue } from "../../api/medicalDocuments";
import { medicalForm057Options } from "../../api/medicalForm057";
import { medicalRecordRegistry } from "../../api/medicalRecordRegistry";
import { todayInTimeZone } from "../../lib/format";
import { clinicHomePath } from "../medical/clinicHomePath";
import { requestedForm057Period } from "../medical/documents/form057Period";
import type { runFormyCommand } from "./formyCommands";
import type { ClinicalCommand } from "./navigationCommand";

const registryPath = "/app/documents/patients";
const denied = { message: "denied" } as const;
const profileFields: Readonly<Record<string, string>> = {
  "patient.full_name": "medical.fullName", "patient.iin": "medical.iin", "patient.date_of_birth": "medical.birth",
  "patient.sex": "medical.sex", "patient.address": "medical.address", "source.record_number": "medical.form058.recordMissing",
  "source.doctor": "medical.form058.authorMissing",
};
const missingLabels = new Map<string, string>([
  ...Object.entries(profileFields),
  ...clinicalFields.map(field => [`clinical.${field}`, `medical.clinical.${field}`] as const),
]);

type ClinicalMessage = "exam" | "assistant" | "form057" | "form057Period" | "form058Guide" | "form058Source" | "form058Draft" |
  "form058Ready" | "form058Missing" | "form058Saved" | "form058NoSaved" | "previsitProfile";
export type ClinicalFormyAnswer = { clinical: ClinicalMessage; href?: string; label?: string; revision?: number; fields?: string[] };
type Input = Parameters<typeof runFormyCommand>[1];

export async function readFormyPrevisit(business: number, appointment: number, signal: AbortSignal) {
  try {
    const previsit = await medicalClinicalApi.previsitSummary({ business_id: business, appointment_id: appointment }, signal);
    return previsit.appointment_id === appointment ? { previsit } : denied;
  } catch (error) {
    const { status } = normalizeAppError(error);
    if (status === 404) return { clinical: "previsitProfile" } as const;
    if (status === 403) return denied;
    throw error;
  }
}

export async function readFormyPreparation(business: number, period: "today" | "tomorrow", signal: AbortSignal) {
  try {
    return { preparation: await medicalAssistantsApi.preparation(business, period, signal) };
  } catch (error) {
    if ([403, 404].includes(normalizeAppError(error).status ?? 0)) return denied;
    throw error;
  }
}

export async function readFormyHeadDocuments(kind: "headDocumentQueue" | "headDocumentGaps", business: number, signal: AbortSignal):
  Promise<{ headQueue: DocumentHeadQueue } | { headGaps: DocumentHeadGaps } | typeof denied> {
  try {
    return kind === "headDocumentGaps" ? { headGaps: await medicalDocumentsApi.headGaps(business, signal) }
      : { headQueue: await medicalDocumentsApi.headQueue(business, signal) };
  } catch (error) {
    const status = normalizeAppError(error).status;
    if (status === 403 || status === 404) return denied;
    throw error;
  }
}

export async function clinicalFormyAnswer(kind: ClinicalCommand, input: Input, signal: AbortSignal, periodText?: string): Promise<ClinicalFormyAnswer | typeof denied> {
  const { business, context, allowed, medicalWorkspace } = input;
  const canUseRegistry = medicalWorkspace?.record_registry && allowed("clients", "view");
  const canSeeAppointments = allowed("appointments", "view");
  const appointmentId = canSeeAppointments && context?.entity === "appointments" ? context.id : undefined;
  const clientId = allowed("clients", "view") && context?.entity === "clients" ? context.id : undefined;
  try {
    if (kind === "assistantWorkflow") {
      await medicalAssistantsApi.mine({ business_id: business, limit: 1 }, signal);
      return { clinical: "assistant", href: clinicHomePath("assistant"), label: "medical.formy.openAssistant" };
    }
    if (kind === "form057") {
      if (!medicalWorkspace?.form_057 || !allowed("clients", "view")) return denied;
      await medicalForm057Options(business, undefined, signal);
      const period = requestedForm057Period(periodText, todayInTimeZone(input.zone));
      const href = period ? `/app/documents/form-057?${new URLSearchParams(period)}` : "/app/documents/form-057";
      return { clinical: period ? "form057Period" : "form057", href, label: "medical.formy.open057" };
    }
    if (kind === "encounter" || kind === "encounterHelp") {
      if (!canUseRegistry || !canSeeAppointments) return denied;
      if (appointmentId) await medicalClinicalApi.appointmentContext({ business_id: business, appointment_id: appointmentId }, signal);
      return { clinical: "exam", href: appointmentId ? `/app/appointments/${appointmentId}` : "/app/appointments", label: "medical.formy.openExam" };
    }
    if (!canUseRegistry) return denied;
    if (kind === "form058Help") return { clinical: "form058Guide", href: registryPath, label: "medical.formy.openRegistry" };

    let scope: ClinicalReadScope | undefined;
    let exam: Pick<EncounterSummary, "id" | "record_id" | "appointment_id" | "version_id"> | undefined;
    let patientClient = clientId;
    if (appointmentId) {
      const appointment = await appointmentsApi.get(appointmentId);
      if (appointment.business !== business || appointment.id !== appointmentId || !appointment.client || !appointment.branch || appointment.is_archived) return denied;
      patientClient = appointment.client;
      if (appointment.status !== "completed") {
        const data = await medicalClinicalApi.appointmentContext({ business_id: business, appointment_id: appointmentId }, signal);
        if (!data.encounter || !data.active_record) return { clinical: "form058Source" };
        if (kind === "saved058") return { clinical: "form058NoSaved" };
        const access = await medicalDocumentsApi.access({ business_id: business, patient_id: data.patient.id,
          appointment_id: appointmentId, encounter_id: data.encounter.id }, signal);
        return access.actions.create ? { clinical: "form058Draft", href: `/app/appointments/${appointmentId}?tab=document-new&form=058`,
          label: "medical.formy.open058" } : denied;
      }
      const participation = (await medicalClinicalApi.clientAppointments({ business_id: business,
        client_id: appointment.client, branch_id: appointment.branch }, signal)).participation;
      if (!participation) return denied;
      scope = { business_id: business, patient_id: participation.patient_id, participation_id: participation.id };
      const history = await medicalClinicalApi.workspace({ ...scope, state: "finalized", branch_id: appointment.branch,
        history_appointment_id: appointmentId }, signal);
      if (history.patient_id !== scope.patient_id) return denied;
      exam = history.encounters.find(item => item.appointment_id === appointmentId && item.branch_id === appointment.branch);
    } else if (clientId) {
      scope = await resolveClientClinicalScope(business, clientId, signal);
      if (!scope?.participation_id) return denied;
      const result = await medicalClinicalApi.workspace({ ...scope, state: "finalized", limit: 1 }, signal);
      if (result.patient_id !== scope.patient_id) return denied;
      exam = result.encounters[0];
    }
    if (!scope?.participation_id || !exam || !patientClient) return { clinical: "form058Source" };
    const patient = scope.patient_id;

    let offset: number | null = 0;
    while (offset !== null && !signal.aborted) {
      const page = await medicalRecordRegistry.exams({ business_id: business, record_id: exam.record_id, offset }, signal);
      const match = page.results.find(item => item.id === exam.id && item.appointment_id === exam.appointment_id);
      if (match) {
        const version = match.form_058_versions?.find(item => item.patient_id === patient);
        if (version) return { clinical: "form058Saved", revision: version.revision, label: "medical.formy.openVersion",
          href: `${registryPath}?record=${exam.record_id}&offset=${offset}&version=${version.version_id}` };
        break;
      }
      offset = page.next_offset;
    }
    if (kind === "saved058") return { clinical: "form058NoSaved" };
    const readiness = await medicalClinicalApi.form058Readiness(exam.id, { ...scope, participation_id: scope.participation_id,
      appointment_id: exam.appointment_id }, signal);
    if (readiness.source_version_id !== exam.version_id) return { clinical: "form058Source" };
    return { clinical: readiness.ready ? "form058Ready" : "form058Missing",
      fields: readiness.missing_fields.map(field => missingLabels.get(field)).filter(field => field !== undefined),
      href: appointmentId ? `/app/appointments/${appointmentId}?tab=documents&form=058` : `/app/patients/${patientClient}/documents`,
      label: appointmentId ? "medical.formy.open058" : "medical.formy.openPatientDocuments" };
  } catch (error) {
    if ([403, 404].includes(normalizeAppError(error).status ?? 0)) return denied;
    throw error;
  }
}
