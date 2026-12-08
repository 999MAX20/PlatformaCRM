import type { Form057CourseCount, Form057CourseStatistics } from "../../../api/medicalForm057";
import { formatDate } from "../../../lib/format";
import { useI18n } from "../../../lib/i18n";
import { localeByLanguage } from "../../calendar/calendarConstants";

function CourseCounts({ counts }: { counts: Form057CourseCount[] }) {
  const { t } = useI18n();
  return <dl className="divide-y divide-platforma-border text-sm">
    {counts.map(item => <div key={item.graph} className="flex justify-between gap-4 py-2">
      <dt>{item.graph}. {t(`medical.form057Courses.${item.category}`)}</dt>
      <dd className="shrink-0 tabular-nums">{item.total}</dd>
    </div>)}
  </dl>;
}

export function Form057CourseTable({ data }: { data?: Form057CourseStatistics }) {
  const { t, language } = useI18n();
  return <section className="space-y-2 rounded-md border border-platforma-border p-3">
    <h3 className="font-semibold">{t("medical.form057Courses.title")}</h3>
    {data ? <CourseCounts counts={data.totals} />
      : <p className="text-sm text-platforma-muted">{t("medical.form057Courses.empty")}</p>}
    {data && <details className="border-t border-platforma-border pt-2">
      <summary className="cursor-pointer text-sm font-medium">{t("medical.form057Visit.byDay")}</summary>
      {data.days.map(row => <div key={row.date} className="mt-3">
        <h4 className="text-sm font-semibold"><time dateTime={row.date}>{formatDate(row.date, "UTC", localeByLanguage[language])}</time></h4>
        <CourseCounts counts={row.counts.filter(item => item.total > 0)} />
      </div>)}
    </details>}
  </section>;
}
