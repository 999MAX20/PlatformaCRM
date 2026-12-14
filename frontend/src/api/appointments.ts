import { apiClient } from "./client";
import type { PaginatedResponse } from "./client";
import { createCrudApi } from "./crud";
import type { Appointment, AppointmentMessageSetting, AvailableSlot, CrmCardPayload, Id, Note } from "../types";
import type { BookingContacts } from "../types/crm";
import type { BookingPreparationDraft } from "./bookingPreparation";
import type { AllergyProbeInput } from "./medicalAllergyProbes";

export type AppointmentCreatePayload = Omit<
  Partial<Appointment>,
  "id" | "status" | "branch_name" | "branch_address" | "booked_price" | "booked_duration_minutes" | "is_archived" | "archive_reason" | "archived_at" | "archived_by" | "created_at" | "updated_at"
> & { expected_price?: string | null; expected_duration_minutes?: number; calendar_booking?: { room: Id; end_at: string };
  booking_contacts?: BookingContacts & { expected_updated_at?: string };
  second_assignment?: { doctor: Id; room: Id };
  require_patient_identity?: boolean;
  booking_tags?: Id[];
  booking_preparation?: BookingPreparationDraft;
  booking_allergy_probe?: AllergyProbeInput;
};

export type AppointmentUpdatePayload = Omit<
  Partial<Appointment>,
  "id" | "business" | "client" | "lead" | "service" | "resource" | "branch" | "branch_name" | "branch_address" | "booked_price" | "booked_duration_minutes" | "start_at" | "end_at" | "status" | "is_archived" | "archive_reason" | "archived_at" | "archived_by" | "created_at" | "updated_at"
>;

export type AppointmentReschedulePayload = {
  expected_updated_at?: string;
  expected_end_at?: string;
  use_service_duration?: boolean;
  duration_minutes?: number;
  room?: Id;
  branch?: Id;
  start_at: string;
  resource?: Id | null;
  reason?: string;
};

export type AppointmentStatusReasonPayload = {
  expected_updated_at?: string;
  reason: string;
};

export type AppointmentListParams = {
  branch?: Id | "";
  business?: Id;
  start_from?: string;
  start_to?: string;
  service?: Id | "";
  resource?: Id | "";
  status?: Appointment["status"] | "";
  client_ids?: Id[] | string;
  lead_ids?: Id[] | string;
  page?: number;
  page_size?: number;
};

export const appointmentsApi = {
  ...createCrudApi<Appointment, AppointmentCreatePayload, AppointmentUpdatePayload>("/api/appointments/"),
  calendarSummary: async (params: AppointmentListParams & { business: Id; start_from: string; start_to: string; include_statuses?: boolean }) => {
    const { data } = await apiClient.get<{
      start_from: string; start_to: string; timezone: string;
      days: { date: string; appointments: number; statuses?: Partial<Record<Appointment["status"] | "visit_in_progress", number>> }[]; total: number;
    }>("/api/appointments/calendar-summary/", { params });
    return data;
  },
  legacyLinks: async (params: { business: number; kind: "lead" | "deal"; object_id: number; page: number }) => {
    const { data } = await apiClient.get<PaginatedResponse<Appointment> & {
      source: { kind: "lead" | "deal"; id: number; client: number | null; card: CrmCardPayload };
    }>("/api/appointments/legacy-links/", { params });
    return data;
  },
  workspace: async (params: Record<string, string | number | undefined>) => {
    const { data } = await apiClient.get<PaginatedResponse<Appointment> & {
      summary: Record<"planned" | "completed" | "cancelled" | "no_show", number>;
    }>("/api/appointments/workspace/", { params });
    return data;
  },
  createRecord: async (payload: AppointmentCreatePayload, idempotencyKey: string) => {
    const action = payload.booking_preparation ? "create-record-with-preparation" : "create-record";
    const { data } = await apiClient.post<Appointment | { read_restricted: true }>(`/api/appointments/${action}/`, payload, {
      headers: { "Idempotency-Key": idempotencyKey },
    });
    return data;
  },
  list: async (params?: AppointmentListParams) => {
    const { data } = await apiClient.get<Appointment[] | { results: Appointment[] }>("/api/appointments/", { params });
    return Array.isArray(data) ? data : data.results;
  },
  confirm: async (id: Id, expected_updated_at?: string) => {
    const { data } = await apiClient.post<Appointment>(`/api/appointments/${id}/confirm/`, { expected_updated_at });
    return data;
  },
  cancel: async (id: Id, payload: AppointmentStatusReasonPayload) => {
    const { data } = await apiClient.post<Appointment>(`/api/appointments/${id}/cancel/`, payload);
    return data;
  },
  complete: async (id: Id, expected_updated_at?: string, reason?: string) => {
    const { data } = await apiClient.post<Appointment>(`/api/appointments/${id}/complete/`, { expected_updated_at, reason });
    return data;
  },
  noShow: async (id: Id, payload: AppointmentStatusReasonPayload) => {
    const { data } = await apiClient.post<Appointment>(`/api/appointments/${id}/no-show/`, payload);
    return data;
  },
  addNote: async ({ id, text }: { id: Id; text: string }) => {
    const { data } = await apiClient.post<Note>(`/api/appointments/${id}/add-note/`, { text });
    return data;
  },
  reschedule: async ({ id, payload }: { id: Id; payload: AppointmentReschedulePayload }) => {
    const { data } = await apiClient.post<Appointment>(`/api/appointments/${id}/reschedule/`, payload);
    return data;
  },
  availableSlots: async (params: {
    branch_id?: Id | "";
    business_id: Id;
    service_id?: Id | null;
    date: string;
    resource_id?: Id | "";
    exclude_appointment_id?: Id;
    duration_mode?: "preserve" | "service";
    duration_minutes?: number;
  }) => {
    const { data } = await apiClient.get<AvailableSlot[]>("/api/appointments/available-slots/", { params });
    return data;
  },
  dentalBookingCatalog: async (business: Id, signal?: AbortSignal) =>
    (await apiClient.get<DentalBookingOption[]>("/api/appointments/dental-booking-catalog/", { params: { business }, signal })).data,
  addDentalBookingOption: async (business: Id, kind: DentalBookingOption["kind"], label: string) =>
    (await apiClient.post<DentalBookingOption>("/api/appointments/dental-booking-catalog/", { business, kind, label })).data,
};

export type DentalBookingOption = { id: Id; kind: "source" | "reason" | "referrer" | "status"; label: string };

export const appointmentMessageSettingsApi = {
  ...createCrudApi<AppointmentMessageSetting>("/api/appointment-message-settings/"),
  listWithAccess: async (business: Id) => {
    const { data } = await apiClient.get<{ results: AppointmentMessageSetting[]; can_edit: boolean }>(
      "/api/appointment-message-settings/", { params: { business, include_access: 1 } },
    );
    return data;
  },
};
