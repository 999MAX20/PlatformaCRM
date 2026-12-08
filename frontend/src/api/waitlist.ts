import { apiClient } from "./client";

export type WaitlistEntry = {
  id: number; client: string; branch: string; service: string; resource: string | null;
  from_date: string; to_date: string; from_time: string | null; to_time: string | null;
  state: "waiting" | "offered" | "accepted" | "booked" | "moved" | "closed"; appointment_id: number | null;
};
export type WaitlistInput = {
  business_id: number; branch: number; client: number; service: number; resource: number | null;
  from_date: string; to_date: string; from_time: string | null; to_time: string | null;
};
export type ConsentChannel = "phone" | "message" | "in_person";
type WaitlistSource = { id: number; start_at: string; updated_at: string };
export type WaitlistCandidate = { id: number; client: string; end_at: string; source: WaitlistSource | null };
export type WaitlistOffer = {
  id: number; entry_id: number; client: string; state: "offered" | "accepted";
  start_at: string; end_at: string; consent_channel: ConsentChannel | "";
  source: WaitlistSource | null;
};
export type WaitlistOpening = {
  id: number; branch: string; resource: string; service: string;
  start_at: string; end_at: string; available: boolean;
  candidates: WaitlistCandidate[]; offer: WaitlistOffer | null;
};

const root = "/api/appointment-waitlist/";
export const waitlistApi = {
  async list(businessId: number, before?: number) {
    return (await apiClient.get<{ items: WaitlistEntry[]; next_before: number | null }>(root, { params: { business_id: businessId, before } })).data;
  },
  async openings(businessId: number, day: string) {
    return (await apiClient.get<{ items: WaitlistOpening[] }>(`${root}openings/`, { params: { business_id: businessId, day } })).data.items;
  },
  async add(values: WaitlistInput) { return (await apiClient.post<WaitlistEntry>(root, values)).data; },
  async propose(businessId: number, slotId: number, candidate: WaitlistCandidate) {
    return (await apiClient.post<WaitlistOffer>(`${root}propose/`, { business_id: businessId, slot_id: slotId, entry_id: candidate.id,
      source_appointment_id: candidate.source?.id ?? null, source_updated_at: candidate.source?.updated_at ?? null })).data;
  },
  async consent(businessId: number, id: number, channel: ConsentChannel) {
    return (await apiClient.post<WaitlistOffer>(`${root}${id}/consent/`, { business_id: businessId, channel, patient_agreed: true })).data;
  },
  async book(businessId: number, id: number) {
    return (await apiClient.post<{ appointment_id: number }>(`${root}${id}/book/`, { business_id: businessId })).data;
  },
  async closeOffer(businessId: number, id: number) { await apiClient.post(`${root}${id}/close-offer/`, { business_id: businessId }); },
  async closeEntry(businessId: number, id: number) { await apiClient.post(`${root}${id}/close-entry/`, { business_id: businessId }); },
};
