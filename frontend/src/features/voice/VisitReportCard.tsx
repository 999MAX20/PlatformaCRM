import { FormyList } from "./FormyList";
import { Link } from "react-router";
import type { VisitReport } from "../../api/aiConversations";
import { useI18n } from "../../lib/i18n";
import { formatFormyDate } from "./formyDates";

const statusKeys = {
  planned: "records.planned",
  completed: "status.completed",
  cancelled: "status.cancelled",
  no_show: "status.no_show",
} as const;
const labels = {
  ru: { open: "Открыть приёмы за этот период", branches: "Все доступные филиалы" },
  kk: { open: "Осы кезеңдегі қабылдауларды ашу", branches: "Барлық қолжетімді филиалдар" },
  en: { open: "Open appointments for this period", branches: "All accessible branches" },
};

export function VisitReportCard({ report, compact = false }: { report: VisitReport; compact?: boolean }) {
  const { t, language } = useI18n();
  const params = new URLSearchParams({ from: report.from, to: report.to });
  if (report.branch) params.set("branch", String(report.branch.id));
  const window = report.window;
  if (window) { params.set("from_time", window[0]); params.set("to_time", window[1]); }
  const calendar = new URLSearchParams(params);
  calendar.delete("from"); calendar.delete("to");
  calendar.set("date", report.from); calendar.set("view", "day");
  const start = formatFormyDate(report.from, report.timezone);
  const period = report.from === report.to ? start : `${start} – ${formatFormyDate(report.to, report.timezone)}`;
  const visits = report.visits;
  const rows = visits.length > 0 && <FormyList>
    {visits.map(visit => <li key={visit.id}>
      <Link className="platforma-focus-ring flex min-h-11 flex-wrap items-center gap-x-2 break-words underline"
        to={"/app/appointments/" + visit.id}>
        <time dateTime={visit.start_at}>{formatFormyDate(visit.start_at, report.timezone)}</time>
        <span>{visit.service} · {t(`status.${visit.status}`)}</span>
      </Link>
    </li>)}
  </FormyList>;
  return <section className="space-y-3 min-w-0" aria-label={labels[language].open}>
    <p>{period}{window && ` · ${window.join("–")} (${report.timezone})`} · {report.branch?.name || labels[language].branches}</p>
    <dl className="formy-report-counts grid grid-cols-2 gap-2 sm:grid-cols-4">
      {Object.entries(statusKeys).map(([status, key]) => <div key={status} className="min-w-0 rounded-control border border-platforma-border p-2">
        <dt className="break-words text-platforma-subtle">{t(key)}</dt>
        <dd className="text-base font-semibold tabular-nums">{report.counts[status as keyof VisitReport["counts"]]}</dd>
      </div>)}
    </dl>
    {!compact && rows}
    <div className="flex flex-wrap gap-x-4">
      <Link className="platforma-focus-ring inline-flex min-h-11 items-center underline"
        to={"/app/appointments?" + params.toString()}>{labels[language].open}</Link>
      {report.kind === "interval" && report.from === report.to && <Link className="platforma-focus-ring inline-flex min-h-11 items-center underline"
        to={"/app/calendar?" + calendar.toString()}>{t("nav.calendar")}</Link>}
    </div>
    {compact && rows && <details>
      <summary className="platforma-focus-ring min-h-11 cursor-pointer py-3 underline underline-offset-4">{t("voice.details")}</summary>
      {rows}
    </details>}
  </section>;
}
