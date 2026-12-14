import { appointmentsApi } from "../../api/appointments";
import type { Appointment } from "../../types";
import { nextRecordDay } from "../calendar/recordFilters";
import { numericId } from "./visitContext";

export const statuses = ["created", "confirmed", "rescheduled", "completed", "cancelled", "no_show"];
const periods = ["all", "today", "next", "past", "plans"];
export const resetVisitFilters = { visitBranch: "", doctor: "", status: "", visitFrom: "", visitTo: "" };
export type VisitFilters = typeof resetVisitFilters;

export function visitSearch(query: URLSearchParams) {
  const day = (name: string) => {
    const value = query.get(name) ?? "";
    return /^\d{4}-\d{2}-\d{2}$/.test(value) && !isNaN(Date.parse(value)) ? value : "";
  };
  const status = query.get("status") || "";
  const period = query.get("visitScope") || query.get("scope") || "all";
  const per = Number(query.get("per"));
  const filters: VisitFilters = {
    visitBranch: String(numericId(query.get("visitBranch")) ?? ""),
    doctor: String(numericId(query.get("doctor")) ?? ""),
    status: statuses.includes(status) ? status : "", visitFrom: day("visitFrom"), visitTo: day("visitTo"),
  };
  return { filters, period: periods.includes(period) ? period : "all", page: numericId(query.get("visitPage")) || 1,
    size: [10, 20, 50, 100].includes(per) ? per : 20 };
}

export async function readVisits(patient: { business: number; client: number }, query: ReturnType<typeof visitSearch>, today: string, signal: AbortSignal) {
  const { period, filters, page, size } = query;
  const { visitBranch, doctor, status, visitFrom, visitTo } = filters;
  const after = nextRecordDay(today);
  const from = [visitFrom, period === "today" ? today : period === "next" ? after : ""].sort().pop();
  const to = [visitTo && nextRecordDay(visitTo), period === "today" ? after : ""].filter(Boolean).sort()[0];
  const empty = { results: [] as Appointment[], count: 0 };
  if (from && to && from >= to) return empty;
  const params = { ...patient, branch: visitBranch || undefined, resource: doctor || undefined, status: status || undefined,
    start_from: from || undefined, start_to: to || undefined, ordering: "-start_at" };
  const fetchPage = async (extra: Record<string, string | number | undefined>) => {
    signal.throwIfAborted();
    const result = await appointmentsApi.workspace({ ...params, page, page_size: size, ...extra });
    signal.throwIfAborted();
    if (result.results.some(visit => visit.business !== patient.business || visit.client !== patient.client)) {
      throw new Error("Unrelated booking in patient visit list");
    }
    return result;
  };
  if (period !== "past") return fetchPage({ workflow: period === "next" ? "planned" : undefined });

  // The CRM has no single predicate for (before today OR already closed).
  // Combine disjoint date ranges. Only fetch the closed rows from today
  // onwards and the old page(s) needed for the requested window.
  const terminal = ["completed", "cancelled", "no_show"];
  if (status && terminal.includes(status)) return fetchPage({});
  const end = to && to < today ? to : today;
  const recent: Appointment[] = [];
  if (!status && (!to || to > today)) {
    for (const workflow of terminal) {
      let index = 1;
      for (;;) {
        const result = await fetchPage({ start_from: from && from > today ? from : today, workflow, page: index++, page_size: 100 });
        recent.push(...result.results.filter(item => !recent.some(v => v.id === item.id)));
        if (!result.next || !result.results.length) break;
      }
    }
    recent.sort((a, b) => Date.parse(b.start_at) - Date.parse(a.start_at) || b.id - a.id);
  }
  const offset = (page - 1) * size;
  const results = recent.slice(offset, offset + size);
  if (from && from >= end) return { count: recent.length, results };
  const oldStart = Math.max(0, offset - recent.length);
  const first = Math.floor(oldStart / size) + 1;
  const old = await fetchPage({ start_to: end, page: first });
  const needed = size - results.length;
  const older = old.results.slice(oldStart % size, oldStart % size + needed);
  if (older.length < needed && old.next) {
    const more = await fetchPage({ start_to: end, page: first + 1 });
    older.push(...more.results.slice(0, needed - older.length));
  }
  return { count: recent.length + old.count, results: [...results, ...older] };
}
