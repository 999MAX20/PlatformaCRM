import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, type ComponentProps } from "react";
import { appointmentsApi, type AppointmentCreatePayload } from "../../../api/appointments";
import type { BookingPreparationDraft } from "../../../api/bookingPreparation";
import { branchesApi } from "../../../api/branches";
import { resourcesApi } from "../../../api/resources";
import { useActionFeedback } from "../../../components/actions/useActionFeedback";
import { AppointmentForm, type BookingSaveMode } from "../../../components/forms/AppointmentForm";
import { ErrorState, LoadingState } from "../../../components/ui/StateViews";
import { refreshAppointmentQueries } from "../../../lib/appointmentCache";
import { todayInTimeZone } from "../../../lib/format";
import { useI18n } from "../../../lib/i18n";
import type { Appointment, Business, Client } from "../../../types";
import { taskDateISO } from "../../tasks/workspaceUtils";
import { shiftDateValue } from "../calendarUtils";
import { getClinicRoomAlternatives, type ClinicGridSelection } from "./CalendarDayGrid";
import { calendarQuarter } from "./calendarDayLayout";
import type { CalendarSelection } from "./useCalendarSlotSelection";

function localSlot(date: string, minute: number, timeZone: string) {
  const hours = String(Math.floor(minute / 60)).padStart(2, "0");
  const minutes = String(minute % 60).padStart(2, "0");
  return taskDateISO(`${date}T${hours}:${minutes}`, timeZone) || "";
}

function calendarTimeOption(date: string, range: CalendarSelection, timeZone: string) {
  return {
    start: localSlot(date, range.start, timeZone),
    end: localSlot(date, range.end, timeZone),
    endChoices: Array.from({ length: (range.lastEnd - range.start) / calendarQuarter },
      (_, offset) => localSlot(date, range.start + (offset + 1) * calendarQuarter, timeZone)),
  };
}

export function useDentalBookingResources(businessId: number, userId?: number, enabled = true) {
  return useQuery({
    queryKey: ["resources", "dental-calendar", businessId, userId],
    queryFn: async () => (await resourcesApi.options()).filter(resource => resource.business === businessId),
    enabled,
  });
}

export type CalendarBookingDraft = { slot: ClinicGridSelection; date: string } | {
  prefill: Omit<NonNullable<ComponentProps<typeof AppointmentForm>["prefill"]>, "calendar">;
  client?: Client;
  fixedClient?: boolean;
};

export function CalendarBookingForm({ draft, business, userId, bookingFooter, preparation, onSaved, onReadRestricted, onCancel, onDirtyChange, onSavePending, onPatientPending, onBookingPreview, childRequest, bookingAssistant, onBookingAssistantChange, bookingSecond }: {
  draft: CalendarBookingDraft;
  business: Business;
  userId?: number;
  bookingFooter: NonNullable<ComponentProps<typeof AppointmentForm>["bookingFooter"]>;
  preparation?: BookingPreparationDraft;
  onBookingPreview: ComponentProps<typeof AppointmentForm>["onBookingPreview"];
  childRequest: number;
  bookingAssistant: string;
  onBookingAssistantChange: (value: string) => void;
  bookingSecond: NonNullable<ComponentProps<typeof AppointmentForm>["bookingSecond"]>;
  onSaved: (appointment: Appointment, mode: BookingSaveMode) => void;
  onReadRestricted: () => void;
  onCancel: () => void;
  onDirtyChange: (dirty: boolean) => void;
  onSavePending: (pending: boolean) => void;
  onPatientPending: (pending: boolean) => void;
}) {
  const cache = useQueryClient();
  const { notifySuccess } = useActionFeedback();
  const { t } = useI18n();
  const request = useRef<{ payload: string; key: string } | null>(null);
  const resources = useDentalBookingResources(business.id, userId);

  async function save(payload: AppointmentCreatePayload, mode: BookingSaveMode = "save") {
    const command = { ...payload, ...(preparation ? { booking_preparation: preparation } : {}) };
    const fingerprint = JSON.stringify(command);
    if (request.current?.payload !== fingerprint) request.current = { payload: fingerprint, key: crypto.randomUUID() };
    onSavePending(true);
    try {
      const result = await appointmentsApi.createRecord(command, request.current.key);
      if (payload.booking_contacts) void cache.invalidateQueries({ queryKey: ["clients"] });
      if (payload.booking_tags?.length) {
        void cache.invalidateQueries({ queryKey: ["tagged-objects"] });
        void cache.invalidateQueries({ queryKey: ["crm-card", "client", payload.client] });
      }
      notifySuccess(t("common.saved"));
      if ("read_restricted" in result) {
        void refreshAppointmentQueries(cache);
        onReadRestricted();
      } else {
        void refreshAppointmentQueries(cache, result);
        onSaved(result, mode);
      }
    } finally {
      onSavePending(false);
    }
  }

  async function loadAlternatives(slot: ClinicGridSelection, date: string, start: string, duration: number) {
    const [catalog, appointments] = await Promise.all([
      branchesApi.catalog(slot.branch),
      appointmentsApi.listAll({ business: business.id, start_from: date, start_to: shiftDateValue(date, 1) }),
    ]);
    return getClinicRoomAlternatives(slot, catalog, appointments, date, todayInTimeZone(business.timezone), business.timezone, start, duration)
      .map(range => calendarTimeOption(date, range, business.timezone));
  }

  if (resources.isPending) return <LoadingState />;
  if (resources.error) return <ErrorState error={resources.error}
    onReadRetry={() => resources.refetch({ cancelRefetch: false })} retrying={resources.isFetching} />;

  const slotDraft = "slot" in draft;
  let prefill: ComponentProps<typeof AppointmentForm>["prefill"];
  if (slotDraft) {
    const { slot, date } = draft;
    const { start, end, endChoices } = calendarTimeOption(date, slot, business.timezone);
    prefill = { resource: slot.resource, branch: slot.branch, date, slot: start,
      calendar: { room: slot.room, roomName: slot.roomName, end, endChoices,
        loadAlternatives: (start, duration) => loadAlternatives(slot, date, start, duration) } };
  } else prefill = draft.prefill;

  return <AppointmentForm compactCreate inlinePatientCreate recordFirst bookingActions bookingLayout bookingFooter={bookingFooter}
    useBranchServices={slotDraft} fixedBranch={slotDraft}
    fixedClient={!slotDraft && draft.fixedClient} businessId={business.id} currency={business.currency} timeZone={business.timezone}
    clients={!slotDraft && draft.client ? [draft.client] : []} services={[]} resources={resources.data || []} leads={[]}
    prefill={prefill}
    onSubmit={save} onDirtyChange={onDirtyChange} onPatientPending={onPatientPending} onCancel={onCancel}
    onBookingPreview={onBookingPreview} childRequest={childRequest} requirePatientIdentity
    bookingAssistant={bookingAssistant} onBookingAssistantChange={onBookingAssistantChange} bookingSecond={bookingSecond} />;
}
