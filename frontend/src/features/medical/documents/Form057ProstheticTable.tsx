import type { Form057ImplantBridgeCounts, Form057ProstheticCounts, Form057ProstheticDeliveryCounts,
  Form057ProstheticStatistics } from "../../../api/medicalForm057";
import { formatDate } from "../../../lib/format";
import { useI18n } from "../../../lib/i18n";
import { localeByLanguage } from "../../calendar/calendarConstants";

type WorkCounts = Form057ProstheticCounts | Form057ImplantBridgeCounts | Form057ProstheticDeliveryCounts;

function Counts({ data }: { data: WorkCounts }) {
  const { t } = useI18n();
  const partial = new Set([8, 25]);
  if ("unknown_residence" in data && data.unknown_residence) partial.add(3);
  if ("unknown_implant_material" in data && data.unknown_implant_material) [12, 13, 14].forEach(graph => partial.add(graph));
  if ("unknown_bridge_material" in data && data.unknown_bridge_material) [18, 19].forEach(graph => partial.add(graph));
  if ("unknown_funding_recipients" in data && data.unknown_funding_recipients) partial.add(27);
  return <dl className="divide-y divide-platforma-border text-sm">
    {data.counts.map(({ graph, total }) =>
      <div key={graph} className="flex justify-between gap-3 py-2">
        <dt>{graph}. {t(`medical.form057Prosthetics.graph.${graph}`)}</dt>
        <dd className="shrink-0 tabular-nums">{total === null ? "—" : partial.has(graph) ? `≥${total}` : total}</dd>
      </div>)}
  </dl>;
}

function DailyCounts({ title, days }: { title: string; days: (WorkCounts & { date: string })[] }) {
  const { language } = useI18n();
  return <details className="border-t border-platforma-border pt-2">
    <summary className="cursor-pointer text-sm font-medium">{title}</summary>
    {days.map(row => <div key={row.date} className="mt-3">
      <h5 className="text-sm font-semibold"><time dateTime={row.date}>{formatDate(row.date, "UTC", localeByLanguage[language])}</time></h5>
      <Counts data={row} />
    </div>)}
  </details>;
}

export function Form057ProstheticTable({ data }: { data?: Form057ProstheticStatistics }) {
  const { t, language } = useI18n();
  const work = data?.implant_bridge;
  const delivery = data?.delivery;
  return <section className="min-w-0 space-y-2 rounded-md border border-platforma-border p-3">
    <h3 className="font-semibold">{t("medical.form057Prosthetics.title")}</h3>
    {data ? <>
      <Counts data={data.totals} />
      <p className="text-sm text-platforma-muted">{t("medical.form057Prosthetics.review")}</p>
      {!!(data.totals.unknown_residence || data.totals.metal_without_subtype) &&
        <p className="text-sm text-platforma-muted">{t("medical.form057Prosthetics.gaps", {
          residence: data.totals.unknown_residence, metal: data.totals.metal_without_subtype,
        })}</p>}
      <details className="border-t border-platforma-border pt-2">
        <summary className="cursor-pointer text-sm font-medium">{t("medical.form057Visit.byDay")}</summary>
        {data.days.map(row => <div key={row.date} className="mt-3">
          <h4 className="text-sm font-semibold">1. <time dateTime={row.date}>{formatDate(row.date, "UTC", localeByLanguage[language])}</time></h4>
          <Counts data={row} />
        </div>)}
      </details>
      <section className="space-y-2 border-t border-platforma-border pt-3">
        <h4 className="font-semibold">{t("medical.form057ImplantBridge.title")}</h4>
        {work ? <>
          <Counts data={work.totals} />
          <p className="text-sm text-platforma-muted">{t("medical.form057ImplantBridge.totals", {
            units: work.totals.bridge_units, crownsUnknown: work.totals.unknown_implant_material,
            unitsUnknown: work.totals.unknown_bridge_material,
          })}</p>
          <p className="text-sm text-platforma-muted">{t("medical.form057ImplantBridge.review")}</p>
          <DailyCounts title={t("medical.form057ImplantBridge.byDay")} days={work.days} />
        </> : <p className="text-sm text-platforma-muted">{t("medical.form057ImplantBridge.empty")}</p>}
      </section>
      <section className="space-y-2 border-t border-platforma-border pt-3">
        <h4 className="font-semibold">{t("medical.form057Delivery.title")}</h4>
        {delivery ? <>
          <Counts data={delivery.totals} />
          <p className="text-sm text-platforma-muted">{t("medical.form057Delivery.countPeople")}</p>
          {!!delivery.totals.unknown_funding_recipients && <p className="text-sm text-platforma-muted">
            {t("medical.form057Delivery.unknownRecipients", { count: delivery.totals.unknown_funding_recipients })}
          </p>}
          <p className="text-sm text-platforma-muted">{t("medical.form057Delivery.review")}</p>
          <DailyCounts title={t("medical.form057Delivery.byDay")} days={delivery.days} />
        </> : <p className="text-sm text-platforma-muted">{t("medical.form057Delivery.empty")}</p>}
      </section>
    </> : <p className="text-sm text-platforma-muted">{t("medical.form057Prosthetics.empty")}</p>}
  </section>;
}
