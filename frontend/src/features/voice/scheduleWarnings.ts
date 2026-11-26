import type { Interval } from "../../api/branches";

export function outsideOpeningHours(shifts: Interval[], opening: Interval[]): Interval[] {
  const result: Interval[] = [];
  const ordered = [...opening].sort((left, right) => left.start.localeCompare(right.start));
  for (const shift of shifts) {
    if (!shift.start || !shift.end || shift.start >= shift.end) continue;
    let start = shift.start;
    for (const interval of ordered) {
      if (interval.end <= start || interval.start >= shift.end) continue;
      if (interval.start > start) result.push({ start, end: interval.start });
      start = interval.end > start ? interval.end : start;
      if (start >= shift.end) break;
    }
    if (start < shift.end) result.push({ start, end: shift.end });
  }
  return result;
}

export function scheduleComparisonDates(start: string, weekdays: number[]) {
  const date = new Date(`${start}T12:00:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== start) return [];
  const weekday = (date.getUTCDay() + 6) % 7;
  return [...new Set(weekdays)].sort().map(day => {
    const next = new Date(date);
    next.setUTCDate(next.getUTCDate() + (day - weekday + 7) % 7);
    return next.toISOString().slice(0, 10);
  });
}
