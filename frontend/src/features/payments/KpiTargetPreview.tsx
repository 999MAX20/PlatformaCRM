import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { previewKpiTarget, type TargetEstimate, type TargetInputs } from "../../api/kpiTargetPreview";
import { Button } from "../../components/ui/Button";
import { Surface } from "../../components/ui/Card";
import { Input } from "../../components/ui/Input";
import { ErrorState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";
import { exactFinanceAmounts } from "../analytics/financeAmounts";

const INPUTS = ["target", "actual", "rate", "bonus"] as const;
const OUTPUTS = ["progress", "remaining", "percent_reward", "earned_bonus", "estimated_reward", "reward_at_target"] as const;
const sample = { target: "3000000", actual: "2520000", rate: "30", bonus: "200000" };
const moneyPattern = "[0-9]{1,12}([.,][0-9]{1,2})?";

export function KpiTargetPreview({ business }: { business: Id }) {
  const { t } = useI18n();
  const [form, setForm] = useState<TargetInputs>({ target: "", actual: "", rate: "", bonus: "" });
  const estimate = useMutation({ mutationFn: (inputs: TargetInputs) => previewKpiTarget(business, {
    target: inputs.target.replace(",", "."), actual: inputs.actual.replace(",", "."),
    rate: inputs.rate.replace(",", "."), bonus: inputs.bonus.replace(",", "."),
  }) });
  return <Surface as="section" padding="md" className="max-w-3xl space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-semibold">{t("kpiTarget.title")}</h2>
      <Button type="button" variant="secondary" disabled={estimate.isPending} onClick={() => {
        setForm(sample); estimate.mutate(sample);
      }}>{t("kpiTarget.controlExample")}</Button>
    </div>
    <p className="text-sm text-platforma-subtle">{t("kpiTarget.scope")}</p>
    <form className="space-y-3" onSubmit={event => {
      event.preventDefault(); if (!estimate.isPending) estimate.mutate(form);
    }}>
      <fieldset className="grid gap-3 sm:grid-cols-2" disabled={estimate.isPending}>
        {INPUTS.map(key => <Input key={key} label={t(`kpiTarget.${key}`)}
          required inputMode="decimal" pattern={key === "rate" ? "[0-9]{1,3}([.,][0-9]{1,2})?" : moneyPattern}
          value={form[key]} onChange={event => {
            estimate.reset();
            setForm({ ...form, [key]: event.target.value });
          }} />)}
      </fieldset>
      <Button type="submit" isLoading={estimate.isPending}>{t("kpiTarget.calculate")}</Button>
    </form>
    {estimate.error && <ErrorState error={estimate.error} />}
    {estimate.data && <KpiTargetResults result={estimate.data} />}
  </Surface>;
}

export function KpiTargetResults({ result }: { result: TargetEstimate }) {
  const { t, language } = useI18n();
  const { money, decimal } = exactFinanceAmounts(language);
  return <dl aria-live="polite" className="grid gap-3 rounded-xl border border-platforma-border p-3 sm:grid-cols-2">
    {OUTPUTS.map(key => {
      const value = result[key];
      return <div className="min-w-0" key={key}>
        <dt className="text-sm text-platforma-subtle">{t(`kpiTarget.${key}`)}</dt>
        <dd className="break-words font-semibold tabular-nums">{key === "progress" && value !== null
          ? `${decimal(value)}%` : money(value)}</dd>
      </div>;
    })}
  </dl>;
}
