import { FormyList } from "./FormyList";
import type { MouseEvent } from "react";
import { Link } from "react-router";
import type { ShiftHandoff, ShiftHandoffGroup } from "../../api/aiConversations";
import { useI18n } from "../../lib/i18n";
import { formatFormyDate } from "./formyDates";

const groups: ShiftHandoffGroup[] = ["cancelled", "no_show", "open_tasks", "awaiting_confirmation"];
const sourceStyle = "platforma-focus-ring flex min-h-9 items-center break-words py-1 underline decoration-platforma-border underline-offset-4";

export function ShiftHandoffCard({ handoff, onOpenSource }: { handoff: ShiftHandoff; onOpenSource?: () => void }) {
  const { t } = useI18n();
  function openSource(event: MouseEvent<HTMLAnchorElement>) {
    if (event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) onOpenSource?.();
  }
  return <div data-testid="formy-shift-handoff" className="divide-y divide-platforma-border">
    {groups.map(group => {
      const section = handoff.sections[group];
      const tasks = group === "open_tasks";
      const title = t(`voice.shiftHandoff.${group}`);
      if (!section?.count) return <p key={group} data-handoff-group={group} className="flex flex-wrap justify-between gap-x-2 py-2">
        <span>{title}</span>
        <span className="text-platforma-subtle">{section ? "0" : t("voice.shiftHandoff.denied")}</span>
      </p>;

      const filters = new URLSearchParams({ from: handoff.day, to: handoff.day,
        workflow: group === "awaiting_confirmation" ? "planned" : group });
      if (group === "awaiting_confirmation") filters.set("confirmed", "false");
      return <details key={group} data-handoff-group={group} className="py-2">
        <summary className="platforma-focus-ring cursor-pointer break-words font-medium">{title} · {section.count}</summary>
        <FormyList>
          {section.items.map(item => <li key={item.id}>
            <Link className={sourceStyle} onClick={openSource} to={`/app/${tasks ? "tasks" : "appointments"}/${item.id}`}>
              {[tasks ? item.label : t("voice.shiftHandoff.visit", { id: item.id }),
                tasks ? null : item.label, item.at ? formatFormyDate(item.at, handoff.timezone) : null].filter(Boolean).join(" · ")}
            </Link>
          </li>)}
        </FormyList>
        {section.count > section.items.length && <div className="pl-4 text-xs text-platforma-subtle">
          <p>{t("voice.shiftHandoff.preview", { shown: section.items.length, total: section.count })}</p>
          <Link className={sourceStyle} onClick={openSource} to={tasks ? "/app/tasks?tab=all&status=active" : `/app/appointments?${filters}`}>
            {t(tasks ? "voice.shiftHandoff.crmTasks" : "voice.shiftHandoff.crmVisits")}
          </Link>
        </div>}
      </details>;
    })}
  </div>;
}
