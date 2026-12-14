import { CalendarClock, RefreshCw, UserPlus } from "lucide-react";
import { useCrmConfirm } from "../actions/useCrmConfirm";
import { zodResolver } from "@hookform/resolvers/zod";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, type Ref, useImperativeHandle, useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useForm } from "react-hook-form";
import { Link } from "react-router";
import { z } from "zod";
import { usePatientRoute } from "../../features/medical/PatientWorkspaceScope";

import { clientsApi } from "../../api/clients";
import { taggedObjectsApi, tagsApi } from "../../api/activities";
import { normalizeAppError } from "../../api/appError";
import { medicalPatientsApi } from "../../api/medicalPatients";
import type { AllergyProbeInput } from "../../api/medicalAllergyProbes";
import { BookingAllergyProbes } from "./BookingAllergyProbes";
import { appointmentsApi, type AppointmentCreatePayload } from "../../api/appointments";
import { teamApi } from "../../api/team";
import { useAuth } from "../../features/auth/AuthProvider";
import { hasPermission } from "../../lib/permissions";
import { useUnsavedEntryWarning } from "../../features/auth/useUnsavedEntryWarning";
import { PatientRegistrationForm, type BookingRegistrationHandle } from "../../features/medical/PatientRegistrationForm";
import { BookingPatientLookup, BookingSchedulingOptions } from "./DentalBookingDetails";
import { BookingCatalogPicker } from "./BookingCatalogPicker";
import { bookingFieldPair, bookingRecordGrid, bookingScheduleArea, bookingScheduleRow } from "./bookingRecordLayout";
import { VisitDetails, VisitHead, VisitLinks, VisitLockedSelect, VisitNotesToggle, VisitPatient, VisitRecordNumber } from "./BookingVisit";
import { BookingLinksFields, BookingPatientStatus } from "./BookingProfileFields";
import { BookingContactsEditor, BookingReminderEditor, BookingSecondAssignment, bookingPhoneKey, bookingPhoneOptions, emptySecondAssignment, type ReminderDraft, type SecondDraft } from "./BookingVisitExtras";
import { isMinorOnVisit, reminderBeforeVisit } from "./bookingDateRules";
import { taskDateInput, taskDateISO } from "../../features/tasks/workspaceUtils";
import { NewBookingSlotDialog } from "./NewBookingSlotDialog";
import { startSlotDraft, type CalendarTimeOption, type CheckedBookingSlot, type LoadBookingSlots, type NewBookingSlotDraft } from "./newBookingSlotDraft";
import { ClientForm, type ClientFormHandle } from "./ClientForm";
import { DateRangePicker } from "../ui/DateRangePicker";
import { Modal } from "../ui/Modal";
import { ClientPicker } from "./ClientPicker";
import { scheduleExceptionsApi, workingHoursApi } from "../../api/workingHours";
import { dateInTimeZone, formatMoney, hourInTimeZone, todayInTimeZone } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import { BookingSecondary } from "./BookingControls";
import { useActionConfirm } from "../actions/ActionConfirmProvider";
import { useBranchBooking } from "../../hooks/useBranchBooking";
import type { Appointment, BookingProfile, Client, Id, Lead, Resource, Service, WorkingHours } from "../../types";
import type { BookingContacts } from "../../types/crm";
import { useActionFeedback } from "../actions/useActionFeedback";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { Select } from "../ui/Select";
import { ErrorState, LoadingState } from "../ui/StateViews";
import { StatusNotice } from "../ui/StatusNotice";
import { Textarea } from "../ui/Textarea";

function createSchema(t: (key: string) => string, registerPatient = false, withoutService = false) {
  return z.object({
    client: z.coerce.number<string | number>().min(registerPatient ? 0 : 1, t("appointment.selectClient")),
    service: z.coerce.number<string | number>().min(withoutService ? 0 : 1, t("appointment.selectService")),
    resource: z.coerce.number<string | number>().min(1, t("appointment.selectSpecialist")),
    lead: z.coerce.number<string | number>().optional(),
    responsible_user: z.coerce.number<string | number>().optional(),
    date: z.string().min(1, t("appointment.dateRequired")),
    slot: z.string().optional(),
    source: z.string(),
    notes: z.string().optional(),
  });
}

export type BookingSlotEditor = { select: (doctor?: number) => void };
export type BookingPreview = {
  date: string; start: string; end: string; branch: string; room: string; doctor: string;
  branchId?: number; patientId?: number; service?: { id?: number; title: string; price: string }; patient?: string; phone?: string; child: boolean;
  birth?: string; maskedIin?: string; incompleteIin?: boolean; representative?: string; relationship?: string;
  contactDraft?: BookingContacts;
  assistants?: Array<{ id: number; name: string }>;
  canChooseSlot?: boolean; doctorId?: number;
  doctors?: { id: number; name: string }[];
  secondDoctors?: Resource[];
  secondRooms?: { id: number; name: string }[];
};

function BookingPreviewReporter({ value, onChange }: { value: BookingPreview; onChange: (value: BookingPreview) => void }) {
  const previous = useRef("");
  useEffect(() => {
    const fingerprint = JSON.stringify(value);
    if (previous.current === fingerprint) return;
    previous.current = fingerprint;
    onChange(value);
  }, [value, onChange]);
  return null;
}

type InputValues = z.input<ReturnType<typeof createSchema>>;
type Values = z.output<ReturnType<typeof createSchema>>;
type CalendarPrefill = { room: number; roomName: string; end: string; endChoices: string[];
  loadAlternatives?: (start: string, duration: number) => Promise<CalendarTimeOption[]> };

function SetupNotice({
  title,
  description,
  to,
  action,
}: {
  title: string;
  description: string;
  to: string;
  action: string;
}) {
  const patientPath = usePatientRoute();
  return (
    <StatusNotice
      tone="warning"
      title={title}
      description={description}
      action={(
        <Link className="platforma-focus-ring inline-flex rounded-control px-2 py-1 font-semibold text-platforma-warning underline-offset-4 hover:underline" to={patientPath(to)}>
          {action}
        </Link>
      )}
    />
  );
}

function timeToMinutes(value: string) {
  const [hours, minutes] = value.split(":").map(Number);
  return hours * 60 + minutes;
}

function getSelectedWorkingHours(rows: WorkingHours[], weekday: number, resourceId: Id | null) {
  const resourceHours = resourceId ? rows.find((row) => row.resource === resourceId && row.weekday === weekday) : null;
  return resourceHours || rows.find((row) => !row.resource && row.weekday === weekday) || null;
}

function getNoSlotsReasonKey(hours: WorkingHours | null, durationMinutes: number) {
  if (!hours) return "appointment.noSlotsReasonMissingHours";
  if (hours.is_day_off) return "appointment.noSlotsReasonDayOff";
  if (timeToMinutes(hours.end_time) - timeToMinutes(hours.start_time) < durationMinutes) return "appointment.noSlotsReasonTooShort";
  return "appointment.noSlotsReasonBusy";
}

export type BookingSaveMode = "save" | "save-close";
type BookingPatientMode = "new" | "existing" | "child";

type BookingSeed = Partial<Pick<Client, "full_name" | "phone">>;

function bookingSearchSeed(value: string): BookingSeed {
  const query = value.normalize("NFC").trim().replace(/[ \u00a0]+/g, " ");
  // Bare digits also identify cards and IINs in ClientPicker.
  if (!query || query.length > 255 || /^\d+$/.test(query)) return {};
  if (/^(?:\+?7|8)[ -]?(?:\(\d{3}\)|\d{3})[ -]?\d{3}[ -]?\d{2}[ -]?\d{2}$/.test(query)) {
    return { phone: "+" + bookingPhoneKey(query) };
  }
  const words = query.split(" ");
  const oneScript = /^[\p{Script=Cyrillic} '’-]+$/u.test(query) || /^[\p{Script=Latin} '’-]+$/u.test(query);
  if (oneScript && words.length >= 2 && words.length <= 4 && words.every(word => /^\p{L}{2,}(?:[-'’]\p{L}{2,})*$/u.test(word))) {
    return { full_name: query };
  }
  return {};
}

export function AppointmentForm({
  businessId,
  clients,
  services,
  resources,
  leads,
  initial,
  prefill,
  onSubmit,
  recordFirst = false,
  fixedContext = false,
  fixedClient = false,
  fixedBranch = false,
  useBranchServices = false,
  hideNotes = false,
  onDirtyChange,
  compactCreate = false,
  surface = "card",
  inlinePatientCreate = false,
  bookingActions = false,
  bookingLayout = false,
  bookingFooter,
  loadBookingSlots,
  onBookingPreview,
  requirePatientIdentity = false,
  bookingAssistant = "",
  onBookingAssistantChange,
  bookingSecond,
  childRequest = 0,
  onPatientPending,
  onCancel,
  currency = "KZT",
  timeZone = "UTC",
}: {
  businessId: Id;
  clients: Client[];
  services: Service[];
  resources: Resource[];
  leads: Lead[];
  initial?: Appointment;
  recordFirst?: boolean;
  compactCreate?: boolean;
  surface?: "card" | "dialog";
  inlinePatientCreate?: boolean;
  bookingActions?: boolean;
  bookingLayout?: boolean;
  loadBookingSlots?: LoadBookingSlots;
  bookingFooter?: { slotEditor?: Ref<BookingSlotEditor>; target: HTMLElement | null; related?: ReactNode; openCard?: () => void; revealForm: () => void; hasPreparation: boolean; onlyMaterials?: boolean; resetPreparation: () => void };
  onBookingPreview?: (preview: BookingPreview) => void;
  requirePatientIdentity?: boolean;
  bookingAssistant?: string;
  onBookingAssistantChange?: (value: string) => void;
  bookingSecond?: { value: SecondDraft; onChange: (value: SecondDraft) => void };
  childRequest?: number;
  onPatientPending?: (pending: boolean) => void;
  onCancel?: () => void;
  fixedContext?: boolean;
  fixedClient?: boolean;
  fixedBranch?: boolean;
  useBranchServices?: boolean;
  hideNotes?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
  currency?: string;
  prefill?: {
    responsible_user?: Id;
    source_conversation?: Id | null;
    branch?: Id | null;
    client?: Id | null;
    service?: Id | null;
    resource?: Id | null;
    lead?: Id | null;
    date?: string;
    slot?: string;
    hour?: number;
    calendar?: CalendarPrefill;
    source?: Appointment["source"];
  };
  onSubmit: (payload: AppointmentCreatePayload, mode?: BookingSaveMode) => Promise<unknown>;
  timeZone?: string;
}) {
  const confirmCrm = useCrmConfirm();
  const formId = useId();
  const { t, language } = useI18n();
  const confirm = useActionConfirm();
  const { user } = useAuth();
  const [creatingClient, setCreatingClient] = useState(false);
  const lockedClient = Boolean(fixedClient || prefill?.source_conversation || fixedContext);
  const [patientMode, setPatientMode] = useState<BookingPatientMode>(bookingLayout || prefill?.client || lockedClient ||
    !hasPermission(user, businessId, "clients", "create") ? "existing" : "new");
  const [registrationRevision, setRegistrationRevision] = useState(0);
  const patientSearch = useRef<HTMLDivElement>(null);
  const [registrationSeed, setRegistrationSeed] = useState<BookingSeed>({});
  const [basicRegistration, setBasicRegistration] = useState<Partial<Client>>({});
  const [registrationPhone, setRegistrationPhone] = useState("");
  const onRegistrationPhone = useCallback((value: string) => setRegistrationPhone(value), []);
  const registrationControl = useRef<BookingRegistrationHandle>(null);
  const basicRegistrationControl = useRef<ClientFormHandle>(null);
  const basicRequest = useRef<{ payload: string; key: string } | null>(null);
  const registeredClient = useRef<number | undefined>(undefined);
  const bookingSubmitting = useRef(false);
  const [patientNotesTarget, setPatientNotesTarget] = useState<HTMLDivElement | null>(null);
  const [medicalPreview, setMedicalPreview] = useState<{ birth?: string; maskedIin?: string; incompleteIin?: boolean; representative?: string; relationship?: string }>({});
  const [basicName, setBasicName] = useState("");
  const appointmentFormRef = useRef<HTMLFormElement>(null);
  const [visitReason, setVisitReason] = useState("");
  const [visitType, setVisitType] = useState("");
  const [bookingSource, setBookingSource] = useState<string>();
  const [bookingLinks, setBookingLinks] = useState<BookingProfile>({});
  const [patientStatuses, setPatientStatuses] = useState<Record<number, string>>({});
  const [reasonError, setReasonError] = useState(false);
  const [showPatientNotes, setShowPatientNotes] = useState(false);
  const withoutService = bookingLayout && !initial;
  const [contactEdits, setContactEdits] = useState<Record<number, BookingContacts & { expected_updated_at?: string }>>({});
  const [tagEdits, setTagEdits] = useState<Record<number, number[]>>({});
  const second = bookingSecond?.value ?? emptySecondAssignment;
  const [reminder, setReminder] = useState<ReminderDraft>({
    enabled: false, leadHours: 2, phone: "", channel: "whatsapp", template: "reminder", send_at: "",
  });
  const [clientDraft, setClientDraft] = useState({ dirty: false, pending: false });
  const patientGuard = useRef({ dirty: false, pending: false });
  const registrationHeading = useRef<HTMLHeadingElement>(null);
  const registrationTrigger = useRef<HTMLButtonElement>(null);
  const branch = useBranchBooking(businessId, initial?.branch || prefill?.branch);
  const registrationBranch = branch.branches.find(item => String(item.id) === branch.branchId)?.id;
  const [probeDraft, setProbeDraft] = useState<AllergyProbeInput>();
  useEffect(() => {
    if (inlinePatientCreate && creatingClient) registrationHeading.current?.focus();
  }, [inlinePatientCreate, creatingClient]);
  const patientAccess = useQuery({
    queryKey: ["medical-patient-admin-access", businessId, registrationBranch, user?.id],
    queryFn: ({ signal }) => medicalPatientsApi.access({ business_id: businessId, branch_id: registrationBranch! }, signal),
    enabled: inlinePatientCreate && (creatingClient || (bookingLayout && !lockedClient)) && !!registrationBranch, retry: false,
    placeholderData: bookingLayout ? keepPreviousData : undefined,
  });
  const canRegisterPatient = patientAccess.data?.actions.create;
  const canWritePatientNotes = hasPermission(user, businessId, "clients", "edit_notes");
  const patientAccessDenied = ["permission", "not_found"].includes(normalizeAppError(patientAccess.error).category);
  useUnsavedEntryWarning(creatingClient && (clientDraft.dirty || clientDraft.pending));
  async function closeClientCreate() {
    if (clientDraft.pending || (clientDraft.dirty && !(await confirmCrm(t("medical.clinical.discard"))))) return;
    setCreatingClient(false);
    setClientDraft({ dirty: false, pending: false });
    if (inlinePatientCreate) requestAnimationFrame(() => registrationTrigger.current?.focus());
  }
  const canCreateClient = compactCreate && hasPermission(user, businessId, "clients", "create");
  const lastChildRequest = useRef(0);
  useEffect(() => {
    if (childRequest === lastChildRequest.current) return;
    lastChildRequest.current = childRequest;
    if (!lockedClient && canCreateClient) void choosePatient(0, "child");
  }, [canCreateClient, childRequest, lockedClient]);
  const registerPatient = bookingLayout && !lockedClient && patientMode !== "existing";
  const requireBookingIin = requirePatientIdentity && patientMode === "child";
  const basicBookingRegistration = (patientAccess.isPlaceholderData || (!!registrationBranch && patientAccess.isFetched)) &&
    !canRegisterPatient && (!patientAccess.error || patientAccessDenied);
  const allowRegistration = registerPatient && canCreateClient && !patientAccess.isPlaceholderData &&
    (!!canRegisterPatient || (basicBookingRegistration && !requireBookingIin));
  const members = useQuery({
    queryKey: ["team-members", "appointment", businessId, user?.id],
    queryFn: () => teamApi.allMembers(businessId),
    enabled: recordFirst && hasPermission(user, businessId, "team", "view"), retry: false,
  });
  const { getRecoverableMessage } = useActionFeedback();
  const [slotDraft, setSlotDraft] = useState<NewBookingSlotDraft | null>(null);
  const [appliedSlot, setAppliedSlot] = useState<CheckedBookingSlot>();
  const calendarDoctor = appliedSlot?.doctor ?? prefill?.resource;
  const calendar: CalendarPrefill | undefined = appliedSlot && registrationBranch && loadBookingSlots ? {
    ...appliedSlot,
    loadAlternatives: async (start, duration) => (await loadBookingSlots({
      branch: registrationBranch, doctor: appliedSlot.doctor, room: appliedSlot.room, date: appliedSlot.date, duration,
      second: second.enabled ? { doctor: Number(second.doctor), room: Number(second.room) } : undefined,
    })).options.filter(row => row.start !== start),
  } : prefill?.calendar;
  const [calendarEnd, setCalendarEnd] = useState(calendar?.end || "");
  const [calendarTime, setCalendarTime] = useState<CalendarTimeOption>();
  const [calendarConflict, setCalendarConflict] = useState(false);
  const alternativeTimes = useMutation({
    mutationFn: ({ start, duration }: { start: string; duration: number }) => calendar!.loadAlternatives!(start, duration),
  });
  const doctorServices = calendar && branch.catalog?.assignments.find(item => item.resource === calendarDoctor)?.service_ids;
  const availableServices = useBranchServices && branch.enabled
    ? (branch.catalog?.offers || []).filter(offer => offer.is_active).map(offer => ({
      id: offer.service, name: offer.service_name, duration_minutes: offer.duration_minutes, price_from: offer.price_from,
    })) : services.filter(
    (service) => ((service.is_active && !service.is_archived) && (!branch.enabled || branch.catalog?.offers.some((offer) => offer.service === service.id))) || service.id === initial?.service,
  ).map((service) => {
    const offer = branch.catalog?.offers.find((item) => item.service === service.id);
    return offer ? { ...service, duration_minutes: offer.duration_minutes, price_from: offer.price_from } : service;
  });
  const selectableServices = calendar ? availableServices.filter(service => doctorServices?.includes(service.id)) : availableServices;
  const form = useForm<InputValues, unknown, Values>({
    resolver: zodResolver(createSchema(t, allowRegistration, withoutService)),
    defaultValues: {
      client: initial?.client || prefill?.client || (recordFirst ? 0 : clients[0]?.id) || 0,
      service: withoutService ? 0 : initial?.service || prefill?.service || selectableServices[0]?.id || 0,
      resource: initial?.resource || prefill?.resource || undefined,
      lead: initial?.lead || prefill?.lead || undefined,
      responsible_user: initial?.responsible_user || prefill?.responsible_user || user?.id,
      date: initial?.start_at ? dateInTimeZone(initial.start_at, timeZone) : prefill?.date || todayInTimeZone(timeZone),
      slot: initial?.start_at || prefill?.slot || "",
      source: initial?.source || prefill?.source || "manual",
      notes: initial?.notes || "",
    },
  });
  const inputDirty = bookingLayout ? Object.keys(form.formState.dirtyFields).length > 0 : form.formState.isDirty;
  const isDirty = inputDirty || !!probeDraft || !!appliedSlot || Boolean(calendar && calendarEnd !== calendar.end) ||
    (inlinePatientCreate && clientDraft.dirty) || !!(visitReason.trim() || bookingSource || visitType || second.enabled ||
      Object.keys(bookingLinks).length || Object.keys(patientStatuses).length ||
      reminder.enabled || bookingAssistant || Object.keys(contactEdits).length || Object.values(tagEdits).some(ids => ids.length));
  const patientId = Number(form.watch("client")) || 0;
  const canAddTags = bookingLayout && canCreateClient && hasPermission(user, businessId, "clients", "update");
  const tagKey = patientMode === "existing" ? patientId : 0;
  const tagChoices = useQuery({
    queryKey: ["tags", "booking", businessId, user?.id],
    queryFn: () => tagsApi.listAll({ business: businessId }),
    enabled: canAddTags && (tagKey > 0 || patientMode !== "existing"), retry: false,
  });
  const existingTags = useQuery({
    queryKey: ["tagged-objects", "booking", businessId, user?.id, patientId],
    queryFn: () => taggedObjectsApi.listAll({ business: businessId, entity_type: "client", entity_id: patientId }),
    enabled: tagChoices.isSuccess && tagKey > 0, retry: false,
  });
  const addedTags = tagEdits[tagKey] || [];
  const patientContactQuery = useQuery({
    queryKey: ["clients", "picker-value", businessId, user?.id, String(patientId)],
    queryFn: () => clientsApi.get(patientId),
    enabled: bookingLayout && patientMode === "existing" && !!patientId && hasPermission(user, businessId, "clients", "view"),
    retry: false,
  });
  useEffect(() => { onDirtyChange?.(isDirty); }, [isDirty, onDirtyChange]);
  useEffect(() => { if (inlinePatientCreate) onPatientPending?.(clientDraft.pending); }, [inlinePatientCreate, clientDraft.pending, onPatientPending]);

  const serviceId = form.watch("service");
  const resourceId = form.watch("resource");
  const date = form.watch("date");
  const registrationBirth = allowRegistration && !basicBookingRegistration ? medicalPreview.birth : undefined;
  const childOnVisit = patientMode === "child" || isMinorOnVisit(registrationBirth, date);
  const calendarStart = calendar ? form.watch("slot") || "" : "";
  const skipSlotResetRef = useRef(true);
  const queryClient = useQueryClient();
  const [submitError, setSubmitError] = useState<string | null>(null);
  const canManageSchedule = hasPermission(user, businessId, "settings", "update");
  const canReadSchedule = hasPermission(user, businessId, "settings", "view");
  const dental = user?.capabilities?.[String(businessId)]?.business_type === "dentistry";
  const canOpenScheduleSettings = dental ? hasPermission(user, businessId, "clinic_schedule", "update") : canReadSchedule;
  const selectedService = selectableServices.find((service) => service.id === Number(serviceId));
  const hasClients = clients.length > 0;
  const hasServices = withoutService || selectableServices.length > 0;
  const businessStaff = resources.filter(resource => resource.is_active && !resource.retired_at && resource.resource_type === "staff");
  const activeResources = businessStaff.filter(resource => !branch.enabled || branch.catalog?.assignments.some(item =>
    item.resource === resource.id && (withoutService ? item.is_active : item.service_ids.includes(Number(serviceId)))));
  const hasResources = activeResources.length > 0;
  const locale = language === "en" ? "en-US" : language === "kk" ? "kk-KZ" : "ru-RU";
  const formatCalendarTime = (value: string) => new Date(value).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", timeZone });
  const selectedDate = new Date(`${date}T00:00:00`);
  const selectedDateLabel = selectedDate.toLocaleDateString(locale, { weekday: "long", day: "2-digit", month: "long" });
  const selectedWeekday = (selectedDate.getDay() + 6) % 7;
  const quickHoursMutation = useMutation({
    mutationFn: () => workingHoursApi.applyPreset({ business: businessId, preset: "daily_9_20", resource: resourceId ? Number(resourceId) : "" }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["working-hours"] });
      queryClient.invalidateQueries({ queryKey: ["available-slots"] });
      setSubmitError(null);
    },
    onError: (error) => setSubmitError(getRecoverableMessage(error)),
  });

  const slots = useQuery({
    queryKey: ["available-slots", businessId, serviceId, resourceId, date, branch.branchId],
    queryFn: () =>
      appointmentsApi.availableSlots({
        business_id: businessId,
        branch_id: branch.branchId ? Number(branch.branchId) : "",
        service_id: withoutService ? undefined : Number(serviceId),
        resource_id: resourceId ? Number(resourceId) : "",
        date,
      }),
    enabled: Boolean(!calendar && branch.ready && businessId && (withoutService || selectedService) && hasResources && resourceId && date && !initial),
  });
  const useFutureSlots = dental && recordFirst;
  const eligibleSlots = calendar ? undefined : useFutureSlots ? slots.data?.filter(slot => Date.parse(slot.start_at) > Date.now()) : slots.data;
  const noSlots = !initial && !slots.isLoading && eligibleSlots?.length === 0;
  const workingHours = useQuery({
    queryKey: ["working-hours"],
    queryFn: workingHoursApi.list,
    enabled: Boolean(noSlots && !branch.enabled && canReadSchedule),
  });
  const dateExceptions = useQuery({
    queryKey: ["schedule-exceptions", businessId, resourceId, date],
    queryFn: () => scheduleExceptionsApi.list({ business: businessId, resource: resourceId, date }),
    enabled: Boolean(noSlots && !branch.enabled && canReadSchedule && resourceId && date),
  });
  const exception = dateExceptions.data?.[0];
  const selectedHours = noSlots ? (exception ? { ...exception, weekday: selectedWeekday } : getSelectedWorkingHours(workingHours.data || [], selectedWeekday, resourceId ? Number(resourceId) : null)) : null;
  const noSlotsReasonKey = branch.enabled ? "branches.noSlots" : getNoSlotsReasonKey(selectedHours, selectedService?.duration_minutes || 30);

  useEffect(() => {
    if (initial || !branch.ready || !branch.enabled) return;
    if (withoutService) {
      if (!calendar && resourceId && !branch.catalog?.assignments.some(item => item.resource === Number(resourceId) && item.is_active)) form.setValue("resource", 0);
      return;
    }
    const eligible = calendar ? doctorServices?.includes(Number(serviceId))
      : branch.catalog?.offers.some((offer) => offer.service === Number(serviceId));
    if (!eligible) form.setValue("service", selectableServices[0]?.id || 0);
    if (!calendar && !branch.catalog?.assignments.some((item) => item.resource === Number(resourceId) && item.service_ids.includes(Number(serviceId)))) form.setValue("resource", 0);
  }, [branch.catalog, branch.ready, branch.enabled, serviceId, resourceId, form, initial, selectableServices[0]?.id, calendar, doctorServices, withoutService]);

  useEffect(() => {
    if (!initial && !calendar) {
      if (skipSlotResetRef.current) {
        skipSlotResetRef.current = false;
        return;
      }
      form.setValue("slot", "");
      setSubmitError(null);
    }
  }, [date, serviceId, resourceId, branch.branchId, initial, form, calendar]);

  useEffect(() => {
    if (initial || prefill?.hour == null || form.getValues("slot") || !eligibleSlots?.length) return;
    const matchingSlot = eligibleSlots.find((slot) => hourInTimeZone(slot.start_at, timeZone) === prefill.hour);
    if (matchingSlot) form.setValue("slot", matchingSlot.start_at, { shouldDirty: true, shouldValidate: true });
  }, [form, initial, prefill?.hour, eligibleSlots, timeZone]);

  const calendarBranch = calendar ? branch.branches.find(item => String(item.id) === String(prefill?.branch)) : undefined;
  const branchControl = branch.requiresSelection ? <Select label={t("branches.branch")} value={branch.branchId}
    disabled={!!initial || fixedBranch || form.formState.isSubmitting || clientDraft.pending}
    onChange={async event => {
      const next = event.target.value;
      if ((bookingFooter?.hasPreparation || probeDraft || bookingAssistant || second.enabled) && !(await confirm({ title: t("booking.branchPrompt"),
        confirmLabel: t("booking.clear"), cancelLabel: t("booking.stay"), focusCancel: true, tone: "brand" })).confirmed) return;
      if (bookingFooter?.hasPreparation) bookingFooter.resetPreparation();
      setProbeDraft(undefined);
      setAppliedSlot(undefined);
      setCalendarTime(undefined);
      setCalendarConflict(false);
      alternativeTimes.reset();
      branch.setBranchId(next);
      onBookingAssistantChange?.("");
      if (second.enabled) bookingSecond?.onChange(emptySecondAssignment);
    }} options={[{ value: "", label: t("branches.choose") }, ...branch.branches.map(item => ({ value: item.id, label: [item.name, item.address].filter(Boolean).join(" · ") }))]} /> : null;
  const serviceControl = <Select disabled={fixedContext} label={t("appointment.service")} error={form.formState.errors.service?.message} options={[{ value: 0, label: t("appointment.selectService") }, ...selectableServices.map(service => ({ value: service.id, label: `${service.name} · ${service.duration_minutes} ${t("appointment.minutes")}${recordFirst ? ` · ${formatMoney(service.price_from, currency)}` : ""}` }))]} {...form.register("service")} value={form.watch("service")} />;
  const anyConfiguredStaff = businessStaff.some(resource =>
    (!branch.enabled || branch.catalog?.assignments.some(item => item.resource === resource.id && item.service_ids.some(id => selectableServices.some(service => service.id === id)))));
  const needsSetup = !branch.ready || (!recordFirst && !hasClients) || !hasServices || !anyConfiguredStaff || (!!selectedService && !hasResources);
  const chosenSlot = String(form.watch("slot") || "");
  const chosenAvailability = eligibleSlots?.find(slot => slot.start_at === chosenSlot);
  const chosenRoom = calendar?.room ?? chosenAvailability?.room;
  const slotEnd = calendar ? calendarEnd : chosenAvailability?.end_at;
  const slotRooms = (branch.catalog?.physical_resources || []).filter(room => room.resource_type === "room" && room.is_active);
  const canChooseSlot = withoutService && !fixedContext && !!loadBookingSlots && !!registrationBranch && branch.ready &&
    !!slotRooms.length && hasResources && !form.formState.isSubmitting && !clientDraft.pending;
  const slotScope = JSON.stringify([formId, businessId, user?.id, registrationBranch, timeZone, registrationRevision, patientMode,
    date, chosenSlot, slotEnd, chosenRoom, resourceId, bookingAssistant, second]);
  useEffect(() => {
    if (slotDraft && (!canChooseSlot || slotDraft.scope !== slotScope)) setSlotDraft(null);
  }, [canChooseSlot, slotDraft, slotScope]);
  function chooseSlot(doctor?: number) {
    if (!canChooseSlot) return;
    setSlotDraft(startSlotDraft(slotScope, {
      date, from: taskDateInput(chosenSlot, timeZone).slice(11), to: taskDateInput(slotEnd, timeZone).slice(11),
      doctor: Number(resourceId || 0), room: chosenRoom || 0,
    }, doctor));
  }
  useImperativeHandle(bookingFooter?.slotEditor, () => ({ select: chooseSlot }));
  function applySlot(slot: CheckedBookingSlot) {
    if (!canChooseSlot || slotDraft?.scope !== slotScope) return;
    setSlotDraft(null);
    if (!calendarConflict && slot.doctor === Number(resourceId) && slot.room === chosenRoom &&
      Date.parse(slot.start) === Date.parse(chosenSlot) && Date.parse(slot.end) === Date.parse(slotEnd || "")) return;
    setAppliedSlot(slot);
    setCalendarTime(undefined);
    setCalendarEnd(slot.end);
    setCalendarConflict(false);
    alternativeTimes.reset();
    setSubmitError(null);
    form.clearErrors(["date", "resource", "slot"]);
    form.setValue("date", slot.date, { shouldDirty: true });
    form.setValue("resource", slot.doctor, { shouldDirty: true });
    form.setValue("slot", slot.start, { shouldDirty: true });
  }

  const responsibleControl = recordFirst ? <Select disabled={fixedContext} label={t("appointment.responsible")} value={form.watch("responsible_user")}
          options={[{ value: user?.id || "", label: user?.full_name || user?.email || t("appointment.responsible") },
            ...(members.data || []).filter(member => member.is_active && member.user.id !== user?.id)
              .map(member => ({ value: member.user.id, label: member.user.full_name || member.user.email }))]}
          {...form.register("responsible_user")} /> :
          <Select label={t("appointment.lead")} options={[{ value: "", label: t("appointment.noLead") }, ...leads.map((lead) => ({ value: lead.id, label: `${t("appointment.lead")} #${lead.id}` }))]} {...form.register("lead")} />;

  function selectCreatedClient(id: number) {
    form.setValue("client", id, { shouldValidate: true, shouldDirty: true });
    setCreatingClient(false);
    if (bookingLayout) {
      setContactEdits(current => {
        const { 0: draftContacts, ...rest } = current;
        return draftContacts ? { ...rest, [id]: draftContacts } : current;
      });
      setTagEdits(current => {
        const { 0: draftTags, ...rest } = current;
        return draftTags?.length ? { ...rest, [id]: draftTags } : current;
      });
      setPatientMode("existing");
      setRegistrationRevision(value => value + 1);
      setRegistrationSeed({});
      setBasicRegistration({});
    }
    setClientDraft({ dirty: false, pending: false });
    void queryClient.invalidateQueries({ queryKey: ["clients"] });
    if (inlinePatientCreate) requestAnimationFrame(() => registrationTrigger.current?.focus());
  }
  const clientForm = creatingClient && canCreateClient ? <ClientForm compactCreate businessId={businessId} onCancel={closeClientCreate} onStateChange={setClientDraft}
    existingClientActionLabel={t("common.select")} onOpenClient={id => selectCreatedClient(Number(id))}
    onSubmit={async payload => selectCreatedClient(Number((await clientsApi.create(payload)).id))} /> : null;
  const inlineRegistration = !!clientForm && inlinePatientCreate;
  const contactPatient = !patientContactQuery.error && patientContactQuery.data?.business === businessId && patientContactQuery.data.id === patientId && !patientContactQuery.data.is_archived
    ? patientContactQuery.data : undefined;
  const invalidCard = bookingLayout && !registerPatient && Boolean(patientId) && !contactPatient;
  const saveDisabled = !initial && (invalidCard || calendarConflict || !branch.ready || (!recordFirst && !hasClients) ||
    !hasServices || !hasResources || slots.isLoading || eligibleSlots?.length === 0 ||
    (registerPatient && !allowRegistration));
  const submission = form.formState.isSubmitting;
  useEffect(() => {
    if (!withoutService) return;
    const frame = requestAnimationFrame(() => {
      const container = appointmentFormRef.current;
      if (!container || !container.getClientRects().length) return;
      // A menu opened before the next paint owns focus until the user closes it.
      if (container.closest(".booking-dialog")?.querySelector('.bk-disclosure > [aria-expanded="true"]')) return;
      const selector = patientMode !== "existing" ? '[data-booking-field="name"]'
        : patientId ? '[data-booking-field="reason"] [role="combobox"]' : ".bk-lookup input";
      const target = container.querySelector<HTMLElement>(selector);
      if (!target?.getClientRects().length || target.matches(":disabled")) return;
      target.focus({ preventScroll: true });
      if (target.matches(":focus-visible")) target.scrollIntoView({ block: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [withoutService, patientId, patientMode]);
  useEffect(() => {
    // The portal submit button is disabled until validation settles. Focus the visible
    // picker only after the booking tab is back and the trigger is enabled again.
    if (!bookingLayout || submission || !reasonError) return;
    const frame = requestAnimationFrame(() => {
      appointmentFormRef.current?.querySelector<HTMLElement>('[role="combobox"][aria-invalid="true"]')?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [bookingLayout, reasonError, submission]);
  if (!initial && needsSetup && !bookingLayout) return <section data-testid="appointment-setup" className="space-y-4">
    {branchControl}
    {branch.loading ? <LoadingState /> : branch.error ? <ErrorState error={branch.error} action={<Button onClick={branch.retry}>{t("common.retry")}</Button>} /> : !branch.ready ? (
      !branch.branches.length ? <StatusNotice tone="warning" title={t("branches.noBookable")}
        action={canManageSchedule ? <Link to="/app/business/branches" className="platforma-focus-ring text-brand-700">{t("branches.settings")}</Link> : undefined} /> : null
    ) : <>
      {!recordFirst && !hasClients && <SetupNotice title={t("appointment.needClientTitle")} description={t("appointment.needClientText")} to="/app/clients" action={t("appointment.goClients")} />}
      {!hasServices && <SetupNotice title={t("appointment.needServiceTitle")} description={t("appointment.needServiceText")}
        to={branch.enabled ? dental ? `/app/business/working-hours?branch=${branch.branchId}&view=opening` : `/app/business/branches?branch=${branch.branchId}` : "/app/business/services"} action={t("appointment.goServices")} />}
      {hasServices && anyConfiguredStaff && !hasResources && serviceControl}
      {(!businessStaff.length || (hasServices && (!anyConfiguredStaff || (!!selectedService && !hasResources)))) && <SetupNotice title={t("appointment.resourceHintTitle")} description={t("appointment.resourceHintText")}
        to={branch.enabled ? dental ? `/app/business/working-hours?branch=${branch.branchId}&view=opening` : `/app/business/branches?branch=${branch.branchId}` : "/app/business/resources"} action={t("appointment.goResources")} />}
    </>}
  </section>;

  // Registration needs the patient fields visible. With a selected patient,
  // keep the current panel until validation or the server asks for a correction.
  const showPatientFields = registerPatient || !patientId ? bookingFooter?.revealForm : undefined;
  const secondarySave = <Button type="submit" form={formId} onClick={showPatientFields}
      value="save-close" variant="secondary" className={!bookingFooter ? "order-last" : undefined} disabled={saveDisabled || submission || clientDraft.pending}>
      {t("calendar.saveAndClose")}
    </Button>;
  const actions = !inlineRegistration && <div className={bookingFooter ? "flex items-center justify-between gap-1.5 [&_button]:min-h-9 [&_button]:px-2 [&_button]:py-1 sm:[&_button]:px-3 max-[380px]:[&_button]:text-xs" :
    compactCreate ? "flex flex-wrap justify-end gap-2 border-t border-platforma-border pt-4" :
      surface === "dialog" ? "grid border-t border-platforma-border pt-4 sm:justify-end" : "grid"}>
    {compactCreate && onCancel && <Button type="button" variant="secondary" disabled={submission || clientDraft.pending}
      onClick={onCancel}>{t("common.cancel")}</Button>}
    <div className={bookingFooter ? "ml-auto flex items-center gap-1.5" : "contents"}>
    {bookingActions && (bookingFooter ? <BookingSecondary>{secondarySave}</BookingSecondary> : secondarySave)}
    <Button data-testid="appointment-submit" type="submit" form={formId} onClick={showPatientFields}
      isLoading={submission} disabled={saveDisabled || clientDraft.pending}>
      {initial ? t("appointment.save") : bookingActions ? t("common.save") : t("appointment.create")}
    </Button>
    </div>
  </div>;
  const contactKey = patientMode === "existing" ? patientId : 0;
  const editedPatientStatus = patientStatuses[contactKey];
  const canEditPatientStatus = hasPermission(user, businessId, "clients", "update");
  const primaryPhone = patientMode === "existing" ? contactPatient?.phone || "" : registrationPhone;
  const enteredContacts = contactEdits[contactKey];
  const contacts = enteredContacts ?? {
    phones: patientMode === "existing" ? contactPatient?.booking_contacts?.phones ?? [] : [],
    preferred_phone: patientMode === "existing" ? contactPatient?.booking_contacts?.preferred_phone ?? "" : "",
  };
  const phoneOptions = bookingPhoneOptions(primaryPhone, contacts.phones);
  const recipient = reminder.phone || (phoneOptions.has(contacts.preferred_phone) ? contacts.preferred_phone : phoneOptions.keys().next().value || "");
  async function choosePatient(id: number, mode: BookingPatientMode = "existing", fromSearch = false) {
    if (lockedClient || submission || clientDraft.pending || (id === patientId && mode === patientMode)) return;
    if (fromSearch && (!bookingLayout || initial || !canCreateClient || patientMode !== "existing" || patientId || id || mode !== "new" ||
      clientDraft.dirty || basicName || registrationPhone || basicRegistration.full_name || basicRegistration.phone)) return;
    // Read the current inline control only on explicit creation. Escape clears it inside ClientPicker.
    const inputs = fromSearch ? patientSearch.current?.querySelectorAll<HTMLInputElement>('input[type="text"]') : undefined;
    const input = inputs?.length === 1 ? inputs[0] : undefined;
    // The initial slot keeps its team and stock until the patient or branch changes.
    const firstSelection = !patientId && patientMode === "existing" && id > 0 && mode === "existing";
    const dependent = probeDraft || clientDraft.dirty || registrationPhone || basicName || visitReason || visitType || bookingSource ||
      Object.keys(bookingLinks).length || Object.keys(patientStatuses).length || Object.keys(contactEdits).length ||
      Object.keys(tagEdits).length || reminder.enabled || reminder.phone || reminder.send_at ||
      form.getValues("notes") || (!firstSelection && (bookingAssistant || second.enabled)) ||
       (bookingFooter?.hasPreparation && !(firstSelection && bookingFooter.onlyMaterials));
    if (dependent && !(await confirm({ title: t("medical.booking.surface.changePrompt"), description: t("medical.booking.surface.clearDetails"),
      confirmLabel: t("booking.clear"), cancelLabel: t("booking.stay"), focusCancel: true, tone: "brand" })).confirmed) return;
    if (input && !patientSearch.current?.contains(input)) return;
    const seed = input && !input.disabled && !input.readOnly ? bookingSearchSeed(input.value) : {};
    if (dependent || !firstSelection) bookingFooter?.resetPreparation();
    setProbeDraft(undefined);
    setRegistrationRevision(value => value + 1);
    setRegistrationSeed(seed);
    setBasicRegistration(seed);
    registeredClient.current = undefined;
    basicRequest.current = null;
    setBasicName("");
    setRegistrationPhone("");
    setMedicalPreview({});
    setClientDraft({ dirty: false, pending: false });
    setReminder({ enabled: false, leadHours: 2, phone: "", channel: "whatsapp", template: "reminder", send_at: "" });
    setVisitReason("");
    setVisitType("");
    setReasonError(false);
    setBookingLinks({});
    setBookingSource(undefined);
    setContactEdits({});
    setTagEdits({});
    setPatientStatuses({});
    setShowPatientNotes(false);
    setSubmitError(null);
    form.setValue("notes", "");
    form.clearErrors("client");
    form.setValue("client", id, { shouldValidate: Boolean(id), shouldDirty: true });
    setPatientMode(mode);
  }
  const secondDoctors = businessStaff.filter(staff => staff.id !== Number(calendar ? calendarDoctor : resourceId) &&
    branch.catalog?.assignments.some(assignment => assignment.resource === staff.id && assignment.is_active));
  const selectedBranch = branch.branches.find(item => String(item.id) === branch.branchId);
  const secondRooms = slotRooms.filter(room => room.id !== chosenRoom);
  const chosenEndValue = chosenAvailability?.end_at;
  const chosenEnd = chosenEndValue ? new Date(chosenEndValue) : chosenSlot && selectedService
    ? new Date(Date.parse(chosenSlot) + selectedService.duration_minutes * 60_000) : null;
  const currentDoctor = businessStaff.find(staff => staff.id === Number(calendar ? calendarDoctor : resourceId));
  const assistants = branch.catalog?.booking_assistants || [];
  const durationDiffers = !!(calendar && selectedService &&
    (Date.parse(calendarEnd) - Date.parse(calendarStart)) / 60_000 !== selectedService.duration_minutes);
  const patientStatusFields = bookingLayout && <BookingPatientStatus business={businessId} value={editedPatientStatus ?? contactPatient?.booking_status ?? ""}
          disabled={submission} onChange={canEditPatientStatus ? value => setPatientStatuses(current => ({ ...current, [contactKey]: value })) : undefined} />;
  const firstVisitControl = <label className="visit-check">
        <input type="checkbox" className="platforma-focus-ring accent-brand-600" disabled={submission} checked={visitType === "firstVisit"}
          onChange={event => setVisitType(event.target.checked ? "firstVisit" : "")} />{t("booking.visitUI.firstVisit")}
      </label>;
  const probeEditor = bookingLayout && registrationBranch && (registerPatient ? canRegisterPatient : !!patientId) &&
    <BookingAllergyProbes businessId={businessId} branchId={registrationBranch} timeZone={timeZone}
      clientId={registerPatient ? undefined : patientId} draft={probeDraft} onDraft={setProbeDraft}
      disabled={submission || clientDraft.pending} />;
  const contactEditor = {
    disabled: submission || clientDraft.pending,
    onChange: canEditPatientStatus ? (value: BookingContacts) => setContactEdits(current => ({
      ...current, [contactKey]: {
        ...value, expected_updated_at: current[contactKey] ? current[contactKey].expected_updated_at : contactPatient?.updated_at,
      },
    })) : undefined,
  };

  const resourceControl = (
        <Select
          disabled={Boolean(calendar) || submission || clientDraft.pending}
          label={t(bookingLayout ? "medical.booking.draft.doctor" : "appointment.resource")}
          error={form.formState.errors.resource?.message}
          options={[
            { value: "", label: t("appointment.selectResource") },
            ...activeResources.map((resource) => ({ value: resource.id, label: resource.name })),
          ]}
          {...form.register("resource")}
          value={form.watch("resource") || ""}
        />
  );

  return (<>
    {onBookingPreview && <BookingPreviewReporter onChange={onBookingPreview} value={{
      date, start: calendar ? calendarStart : chosenSlot, end: calendar ? calendarEnd : chosenEnd?.toISOString() ?? "",
      branch: (selectedBranch || calendarBranch)?.name || "", room: calendar?.roomName || chosenAvailability?.room_name || "", doctor: currentDoctor?.name || "",
      branchId: (selectedBranch || calendarBranch)?.id,
      patientId: patientMode === "existing" ? contactPatient?.id : undefined,
      service: selectedService ? { id: selectedService.id, title: selectedService.name, price: String(selectedService.price_from) } : undefined,
      phone: primaryPhone,
      contactDraft: contactPatient && patientMode === "existing" && canEditPatientStatus && enteredContacts
        ? { phones: enteredContacts.phones, preferred_phone: enteredContacts.preferred_phone } : undefined,
      patient: patientMode === "existing" ? contactPatient?.full_name : basicBookingRegistration ? basicName : basicRegistration.full_name,
      child: childOnVisit, birth: registrationBirth,
      maskedIin: allowRegistration && !basicBookingRegistration ? medicalPreview.maskedIin : undefined,
      incompleteIin: allowRegistration && !basicBookingRegistration && medicalPreview.incompleteIin,
      representative: childOnVisit && allowRegistration && canRegisterPatient ? medicalPreview.representative : undefined,
      relationship: childOnVisit && allowRegistration && canRegisterPatient ? medicalPreview.relationship : undefined,
      assistants,
      canChooseSlot,
      doctorId: currentDoctor?.id,
      doctors: activeResources.map(({ id, name }) => ({ id, name })),
      secondDoctors,
      secondRooms,
    }} />}
    <div className={bookingLayout ? bookingRecordGrid
      : inlineRegistration ? "grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]" : undefined} data-testid={bookingLayout ? "booking-appointment-layout" : undefined}>
    {bookingLayout && <VisitPatient controls={<>
        {patientId ? !lockedClient && <Button type="button" size="sm" variant="ghost" className="visit-link" disabled={submission || clientDraft.pending}
          onClick={() => void choosePatient(0)}><RefreshCw size={16} aria-hidden />{t("medical.booking.surface.change")}</Button> : null}
      {!patientId && !lockedClient && <div role="group" aria-label={t("medical.booking.patientMode")} className="bk-segment">
        {(["existing", "new", "child"] as const).map(mode => <button key={mode} type="button"
          aria-pressed={patientMode === mode} disabled={submission || clientDraft.pending || (mode !== "existing" && !canCreateClient)}
          onClick={() => void choosePatient(0, mode)}>{t(mode === "existing" ? "booking.search" : `medical.booking.mode.${mode}`)}</button>)}
      </div>}
      </>}>
      {patientMode === "existing" && <div className="contents" ref={patientSearch}>
        <BookingPatientLookup businessId={businessId} branchId={registrationBranch}
          probeEditor={probeEditor} contacts={contacts}
          contactEditor={contactEditor} firstVisit={firstVisitControl} patientStatus={patientStatusFields} openCard={bookingFooter?.openCard}
          clientId={patientId} locked={lockedClient} name={clients.find(client => client.id === patientId)?.full_name}
          onSelect={choosePatient} error={form.formState.errors.client?.message} />
      </div>}
      {!lockedClient && canCreateClient && patientMode === "existing" && !patientId &&
        <Button type="button" variant="secondary" className="w-full" onClick={() => void choosePatient(0, "new", true)}><UserPlus size={16} aria-hidden />{t("medical.booking.surface.createPatient")}</Button>}
      {!lockedClient && canCreateClient && <div hidden={patientMode === "existing" || !canRegisterPatient}>
        <PatientRegistrationForm key={registrationRevision} scope={{ business_id: businessId, branch_id: registrationBranch || 0 }}
          initialKind={registrationSeed.phone ? "phone" : "name"} initialQuery={registrationSeed.phone || registrationSeed.full_name || ""} hasMatches={false}
          guard={patientGuard} onDraft={canRegisterPatient ? setClientDraft : undefined} onCancel={() => void choosePatient(0)} onSaved={selectCreatedClient}
          onDenied={() => setSubmitError(t("medical.denied"))} calendarDetails canWriteNotes={canWritePatientNotes}
          booking={{ child: patientMode === "child", visitDate: date, control: registrationControl, submitAppointment: () => appointmentFormRef.current?.requestSubmit(),
            checkingScope: patientAccess.isPlaceholderData,
            source: bookingSource,
            notesTarget: patientMode !== "existing" && !basicBookingRegistration ? patientNotesTarget : null, onPreview: setMedicalPreview,
            onExistingSelected: canRegisterPatient ? id => void choosePatient(id) : undefined,
            onPhone: canRegisterPatient ? onRegistrationPhone : undefined,
            onBasicField: (field, value) => setBasicRegistration(current => ({ ...current, [field]: value })) }} />
      </div>}
      {registerPatient && canCreateClient && !allowRegistration && registrationBranch && !basicBookingRegistration && (
        patientAccess.error && !patientAccessDenied ? <ErrorState inFlow error={patientAccess.error}
          onReadRetry={() => patientAccess.refetch({ cancelRefetch: false })} retrying={patientAccess.isFetching} /> : <LoadingState />
      )}
      {!lockedClient && canCreateClient && <div data-testid="booking-basic-registration" hidden={patientMode === "existing" || !basicBookingRegistration}>
        <ClientForm key={registrationRevision} compactCreate businessId={businessId} initial={basicRegistration}
          formHandle={basicRegistrationControl} showSubmit={false} checkBeforeCreate
          disabled={!basicBookingRegistration || patientMode === "existing" || patientAccess.isPlaceholderData}
          onRequestSubmit={() => appointmentFormRef.current?.requestSubmit()}
          bookingNotesTarget={patientMode !== "existing" && basicBookingRegistration ? patientNotesTarget : null}
          onNameChange={basicBookingRegistration ? setBasicName : undefined}
          onPhoneChange={basicBookingRegistration ? onRegistrationPhone : undefined}
          onCancel={() => void choosePatient(0)} onStateChange={basicBookingRegistration ? setClientDraft : undefined}
          bookingProfile={<>{requireBookingIin && <p role="status" className="text-sm text-platforma-subtle">{t("medical.booking.draft.childIdentityAccess")}</p>}</>}
          existingClientActionLabel={t("common.select")} onOpenClient={id => void choosePatient(Number(id))}
          onSubmit={async payload => {
            const data = { ...payload, source_detail: bookingSource ?? payload.source_detail };
            const fingerprint = JSON.stringify(data);
            if (basicRequest.current?.payload !== fingerprint) basicRequest.current = { payload: fingerprint, key: crypto.randomUUID() };
            const result = await clientsApi.createForBooking(data, basicRequest.current.key);
            registeredClient.current = Number(result.id);
            selectCreatedClient(registeredClient.current);
          }} />
      </div>}
        {bookingLayout && patientMode !== "existing" &&
          <BookingContactsEditor value={contacts} primary={primaryPhone} {...contactEditor} />}
      {registerPatient && <div className={bookingFieldPair}>
        {patientStatusFields}
        {user?.capabilities?.[String(businessId)]?.medical_workspace?.record_registry && <VisitRecordNumber number={null} />}
      </div>}
      {registerPatient && <div className="visit-flags">{firstVisitControl}{probeEditor}</div>}
    </VisitPatient>}
    {inlineRegistration && <section className="min-w-0 space-y-4 rounded-card border border-platforma-border p-4" aria-label={t("medical.registration.title")}>
      <h3 ref={registrationHeading} tabIndex={-1} className="font-semibold">{t("medical.registration.title")}</h3>
      {registrationBranch && patientAccess.isPending ? <><LoadingState /><Button type="button" variant="secondary" onClick={closeClientCreate}>{t("common.back")}</Button></>
        : patientAccess.error && !patientAccessDenied ? <><ErrorState error={patientAccess.error} onReadRetry={() => patientAccess.refetch()} retrying={patientAccess.isFetching} />
          <Button type="button" variant="secondary" onClick={closeClientCreate}>{t("common.back")}</Button></>
        : canRegisterPatient && registrationBranch ? <PatientRegistrationForm scope={{ business_id: businessId, branch_id: registrationBranch }}
          initialKind="name" initialQuery="" hasMatches={false} guard={patientGuard} onDraft={setClientDraft}
          calendarDetails={bookingActions || Boolean(calendar)} canWriteNotes={canWritePatientNotes}
          onCancel={() => { setCreatingClient(false); setClientDraft({ dirty: false, pending: false }); requestAnimationFrame(() => registrationTrigger.current?.focus()); }} onSaved={selectCreatedClient}
          onDenied={() => { setClientDraft({ dirty: false, pending: false }); setCreatingClient(false); setSubmitError(t("medical.denied")); }} />
          : clientForm}
    </section>}
    <form
      ref={appointmentFormRef}
      id={formId}
      data-testid="appointment-form"
      className={bookingLayout ? bookingScheduleArea
        : inlineRegistration ? "grid min-w-0 content-start gap-3 rounded-card border border-platforma-border p-3 sm:p-4"
        : compactCreate ? "grid min-w-0 gap-4"
        : `grid min-w-0 grid-cols-1 gap-4 ${surface === "card" ? "rounded-card border border-platforma-border bg-surface-card p-4 shadow-card sm:p-5" : ""}`}
      onInvalidCapture={bookingFooter?.revealForm}
      onSubmit={form.handleSubmit(async (values, event) => {
        if (invalidCard || inlineRegistration || calendarConflict || (registerPatient && !allowRegistration) || (bookingLayout && bookingSubmitting.current)) return;
        setSubmitError(null);
        if (withoutService && !visitReason.trim()) { setReasonError(true); return bookingFooter?.revealForm(); }
        if (!initial && !branch.ready) { setSubmitError(t("branches.choose")); return bookingFooter?.revealForm(); }
        const startAt = initial?.start_at || values.slot;
        if (!initial && !startAt) {
          form.setError("slot", { message: t("appointment.selectSlotError") });
          return bookingFooter?.revealForm();
        }
        if (!initial && useFutureSlots && startAt && Date.parse(startAt) <= Date.now()) {
          setSubmitError(t("appointment.pastSlot"));
          if (!calendar) void slots.refetch();
          return bookingFooter?.revealForm();
        }
        const duration = selectedService?.duration_minutes || 30;
        const endAt = new Date(startAt || Date.now());
        endAt.setMinutes(endAt.getMinutes() + duration);
        const extras: Pick<AppointmentCreatePayload, "booking_contacts" | "booking_reminder" | "second_assignment" | "booking_assistant" | "booking_tags"> = {};
        if (canAddTags && addedTags.length) extras.booking_tags = addedTags;
        if (bookingLayout && bookingAssistant) {
          const selected = assistants.find(option => String(option.id) === bookingAssistant);
          if (!selected) {
            setSubmitError(t("medical.booking.draft.assistantUnavailable"));
            return bookingFooter?.revealForm();
          }
          extras.booking_assistant = selected.id;
        }
        if (bookingLayout && enteredContacts) {
          const validated = contacts.phones.map(row => bookingPhoneKey(row.phone));
          if (validated.some((key, index) => key.length < 7 || key.length > 15 ||
              !/^\+?[0-9 ()-]+$/.test(contacts.phones[index].phone.trim()) || key === bookingPhoneKey(primaryPhone))
              || new Set(validated).size !== validated.length) {
            setSubmitError(t("medical.booking.phoneValidation"));
            return bookingFooter?.revealForm();
          }
          extras.booking_contacts = { ...contacts,
            preferred_phone: phoneOptions.has(contacts.preferred_phone) ? contacts.preferred_phone : "",
            expected_updated_at: enteredContacts.expected_updated_at,
          };
        }
        if (bookingLayout && reminder.enabled) {
          let sendAt: string | null = null;
          if (reminder.leadHours) sendAt = reminderBeforeVisit(startAt || "", reminder.leadHours);
          else try { sendAt = taskDateISO(reminder.send_at, timeZone); } catch { /* local time doesn't exist */ }
          if (!phoneOptions.has(recipient) || !sendAt || !startAt || Date.parse(sendAt) <= Date.now() || Date.parse(sendAt) >= Date.parse(startAt)) {
            setSubmitError(t("medical.booking.reminderValidation"));
            return bookingFooter?.revealForm();
          }
          extras.booking_reminder = { phone: recipient, send_at: sendAt, channel: reminder.channel, template: reminder.template };
        }
        if (bookingLayout && second.enabled) {
          if (!secondDoctors.some(row => row.id === Number(second.doctor)) || !secondRooms.some(row => row.id === Number(second.room))) {
            setSubmitError(t("medical.booking.secondValidation"));
            return bookingFooter?.revealForm();
          }
          extras.second_assignment = { doctor: Number(second.doctor), room: Number(second.room) };
        }
        const submitter = (event?.nativeEvent as SubmitEvent | undefined)?.submitter;
        const mode = bookingActions && submitter instanceof HTMLButtonElement && submitter.value === "save-close" ? "save-close" : "save";
        if (bookingLayout) bookingSubmitting.current = true;
        try {
          registeredClient.current = undefined;
          if (registerPatient && basicBookingRegistration) await basicRegistrationControl.current?.submit();
          const clientId = !registerPatient ? values.client : basicBookingRegistration
            ? registeredClient.current : await registrationControl.current?.register();
          if (!clientId) return bookingFooter?.revealForm();
          if (registerPatient) registeredClient.current = clientId;
          await onSubmit({
            business: businessId,
            ...(requirePatientIdentity ? { require_patient_identity: requireBookingIin } : {}),
            ...(!initial && branch.branchId ? { branch: Number(branch.branchId) } : {}),
            client: clientId,
            service: withoutService ? null : values.service,
            resource: (calendar ? calendarDoctor : values.resource) || null,
            lead: values.lead || null,
            start_at: startAt,
            end_at: initial?.end_at || (calendar && calendarEnd) || endAt.toISOString(),
            source: values.source as Appointment["source"],
            notes: values.notes || "",
            ...(bookingLayout ? {
              ...(probeDraft ? { booking_allergy_probe: probeDraft } : {}),
              booking_reason: visitReason, booking_source: bookingSource ?? contactPatient?.source_detail ?? "",
              booking_first_visit: visitType === "firstVisit",
              ...(Object.keys(bookingLinks).length || editedPatientStatus !== undefined ? { booking_profile: {
                ...bookingLinks, ...(editedPatientStatus !== undefined ? { patient_status: editedPatientStatus } : {}),
              } } : {}),
            } : {}),
            ...extras,
            ...(calendar ? { calendar_booking: { room: calendar.room, end_at: calendarEnd } } : {}),
            ...(recordFirst ? {
              responsible_user: values.responsible_user || user?.id,
              source_conversation: prefill?.source_conversation || undefined,
              expected_price: selectedService?.price_from ?? null,
              expected_duration_minutes: selectedService?.duration_minutes,
            } : {}),
          }, mode);
        } catch (error) {
          bookingFooter?.revealForm();
          const failure = normalizeAppError(error);
          if (probeDraft && failure.fieldErrors.expected_revision) {
            void queryClient.invalidateQueries({ queryKey: ["booking-allergy-probes", user?.id, businessId, registrationBranch, patientId] });
          }
          setSubmitError(failure.fieldErrors.patient_name ? t("medical.booking.draft.patientNameRequired")
            : failure.fieldErrors.expected_revision ? t("medical.booking.probe.conflict")
            : failure.fieldErrors.booking_allergy_probe ? t("medical.booking.probe.failed")
            : failure.fieldErrors.patient_identity ? t("medical.booking.draft.childIdentityRequired")
            : failure.fieldErrors.booking_assistant ? t("medical.booking.draft.assistantUnavailable")
            : failure.fieldErrors.second_assignment && failure.code === "schedule_conflict" ? t("medical.booking.secondConflict")
            : getRecoverableMessage(error));
          if (calendar?.loadAlternatives && startAt && failure.code === "schedule_conflict" &&
              !failure.fieldErrors.second_assignment && !failure.fieldErrors.booking_assistant) {
            setCalendarConflict(true);
            alternativeTimes.mutate({ start: startAt, duration: (Date.parse(calendarEnd) - Date.parse(startAt)) / 60_000 });
          }
        } finally {
          bookingSubmitting.current = false;
        }
      }, bookingFooter?.revealForm)}
    >
      <div className="contents">
      {bookingLayout && <>
        <VisitHead title={t("medical.booking.draft.parameters")} />
        <VisitDetails>{responsibleControl}</VisitDetails>
      </>}
      {branch.error ? <ErrorState error={branch.error} /> : null}
      {!bookingLayout && branchControl}
      {bookingLayout && branch.loading && <LoadingState />}
      {!recordFirst && !hasClients ? (
        <SetupNotice
          title={t("appointment.needClientTitle")}
          description={t("appointment.needClientText")}
          to="/app/clients"
          action={t("appointment.goClients")}
        />
      ) : null}
      {!hasServices && (!bookingLayout || branch.ready) ? (
        <SetupNotice
          title={t("appointment.needServiceTitle")}
          description={t("appointment.needServiceText")}
          to="/app/business/services"
          action={t("appointment.goServices")}
        />
      ) : null}
      {!hasResources && (!bookingLayout || (branch.ready && (withoutService || !!selectedService))) ? (
        <div className="rounded-card border border-platforma-border bg-surface-muted p-4 text-sm text-platforma-subtle">
          <p className="font-semibold text-platforma-ink">{t("appointment.resourceHintTitle")}</p>
          <p className="mt-1 leading-6">{t("appointment.resourceHintText")}</p>
          <Link className="mt-3 inline-flex font-bold text-brand-700 underline-offset-4 hover:underline" to="/app/business/resources">
            {t("appointment.goResources")}
          </Link>
        </div>
      ) : null}
      {!bookingLayout && (inlineRegistration ? <h3 className="font-semibold">{t("calendar.card.schedule")}</h3> : <div className={compactCreate ? "grid min-w-0 gap-4" : "grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2"}>
        {recordFirst ? prefill?.source_conversation || fixedContext || fixedClient ? (
          <Input label={t("appointment.client")} value={clients.find(client => client.id === Number(form.watch("client")))?.full_name || t("common.client")} readOnly />
        ) : (
          <div className="grid gap-2"><ClientPicker businessId={businessId} value={String(form.watch("client") || "")}
            label={calendar ? t("medical.fullName") : undefined} placeholder={calendar ? t("calendar.card.patientSearch") : undefined}
            onChange={value => form.setValue("client", Number(value), { shouldValidate: true, shouldDirty: true })}
            error={form.formState.errors.client?.message} />
            {canCreateClient && <Button ref={registrationTrigger} type="button" variant="ghost" className="justify-self-start" data-focus-return-id="appointment-create-patient"
              onClick={() => setCreatingClient(true)}>+ {t("clients.create")}</Button>}
          </div>
        ) : <Select label={t("appointment.client")} error={form.formState.errors.client?.message} options={[{ value: 0, label: t("appointment.selectClient") }, ...clients.map((client) => ({ value: client.id, label: client.full_name }))]} {...form.register("client")} value={form.watch("client")} />}
        {!compactCreate && serviceControl}
      </div>)}
      {!bookingLayout && <div className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2">
        {compactCreate && serviceControl}
        {resourceControl}
        {!compactCreate && responsibleControl}
      </div>}
      <div className={bookingLayout ? bookingScheduleRow
        : calendar && !inlineRegistration ? "grid min-w-0 gap-4 sm:grid-cols-2 lg:grid-cols-4" : "grid min-w-0 gap-4 sm:grid-cols-2"}>
        {calendar ? <>
          <Input label={t("appointment.date")} value={bookingLayout ? date.split("-").reverse().join(".") : selectedDateLabel} readOnly />
          {alternativeTimes.data?.length ? <Select label={t("branches.start")} value={calendarConflict ? "" : calendarStart}
            disabled={form.formState.isSubmitting} options={[
              { value: "", label: t("calendar.chooseAnotherTime") },
              ...alternativeTimes.data.map(option => ({ value: option.start, label: formatCalendarTime(option.start) })),
            ]} onChange={event => {
              const option = alternativeTimes.data?.find(item => item.start === event.target.value);
              if (!option) return;
              form.setValue("slot", option.start, { shouldDirty: true, shouldValidate: true });
              setCalendarTime(option);
              setCalendarEnd(option.end);
              setCalendarConflict(false);
              setSubmitError(null);
            }} /> : <Input label={t("branches.start")} value={formatCalendarTime(calendarStart)} readOnly />}
          <Select label={t("branches.end")} value={calendarEnd} disabled={calendarConflict || form.formState.isSubmitting}
            aria-describedby={bookingLayout && durationDiffers ? `${formId}-duration` : undefined}
            onChange={event => { setCalendarEnd(event.target.value); alternativeTimes.reset(); }}
            options={(calendarTime?.endChoices || calendar.endChoices).map(end => ({ value: end, label: formatCalendarTime(end) }))} />
          {!bookingLayout && <Input label={t("calendar.shiftRoom")} value={calendar.roomName} readOnly />}
          {!bookingLayout && !branchControl && calendarBranch && <Input label={t("branches.branch")} value={calendarBranch.name} readOnly />}
          {!bookingLayout && durationDiffers && selectedService &&
            <p className="text-sm text-platforma-subtle sm:col-span-2">
              {t("calendar.serviceDurationNote", { minutes: selectedService.duration_minutes })}
            </p>}
        </> : <>{compactCreate ? <div className="min-w-0">
          <DateRangePicker label={t("appointment.date")} range={false} allowClear={false}
            value={{ from: date, to: date }} today={todayInTimeZone(timeZone)}
            onChange={value => form.setValue("date", value.from, { shouldValidate: true, shouldDirty: true })} />
          {form.formState.errors.date?.message && <p role="alert">{form.formState.errors.date.message}</p>}
        </div> : <Input label={t("appointment.date")} type="date" error={form.formState.errors.date?.message} {...form.register("date")} disabled={Boolean(initial)} />}
        {initial ? (
          <Input label={t("appointment.time")} value={new Date(initial.start_at).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", timeZone })} readOnly />
        ) : (
          <Select
            portal={fixedContext}
            label={t(bookingLayout ? "branches.start" : "appointment.slot")}
            error={form.formState.errors.slot?.message}
            options={[
              {
                value: "",
                label: slots.isLoading
                  ? t("appointment.loadingSlots")
                  : eligibleSlots?.length === 0
                    ? t("appointment.noSlots")
                    : t("appointment.selectTime"),
              },
              ...(eligibleSlots || []).map((slot) => ({
                value: slot.start_at,
                label: (() => {
                  const formatter = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", timeZone });
                  const start = formatter.format(new Date(slot.start_at));
                  return compactCreate && selectedService
                    ? `${start}–${formatter.format(new Date(Date.parse(slot.start_at) + selectedService.duration_minutes * 60_000))}` : start;
                })(),
              })),
            ]}
            {...form.register("slot")}
          />
        )}{bookingLayout && <Input label={t("branches.end")} value={chosenEnd ? formatCalendarTime(chosenEnd.toISOString()) : ""} readOnly />}</>}
      </div>
      {bookingLayout && <>
        <div className={bookingFieldPair}>
          {branchControl || <VisitLockedSelect label={t("branches.branch")} value={(selectedBranch || calendarBranch)?.name} />}
          <VisitLockedSelect label={t("calendar.shiftRoom")} value={calendar?.roomName || chosenAvailability?.room_name} />
        </div>
        {withoutService && !fixedContext && loadBookingSlots && (calendar || slotRooms.length > 0) &&
          <Button type="button" variant="secondary" size="sm" disabled={!canChooseSlot}
          onClick={() => chooseSlot()}><CalendarClock size={16} aria-hidden />{t("booking.slot")}</Button>}
        <div className={bookingFieldPair}>
          {resourceControl}
          <BookingSchedulingOptions disabled={submission} assistant={bookingAssistant}
            setAssistant={onBookingAssistantChange || (() => {})} assistants={assistants} />
        </div>
        {bookingSecond && <BookingSecondAssignment second={second} setSecond={bookingSecond.onChange}
          doctors={secondDoctors} rooms={secondRooms} disabled={submission} showOvertime={false} />}
        <BookingCatalogPicker business={businessId} kind="reason" label={t("medical.booking.reason") + " *"} value={visitReason}
          disabled={submission} error={reasonError ? t("medical.booking.catalog.reasonRequired") : undefined}
          onChange={value => { setVisitReason(value); setReasonError(false); }} />
      </>}
      {slots.error ? (
        <ErrorState message={getRecoverableMessage(slots.error)} action={<Button type="button" onClick={() => void slots.refetch()}>{t("common.retry")}</Button>} />
      ) : null}
      {noSlots ? (
        <StatusNotice
          tone="warning"
          title={t("appointment.noSlotsForDate").replace("{date}", selectedDateLabel)}
          description={t(canManageSchedule && !workingHours.error && !dateExceptions.error ? noSlotsReasonKey : "appointment.chooseOtherSlot")}
          details={(
            <>
              {selectedHours && !selectedHours.is_day_off ? (
                <p className="text-xs font-semibold uppercase tracking-[0.14em] text-platforma-warning">
                  {t("appointment.workingWindow").replace("{start}", selectedHours.start_time.slice(0, 5)).replace("{end}", selectedHours.end_time.slice(0, 5))}
                </p>
              ) : null}
              <div className="mt-3 flex flex-wrap gap-2">
                {!exception && !branch.enabled && canManageSchedule ? <Button type="button" variant="secondary" isLoading={quickHoursMutation.isPending} onClick={() => quickHoursMutation.mutate()}>
                  {t("appointment.applyQuickHours")}
                </Button> : null}
                {canOpenScheduleSettings && <Link className="platforma-focus-ring inline-flex min-h-10 items-center rounded-control px-4 py-2 font-semibold text-platforma-warning underline-offset-4 hover:underline" to={branch.enabled ? dental ? `/app/business/working-hours?branch=${branch.branchId}&view=opening` : `/app/business/branches?branch=${branch.branchId}` : `/app/business/working-hours?view=resources&resource=${resourceId}&date=${date}`}>
                  {t("appointment.openHours")}
                </Link>}
              </div>
            </>
          )}
        />
      ) : null}
      {submitError && registeredClient.current !== undefined && <p role="status" className="text-sm text-platforma-subtle">{t("medical.booking.draft.registeredPatient")}</p>}
      {submitError ? (
        <ErrorState inFlow={Boolean(calendar)} message={submitError} action={recordFirst && !calendar ? <Button type="button" onClick={() => {
          form.setValue("slot", "");
          void Promise.all(["services", "resources", "branch-catalog", "available-slots", "team-members"]
            .map(key => queryClient.invalidateQueries({ queryKey: [key] })));
        }}>{t("common.refresh")}</Button> : alternativeTimes.isError && alternativeTimes.variables ? <Button type="button" onClick={() => {
          if (alternativeTimes.variables) alternativeTimes.mutate(alternativeTimes.variables);
        }}>{t("common.retry")}</Button> : undefined} />
      ) : null}
      {calendarConflict && alternativeTimes.isPending && <p role="status" className="text-sm text-platforma-subtle">{t("calendar.refreshingTimes")}</p>}
      {calendarConflict && alternativeTimes.data?.length === 0 && <p role="status" className="text-sm text-platforma-subtle">{t("calendar.noAlternativeTime")}</p>}
      {recordFirst && members.error ? <ErrorState error={members.error} onReadRetry={() => members.refetch({ cancelRefetch: false })} retrying={members.isFetching} /> : null}
      {!recordFirst && <Select label={t("appointment.source")} options={[
        { value: "manual", label: t("appointment.sourceManual") },
        { value: "website", label: t("appointment.sourceWebsite") },
        { value: "telegram", label: "Telegram" },
        { value: "whatsapp", label: "WhatsApp" },
        { value: "instagram", label: "Instagram" },
        { value: "bot", label: "Bot" },
      ]} {...form.register("source")} />}
      {bookingLayout ? <>
        {durationDiffers && selectedService && <p id={`${formId}-duration`} className="text-xs text-platforma-subtle">
          {t("calendar.serviceDurationNote", { minutes: selectedService.duration_minutes })}
        </p>}
      </> : calendar ? <div className="grid min-w-0 gap-4 sm:grid-cols-2">
        {!hideNotes && <Textarea label={t("calendar.card.visitNotes")} {...form.register("notes")} />}
        {responsibleControl}
      </div> : compactCreate ? <details>
        <summary className="platforma-focus-ring cursor-pointer py-2 font-semibold">{t("common.additionalDetails")}</summary>
        <div className="mt-2 grid gap-4">
          {responsibleControl}
          {!hideNotes && <Textarea label={t("appointment.notes")} {...form.register("notes")} />}
        </div>
      </details> : !hideNotes ? <Textarea label={t("appointment.notes")} {...form.register("notes")} /> : null}
      {!bookingFooter && actions}
      </div>
      {bookingLayout && <BookingReminderEditor start={chosenSlot} timeZone={timeZone} reminder={reminder} setReminder={setReminder} contacts={phoneOptions}
        preferred={contacts.preferred_phone} disabled={submission} />}
    </form>
    {bookingLayout && <VisitLinks>
        <BookingCatalogPicker business={businessId} kind="source" label={t("calendar.card.patientSource")}
          value={bookingSource ?? contactPatient?.source_detail ?? ""} onChange={setBookingSource} disabled={submission} />
        <BookingLinksFields key={registrationRevision} business={businessId} patientId={patientId} value={bookingLinks} curators={branch.catalog?.booking_curators}
          disabled={submission} onChange={changes => setBookingLinks(current => ({ ...current, ...changes }))} />
        {!hideNotes && <div className="visit-stack">
          {canWritePatientNotes && <VisitNotesToggle patient={showPatientNotes} onChange={setShowPatientNotes} />}
          <div hidden={canWritePatientNotes && showPatientNotes}><Textarea rows={3} label={t("booking.onlyVisit")} placeholder={t("booking.addNote")} aria-label={t("medical.booking.visitNote")} {...form.register("notes")} /></div>
          {canWritePatientNotes && <div hidden={!showPatientNotes}>
            {patientMode === "existing" ? <Textarea rows={2} label={t("booking.visitUI.permanentNote")} aria-label={t("calendar.card.patientNotes")} value={contactPatient?.notes || ""} readOnly />
              : <div ref={setPatientNotesTarget} />}
          </div>}
        </div>}
        {contactPatient && bookingFooter?.related}
        <div className="grid min-w-0 grid-cols-2 gap-3 empty:hidden" hidden={canWritePatientNotes && !showPatientNotes}>
          {canAddTags && (tagKey || patientMode !== "existing") && ((tagChoices.data?.length ?? 0) > 0 || !!tagChoices.error || !!existingTags.error) &&
          <fieldset className="col-span-2 grid min-w-0 gap-1">
            <legend className="mb-1 text-sm font-semibold">{t("medical.booking.tags")}</legend>
            {tagChoices.error || existingTags.error ? <ErrorState inFlow error={tagChoices.error || existingTags.error} />
                : tagChoices.isPending || (tagKey > 0 && existingTags.isPending) ? <LoadingState />
                : <div className="flex flex-wrap gap-x-3 gap-y-1">{tagChoices.data?.filter(tag => tag.business === businessId).map(tag => {
                  const alreadyAttached = existingTags.data?.some(row => row.tag === tag.id) ?? false;
                  return <label key={tag.id} className="flex min-h-8 items-center gap-2 text-sm">
                    <input type="checkbox" className="platforma-focus-ring accent-brand-600"
                      checked={alreadyAttached || addedTags.includes(tag.id)} disabled={alreadyAttached || submission}
                      onChange={event => {
                        const checked = event.target.checked;
                        setTagEdits(current => ({ ...current, [tagKey]: checked
                          ? [...(current[tagKey] || []), tag.id] : (current[tagKey] || []).filter(id => id !== tag.id) }));
                      }} />
                    {tag.name}
                  </label>;
                })}</div>}
          </fieldset>}
        </div>
    </VisitLinks>}
    {bookingFooter?.target && actions && createPortal(actions, bookingFooter.target)}
    </div>
    {slotDraft && slotDraft.scope === slotScope && canChooseSlot && loadBookingSlots && selectedBranch &&
      <NewBookingSlotDialog initial={slotDraft} branch={selectedBranch} timeZone={timeZone}
        doctors={activeResources} rooms={slotRooms} load={loadBookingSlots}
        assistant={assistants.find(item => String(item.id) === bookingAssistant)?.name}
        second={second.enabled ? { doctor: Number(second.doctor), room: Number(second.room) } : undefined}
        onCancel={() => setSlotDraft(null)} onApply={applySlot} />}
    {!inlinePatientCreate && clientForm && <Modal open title={t("clients.create")} onClose={closeClientCreate}
      closeOnBackdrop={false} focusReturnId="appointment-create-patient">
      {clientForm}
    </Modal>}
  </>);
}
