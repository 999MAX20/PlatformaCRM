import { calendarText } from "../../../components/ui/calendarText";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, CalendarDays } from "lucide-react";
import { useId, useRef, useState } from "react";
import { Link } from "react-router";
import { appointmentsApi } from "../../../api/appointments";
import { branchesApi } from "../../../api/branches";
import { resourcesApi } from "../../../api/resources";
import { Button } from "../../../components/ui/Button";
import { CrmDataTable } from "../../../components/crm/CrmDataTable";
import { CrmListToolbar } from "../../../components/crm/CrmListWorkspace";
import { CrmPagination } from "../../../components/crm/CrmPagination";
import { ErrorState, LoadingState } from "../../../components/ui/StateViews";
import { nextRecordDay } from "../../calendar/recordFilters";
import { appointmentDisplayStatus, dentalVisitRefreshInterval } from "../../calendar/appointmentDisplayStatus";
import { DatePickerPanel, type DateRangeValue } from "../../../components/ui/DateRangePicker";
import { Select } from "../../../components/ui/Select";
import { StatusBadge } from "../../../components/ui/StatusBadge";
import { dateInTimeZone, formatDateTime } from "../../../lib/format";
import { useI18n } from "../../../lib/i18n";
import type { Appointment } from "../../../types";
import { ActualVisitEntry } from "../../medical/ActualVisitEntry";

export function PatientVisits({ appointments, businessId, clientId, userId, timeZone, returnTo, canView, onActualVisitOpen, onOpenBooking }: {
  appointments: Appointment[]; businessId: number; clientId: number; userId: number;
  timeZone: string; returnTo: string; canView: boolean; onActualVisitOpen: (open: boolean) => void;
  onOpenBooking?: (appointment: Appointment) => void;
}) {
  const { t, language } = useI18n();
  const [branch, setBranch] = useState("");
  const [doctor, setDoctor] = useState("");
  const [status, setStatus] = useState("");
  const [period, setPeriod] = useState<DateRangeValue>({ from: "", to: "" });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const calendar = useRef<HTMLButtonElement>(null);
  const calendarId = useId();
  const locale = language === "kk" ? "kk-KZ" : language === "en" ? "en-GB" : "ru-RU";
  const formatDay = (day: string) => calendarText(day);
  const periodLabel = period.from && period.to ?
    period.from === period.to ? formatDay(period.from) : `${formatDay(period.from)} – ${formatDay(period.to)}`
    : t("analyticsWorkspace.period");
  function closeCalendar(restoreFocus = true) {
    setCalendarOpen(false);
    if (restoreFocus) calendar.current?.focus();
  }
  const branchQuery = useQuery({
    queryKey: ["patient-visit-branches", businessId, userId], enabled: canView,
    queryFn: () => branchesApi.listAll({ business: businessId }),
  });
  const branches = Array.from(new Map([
    ...appointments.flatMap(item => item.branch && item.branch_name ? [[item.branch, item.branch_name] as const] : []),
    ...(branchQuery.data ?? []).map(item => [item.id, item.name] as const),
  ]));
  const doctorQuery = useQuery({
    queryKey: ["patient-visit-doctors", businessId, userId], enabled: canView, retry: false,
    queryFn: () => resourcesApi.listAll({ business: businessId, resource_group: "staff" }),
  });
  const doctors = Array.from(new Map([
    ...appointments.flatMap(item => item.resource && item.resource_name ? [[item.resource, item.resource_name] as const] : []),
    ...(doctorQuery.data ?? []).map(item => [item.id, item.name] as const),
  ]));
  const workingBranches = (branchQuery.data ?? []).filter(item => item.can_work && item.is_active && !item.archived_at);
  const actualBranch = branch ? workingBranches.find(item => String(item.id) === branch)
    : workingBranches.length === 1 ? workingBranches[0] : undefined;
  const params = {
    business: businessId, client: clientId, branch: branch || undefined, resource: doctor || undefined, status: status || undefined,
    start_from: period.from || undefined, start_to: period.to ? nextRecordDay(period.to) : undefined,
    page, page_size: pageSize, ordering: "-start_at",
  };
  const query = useQuery({
    queryKey: ["appointments", "patient-visits", userId, params], enabled: canView, retry: false,
    queryFn: () => appointmentsApi.workspace(params),
    refetchInterval: dentalVisitRefreshInterval, refetchOnWindowFocus: "always",
  });
  const rows = query.data?.results ?? [];
  if (!canView) return <p role="status" className="entity-empty">{t("medical.denied")}</p>;
  const columns = ["appointment.date", "medical.preparation.bookingReason", "appointment.service", "records.specialist", "medical.branch", "records.status"];
  return <>
    <CrmListToolbar className="patient-visits-toolbar">
      <h2>{t("clients.pageVisits")}</h2>
      {branches.length > 0 && <Select aria-label={t("medical.branch")} value={branch} onChange={event => { setBranch(event.target.value); setPage(1); }}
        options={[{ value: "", label: t("business.allBranches") }, ...branches.map(([value, label]) => ({ value, label }))]} />}
      <Button ref={calendar} data-calendar-trigger className="w-[272px] max-w-full justify-between gap-2" variant="secondary" aria-haspopup="dialog" aria-expanded={calendarOpen}
        aria-controls={calendarOpen ? calendarId : undefined} onClick={() => setCalendarOpen(open => !open)}>
        <span>{periodLabel}</span><CalendarDays size={17} className="shrink-0" aria-hidden />
      </Button>
      {calendarOpen && <DatePickerPanel id={calendarId} anchor={calendar} label={t("analyticsWorkspace.period")} value={period} allowClear
        today={dateInTimeZone(new Date(), timeZone)} onApply={value => { setPeriod(value); setPage(1); closeCalendar(); }} onClose={closeCalendar} />}
      {doctors.length > 0 && <Select aria-label={t("records.specialist")} value={doctor} onChange={event => { setDoctor(event.target.value); setPage(1); }}
        options={[{ value: "", label: t("calendar.allDoctors") }, ...doctors.map(([value, label]) => ({ value, label }))]} />}
      <Select aria-label={t("records.status")} value={status} onChange={event => { setStatus(event.target.value); setPage(1); }}
        options={[{ value: "", label: t("common.all") }, ...(["created", "confirmed", "rescheduled", "completed", "cancelled", "no_show"] as const)
          .map(value => ({ value, label: t(`status.${value}`) }))]} />
      {actualBranch && <ActualVisitEntry key={`${businessId}:${clientId}:${userId}:${actualBranch.id}`}
        scope={{ business_id: businessId, client_id: clientId, branch_id: actualBranch.id }} onOpenChange={onActualVisitOpen} />}
    </CrmListToolbar>
    {query.isPending ? <LoadingState /> : query.error ?
      <ErrorState error={query.error} onReadRetry={() => query.refetch({ cancelRefetch: false })} retrying={query.isFetching} /> : rows.length ?
      <CrmDataTable footer={<CrmPagination compact total={query.data.count} shown={rows.length} page={page} pageSize={pageSize}
        onPageChange={setPage} onPageSizeChange={setPageSize} previousLabel={t("pagination.previous")} nextLabel={t("pagination.next")} />}>
      <div className="patient-visits-table patient-visit-records"><table role="table">
      <thead role="rowgroup"><tr role="row">{columns.map(key => <th scope="col" key={key}>{t(key)}</th>)}<th scope="col"><span className="sr-only">{t("common.open")}</span></th></tr></thead>
      <tbody role="rowgroup">{rows.map(item => <tr key={item.id} role="row">
        <td role="cell" className="patient-visit-date"><time dateTime={item.start_at}>{formatDateTime(item.start_at, timeZone, true, locale)}</time></td>
        <td role="cell" className="patient-visit-reason">{item.booking_reason || "—"}</td>
        <td role="cell" className="patient-visit-service">{item.service_name || "—"}</td>
        <td role="cell" className="patient-visit-specialist">{item.resource_name || "—"}</td>
        <td role="cell" className="patient-visit-branch">{item.branch_name || "—"}</td>
        <td role="cell" className="patient-visit-status"><StatusBadge status={appointmentDisplayStatus(item)} /></td>
        <td role="cell" className="patient-visit-action">{onOpenBooking
          ? <button type="button" className="entity-text-link platforma-focus-ring"
            aria-label={`${t("common.open")}: ${formatDateTime(item.start_at, timeZone, true, locale)}`} onClick={() => onOpenBooking(item)}>{t("common.open")}</button>
          : <Link className="entity-text-link platforma-focus-ring" to={`/app/appointments/${item.id}`}
            state={{ recordReturnTo: returnTo }} aria-label={`${t("common.open")}: ${formatDateTime(item.start_at, timeZone, true, locale)}`}>{t("common.open")}<ArrowRight size={16} aria-hidden /></Link>}</td>
      </tr>)}</tbody>
    </table></div></CrmDataTable> : <p className="entity-empty">{t(branch || doctor || status || period.from || period.to ? "appointments.emptyFiltered" : "appointments.emptyTitle")}</p>}
  </>;
}
