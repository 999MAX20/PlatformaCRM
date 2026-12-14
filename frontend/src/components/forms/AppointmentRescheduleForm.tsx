import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { appointmentsApi, type AppointmentReschedulePayload } from "../../api/appointments";
import { normalizeAppError } from "../../api/appError";
import { dateInTimeZone, todayInTimeZone } from "../../lib/format";
import { refreshAppointmentQueries } from "../../lib/appointmentCache";
import { useI18n } from "../../lib/i18n";
import { useBranchBooking } from "../../hooks/useBranchBooking";
import type { Appointment, Id, Resource } from "../../types";
import { useActionFeedback } from "../actions/useActionFeedback";
import { Button } from "../ui/Button";
import { DateRangePicker } from "../ui/DateRangePicker";
import { Input } from "../ui/Input";
import { Select } from "../ui/Select";
import { ErrorState, LoadingState } from "../ui/StateViews";
import { Textarea } from "../ui/Textarea";

export function AppointmentRescheduleForm({
  appointment,
  businessId,
  resources,
  onSubmit,
  onCancel,
  isSubmitting,
  timeZone = "UTC",
  onDirtyChange,
  requestedDate,
  requestedTime,
  editSchedule = false,
  footerTarget,
}: {
  appointment: Appointment;
  businessId: Id;
  resources: Resource[];
  onSubmit: (payload: AppointmentReschedulePayload) => Promise<unknown>;
  onCancel: () => void;
  isSubmitting?: boolean;
  timeZone?: string;
  onDirtyChange?: (dirty: boolean) => void;
  requestedDate?: string;
  requestedTime?: string;
  editSchedule?: boolean;
  footerTarget?: HTMLElement | null;
}) {
  const { t, language } = useI18n();
  const formId = useId();
  const queryClient = useQueryClient();
  const [refreshedAppointment, setRefreshedAppointment] = useState<Appointment | null>(null);
  const currentAppointment = refreshedAppointment || appointment;
  const canReschedule = !currentAppointment.is_archived && (!editSchedule || !currentAppointment.visit_status)
    && ["created", "confirmed", "rescheduled"].includes(currentAppointment.status);
  const { getRecoverableMessage } = useActionFeedback();
  const branch = useBranchBooking(businessId, appointment.branch);
  const locale = language === "en" ? "en-US" : language === "kk" ? "kk-KZ" : "ru-RU";
  const initialDate = requestedDate || dateInTimeZone(appointment.start_at, timeZone) || todayInTimeZone(timeZone);
  const [date, setDate] = useState(initialDate);
  const [expectedVersion, setExpectedVersion] = useState(appointment.updated_at);
  const [refreshing, setRefreshing] = useState(false);
  const [resource, setResource] = useState(appointment.resource ? String(appointment.resource) : "");
  const [chosenSlot, setSlot] = useState<string | null>(null);
  const [useServiceDuration, setUseServiceDuration] = useState(false);
  const scheduleDuration = (row: Appointment) => String((Date.parse(row.end_at) - Date.parse(row.start_at)) / 60000);
  const [duration, setDuration] = useState(() => scheduleDuration(appointment));
  const [chosenRoom, setChosenRoom] = useState("");
  const localTime = useMemo(() => new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone,
  }), [timeZone]);
  const customInterval = editSchedule && !useServiceDuration;
  const minutes = Number(duration);
  const durationValid = !customInterval || (minutes >= 15 && minutes < 1440 && minutes % 15 === 0);
  const originalRoom = currentAppointment.reserved_resources?.find(row => currentAppointment.primary_room === undefined
    ? row.resource !== currentAppointment.second_room : row.resource === currentAppointment.primary_room);
  const saving = useRef(false);
  const [reason, setReason] = useState("");
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [refreshRequired, setRefreshRequired] = useState(false);
  useEffect(() => {
    onDirtyChange?.(date !== initialDate || resource !== (appointment.resource ? String(appointment.resource) : "") || !!chosenSlot || !!reason || useServiceDuration || String(branch.branchId || "") !== String(appointment.branch || "") ||
      (customInterval && (duration !== scheduleDuration(appointment) || !!chosenRoom)));
    return () => onDirtyChange?.(false);
  }, [date, initialDate, resource, chosenSlot, reason, useServiceDuration, branch.branchId, appointment, onDirtyChange, customInterval, duration, chosenRoom]);
  const serviceId = appointment.service;
  const activeResources = resources.filter((item) => item.is_active && !item.retired_at && item.resource_type === "staff" && (!branch.enabled || branch.catalog?.assignments.some((assignment) =>
    assignment.resource === item.id && (serviceId === null ? assignment.is_active : assignment.service_ids.includes(serviceId)))));
  useEffect(() => {
    if (branch.ready && branch.enabled && !branch.catalog?.assignments.some((item) => item.resource === Number(resource) &&
        (serviceId === null ? item.is_active : item.service_ids.includes(serviceId)))) setResource("");
  }, [branch.ready, branch.enabled, branch.catalog, resource, serviceId]);

  const slots = useQuery({
    queryKey: ["available-slots", businessId, appointment.service, resource, date, "reschedule", appointment.id, branch.branchId, expectedVersion, useServiceDuration, customInterval ? minutes : null],
    queryFn: () =>
      appointmentsApi.availableSlots({
        business_id: businessId,
        branch_id: branch.branchId ? Number(branch.branchId) : "",
        service_id: appointment.service,
        resource_id: resource ? Number(resource) : "",
        date,
        exclude_appointment_id: appointment.id,
        duration_mode: useServiceDuration ? "service" : "preserve",
        ...(customInterval ? { duration_minutes: minutes } : {}),
      }),
    enabled: Boolean(canReschedule && branch.ready && businessId && resource && date && durationValid),
  });

  const rooms = useMemo(() => Array.from(new Map((slots.data || []).filter(row => row.room)
    .map(row => [String(row.room), row.room_name || String(row.room)])),
    ([value, label]) => ({ value, label })), [slots.data]);
  const preferredTime = chosenSlot ?? localTime.format(new Date(currentAppointment.start_at));
  const candidates = slots.data?.filter(row => localTime.format(new Date(row.start_at)) === preferredTime) || [];
  const preferredRoom = String(originalRoom?.resource || "");
  const room = !customInterval ? "" : rooms.find(option => option.value === chosenRoom)?.value
    || String(candidates.find(row => row.room === originalRoom?.resource)?.room || (candidates.length === 1 && candidates[0].room) || "")
    || rooms.find(option => option.value === preferredRoom)?.value || (rooms.length === 1 ? rooms[0].value : "");
  const visibleSlots = useMemo(() => (slots.data || []).filter(row => !customInterval || String(row.room || "") === room),
    [slots.data, customInterval, room]);
  const slotOptions = useMemo(
    () =>
      visibleSlots.map((item) => ({
        value: item.start_at,
        label: `${new Date(item.start_at).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", timeZone })} - ${new Date(item.end_at).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", timeZone })}`,
      })),
    [locale, visibleSlots, timeZone],
  );
  const matchedSlots = useMemo(() => {
    if (!requestedTime || date !== requestedDate) return [];
    const clock = new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone,
    });
    return slotOptions.filter(option => clock.format(new Date(option.value)) === requestedTime);
  }, [date, requestedDate, requestedTime, slotOptions, timeZone]);
  const slot = customInterval
    ? visibleSlots.find(row => localTime.format(new Date(row.start_at)) === preferredTime)?.start_at || ""
    : chosenSlot === null && matchedSlots.length === 1
    ? matchedSlots[0].value
    : slotOptions.find(option => option.value === chosenSlot)?.value || "";
  const selectedSlot = visibleSlots.find(item => item.start_at === slot);
  const unchanged = customInterval && selectedSlot && Date.parse(selectedSlot.start_at) === Date.parse(currentAppointment.start_at)
    && Date.parse(selectedSlot.end_at) === Date.parse(currentAppointment.end_at) && Number(resource) === currentAppointment.resource
    && Number(branch.branchId) === currentAppointment.branch && room === preferredRoom;
  const dateTime = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone });
  const clock = new Intl.DateTimeFormat(locale, { timeStyle: "short", timeZone });
  const formatInterval = (start: string, end: string) => {
    const sameDate = dateInTimeZone(start, timeZone) === dateInTimeZone(end, timeZone);
    return `${dateTime.format(new Date(start))} – ${(sameDate ? clock : dateTime).format(new Date(end))}`;
  };

  const actions = (
    <div className="flex justify-end gap-2 max-sm:[&_button]:min-h-11">
      <Button type="button" variant="secondary" disabled={isSubmitting} onClick={onCancel}>
        {t("common.cancel")}
      </Button>
      <Button form={formId} data-testid="appointment-reschedule-submit" type="submit" isLoading={isSubmitting} disabled={!canReschedule || !!unchanged || !durationValid || slots.isFetching || refreshing || refreshRequired || !branch.ready || !selectedSlot || !resource || slots.isError}>
        {t(editSchedule ? "common.save" : "appointments.reschedule")}
      </Button>
    </div>
  );
  return (
    <form
      id={formId}
      data-testid="appointment-reschedule-form"
      className={editSchedule ? "space-y-3" : "space-y-4"}
      onSubmit={async (event) => {
        event.preventDefault();
        if (!canReschedule || saving.current || isSubmitting || refreshing || refreshRequired || unchanged || !durationValid || slots.isFetching) return;
        if (!branch.ready || !resource || !selectedSlot || slots.isError) {
          setSubmitError(t("appointment.selectSlotError"));
          return;
        }
        setSubmitError(null);
        saving.current = true;
        try {
          await onSubmit({
            start_at: selectedSlot.start_at,
            expected_updated_at: expectedVersion,
            expected_end_at: selectedSlot.end_at,
            ...(useServiceDuration ? { use_service_duration: true } : {}),
            ...(customInterval ? { duration_minutes: minutes, ...(selectedSlot.room ? { room: selectedSlot.room } : {}) } : {}),
            ...(branch.branchId ? { branch: Number(branch.branchId) } : {}),
            resource: resource ? Number(resource) : null,
            reason: reason.trim(),
          });
        } catch (error) {
          const { category } = normalizeAppError(error);
          setRefreshRequired(["conflict", "offline", "temporary", "internal"].includes(category));
          setSubmitError(getRecoverableMessage(error));
        } finally {
          saving.current = false;
        }
      }}
    >
      {branch.error && <ErrorState error={branch.error} />}
      {branch.requiresSelection && <Select label={t("branches.branch")} value={branch.branchId} portal={editSchedule}
        disabled={isSubmitting} onChange={(event) => {
          branch.setBranchId(event.target.value);
          setSlot(customInterval ? null : "");
          setChosenRoom("");
          setSubmitError(null);
        }} options={[{ value: "", label: t("branches.choose") }, ...branch.branches.map((item) => ({
          value: item.id, label: [item.name, item.address].filter(Boolean).join(" · "),
        }))]} />}
      {!branch.loading && !branch.error && branch.enabled && !branch.branches.length && <ErrorState message={t("branches.noBookable")} />}
      <dl className="grid gap-3 rounded-card border border-platforma-border bg-surface-muted p-3 text-sm sm:grid-cols-2" aria-live="polite">
        <div><dt className="text-platforma-subtle">{t("appointments.currentInterval")}</dt>
          <dd className="font-semibold">{formatInterval(currentAppointment.start_at, currentAppointment.end_at)}</dd>
          {editSchedule && <dd>{[currentAppointment.resource_name, originalRoom?.resource_name].filter(Boolean).join(" · ")}</dd>}</div>
        <div><dt className="text-platforma-subtle">{t("appointments.newInterval")}</dt>
          <dd className="font-semibold">{selectedSlot ? formatInterval(selectedSlot.start_at, selectedSlot.end_at) : "—"}</dd>
          {editSchedule && selectedSlot && <dd>{[activeResources.find(row => row.id === Number(resource))?.name, selectedSlot.room_name].filter(Boolean).join(" · ")}</dd>}</div>
      </dl>
      {!canReschedule && <ErrorState message={`${t("actions.errorInvalidTransition")} ${t("appointment.status")}: ${t(`status.${currentAppointment.status}`)}`} />}
      <div className="grid gap-3 sm:grid-cols-2 [&_[data-calendar-trigger]]:w-full">
        {editSchedule ? <DateRangePicker range={false} label={t("appointment.date")} allowClear={false}
          today={todayInTimeZone(timeZone)} min={todayInTimeZone(timeZone)} value={{ from: date, to: date }}
          disabled={isSubmitting} onChange={value => { setDate(value.from); setSubmitError(null); }} /> : <Input
          data-testid="appointment-reschedule-date"
          label={t("appointment.date")}
          type="date"
          value={date}
          onChange={(event) => {
            setDate(event.target.value);
            setSlot("");
          }}
        />}
        <Select
          data-testid="appointment-reschedule-resource"
          label={t(editSchedule ? "medical.booking.draft.doctor" : "appointment.resource")}
          portal={editSchedule} disabled={isSubmitting}
          value={resource}
          onChange={(event) => {
            setResource(event.target.value);
            if (!customInterval) setSlot("");
            setChosenRoom("");
            setSubmitError(null);
          }}
          options={[{ value: "", label: t("appointment.selectSpecialist") }, ...activeResources.map((item) => ({ value: String(item.id), label: item.name }))]}
        />
      </div>
      {serviceId !== null && <label className="flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" checked={useServiceDuration} disabled={isSubmitting || !canReschedule}
          onChange={event => { setUseServiceDuration(event.target.checked); setSlot(""); if (!refreshRequired) setSubmitError(null); }} />
        {t("appointments.useServiceDuration")}
      </label>}
      {customInterval && <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Input type="number" data-testid="booking-edit-duration" label={t("medical.booking.schedule.duration")}
          min={15} max={1425} step={15} value={duration} disabled={isSubmitting} required
          onChange={event => { setDuration(event.target.value); setSubmitError(null); }}
          error={durationValid ? undefined : t("medical.booking.schedule.step")} />
        <Select label={t("calendar.shiftRoom")} data-testid="booking-edit-room" portal
          value={room} disabled={!rooms.length || slots.isFetching || isSubmitting}
          onChange={event => { setChosenRoom(event.target.value); setSubmitError(null); }}
          options={room ? rooms : [{ value: "", label: t(slots.isFetching ? "common.loading" : rooms.length ? "medical.booking.schedule.chooseRoom" :
            slots.data?.length ? "medical.booking.schedule.noRoom" : "appointments.noSlots") }, ...rooms]} />
      </div>}
      {slots.isLoading ? <LoadingState /> : null}
      {!slots.isLoading && durationValid ? (
        <Select
          data-testid="appointment-reschedule-slot"
          label={t("appointment.time")}
          portal={editSchedule} disabled={isSubmitting || !slotOptions.length}
          value={slot}
          onChange={(event) => {
            const value = event.target.value;
            setSlot(customInterval && value ? localTime.format(new Date(value)) : value);
            setSubmitError(null);
          }}
          options={[{ value: "", label: slotOptions.length ? t("appointments.selectNewSlot") : t(customInterval && rooms.length && !room ? "medical.booking.schedule.chooseRoom" : "appointments.noSlots") }, ...slotOptions]}
        />
      ) : null}
      {customInterval && <p className="text-sm text-platforma-subtle">{t("medical.booking.schedule.shiftHint")}</p>}
      <Textarea label={t("appointments.rescheduleReason")} value={reason} disabled={isSubmitting} className={editSchedule ? "min-h-16" : undefined} rows={editSchedule ? 2 : undefined} onChange={(event) => setReason(event.target.value)} placeholder={t("appointments.rescheduleReasonPlaceholder")} />
      {submitError || slots.error ? (
        <ErrorState
          inFlow
          message={submitError || getRecoverableMessage(slots.error)}
          action={<Button type="button" variant="secondary" isLoading={refreshing} onClick={async () => {
            setRefreshing(true);
            try {
              const current = await appointmentsApi.get(appointment.id);
              setRefreshedAppointment(current);
              await refreshAppointmentQueries(queryClient, current);
              setDate(dateInTimeZone(current.start_at, timeZone));
              setDuration(scheduleDuration(current));
              setChosenRoom("");
              setResource(current.resource ? String(current.resource) : "");
              branch.setBranchId(current.branch ? String(current.branch) : "");
              setExpectedVersion(current.updated_at);
              setUseServiceDuration(false);
              setSlot(editSchedule ? null : "");
              setRefreshRequired(false);
              setSubmitError(null);
              await slots.refetch();
            } catch (error) {
              setSubmitError(getRecoverableMessage(error));
            } finally {
              setRefreshing(false);
            }
          }}>{t("common.refresh")}</Button>}
        />
      ) : null}
      {footerTarget ? createPortal(actions, footerTarget) : actions}
    </form>
  );
}
