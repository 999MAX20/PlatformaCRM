import { useEffect, useRef, useState, type RefObject } from "react";
import { Activity, Check, CircleCheck, Clock3, MessageSquare, Plus, RotateCcw, UserX, X } from "lucide-react";
import type { BranchCatalog } from "../../../api/branches";
import { Select } from "../../../components/ui/Select";
import { cn } from "../../../lib/cn";
import { dateInTimeZone } from "../../../lib/format";
import type { Appointment } from "../../../types";
import { branchIntervals } from "../branchHours";
import type { CalendarTranslate } from "../calendarTypes";
import { appointmentDisplayStatus } from "../appointmentDisplayStatus";
import { CalendarAppointmentSummary, useCalendarAppointmentSummary } from "./CalendarAppointmentSummary";
import { calendarQuarter as quarter, createCalendarDayLayout } from "./calendarDayLayout";
import { useCalendarRoomNavigation, type CalendarRoomPosition } from "./useCalendarRoomNavigation";
import { useCalendarSlotSelection, type CalendarSelection } from "./useCalendarSlotSelection";

const toMinutes = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
const time = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
const blocking = (visit: CalendarGridVisit) => visit.status !== "cancelled" && visit.status !== "no_show";
const clinicBlocking = (visit: CalendarGridVisit) => visit.status !== "cancelled" && visit.status !== "rescheduled";
const clinicRoomWidth = 176;
const clinicAxisWidth = 38;
const clinicCardStatusIcons = { created: Clock3, confirmed: Check, rescheduled: RotateCcw, cancelled: X,
  completed: CircleCheck, no_show: UserX, visit_in_progress: Activity, visit_completed: CircleCheck };
const shiftColors = ["#008b67", "#6653b4", "#206fbd", "#ad5c10", "#a83d75", "#147983", "#80452f", "#557818"];

export type ClinicBranchSchedule = { id: number; name: string; canBook: boolean; catalog: BranchCatalog };
export type ClinicGridSelection = CalendarSelection & { branch: number; room: number; roomName: string; resource: number };
type CalendarGridVisit = Pick<Appointment, "id" | "start_at" | "end_at" | "status"> &
  Partial<Pick<Appointment, "reserved_resources" | "resource" | "resource_name" | "second_resource" |
    "second_resource_name" | "second_room" | "client_name" | "lead_title" | "service_name" | "visit_status" |
    "booking_profile" | "notes" | "business" | "client" | "branch_name">> & { title?: string };
type Shift = { start: number; end: number; resource: number; name: string; color: string };
type VisitRange = { visit: CalendarGridVisit; start: number; end: number };

function currentShift(shifts: Shift[], minute: number) {
  const matching = shifts.filter(shift => shift.start <= minute && minute < shift.end);
  return matching.length === 1 ? matching[0] : undefined;
}

function ClinicRoomHeadings({ columns, shiftsByRoom, layout, viewport }: {
  columns: ReadonlyMap<number | null, string>;
  shiftsByRoom: ReadonlyMap<number, Shift[]>;
  layout: ReturnType<typeof createCalendarDayLayout>;
  viewport: RefObject<HTMLDivElement | null>;
}) {
  const [scrollTop, setScrollTop] = useState(0);
  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const syncScroll = () => setScrollTop(element.scrollTop);
    syncScroll();
    element.addEventListener("scroll", syncScroll, { passive: true });
    return () => element.removeEventListener("scroll", syncScroll);
  }, [viewport]);

  const minute = layout.minuteAt(scrollTop);
  return <>{[...columns].map(([id, label]) => {
    const shifts = id === null ? [] : shiftsByRoom.get(id) ?? [];
    const shift = currentShift(shifts, minute);
    return <div key={id ?? "none"} className="sticky top-0 z-20 min-w-0 border-b border-platforma-border bg-surface-muted text-center">
      <div data-calendar-room-heading title={label} className="truncate border-r border-platforma-border px-3 py-2 text-sm font-semibold">{label}</div>
      {id !== null && shift && <div data-calendar-active-shift={id} title={shift.name}
        className="absolute inset-x-0 top-full flex h-7 items-center border-y border-r border-platforma-border px-2 text-left text-xs"
        style={{ backgroundColor: `color-mix(in srgb, ${shift.color} 22%, var(--color-surface-default))` }}>
        <span className="min-w-0 truncate font-semibold text-platforma-text">{shift.name}</span>
      </div>}
    </div>;
  })}</>;
}

function TimeAxis({ side, ticks, layout, currentMinute, compact = false }: {
  side: "left" | "right"; ticks: number[]; layout: ReturnType<typeof createCalendarDayLayout>; currentMinute?: number; compact?: boolean;
}) {
  return <div data-calendar-time-axis={side} aria-hidden="true" className={cn("sticky bg-surface-card", compact ? "z-[21]" : "z-10",
    side === "left" ? "left-0 border-r border-platforma-border" : "invisible right-0 overflow-hidden border-l border-platforma-border lg:visible")}>
    {ticks.map(minute => <div key={minute} data-time-tick={time(minute)} className={cn("absolute w-full border-t border-platforma-border text-center text-xs tabular-nums", compact ? "px-0.5" : "px-1")}
      style={{ top: layout.timeTop(minute) }}>{time(minute)}</div>)}
    {layout.shiftRows.map(row => <div key={row.minute} className="absolute inset-x-0 border-y border-platforma-border/70 bg-surface-muted"
      style={{ top: row.top, height: row.height }} />)}
    {currentMinute !== undefined && <span className="absolute z-10 w-full bg-platforma-danger text-center text-xs font-semibold text-white"
      style={{ top: layout.timeTop(currentMinute) }}>{time(currentMinute)}</span>}
  </div>;
}

function visitRanges<T extends CalendarGridVisit>(appointments: T[], date: string, timeZone: string, formatter: Intl.DateTimeFormat) {
  return appointments.flatMap(visit => {
    const start = dateInTimeZone(visit.start_at, timeZone) === date ? toMinutes(formatter.format(new Date(visit.start_at))) : 0;
    const end = dateInTimeZone(visit.end_at, timeZone) === date ? toMinutes(formatter.format(new Date(visit.end_at))) : 1440;
    return end > start ? [{ visit, start, end }] : [];
  }).sort((a, b) => a.start - b.start || a.end - b.end || a.visit.id - b.visit.id);
}

function roomShifts(catalog: BranchCatalog, date: string) {
  const shifts = new Map<number, Shift[]>();
  for (const doctor of catalog.assignments) {
    if (!doctor.is_active) continue;
    for (const interval of branchIntervals(catalog, date, doctor.resource)) {
      if (!interval.room) continue;
      const rows = shifts.get(interval.room) || [];
      rows.push({ start: toMinutes(interval.start), end: toMinutes(interval.end), resource: doctor.resource,
        name: doctor.resource_name, color: shiftColors[Math.abs(doctor.resource) % shiftColors.length] });
      shifts.set(interval.room, rows);
    }
  }
  return shifts;
}

function bookableRoomSlots(catalog: BranchCatalog, room: number, date: string, shifts: Shift[], ticks: number[],
  visible: VisitRange[], earliest: number, bookableDoctors?: ReadonlySet<number>) {
  const slots = new Map<number, Shift>();
  if (catalog.absences?.some(absence => absence.resource_id === room && absence.starts_on <= date && date <= absence.ends_on)) return slots;
  const roomHours = branchIntervals(catalog, date, catalog.days?.some(day => day.resource === room) ? room : null);
  const busy = visible.filter(row => clinicBlocking(row.visit));
  for (const minute of ticks) {
    const shift = currentShift(shifts, minute);
    if (!shift || (bookableDoctors && !bookableDoctors.has(shift.resource)) || minute < earliest || minute + quarter > shift.end
        || shifts.some(other => other !== shift && other.start < minute + quarter && other.end > minute)
        || !roomHours.some(interval => toMinutes(interval.start) <= minute && toMinutes(interval.end) >= minute + quarter)
        || busy.some(row => (row.visit.resource === shift.resource || row.visit.second_resource === shift.resource
          || row.visit.reserved_resources?.some(item => item.resource === room))
          && row.start < minute + quarter && row.end > minute)) continue;
    slots.set(minute, shift);
  }
  return slots;
}

export function getClinicRoomAlternatives(booking: Pick<ClinicGridSelection, "resource" | "room">, catalog: BranchCatalog, appointments: Appointment[],
  date: string, today: string, timeZone: string, startAt: string | null, duration: number) {
  if (!catalog.physical_resources?.some(room => room.id === booking.room && room.resource_type === "room" && room.is_active)) return [];
  const formatter = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const start = startAt ? toMinutes(formatter.format(new Date(startAt))) : null;
  const earliest = date < today ? 1440 : date === today ? toMinutes(formatter.format(new Date())) + 1 : 0;
  const slots = bookableRoomSlots(catalog, booking.room, date, roomShifts(catalog, date).get(booking.room) || [],
    Array.from({ length: 1440 / quarter }, (_, index) => index * quarter), visitRanges(appointments, date, timeZone, formatter),
    earliest, new Set([booking.resource]));
  return [...slots].flatMap(([minute, shift]) => {
    if (minute === start) return [];
    let lastEnd = minute + quarter;
    while (slots.get(lastEnd) === shift) lastEnd += quarter;
    return lastEnd - minute >= duration ? [{ start: minute, end: minute + duration, lastEnd }] : [];
  });
}

export function CalendarDayGrid<T extends CalendarGridVisit>({ date, today, timeZone, catalog, appointments, resourceId, branchSelected,
  group, loading, onAppointment, onSlot, clinicBranches, assignedRooms, onClinicSlot, bookableDoctors, roomPosition, practice = false, t }: {
  date: string; today: string; timeZone: string; catalog?: BranchCatalog; appointments: T[];
  resourceId: number | null; branchSelected: boolean; group: "rooms" | "staff"; loading: boolean;
  onAppointment: (appointment: T) => void;
  onSlot?: (minute: number, resource: number) => void; t: CalendarTranslate;
  clinicBranches?: ClinicBranchSchedule[];
  assignedRooms?: ReadonlyMap<number, string>;
  onClinicSlot?: (range: ClinicGridSelection) => void;
  bookableDoctors?: ReadonlySet<number>;
  roomPosition?: RefObject<CalendarRoomPosition | null>;
  practice?: boolean;
}) {
  const [clock, setClock] = useState(() => new Date());
  const viewport = useRef<HTMLDivElement>(null);
  const summary = useCalendarAppointmentSummary();
  useEffect(() => {
    if (practice || date !== today) return;
    const timer = window.setInterval(() => setClock(new Date()), 15000);
    return () => window.clearInterval(timer);
  }, [date, today, practice]);
  const formatter = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const clinic = clinicBranches !== undefined || assignedRooms !== undefined;
  const clinicDoctor = clinic ? resourceId : null;
  const hasSummary = clinicBranches !== undefined && !practice;
  const roomBranches = new Map(clinicBranches?.flatMap(branch => (branch.catalog.physical_resources || [])
    .filter(room => room.resource_type === "room").map(room => [room.id, branch] as const)));
  const roomList = (clinicBranches?.flatMap(branch => branch.catalog.physical_resources || [])
    ?? catalog?.physical_resources ?? []).filter(room => room.resource_type === "room");
  const rooms = assignedRooms ?? new Map(roomList.map(room => [room.id, room.name]));
  const staff = new Map(catalog?.assignments.filter(item => item.is_active && (!resourceId || item.resource === resourceId))
    .map(item => [item.resource, item.resource_name]));
  const columns = new Map<number | null, string>(group === "rooms"
    ? assignedRooms ?? roomList.filter(room => room.is_active).map(room => [room.id, room.name])
    : staff);
  const dayVisits = visitRanges(appointments, date, timeZone, formatter);
  const visible = clinicDoctor ? dayVisits.filter(({ visit }) =>
    visit.resource === clinicDoctor || visit.second_resource === clinicDoctor) : dayVisits;
  const allShiftsByRoom = new Map<number, Shift[]>();
  for (const branch of clinicBranches || []) {
    for (const [room, shifts] of roomShifts(branch.catalog, date)) {
      if (roomBranches.get(room)?.id !== branch.id) continue;
      allShiftsByRoom.set(room, shifts);
    }
  }
  const shiftsByRoom = clinicDoctor ? new Map([...allShiftsByRoom].map(([room, shifts]) =>
    [room, shifts.filter(shift => shift.resource === clinicDoctor)] as const)) : allShiftsByRoom;
  const allowedBookingDoctors = clinicDoctor ? new Set([clinicDoctor].filter(id => !bookableDoctors || bookableDoctors.has(id))) : bookableDoctors;
  const summaryVisit = hasSummary && summary.target && visible.find(row => row.visit.id === summary.target?.appointmentId);
  const visitsByColumn = new Map<number | null, typeof visible>();
  for (const row of visible) {
    const reservations = (row.visit.reserved_resources || []).filter(item => rooms.has(item.resource)
      && (!clinicDoctor || (row.visit.resource === clinicDoctor ? item.resource !== row.visit.second_room : item.resource === row.visit.second_room)));
    const placements = group === "staff" ? [[row.visit.resource ?? null, row.visit.resource_name || t("calendar.dayUnassignedStaff")] as const,
      ...(row.visit.second_resource ? [[row.visit.second_resource, row.visit.second_resource_name || t("medical.booking.secondStaff")] as const] : [])]
      : reservations.length ? reservations.map(item => [item.resource, item.resource_name] as const)
      : [[null, t("calendar.dayUnassignedRoom")]] as const;
    for (const [id, label] of placements) {
      if (!columns.has(id)) columns.set(id, label);
      const rows = visitsByColumn.get(id) || [];
      rows.push(row);
      visitsByColumn.set(id, rows);
    }
  }
  const opening = clinicBranches?.flatMap(branch => branchIntervals(branch.catalog, date, null)) ?? branchIntervals(catalog, date, null);
  const start = Math.floor(Math.min(8 * 60, ...visible.map(row => row.start), ...opening.map(row => toMinutes(row.start))) / 60) * 60;
  const end = Math.ceil(Math.max(20 * 60, ...visible.map(row => row.end), ...opening.map(row => toMinutes(row.end))) / 60) * 60;
  const ticks = Array.from({ length: (end - start) / quarter }, (_, index) => start + index * quarter);
  const now = toMinutes(formatter.format(clock));
  const layout = createCalendarDayLayout(start, end, [...columns.keys()].flatMap(room =>
    room === null ? [] : (shiftsByRoom.get(room) || []).map(shift => shift.start)));
  const slotSelection = useCalendarSlotSelection(layout);
  const currentMinute = !practice && date === today && now >= start && now < end ? now : undefined;
  const axisTicks = clinic ? ticks : ticks.filter(minute => minute % 30 === 0);
  const earliest = practice ? 0 : date < today ? 1440 : date === today ? now + 1 : 0;
  const hasColumns = columns.size > 0;
  const rightAxisTrack = "var(--calendar-right-axis-width)";
  const roomEntries = roomPosition ? [...columns] : [];
  const roomKeys = roomEntries.map(([id]) => String(id)).join(",");
  const { rememberRoom, jumpToRoom } = useCalendarRoomNavigation(viewport, roomKeys, clinicRoomWidth, roomPosition);
  const roomPickerLabel = roomEntries.length > 1 ? t("calendar.jumpToRoom") : "";
  return <div className="flex min-w-0 flex-col xl:h-full" data-testid="calendar-day-grid">
      {!branchSelected && <p className="rounded-card border border-platforma-border bg-surface-card p-3 text-sm xl:flex-1">{t("calendar.dayChooseBranch")}</p>}
      {branchSelected && !loading && !hasColumns && <p role="status" className="rounded-card border border-platforma-border bg-surface-card p-3 text-sm xl:flex-1">
        {t(clinicBranches ? "calendar.dayNoRooms" : "calendar.dayEmpty")}
      </p>}
      {branchSelected && !loading && roomPickerLabel && <div className="mx-4 mb-2 min-w-0 sm:mx-6 lg:hidden">
        <Select aria-label={roomPickerLabel} value="" portal
          options={[{ value: "", label: roomPickerLabel }, ...roomEntries.map(([id, label]) => {
            const branch = id !== null && roomBranches.get(id);
            const duplicates = roomEntries.some(([otherId, otherLabel]) => otherId !== id && otherLabel === label);
            return { value: String(id), label: branch && duplicates ? `${label} (${branch.name})` : label };
          })]} onChange={event => jumpToRoom(event.target.value)} />
      </div>}
      {branchSelected && !loading && hasColumns && <div ref={viewport} tabIndex={0} aria-label={t("calendar.daySchedule")} role="region"
        onPointerDownCapture={clinic ? summary.close : undefined}
        onScroll={roomPosition ? rememberRoom : undefined}
        className={cn("platforma-focus-ring min-h-0 max-h-[80dvh] overflow-auto rounded-card border border-platforma-border bg-surface-card xl:max-h-none xl:flex-1",
          clinic && "w-fit max-w-full")}>
        <div className={cn("grid", clinic && "[--calendar-right-axis-width:0px] lg:[--calendar-right-axis-width:var(--calendar-axis-width)]")}
          style={clinic ? { ["--calendar-axis-width" as string]: `${clinicAxisWidth}px`,
            gridTemplateColumns: `${clinicAxisWidth}px repeat(${columns.size}, ${clinicRoomWidth}px) ${rightAxisTrack}`,
            width: `calc(${clinicAxisWidth + columns.size * clinicRoomWidth}px + ${rightAxisTrack})` }
            : { gridTemplateColumns: `64px repeat(${columns.size}, minmax(210px, 1fr))` }}>
          <div aria-hidden="true" className="sticky left-0 top-0 z-30 border-b border-r border-platforma-border bg-surface-muted" />
          {clinic ? <ClinicRoomHeadings columns={columns} shiftsByRoom={shiftsByRoom} layout={layout} viewport={viewport} />
            : [...columns].map(([id, label]) => <div key={id ?? "none"} data-calendar-room-heading
              className="sticky top-0 z-20 border-b border-r border-platforma-border bg-surface-muted px-3 py-2.5 text-center text-sm font-semibold">{label}</div>)}
          {clinic && <div aria-hidden="true" className="invisible sticky right-0 top-0 z-30 overflow-hidden border-b border-l border-platforma-border bg-surface-muted lg:visible" />}
          <TimeAxis side="left" ticks={axisTicks} layout={layout} currentMinute={currentMinute} compact={clinic} />
          {[...columns].map(([id]) => {
            const rows = visitsByColumn.get(id) || [];
            const branch = id === null ? undefined : roomBranches.get(id);
            const shifts = (id !== null ? shiftsByRoom.get(id) || [] : []).sort((left, right) => left.start - right.start);
            const selection = id !== null && slotSelection.selection?.room === id ? slotSelection.selection : null;
            const hours = group === "rooms" ? opening : branchIntervals(catalog, date, id);
            const bookable = branch?.canBook && id !== null && onClinicSlot
              ? bookableRoomSlots(branch.catalog, id, date, allShiftsByRoom.get(id) || [], ticks, dayVisits, earliest, allowedBookingDoctors)
              : new Map<number, Shift>();
            const cancelled = clinic ? rows.filter(row => row.visit.status === "cancelled") : [];
            const laneEnds: number[] = [];
            const arranged = rows.map(row => {
              const free = laneEnds.findIndex(end => end <= row.start);
              const lane = free < 0 ? laneEnds.length : free;
              laneEnds[lane] = row.end;
              return { ...row, lane };
            });
            const selectedFrom = selection ? Math.min(selection.anchor, selection.minute) : 0;
            const selectedTo = selection ? Math.max(selection.anchor, selection.minute) + quarter : 0;
            return <div key={id ?? "none"} data-calendar-room-column={id ?? undefined} className="relative border-r border-platforma-border" style={{ height: layout.height }}>
              {shifts.filter(shift => shift.start < end && shift.end > start).map(shift => <div key={`${shift.resource}-${shift.start}`} className="pointer-events-none absolute inset-x-0 overflow-hidden"
                style={{ ...layout.range(Math.max(start, shift.start), Math.min(end, shift.end)),
                  backgroundColor: `color-mix(in srgb, ${shift.color} 13%, var(--color-surface-default))` }} />)}
              {ticks.map(minute => {
                const working = hours.some(interval => toMinutes(interval.start) <= minute && toMinutes(interval.end) >= minute + quarter);
                const occupied = rows.some(row => blocking(row.visit) && row.start < minute + quarter && row.end > minute);
                const future = date > today || (date === today && minute > now);
                const add = working && future && !occupied && id !== null && group === "staff" && onSlot;
                const cell = layout.range(minute, minute + quarter);
                const appearance = cn("absolute inset-x-0 border-t border-platforma-border/70", catalog && !working && "bg-surface-muted");
                const shift = bookable.get(minute);
                if (shift && branch && id !== null && onClinicSlot) {
                  const released = cancelled.some(row => row.start < minute + quarter && row.end > minute);
                  let first = minute;
                  let last = minute;
                  while (bookable.get(first - quarter) === shift) first -= quarter;
                  while (bookable.get(last + quarter) === shift) last += quarter;
                  const label = rooms.get(id) || "";
                  const period = `${time(minute)}–${time(minute + quarter)}`;
                  return <button key={minute} type="button" style={cell} data-room-slot={id} data-slot-time={time(minute)}
                    className={cn(released
                      ? "absolute right-1 z-[2] flex w-9 items-center justify-center rounded-control border border-platforma-border bg-surface-card text-brand-700 hover:bg-brand-100"
                      : cn(appearance, "flex items-center justify-center hover:bg-brand-100/60"), "platforma-focus-ring group/slot select-none")}
                    aria-label={`${t("calendar.newBooking")} · ${label} · ${shift.name} · ${period}`}
                    {...slotSelection.props(id, minute, { first, last }, range => onClinicSlot({
                      ...range, branch: branch.id, room: id, roomName: label, resource: shift.resource,
                    }))}>
                    {released && <Plus size={15} aria-hidden="true" />}
                    {!selection && <span aria-hidden="true" className={cn(
                      "pointer-events-none invisible max-w-full truncate whitespace-nowrap px-1 text-xs font-semibold tabular-nums text-platforma-ink group-hover/slot:visible group-focus-visible/slot:visible",
                      released && "absolute right-full mr-1 max-w-none rounded-control bg-surface-card",
                    )}>{period}</span>}
                  </button>;
                }
                return add ? <button key={minute} className={cn(appearance, "platforma-focus-ring hover:bg-brand-50")}
                  style={cell} type="button" aria-label={`${t("calendar.newBooking")} · ${columns.get(id)} · ${time(minute)}`}
                  onClick={() => add(minute, id)} /> : <div key={minute} className={appearance} style={cell} aria-hidden="true" />;
              })}
              {selection && <>
                <span className="sr-only" aria-live="polite">{time(selectedFrom)}–{time(selectedTo)}</span>
                {ticks.filter(minute => selectedFrom <= minute && minute < selectedTo).map(minute => <div key={minute}
                  aria-hidden="true" data-calendar-selected-slot={time(minute)}
                  className={cn("pointer-events-none absolute inset-x-0 z-[2] grid place-items-center border-x border-t border-brand-700 bg-brand-100 text-xs font-semibold tabular-nums text-platforma-ink",
                    minute + quarter === selectedTo && "border-b")}
                  style={layout.range(minute, minute + quarter)}>{time(minute)}–{time(minute + quarter)}</div>)}
              </>}
              {arranged.map(({ visit, start: from, end: to, lane }) => {
                const name = visit.title || visit.client_name || visit.lead_title || visit.service_name || `#${visit.id}`;
                const other = group === "rooms" ? (visit.second_room === id ? visit.second_resource_name : visit.resource_name) : (visit.reserved_resources || [])
                  .filter(item => rooms.has(item.resource)).map(item => item.resource_name).join(", ");
                const period = `${time(from)}–${time(to)}`;
                const statusKey = appointmentDisplayStatus(visit);
                const status = t(`status.${statusKey}`);
                const bookingColor = visit.booking_profile?.color;
                const colorBorder = { blue: "border-l-blue-600", green: "border-l-green-600",
                  orange: "border-l-orange-500", purple: "border-l-purple-600" } as const;
                const shortVisit = to - from <= quarter;
                const compactStatus = !clinic && Boolean(visit.visit_status && shortVisit);
                const StatusIcon = clinicCardStatusIcons[statusKey as keyof typeof clinicCardStatusIcons];
                const duration = (Date.parse(visit.end_at) - Date.parse(visit.start_at)) / 60_000;
                const bounds = layout.range(from, to);
                const sharesReleasedSlot = clinic && visit.status === "cancelled" && [...bookable.keys()]
                  .some(minute => from < minute + quarter && to > minute);
                const cardLabel = [period, name, other, status].filter(Boolean).join(" · ");
                const activeSummary = summary.target?.appointmentId === visit.id && summary.target.roomId === id;
                const summaryContext = { appointmentId: visit.id, roomId: id, room: columns.get(id), doctor: other };
                return <button key={visit.id} type="button" data-appointment-id={visit.id}
                  aria-label={cardLabel} title={hasSummary ? undefined : cardLabel}
                  aria-describedby={activeSummary ? summary.id : undefined}
                  onPointerEnter={hasSummary ? event => {
                    if (event.pointerType === "mouse") summary.show({ ...summaryContext, anchor: event.currentTarget }, 240);
                  } : undefined}
                  onPointerLeave={hasSummary ? event => summary.leave(event.currentTarget, event.relatedTarget) : undefined}
                  onFocus={hasSummary ? event => {
                    if (event.currentTarget.matches(":focus-visible")) summary.show({ ...summaryContext, anchor: event.currentTarget }, 0);
                  } : undefined}
                  onBlur={hasSummary ? event => summary.leave(event.currentTarget, event.relatedTarget) : undefined}
                  className={cn("platforma-focus-ring absolute z-[1] overflow-hidden rounded-control border border-platforma-border border-l-4 px-2 text-left text-xs leading-4",
                    (compactStatus || (clinic && shortVisit)) && "flex items-center gap-1",
                    sharesReleasedSlot && "pr-11",
                    clinic ? cn("bg-surface-card text-platforma-text hover:bg-surface-hover",
                      bookingColor ? colorBorder[bookingColor] : "border-l")
                      : blocking(visit) ? "border-l-brand-500 bg-brand-50 text-brand-950 hover:bg-brand-100" : "border-l-platforma-muted bg-surface-muted text-platforma-text")}
                  style={{ top: bounds.top + 1, height: Math.max(16, bounds.height - 2),
                    left: `calc(${100 * lane / laneEnds.length}% + 3px)`, width: `calc(${100 / laneEnds.length}% - 6px)` }}
                  onClick={() => { summary.close(); onAppointment(visit); }}>
                  {clinic ? <>
                    <span className="block shrink-0 truncate font-semibold tabular-nums">
                      {period}{!shortVisit && duration > 0 && ` (${t("calendar.card.minutes", { count: Math.round(duration) })})`}
                    </span>
                    <span className="flex min-w-0 items-center gap-1">
                      <span className="min-w-0 flex-1 truncate">{name}</span>
                      {StatusIcon && <StatusIcon className="shrink-0" size={13} aria-hidden="true" />}
                      {!shortVisit && visit.notes?.trim() && <MessageSquare className="shrink-0" size={13} aria-hidden="true" />}
                    </span>
                  </> : <><span className={cn("block truncate font-semibold tabular-nums", compactStatus && "min-w-0 flex-1")}>{period} · {name}</span>
                  <span className={compactStatus ? "shrink-0 whitespace-nowrap" : "block truncate"}>
                    {compactStatus ? status : (visit.visit_status ? [status, other] : [other, status]).filter(Boolean).join(" · ")}
                  </span></>}
                </button>;
              })}
              {currentMinute !== undefined && <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 z-[2] border-t border-platforma-danger"
                style={{ top: layout.timeTop(currentMinute) }} />}
              {layout.shiftRows.map(row => {
                const starts = shifts.filter(shift => shift.start === row.minute);
                const first = starts[0];
                const label = starts.length === 1 ? first.name
                  : starts.length > 1 ? t("calendar.roomShiftConflict") : undefined;
                return <div key={row.minute} data-calendar-shift-row={time(row.minute)} aria-hidden={label ? undefined : true}
                  className="absolute inset-x-0 z-[3] flex min-w-0 items-center border-y border-platforma-border/70 bg-surface-muted px-2 text-xs font-semibold text-platforma-text"
                  style={{ top: row.top, height: row.height, backgroundColor: starts.length === 1
                    ? `color-mix(in srgb, ${first.color} 22%, var(--color-surface-default))` : undefined }}>
                  {label && <span className="truncate" title={label}>{label}</span>}
                </div>;
              })}
            </div>;
          })}
          {clinic && <TimeAxis side="right" ticks={axisTicks} layout={layout} currentMinute={currentMinute} compact />}
        </div>
      </div>}
      {summary.target && summaryVisit && summaryVisit.visit.business !== undefined &&
        <CalendarAppointmentSummary appointment={{ ...summaryVisit.visit, business: summaryVisit.visit.business }} target={summary.target}
        period={`${time(summaryVisit.start)}–${time(summaryVisit.end)}`} id={summary.id} panel={summary.panel} onLeave={summary.leave} />}
  </div>;
}
