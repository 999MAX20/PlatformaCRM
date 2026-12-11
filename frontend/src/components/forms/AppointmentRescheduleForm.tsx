import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";

import { appointmentsApi, type AppointmentReschedulePayload } from "../../api/appointments";
import { normalizeAppError } from "../../api/appError";
import { dateInTimeZone, todayInTimeZone } from "../../lib/format";
import { refreshAppointmentQueries } from "../../lib/appointmentCache";
import { useI18n } from "../../lib/i18n";
import { useBranchBooking } from "../../hooks/useBranchBooking";
import type { Appointment, Id, Resource } from "../../types";
import { useActionFeedback } from "../actions/useActionFeedback";
import { Button } from "../ui/Button";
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
}) {
  const { t, language } = useI18n();
  const queryClient = useQueryClient();
  const [refreshedAppointment, setRefreshedAppointment] = useState<Appointment | null>(null);
  const currentAppointment = refreshedAppointment || appointment;
  const canReschedule = !currentAppointment.is_archived && ["created", "confirmed", "rescheduled"].includes(currentAppointment.status);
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
  const saving = useRef(false);
  const [reason, setReason] = useState("");
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [refreshRequired, setRefreshRequired] = useState(false);
  useEffect(() => {
    onDirtyChange?.(date !== initialDate || resource !== (appointment.resource ? String(appointment.resource) : "") || !!chosenSlot || !!reason || useServiceDuration || String(branch.branchId || "") !== String(appointment.branch || ""));
    return () => onDirtyChange?.(false);
  }, [date, initialDate, resource, chosenSlot, reason, useServiceDuration, branch.branchId, appointment.resource, appointment.branch, onDirtyChange]);
  const serviceId = appointment.service;
  const activeResources = resources.filter((item) => item.is_active && !item.retired_at && item.resource_type === "staff" && (!branch.enabled || branch.catalog?.assignments.some((assignment) =>
    assignment.resource === item.id && (serviceId === null ? assignment.is_active : assignment.service_ids.includes(serviceId)))));
  useEffect(() => {
    if (branch.ready && branch.enabled && !branch.catalog?.assignments.some((item) => item.resource === Number(resource) &&
        (serviceId === null ? item.is_active : item.service_ids.includes(serviceId)))) setResource("");
  }, [branch.ready, branch.enabled, branch.catalog, resource, serviceId]);

  const slots = useQuery({
    queryKey: ["available-slots", businessId, appointment.service, resource, date, "reschedule", appointment.id, branch.branchId, expectedVersion, useServiceDuration],
    queryFn: () =>
      appointmentsApi.availableSlots({
        business_id: businessId,
        branch_id: branch.branchId ? Number(branch.branchId) : "",
        service_id: appointment.service,
        resource_id: resource ? Number(resource) : "",
        date,
        exclude_appointment_id: appointment.id,
        duration_mode: useServiceDuration ? "service" : "preserve",
      }),
    enabled: Boolean(canReschedule && branch.ready && businessId && resource && date),
  });

  const slotOptions = useMemo(
    () =>
      (slots.data || []).map((item) => ({
        value: item.start_at,
        label: `${new Date(item.start_at).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", timeZone })} - ${new Date(item.end_at).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", timeZone })}`,
      })),
    [locale, slots.data, timeZone],
  );
  const matchedSlots = useMemo(() => {
    if (!requestedTime || date !== requestedDate) return [];
    const clock = new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone,
    });
    return slotOptions.filter(option => clock.format(new Date(option.value)) === requestedTime);
  }, [date, requestedDate, requestedTime, slotOptions, timeZone]);
  const slot = chosenSlot === null && matchedSlots.length === 1
    ? matchedSlots[0].value
    : slotOptions.find(option => option.value === chosenSlot)?.value || "";
  const selectedSlot = slots.data?.find(item => item.start_at === slot);
  const dateTime = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone });
  const clock = new Intl.DateTimeFormat(locale, { timeStyle: "short", timeZone });
  const formatInterval = (start: string, end: string) => {
    const sameDate = dateInTimeZone(start, timeZone) === dateInTimeZone(end, timeZone);
    return `${dateTime.format(new Date(start))} – ${(sameDate ? clock : dateTime).format(new Date(end))}`;
  };

  return (
    <form
      data-testid="appointment-reschedule-form"
      className="space-y-4"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!canReschedule || saving.current || isSubmitting || refreshing || refreshRequired) return;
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
      {branch.requiresSelection && <Select label={t("branches.branch")} value={branch.branchId} onChange={(event) => { branch.setBranchId(event.target.value); setSlot(""); }} options={[{ value: "", label: t("branches.choose") }, ...branch.branches.map((item) => ({ value: item.id, label: `${item.name} · ${item.address}` }))]} />}
      {!branch.loading && !branch.error && branch.enabled && !branch.branches.length && <ErrorState message={t("branches.noBookable")} />}
      <dl className="grid gap-3 rounded-card border border-platforma-border bg-surface-muted p-3 text-sm sm:grid-cols-2" aria-live="polite">
        <div><dt className="text-platforma-subtle">{t("appointments.currentInterval")}</dt>
          <dd className="font-semibold">{formatInterval(currentAppointment.start_at, currentAppointment.end_at)}</dd></div>
        <div><dt className="text-platforma-subtle">{t("appointments.newInterval")}</dt>
          <dd className="font-semibold">{selectedSlot ? formatInterval(selectedSlot.start_at, selectedSlot.end_at) : "—"}</dd></div>
      </dl>
      {!canReschedule && <ErrorState message={`${t("actions.errorInvalidTransition")} ${t("appointment.status")}: ${t(`status.${currentAppointment.status}`)}`} />}
      <div className="grid gap-3 sm:grid-cols-2">
        <Input
          data-testid="appointment-reschedule-date"
          label={t("appointment.date")}
          type="date"
          value={date}
          onChange={(event) => {
            setDate(event.target.value);
            setSlot("");
          }}
        />
        <Select
          data-testid="appointment-reschedule-resource"
          label={t("appointment.resource")}
          value={resource}
          onChange={(event) => {
            setResource(event.target.value);
            setSlot("");
          }}
          options={[{ value: "", label: t("appointment.selectSpecialist") }, ...activeResources.map((item) => ({ value: String(item.id), label: item.name }))]}
        />
      </div>
      {serviceId !== null && <label className="flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" checked={useServiceDuration} disabled={isSubmitting || !canReschedule}
          onChange={event => { setUseServiceDuration(event.target.checked); setSlot(""); if (!refreshRequired) setSubmitError(null); }} />
        {t("appointments.useServiceDuration")}
      </label>}
      {slots.isLoading ? <LoadingState /> : null}
      {!slots.isLoading ? (
        <Select
          data-testid="appointment-reschedule-slot"
          label={t("appointment.time")}
          value={slot}
          onChange={(event) => setSlot(event.target.value)}
          options={[{ value: "", label: slotOptions.length ? t("appointments.selectNewSlot") : t("appointments.noSlots") }, ...slotOptions]}
        />
      ) : null}
      <Textarea label={t("appointments.rescheduleReason")} value={reason} onChange={(event) => setReason(event.target.value)} placeholder={t("appointments.rescheduleReasonPlaceholder")} />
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
              setResource(current.resource ? String(current.resource) : "");
              branch.setBranchId(current.branch ? String(current.branch) : "");
              setExpectedVersion(current.updated_at);
              setUseServiceDuration(false);
              setSlot("");
              setRefreshRequired(false);
              setSubmitError(null);
            } catch (error) {
              setSubmitError(getRecoverableMessage(error));
            } finally {
              setRefreshing(false);
            }
          }}>{t("common.refresh")}</Button>}
        />
      ) : null}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" disabled={isSubmitting} onClick={onCancel}>
          {t("common.cancel")}
        </Button>
        <Button data-testid="appointment-reschedule-submit" type="submit" isLoading={isSubmitting} disabled={!canReschedule || refreshing || refreshRequired || !branch.ready || !selectedSlot || !resource || slots.isError}>
          {t("appointments.reschedule")}
        </Button>
      </div>
    </form>
  );
}
