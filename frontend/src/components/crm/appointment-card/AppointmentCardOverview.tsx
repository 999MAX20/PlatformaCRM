import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { appointmentsApi, type AppointmentUpdatePayload } from "../../../api/appointments";
import { branchesApi } from "../../../api/branches";
import { AppointmentPlanPanel } from "../../../features/calendar/AppointmentPlanPanel";
import { refreshAppointmentQueries } from "../../../lib/appointmentCache";
import { formatDateTime } from "../../../lib/format";
import { useI18n } from "../../../lib/i18n";
import type { BookingProfile, CrmCardPayload } from "../../../types";
import { useAuth } from "../../../features/auth/AuthProvider";
import { useNotification } from "../../notifications/NotificationProvider";
import { Button } from "../../ui/Button";
import { Input } from "../../ui/Input";
import { BookingCatalogPicker } from "../../forms/BookingCatalogPicker";
import { BookingLinksFields, BookingPatientStatus } from "../../forms/BookingProfileFields";
import { ErrorState } from "../../ui/StateViews";
import { Textarea } from "../../ui/Textarea";
import { formatTimelineEventText } from "../drawers/timelineHelpers";

export function AppointmentNotesEditor({ appointment, canEdit, onDirtyChange, onPendingChange, label, footer, onSavedAndClose, booking }: {
  appointment: NonNullable<CrmCardPayload["appointment"]>; canEdit: boolean;
  onDirtyChange: (value: boolean) => void; onPendingChange: (value: boolean) => void;
  label?: string; footer?: HTMLElement | null; onSavedAndClose?: () => void;
  booking?: { reasonTarget: HTMLElement | null; statusTarget: HTMLElement | null; canViewPatient: boolean;
    canEditPatientStatus: boolean; profileEnabled: boolean; source?: string; patientNote?: string; patientStatus?: string };
}) {
  const { t } = useI18n();
  const cache = useQueryClient();
  const notify = useNotification();
  const { user } = useAuth();
  const [draft, setDraft] = useState<string | null>(null);
  const [reason, setReason] = useState<string>();
  const [source, setSource] = useState<string>();
  const [patientNoteOpen, setPatientNoteOpen] = useState(false);
  const [bookingChanges, setBookingChanges] = useState<BookingProfile>({});
  const notes = draft ?? appointment.notes ?? "";
  const initialSource = appointment.booking_source ?? booking?.source ?? "";
  const visitReason = reason ?? appointment.booking_reason ?? "";
  const visitSource = source ?? initialSource;
  const initialProfile = appointment.booking_profile ?? {};
  const patientStatus = bookingChanges.patient_status ?? initialProfile.patient_status ?? booking?.patientStatus ?? "";
  const dirty = notes !== (appointment.notes || "") || visitReason !== (appointment.booking_reason || "") || visitSource !== initialSource ||
    Object.keys(bookingChanges).length > 0;
  const editDetails = canEdit && booking?.canViewPatient;
  const branch = useQuery({
    queryKey: ["booking-curators", appointment.business, appointment.branch, user?.id],
    queryFn: () => branchesApi.catalog(appointment.branch!), enabled: !!booking?.profileEnabled && !!editDetails && !!appointment.branch,
  });
  const invalid = !!editDetails && !appointment.service && !visitReason.trim();
  const mutation = useMutation({
    mutationFn: ({ payload }: { payload: AppointmentUpdatePayload; close?: boolean }) => appointmentsApi.update({ id: appointment.id, payload }),
    onSuccess: async (updated, { close }) => {
      await refreshAppointmentQueries(cache, updated); setDraft(null); setReason(undefined); setSource(undefined); setBookingChanges({});
      notify({ message: t("common.saved"), tone: "success" });
      if (close) onSavedAndClose?.();
    },
  });
  useEffect(() => { onDirtyChange(dirty); return () => onDirtyChange(false); }, [dirty, onDirtyChange]);
  useEffect(() => { onPendingChange(mutation.isPending); return () => onPendingChange(false); }, [mutation.isPending, onPendingChange]);
  const save = (close = false) => mutation.mutate({ close, payload: { notes,
    ...(reason !== undefined ? { booking_reason: visitReason } : {}),
    ...(source !== undefined ? { booking_source: visitSource } : {}),
    ...(Object.keys(bookingChanges).length ? { booking_profile: bookingChanges } : {}),
  } });
  const actions = canEdit && (!footer || dirty || mutation.isPending) && <div className="flex flex-wrap justify-end gap-1.5">
    {footer && onSavedAndClose && <Button size="sm" type="button" variant="secondary" disabled={!dirty || invalid || mutation.isPending}
      onClick={() => save(true)}>{t("calendar.saveAndClose")}</Button>}
    <Button size={footer ? "sm" : undefined} type="button" variant={footer && dirty ? "primary" : "secondary"} disabled={!dirty || invalid}
      isLoading={mutation.isPending} onClick={() => save()}>{t("clients.save")}</Button>
  </div>;
  const reasonField = editDetails ? <BookingCatalogPicker business={appointment.business} kind="reason" label={t("medical.booking.reason")}
    value={visitReason} onChange={setReason} disabled={mutation.isPending}
    error={invalid ? t("medical.booking.catalog.reasonRequired") : undefined} />
    : <Input label={t("medical.booking.reason")} value={visitReason} readOnly />;
  return <section className={booking ? "space-y-2" : "space-y-3"}>
      {booking?.canViewPatient && booking.reasonTarget && createPortal(reasonField, booking.reasonTarget)}
      {booking?.profileEnabled && booking.canViewPatient && booking.statusTarget && createPortal(<BookingPatientStatus business={appointment.business}
        value={patientStatus} disabled={mutation.isPending} onChange={canEdit && booking.canEditPatientStatus
          ? patient_status => setBookingChanges(current => ({ ...current, patient_status })) : undefined} />, booking.statusTarget)}
      {booking?.canViewPatient && (editDetails ? <BookingCatalogPicker business={appointment.business} kind="source" label={t("calendar.card.patientSource")}
        value={visitSource} onChange={setSource} disabled={mutation.isPending} />
        : <Input label={t("calendar.card.patientSource")} value={visitSource} readOnly />)}
      {booking?.profileEnabled && booking.canViewPatient && <BookingLinksFields business={appointment.business} patientId={appointment.client}
        curators={branch.error ? undefined : branch.data?.booking_curators} value={{ ...initialProfile, ...bookingChanges }} disabled={mutation.isPending}
        onChange={editDetails ? changes => setBookingChanges(current => ({ ...current, ...changes })) : undefined} />}
      {!!booking?.patientNote && <div role="group" aria-label={t("appointment.notes")} className="flex gap-1">
        <Button type="button" size="sm" variant={patientNoteOpen ? "ghost" : "secondary"} aria-pressed={!patientNoteOpen}
          onClick={() => setPatientNoteOpen(false)}>{label}</Button>
        <Button type="button" size="sm" variant={patientNoteOpen ? "secondary" : "ghost"} aria-pressed={patientNoteOpen}
          onClick={() => setPatientNoteOpen(true)}>{t("calendar.card.patientNotes")}</Button>
      </div>}
      {patientNoteOpen ? <Textarea rows={2} className="min-h-14 py-1.5 min-[1080px]:!min-h-12" aria-label={t("calendar.card.patientNotes")} value={booking?.patientNote || ""} readOnly />
        : <Textarea rows={booking ? 2 : undefined} className={booking ? "min-h-14 py-1.5 min-[1080px]:!min-h-12" : undefined}
          label={booking?.patientNote ? undefined : label ?? t("appointment.notes")} aria-label={label ?? t("appointment.notes")}
          value={notes} readOnly={!canEdit} disabled={mutation.isPending} onChange={event => setDraft(event.target.value)} />}
      {footer === undefined ? actions : footer && createPortal(actions, footer)}
      {mutation.error && <ErrorState error={mutation.error} action={<Button variant="secondary" disabled={invalid} onClick={() => save(mutation.variables?.close)}>{t("common.retry")}</Button>} />}
    </section>;
}

export function AppointmentCardOverview({ data, timeZone, canEdit, onDirtyChange, onPendingChange, onHistory }: {
  data: CrmCardPayload; timeZone: string; canEdit: boolean;
  onDirtyChange: (value: boolean) => void; onPendingChange: (value: boolean) => void; onHistory: () => void;
}) {
  const appointment = data.appointment!;
  const { t, language } = useI18n();
  return <div className="space-y-6">
    <AppointmentNotesEditor appointment={appointment} canEdit={canEdit} onDirtyChange={onDirtyChange} onPendingChange={onPendingChange} />
    <AppointmentPlanPanel appointment={appointment} timeZone={timeZone} />
    <section><div className="mb-3 flex items-center justify-between gap-3"><h3 className="font-semibold">{t("clients.card.activity")}</h3><Button variant="ghost" onClick={onHistory}>{t("crmCard.timeline")}</Button></div>
      {data.timeline.length ? <ol className="space-y-4 border-l border-platforma-border pl-4">{data.timeline.slice(0, 3).map(event => <li key={event.id} className="relative before:absolute before:-left-[21px] before:top-2 before:h-2 before:w-2 before:rounded-full before:bg-platforma-subtle">
        <p className="whitespace-pre-wrap break-words text-sm font-medium">{event.event_type === "visit_plan_changed" ? formatTimelineEventText(event, t) : event.text || event.event_type}</p>
        <time className="text-xs text-platforma-subtle">{formatDateTime(event.created_at, timeZone, true, language)}</time>
      </li>)}</ol> : <p className="text-sm text-platforma-subtle">{t("crmCard.emptyTimelineText")}</p>}
    </section>
  </div>;
}
