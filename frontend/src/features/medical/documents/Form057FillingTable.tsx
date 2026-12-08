import { Link, useLocation } from "react-router";
import type { Form057FillingCount, Form057Fillings, Form057FillingSource } from "../../../api/medicalForm057";
import { fillingIndications } from "../../../api/medicalClinical";
import { calendarText } from "../../../components/ui/calendarText";
import { useI18n } from "../../../lib/i18n";

function Counts({ rows }: { rows: Form057FillingCount[] }) {
  const { t } = useI18n();
  return <table className="w-full table-fixed text-left text-sm">
    <thead><tr className="border-b border-platforma-border">
      <th scope="col" className="w-[43%] p-2">{t("medical.registry.form057FillingColumn")}</th>
      <th scope="col" className="p-2 text-right" aria-label={t("medical.registry.form057Permanent")}>
        <span className="hidden sm:inline">{t("medical.registry.form057Permanent")}</span>
        <abbr className="sm:hidden" title={t("medical.registry.form057Permanent")}>{t("medical.registry.form057PermanentShort")}</abbr>
      </th>
      <th scope="col" className="p-2 text-right" aria-label={t("medical.registry.form057Primary")}>
        <span className="hidden sm:inline">{t("medical.registry.form057Primary")}</span>
        <abbr className="sm:hidden" title={t("medical.registry.form057Primary")}>{t("medical.registry.form057PrimaryShort")}</abbr>
      </th>
      <th scope="col" className="p-2 text-right">{t("medical.registry.form057FillingTotal")}</th>
    </tr></thead>
    <tbody>{rows.map(row => <tr key={row.graph} className="border-b border-platforma-border">
      <th scope="row" className="break-words p-2 font-medium">{row.graph}. {t(`medical.page.filling.${fillingIndications[row.graph - 8]}`)}</th>
      <td className="p-2 text-right tabular-nums">{row.permanent ?? "—"}</td>
      <td className="p-2 text-right tabular-nums">{row.primary ?? "—"}</td>
      <td className="p-2 text-right tabular-nums">{row.total}</td>
    </tr>)}</tbody>
  </table>;
}

export function Form057FillingTable({ data, sources = [] }: { data?: Form057Fillings; sources?: Form057FillingSource[] }) {
  const { t } = useI18n();
  const { pathname, search } = useLocation();
  return <section className="space-y-3 border-t border-platforma-border pt-3">
    <h2 className="font-semibold">{t("medical.registry.form057Fillings")}</h2>
    {!data ? <p className="text-sm text-platforma-muted">{t("medical.registry.form057NoFillings")}</p> : <>
      <Counts rows={data.totals} />
      {data.days.map(day => <details key={day.date} className="rounded-md border border-platforma-border p-2">
        <summary className="platforma-focus-ring cursor-pointer p-2 text-sm font-medium">
          <time dateTime={day.date}>{calendarText(day.date)}</time>
          <span className="ml-2 text-platforma-muted">{t("medical.registry.form057FillingDayCount", { count: day.counts.reduce((total, row) => total + row.total, 0) })}</span>
        </summary>
        <Counts rows={day.counts.filter(row => row.total > 0)} />
        <ul className="mt-2 space-y-1 px-2 text-sm">
          {sources.filter(source => source.date === day.date).map(source => <li key={source.version_id}>
            <Link className="entity-text-link platforma-focus-ring inline-block break-words py-1"
              to={`/app/appointments/${source.appointment_id}?tab=timeline&exam=${source.version_id}`}
              state={{ examReturnTo: pathname + search }}>
              {t("medical.registry.form057FillingSource", { id: source.appointment_id, count: source.count })}
            </Link>
          </li>)}
        </ul>
      </details>)}
    </>}
  </section>;
}
