import { isAxiosError } from "axios";
import { apiClient } from "./client";
import type { PlanStep } from "./visitPlans";

export type PatientVisitPlanPage = { results: {
  id: number; is_archived: boolean; terminated_at: string | null; created_at: string; steps: PlanStep[];
}[]; next_before_id: number | null };

export type ClinicalScope = { business_id: number; patient_id: number };
export type ClientClinicalAppointments = { results: { id: number; start_at: string; end_at: string }[]; next_before_id: number | null;
  participation?: { id: number; patient_id: number }; head_documents?: { patient_id: number } };
export type ClinicalOverview = {
  patient_id: number; patient_revision: number; full_name: string;
  identity_status: "unverified" | "verified"; date_of_birth: string | null;
  active_record: ClinicalRecord | null; latest_encounter: EncounterSummary | null;
};
export type ClinicalBasis =
  | { appointment_id: number; participation_id?: never }
  | { participation_id: number; appointment_id?: never };
export type ClinicalReadScope = ClinicalScope & ClinicalBasis;
export type PrevisitHistoryEntry = { text: string; date: string; appointment_id: number; version_id: number };
export type PrevisitSummary = {
  appointment_id: number;
  appointment_date: string;
  reason: { text: string; kind: "complaints" | "booking" } | null;
  procedures: PrevisitHistoryEntry[];
  allergies: PrevisitHistoryEntry[];
  history_more: boolean;
  plan_steps: { plan_id: number; step_id: number; text: string; date: string | null }[];
  plans_more: boolean;
};
export const clinicalFields = ["complaints", "anamnesis", "allergies", "contraindications", "examination", "diagnosis", "procedures", "plan", "epicrisis", "concomitant_conditions", "bite", "oral_tissues", "investigation_results", "recommendations"] as const;
export type ClinicalField = typeof clinicalFields[number];
export type ClinicalVisitStep = { id: number; plan_id: number; position: number; service_name: string };
export type ClinicalPlanReadScope = ClinicalScope & { encounter_id: number } & (
  | ClinicalBasis
  | { correction_access_id: number; appointment_id?: never; participation_id?: never }
);
export type ClinicalPlanAccess = { scope: ClinicalPlanReadScope; onDenied: (cause: unknown) => void };
export type ClinicalPlanBookingAccess = { context: AppointmentClinicalContext; revision: number;
  onReload: () => void; onDenied: (cause: unknown) => void; unsaved: boolean };
export type ClinicalBookingRequest = ClinicalScope & { expected_revision: number; step_id: string;
  service_id: number; resource_id: number; branch_id: number; responsible_user_id?: number;
  expected_plan_revision?: number; start_at: string; expected_price: string | null;
  expected_duration_minutes: number; confirmed: true; notes: string };
export type ClinicalBookingResult = { version_id: number; revision: number; plan_id: number;
  visit_step_id: number; appointment_id: number; replayed: boolean };
export const fillingIndications = ["superficial_caries", "medium_caries", "deep_caries", "pulpitis", "periodontitis", "noncarious"] as const;
export type FillingIndication = typeof fillingIndications[number];
export type ClinicalSurgery =
  | { kind: "extraction"; reason: "periodontal" | "other" | "unknown" }
  | { kind: "operation"; urgency: "emergency" | "planned" }
  | { kind: "implantation"; implant_count: number };
export const orthodonticInstallationKinds = ["fixed_mechanical", "fixed_functional", "removable_mechanical",
  "removable_functional", "combined", "fixed_prosthesis", "removable_prosthesis"] as const;
export type OrthodonticInstallation = {
  kind: typeof orthodonticInstallationKinds[number];
  quantity: number;
  orthopedic?: "yes" | "no" | "unknown";
};
const naturalToothPlacements = ["metal", "stamped", "cast", "plastic", "veneer", "ceramic", "other_crown"] as const;
export const prostheticPlacementKinds = [...naturalToothPlacements, "implant_crown", "bridge", "post_tooth", "removable"] as const;
export const implantCrownMaterials = ["metal_ceramic", "zirconia", "all_ceramic", "other", "unknown"] as const;
export const bridgeMaterials = ["cast_metal", ...implantCrownMaterials] as const;
export const removableAppliances = ["partial_plate", "full_plastic", "partial_attachment", "partial_clasp", "full_plate"] as const;
export const prostheticFunding = ["paid", "free", "unknown"] as const;
export type ProstheticReceipt = { funding: "paid" | "unknown" } | { funding: "free"; basis: string };
export type BridgeMaterial = (typeof bridgeMaterials)[number];
export type ProstheticPlacement = (
  | { kind: (typeof naturalToothPlacements)[number] | "post_tooth" }
  | { kind: "implant_crown"; material: (typeof implantCrownMaterials)[number] }
  | { kind: "bridge"; units: { tooth: number; material: BridgeMaterial }[] }
  | { kind: "removable"; appliance?: (typeof removableAppliances)[number] }
) & { receipt?: ProstheticReceipt };
export const prostheticResidences = ["local", "out_of_town", "unknown"] as const;
export type Form057Prosthetics = { residence: typeof prostheticResidences[number] };
export type ClinicalProcedureItem = {
  id: string; service_name: string; service_id?: number; filling_indication?: FillingIndication; filling_catalog_version_id?: number;
  teeth: number[]; description: string; duration_minutes: number;
  surface_observations?: { history_id: number; tooth: number; surface: string }[];
  surgery?: ClinicalSurgery;
  orthodontic_installation?: OrthodonticInstallation;
  prosthetic_placement?: ProstheticPlacement;
};
export type Form057Prevention = {
  exam?: "planned" | "other";
  need?: "required" | "not_required";
  completed_here?: true;
  completed_for?: number;
};
export const form057CourseCategories = ["catarrhal_gingivitis", "hypertrophic_gingivitis", "ulcerative_gingivitis",
  "mild_periodontitis", "moderate_periodontitis", "severe_periodontitis", "periodontosis", "mucosal_disease"] as const;
export type Form057CourseCategory = typeof form057CourseCategories[number];
export type Form057CourseEvent = { category: Form057CourseCategory } & (
  | { state: "started" }
  | { state: "continued"; source_id: number }
  | { state: "completed"; source_id: number; outcome: string }
  | { state: "completed_here"; outcome: string }
);
export const form057Residences = ["city", "village", "unknown"] as const;
export const orthodonticAnomalies = ["individual_teeth", "dental_arches", "sagittal_bite", "transverse_bite", "vertical_bite"] as const;
export type OrthodonticCompletion = { anomalies: (typeof orthodonticAnomalies[number])[]; outcome: string };
export type Form057Orthodontics = {
  residence: typeof form057Residences[number];
  enroll?: true;
  completion?: OrthodonticCompletion;
};
export const form058ChildGroups = {
  external: [
    ["posture", 1],
    ["face", 2],
    ["habits", 3],
  ],
  functions: [
    ["breathing", 1],
    ["chewing", 2],
    ["swallowing", 3],
    ["speech", 4],
    ["lip_closure", 5],
  ],
  dental: [
    ["lymph_nodes", 1],
    ["perioral_area", 2],
    ["oral_vestibule", 3],
    ["lip_frenulum", 4],
    ["tongue_frenulum", 5],
    ["oral_mucosa", 6],
    ["gingival_margin", 7],
    ["tongue", 8],
    ["dental_arch_shape", 9],
    ["jaw_condition", 10],
    ["jaw_relationship", 11],
    ["tooth_position", 12],
    ["tooth_eruption", 13],
    ["tooth_tissues_color", 14],
    ["tooth_shape", 15],
    ["noncarious_lesions", 16],
    ["demineralization", 17],
    ["caries_kp", 18],
    ["caries_kpu", 18],
    ["hygiene_index", 19],
    ["health_group", 20],
    ["dental_followup_group", 21],
  ],
} as const;

type Form058ChildField = (typeof form058ChildGroups)[keyof typeof form058ChildGroups][number][0];
export type Form058ChildExam = Partial<Record<Form058ChildField, string>>;

export type ClinicalContent = Partial<Record<ClinicalField, string>> & {
  form_058_child_exam?: Form058ChildExam;
  form_057_visit?: { kind?: "primary" | "repeat"; benefit?: "other_group" | "no_other_group" };
  form_057_prevention?: Form057Prevention;
  form_057_courses?: Form057CourseEvent[];
  form_057_orthodontics?: Form057Orthodontics;
  form_057_prosthetics?: Form057Prosthetics;
  procedure_items?: ClinicalProcedureItem[];
  not_applicable?: Partial<Record<ClinicalField, string>>;
  plan_steps?: { id: string; description: string; visit_step?: ClinicalVisitStep; teeth?: number[] }[];
};
export async function readForm057PreventionSources(
  encounterId: number, scope: ClinicalScope, signal: AbortSignal,
) {
  const { data } = await apiClient.get<{ results: { id: number; started_at: string }[]; timezone: string }>(
    `/api/medical/encounters/${encounterId}/form-057-prevention-sources/`, { params: scope, signal },
  );
  return data;
}
export async function readForm057CourseSources(encounterId: number, scope: ClinicalScope, signal: AbortSignal) {
  const { data } = await apiClient.get<{
    results: { id: number; started_at: string; category: Form057CourseCategory }[];
    timezone: string;
  }>(`/api/medical/encounters/${encounterId}/form-057-course-sources/`, { params: scope, signal });
  return data;
}
export type ToothPlanPage = { as_of: string; next_before_id: number | null; results: {
  id: number; step: NonNullable<ClinicalContent["plan_steps"]>[number]; version_id: number;
  revision: number; encounter_id: number; author_id: number; author_name: string; created_at: string;
}[] };
export type EncounterState = "draft" | "finalized";

export type ClinicalRecord = { id: number; number: string; opened_at: string };
export type AppointmentClinicalScope = { business_id: number; appointment_id: number };
export type AppointmentPreparation = {
  state: "profile_required" | "identity_required" | "identity_ready";
  can_prepare: boolean;
};
export function isAppointmentPatientProfileRequired(error: unknown) {
  return isAxiosError<{ code?: string }>(error) && error.response?.status === 404 &&
    error.response.data?.code === "appointment_patient_profile_required";
}
export type AppointmentClinicalContext = {
  business_id: number;
  owner_read_only?: boolean;
  director?: boolean;
  readiness?: "identity_required" | "record_required" | "ready" | "in_progress" | "completed";
  patient: {
    id: number;
    client_id: number;
    full_name: string;
    revision: number;
    identity_status: "unverified" | "verified";
  };
  appointment: {
    id: number;
    updated_at: string;
    branch_id: number;
    start_at: string;
    end_at: string;
  };
  active_record: ClinicalRecord | null;
  /** Absent if manual entry is required or the user cannot open a chart. */
  reserved_number?: string | null;
  encounter: { id: number; revision: number; state: EncounterState; version_id: number; started_at?: string } | null;
  sections?: { orders: boolean; files: boolean };
  actions: { create_record: boolean; open_encounter: boolean; save_draft: boolean; complete: boolean };
};
export type EncounterSummary = {
  id: number;
  record_id: number;
  appointment_id: number;
  branch_id: number;
  primary_clinician_id: number;
  primary_clinician_name: string;
  branch_name: string;
  author_name: string;
  started_at: string;
  ended_at: string | null;
  state: EncounterState;
  revision: number;
  version_id: number;
  author_id: number;
};
export type ClinicalWorkspace = {
  patient_id: number;
  patient_revision: number;
  identity_status: "unverified" | "verified";
  active_record: ClinicalRecord | null;
  encounters: EncounterSummary[];
  next_before_id: number | null;
  filter_options: ClinicalHistoryOptions;
};
export type ClinicalHistoryFilters = { branch_id?: number; author_id?: number; state?: EncounterState;
  date_from?: string; date_to?: string };
export type ClinicalHistoryOptions = { branches: { id: number; name: string }[]; authors: { id: number; name: string }[] };
export type EncounterVersionMetadata = {
  version_id: number;
  revision: number;
  author_id: number;
  author_name: string;
  created_at: string;
};
export type EncounterHistory = {
  encounter_id: number;
  current_revision: number;
  state: EncounterState;
  versions: EncounterVersionMetadata[];
  next_before_revision: number | null;
};
export type EncounterVersion = EncounterVersionMetadata & {
  encounter_id: number;
  content: ClinicalContent;
  reason: string;
};
export type RecordOpenRequest = ClinicalReadScope & { number?: string; expected_patient_revision: number };
export type RecordCommandResult = { id: number; patient_id: number; replayed: boolean };
export type EncounterOpenRequest = ClinicalScope & {
  record_id: number;
  appointment_id: number;
  expected_patient_revision: number;
  expected_appointment_updated_at: string;
  content?: ClinicalContent;
};
export type EncounterDraftRequest = ClinicalScope & {
  expected_revision: number;
  content: ClinicalContent;
  reason?: string;
  participation_id?: number;
};
export type EncounterCommandResult = { id: number; version_id: number; revision: number; replayed: boolean };
export type EncounterCompletion = {
  ready: boolean; missing_fields: ClinicalField[]; revision: number; appointment_updated_at: string;
  early: boolean; state: EncounterState;
  documents: { kind_id: number; name: string; version_id: number | null; ready: boolean; blocker: string | null }[];
};

const root = "/api/medical/encounters/";

async function command<T>(path: string, payload: object, idempotencyKey: string, signal?: AbortSignal): Promise<T> {
  if (!idempotencyKey.trim() || idempotencyKey.length > 128) {
    throw new Error("Medical command requires an idempotency key of at most 128 characters.");
  }
  const { data } = await apiClient.post<T>(path, payload, {
    headers: { "Idempotency-Key": idempotencyKey },
    signal,
  });
  return data;
}

export const medicalClinicalApi = {
  localAppointmentOverview: async (scope: AppointmentClinicalScope, signal?: AbortSignal) =>
    (await apiClient.get<{
      assistants: { id: number; name: string; state: string }[];
      documents: { id: number; template_code: string; state: "draft" | "ready_for_review" | "reviewed" | "finalized" }[];
    }>(`${root}local-appointment-overview/`, { params: scope, signal })).data,
  async completion(encounterId: number, scope: ClinicalScope, signal?: AbortSignal): Promise<EncounterCompletion> {
    return (await apiClient.get(`${root}${encounterId}/completion/`, { params: scope, signal })).data;
  },
  complete(encounterId: number, payload: ClinicalScope & { expected_revision: number; expected_appointment_updated_at: string; reason: string }, key: string, signal?: AbortSignal) {
    return command<EncounterCommandResult>(`${root}${encounterId}/complete/`, payload, key, signal);
  },
  bookPlanStep: (encounterId: number, payload: ClinicalBookingRequest, key: string, signal?: AbortSignal) =>
    command<ClinicalBookingResult>(`${root}${encounterId}/book-plan-step/`, payload, key, signal),
  toothPlan: async (scope: ClinicalReadScope & { tooth: number; as_of?: string; before_id?: number }, signal?: AbortSignal) =>
    (await apiClient.get<ToothPlanPage>(`${root}tooth-plan/`, { params: scope, signal })).data,
  visitSteps: async (scope: ClinicalPlanReadScope & { before_id?: number }, signal?: AbortSignal) =>
    (await apiClient.get<{ results: ClinicalVisitStep[]; next_before_id: number | null }>(`${root}visit-steps/`,
      { params: scope, signal })).data,
  appointmentContext: async (scope: AppointmentClinicalScope, signal?: AbortSignal) => {
    const { data } = await apiClient.get<AppointmentClinicalContext>(`${root}appointment-context/`, { params: scope, signal });
    return data;
  },
  appointmentPreparation: async (scope: AppointmentClinicalScope, signal?: AbortSignal) =>
    (await apiClient.get<AppointmentPreparation>(`${root}appointment-preparation/`, { params: scope, signal })).data,
  previsitSummary: async (scope: AppointmentClinicalScope, signal?: AbortSignal) =>
    (await apiClient.get<PrevisitSummary>(`${root}previsit-summary/`, { params: scope, signal })).data,
  completedForm058Scope: async (scope: AppointmentClinicalScope, signal?: AbortSignal) =>
    (await apiClient.get<{ patient_id: number; participation_id: number; encounter_id: number; version_id: number; started_at: string }>(
      `${root}completed-form-058-scope/`, { params: scope, signal })).data,
  completedHistoryScope: async (scope: AppointmentClinicalScope, signal?: AbortSignal) =>
    (await apiClient.get<{ patient_id: number; participation_id: number }>(
      `${root}completed-history-scope/`, { params: scope, signal })).data,
  workspace: async (scope: ClinicalReadScope & ClinicalHistoryFilters & { before_id?: number; limit?: number; history_appointment_id?: number }, signal?: AbortSignal) => {
    const { data } = await apiClient.get<ClinicalWorkspace>(`${root}workspace/`, { params: scope, signal });
    return data;
  },
  overview: async (scope: ClinicalReadScope, signal?: AbortSignal) =>
    (await apiClient.get<ClinicalOverview>(`${root}overview/`, { params: scope, signal })).data,
  patientPlans: async (scope: ClinicalReadScope & { before_id?: number; archived: boolean }, signal?: AbortSignal) =>
    (await apiClient.get<PatientVisitPlanPage>(`${root}patient-plans/`, { params: scope, signal })).data,
  clientAppointments: async (scope: { business_id: number; branch_id: number; client_id: number; before_id?: number }, signal?: AbortSignal) =>
    (await apiClient.get<ClientClinicalAppointments>(`${root}client-appointments/`, { params: scope, signal })).data,
  history: async (encounterId: number, scope: ClinicalReadScope & { before_revision?: number; limit?: number }, signal?: AbortSignal) => {
    const { data } = await apiClient.get<EncounterHistory>(`${root}${encounterId}/revisions/`, { params: scope, signal });
    return data;
  },
  version: async (versionId: number, scope: ClinicalReadScope, signal?: AbortSignal) => {
    const { data } = await apiClient.get<EncounterVersion>(`${root}versions/${versionId}/`, { params: scope, signal });
    return data;
  },
  form058Readiness: async (encounterId: number, scope: ClinicalScope & {
    appointment_id: number; participation_id?: number;
  }, signal?: AbortSignal) => (await apiClient.get<{ ready: boolean; missing_fields: string[];
    source_version_id: number; patient_revision: number;
    saved_version: { version_id: number; revision: number } | null }>(
    `${root}${encounterId}/form-058-readiness/`, { params: scope, signal })).data,
  saveForm058: async (encounterId: number, payload: ClinicalScope & {
    appointment_id: number; participation_id: number; expected_source_version_id: number; expected_patient_revision: number;
  }) => (await apiClient.post<{ version_id: number; revision: number; replayed: boolean }>(
    `${root}${encounterId}/form-058/`, payload)).data,
  form058PreviewPdf: async (encounterId: number, scope: ClinicalScope & { appointment_id: number }) =>
    (await apiClient.get<Blob>(`${root}${encounterId}/form-058-preview/`, { params: scope, responseType: "blob" })).data,
  openRecord: (payload: RecordOpenRequest, idempotencyKey: string, signal?: AbortSignal) =>
    command<RecordCommandResult>("/api/medical/records/", payload, idempotencyKey, signal),
  openEncounter: (payload: EncounterOpenRequest, idempotencyKey: string, signal?: AbortSignal) =>
    command<EncounterCommandResult>(root, payload, idempotencyKey, signal),
  saveDraft: (encounterId: number, payload: EncounterDraftRequest, idempotencyKey: string, signal?: AbortSignal) =>
    command<EncounterCommandResult>(`${root}${encounterId}/draft/`, payload, idempotencyKey, signal),
};
