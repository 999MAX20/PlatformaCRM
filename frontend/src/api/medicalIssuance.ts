import axios from "axios";
import { apiClient } from "./client";

export type IssuanceScope = { business_id: number; patient_id: number; branch_id: number };
export type DocumentGrant = { id: number; state: "pending" | "active" | "revoked" | "expired"; revision: number;
  encounter_id: number; representative_id: number | null; activated_at: string | null; expires_at: string | null;
  created_at: string; version_ids: number[]; notification_status: string };
export type IssuanceWorkspace = { patient_id: number; business_slug: string; synthetic: boolean;
  encounters: Array<{ id: number; started_at: string }>; next_before_id: number | null;
  next_before_version_id: number | null; next_before_grant_id: number | null;
  versions: Array<{ id: number; revision: number; title: string; finalized: boolean }>;
  representatives: Array<{ id: number; name: string }>; grants: DocumentGrant[] };
export type GrantCreate = IssuanceScope & { encounter_id: number; version_ids: number[]; personally_verified: boolean;
  verification_reason: string; representative_id?: number; replaces_id?: number };
export type GrantResult = { grant: DocumentGrant; code?: string | null; replayed: boolean };
const grants = "/api/medical/document-grants/";
export const medicalIssuanceApi = {
  byClient: async (params: { business_id: number; branch_id: number; client_id: number }, signal?: AbortSignal) =>
    (await apiClient.get<IssuanceWorkspace>(`${grants}by-client/`, { params, signal })).data,
  workspace: async (params: IssuanceScope & { encounter_id?: number; before_id?: number; before_version_id?: number; before_grant_id?: number }, signal?: AbortSignal) =>
    (await apiClient.get<IssuanceWorkspace>(grants, { params, signal })).data,
  create: async (payload: GrantCreate, key: string, signal?: AbortSignal) =>
    (await apiClient.post<GrantResult>(grants, payload, { headers: { "Idempotency-Key": key }, signal })).data,
  transition: async (id: number, payload: IssuanceScope & { expected_revision: number; action: "activate" | "revoke"; reason: string }, key: string, signal?: AbortSignal) =>
    (await apiClient.post<GrantResult>(`${grants}${id}/transition/`, payload, { headers: { "Idempotency-Key": key }, signal })).data,
};

export type PortalDocuments = { expires_at: string; session_expires_at: string; synthetic: boolean;
  documents: Array<{ id: string; title: string; revision: number; has_correction: boolean }> };
const baseURL = import.meta.env.VITE_API_URL || "";
const publicClient = axios.create({ baseURL, withCredentials: true, timeout: 20_000 });
const portalPath = (slug: string) => `/api/medical/portal/${encodeURIComponent(slug)}/`;
async function csrf(signal?: AbortSignal) {
  const { data } = await publicClient.get<{ csrf_token: string }>("/api/auth/csrf/", { signal });
  if (!data.csrf_token) throw new Error("Missing CSRF token");
  return { signal, headers: { "X-CSRFToken": data.csrf_token } };
}
export type PatientSigningStatus = {
  clinic: string;
  requested: boolean;
  server_time: string;
  code_expires_at: string | null;
  retry_at: string | null;
  sends_left: number;
  title: string;
  revision: number;
  iin_masked: string;
  reviewed: boolean;
  signed_at: string | null;
  expires_at: string;
};
export type PatientEgovStatus = {
  server_time: string;
  title: string;
  clinic: string;
  revision: number;
  reviewed: boolean;
  signed_at: string | null;
  expires_at: string;
  state: "invited" | "starting" | "pending" | "cancelling" | "signed" | "cancelled" | "expired" | "rejected";
  launch_url: string | null;
};
export const patientEgovApi = {
  command: async (action: "status" | "start", token: string, iin: string, signal: AbortSignal) =>
    (await publicClient.post<PatientEgovStatus>(`/api/medical/patient-egov/${action}/`, { token, iin },
      { ...await csrf(signal), timeout: 60_000 })).data,
  pdf: async (token: string, iin: string, signal: AbortSignal) =>
    (await publicClient.post<Blob>("/api/medical/patient-egov/preview/", { token, iin },
      { ...await csrf(signal), responseType: "blob" })).data,
};
export const patientSmsApi = {
  status: async (token: string, iin: string, signal?: AbortSignal) =>
    (await publicClient.post<PatientSigningStatus>("/api/medical/patient-signing/status/", { token, iin }, await csrf(signal))).data,
  requestCode: async (token: string, iin: string, signal?: AbortSignal) =>
    publicClient.post("/api/medical/patient-signing/request-code/", { token, iin }, await csrf(signal)),
  pdf: async (action: "preview" | "download", token: string, iin: string, signal?: AbortSignal) =>
    (await publicClient.post<Blob>(`/api/medical/patient-signing/${action}/`, { token, iin },
      { ...await csrf(signal), responseType: "blob" })).data,
  confirm: async (token: string, iin: string, code: string, signal?: AbortSignal) =>
    (await publicClient.post<PatientSigningStatus>("/api/medical/patient-signing/confirm/", { token, iin, code },
      await csrf(signal))).data,
};
export const medicalPortalApi = {
  login: async (slug: string, code: string, signal?: AbortSignal) =>
    publicClient.post(portalPath(slug), { code }, await csrf(signal)),
  documents: async (slug: string, signal?: AbortSignal) =>
    (await publicClient.get<PortalDocuments>(portalPath(slug), { signal })).data,
  archive: async (slug: string, signal?: AbortSignal) =>
    (await publicClient.get<Blob>(`${portalPath(slug)}archive/`, { signal, responseType: "blob" })).data,
  logout: async (slug: string, signal?: AbortSignal) => publicClient.delete(portalPath(slug), await csrf(signal)),
  fileUrl: (slug: string, id: string, download = false) => `${baseURL}${portalPath(slug)}files/${encodeURIComponent(id)}/${download ? "?download=1" : ""}`,
};
