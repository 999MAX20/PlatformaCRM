import type { Id } from "../types";
import { apiClient } from "./client";

export type ProbeSource = "report" | "patient" | "clinic";
export type ProbeResult = "positive" | "negative" | "inconclusive";
export type AllergyProbeInput = {
  expected_revision: number;
  tested_on: string;
  source: ProbeSource;
  results: { substance: string; result: ProbeResult }[];
  notes: string;
};
export type ProbeEntry = Omit<AllergyProbeInput, "expected_revision"> & {
  revision: number; created_at: string; author: string;
};
type ProbeScope = { business_id: Id; branch_id: Id; client_id: Id; appointment_id?: Id };
type ProbeHistory = {
  revision: number; can_add: boolean; entries: ProbeEntry[]; next_before: number | null;
  profile_required?: false;
} | { profile_required: true; can_add: false; next_before?: never };

const endpoint = "/api/medical/patients/allergy-probes/";
export const medicalAllergyProbes = {
  async history(scope: ProbeScope, before: number | null, signal: AbortSignal) {
    const response = await apiClient.get<ProbeHistory>(endpoint, {
      params: { ...scope, before_revision: before ?? undefined }, signal,
    });
    return response.data;
  },
  async add(scope: ProbeScope & { appointment_id: Id }, probe: AllergyProbeInput, key: string) {
    const response = await apiClient.post<{ revision: number }>(endpoint, { ...scope, probe }, {
      headers: { "Idempotency-Key": key },
    });
    return response.data;
  },
};
