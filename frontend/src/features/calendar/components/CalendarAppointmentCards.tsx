import { Clock } from "lucide-react";
import { Link } from "react-router";

import { StatusBadge } from "../../../components/ui/StatusBadge";
import { cn } from "../../../lib/cn";
import type { Appointment, Client, Resource, Service, Task } from "../../../types";
import type { CalendarTranslate } from "../calendarTypes";
import { formatTime } from "../calendarUtils";

export function CalendarAppointmentPreview({
  appointment,
  compact = false,
  customLabels = [],
  selectedAppointmentId,
  clientById,
  serviceById,
  resourceById,
  locale,
  businessTimeZone,
  onSelect,
  onOpenCard,
  t,
}: {
  appointment: Appointment;
  compact?: boolean;
  customLabels?: { label: string; value: string }[];
  selectedAppointmentId: number | null;
  clientById: Map<number, Client>;
  serviceById: Map<number, Service>;
  resourceById: Map<number, Resource>;
  locale: string;
  businessTimeZone: string;
  onSelect: (appointment: Appointment) => void;
  onOpenCard: (appointment: Appointment) => void;
  t: CalendarTranslate;
}) {
  const client = appointment.client !== null ? clientById.get(appointment.client) : undefined;
  const service = appointment.service !== null ? serviceById.get(appointment.service) : undefined;
  const resource = appointment.resource ? resourceById.get(appointment.resource) : null;

  return (
    <button
      key={appointment.id}
      type="button"
      data-appointment-id={appointment.id}
      data-focus-return-id={`calendar-preview-${appointment.id}`}
      className={cn(
        compact
          ? "w-full bg-platforma-card px-4 py-3 text-left transition hover:bg-brand-50"
          : "w-full rounded-control border border-platforma-border bg-platforma-card px-3 py-2.5 text-left transition hover:border-brand-500 hover:bg-brand-50",
        selectedAppointmentId === appointment.id && (compact ? "bg-brand-50" : "border-brand-400 bg-brand-50 ring-1 ring-brand-200"),
      )}
      onClick={() => onSelect(appointment)}
      onDoubleClick={() => onOpenCard(appointment)}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-bold text-platforma-text">{client?.full_name || appointment.client_name || t("common.client")}</p>
          <p className="mt-1 flex items-center gap-1 truncate text-xs font-bold text-platforma-muted">
            <Clock size={13} />
            <span className="truncate">{formatTime(appointment.start_at, locale, businessTimeZone)}–{formatTime(appointment.end_at, locale, businessTimeZone)} · {service?.name || appointment.service_name || t("calendar.visit")}</span>
          </p>
        </div>
        <StatusBadge status={appointment.status} />
      </div>
      {!compact ? <p className="mt-2 truncate text-xs font-semibold text-platforma-muted">{resource?.name || appointment.resource_name || t("calendar.noResource")} · {t(`appointment.source.${appointment.source}`)}</p> : null}
      {appointment.branch_name && <p className="mt-1 truncate text-xs text-platforma-subtle">{appointment.branch_name} · {appointment.branch_address}</p>}
      {appointment.responsible_user_name && <p className="mt-1 truncate text-xs text-platforma-subtle">{t("appointment.responsible")}: {appointment.responsible_user_name}</p>}
      {customLabels.slice(0, 2).map((field, index) => <p key={`${index}:${field.label}`} className="mt-1 truncate text-xs text-platforma-muted" title={`${field.label}: ${field.value}`}>{field.label}: {field.value}</p>)}
    </button>
  );
}

export function CalendarTaskPreview({
  task,
  locale,
  businessTimeZone,
  t,
}: {
  task: Task;
  locale: string;
  businessTimeZone: string;
  t: CalendarTranslate;
}) {
  return (
    <Link
      key={task.id}
      to={`/app/tasks/${task.id}`}
      className="flex min-h-[58px] items-start justify-between gap-3 bg-platforma-card px-4 py-3 text-left transition hover:bg-brand-50"
    >
      <div className="min-w-0">
        <p className="truncate text-sm font-bold text-platforma-text">{task.title}</p>
        <p className="mt-1 truncate text-xs font-bold text-platforma-muted">
          {task.due_at ? formatTime(task.due_at, locale, businessTimeZone) : t("tasks.dueNone")}
          {task.assignee_name ? ` - ${task.assignee_name}` : ""}
        </p>
      </div>
      <StatusBadge status={task.status} />
    </Link>
  );
}
