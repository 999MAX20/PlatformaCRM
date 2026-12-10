import { apiClient } from "./client";
import { createCrudApi } from "./crud";
import type { Appointment, Id, Resource } from "../types";

export type Branch = { id: Id; business: Id; name: string; city?: string; address: string; phone: string; is_active: boolean; archived_at: string | null; uses_business_defaults?: boolean; setup_state?: "configured" | "incomplete"; can_manage: boolean; can_edit_schedule?: boolean; can_book: boolean; can_work: boolean };
export type BranchOffer = { id: Id; branch: Id; service: Id; service_name: string; duration_minutes: number; price_from: string | null; is_active: boolean };
export type BranchAssignment = { id: Id; branch: Id; resource: Id; resource_name: string; service_ids: Id[]; is_active: boolean };
export type Interval = { start: string; end: string; room?: Id | null };
export type BranchDay = { id: Id; branch: Id; resource: Id | null; weekday: number | null; date: string | null; effective_from?: string; intervals: Interval[] };
export type BranchTravel = { id: Id; from_branch: Id; to_branch: Id; minutes: number };
export type BranchCatalog = { offers: BranchOffer[]; assignments: BranchAssignment[]; days?: BranchDay[]; physical_resources?: PhysicalResource[]; resource_requirements?: { service_id: Id; resource_id: Id }[]; absences?: { resource_id: Id; starts_on: string; ends_on: string }[]; booking_assistants?: { id: Id; name: string }[]; booking_curators?: { id: Id; name: string }[] };
export type PhysicalResource = Pick<Resource, "id" | "name" | "resource_type" | "is_active" | "branch">;
export type BranchConfiguration = BranchCatalog & { days: BranchDay[]; travel: BranchTravel[]; physical_resources: PhysicalResource[]; resource_requirements: { service_id: Id; resource_id: Id }[] };
export type Absence = { id: Id; branch: Id | null; starts_on: string; ends_on: string; reason: "unavailable" | "vacation" | "sick" | "maintenance" | "repair" };
export type RetirementPreview = { pending: Record<string, number>; appointments: Appointment[]; appointments_count: number; appointments_truncated: boolean };
export type BranchGrantCapabilities = { can_edit: boolean; can_grant_all: boolean; branch_ids: Id[]; reason: "" | "owner_access" | "outside_branch_scope" };
export const branchesApi = {
  ...createCrudApi<Branch>("/api/branches/"),
  configuration: async (id: Id) => (await apiClient.get<BranchConfiguration>(`/api/branches/${id}/configuration/`)).data,
  catalog: async (id: Id) => (await apiClient.get<BranchCatalog>(`/api/branches/${id}/catalog/`)).data,
  resourceRequirements: async (id: Id, payload: { service: Id; resource_ids: Id[] }) => (await apiClient.post<{ service: Id; resource_ids: Id[] }>(`/api/branches/${id}/resource-requirements/`, payload)).data,
  offer: async (id: Id, payload: Pick<BranchOffer, "service" | "duration_minutes" | "price_from" | "is_active">) => (await apiClient.post(`/api/branches/${id}/offers/`, payload)).data,
  assignment: async (id: Id, payload: Pick<BranchAssignment, "resource" | "service_ids" | "is_active">) => (await apiClient.post(`/api/branches/${id}/assignments/`, payload)).data,
  day: async (id: Id, payload: { resource?: Id | null; weekday?: number; date?: string; intervals: Interval[]; remove?: boolean }) => (await apiClient.post(`/api/branches/${id}/schedule/`, payload)).data,
  weekdays: async (id: Id, payload: { resource?: Id | null; weekdays: number[]; intervals: Interval[]; effective_from?: string }) => (await apiClient.post<BranchDay[]>(`/api/branches/${id}/schedule-weekdays/`, payload)).data,
  travel: async (id: Id, payload: { other_branch: Id; minutes: number }) => (await apiClient.post(`/api/branches/${id}/travel/`, payload)).data,
  state: async (id: Id, state: "active" | "paused" | "archived") => (await apiClient.post<Branch>(`/api/branches/${id}/state/`, { state })).data,
  grant: async (payload: { member: Id; branch_ids: Id[]; all_branches: boolean }) => (await apiClient.post("/api/branches/member-access/", payload)).data,
  grantCapabilities: async (member: Id) => (await apiClient.get<BranchGrantCapabilities>("/api/branches/member-access/", { params: { member } })).data,
};
export const specialistLifecycleApi = {
  absences: async (id: Id) => (await apiClient.get<Absence[]>(`/api/resources/${id}/absences/`)).data,
  addAbsence: async (id: Id, payload: Omit<Absence, "id"> & { id?: Id }) => (await apiClient.post<Absence>(`/api/resources/${id}/absences/`, payload)).data,
  removeAbsence: async (id: Id, absence: Id) => (await apiClient.post(`/api/resources/${id}/remove-absence/`, { absence })).data,
  preview: async (id: Id) => (await apiClient.get<RetirementPreview>(`/api/resources/${id}/retirement-preview/`)).data,
  retire: async (id: Id, disable_access: boolean) => (await apiClient.post<Resource>(`/api/resources/${id}/retire/`, { disable_access })).data,
};
