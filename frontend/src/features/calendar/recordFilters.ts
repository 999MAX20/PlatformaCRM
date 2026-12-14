export const recordWorkflows = ["planned", "completed", "cancelled", "no_show"] as const;

export const recordAdvancedKeys = ["resource", "physical_resource", "responsible_user", "confirmed", "branch"] as const;
const recordFilterKeys = ["search", "from", "to", "from_time", "to_time", "workflow", "attention", "client", "my_practice", ...recordAdvancedKeys, "ordering", "page", "custom_field", "custom_operator", "custom_value"];

export function patchRecordFilters(current: URLSearchParams, patch: Record<string, string>) {
  const next = new URLSearchParams(current);
  if ("from" in patch || "to" in patch) {
    next.delete("from_time");
    next.delete("to_time");
    next.delete("my_practice");
  }
  Object.entries(patch).forEach(([key, value]) => { if (value) next.set(key, value); else next.delete(key); });
  next.delete("page");
  return next;
}

export function resetRecordFilters(current: URLSearchParams, today?: string) {
  const next = new URLSearchParams(current);
  recordFilterKeys.forEach(key => next.delete(key));
  if (today) { next.set("from", today); next.set("to", today); }
  return next;
}

export function nextRecordDay(day: string) {
  const value = new Date(`${day}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(value.getTime()) || value.toISOString().slice(0, 10) !== day) return day;
  value.setUTCDate(value.getUTCDate() + 1);
  return value.toISOString().slice(0, 10);
}

export function recordWorkspaceParams(params: URLSearchParams, today: string, business: number) {
  const attention = params.get("attention") || undefined;
  const client = params.get("client") || undefined;
  const physicalResource = params.get("physical_resource") || undefined;
  const myToday = params.get("my_practice") === "1";
  const from = myToday ? today : params.get("from") || (attention || client || physicalResource ? undefined : today);
  const to = myToday ? today : params.get("to") || from;
  return {
    ...(params.has("custom_field") ? { custom_field: params.get("custom_field")!, custom_operator: params.get("custom_operator") || "equals", custom_value: params.get("custom_value") || "" } : {}),
    business, attention, client, start_from: from, start_to: to ? nextRecordDay(to) : undefined,
    my_practice: myToday ? "true" : undefined,
    from_time: myToday ? undefined : params.get("from_time") || undefined,
    to_time: myToday ? undefined : params.get("to_time") || undefined,
    q: params.get("search") || undefined,
    workflow: params.get("workflow") || undefined,
    confirmed: params.get("confirmed") || undefined,
    branch: params.get("branch") || undefined,
    resource: params.get("resource") || undefined,
    physical_resource: physicalResource,
    responsible_user: params.get("responsible_user") || undefined,
    ordering: params.get("ordering") || "start_at",
    page: params.get("page") || "1", page_size: params.get("page_size") || "20",
  };
}

export function recordReturnPath(value: unknown) {
  return typeof value === "string" && !/[\r\n\t]/.test(value) &&
    /^\/app\/(?:appointments|calendar|dashboard|(?:clients|leads|deals)(?:\/\d+)?|patients(?:\/\d+(?:\/(?:medical-record|visits|documents|payments|patient-data))?)?)(?:\?[^#]*)?$/.test(value)
    ? value : "/app/appointments";
}
