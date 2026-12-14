import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarClock, Check, CircleCheck, CircleX, MoreHorizontal, UserX } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { appointmentsApi } from "../../../api/appointments";
import { resourcesApi } from "../../../api/resources";
import { useAuth } from "../../../features/auth/AuthProvider";
import { refreshAppointmentQueries } from "../../../lib/appointmentCache";
import { useI18n } from "../../../lib/i18n";
import type { CrmCardPayload } from "../../../types";
import { useActionConfirm } from "../../actions/ActionConfirmProvider";
import { AppointmentRescheduleForm } from "../../forms/AppointmentRescheduleForm";
import { useNotification } from "../../notifications/NotificationProvider";
import { ActionMenu, type ActionMenuItem } from "../../ui/ActionMenu";
import { Button } from "../../ui/Button";
import { Modal } from "../../ui/Modal";
import { Select } from "../../ui/Select";
import { ErrorState, LoadingState } from "../../ui/StateViews";
import { Textarea } from "../../ui/Textarea";

type StatusAction = "confirm" | "complete" | "cancel" | "no_show";
const labels = { confirm: "appointment.actionConfirm", complete: "appointment.actionComplete", cancel: "appointment.actionCancel", no_show: "appointment.actionNoShow" };

export function AppointmentCardActions({ data, timeZone, disabled, onPendingChange, secondaryPrimary = false, allowAdministrativeCompletion = true, showScheduleAction = false, scheduleActionTarget, bookingStatus = false, visitAction, onScheduleSaved }: {
  data: CrmCardPayload; timeZone: string; disabled: boolean; onPendingChange: (value: boolean) => void; secondaryPrimary?: boolean;
  allowAdministrativeCompletion?: boolean;
  showScheduleAction?: boolean;
  bookingStatus?: boolean;
  visitAction?: ReactNode;
  scheduleActionTarget?: HTMLElement | null;
  onScheduleSaved?: (updated: NonNullable<CrmCardPayload["appointment"]>) => void;
}) {
  const appointment = data.appointment!;
  const { user } = useAuth();
  const { t } = useI18n();
  const cache = useQueryClient();
  const notify = useNotification();
  const confirm = useActionConfirm();
  const [reasonAction, setReasonAction] = useState<StatusAction | null>(null);
  const [reason, setReason] = useState("");
  const [version, setVersion] = useState(appointment.updated_at);
  const [reschedule, setReschedule] = useState(false);
  const [rescheduleDirty, setRescheduleDirty] = useState(false);
  const [reschedulePending, setReschedulePending] = useState(false);
  const [rescheduleFooter, setRescheduleFooter] = useState<HTMLDivElement | null>(null);
  const busy = useRef(false);
  const closing = useRef(false);
  const resources = useQuery({ queryKey: ["resources", "appointment-card", appointment.business, user?.id], queryFn: resourcesApi.options, enabled: reschedule });
  const allowed = (id: string) => !appointment.is_archived && (id !== "complete" || allowAdministrativeCompletion) &&
    data.available_action_details?.some(action => action.id === id && action.allowed) === true;
  const mutation = useMutation({
    mutationFn: ({ action, reason, version }: { action: StatusAction; reason?: string; version: string }) => {
      if (action === "confirm") return appointmentsApi.confirm(appointment.id, version);
      if (action === "complete") return appointmentsApi.complete(appointment.id, version, reason);
      if (action === "cancel") return appointmentsApi.cancel(appointment.id, { reason: reason || "", expected_updated_at: version });
      return appointmentsApi.noShow(appointment.id, { reason: reason || "", expected_updated_at: version });
    },
    onSuccess: async updated => {
      await refreshAppointmentQueries(cache, updated);
      setReasonAction(null); setReason("");
      notify({ message: t("common.saved"), tone: "success" });
    },
  });
  // The parent cannot close or change entity underneath a nested action form.
  useEffect(() => { onPendingChange(mutation.isPending || reschedulePending || reschedule || !!reasonAction); return () => onPendingChange(false); }, [mutation.isPending, reschedulePending, reschedule, reasonAction, onPendingChange]);
  async function closeNested(kind: "reason" | "reschedule") {
    if (busy.current || mutation.isPending || closing.current) return;
    if (kind === "reason" ? !!reason.trim() : rescheduleDirty) {
      closing.current = true;
      const result = await confirm({ title: t("taskWorkspace.discardTitle"), confirmLabel: t("taskWorkspace.discard"), cancelLabel: t("taskWorkspace.keepEditing"), tone: "warning" });
      closing.current = false;
      if (!result.confirmed) return;
    }
    if (kind === "reason") { setReasonAction(null); setReason(""); mutation.reset(); }
    else { setReschedule(false); setRescheduleDirty(false); }
  }
  function act(action: StatusAction) {
    if (disabled || mutation.isPending || !allowed(action)) return;
    mutation.reset();
    if (action === "cancel" || action === "no_show" || (action === "complete" && Date.now() < Date.parse(appointment.end_at))) {
      setVersion(appointment.updated_at); setReason(""); setReasonAction(action);
    } else mutation.mutate({ action, version: appointment.updated_at });
  }
  const primary = allowed("confirm") ? "confirm" : allowed("complete") ? "complete" : null;
  const menu: ActionMenuItem[] = [];
  const canReschedule = allowed("reschedule") && (!onScheduleSaved || !appointment.visit_status);
  if (canReschedule && !showScheduleAction && !scheduleActionTarget) menu.push({ key: "reschedule", label: t("appointments.reschedule"), icon: CalendarClock, onSelect: () => setReschedule(true) });
  if (primary !== "complete" && allowed("complete")) menu.push({ key: "complete", label: t(labels.complete), icon: CircleCheck, onSelect: () => act("complete") });
  const statusSheet = bookingStatus && !menu.length && reasonAction !== "complete";
  const statusOptions = (["no_show", "cancel"] as const).filter(allowed).map(action => ({
    value: action, label: t(action === "cancel" && bookingStatus ? "booking.cancelRecord" : labels[action]),
  }));
  if (!statusSheet) for (const { value, label } of statusOptions) {
    menu.push({ key: value, label, icon: value === "cancel" ? CircleX : UserX, tone: "warning", onSelect: () => act(value) });
  }
  const error = mutation.error ? <ErrorState error={mutation.error} action={<Button variant="secondary" onClick={async () => {
    try { const current = await appointmentsApi.get(appointment.id); await refreshAppointmentQueries(cache, current); setVersion(current.updated_at); mutation.reset(); }
    catch { /* Retain the original error and draft until refresh succeeds. */ }
  }}>{t("common.refresh")}</Button>} /> : null;
  const scheduleAction = canReschedule && <Button variant="secondary" size="sm" disabled={disabled || mutation.isPending} onClick={() => setReschedule(true)}>
    <CalendarClock size={17} aria-hidden />{t(showScheduleAction ? "booking.slot" : scheduleActionTarget ? "appointments.reschedule" : onScheduleSaved ? "medical.booking.schedule.edit" : "medical.page.changeVisitSchedule")}
  </Button>;
  const reasonButtons = <div className={statusSheet ? "flex flex-wrap items-center justify-between gap-1.5" : "flex justify-end gap-2"}>
    <Button type="button" variant="secondary" disabled={mutation.isPending} onClick={() => void closeNested("reason")}>
      {t(statusSheet ? "booking.cancelEntry" : "common.cancel")}
    </Button>
    <Button type="button" variant={statusSheet ? "primary" : "warning"} disabled={!reason.trim() || !reasonAction || !allowed(reasonAction) || (statusSheet && disabled)}
      isLoading={mutation.isPending} onClick={() => reasonAction && mutation.mutate({ action: reasonAction, reason: reason.trim(), version })}>
      {statusSheet ? t(labels.confirm) : reasonAction && t(labels[reasonAction])}
    </Button>
  </div>;
  return <div className="space-y-3">
    <div className="flex flex-wrap gap-2">
      {primary && <Button variant={secondaryPrimary ? "secondary" : "primary"} disabled={disabled} isLoading={mutation.isPending} onClick={() => act(primary)}><Check size={17} />{t(labels[primary])}</Button>}
      {scheduleActionTarget ? createPortal(scheduleAction, scheduleActionTarget) : showScheduleAction && scheduleAction}
      {visitAction}
      {statusSheet ? statusOptions.length > 0 && <Button type="button" variant="secondary" size="sm" className="visit-other"
        aria-haspopup="dialog" disabled={disabled || mutation.isPending} onClick={() => act(statusOptions[0].value)}>
        <MoreHorizontal size={16} aria-hidden />{t("booking.moreActions")}
      </Button> : !!menu.length && <ActionMenu label={t(visitAction ? "booking.moreActions" : "clients.card.actions")}
        triggerContent={visitAction ? <><MoreHorizontal size={16} aria-hidden />{t("booking.moreActions")}</> : undefined}
        triggerClassName={visitAction ? "visit-other" : undefined} items={menu} disabled={disabled || mutation.isPending} overlay="modal" />}
    </div>
    {!reasonAction && error}
    <Modal open={!!reasonAction} title={statusSheet ? t("booking.changeStatus") : reasonAction ? t(labels[reasonAction]) : ""}
      onClose={() => void closeNested("reason")} testId={statusSheet ? "appointment-status-reason" : undefined}
      className={statusSheet ? "booking-reason-sheet booking-status-sheet" : undefined}
      backdropClassName={statusSheet ? "p-3" : undefined} fitVisualViewport={statusSheet} closeOnBackdrop={statusSheet ? false : undefined}
      footer={statusSheet ? reasonButtons : undefined}>
      <div className={statusSheet ? "grid gap-[13px]" : "space-y-4"} data-testid={statusSheet ? undefined : "appointment-status-reason"}>
        {statusSheet && <Select portal label={t("booking.statusChoice")} options={statusOptions} value={reasonAction || ""}
          disabled={mutation.isPending || !statusOptions.length} onChange={event => {
            const next = statusOptions.find(item => item.value === event.target.value);
            if (next) setReasonAction(next.value);
          }} />}
        <Textarea required={statusSheet} label={statusSheet ? t("appointments.statusReason") + " *"
          : t(reasonAction === "complete" ? "records.earlyCompletion" : "appointments.statusReason")}
          value={reason} disabled={mutation.isPending} onChange={event => setReason(event.target.value)} />
        {error}
        {!statusSheet && reasonButtons}
      </div>
    </Modal>
    <Modal open={reschedule} title={t(onScheduleSaved ? "medical.booking.schedule.title" : "appointments.rescheduleTitle")}
      footer={onScheduleSaved && resources.data && <div ref={setRescheduleFooter} className="w-full" />}
      fitVisualViewport onClose={() => void closeNested("reschedule")}>
      {resources.isPending ? <LoadingState /> : resources.error ? <ErrorState error={resources.error} onReadRetry={() => resources.refetch({ cancelRefetch: false })} retrying={resources.isFetching} /> : <AppointmentRescheduleForm footerTarget={rescheduleFooter} editSchedule={!!onScheduleSaved} appointment={appointment} businessId={appointment.business} resources={resources.data || []} timeZone={timeZone} isSubmitting={reschedulePending} onDirtyChange={setRescheduleDirty} onCancel={() => void closeNested("reschedule")} onSubmit={async payload => {
        if (busy.current) return;
        busy.current = true; setReschedulePending(true);
        try {
          const updated = await appointmentsApi.reschedule({ id: appointment.id, payload });
          await refreshAppointmentQueries(cache, updated);
          setReschedule(false);
          setRescheduleDirty(false);
          onScheduleSaved?.(updated);
          notify({ message: t("appointments.rescheduledNotice"), tone: "success" });
        }
        finally { busy.current = false; setReschedulePending(false); }
      }} />}
    </Modal>
  </div>;
}
