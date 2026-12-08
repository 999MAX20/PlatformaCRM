import type { Form057PreventionCounts, Form057PreventionStatistics } from "../../../api/medicalForm057";
import { formatDate } from "../../../lib/format";
import { useI18n } from "../../../lib/i18n";
import { localeByLanguage } from "../../calendar/calendarConstants";

const metrics = [
  { graph: 14, key: "examined" },
  { graph: 15, key: "needed" },
  { graph: 16, key: "completed" },
] as const;

function PreventionRows({ row }: { row: Form057PreventionCounts }) {
  const { t } = useI18n();
  return <dl className="divide-y divide-platforma-border text-sm">
    {metrics.map(({ graph, key }) => <div key={key} className="flex justify-between gap-4 py-2">
      <dt>{graph}. {t(`medical.form057Prevention.${key}`)}</dt>
      <dd className="shrink-0 tabular-nums">{row[key]}</dd>
    </div>)}
  </dl>;
}

export function Form057PreventionTable({ data }: { data?: Form057PreventionStatistics }) {
  const { t, language } = useI18n();
  if (!data) return null;
  const gaps = ["unknown_exam", "unknown_need", "unlinked_outcomes"] as const;
  return <section className="space-y-2 rounded-md border border-platforma-border p-3">
    <h3 className="font-semibold">{t("medical.form057Prevention.title")}</h3>
    <PreventionRows row={data.totals} />
    <p className="text-sm text-platforma-muted">{t("medical.form057Prevention.confirmedOnly")}</p>
    {gaps.map(key => data.totals[key] > 0 && <p key={key} className="text-sm text-platforma-muted">
      {t(`medical.form057Prevention.${key}`, { count: data.totals[key] })}
    </p>)}
    {data.days.length > 0 && <details className="border-t border-platforma-border pt-2">
      <summary className="cursor-pointer text-sm font-medium">{t("medical.form057Visit.byDay")}</summary>
      {data.days.map(row => <div key={row.date} className="mt-3">
        <h4 className="text-sm font-semibold"><time dateTime={row.date}>{formatDate(row.date, "UTC", localeByLanguage[language])}</time></h4>
        <PreventionRows row={row} />
      </div>)}
    </details>}
  </section>;
}
