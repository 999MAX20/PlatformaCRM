import { apiClient } from "./client";
import { blobResponse } from "./medicalDocumentArtifacts";

export type TemplateAccess = { business_id: number; member_id: number | null; kind: "doctor" | "head" | "owner";
  actions: { view: boolean; create: boolean; update: boolean; approve: boolean } };
export type TemplateReviewSummary = { state: "pending" | "approved" | "rejected"; submitted_at: string; decided_at: string | null; decision_reason: string };
export type TemplateLanguage = "ru" | "kk" | "en";
export type LibrarySource = { code: string; revision: number; language: TemplateLanguage };
export type LibraryEntry = { code: string; revision: number; group: "clinical" | "contract" | "consent" | "questionnaire" | "system";
  fields: string[]; sections: string[]; layout?: TemplateLayout };
export type TemplateLibraryData = { revision: number; language: TemplateLanguage; languages: TemplateLanguage[]; results: LibraryEntry[] };
export type TemplateRow = { template_id: number; version_id: number; revision: number; title: string; created_at: string; availability?: TemplateAvailability;
  available_revision?: number | null; scope?: "common" | "personal"; by_me?: boolean; author_name?: string;
  review?: Pick<TemplateReviewSummary, "state"> | null; metadata?: TemplateMetadata; library_source?: LibrarySource };
export type TemplateVersionRow = { version_id: number; revision: number; author_id: number; created_at: string };
export type TemplateService = { id: number; name: string };
export type TemplateMetadata = { language: "" | "ru" | "kk" | "en"; category: string; specialty: string; services: TemplateService[] };
export type TemplateSearch = { q?: string; language?: TemplateMetadata["language"]; category?: string;
  specialty?: string; service_id?: number; scope?: "all" | "personal" | "common" };
export type CatalogSearch = TemplateSearch & { review_state?: "all" | "draft" | TemplateReviewSummary["state"]; branch_id?: number };
export type CatalogBranch = { id: number; name: string };
type CatalogPage = { results: TemplateRow[]; branches?: CatalogBranch[]; next_before_id: number | null };
export type TemplateTextStyle = { bold: boolean; italic: boolean; underline: boolean; align: "left" | "center" | "right" };
export type TextBlock = ({ kind: "text" } | { kind: "section"; title: string }) & { text: string; style?: TemplateTextStyle };
export type TableBlock = { kind: "table"; headers: string[]; rows: string[][] };
export type TemplateBlock = TextBlock | TableBlock | { kind: "plan" };
export type TemplateLayout = { schema: 1; blocks: TemplateBlock[] };
export type TemplateSeed = { title: string; text: string; metadata?: TemplateMetadata; library_source?: LibrarySource; layout?: TemplateLayout };
export type TemplateAvailability = { is_active: boolean; revision: number };
export type ManagedTemplateRow = TemplateRow & { availability: TemplateAvailability };
export type TemplateAvailabilityChange = TemplateAvailability & { id: number; actor_id: number; created_at: string; reason: string };
export type TemplateAvailabilityHistory = TemplateAvailability & { template_id: number;
  results: TemplateAvailabilityChange[]; next_before_revision: number | null };
export type TemplateVersion = TemplateVersionRow & { template_id: number; current_revision: number; library_source?: LibrarySource;
  layout?: TemplateLayout;
  template: { code: string; version: number; title: string; text: string }; reason: string; review: TemplateReviewSummary | null; metadata?: TemplateMetadata };
export type TemplateReview = TemplateReviewSummary & Omit<TemplateVersion, "review" | "author_id" | "created_at">;
export type TemplateDraft = { business_id: number; title: string; text: string; reason: string; library_source?: LibrarySource;
  layout?: TemplateLayout;
  metadata?: Omit<TemplateMetadata, "services"> & { service_ids: number[] } };
export type TemplateResult = { id: number; version_id: number; revision: number; replayed: boolean };
const root = "/api/medical/document-templates/";
async function read<T>(path: string, params: object, signal?: AbortSignal) {
  return (await apiClient.get<T>(root + path, { params, signal })).data;
}
async function save(path: string, payload: TemplateDraft & { expected_revision?: number }, key: string) {
  if (!key.trim() || key.length > 128) throw new Error("Medical command requires an idempotency key of at most 128 characters.");
  return (await apiClient.post<TemplateResult>(root + path, payload, { headers: { "Idempotency-Key": key } })).data;
}
async function reviewCommand(path: string, payload: object, key: string) {
  if (!key.trim() || key.length > 128) throw new Error("Medical command requires an idempotency key of at most 128 characters.");
  return (await apiClient.post(root + path, payload, { headers: { "Idempotency-Key": key } })).data;
}
export const medicalTemplatesApi = {
  library: (business_id: number, language: TemplateLanguage, signal?: AbortSignal) =>
    read<TemplateLibraryData>("library/", { business_id, language }, signal),
  docxAccess: (business_id: number, version_id: number, signal?: AbortSignal) =>
    read<{ can_docx: boolean }>(`versions/${version_id}/docx-access/`, { business_id }, signal),
  downloadDocx: (business_id: number, version_id: number, language: string, signal?: AbortSignal) =>
    blobResponse(apiClient.post<Blob>(`${root}versions/${version_id}/docx-download/`,
      { business_id, language }, { responseType: "blob", signal })),
  managed: (business_id: number, before_id?: number, signal?: AbortSignal,
    filters?: Omit<TemplateSearch, "scope"> & { activity?: "all" | "active" | "inactive" }) =>
    read<{ results: ManagedTemplateRow[]; next_before_id: number | null }>("managed/", { ...filters, business_id, before_id }, signal),
  availability: (business_id: number, template_id: number, before_revision?: number, signal?: AbortSignal) =>
    read<TemplateAvailabilityHistory>(`${template_id}/availability/`, { business_id, before_revision }, signal),
  setAvailability: (template_id: number, payload: { business_id: number; is_active: boolean; expected_revision: number; reason: string }, key: string) =>
    reviewCommand(`${template_id}/availability/`, payload, key),
  services: (business_id: number, q: string, before_id?: number, signal?: AbortSignal) =>
    read<{ results: TemplateService[]; next_before_id: number | null }>("service-options/", { business_id, q, before_id }, signal),
  fields: (business_id: number, signal?: AbortSignal) => read<{ fields: string[] }>("field-options/", { business_id }, signal),
  approved: (business_id: number, before_id?: number, signal?: AbortSignal, filters?: TemplateSearch & { catalog?: boolean; branch_id?: number }) =>
    read<CatalogPage>("approved/", { ...filters, business_id, before_id }, signal),
  approvedVersion: (business_id: number, version_id: number, signal?: AbortSignal) => read<TemplateVersion>(`approved/versions/${version_id}/`, { business_id }, signal),
  catalogVersion: (business_id: number, version_id: number, signal?: AbortSignal) =>
    read<TemplateVersion>(`approved/versions/${version_id}/`, { business_id, catalog: true }, signal),
  access: (business_id: number, signal?: AbortSignal) => read<TemplateAccess>("workspace-access/", { business_id, catalog: true }, signal),
  list: (business_id: number, before_id?: number, signal?: AbortSignal,
    filters?: Omit<CatalogSearch, "scope"> & { activity?: "active" | "inactive" }) =>
    read<CatalogPage>("", { ...filters, business_id, before_id }, signal),
  history: (business_id: number, template_id: number, before_revision?: number, signal?: AbortSignal) =>
    read<{ results: TemplateVersionRow[]; current_revision: number; next_before_revision: number | null }>(`${template_id}/revisions/`, { business_id, before_revision }, signal),
  version: (business_id: number, version_id: number, signal?: AbortSignal) => read<TemplateVersion>(`versions/${version_id}/`, { business_id }, signal),
  pending: (business_id: number, before_id?: number, signal?: AbortSignal) =>
    read<{ results: (Omit<TemplateRow, "created_at"> & { submitted_at: string })[]; next_before_id: number | null }>("pending-reviews/", { business_id, before_id }, signal),
  review: (business_id: number, version_id: number, signal?: AbortSignal) => read<TemplateReview>(`versions/${version_id}/review/`, { business_id }, signal),
  submit: (version_id: number, payload: { business_id: number }, key: string) => reviewCommand(`versions/${version_id}/submit/`, payload, key),
  decide: (version_id: number, payload: { business_id: number; decision: "approved" | "rejected"; reason: string }, key: string) => reviewCommand(`versions/${version_id}/decision/`, payload, key),
  create: (payload: TemplateDraft, key: string) => save("", payload, key),
  update: (template_id: number, payload: TemplateDraft & { expected_revision: number }, key: string) => save(`${template_id}/draft/`, payload, key),
};

export const commonTemplatesApi: typeof medicalTemplatesApi = {
  ...medicalTemplatesApi,
  access: (business_id, signal) => read<TemplateAccess>("common/workspace-access/", { business_id }, signal),
  list: (business_id, before_id, signal, filters) => read("common/", { ...filters, business_id, before_id }, signal),
  history: (business_id, template_id, before_revision, signal) => read(`common/${template_id}/revisions/`, { business_id, before_revision }, signal),
  version: (business_id, version_id, signal) => read(`common/versions/${version_id}/`, { business_id }, signal),
  submit: (version_id, payload, key) => reviewCommand(`common/versions/${version_id}/submit/`, payload, key),
  create: (payload, key) => save("common/", payload, key),
  update: (template_id, payload, key) => save(`common/${template_id}/draft/`, payload, key),
};
