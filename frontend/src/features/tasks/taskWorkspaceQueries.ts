import { queryOptions } from "@tanstack/react-query";
import { tasksApi, type TaskListParams } from "../../api/tasks";
import { todayInTimeZone } from "../../lib/format";
import type { Id } from "../../types";
import { taskDateISO } from "./workspaceUtils";

export function taskWorkspaceParams(business: Id, params: URLSearchParams, search = params.get("search") || "", locale = "ru", zone = "UTC") {
  const scope = params.get("tab") || "my";
  const bucket = params.get("bucket") || "active";
  const due = params.get("due");
  const week = due === "week" ? new Date(`${todayInTimeZone(zone)}T00:00:00Z`) : undefined;
  if (week) week.setUTCDate(week.getUTCDate() + 7);
  const weekEnd = week && taskDateISO(`${week.toISOString().slice(0, 10)}T00:00`, zone);
  const base: TaskListParams = {
    business, tab: scope === "all" ? undefined : scope, search: search || undefined, locale,
    priority: params.get("priority") || undefined, assignee: params.get("assignee") || undefined,
    appointment_ids: params.get("appointment_ids") || undefined,
  };
  const list: TaskListParams = {
    ...base, status: bucket === "done" || bucket === "cancelled" ? bucket : params.get("status") || "active",
    bucket: ["overdue", "today", "noDue"].includes(bucket) ? bucket : undefined,
    ...(due && due !== "week" ? { due } : {}),
    ...(weekEnd ? { due_from: taskDateISO(`${todayInTimeZone(zone)}T00:00`, zone) ?? undefined, due_to: new Date(Date.parse(weekEnd) - 1).toISOString() } : {}),
    ordering: "smart",
    page: Math.max(1, Number.parseInt(params.get("page") || "", 10) || 1),
    page_size: [10, 20, 30, 50, 100].includes(Number(params.get("page_size"))) ? Number(params.get("page_size")) : 20,
  };
  return { base, list };
}

export function taskWorkspaceQuery(params: TaskListParams) {
  return queryOptions({
    queryKey: ["tasks", "workspace", params],
    queryFn: () => tasksApi.listPage(params),
  });
}
