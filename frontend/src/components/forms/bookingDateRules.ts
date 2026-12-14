// Both dates are local calendar dates (YYYY-MM-DD) in the clinic, not UTC instants.
export function isMinorOnVisit(birth?: string, visitDate?: string): boolean {
  if (!birth || !visitDate || !/^\d{4}-\d{2}-\d{2}$/.test(birth) || !/^\d{4}-\d{2}-\d{2}$/.test(visitDate)) return false;
  const years = Number(visitDate.slice(0, 4)) - Number(birth.slice(0, 4));
  return years < 18 || (years === 18 && visitDate.slice(5) < birth.slice(5));
}

export function reminderBeforeVisit(start: string, leadHours: number): string {
  const at = Date.parse(start) - leadHours * 3_600_000;
  return leadHours > 0 && Number.isFinite(at) ? new Date(at).toISOString() : "";
}
