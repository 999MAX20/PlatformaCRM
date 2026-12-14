import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { ListChecks, Plus } from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { tasksApi } from "../../../api/tasks";
import { Button } from "../../../components/ui/Button";
import { ErrorState, LoadingState } from "../../../components/ui/StateViews";
import { useI18n } from "../../../lib/i18n";
import { hasPermission } from "../../../lib/permissions";
import { taskTitle } from "../../../lib/taskCopy";
import type { Task } from "../../../types";
import { useAuth } from "../../auth/AuthProvider";
import { TaskEditor } from "../../tasks/components/TaskEditor";
import { taskDateInput, taskGroup } from "../../tasks/workspaceUtils";
import "./bookingTasks.css";

const TaskInspector = lazy(() => import("../../tasks/components/TaskInspector")
  .then(module => ({ default: module.TaskInspector })));

type BookingTaskProps = {
  business: number; client: number; appointment?: number; zone: string; open?: (id: number) => void;
};

async function refreshTasks(cache: QueryClient) {
  await Promise.all(["tasks", "task", "task-summary", "task-workload", "task-activity", "crm-card"]
    .map(key => cache.invalidateQueries({ queryKey: [key] })));
}

function BookingTaskRow({ task, zone, open, edit }: Pick<BookingTaskProps, "zone" | "open"> & {
  task: Task; edit: () => void;
}) {
  const { t, language } = useI18n();
  const cache = useQueryClient();
  const [inspecting, setInspecting] = useState(false);
  const attempt = useRef<{ signature: string; key: string } | null>(null);
  const command = useMutation({
    mutationFn: (action: "complete" | "reopen") => {
      const signature = [task.id, task.updated_at, action].join("/");
      if (attempt.current?.signature !== signature) attempt.current = { signature, key: crypto.randomUUID() };
      return tasksApi.command({ task, action, key: attempt.current.key });
    },
    onSuccess: async () => {
      attempt.current = null;
      await refreshTasks(cache);
    },
  });

  const done = task.status === "done";
  const overdue = taskGroup(task, zone) === "overdue";
  const action = done ? "reopen" : "complete";
  const title = taskTitle(task, t);
  const show = () => open ? open(task.id) : setInspecting(true);
  const canEdit = task.available_actions?.includes("edit");
  const onTitle = canEdit ? edit : show;
  const date = task.due_at && new Intl.DateTimeFormat(language, {
    timeZone: zone, day: "2-digit", month: "2-digit", year: "numeric",
  }).format(new Date(task.due_at));
  const details = [task.assignee_name || t("taskWorkspace.unassigned"),
    task.appointment ? `№${task.appointment}` : t("medical.booking.surface.byPatient"),
    date, taskDateInput(task.due_at, zone).split("T")[1]];
  const icon = <ListChecks size={18} aria-hidden />;
  return <>
    <div className="bk-task-row">
      {open && canEdit ? <button type="button" className="bk-task-link" onClick={show}
        title={t("taskWorkspace.expand")} aria-label={`${t("taskWorkspace.expand")} · ${title}`}>{icon}</button> : icon}
      <button type="button" id={`task-row-${task.id}`} className="bk-task-content bk-task-title" onClick={onTitle}
        disabled={command.isPending} aria-label={title} aria-describedby={`task-details-${task.id}`}>
        <strong>{title}</strong>
        <small id={`task-details-${task.id}`}>{details.filter(Boolean).join(" / ")}</small>
      </button>
      <div className="bk-task-actions">
        <span className="bk-task-status" data-state={overdue ? "overdue" : task.status}>
          {t(overdue ? "taskWorkspace.overdueLabel" : done ? "medical.booking.plan.done" : `taskWorkspace.status.${task.status}`)}
        </span>
        {task.available_actions?.includes(action) && <Button type="button" variant="secondary"
          disabled={command.isPending} onClick={() => command.mutate(action)}>
          {t(done ? "taskWorkspace.resume" : "taskWorkspace.complete")}
        </Button>}
      </div>
    </div>
    {command.error && <ErrorState inFlow error={command.error} />}
    {inspecting && <Suspense fallback={<LoadingState />}>
      <TaskInspector id={task.id} business={task.business} zone={zone} suspendGuard onClose={() => setInspecting(false)} />
    </Suspense>}
  </>;
}

export function BookingTasks(props: BookingTaskProps) {
  return <BookingTaskList key={`${props.business}/${props.client}/${props.appointment}`} {...props} />;
}

function BookingTaskList({ business, client, appointment, zone, open }: BookingTaskProps) {
  const { t } = useI18n();
  const { user } = useAuth();
  const cache = useQueryClient();
  const [forVisit, setForVisit] = useState(Boolean(appointment));
  const [editor, setEditor] = useState<Task | "new">();
  const [page, setPage] = useState(1);
  const [focusTarget, setFocusTarget] = useState<number | "new">();
  const list = useRef<HTMLElement>(null);
  const visit = forVisit ? appointment : undefined;
  const query = useQuery({
    queryKey: ["tasks", "booking", business, user?.id, client, visit, page],
    queryFn: ({ signal }) => tasksApi.listPage({ business, page, page_size: 10,
      ...(visit ? { appointment_ids: String(visit) } : { client_ids: String(client) }) }, signal),
    retry: false, gcTime: 0,
  });
  useEffect(() => {
    if (!focusTarget || editor || (focusTarget !== "new" && query.isFetching)) return;
    const frame = requestAnimationFrame(() => {
      const selector = focusTarget === "new" ? "[data-create-task]" : `#task-row-${focusTarget}`;
      list.current?.querySelector<HTMLButtonElement>(selector)?.focus();
      setFocusTarget(undefined);
    });
    return () => cancelAnimationFrame(frame);
  }, [focusTarget, editor, query.isFetching, query.data]);
  return <section ref={list} className="bk-tasks">
    <div className="bk-task-head">
      <div>
        <h3>{t("medical.booking.draft.tasks")}</h3>
        {!visit && hasPermission(user, business, "tasks", "create") && <small>{t("booking.keepPatientTask")}</small>}
      </div>
      {hasPermission(user, business, "tasks", "create") &&
        <Button data-create-task type="button" onClick={() => setEditor("new")}><Plus size={16} aria-hidden />{t("taskWorkspace.create")}</Button>}
    </div>
    {appointment && <div className="bk-segment">
      <button type="button" aria-pressed={forVisit} onClick={() => { setPage(1); setForVisit(true); }}>{t("booking.byVisit")}</button>
      <button type="button" aria-pressed={!forVisit} onClick={() => { setPage(1); setForVisit(false); }}>{t("medical.booking.surface.byPatient")}</button>
    </div>}
    {query.error ? <ErrorState inFlow error={query.error} onReadRetry={() => query.refetch()} />
      : !query.data ? <LoadingState /> : <>
        {!query.data.results.length && <p className="bk-empty">{t("tasks.emptyTitle")}</p>}
        {query.data.results.map(task => <BookingTaskRow key={task.id} task={task} zone={zone}
          open={open} edit={() => setEditor(task)} />)}
        {(query.data.previous || query.data.next) && <div className="flex gap-2">
          <Button type="button" variant="secondary" disabled={!query.data.previous} onClick={() => setPage(page - 1)}>{t("pagination.previous")}</Button>
          <Button type="button" variant="secondary" disabled={!query.data.next} onClick={() => setPage(page + 1)}>{t("pagination.next")}</Button>
        </div>}
      </>}
    {editor && <TaskEditor business={business} zone={zone} parentDirty={!appointment} fixedRelations
      task={editor === "new" ? undefined : editor} initialClient={editor === "new" ? client : undefined}
      initialAppointment={editor === "new" ? visit : undefined} onClose={() => {
        setFocusTarget(editor === "new" ? "new" : editor.id);
        setEditor(undefined);
      }}
      onSaved={saved => {
        setFocusTarget(saved.id);
        setEditor(undefined);
        if (editor === "new") setPage(1);
        void refreshTasks(cache);
      }} />}
  </section>;
}
