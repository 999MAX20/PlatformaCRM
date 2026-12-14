import { apiClient } from "./client";

export type RegistryFilters = { query?: string; state?: "active" | "archived"; date_from?: string; date_to?: string };
export type RegistryRecord = {
  id: number; number: string; patient_name: string; opened_at: string; state: "active" | "archived";
  reservation?: { number: string; reserved_at: string };
};
export type RegistryForm058 = { version_id: number; revision: number; patient_id: number; participation_id?: number; appointment_id?: number };
export type RegistryExam = { id: number; appointment_id: number; version_id: number; started_at: string;
  clinician: string; branch_name: string; form_058_versions?: RegistryForm058[] };
type Page<T> = { results: T[]; next_offset: number | null };
type Request = { business_id: number; offset: number };

async function registry<T>(request: Request & RegistryFilters & { record_id?: number }, signal: AbortSignal) {
  const { data } = await apiClient.post<Page<T>>("/api/medical/records/registry/", request, { signal });
  return data;
}

export const medicalRecordRegistry = {
  records: (request: Request & RegistryFilters, signal: AbortSignal) => registry<RegistryRecord>(request, signal),
  exams: (request: Request & Pick<RegistryFilters, "date_from" | "date_to"> & { record_id: number }, signal: AbortSignal) =>
    registry<RegistryExam>(request, signal),
};
