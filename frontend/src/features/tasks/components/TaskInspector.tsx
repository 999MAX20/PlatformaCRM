import { useSectionQueryFailure } from "../../../components/ui/SectionReadFailure";
import { taskTitle, taskDescription } from "../../../lib/taskCopy";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, ArrowUpRight, Check, Clock, Eye, Pause, Pencil, Play, RotateCcw, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { activityEventsApi } from "../../../api/activities";
import { formatTimelineEventText } from "../../../components/crm/drawers/timelineHelpers";
import { normalizeAppError } from "../../../api/appError";
import { tasksApi } from "../../../api/tasks";
import { useActionConfirm } from "../../../components/actions/ActionConfirmProvider";
import { ActionMenu, type ActionMenuItem } from "../../../components/ui/ActionMenu";
import { Badge } from "../../../components/ui/Badge";
import { Button } from "../../../components/ui/Button";
import { Input } from "../../../components/ui/Input";
import { Modal } from "../../../components/ui/Modal";
import { ErrorState, LoadingState } from "../../../components/ui/StateViews";
import { usePageLoading } from "../../../components/ui/PageLoadingBoundary";
import { Tabs } from "../../../components/ui/Tabs";
import { Textarea } from "../../../components/ui/Textarea";
import { useI18n } from "../../../lib/i18n";
import { hasPermission } from "../../../lib/permissions";
import type { Id, Task } from "../../../types";
import { taskDateISO, taskDateLabel, taskGroup } from "../workspaceUtils";
import { TaskEditor } from "./TaskEditor";
import { TaskStatus } from "./TaskStatus";
import { TaskDraftGuard } from "./TaskDraftGuard";
import { useAuth } from "../../auth/AuthProvider";

export function TaskInspector({ id, business, zone, expanded = false, returnTo = "/app/tasks", suspendGuard = false, intent, onClose, onBusyChange }: {
  id: Id; business: Id; zone: string; expanded?: boolean; returnTo?: string; suspendGuard?: boolean; onClose: () => void; onBusyChange?: (busy: boolean) => void;
  intent?: { action: "edit" | "complete" | "cancel"; key: string };
}) {
  const { t, language } = useI18n();
  const { user } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const confirm = useActionConfirm();
  const [tab, setTab] = useState<"comments" | "history">("comments");
  const tabsId = useId();
  const taskTabs = ["comments", "history"] as const;
  const [comment, setComment] = useState("");
  const [editing, setEditing] = useState(false);
  const [dialog, setDialog] = useState<"wait" | "cancel" | "snooze" | "complete" | null>(null);
  const [reason, setReason] = useState("");
  const [until, setUntil] = useState("");
  const attempt = useRef<{ signature: string; key: string; task?: Task }>({ signature: "", key: "" });
  const heading = useRef<HTMLHeadingElement>(null);
  const taskQuery = useQuery({ queryKey: ["task", business, id], queryFn: () => tasksApi.getForBusiness(id, business) });
  const sectionFailure = useSectionQueryFailure(taskQuery);
  const task = taskQuery.data;
  const handledIntent = useRef("");
  useEffect(() => {
    if (!intent || !task || taskQuery.error || handledIntent.current === intent.key) return;
    handledIntent.current = intent.key;
    if (!task.available_actions?.includes(intent.action)) return;
    if (intent.action === "edit") setEditing(true);
    else setDialog(intent.action);
  }, [intent, task, taskQuery.error]);
  usePageLoading(expanded && taskQuery.isLoading);
  const comments = useQuery({ queryKey: ["task-comments", business, id], queryFn: () => tasksApi.comments(id), enabled: Boolean(task) && tab === "comments" });
  const history = useQuery({ queryKey: ["task-activity", business, id], queryFn: () => activityEventsApi.listForEntity({ entity_type: "Task", entity_id: id }), enabled: Boolean(task) && tab === "history" });
  const invalidate = async (updated?: Task) => {
    if (updated) queryClient.setQueryData(["task", business, id], updated);
    await Promise.all(["task", "tasks", "task-summary", "task-workload", "task-comments", "task-activity"].map(key => queryClient.invalidateQueries({ queryKey: [key] })));
  };
  const command = useMutation({
    mutationFn: async ({ action, payload = {} }: { action: string; payload?: Record<string, unknown> }) => {
      if (!task) throw new Error("Task unavailable");
      if (action === "wait") payload = { ...payload, waiting_until: taskDateISO(String(payload.waiting_until || ""), zone) };
      if (action === "snooze") payload = { ...payload, snoozed_until: taskDateISO(String(payload.snoozed_until || ""), zone) };
      const signature = JSON.stringify({ action, payload, id: task.id });
      if (attempt.current.signature !== signature) attempt.current = { signature, key: crypto.randomUUID(), task };
      return tasksApi.command({ task: attempt.current.task || task, action, payload, key: attempt.current.key });
    },
    onSuccess: async (result, variables) => {
      attempt.current = { signature: "", key: "" };
      if (variables.action === "add-comment") setComment("");
      setDialog(null); setReason(""); setUntil("");
      await invalidate(variables.action === "add-comment" ? undefined : result);
    },
  });
  useEffect(() => {
    onBusyChange?.(Boolean(comment.trim() || reason || until || editing || dialog || command.isPending));
    return () => onBusyChange?.(false);
  }, [comment, reason, until, editing, dialog, command.isPending, onBusyChange]);
  const close = async () => {
    if (command.isPending || editing || dialog) return;
    onClose();
  };
  useEffect(() => { if (expanded) heading.current?.focus(); }, [expanded, task?.id]);
  const openDialog = (value: "wait" | "cancel" | "snooze") => { command.reset(); setReason(""); setUntil(""); setDialog(value); };
  const closeDialog = async () => {
    if (command.isPending) return;
    if ((!reason && !until) || (await confirm({ title: t("taskWorkspace.discardTitle"), confirmLabel: t("taskWorkspace.discard"), cancelLabel: t("taskWorkspace.keepEditing"), tone: "warning" })).confirmed) { setDialog(null); setReason(""); setUntil(""); command.reset(); }
  };
  const allowed = (name: string) => task?.available_actions?.includes(name);
  const watching = Boolean(user && task?.watchers.includes(user.id));
  const actionItems: ActionMenuItem[] = [
    { key: "wait", label: t("taskWorkspace.wait"), icon: Pause, onSelect: () => openDialog("wait") },
    { key: "snooze", label: t("taskWorkspace.snooze"), icon: Clock, onSelect: () => openDialog("snooze") },
    { key: "watch", label: t(watching ? "taskWorkspace.watching" : "taskWorkspace.watch"), icon: Eye, disabled: watching, onSelect: () => command.mutate({ action: "add-watcher" }) },
    { key: "cancel", label: t("taskWorkspace.cancel"), icon: X, tone: "warning", onSelect: () => openDialog("cancel") },
  ].filter(item => allowed(item.key)) as ActionMenuItem[];
  const format = (value?: string | null) => taskDateLabel(value, zone, language);
  const conflict = command.error && normalizeAppError(command.error).category === "conflict";
  const booking = location.state?.taskBookingResult;
  const bookedId = booking?.business === business && booking?.taskId === id && Number.isSafeInteger(booking?.appointmentId) && booking.appointmentId > 0 ? booking.appointmentId : null;
  const clientLink = task?.relations?.find(link => link.type === "client");
  const canBook = Boolean(clientLink && task && !taskQuery.error && !task.is_archived && (task.system_copy || !task.appointment)
    && task.status !== "done" && task.status !== "cancelled" && hasPermission(user, business, "clients", "view") && hasPermission(user, business, "appointments", "create")
    && hasPermission(user, business, "appointments", "view"));
  const footer = task && !taskQuery.error && (allowed("complete") || canBook || bookedId) ? <div className="flex flex-wrap justify-end gap-2">
    {allowed("complete") ? <Button variant={canBook && !bookedId ? "secondary" : "primary"} disabled={command.isPending}
      onClick={() => command.mutate({ action: "complete" })}><Check size={17} />{t("taskWorkspace.complete")}</Button> : null}
    {bookedId && hasPermission(user, business, "appointments", "view") ? <Link className="platforma-focus-ring inline-flex min-h-11 items-center gap-2 rounded-control px-3 font-semibold text-brand-700" to={`/app/appointments/${bookedId}`}>
      {t("taskWorkspace.openBookedAppointment")}<ArrowRight size={16} aria-hidden />
    </Link> : canBook && clientLink ? <Button disabled={command.isPending} onClick={() => {
      const bookingParams = new URLSearchParams({ create: "1", client: String(clientLink.id) });
      navigate(`/app/appointments?${bookingParams}`, { state: { taskBooking: { returnTo: expanded ? `/app/tasks/${id}` : returnTo, taskId: id, business } } });
    }}>{t("taskWorkspace.bookAppointment")}</Button> : null}
  </div> : null;
  const content = <div className="space-y-5">
      {sectionFailure ? sectionFailure : taskQuery.isPending ? <LoadingState /> : taskQuery.error ? <ErrorState error={taskQuery.error}
        onReadRetry={() => taskQuery.refetch({ cancelRefetch: false })} retrying={taskQuery.isFetching} /> : task ? <>
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2"><TaskStatus status={task.status} />{taskGroup(task, zone) === "overdue" ? <Badge size="sm" variant="danger">{t("taskWorkspace.overdue")}</Badge> : null}</div>
          {expanded ? <h2 ref={heading} tabIndex={-1} className="break-words text-[22px] font-bold leading-[30px] outline-none">{taskTitle(task, t)}</h2> : null}
          <div className="flex flex-wrap gap-2">
            {(["start", "resume", "reopen"] as const).filter(allowed).map(action => <Button key={action} variant="secondary" disabled={command.isPending} onClick={() => command.mutate({ action })}>{action === "reopen" ? <RotateCcw size={17} /> : <Play size={17} />}{t(`taskWorkspace.${action}`)}</Button>)}
            {allowed("edit") ? <Button variant="secondary" aria-label={t("taskWorkspace.edit")} onClick={() => setEditing(true)}><Pencil size={17} /></Button> : null}
            {actionItems.length ? <ActionMenu label={t("taskWorkspace.actions")} overlay={expanded ? undefined : "modal"} items={actionItems} disabled={command.isPending} /> : null}
          </div>
        </div>
        {command.error && !dialog ? <ErrorState error={command.error} message={conflict ? t("taskWorkspace.conflict") : undefined} action={conflict ? <Button variant="secondary" onClick={async () => { await taskQuery.refetch(); attempt.current = { signature: "", key: "" }; command.reset(); }}>{t("taskWorkspace.refresh")}</Button> : undefined} /> : null}
        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm sm:grid-cols-3 [&_dd]:mt-1">
          {clientLink ? <div className="min-w-0">
            <dt className="text-platforma-subtle">{t("taskWorkspace.link.client")}</dt>
            <dd><Link to={clientLink.href} className="platforma-focus-ring inline-flex min-h-11 max-w-full items-center gap-1 font-medium text-brand-700">
              <span className="min-w-0 break-words">{clientLink.title}</span><ArrowRight className="shrink-0" size={14} aria-hidden />
            </Link></dd>
          </div> : null}
          {[ ["assignee", task.assignee_name || t("taskWorkspace.unassigned")], ["due", format(task.due_at)], ["priority", t(`taskWorkspace.priority.${task.priority}`)], ["reminder", format(task.reminder_at)], ["creator", task.created_by_name || "вЂ”"] ].map(([name, value]) => <div key={name} className="min-w-0"><dt className="text-platforma-subtle">{t(`taskWorkspace.${name}`)}</dt><dd className="break-words font-medium">{value}</dd></div>)}
        </dl>
        {task.status === "waiting" ? <div className="space-y-1 border-l-2 border-platforma-warning pl-3 text-sm"><p className="font-semibold">{t("taskWorkspace.waitingReason")}</p><p className="whitespace-pre-wrap break-words">{task.waiting_reason}</p>{task.waiting_until ? <p className="text-platforma-subtle">{t("taskWorkspace.waitingUntil")}: {format(task.waiting_until)}</p> : null}</div> : null}
        {task.snoozed_until && new Date(task.snoozed_until) > new Date() ? <p className="text-sm text-platforma-subtle">{t("taskWorkspace.snoozedUntil")}: {format(task.snoozed_until)}</p> : null}
        {task.status === "cancelled" ? <p className="whitespace-pre-wrap text-sm"><strong>{t("taskWorkspace.cancelReason")}: </strong>{task.cancel_reason}</p> : null}
        <section className="space-y-2 border-t border-platforma-border pt-5"><h3 className="text-base font-semibold">{t("taskWorkspace.description")}</h3><p className="whitespace-pre-wrap break-words text-sm leading-[22px] text-platforma-subtle">{taskDescription(task, t) || t("taskWorkspace.noDescription")}</p></section>
        {task.relations?.some(link => link.type !== "client") ? <section className="space-y-2 border-t border-platforma-border pt-5"><h3 className="text-base font-semibold">{t("taskWorkspace.links")}</h3>
          {task.relations.filter(link => link.type !== "client").map(link => <Link key={link.type} to={link.href} className="flex min-h-11 items-center gap-3 rounded-control px-2 text-sm hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-brand-500"><span className="w-28 shrink-0 text-platforma-subtle">{t(`taskWorkspace.link.${link.type}`)}</span><span className="min-w-0 flex-1 break-words font-medium">{link.title}{link.at ? <span className="block text-xs text-platforma-subtle">{format(link.at)}</span> : null}</span><ArrowUpRight size={16} className="shrink-0 text-platforma-subtle" /></Link>)}
        </section> : null}
        <section className="space-y-4 border-t border-platforma-border pt-4">
          <Tabs appearance="underline" className="gap-3 [&_[role=tab]]:min-h-11" idPrefix={tabsId}
            ariaLabel={t("taskWorkspace.comments") + " / " + t("taskWorkspace.history")}
            value={tab} options={taskTabs.map(value => ({ value, label: t(`taskWorkspace.${value}`) }))} onChange={setTab} />
          {taskTabs.filter(value => value !== tab).map(value => <div key={value} hidden role="tabpanel" id={`${tabsId}-panel-${value}`} aria-labelledby={`${tabsId}-tab-${value}`} />)}
          <div role="tabpanel" id={`${tabsId}-panel-${tab}`} aria-labelledby={`${tabsId}-tab-${tab}`} tabIndex={0} className="platforma-focus-ring space-y-4">
          {tab === "comments" ? <>
            {comments.isPending ? <LoadingState /> : comments.error ? <ErrorState error={comments.error} action={<Button variant="secondary" onClick={() => void comments.refetch()}>{t("taskWorkspace.refresh")}</Button>} /> : comments.data?.length ? comments.data.map(item => <article key={item.id} className="space-y-1 text-sm"><div className="flex flex-wrap justify-between gap-1"><strong>{item.author_name || item.author_email || "вЂ”"}</strong><time className="text-xs text-platforma-subtle">{format(item.created_at)}</time></div><p className="whitespace-pre-wrap break-words leading-[22px]">{item.text}</p></article>) : <p className="text-sm text-platforma-subtle">{t("taskWorkspace.noComments")}</p>}
            {allowed("comment") ? <form className="space-y-2" onSubmit={e => { e.preventDefault(); command.mutate({ action: "add-comment", payload: { text: comment.trim() } }); }}><Textarea label={t("taskWorkspace.comment")} value={comment} onChange={e => setComment(e.target.value)} rows={3} /><div className="flex justify-end"><Button type="submit" disabled={!comment.trim()} isLoading={command.isPending}>{t("taskWorkspace.send")}</Button></div></form> : null}
          </> : history.isPending ? <LoadingState /> : history.error ? <ErrorState error={history.error} action={<Button variant="secondary" onClick={() => void history.refetch()}>{t("taskWorkspace.refresh")}</Button>} /> : history.data?.length ? history.data.map(event => <article key={event.id} className="border-l border-platforma-border pl-3 text-sm"><p className="whitespace-pre-wrap break-words">{formatTimelineEventText(event, t)}</p><time className="text-xs text-platforma-subtle">{format(event.created_at)}</time></article>) : <p className="text-sm text-platforma-subtle">{t("taskWorkspace.noHistory")}</p>}
          </div>
        </section>
      </> : null}
    </div>;
  return <>
    {!editing && !suspendGuard ? <TaskDraftGuard dirty={Boolean(comment.trim() || reason || until)} pending={command.isPending} /> : null}
    {expanded ? <article data-testid="task-inspector" className="mx-auto w-full max-w-4xl rounded-card border border-platforma-border bg-surface-card">
      <header className="flex items-center justify-between border-b border-platforma-border px-5 py-3">
        <span className="text-xs font-medium text-platforma-subtle">#{id}</span>
        <Button variant="ghost" size="icon" className="h-11 w-11" aria-label={t("taskWorkspace.back")} onClick={() => void close()}><X size={20} /></Button>
      </header>
      <div className="p-5 sm:p-6">{content}</div>
      {footer ? <div className="border-t border-platforma-border p-4">{footer}</div> : null}
    </article> : <Modal open testId="task-inspector" size="lg" className="[&>header>h2]:line-clamp-2 [&>header>h2]:whitespace-normal [&>header>h2]:break-words" focusReturnId={`task-row-${id}`} onClose={() => void close()}
      title={task && !taskQuery.error ? taskTitle(task, t) : t("tasks.title")} footer={footer}>{content}</Modal>}
    {editing && task ? <TaskEditor task={task} parentDirty={Boolean(comment.trim())} business={business} zone={zone} onClose={() => setEditing(false)} onSaved={updated => { setEditing(false); void invalidate(updated); }} /> : null}
    {dialog ? <Modal open title={t(`taskWorkspace.${dialog}`)} onClose={() => void closeDialog()} size="sm"><form className="space-y-4" onSubmit={e => {
      e.preventDefault();
      const payload = dialog === "complete" ? {} : dialog === "snooze" ? { snoozed_until: until }
        : { reason: reason.trim(), ...(dialog === "wait" ? { waiting_until: until } : {}) };
      command.mutate({ action: dialog, payload });
    }}>
      {(dialog === "wait" || dialog === "cancel") ? <Textarea required minLength={3} label={t(dialog === "wait" ? "taskWorkspace.waitingReason" : "taskWorkspace.cancelReason")} value={reason} onChange={e => setReason(e.target.value)} autoFocus /> : null}
      {(dialog === "wait" || dialog === "snooze") ? <><Input type="datetime-local" required={dialog === "snooze"} label={t(dialog === "wait" ? "taskWorkspace.waitingUntil" : "taskWorkspace.snoozedUntil")} value={until} onChange={e => setUntil(e.target.value)} /><p className="text-xs text-platforma-subtle">{t("taskWorkspace.zone", { zone })}</p></> : null}
      {dialog === "complete" && task && <p>{taskTitle(task, t)}</p>}
      {command.error ? <ErrorState error={command.error} message={conflict ? t("taskWorkspace.conflict") : undefined} action={conflict ? <Button type="button" variant="secondary" onClick={async () => { await taskQuery.refetch(); attempt.current = { signature: "", key: "" }; command.reset(); }}>{t("taskWorkspace.refresh")}</Button> : undefined} /> : null}
      <div className="flex justify-end gap-2"><Button type="button" variant="secondary" disabled={command.isPending} onClick={() => void closeDialog()}>{t("common.cancel")}</Button><Button type="submit" variant={dialog === "cancel" ? "warning" : "primary"} isLoading={command.isPending} disabled={dialog === "snooze" ? !until : dialog !== "complete" && reason.trim().length < 3}>{t(dialog === "complete" ? "taskWorkspace.complete" : "taskWorkspace.save")}</Button></div>
    </form></Modal> : null}
  </>;
}
