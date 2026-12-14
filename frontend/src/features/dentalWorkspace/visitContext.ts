import { useQuery } from "@tanstack/react-query";
import { useLocation } from "react-router";
import { appointmentsApi } from "../../api/appointments";
import { dateInTimeZone, todayInTimeZone } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { Appointment } from "../../types";
import { dentalVisitRefreshInterval } from "../calendar/appointmentDisplayStatus";
import { patientSectionPath } from "../clients/patientSections";

export function numericId(raw?: string | null) {
  return raw && /^[1-9]\d*$/.test(raw) && Number.isSafeInteger(Number(raw)) ? Number(raw) : undefined;
}

// Explicit navigation and the suggested next visit are separate, including during a failed read.
export function usePatientSelection(business: number, client: number, user: number, enabled: boolean, suggested?: Appointment) {
  const { search, state } = useLocation();
  const params = new URLSearchParams(search);
  const fromPreparation = typeof state?.patientPreparationAppointment === "number" ? String(state.patientPreparationAppointment) : null;
  const raw = params.get("v") ?? fromPreparation;
  const requested = numericId(raw);
  const query = useQuery({
    queryKey: ["appointments", "patient-selection", business, client, user, requested],
    enabled: enabled && !!requested,
    queryFn: () => appointmentsApi.get(requested!),
    gcTime: 0, retry: false, refetchInterval: dentalVisitRefreshInterval,
  });
  const item = raw === null ? suggested : query.error || !requested ? undefined : query.data;
  const visit = enabled && item && !item.is_archived && item.business === business && item.client === client &&
    (raw === null || (item.id === requested && params.getAll("v").length <= 1)) ? item : undefined;
  const pending = !!requested && enabled && query.isLoading;
  const explicit = raw !== null;
  const invalid = explicit && !visit && !pending;
  const fromVisit = !!visit && (params.get("via") === "visit" || fromPreparation === String(visit.id));
  return { visit, fromVisit, invalid, pending, explicit, query };
}

type VisitRef = Pick<Appointment, "id" | "branch" | "client">;
type Params = Record<string, string | number | undefined>;

export function patientURL(client: number, tab: string, visit?: VisitRef, via = false, other: Params = {}) {
  const path = patientSectionPath("/app/patients/" + client, tab);
  const query = new URLSearchParams();
  if (visit && visit.client === client) {
    query.set("v", String(visit.id));
    if (via) query.set("via", "visit");
    if (visit.branch && tab === "administration") query.set("branch", String(visit.branch));
  }
  for (const [key, value] of Object.entries(other)) {
    if (value !== undefined && key !== "v" && key !== "via") query.set(key, String(value));
  }
  return query.size ? path + "?" + query : path;
}

// Only pass identifiers and whitelisted display options between the two routes.
export function patientOrigin(client: number, search: string, section: string, visit: VisitRef) {
  const params = new URLSearchParams(search);
  const keep: Params = {};
  const safe = /^(clinical|exam|visit|planSource|asOf|version|tooth|section|branch|scope|page|per|from|to|author|status|snapshot|paymentKind|doctor|visitBranch|visitPage|visitScope|visitFrom|visitTo|dentition|appointment)$/;
  for (const [key, value] of params) {
    if (safe.test(key) && /^(?:[1-9]\d{0,15}|[a-z_]{1,24}|\d{4}-\d{2}-\d{2})$/.test(value)) keep[key] = value;
  }
  return patientURL(client, section, visit, false, keep);
}

export function visitURL(visit: VisitRef, section?: string) {
  return "/app/appointments/" + visit.id + (section ? "?via=" + encodeURIComponent(section) : "");
}

export function useVisitLabels(zone: string) {
  const { t, language } = useI18n();
  const locale = { ru: "ru-RU", kk: "kk-KZ", en: "en-GB" }[language];
  const day = (value: string) => value.length === 10 ? value : dateInTimeZone(value, zone);
  const today = todayInTimeZone(zone);
  function date(value: string, year = false, long = false) {
    const parts = new Intl.DateTimeFormat(locale, {
      timeZone: "UTC", day: "numeric", month: long ? "long" : "short", ...(year ? { year: "numeric" } : {}),
    }).formatToParts(new Date(day(value) + "T12:00:00Z"));
    return parts.filter(part => part.type !== "literal").map(part => part.value.replace(/\.$/, "")).join(" ");
  }
  const clock = (value: string) => new Intl.DateTimeFormat(locale, {
    timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(new Date(value));
  const interval = (visit: Appointment) => clock(visit.start_at) + "–" + clock(visit.end_at);
  const label = (visit: Appointment) => date(visit.start_at) + ", " + clock(visit.start_at);
  const reason = (visit: Appointment) => visit.booking_reason?.trim() || t("dental.page.notSpecified");
  const visitType = (visit: Appointment) => visit.booking_first_visit == null ? "" : t(visit.booking_first_visit ? "dental.page.first" : "dental.page.repeat");
  const birth = (value?: string | null) => {
    if (!value) return "";
    const age = Number(today.slice(0, 4)) - Number(value.slice(0, 4)) - Number(today.slice(5) < value.slice(5));
    const units = new Intl.NumberFormat(locale, { style: "unit", unit: "year", unitDisplay: "long" }).format(age);
    return value.split("-").reverse().join(".") + (age >= 0 ? " (" + units + ")" : "");
  };
  return { day, today, date, clock, interval, label, reason, visitType, birth };
}
