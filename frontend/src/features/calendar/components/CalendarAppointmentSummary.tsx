import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { normalizeAppError } from "../../../api/appError";
import { PopoverSurface } from "../../../components/ui/Overlay";
import { StatusBadge } from "../../../components/ui/StatusBadge";
import { formatMoney } from "../../../lib/format";
import { useI18n } from "../../../lib/i18n";
import { hasPermission } from "../../../lib/permissions";
import type { Appointment } from "../../../types";
import { useAuth } from "../../auth/AuthProvider";
import { appointmentDisplayStatus } from "../appointmentDisplayStatus";
import { calendarAppointmentPaymentQuery, netAppointmentPayment } from "./calendarAppointmentPaymentQuery";

type SummaryTarget = { anchor: HTMLButtonElement; appointmentId: number; roomId: number | null; room?: string; doctor?: string | null };
type SummaryAppointment = Pick<Appointment, "id" | "business" | "status" | "visit_status" | "client_name" |
  "lead_title" | "service_name" | "branch_name"> & Partial<Pick<Appointment, "client" | "notes">>;

export function useCalendarAppointmentSummary() {
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const [target, setTarget] = useState<SummaryTarget | null>(null);
  const close = useCallback(() => {
    window.clearTimeout(timer.current);
    setTarget(null);
  }, []);

  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    if (!target) return;
    function escape(event: KeyboardEvent) {
      if (event.key === "Escape") close();
    }
    function scroll(event: Event) {
      if (!(event.target instanceof Node) || !panel.current?.contains(event.target)) close();
    }
    window.addEventListener("keydown", escape);
    window.addEventListener("scroll", scroll, true);
    return () => {
      window.removeEventListener("keydown", escape);
      window.removeEventListener("scroll", scroll, true);
    };
  }, [close, target]);

  function show(next: SummaryTarget, delay: number) {
    window.clearTimeout(timer.current);
    if (delay === 0) setTarget(next);
    else {
      setTarget(current => current?.anchor === next.anchor ? current : null);
      timer.current = window.setTimeout(() => {
        if (next.anchor.isConnected && next.anchor.matches(":hover")) setTarget(next);
      }, delay);
    }
  }

  function leave(anchor: HTMLButtonElement, destination: EventTarget | null) {
    if (destination instanceof Node && (anchor.contains(destination) || panel.current?.contains(destination))) return;
    close();
  }

  return { id, panel, target, show, leave, close };
}

export function CalendarAppointmentSummary({ appointment, target, period, id, panel, onLeave }: {
  appointment: SummaryAppointment; target: SummaryTarget; period: string; id: string;
  panel: RefObject<HTMLDivElement | null>; onLeave: (anchor: HTMLButtonElement, destination: EventTarget | null) => void;
}) {
  const { t } = useI18n();
  const { user } = useAuth();
  const { anchor, room, doctor } = target;

  useLayoutEffect(() => {
    const element = panel.current;
    if (!element) return;
    function place() {
      if (!element) return;
      const { clientWidth: width, clientHeight: height } = document.documentElement;
      const rect = anchor.getBoundingClientRect();
      const topLimit = Math.max(8, document.querySelector("[data-app-header]")?.getBoundingClientRect().bottom ?? 0);
      if (!anchor.isConnected || rect.bottom <= topLimit || rect.top >= height || rect.right <= 0 || rect.left >= width) {
        element.style.visibility = "hidden";
        return;
      }
      const panelWidth = element.offsetWidth;
      const right = rect.right + panelWidth <= width - 8;
      const left = rect.left - panelWidth >= 8;
      const nextTo = right || left;
      const above = Math.max(0, rect.top - topLimit);
      const below = Math.max(0, height - rect.bottom - 8);
      const opensAbove = above > below;
      const maxHeight = nextTo ? height - topLimit - 8 : Math.max(above, below);
      element.style.maxHeight = `${Math.max(0, maxHeight)}px`;
      const panelHeight = element.offsetHeight;
      Object.assign(element.style, {
        left: `${right ? rect.right : left ? rect.left - panelWidth : Math.max(8, Math.min(rect.left, width - panelWidth - 8))}px`,
        top: `${nextTo ? Math.max(topLimit, Math.min(rect.top, height - panelHeight - 8)) : opensAbove ? rect.top - panelHeight : rect.bottom}px`,
        visibility: "visible",
      });
    }
    place();
    const observer = new ResizeObserver(place);
    observer.observe(element);
    window.addEventListener("resize", place);
    return () => { observer.disconnect(); window.removeEventListener("resize", place); };
  }, [anchor, panel]);

  const canViewPayments = hasPermission(user, appointment.business, "clients") && hasPermission(user, appointment.business, "payments");
  const name = appointment.client_name || appointment.lead_title || appointment.service_name || `#${appointment.id}`;
  const location = [room, appointment.branch_name].filter(Boolean).join(", ");
  const note = appointment.notes?.trim();
  return createPortal(<PopoverSurface ref={panel} id={id} role="tooltip" data-testid="calendar-appointment-summary"
    className="fixed z-[var(--platforma-z-popover)] w-72 max-w-[calc(100%-1rem)] space-y-2 overflow-y-auto break-words p-3 text-left text-sm shadow-md"
    style={{ top: 0, left: 0, visibility: "hidden" }} onPointerLeave={event => onLeave(anchor, event.relatedTarget)}>
    <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
      <p className="min-w-0 font-semibold text-platforma-ink">{name}</p>
      <StatusBadge status={appointmentDisplayStatus(appointment)} size="sm" />
    </div>
    <p className="text-platforma-subtle">{[period, location].filter(Boolean).join(", ")}</p>
    {(appointment.service_name || doctor) && <p>{[appointment.service_name, doctor].filter(Boolean).join(", ")}</p>}
    {note && <div className="border-t border-platforma-border pt-2">
      <p className="text-xs font-semibold text-platforma-subtle">{t("calendar.card.summaryNote")}</p>
      <p className="line-clamp-2 whitespace-pre-line break-words">{note}</p>
    </div>}
    {canViewPayments && user && appointment.client != null && <SummaryPayment appointment={appointment} client={appointment.client} userId={user.id} />}
  </PopoverSurface>, document.body);
}

function SummaryPayment({ appointment, client, userId }: { appointment: Pick<Appointment, "business" | "id">; client: number; userId: number }) {
  const { t, language } = useI18n();
  const journal = useQuery({ ...calendarAppointmentPaymentQuery(appointment, client, userId), staleTime: 15_000 });
  if (journal.error && ["authentication", "permission", "not_found"].includes(normalizeAppError(journal.error).category)) return null;
  const totals = journal.data?.totals ?? [];
  return <div className="border-t border-platforma-border pt-2" data-testid="calendar-summary-payment">
    <p className="text-xs font-semibold text-platforma-subtle">{t("calendar.card.payment")}</p>
    {journal.error ? <p>{t("calendar.card.summaryPaymentUnavailable")}</p> : journal.isPending ? <p>{t("common.loadingData")}</p>
      : totals.length > 0 ? totals.map(row => <p key={row.currency} className="tabular-nums">
        {t("calendar.card.paid")} {formatMoney(netAppointmentPayment(row) / 100, row.currency, language)}
      </p>) : <p>{t("payments.empty")}</p>}
  </div>;
}
