import { useId } from "react";
import { Surface } from "../../components/ui/Card";
import { useI18n } from "../../lib/i18n";
import type { FinanceOverviewReport } from "../../types/analyticsWorkspace";
import { exactFinanceAmounts } from "./financeAmounts";

type Span = [number, number];

export function MarginWaterfall({ metrics }: { metrics: FinanceOverviewReport["metrics"] }) {
  const id = useId();
  const { t, language } = useI18n();
  const { money } = exactFinanceAmounts(language);
  const { accruals, material_costs: materials, margin } = metrics;

  // These numbers position the bars only. Displayed values come directly from the report.
  const recognized = accruals.amount === null ? null : Number(accruals.amount);
  const reverseMaterials = materials.amount === null ? null : -Number(materials.amount);
  const accrualSpan: Span | null = recognized === null ? null : [0, recognized];
  const materialsSpan: Span | null = recognized === null || reverseMaterials === null
    ? null : [recognized, recognized + reverseMaterials];
  const points = [0, ...(accrualSpan ?? []), ...(materialsSpan ?? [])];
  const min = Math.min(...points);
  const spread = Math.max(...points) - min || 1;
  const position = (value: number) => (value - min) / spread * 100;
  const steps = [
    { label: "financeOverview.accruals", metric: accruals, span: accrualSpan },
    { label: "financeMaterialCosts.title", metric: materials, span: materialsSpan },
  ];

  return <Surface as="section" padding="md" aria-labelledby={id} className="space-y-3">
    <h2 id={id} className="font-semibold">{t("financeOverview.marginWaterfall")}</h2>
    <dl className="divide-y divide-platforma-border">
      {steps.map(({ label, metric, span }) => <div key={label}
        className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-2 py-3">
        <dt className="text-sm font-medium">{t(label)}</dt>
        <dd className="break-words font-semibold tabular-nums">{money(metric.amount)}</dd>
        {span && <dd className="relative col-span-2 h-2 rounded-full bg-surface-muted" aria-hidden="true">
          <span className="absolute inset-y-0 border-l border-platforma-control"
            style={{ left: `${position(0)}%` }} />
          <span className={span[1] < span[0]
            ? "absolute inset-y-0 rounded-full bg-amber-600" : "absolute inset-y-0 rounded-full bg-brand-600"}
            style={{
              left: `${position(Math.min(...span))}%`,
              width: `${Math.abs(span[1] - span[0]) / spread * 100}%`,
            }} />
        </dd>}
        <dd className="col-span-2 text-sm text-platforma-subtle">{t(`financeOverview.${metric.state}`)}</dd>
      </div>)}
      {(["laborCosts", "otherDirectCosts"] as const).map(key => <div key={key}
        className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-3">
        <dt className="text-sm font-medium">{t(`financeOverview.${key}`)}</dt>
        <dd className="text-sm text-platforma-subtle">{t("financeOverview.empty")}</dd>
      </div>)}
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-3">
        <dt className="font-semibold">{t("financeOverview.margin")}</dt>
        <dd className="text-sm text-platforma-subtle">{margin.amount === null
          ? t(`financeOverview.${margin.state}`) : money(margin.amount)}</dd>
      </div>
    </dl>
  </Surface>;
}
