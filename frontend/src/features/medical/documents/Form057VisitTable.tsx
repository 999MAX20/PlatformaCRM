import type { Form057VisitStatistics } from "../../../api/medicalForm057";
import { formatDate } from "../../../lib/format";
import { useI18n } from "../../../lib/i18n";
import { localeByLanguage } from "../../calendar/calendarConstants";

const metrics = [
  { key: "benefit", gap: "unknown_benefit", graph: 4 },
  { key: "primary", gap: "unknown_kind", graph: 5 },
  { key: "primary_child", gap: "unknown_primary_child", graph: 6 },
  { key: "repeat", gap: "unknown_kind", graph: null },
] as const;

function VisitRows({ row }: { row: Form057VisitStatistics }) {
  const { t } = useI18n();
  return <dl className="divide-y divide-platforma-border text-sm">
    {metrics.map(({ key, gap, graph }) => <div key={key} className="flex items-baseline justify-between gap-4 py-2">
      <dt>{graph && `${graph}. `}{t(`medical.form057Visit.metric.${key}`)}</dt>
      <dd className="text-right tabular-nums">
        <span>{row[gap] > 0 ? "≥ " : ""}{row[key]}</span>
        {row[gap] > 0 && <span className="block text-xs text-platforma-muted">
          {t("medical.form057Visit.gap", { count: row[gap] })}
        </span>}
      </dd>
    </div>)}
    <div className="flex items-baseline justify-between gap-4 py-2">
      <dt>7. {t("medical.form057Visit.graph7")}</dt>
      <dd className="text-right tabular-nums">{row.graph_7 ?? "—"}</dd>
    </div>
  </dl>;
}

export function Form057VisitTable({ data }: {
  data?: { days: (Form057VisitStatistics & { date: string })[]; totals: Form057VisitStatistics };
}) {
  const { t, language } = useI18n();
  if (!data) return null;
  return <section className="space-y-2 rounded-md border border-platforma-border p-3">
    <h3 className="font-semibold">{t("medical.form057Visit.reportTitle")}</h3>
    <VisitRows row={data.totals} />
    {data.days.length > 0 && <details className="border-t border-platforma-border pt-2">
      <summary className="cursor-pointer text-sm font-medium">{t("medical.form057Visit.byDay")}</summary>
      {data.days.map(row => <div key={row.date} className="mt-3">
        <h4 className="text-sm font-semibold"><time dateTime={row.date}>
          {formatDate(row.date, "UTC", localeByLanguage[language])}
        </time></h4>
        <VisitRows row={row} />
      </div>)}
    </details>}
  </section>;
}
