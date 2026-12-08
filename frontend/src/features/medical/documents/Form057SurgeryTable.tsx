import type { Form057SurgeryCounts, Form057SurgeryStatistics } from "../../../api/medicalForm057";
import { formatDate } from "../../../lib/format";
import { useI18n } from "../../../lib/i18n";
import { localeByLanguage } from "../../calendar/calendarConstants";

const metrics = ["removed", "permanent", "primary", "periodontal", "emergency", "planned", "implants"] as const;

function SurgeryRows({ row }: { row: Form057SurgeryCounts }) {
  const { t } = useI18n();
  return <dl className="divide-y divide-platforma-border text-sm">
    {metrics.map(key => <div key={key} className="flex justify-between gap-4 py-2">
      <dt>{t(`medical.form057Surgery.metrics.${key}`)}</dt>
      <dd className="shrink-0 tabular-nums">{row[key]}</dd>
    </div>)}
  </dl>;
}

export function Form057SurgeryTable({ data }: { data?: Form057SurgeryStatistics }) {
  const { t, language } = useI18n();
  return <section className="space-y-2 rounded-md border border-platforma-border p-3">
    <h3 className="font-semibold">{t("medical.form057Surgery.title")}</h3>
    {data ? <SurgeryRows row={data.totals} /> : <p className="text-sm text-platforma-muted">{t("medical.form057Surgery.empty")}</p>}
    <p className="text-sm text-platforma-muted">{t("medical.form057Surgery.pendingMapping")}</p>
    {!!data?.totals.unknown_reason && <p className="text-sm text-platforma-muted">
      {t("medical.form057Surgery.noReason", { count: data.totals.unknown_reason })}
    </p>}
    {!!data?.days.length && <details className="border-t border-platforma-border pt-2">
      <summary className="cursor-pointer text-sm font-medium">{t("medical.form057Visit.byDay")}</summary>
      {data.days.map(row => <div key={row.date} className="mt-3">
        <h4 className="text-sm font-semibold"><time dateTime={row.date}>{formatDate(row.date, "UTC", localeByLanguage[language])}</time></h4>
        <SurgeryRows row={row} />
      </div>)}
    </details>}
  </section>;
}
