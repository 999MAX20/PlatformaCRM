import { apiClient } from "./client";
import type { ClinicalReadScope, ClinicalContent } from "./medicalClinical";
import type { TemplateLanguage, TemplateTextStyle, TemplateVersion } from "./medicalTemplates";
import type { CapturedDocumentRules } from "./medicalDocumentRules";

export type DocumentScope = ClinicalReadScope & { encounter_id: number };
export type HeadDocumentScope = { business_id: number; patient_id: number; head_branch_id: number; encounter_id?: never };
export type CorrectionDocumentScope = { business_id: number; patient_id: number; correction_access_id: number; appointment_id?: never; participation_id?: never };
export type DocumentListScope = ClinicalReadScope & { encounter_id?: number };
export type DocumentReadScope = ClinicalReadScope | HeadDocumentScope | CorrectionDocumentScope;
export type PatientSignature = {
  method: "sms" | "egov";
  state: "invited" | "starting" | "pending" | "cancelling" | "signed" | "cancelled" | "expired" | "rejected" | "invalidated" | "locked";
  signed_at: string | null;
};
export type DocumentRegistryKind = "form_058" | "other";
export type DocumentRegistryMatch = { patient_signature?: PatientSignature | null; document_id: number; version_id: number; revision: number;
  appointment_id: number; kind: DocumentRegistryKind; created_at: string; state: string; title: string;
  author: string; scope: ClinicalReadScope | HeadDocumentScope; text?: string; rules?: CapturedDocumentRules | null };
export type DocumentRegistryRow = DocumentRegistryMatch & { patient_name: string; branch_name: string; appointment_at: string;
  exports: { pdf: boolean; docx: boolean } };
export type DocumentRegistryFilters = {
  query?: string; state?: "draft" | "ready_for_review" | "reviewed" | "finalized"; kind?: DocumentRegistryKind;
  date_from?: string; date_to?: string;
};
export type DocumentAccess = { patient_revision: number; encounter_revision: number;
  actions: { view: boolean; create: boolean; update: boolean } };
// A run at an odd index contains a resolved field, never markup or a template expression.
export type DocumentLayoutData = { language: TemplateLanguage | ""; blocks: (
  | (({ kind: "section"; title: string[] } | { kind: "text" }) & { style: TemplateTextStyle; text: string[] })
  | { kind: "table"; headers: string[][]; rows: string[][][] }
  | { kind: "plan"; headers?: string[][]; rows: string[][][] }
)[] };
export type DocumentPreview = { document_text: string; template: TemplateVersion; document_layout?: DocumentLayoutData | null;
  patient_revision: number; encounter_revision: number; source_digest: string;
  missing_fields: string[]; unknown_fields: string[]; available_fields: string[] };
export type DocumentRow = { patient_signature?: PatientSignature | null; document_id: number; version_id: number; revision: number;
  encounter_id: number; state: string; created_at: string; title: string; egov_state?: PatientSignature["state"] | null; kind?: DocumentRegistryKind };
export type DocumentRevision = { version_id: number; revision: number; author_id: number; created_at: string };
export type HeadConfirmation = { id: number; actor: { id: number; name: string }; created_at: string };
export type DocumentHeadReview = { required: boolean; can_confirm: boolean; state_revision: number;
  confirmation: HeadConfirmation | null };
export type DocumentHeadQueue = { has_more: boolean; results: {
  version_id: number; patient_id: number; branch_id: number; branch_name: string; revision: number; submitted_at: string;
}[] };
export type DocumentHeadGaps = { has_more: boolean; results: ({
  kind_id: number; name: string; appointment_id: number; started_at: string; branch_id: number; branch_name: string;
  missing_fields: string[];
} & (
  | { status: "missing"; version_id: null; patient_id: null; revision: null }
  | { status: "unsigned" | "unfinished"; version_id: number; patient_id: number; revision: number }
))[] };
export type DocumentReview = { document_state: "draft" | "ready_for_review" | "reviewed" | "finalized"; state_revision: number;
  can_correct: boolean; corrects_version_id: number | null;
  can_transition: boolean; next_before_id: number | null; results: { id: number; state: "draft" | "ready_for_review" | "reviewed";
    state_revision: number; actor: { id: number; name: string }; created_at: string; reason: string;
    head_confirmation: HeadConfirmation | null }[] };
export type DocumentReviewCommand = (ClinicalReadScope | CorrectionDocumentScope) & { expected_state_revision: number;
  target: "draft" | "ready_for_review" | "reviewed"; reason: string };
export type DocumentVersion = Omit<DocumentRow, "encounter_id" | "title"> & { corrects_version_id: number | null; snapshot: {
  document_rules?: CapturedDocumentRules | null;
  template: TemplateVersion["template"]; document_text?: string; clinical: ClinicalContent; reason: string;
  template_source?: { template_id: number; version_id: number; revision: number; approved_by: number; approved_at: string; review_id: number };
  prepared_by: { name: string; member_id: number; user_id: number };
  performed_by: { name: string; member_id: number; user_id: number };
} };
export type DocumentDraft = { business_id: number; patient_id: number; encounter_id: number;
  expected_encounter_revision: number; expected_patient_revision: number; template_version_id: number;
  document_text: string; reason: string; participation_id?: number; expected_source_digest?: string; preparation_token?: string };
const root = "/api/medical/documents/";
async function read<T>(path: string, params: object, signal?: AbortSignal) {
  return (await apiClient.get<T>(root + path, { params, signal })).data;
}
async function save(path: string, payload: DocumentDraft & { expected_document_revision?: number }, key: string) {
  if (!key.trim() || key.length > 128) throw new Error("Medical command requires an idempotency key of at most 128 characters.");
  return (await apiClient.post<{ id: number; version_id: number; revision: number; replayed: boolean }>(root + path, payload,
    { headers: { "Idempotency-Key": key } })).data;
}
export const medicalDocumentsApi = {
  registryMatch: async (request: { business_id: number; document_id: number; kind?: DocumentRegistryKind; version_id?: number }, signal?: AbortSignal) =>
    (await apiClient.post<{ result: DocumentRegistryMatch | null }>(root + "registry-match/", request, { signal })).data.result,
  registryList: async (filters: DocumentRegistryFilters & {
    business_id: number; before_id?: number; limit?: number; client_id?: number; exclude_appointment_id?: number;
  }, signal?: AbortSignal) =>
    (await apiClient.post<{ results: DocumentRegistryRow[]; next_before_id: number | null; signature_enabled?: boolean }>(root + "registry-list/", filters, { signal })).data,
  correct: async (id: number, payload: (ClinicalReadScope | CorrectionDocumentScope) & {
    expected_state_revision: number; document_text: string; reason: string }, key: string) => {
    if (!key.trim() || key.length > 128) throw new Error("Invalid idempotency key");
    return (await apiClient.post<{ version_id: number; revision: number; replayed: boolean }>(
      root + `versions/${id}/correction/`, payload, { headers: { "Idempotency-Key": key } })).data;
  },
  headReview: (scope: DocumentReadScope, id: number, signal?: AbortSignal) =>
    read<DocumentHeadReview>(`versions/${id}/head-review/`, scope, signal),
  headQueue: (businessId: number, signal?: AbortSignal) => read<DocumentHeadQueue>("head-queue/", { business_id: businessId }, signal),
  headGaps: (businessId: number, signal?: AbortSignal) => read<DocumentHeadGaps>("head-gaps/", { business_id: businessId }, signal),
  headConfirm: async (id: number, payload: HeadDocumentScope & { expected_state_revision: number }, key: string) => {
    if (!key.trim() || key.length > 128) throw new Error("Medical command requires an idempotency key of at most 128 characters.");
    return (await apiClient.post<{ id: number; version_id: number; submission_id: number; replayed: boolean }>(
      root + `versions/${id}/head-confirm/`, payload, { headers: { "Idempotency-Key": key } })).data;
  },
  review: (scope: DocumentReadScope, id: number, before_id?: number, signal?: AbortSignal) =>
    read<DocumentReview>(`versions/${id}/review/`, { ...scope, before_id }, signal),
  transition: async (id: number, payload: DocumentReviewCommand, key: string) => {
    if (!key.trim() || key.length > 128) throw new Error("Medical command requires an idempotency key of at most 128 characters.");
    return (await apiClient.post<{ id: number; version_id: number; state: string; state_revision: number; replayed: boolean }>(
      root + `versions/${id}/review-transition/`, payload, { headers: { "Idempotency-Key": key } })).data;
  },
  access: (scope: DocumentScope, signal?: AbortSignal) => read<DocumentAccess>("workspace-access/", scope, signal),
  preview: (scope: DocumentScope, template_version_id: number, document_id?: number, signal?: AbortSignal) =>
    read<DocumentPreview>("preview/", { ...scope, template_version_id, document_id }, signal),
  list: (scope: DocumentListScope | HeadDocumentScope, before_id?: number, signal?: AbortSignal, sourceAppointmentId?: number) =>
    read<{ results: DocumentRow[]; next_before_id: number | null; egov_enabled?: boolean; sms_enabled?: boolean }>("", { ...scope, before_id, source_appointment_id: sourceAppointmentId }, signal),
  version: (scope: DocumentReadScope, id: number, signal?: AbortSignal) => read<DocumentVersion>(`versions/${id}/`, scope, signal),
  history: (scope: DocumentReadScope, id: number, before_revision?: number, signal?: AbortSignal) =>
    read<{ results: DocumentRevision[]; current_revision: number; next_before_revision: number | null }>(`${id}/revisions/`, { ...scope, before_revision }, signal),
  create: (payload: DocumentDraft, key: string) => save("", payload, key),
  update: (id: number, payload: DocumentDraft & { expected_document_revision: number }, key: string) => save(`${id}/draft/`, payload, key),
};
