import { apiClient } from "./client";
import type { FillingIndication, Form057CourseCategory } from "./medicalClinical";

export type Form057Period = { date_from: string; date_to: string; branch_id?: number; doctor_id?: number };
type Preview = {
  rows: { date: string; visits: number; child_visits?: number; unknown_age_visits?: number }[];
  total_visits: number;
  total_child_visits?: number;
  total_unknown_age_visits?: number;
  branch_unverified_visits?: number;
  visit_statistics?: { days: (Form057VisitStatistics & { date: string })[]; totals: Form057VisitStatistics };
  prevention?: Form057PreventionStatistics;
  surgery?: Form057SurgeryStatistics;
  courses?: Form057CourseStatistics;
  orthodontics?: Form057OrthodonticStatistics;
  prosthetics?: Form057ProstheticStatistics;
  fillings?: Form057Fillings;
  filling_sources?: Form057FillingSource[];
  ready_to_issue: boolean;
  snapshot: string;
  can_save: boolean;
};
export type Form057SurgeryCounts = {
  removed: number; permanent: number; primary: number; periodontal: number; unknown_reason: number;
  emergency: number; planned: number; implants: number;
};
export type Form057CourseCount = { graph: number; category: Form057CourseCategory; total: number };
export type Form057CourseStatistics = {
  days: { date: string; counts: Form057CourseCount[] }[];
  totals: Form057CourseCount[];
};
export type Form057OrthodonticCounts = {
  visits: number; city: number; city_children: number; village: number; village_children: number;
  enrolled: number; enrolled_children: number; unknown_residence: number; unknown_age: number;
  unknown_enrollment_age: number;
};
export type Form057OrthodonticStatistics = {
  days: (Form057OrthodonticCounts & { date: string })[];
  totals: Form057OrthodonticCounts;
  work?: {
    days: (Form057OrthodonticWorkCounts & { date: string })[];
    totals: Form057OrthodonticWorkCounts;
  };
  completion?: {
    days: { date: string; counts: Form057OrthodonticCompletionCount[] }[];
    totals: Form057OrthodonticCompletionCount[];
  };
  cost_total: null;
};
export type Form057OrthodonticCompletionCount = { graph: number; total: number };
export type Form057ProstheticCounts = {
  counts: { graph: number; total: number | null }[];
  unknown_residence: number;
  metal_without_subtype: number;
};
export type Form057ProstheticStatistics = {
  days: (Form057ProstheticCounts & { date: string })[];
  totals: Form057ProstheticCounts;
  implant_bridge?: {
    days: (Form057ImplantBridgeCounts & { date: string })[];
    totals: Form057ImplantBridgeCounts;
  };
  delivery?: {
    days: (Form057ProstheticDeliveryCounts & { date: string })[];
    totals: Form057ProstheticDeliveryCounts;
  };
};
export type Form057ProstheticDeliveryCounts = {
  counts: Form057ProstheticCounts["counts"];
  unknown_funding_recipients: number;
};
export type Form057ImplantBridgeCounts = {
  counts: Form057ProstheticCounts["counts"];
  bridge_units: number;
  unknown_implant_material: number;
  unknown_bridge_material: number;
};
export type Form057OrthodonticWorkCounts = {
  counts: { graph: number; total: number }[];
  unknown_orthopedic: number;
};
export type Form057SurgeryStatistics = {
  days: (Form057SurgeryCounts & { date: string })[]; totals: Form057SurgeryCounts;
};
export type Form057PreventionCounts = {
  examined: number; needed: number; completed: number;
  unknown_exam: number; unknown_need: number; unlinked_outcomes: number;
};
export type Form057PreventionStatistics = {
  days: (Form057PreventionCounts & { date: string })[]; totals: Form057PreventionCounts;
};
export type Form057VisitStatistics = {
  benefit: number; primary: number; primary_child: number; repeat: number; graph_7: number | null;
  unknown_benefit: number; unknown_kind: number; unknown_primary_child: number;
};
export type Form057FillingCount = { graph: number; permanent: number | null; primary: number | null; total: number };
export type Form057Fillings = { days: { date: string; counts: Form057FillingCount[] }[]; totals: Form057FillingCount[] };
export type Form057FillingSource = { date: string; appointment_id: number; version_id: number; count: number };
export type Form057CatalogCategory = { version_id: number | null; indication: FillingIndication | null };

export async function readForm057CatalogCategory(businessId: number, serviceId: number, signal: AbortSignal, appointmentId?: number) {
  const { data } = await apiClient.post<Form057CatalogCategory>("/api/medical/records/form-057-catalog/",
    { business_id: businessId, service_id: serviceId, appointment_id: appointmentId }, { signal });
  return data;
}

export async function saveForm057CatalogCategory(businessId: number, serviceId: number, indication: FillingIndication | null, version: number | null) {
  const { data } = await apiClient.post<Form057CatalogCategory>("/api/medical/records/form-057-catalog/",
    { business_id: businessId, service_id: serviceId, indication, expected_version_id: version });
  return data;
}
type Option = { id: number; name: string };
type Options = { branches: Option[]; doctors: Option[]; default_doctor_id: number };
export type Form057Draft = {
  id: number; doctor_name: string; branch_names: string[]; date_from: string; date_to: string; created_at: string;
};
type DraftPage = { results: Form057Draft[]; next_before: number | null };

export async function medicalForm057Options(businessId: number, branchId: number | undefined, signal: AbortSignal) {
  const { data } = await apiClient.post<Options>("/api/medical/records/form-057-options/",
    { business_id: businessId, branch_id: branchId }, { signal });
  return data;
}

export async function previewMedicalForm057(businessId: number, period: Form057Period, signal: AbortSignal) {
  const { data } = await apiClient.post<Preview>("/api/medical/records/form-057-preview/",
    { business_id: businessId, ...period }, { signal });
  return data;
}

export async function saveMedicalForm057(businessId: number, period: Form057Period, snapshot: string) {
  const { data } = await apiClient.post<Form057Draft>("/api/medical/records/form-057-save/",
    { business_id: businessId, ...period, snapshot });
  return data;
}

export async function listMedicalForm057(businessId: number, before: number | undefined, signal: AbortSignal) {
  const { data } = await apiClient.post<DraftPage>("/api/medical/records/form-057-drafts/",
    { business_id: businessId, before }, { signal });
  return data;
}

export async function openMedicalForm057(businessId: number, draftId: number, signal: AbortSignal) {
  const { data } = await apiClient.post<Blob>("/api/medical/records/form-057-pdf/",
    { business_id: businessId, draft_id: draftId }, { signal, responseType: "blob" });
  return data;
}
