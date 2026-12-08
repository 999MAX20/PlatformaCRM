import { ArrowLeft, ArrowRight, ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { Link } from "react-router";
import { Button } from "../../../components/ui/Button";
import { Select } from "../../../components/ui/Select";
import { Dialog } from "../../../components/ui/Overlay";
import { ErrorState, LoadingState } from "../../../components/ui/StateViews";
import type { Appointment, Client, Resource, Service, Task } from "../../../types";
import type { CalendarTranslate } from "../calendarTypes";
import { formatPickerDate, shiftDateValue } from "../calendarUtils";
import { CalendarAppointmentPreview, CalendarTaskPreview } from "./CalendarAppointmentCards";
import { useCalendarCustomLabels } from "./useCalendarCustomLabels";

export function CalendarDayInspector({ open, loading, error, onRetry, canViewTasks, date, locale, timeZone, dayAppointments, dayTasks, clientById, serviceById, resourceById, selectedAppointmentId, children, canCreate, hoursLabel, hoursUrl, availableSlots, branchId, branches, onBranchChange, onClose, onBack, onDayChange, onBooking, onSelectAppointment, onOpenCard, t }: {
  open: boolean; loading: boolean; canViewTasks: boolean; date: string; locale: string; timeZone: string; dayAppointments: Appointment[]; dayTasks: Task[];
  error?: unknown; onRetry?: () => void;
  clientById: Map<number, Client>; serviceById: Map<number, Service>; resourceById: Map<number, Resource>;
  selectedAppointmentId: number | null; children?: ReactNode; canCreate: boolean; hoursLabel: string;
  hoursUrl?: string; availableSlots?: number; onClose: () => void; onBack: () => void;
  branchId: string; branches: { id: number; name: string }[]; onBranchChange: (value: string) => void;
  onDayChange: (date: string) => void; onBooking: (date: string) => void;
  onSelectAppointment: (appointment: Appointment) => void; onOpenCard: (appointment: Appointment) => void; t: CalendarTranslate;
}) {
  const content = useRef<HTMLDivElement>(null);
  const customFields = useCalendarCustomLabels(dayAppointments, open && !selectedAppointmentId);
  const back = useRef<HTMLButtonElement>(null);
  const previous = useRef<number | null>(null);
  const hasAppointments = dayAppointments.length > 0;
  const hasTasks = canViewTasks && dayTasks.length > 0;
  const emptyDay = !loading && !error && !selectedAppointmentId && !hasAppointments && !hasTasks;
  const newBooking = canCreate ? <Button onClick={() => onBooking(date)}><Plus size={16} />{t("calendar.newBooking")}</Button> : null;
  useEffect(() => {
    if (selectedAppointmentId) back.current?.focus();
    else if (previous.current) content.current?.querySelector<HTMLButtonElement>(`[data-appointment-id="${previous.current}"]`)?.focus();
    previous.current = selectedAppointmentId;
  }, [selectedAppointmentId]);
  return <Dialog open={open} onClose={onClose} size="xl" title={formatPickerDate(date, locale)} testId="calendar-day-inspector"
    bodyClassName="!flex flex-col !overflow-hidden !bg-surface-card !p-0"
    headerActions={<>
        <Button variant="ghost" size="icon" aria-label={t("calendar.previousDay")} onClick={() => onDayChange(shiftDateValue(date, -1))}><ChevronLeft size={18} /></Button>
        <Button variant="ghost" size="icon" aria-label={t("calendar.nextDay")} onClick={() => onDayChange(shiftDateValue(date, 1))}><ChevronRight size={18} /></Button>
    </>}>
    {(selectedAppointmentId || branches.length > 1 || (!emptyDay && (branches.length === 1 || hoursLabel))) ? <div className="shrink-0 border-b border-platforma-border px-4 py-3 sm:px-6">
      {selectedAppointmentId ? <Button ref={back} variant="ghost" size="sm" onClick={onBack}><ArrowLeft size={16} />{t("common.back")}</Button> : null}
      {branches.length > 1 ? <div className="mt-3"><Select label={t("branches.branch")} value={branchId}
        options={[{ value: "", label: t("branches.all") }, ...branches.map(branch => ({ value: String(branch.id), label: branch.name }))]}
        onChange={event => onBranchChange(event.target.value)} /></div> : !emptyDay && branches.length === 1 ? <p className="text-sm font-semibold text-platforma-text">{branches[0].name}</p> : null}
      {!emptyDay && hoursLabel && <p className="mt-1 text-xs text-platforma-muted">{hoursLabel}</p>}
    </div> : null}
    <div ref={content} className="min-h-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6">
      {error ? <ErrorState error={error} action={onRetry && <Button onClick={onRetry}>{t("common.retry")}</Button>} /> : loading ? <LoadingState /> : selectedAppointmentId ? children : emptyDay ? (
        <div className="space-y-4">
          <p className="text-sm text-platforma-text">{t("calendar.dayEmpty")}</p>
          {newBooking}
        </div>
      ) : <>
        <div className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm font-semibold text-platforma-text">
          {hasAppointments && <span>{t("calendar.bookings")}: {dayAppointments.length}</span>}
          {hasTasks && <span>{t("calendar.tasksToday")}: {dayTasks.length}</span>}
          {Boolean(availableSlots) && <span>{t("calendar.openSlots")}: {availableSlots}</span>}
        </div>
        <div className="mb-6 flex flex-wrap items-center gap-3">
          {newBooking}
          {hoursUrl && <Link className="platforma-focus-ring inline-flex min-h-11 items-center gap-2 rounded-control text-sm font-semibold text-brand-700 hover:underline" to={hoursUrl}>{t("appointment.openHours")}<ArrowRight size={16} aria-hidden="true" className="shrink-0" /></Link>}
        </div>
        <h3 className="mb-3 text-sm font-semibold">{t("calendar.bookings")}</h3>
        {customFields.query.error && <ErrorState error={customFields.query.error} action={<Button onClick={() => void customFields.query.refetch()}>{t("importWorkspace.reload")}</Button>} />}
        <div className="space-y-2">{dayAppointments.map(appointment => <CalendarAppointmentPreview key={appointment.id} appointment={appointment} customLabels={customFields.labels(appointment)} selectedAppointmentId={null} clientById={clientById} serviceById={serviceById} resourceById={resourceById} locale={locale} businessTimeZone={timeZone} onSelect={onSelectAppointment} onOpenCard={onOpenCard} t={t} />)}
          {!dayAppointments.length && <p className="rounded-control border border-dashed border-platforma-border p-4 text-sm text-platforma-muted">{t("calendar.dayEmpty")}</p>}
        </div>
        {!!dayTasks.length && <section className="mt-6"><h3 className="mb-3 text-sm font-semibold">{t("calendar.tasksToday")}</h3><div className="divide-y divide-platforma-border overflow-hidden rounded-control border border-platforma-border">{dayTasks.map(task => <CalendarTaskPreview key={task.id} task={task} locale={locale} businessTimeZone={timeZone} t={t} />)}</div></section>}
      </>}
    </div>
  </Dialog>;
}
