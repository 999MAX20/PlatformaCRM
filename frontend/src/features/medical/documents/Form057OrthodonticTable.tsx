import { orthodonticAnomalies, orthodonticInstallationKinds } from "../../../api/medicalClinical";
import type { Form057OrthodonticCompletionCount, Form057OrthodonticCounts, Form057OrthodonticStatistics,
  Form057OrthodonticWorkCounts } from "../../../api/medicalForm057";
import { formatDate } from "../../../lib/format";
import { useI18n } from "../../../lib/i18n";
import { localeByLanguage } from "../../calendar/calendarConstants";

const metrics = ["visits", "city", "city_children", "village", "village_children", "enrolled", "enrolled_children"] as const;

function Counts({ data }: { data: Form057OrthodonticCounts }) {
  const { t } = useI18n();
  return <dl className="divide-y divide-platforma-border text-sm">
    {metrics.map((key, index) => <div key={key} className="flex justify-between gap-3 py-2">
      <dt>{index + 2}. {t(`medical.form057Ortho.metrics.${key}`)}</dt>
      <dd className="shrink-0 tabular-nums">{data[key]}</dd>
    </div>)}
  </dl>;
}

function WorkCounts({ data, daily = false }: { data: Form057OrthodonticWorkCounts; daily?: boolean }) {
  const { t } = useI18n();
  return <dl className="divide-y divide-platforma-border text-sm">
    {data.counts.map(item => {
      const subset = item.graph === 16;
      const provisional = subset && data.unknown_orthopedic > 0;
      if (daily && !item.total && !provisional) return null;
      return <div key={item.graph} className="flex justify-between gap-3 py-2">
        <dt>{item.graph}. {t(subset ? "medical.form057OrthoWork.subset"
          : `medical.form057OrthoWork.kind.${orthodonticInstallationKinds[item.graph - 9]}`)}</dt>
        <dd className="shrink-0 tabular-nums">{provisional ? `≥${item.total}` : item.total}</dd>
      </div>;
    })}
  </dl>;
}

function CompletionCounts({ counts }: { counts: Form057OrthodonticCompletionCount[] }) {
  const { t } = useI18n();
  return <dl className="divide-y divide-platforma-border text-sm">
    {counts.map(item => <div key={item.graph} className="flex justify-between gap-3 py-2">
      <dt>{item.graph}. {t(item.graph === 17 ? "medical.form057OrthoCompletion.total"
        : `medical.form057OrthoCompletion.anomaly.${orthodonticAnomalies[item.graph - 18]}`)}</dt>
      <dd className="shrink-0 tabular-nums">{item.total}</dd>
    </div>)}
  </dl>;
}

export function Form057OrthodonticTable({ data }: { data?: Form057OrthodonticStatistics }) {
  const { t, language } = useI18n();
  const gaps = data?.totals;
  return <section className="space-y-2 rounded-md border border-platforma-border p-3">
    <h3 className="font-semibold">{t("medical.form057Ortho.title")}</h3>
    {data ? <>
      <p className="text-sm text-platforma-muted">{t("medical.form057Ortho.age")}</p>
      <Counts data={data.totals} />
      {!!(gaps?.unknown_residence || gaps?.unknown_age || gaps?.unknown_enrollment_age) &&
        <p className="text-sm text-platforma-muted">{t("medical.form057Ortho.gaps", {
          residence: data.totals.unknown_residence, age: data.totals.unknown_age, enrollmentAge: data.totals.unknown_enrollment_age,
        })}</p>}
      <details className="border-t border-platforma-border pt-2">
        <summary className="cursor-pointer text-sm font-medium">{t("medical.form057Visit.byDay")}</summary>
        {data.days.map(row => <div key={row.date} className="mt-3">
          <h4 className="text-sm font-semibold">1. <time dateTime={row.date}>{formatDate(row.date, "UTC", localeByLanguage[language])}</time></h4>
          <Counts data={row} />
        </div>)}
      </details>
      <section className="space-y-2 border-t border-platforma-border pt-3">
        <h4 className="font-semibold">{t("medical.form057OrthoWork.title")}</h4>
        {data.work ? <>
          <WorkCounts data={data.work.totals} />
          {data.work.totals.unknown_orthopedic > 0 && <p className="text-sm text-platforma-muted">
            {t("medical.form057OrthoWork.gap", { count: data.work.totals.unknown_orthopedic })}
          </p>}
          <details className="border-t border-platforma-border pt-2">
            <summary className="cursor-pointer text-sm font-medium">{t("medical.form057OrthoWork.byDay")}</summary>
            {data.work.days.map(row => <div key={row.date} className="mt-3">
              <h5 className="text-sm font-semibold"><time dateTime={row.date}>
                {formatDate(row.date, "UTC", localeByLanguage[language])}</time></h5>
              <WorkCounts data={row} daily />
            </div>)}
          </details>
        </> : <p className="text-sm text-platforma-muted">{t("medical.form057OrthoWork.empty")}</p>}
      </section>
      <section className="space-y-2 border-t border-platforma-border pt-3">
        <h4 className="font-semibold">{t("medical.form057OrthoCompletion.title")}</h4>
        {data.completion ? <>
          <CompletionCounts counts={data.completion.totals} />
          <p className="text-sm text-platforma-muted">{t("medical.form057OrthoCompletion.once")}</p>
          <details className="border-t border-platforma-border pt-2">
            <summary className="cursor-pointer text-sm font-medium">{t("medical.form057OrthoCompletion.byDay")}</summary>
            {data.completion.days.map(row => <div key={row.date} className="mt-3">
              <h5 className="text-sm font-semibold"><time dateTime={row.date}>
                {formatDate(row.date, "UTC", localeByLanguage[language])}</time></h5>
              <CompletionCounts counts={row.counts.filter(item => item.total > 0)} />
            </div>)}
          </details>
        </> : <p className="text-sm text-platforma-muted">{t("medical.form057OrthoCompletion.empty")}</p>}
      </section>
      <p className="border-t border-platforma-border pt-3 text-sm">
        {t("medical.form057OrthoCompletion.cost")}
      </p>
    </> : <p className="text-sm text-platforma-muted">{t("medical.form057Ortho.empty")}</p>}
  </section>;
}
