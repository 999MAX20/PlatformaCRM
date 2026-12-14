import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useState } from "react";
import { tasksApi } from "../../api/tasks";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";
import { hasPermission } from "../../lib/permissions";
import { taskTitle } from "../../lib/taskCopy";
import { useAuth } from "../auth/AuthProvider";
import { TaskEditor } from "../tasks/components/TaskEditor";
import { TaskInspector } from "../tasks/components/TaskInspector";
import { Button, Row, Sheet } from "./elements";
import { Pager } from "./controls";
import { useVisitLabels } from "./visitContext";

export type TaskTarget = "create" | "all" | number;

type Props = {
  business: number; zone: string; title: string; initial: TaskTarget; close: () => void;
} & ({ client: number; appointment?: undefined } | { client?: number; appointment: number });

export default function RelatedTasks({ business, client, appointment, zone, title, initial, close }: Props) {
  const { user } = useAuth();
  const { t, language } = useI18n();
  const { date, clock } = useVisitLabels(zone);
  const [target, setTarget] = useState(initial);
  const [page, move] = useState(1);
  const cache = useQueryClient();
  const canRead = hasPermission(user, business, "tasks");
  const canCreate = hasPermission(user, business, "tasks", "create");
  const per = 10;
  const list = useQuery({
    queryKey: ["tasks", "related", user?.id, business, client, appointment, language, page],
    enabled: target === "all" && canRead, retry: false, gcTime: 0,
    queryFn: ({ signal }) => tasksApi.listPage({ business, page, page_size: per, locale: language,
      ...(appointment ? { appointment_ids: String(appointment) } : { client_ids: String(client) }),
    }, signal),
  });
  const back = () => initial === "all" && canRead ? setTarget("all") : close();

  if (target === "create") return canCreate ? <TaskEditor business={business} zone={zone}
    initialClient={client} initialAppointment={appointment} onClose={back} onSaved={() => {
      void cache.invalidateQueries({ queryKey: ["tasks"] });
      void cache.invalidateQueries({ queryKey: ["crm-card"] });
      move(1);
      back();
    }} /> : null;
  if (!canRead) return null;
  if (typeof target === "number") return <TaskInspector business={business} zone={zone} id={target} onClose={back} />;
  const rows = list.error ? undefined : list.data;
  return <Sheet title={appointment ? t("dental.page.visitTasksWithID", { id: appointment }) : t("dental.page.patientTasks")}
    desc={title} onClose={close} footer={canCreate && <Button icon={Plus} onClick={() => setTarget("create")}>
      {t("dental.page.newTask")}
    </Button>}>
    {list.error ? <div className="pv-native"><ErrorState error={list.error} inFlow onReadRetry={() => list.refetch()} /></div>
      : !rows ? <LoadingState /> : <>
        {rows.results.map(task => <Row key={task.id} label={taskTitle(task, t)}
          detail={[task.due_at ? date(task.due_at, true) + ", " + clock(task.due_at) : t("tasks.dueNone"),
            task.assignee_name].filter(Boolean).join(" / ")}
          onClick={() => setTarget(task.id)}>
          <small>{t(`taskWorkspace.status.${task.status}`)}</small>
        </Row>)}
        {rows.count === 0 && <p className="hint">{t("dental.page.emptyTasks")}</p>}
        {rows.count > per && <Pager label={t("nav.tasks")} total={rows.count} page={page} per={per} move={move} />}
      </>}
  </Sheet>;
}
