import { calendarText, parseCalendarText } from "../../../components/ui/calendarText.ts";

type Period = { date_from: string; date_to: string };
const datePattern = String.raw`\d{4}-\d{2}-\d{2}|\d{2}\.\d{2}\.\d{4}`;
const explicitRange = new RegExp(`^(?:(?:с|from) )?(${datePattern})(?: (?:по|to|through) |\\s*[–—-]\\s*)(${datePattern})$|^(${datePattern}) бастап (${datePattern}) дейін$`, "u");

export function form057Period(from?: string | null, to?: string | null): Period | undefined {
  if (!from || !to || from > to || to === "9999-12-31") return undefined;
  if (parseCalendarText(calendarText(from)) !== from || parseCalendarText(calendarText(to)) !== to) return undefined;
  // The report API accepts at most 31 calendar days, including both endpoints.
  const span = Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`);
  if (span >= 31 * 86_400_000) return undefined;
  return { date_from: from, date_to: to };
}

export function requestedForm057Period(text: string | undefined, today: string): Period | undefined {
  if (!text) return undefined;
  if (text === "за прошлый месяц" || text === "last month" || text === "for last month" || text === "өткен ай" || text === "өткен айға") {
    return monthPeriod(today, -1);
  }
  if (text === "за этот месяц" || text === "за текущий месяц" || text === "this month" || text === "for this month" || text === "осы ай" || text === "осы айға") {
    return monthPeriod(today, 0);
  }
  const match = explicitRange.exec(text.replace(/^за период /u, ""));
  if (!match) return undefined;
  const from = match[1] ?? match[3];
  const to = match[2] ?? match[4];
  return form057Period(from.includes(".") ? parseCalendarText(from) : from, to.includes(".") ? parseCalendarText(to) : to);
}

function monthPeriod(today: string, offset: number) {
  const first = new Date(`${today}T00:00:00Z`);
  if (!Number.isFinite(first.getTime())) return undefined;
  first.setUTCMonth(first.getUTCMonth() + offset, 1);
  const last = new Date(first);
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  return form057Period(first.toISOString().slice(0, 10), last.toISOString().slice(0, 10));
}
