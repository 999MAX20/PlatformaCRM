import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { startTransition, useCallback, useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { ClipboardList, List } from "lucide-react";
import { appointmentsApi } from "../../api/appointments";
import { branchesApi } from "../../api/branches";
import { medicalAssistantsApi } from "../../api/medicalAssistants";
import { waitlistApi } from "../../api/waitlist";
import { Button } from "../../components/ui/Button";
import { usePageHeader } from "../../components/layout/PageHeaderContext";
import { getRouteTitle } from "../../app/routeMetadata";
import { DateRangePicker, type DateRangeValue } from "../../components/ui/DateRangePicker";
import { Select } from "../../components/ui/Select";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { dateInTimeZone, todayInTimeZone } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import { getPermissionScope, hasPermission } from "../../lib/permissions";
import type { Business } from "../../types";
import { useAuth } from "../auth/AuthProvider";
import { formatFormyDate } from "../voice/formyDates";
import { branchIntervals } from "./branchHours";
import { dentalVisitRefreshInterval } from "./appointmentDisplayStatus";
import { getQueryDate, shiftDateValue } from "./calendarUtils";
import { useBookingDocumentReturn } from "./useBookingDocumentReturn";
import { CalendarRecordLinkState, useCalendarRecordLink, type CalendarRecord } from "./useCalendarRecordLink";
import { CalendarDayGrid, type ClinicBranchSchedule } from "./components/CalendarDayGrid";
import { CalendarAppointmentDialog, type CalendarVisit } from "./components/CalendarAppointmentDialog";
import { useDentalBookingResources } from "./components/CalendarBookingForm";
import type { CalendarRoomPosition } from "./components/useCalendarRoomNavigation";

const calendarLoadBands = [
  { max: 10, fill: "bg-[var(--calendar-load-low)]" },
  { max: 50, fill: "bg-[var(--calendar-load-medium)]" },
  { max: Infinity, fill: "bg-[var(--calendar-load-high)]" },
];

type DentalScheduleAccess = { assistantAccess: boolean; onOpenReception?: () => void };

export default function DentalCalendarHome(props: DentalScheduleAccess) {
  const { business } = useActiveBusiness();
  const { user } = useAuth();
  return business && <DentalSchedule key={`${business.id}:${user?.id}`} business={business} {...props} />;
}

function DentalSchedule({ business, assistantAccess, onOpenReception }: DentalScheduleAccess & { business: Business }) {
  const { t } = useI18n();
  const { setPageHeader } = usePageHeader();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const today = todayInTimeZone(business.timezone);
  const canView = hasPermission(user, business.id, "appointments");
  const useAssignedSchedule = !canView && assistantAccess;
  const canFilterDoctors = canView && user?.id === business.owner;
  const canBook = canView && hasPermission(user, business.id, "appointments", "create") && hasPermission(user, business.id, "clients");
  const ownBooking = canBook && getPermissionScope(user, business.id, "appointments", "create") === "own";
  const canEditShifts = hasPermission(user, business.id, "clinic_schedule", "update");
  const [visitWindow, setVisitWindow] = useState<CalendarVisit | null>(null);
  const documentReturn = useBookingDocumentReturn(business.id, user?.id, canView);
  const recordLink = useCalendarRecordLink(business.id, user?.id, canView);
  const date = getQueryDate(params.get("date"),
    recordLink.appointment ? dateInTimeZone(recordLink.appointment.start_at, business.timezone) : today);
  const linkedAppointment = recordLink.active ? recordLink.appointment : documentReturn.appointment;
  const currentDraftOrSaved = visitWindow && (!("appointment" in visitWindow) || visitWindow.appointment.id === recordLink.id)
    ? visitWindow : null;
  const shownVisit = linkedAppointment ? { appointment: linkedAppointment } : currentDraftOrSaved;
  function openRecord(appointment: CalendarRecord) {
    recordLink.open(appointment.id, dateInTimeZone(appointment.start_at, business.timezone));
  }
  const roomPosition = useRef<CalendarRoomPosition | null>(null);
  const [visibleDays, setVisibleDays] = useState<DateRangeValue | null>(null);
  const doctors = useDentalBookingResources(business.id, user?.id, ownBooking);
  const bookableDoctors = ownBooking ? new Set((doctors.data || [])
    .filter(doctor => doctor.linked_user === user?.id).map(doctor => doctor.id)) : undefined;
  const branches = useQuery({
    queryKey: ["branches", "dental-calendar", business.id, user?.id],
    queryFn: () => branchesApi.listAll({ business: business.id }),
    select: items => items.filter(item => item.is_active && !item.archived_at && item.can_work),
    enabled: canView,
  });
  const { catalogs, doctorOptions, catalogPending, catalogError } = useQueries({
    queries: (branches.data || []).map(branch => ({
      queryKey: ["branch-catalog", branch.id, business.id, user?.id],
      queryFn: () => branchesApi.catalog(branch.id),
    })),
    combine: queries => ({
      catalogs: queries.map(query => query.data),
      doctorOptions: [...new Map(queries.flatMap(query => (query.data?.assignments || [])
        .filter(doctor => doctor.is_active).map(doctor => [doctor.resource, doctor.resource_name] as const)))]
        .sort(([, a], [, b]) => a.localeCompare(b)).map(([value, label]) => ({ value, label })),
      catalogPending: queries.some(query => query.isPending),
      catalogError: queries.find(query => query.error)?.error,
    }),
  });
  const requestedDoctor = Number(params.get("doctor"));
  const doctorId = canFilterDoctors && doctorOptions.some(option => option.value === requestedDoctor) ? requestedDoctor : null;
  const selectDoctor = useCallback((value: string) => {
    setParams(current => {
      const next = new URLSearchParams(current);
      if (value) next.set("doctor", value);
      else next.delete("doctor");
      return next;
    });
  }, [setParams]);
  const doctorFilterDisabled = branches.isPending || !!branches.error || catalogPending || !!catalogError;
  useEffect(() => {
    if (!canFilterDoctors) return;
    setPageHeader({ title: getRouteTitle("/app/dashboard", t),
      inlineControl: <div className="w-[min(28vw,11rem)] min-w-0 shrink-0" data-testid="dashboard-doctor-filter">
        <Select aria-label={t("calendar.doctorFilter")} portal density="compact" value={doctorId ?? ""}
          options={[{ value: "", label: t("calendar.allDoctors") }, ...doctorOptions]}
          disabled={doctorFilterDisabled} onChange={event => selectDoctor(event.target.value)} />
      </div>,
    });
    return () => setPageHeader(null);
  }, [canFilterDoctors, doctorFilterDisabled, doctorId, doctorOptions, selectDoctor, setPageHeader, t]);
  const visits = useQuery({
    queryKey: ["appointments", "dental-calendar", business.id, user?.id, date],
    queryFn: () => appointmentsApi.listAll({ business: business.id, start_from: date, start_to: shiftDateValue(date, 1) }),
    enabled: canView,
    refetchInterval: dentalVisitRefreshInterval,
    refetchOnWindowFocus: "always",
  });
  const assignedSchedule = useQuery({
    queryKey: ["medical-assistant-schedule", business.id, user?.id, date],
    queryFn: ({ signal }) => medicalAssistantsApi.schedule(business.id, date, signal),
    enabled: useAssignedSchedule,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: "always",
  });
  const dailySummary = useQuery({
    queryKey: ["appointments", "dental-calendar-summary", business.id, user?.id, visibleDays?.from, visibleDays?.to, doctorId],
    queryFn: () => appointmentsApi.calendarSummary({ business: business.id, start_from: visibleDays!.from,
      start_to: visibleDays!.to, include_statuses: true, resource: doctorId ?? undefined }),
    enabled: canView && visibleDays !== null,
    retry: false,
    refetchInterval: dentalVisitRefreshInterval,
  });
  const daysByDate = new Map(dailySummary.data?.days.map(day => [day.date, day]));
  function describeDay(day: string) {
    if (!dailySummary.data || dailySummary.isError) return;
    const summary = daysByDate.get(day);
    const count = summary?.appointments ?? 0;
    const statuses = summary?.statuses ?? {};
    const description = [t("calendar.appointmentCount", { count }),
      ...Object.entries(statuses).map(([status, total]) => `${t(`status.${status}`)}: ${total}`)].join("\n");
    const band = count > 0 ? calendarLoadBands.find(({ max }) => count <= max) : undefined;
    return { description, className: band?.fill };
  }
  const openings = useQuery({ queryKey: ["appointments", "waitlist-openings", business.id, user?.id, date],
    queryFn: () => waitlistApi.openings(business.id, date), enabled: canBook, retry: false });
  const suggestion = doctorId || openings.isError ? undefined : openings.data?.find(slot => slot.available && slot.candidates.length);
  const schedules: ClinicBranchSchedule[] = (branches.data || []).flatMap((branch, index) => {
    const catalog = catalogs[index];
    return catalog ? [{ id: branch.id, name: branch.name, canBook: branch.can_book, catalog }] : [];
  });
  const hasShifts = schedules.some(({ catalog }) => catalog.assignments.some(doctor =>
    doctor.is_active && (!doctorId || doctor.resource === doctorId) && branchIntervals(catalog, date, doctor.resource).some(interval => interval.room)));
  const loading = canView && (branches.isPending || visits.isPending || catalogPending);
  const error = branches.error || visits.error || catalogError;
  function selectDay({ from }: { from: string }) {
    if (from === date) return;
    setParams(current => {
      const next = new URLSearchParams(current);
      next.set("date", from);
      return next;
    });
  }
  function openAssignment(invitationId: number) {
    const next = new URLSearchParams(params);
    next.set("workspace", "assistant");
    next.set("invitation", String(invitationId));
    setParams(next);
  }
  const assignments = assignedSchedule.data?.results ?? [];
  const assignedVisits = assignments.map(item => ({
    id: item.invitation_id, start_at: item.start_at, end_at: item.end_at, status: item.status,
    title: item.clinician_name, resource_name: item.branch_name,
    reserved_resources: item.rooms.map(room => ({ resource: room.id, resource_name: room.name })),
  }));
  const multipleAssignedBranches = new Set(assignments.map(item => item.branch_name)).size > 1;
  const assignedRooms = new Map(assignments.flatMap(item => item.rooms.map(room =>
    [room.id, multipleAssignedBranches ? `${room.name} · ${item.branch_name}` : room.name] as const)));

  return <section className="flex min-w-0 flex-col gap-3 pt-2 xl:min-h-0 xl:flex-1"
    aria-label={t("calendar.daySchedule")} data-dental-schedule data-testid="dental-calendar-home">
    {suggestion && <aside data-testid="formy-waitlist-suggestion" className="mx-4 flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-control border border-platforma-border bg-surface-muted px-3 py-2 text-sm sm:mx-6 lg:mx-5">
      <p className="min-w-0 break-words">
        {t(suggestion.candidates[0].source ? "dental.waitlist.earlierOpening" : "dental.waitlist.freed")}{" · "}
        {formatFormyDate(suggestion.start_at, business.timezone)}{" · "}{suggestion.branch}{" · "}{suggestion.candidates[0].client}
      </p>
      <Link className="entity-text-link min-h-9 content-center" to={`/app/appointments/waitlist?${new URLSearchParams({ date, slot: String(suggestion.id) })}`}>
        {t("dental.waitlist.open")}
      </Link>
    </aside>}
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 lg:flex-row">
      <div className="mx-4 flex shrink-0 flex-wrap items-start gap-2 self-start sm:mx-6 lg:mr-0 lg:ml-5 lg:w-[220px] lg:flex-col lg:items-stretch" data-testid="dental-schedule-toolbar">
        <div className="lg:hidden">
          <DateRangePicker label={t("calendar.selectedDay")} hideLabel longDate hideOutsideDays range={false} allowClear={false}
            value={{ from: date, to: date }} today={today} onChange={selectDay} />
        </div>
        <div className="hidden rounded-card border border-platforma-border bg-surface-card p-2 lg:block" data-testid="dental-mini-calendar">
          <DateRangePicker inline="mini" label={t("calendar.selectedDay")} hideOutsideDays range={false}
            value={{ from: date, to: date }} today={today} onChange={selectDay}
            onVisibleRangeChange={setVisibleDays} describeDay={describeDay} />
        </div>
        {(canBook || onOpenReception) && <div className="flex flex-col gap-2">
          {canBook && <Link to={`/app/appointments/waitlist?${new URLSearchParams({ date })}`}
            className="platforma-focus-ring inline-flex min-h-10 items-center gap-2 rounded-control border border-platforma-control bg-surface-card px-3 text-sm font-medium shadow-xs hover:bg-surface-hover">
            <List size={16} aria-hidden="true" />{t("dental.waitlist.title")}
          </Link>}
          {onOpenReception && <Button type="button" variant="secondary" className="justify-start px-3 font-medium"
            onClick={onOpenReception}>
            <ClipboardList size={16} aria-hidden="true" />{t("medical.home.reception")}
          </Button>}
        </div>}
      </div>
      <div className="min-h-0 min-w-0 flex-1">
        {useAssignedSchedule ? (assignedSchedule.error ? <ErrorState error={assignedSchedule.error}
          onReadRetry={() => assignedSchedule.refetch({ cancelRefetch: false })} retrying={assignedSchedule.isFetching} />
          : assignedSchedule.isPending ? <LoadingState />
          : <CalendarDayGrid key={date} date={date} today={today} timeZone={business.timezone} group="rooms"
              resourceId={null} loading={false} branchSelected assignedRooms={assignedRooms} appointments={assignedVisits}
              roomPosition={roomPosition} onAppointment={entry => openAssignment(entry.id)} t={t} />)
          : !canView ? <p role="status" className="p-3 text-sm text-platforma-subtle">{t("routeError.forbidden")}</p>
          : error ? <ErrorState error={error} action={<Button onClick={() => {
            void Promise.all([branches.refetch(), visits.refetch(), ...(branches.data || []).map(branch =>
              queryClient.refetchQueries({ queryKey: ["branch-catalog", branch.id, business.id, user?.id], exact: true }))]);
          }}>{t("common.retry")}</Button>} />
          : loading ? <LoadingState />
          : <CalendarDayGrid key={`${date}:${doctorId ?? "all"}`} date={date} today={today} timeZone={business.timezone} group="rooms"
              resourceId={doctorId} loading={false} branchSelected clinicBranches={schedules} appointments={visits.data || []}
              roomPosition={roomPosition}
              onAppointment={openRecord}
              onClinicSlot={canBook ? slot => setVisitWindow({ slot, date }) : undefined}
              bookableDoctors={bookableDoctors} t={t} />}
      </div>
    </div>
    {canView && !loading && !error && !hasShifts && <div className="mx-4 flex shrink-0 flex-wrap items-center gap-x-3 text-sm text-platforma-subtle sm:mx-6 lg:mx-5" role="status">
      <p>{t("calendar.noRoomShifts")}</p>
      {canEditShifts && <Link className="platforma-focus-ring inline-flex min-h-11 items-center font-semibold text-brand-700 underline"
        to={`/app/business/shifts?${new URLSearchParams({ view: "exceptions", date })}`}>{t("management.shifts")}</Link>}
    </div>}
    {recordLink.active && !shownVisit && <CalendarRecordLinkState pending={recordLink.pending}
      error={recordLink.error} retry={recordLink.retry} close={recordLink.close} />}
    {shownVisit && <CalendarAppointmentDialog visit={shownVisit} business={business} close={() => {
      setVisitWindow(null);
      if (recordLink.active) recordLink.close();
      else documentReturn.closeReturn();
    }}
      onSaved={appointment => startTransition(() => { openRecord(appointment); setVisitWindow({ appointment }); })} />}
  </section>;
}
