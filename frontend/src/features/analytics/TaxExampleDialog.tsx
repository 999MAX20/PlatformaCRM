import { useMutation } from "@tanstack/react-query";
import { useState } from "react";

import { normalizeAppError } from "../../api/appError";
import { calculateTaxExample, taxExamplePriceModes, type TaxExampleInputs, type TaxExamplePriceMode } from "../../api/taxExample";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { Modal } from "../../components/ui/Modal";
import { Select } from "../../components/ui/Select";
import { ErrorState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";
import { exactFinanceAmounts } from "./financeAmounts";

const vatLines = ["revenue_without_vat", "output_vat", "price_with_vat", "vat_difference"] as const;
const profitLines = ["margin", "margin_percent", "operating_result", "income_tax", "net_result"] as const;
const example = {
  price_mode: "included" as TaxExamplePriceMode, price: "110000", vat_rate: "10", deductible_vat: "3000",
  direct_cost: "60000", operating_cost: "15000", income_tax: "5000",
};

export function TaxExampleDialog({ business, close }: { business: Id; close: () => void }) {
  const { t, language } = useI18n();
  const { decimal, money } = exactFinanceAmounts(language);
  const [draft, setDraft] = useState(example);
  const preview = useMutation({ mutationFn: (facts: TaxExampleInputs) => calculateTaxExample(business, facts) });
  const hasVat = draft.price_mode !== "not_applicable";
  const errors = normalizeAppError(preview.error).fieldErrors;
  const result = preview.data;
  function change<K extends keyof typeof draft>(field: K, value: typeof draft[K]) {
    setDraft({ ...draft, [field]: value });
    preview.reset();
  }
  function field(key: Exclude<keyof typeof draft, "price_mode">) {
    return <Input label={t(`taxExample.${key}`)} value={draft[key]} inputMode="decimal" required={key === "price"}
      maxLength={key === "vat_rate" ? 8 : 15}
      pattern={key === "vat_rate" ? "[0-9]{1,3}([.,][0-9]{1,4})?" : "[0-9]{1,12}([.,][0-9]{1,2})?"}
      error={errors[key]?.[0]} onChange={event => change(key, event.target.value)} />;
  }
  return <Modal open title={t("taxExample.title")} size="lg" onClose={close}>
    <div className="space-y-4">
      <p className="text-sm text-platforma-subtle">{t("taxExample.rounding")}</p>
      <form onSubmit={event => {
        event.preventDefault();
        if (preview.isPending) return;
        const number = (value: string) => value.replace(",", ".");
        const optional = (value: string) => number(value) || null;
        preview.mutate({
          price_mode: draft.price_mode, price: number(draft.price),
          vat_rate: hasVat ? optional(draft.vat_rate) : null, deductible_vat: hasVat ? optional(draft.deductible_vat) : null,
          direct_cost: optional(draft.direct_cost), operating_cost: optional(draft.operating_cost),
          income_tax: optional(draft.income_tax),
        });
      }}>
        <fieldset disabled={preview.isPending} className="grid min-w-0 gap-3 sm:grid-cols-2">
          <Select label={t("taxExample.priceMode")} value={draft.price_mode} error={errors.price_mode?.[0]}
            options={taxExamplePriceModes.map(value => ({ value, label: t(`taxExample.${value}`) }))}
            onChange={event => change("price_mode", event.target.value as TaxExamplePriceMode)} />
          {field("price")}
          {hasVat && <>{field("vat_rate")}{field("deductible_vat")}</>}
          {field("direct_cost")}
          {field("operating_cost")}
          {field("income_tax")}
        </fieldset>
        <Button className="mt-3" type="submit" isLoading={preview.isPending}>{t("payablesPreview.calculate")}</Button>
      </form>
      {preview.error && Object.keys(errors).length === 0 && <ErrorState error={preview.error} />}
      {result && <div className="grid gap-4 sm:grid-cols-2">
        <section className="space-y-2">
          <h3 className="font-semibold">{t("taxExample.vat")}</h3>
          <dl className="space-y-1">{vatLines.map(key => <div className="flex items-baseline justify-between gap-2" key={key}>
            <dt className="text-sm text-platforma-subtle">{t(`taxExample.${key}`)}</dt>
            <dd className="shrink-0 font-semibold">{money(result[key])}</dd>
          </div>)}</dl>
        </section>
        <section className="space-y-2">
          <h3 className="font-semibold">{t("taxExample.profit")}</h3>
          <dl className="space-y-1">{profitLines.map(key => <div className="flex items-baseline justify-between gap-2" key={key}>
            <dt className="text-sm text-platforma-subtle">{t(`taxExample.${key}`)}</dt>
            <dd className="shrink-0 font-semibold">{key === "margin_percent" && result[key] !== null
              ? `${decimal(result[key])} %` : money(result[key])}</dd>
          </div>)}</dl>
        </section>
      </div>}
    </div>
  </Modal>;
}
