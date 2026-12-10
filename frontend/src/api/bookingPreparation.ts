import { apiClient } from "./client";
import type { PaymentMethod } from "./payments";
import type { StockKitIdentity, StockMaterial } from "./stock";

type Prepared = { token: string; can_discard: boolean };
export type BookingTemplateOption = { version_id: number; title: string; revision: number };

export type BookingPreparationDraft = {
  payment?: { amount: string | null; method: PaymentMethod; note: string };
  materials?: { branch: number; kit_version?: number; lines: { material: number; quantity: string | null }[] };
  template?: number;
};

export type BookingPreparation = {
  payment?: Prepared & { amount: string; method: PaymentMethod; note: string };
  materials?: Prepared & { available: boolean; items: { material: StockMaterial; quantity: string }[]; kit?: StockKitIdentity };
  template?: Prepared & ({ available: true; version_id: number; title: string } | { available: false });
};

const path = (id: number) => `/api/appointments/${id}/booking-preparation/`;

export const bookingPreparationApi = {
  access: async (business: number, signal?: AbortSignal) =>
    (await apiClient.get<{ enabled: boolean }>("/api/appointments/booking-preparation-access/", { params: { business }, signal })).data,
  templates: async (business: number, branch: number, before_id?: number, signal?: AbortSignal) =>
    (await apiClient.get<{ results: BookingTemplateOption[]; next_before_id: number | null }>(
      "/api/appointments/booking-preparation-templates/", { params: { business, branch, before_id }, signal })).data,
  get: async (id: number, business: number, signal?: AbortSignal) =>
    (await apiClient.get<BookingPreparation>(path(id), { params: { business }, signal })).data,
  discard: async (id: number, token: string) => { await apiClient.post(path(id) + "discard/", { token }); },
};
