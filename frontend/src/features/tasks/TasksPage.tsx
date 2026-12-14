import { useSectionQueryFailure } from "../../components/ui/SectionReadFailure";
import { taskTitle } from "../../lib/taskCopy";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Plus, Search } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { normalizeAppError } from "../../api/appError";
import { tasksApi } from "../../api/tasks";
import { taskWorkspaceParams, taskWorkspaceQuery } from "./taskWorkspaceQueries";
import { usePageHeader } from "../../components/layout/PageHeaderContext";
import { CrmDataTable } from "../../components/crm/CrmDataTable";
import { CrmListToolbar, CrmListWorkspace } from "../../components/crm/CrmListWorkspace";
import { CrmPagination } from "../../components/crm/CrmPagination";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { Select } from "../../components/ui/Select";
import { SearchableSelect } from "../../components/ui/SearchableSelect";
import { EmptyState, ErrorState, ForbiddenState, LoadingState } from "../../components/ui/StateViews";
import { usePageLoading } from "../../components/ui/PageLoadingBoundary";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { useClientCreateIntent } from "../../hooks/useClientCreateIntent";
import { useDebouncedValue } from "../../hooks/useDebouncedValue";
import { useI18n } from "../../lib/i18n";
import { hasPermission } from "../../lib/permissions";
import type { Client, Id } from "../../types";
import { useAuth } from "../auth/AuthProvider";
import { TaskEditor } from "./components/TaskEditor";
import { TaskInspector } from "./components/TaskInspector";
import { TaskStatus } from "./components/TaskStatus";
import { taskDateLabel, taskGroup } from "./workspaceUtils";

export function TasksPage() {
  const { business, isLoading, error } = useActiveBusiness();
  usePageLoading(isLoading);
  return business ? <TaskQueue key={business.id} business={business.id} zone={business.timezone || "UTC"} /> : isLoading ? <LoadingState /> : error ? <ErrorState error={error} /> : <ForbiddenState />;
}

function TaskQueue({ business, zone }: { business: Id; zone: string }) {
  const { t, language } = useI18n();
  const { user } = useAuth();
  const { setPageHeader } = usePageHeader();
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [creating, setCreating] = useState(false);
  const [inspectorBusy, setInspectorBusy] = useState(false);
  const [initialClient, setInitialClient] = useState<Id>();
  const scope = params.get("tab") || "my";
  const bucket = params.get("bucket") || "active";
  const status = bucket === "done" || bucket === "cancelled" ? bucket : params.get("status") || "active";
  const due = params.get("due") || ({ overdue: "past", today: "today", noDue: "none" } as Record<string, string>)[bucket] || "";
  const selected = Number(params.get("task")) || null;
  const search = params.get("search") || "";
  const debouncedSearch = useDebouncedValue(search, 250);
  const canCreate = hasPermission(user, business, "tasks", "create");
  const canUpdate = hasPermission(user, business, "tasks", "update");
  const openCreate = useCallback(() => { setInitialClient(undefined); setCreating(true); }, []);
  const openLinked = useCallback((client: Client | null) => { setInitialClient(client?.id); setCreating(true); }, []);
  const context = useClientCreateIntent({ businessId: business, allowed: canCreate, onOpen: openLinked });
  const updateFilters = (patch: Record<string, string>) => setParams(previous => {
    const next = new URLSearchParams(previous);
    if (Object.keys(patch).some(key => key !== "page" && key !== "task" && key !== "focus")) next.delete("page");
    for (const [key, value] of Object.entries(patch)) {
      if (value) next.set(key, value); else next.delete(key);
    }
    return next;
  }, { replace: true, preventScrollReset: true });
  const update = (key: string, value: string) => updateFilters({ [key]: value });
  const { list: listParams } = taskWorkspaceParams(business, params, debouncedSearch, language, zone);
  const list = useQuery(taskWorkspaceQuery(listParams));
  useEffect(() => {
    if (list.isError && normalizeAppError(list.error).status === 404 && (listParams.page || 1) > 1) {
      setParams(current => {
        const next = new URLSearchParams(current);
        next.delete("page");
        return next;
      }, { replace: true, preventScrollReset: true });
    }
  }, [list.isError, list.error, listParams.page, setParams]);
  usePageLoading(list.isLoading);
  const assignees = useQuery({ queryKey: ["task-assignees", business], queryFn: () => tasksApi.assignees(business), enabled: scope === "all" && canUpdate });
  useEffect(() => {
    setPageHeader({ title: t("tasks.title"), primaryAction: canCreate ? { label: t("taskWorkspace.create"), icon: Plus, onClick: openCreate, disabled: inspectorBusy, showOnMobile: true, focusReturnId: "task-create-trigger" } : undefined });
    return () => setPageHeader(null);
  }, [canCreate, inspectorBusy, openCreate, setPageHeader, t]);
  const sectionFailure = useSectionQueryFailure(list);
  if (sectionFailure) return sectionFailure;
  const tasks = list.data?.results || [];
  const appointmentId = Number(params.get("appointment_ids")) || undefined;
  const hasFilters = Boolean(search || params.get("priority") || params.get("assignee") || status !== "active" || due || appointmentId);
  const reset = () => updateFilters({ search: "", priority: "", assignee: "", status: "", due: "", bucket: "", appointment_ids: "" });
  const close = () => update("task", "");
  const dueOptions = [
    { value: "", label: t("taskWorkspace.anyDue") },
    { value: "past", label: t("taskWorkspace.overdue") },
    { value: "today", label: t("taskWorkspace.today") },
    { value: "week", label: t("taskWorkspace.nextSevenDays") },
    { value: "none", label: t("taskWorkspace.noDue") },
  ];
  return <CrmListWorkspace title={t("tasks.title")} testId="tasks-workspace-ready"
    backLink={appointmentId ? <Link className="platforma-focus-ring flex min-h-11 w-fit items-center gap-2 text-brand-700" to={`/app/appointments/${appointmentId}`}>
      {t("crmCard.appointmentNumber", { id: appointmentId })}<ArrowRight size={16} aria-hidden />
    </Link> : null}>
    <CrmListToolbar testId="tasks-toolbar" className="max-lg:grid max-lg:grid-cols-2">
      <div className="col-span-2 inline-flex w-fit max-w-full flex-wrap gap-1 rounded-control border border-platforma-border bg-surface-muted p-1 lg:shrink-0 lg:p-0.5" role="group" aria-label={t("tasks.title")}>
        {["my", "all"].map(value => <Button key={value} variant={scope === value ? "primary" : "ghost"} className="min-h-11 lg:min-h-0 lg:h-[34px]"
          aria-pressed={scope === value} onClick={() => updateFilters({ tab: value, assignee: "" })}>
          {t(value === "all" ? "taskWorkspace.allAvailable" : "taskWorkspace.my")}
        </Button>)}
      </div>
      <div className="col-span-2 min-w-0 lg:w-72 lg:grow lg:max-w-sm">
        <Input className="lg:h-10 lg:min-h-10" leftIcon={<Search size={16} />} aria-label={t("taskWorkspace.search")} placeholder={t("taskWorkspace.search")} value={search} onChange={e => update("search", e.target.value)} />
      </div>
      <Select className="min-h-11 lg:h-10 lg:min-h-10 lg:min-w-36" aria-label={t("taskWorkspace.due")} value={due} options={dueOptions}
        onChange={e => updateFilters({ due: e.target.value, bucket: "", status: status === "active" ? "" : status })} />
      <Select className="min-h-11 lg:h-10 lg:min-h-10 lg:min-w-36" aria-label={t("taskWorkspace.allStatuses")} value={status}
        options={["active", "open", "in_progress", "waiting", "done", "cancelled"].map(value => ({
          value, label: t(value === "active" ? "taskWorkspace.active" : `taskWorkspace.status.${value}`),
        }))} onChange={e => updateFilters({ status: e.target.value === "active" ? "" : e.target.value, bucket: "", due })} />
      {scope === "all" && canUpdate ? <div className="col-span-2 min-w-0 lg:w-56">
        <SearchableSelect value={params.get("assignee") || ""} placeholder={t("taskWorkspace.allAssignees")}
          disabled={assignees.isPending} onChange={value => update("assignee", value)}
          options={[
            { value: "", label: t("taskWorkspace.allAssignees") },
            { value: "unassigned", label: t("taskWorkspace.unassigned") },
            ...(assignees.data || []).map(item => ({ value: String(item.id), label: item.name })),
          ]} />
      </div> : null}
      {hasFilters ? <Button className="col-span-2 min-h-11 justify-self-start" variant="ghost" onClick={reset}>{t("taskWorkspace.reset")}</Button> : null}
    </CrmListToolbar>
    {assignees.error ? <ErrorState error={assignees.error} onReadRetry={() => assignees.refetch({ cancelRefetch: false })} retrying={assignees.isFetching} /> : null}
    {context.error ? <ErrorState message={context.error} /> : null}
    <CrmDataTable testId="tasks-results" busy={list.isFetching} footer={!!list.data?.count && <CrmPagination compact shown={tasks.length} total={list.data.count}
      page={listParams.page || 1} pageSize={listParams.page_size || 20}
      onPageChange={page => update("page", String(page))} onPageSizeChange={size => update("page_size", String(size))}
      previousLabel={t("pagination.previous")} nextLabel={t("pagination.next")} />}>
      {list.isPending ? <div className="p-6"><LoadingState /></div> : list.error && !list.data ? <ErrorState error={list.error}
        onReadRetry={() => list.refetch({ cancelRefetch: false })} retrying={list.isFetching} /> : !tasks.length ? <div className="p-6">
        <EmptyState title={t(hasFilters ? "taskWorkspace.noResults" : "taskWorkspace.empty")} />
      </div> : <>
        <table className="block w-full text-left text-sm sm:table">
          <thead className="sr-only bg-surface-muted text-platforma-subtle sm:not-sr-only">
            <tr>{["taskColumn", "assignee", "due", "statusLabel"].map(key => <th key={key} scope="col" className="px-4 py-3 font-semibold">{t(`taskWorkspace.${key}`)}</th>)}</tr>
          </thead>
          <tbody className="block sm:table-row-group">
            {tasks.map(task => {
              const relation = task.relations?.find(link => link.type === "client") || task.relations?.find(link => link.type === "appointment");
              const overdue = taskGroup(task, zone) === "overdue";
              return <tr key={task.id} className={`grid grid-cols-2 items-start gap-x-3 gap-y-1 border-t border-platforma-border px-4 py-2 sm:table-row sm:align-middle ${selected === task.id ? "bg-brand-50" : "hover:bg-surface-hover"}`}>
                <td className="col-span-2 min-w-0 sm:w-1/2 sm:px-4 sm:py-2">
                  <button type="button" data-testid="task-row" data-focus-return-id={`task-row-${task.id}`} aria-haspopup="dialog"
                    onClick={() => update("task", String(task.id))} className="platforma-focus-ring inline-flex min-h-11 max-w-full items-center rounded-control break-words text-left font-semibold hover:text-brand-700 sm:min-h-7">
                    {taskTitle(task, t)}
                  </button>
                  {relation ? <div className="break-words text-xs text-platforma-subtle">{relation.title}</div> : null}
                </td>
                <td className="min-w-0 break-words text-platforma-subtle sm:px-4 sm:py-2">{task.assignee_name || t("taskWorkspace.unassigned")}</td>
                <td className="min-w-0 sm:px-4 sm:py-2">
                  <div className={`flex flex-wrap items-center gap-x-2 gap-y-1 ${overdue ? "font-semibold text-platforma-danger" : "text-platforma-subtle"}`}>
                  {task.due_at ? <time dateTime={task.due_at}>{taskDateLabel(task.due_at, zone, language)}</time> : t("taskWorkspace.noDue")}
                  {overdue ? <span className="text-xs">{t("taskWorkspace.overdueLabel")}</span> : null}
                  </div>
                </td>
                <td className="col-span-2 sm:px-4 sm:py-2"><TaskStatus status={task.status} /></td>
              </tr>;
            })}
          </tbody>
        </table>
      </>}
    </CrmDataTable>
    {selected ? <TaskInspector key={`${business}:${selected}`} id={selected} business={business} zone={zone} returnTo={`/app/tasks?${params}`}
      suspendGuard={creating} onBusyChange={setInspectorBusy} onClose={close} /> : null}
    {creating ? <TaskEditor business={business} zone={zone} initialClient={initialClient} initialAppointment={appointmentId}
      focusReminder={params.get("focus") === "reminder"}
      onClose={() => { setCreating(false); update("focus", ""); }}
      onSaved={task => {
        setCreating(false);
        setParams(current => { const next = new URLSearchParams(current); next.delete("focus"); next.set("task", String(task.id)); return next; }, { replace: true });
        void Promise.all(["tasks", "task-summary", "task-workload"].map(key => queryClient.invalidateQueries({ queryKey: [key] })));
      }} /> : null}
  </CrmListWorkspace>;
}
