import { useCallback, useMemo } from "react";
import { useSearchParams } from "react-router";

export type CrmFilterKind = "clients" | "leads" | "deals";
export type CrmFilterValues = Record<string, string>;
export const crmFilterKeys = ["search", "quick", "scope", "statuses", "source", "assignees", "tag", "tag_mode", "segment", "created_from", "created_to", "expected_close_from", "expected_close_to", "amount_min", "amount_max", "attention_reason", "archive", "handoff", "stage", "pipeline"] as const;
const clientFilterKeys = ["search", "quick", "source", "tag", "tag_mode", "created_from", "created_to", "archive", "appointment", "appointment_from", "appointment_to", "task", "contact", "custom_field", "custom_operator", "custom_value"] as const;
export const privateClientFilterKeys = ["search", "custom_field", "custom_operator", "custom_value"] as const;
type PrivateFilters = {
  values: CrmFilterValues;
  setValues: (values: CrmFilterValues) => void;
};
export const crmFilterKeysFor = (kind: CrmFilterKind): readonly string[] => kind === "clients" ? clientFilterKeys : crmFilterKeys;
export function crmFilterDefaults(kind: CrmFilterKind): CrmFilterValues {
  return { ...Object.fromEntries(crmFilterKeysFor(kind).map(key => [key, ""])), quick: "all", scope: "all", archive: "active", tag_mode: "any", statuses: kind === "leads" ? "new,contacted,in_progress" : kind === "deals" ? "open" : "" };
}
function normalize(kind: CrmFilterKind, next: CrmFilterValues, patch: CrmFilterValues): CrmFilterValues {
  if (kind === "clients") { next.scope = "all"; next.quick = ["all", "no_reply"].includes(next.quick) ? next.quick : "all"; }
  if (kind === "leads" && !["all", "new", "in_progress", "attention"].includes(next.quick)) next.quick = "all";
  if (kind === "deals" && !["all", "hot", "no_tasks"].includes(next.quick)) next.quick = "all";
  if (patch.quick && patch.quick !== "all" && patch.statuses === undefined && patch.archive === undefined && kind !== "clients") {
    next.statuses = crmFilterDefaults(kind).statuses;
    next.archive = "active";
  }
  if ((patch.statuses !== undefined && patch.statuses !== crmFilterDefaults(kind).statuses) || (patch.archive && patch.archive !== "active")) next.quick = "all";
  if (patch.scope === "mine") next.assignees = "";
  if (patch.assignees) next.scope = "all";
  if (kind === "clients") {
    if (next.custom_field && next.custom_operator !== "is_empty" && !next.custom_value?.trim()) next.custom_field = "";
    if (!next.custom_field) { next.custom_operator = ""; next.custom_value = ""; }
    if (next.custom_operator === "is_empty") next.custom_value = "";
    for (const key of crmFilterKeys) if (!(clientFilterKeys as readonly string[]).includes(key)) delete next[key];
    if (next.appointment !== "period") { next.appointment_from = ""; next.appointment_to = ""; }
  }
  return next;
}

/** Shareable filters use the URL. The client list keeps free-text values in memory. */
export function useCrmFilters(kind: CrmFilterKind, privateFilters?: PrivateFilters) {
  const [params, setParams] = useSearchParams();
  const serialized = params.toString();
  const state = useMemo(() => {
    const query = new URLSearchParams(serialized);
    const result = crmFilterDefaults(kind);
    for (const key of crmFilterKeysFor(kind)) if (query.has(key)) result[key] = query.get(key) || "";
    // Keep existing deep links useful while dropping misleading legacy quick labels.
    if (!query.has("quick") && kind === "leads") result.quick = query.get("filter") || "all";
    if (query.get("filter") === "mine" || query.get("quick") === "mine") { result.scope = "mine"; result.quick = "all"; }
    if (query.get("filter") === "unanswered" || query.get("filter") === "hot") { result.assignees = "unassigned"; result.quick = query.get("filter") === "hot" ? "new" : "all"; }
    if (!query.has("statuses") && query.has("status")) result.statuses = query.get("status") || result.statuses;
    if (!query.has("assignees") && query.has("owner")) result.assignees = query.get("owner") || "";
    for (const [oldKey, newKey] of [["from", "created_from"], ["to", "created_to"], ["min", "amount_min"], ["max", "amount_max"]]) if (!query.has(newKey) && query.has(oldKey)) result[newKey] = query.get(oldKey) || "";
    if (kind !== "clients" && (result.statuses !== crmFilterDefaults(kind).statuses || result.archive !== "active")) result.quick = "all";
    return normalize(kind, { ...result, ...privateFilters?.values }, {});
  }, [serialized, kind, privateFilters?.values]);
  const update = useCallback((patch: CrmFilterValues, replace = false) => {
    const defaults = crmFilterDefaults(kind);
    const next = normalize(kind, { ...state, ...patch }, patch);
    if (privateFilters) {
      const values = Object.fromEntries(privateClientFilterKeys.map(key => [key, next[key]]));
      if (privateClientFilterKeys.some(key => values[key] !== privateFilters.values[key])) privateFilters.setValues(values);
    }
    const query = new URLSearchParams(serialized);
    for (const key of ["filter", "status", "owner", "from", "to", "min", "max"]) query.delete(key);
    if (kind === "clients") for (const key of crmFilterKeys) {
      if (!(clientFilterKeys as readonly string[]).includes(key)) query.delete(key);
    }
    for (const key of crmFilterKeysFor(kind)) {
      if (privateFilters && (privateClientFilterKeys as readonly string[]).includes(key)) query.delete(key);
      else if (next[key] && next[key] !== defaults[key]) query.set(key, next[key]); else query.delete(key);
    }
    query.delete("page");
    if (!privateFilters || query.toString() !== serialized) setParams(query, { replace });
  }, [kind, state, setParams, serialized, privateFilters]);
  const reset = () => update({ ...crmFilterDefaults(kind), pipeline: state.pipeline });
  const defaults = crmFilterDefaults(kind);
  const hasFilters = crmFilterKeysFor(kind).some(key => key !== "pipeline" && Boolean(state[key]) && state[key] !== defaults[key]);
  return { state, update, reset, hasFilters };
}

export function crmFilterParams(kind: CrmFilterKind, state: CrmFilterValues) {
  const params: Record<string, string> = { workspace: "true" };
  for (const key of crmFilterKeysFor(kind)) if (state[key]) params[key] = state[key];
  if (kind === "clients") { params.q = state.search; params.quick_filter = state.quick; delete params.quick; }
  if (state.archive !== "active") params.include_archived = "true";
  return params;
}
