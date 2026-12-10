import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { stockApi, type StockMaterial, type StockPurchaseAssumptions, type StockPurchaseSimulation } from "../../api/stock";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { Modal } from "../../components/ui/Modal";
import { ErrorState } from "../../components/ui/StateViews";
import { dateInTimeZone, formatDate } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";
import { quantityStep, stockAmount } from "./StockForms";

export function StockPurchaseSimulationDialog({ business, branch, branchName, material, timezone, onClose }: {
  business: Id; branch: Id; branchName?: string; material: StockMaterial; timezone?: string; onClose: () => void;
}) {
  const { t } = useI18n();
  const today = dateInTimeZone(new Date(), timezone);
  const [fields, setFields] = useState<StockPurchaseAssumptions>({
    quantity: "", unit_price: "", delivery_cost: "", arrival_on: today, payment_on: today,
  });
  const calculation = useMutation({
    mutationFn: ({ expires_on, ...values }: StockPurchaseAssumptions) => stockApi.simulatePurchase(
      { business, branch, material: material.id }, { ...values, expires_on: expires_on || undefined },
    ),
  });
  const setField = (name: keyof StockPurchaseAssumptions, value: string) => {
    setFields(current => ({ ...current, [name]: value }));
    calculation.reset();
  };

  return <Modal open title={t("stock.purchaseSimulation.title")} onClose={onClose} fitVisualViewport>
    <p className="mb-3 break-words font-medium">{[material.name, branchName].filter(Boolean).join(" · ")}</p>
    <form className="space-y-4" onSubmit={event => { event.preventDefault(); calculation.mutate(fields); }}>
      <p className="text-sm text-platforma-subtle">{t("stock.purchaseSimulation.inputCurrency")}</p>
      <fieldset disabled={calculation.isPending} className="grid gap-3 sm:grid-cols-2">
        <Input label={t("stock.purchaseSimulation.quantity", { unit: t(`stock.unit.${material.unit}`) })}
          type="number" min={quantityStep(material.unit)} step={quantityStep(material.unit)} required
          value={fields.quantity} onChange={event => setField("quantity", event.target.value)} />
        <Input label={t("stock.purchaseSimulation.price")} type="number" min="0" step="0.0001" required
          value={fields.unit_price} onChange={event => setField("unit_price", event.target.value)} />
        <Input label={t("stock.purchaseSimulation.delivery")} type="number" min="0" step="0.01" required
          value={fields.delivery_cost} onChange={event => setField("delivery_cost", event.target.value)} />
        <Input label={t("stock.purchaseSimulation.arrival")} type="date" min={today} required
          value={fields.arrival_on} onChange={event => setField("arrival_on", event.target.value)} />
        <Input label={t("stock.purchaseSimulation.payment")} type="date" min={today} required
          value={fields.payment_on} onChange={event => setField("payment_on", event.target.value)} />
        <Input label={t("stock.purchaseSimulation.expiry")} type="date"
          value={fields.expires_on ?? ""} onChange={event => setField("expires_on", event.target.value)} />
      </fieldset>
      <Button type="submit" isLoading={calculation.isPending}>{t("stock.purchaseSimulation.calculate")}</Button>
    </form>
    {calculation.error && <ErrorState inFlow error={calculation.error} />}
    {calculation.data && <PurchaseSimulationResult result={calculation.data} unit={material.unit} />}
  </Modal>;
}

function PurchaseSimulationResult({ result, unit }: { result: StockPurchaseSimulation; unit: StockMaterial["unit"] }) {
  const { t, language } = useI18n();
  const quantity = (value: string) => `${stockAmount(value, language)} ${t(`stock.unit.${unit}`)}`;
  const [whole, fraction] = result.total.split(".");
  const significantFraction = fraction?.replace(/0+$/, "");
  const decimalSeparator = new Intl.NumberFormat(language).formatToParts(1.1).find(part => part.type === "decimal")?.value ?? ".";
  const total = `${BigInt(whole).toLocaleString(language)}${significantFraction ? decimalSeparator + significantFraction : ""}`;
  const days = result.days_to_expiry;
  let expiry = t("stock.purchaseSimulation.expiryUnknown");
  if (days === 0) expiry = t("stock.purchaseSimulation.expiryOnArrival");
  if (days !== null && days > 0) expiry = t("stock.purchaseSimulation.expiryRemaining", { days });
  if (days !== null && days < 0) expiry = t("stock.purchaseSimulation.expiryBeforeArrival", { days: -days });
  return <section className="mt-5 space-y-3 border-t border-platforma-border pt-4" aria-live="polite">
    <dl className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm">
      <dt>{t("stock.purchaseSimulation.current")}</dt><dd>{quantity(result.current_quantity)}</dd>
      <dt>{t("stock.purchaseSimulation.projected", { date: formatDate(result.arrival_on, "UTC", language) })}</dt>
      <dd>{quantity(result.projected_quantity)}</dd>
      <dt>{t("stock.purchaseSimulation.overMaximum")}</dt>
      <dd>{result.over_maximum === null ? t("stock.purchaseSimulation.maximumUnknown") : quantity(result.over_maximum)}</dd>
      <dt>{t("stock.purchaseSimulation.expiryAtArrival")}</dt><dd>{expiry}</dd>
      <dt>{t("stock.purchaseSimulation.outflow", { date: formatDate(result.payment_on, "UTC", language) })}</dt>
      <dd>{total} {result.currency}</dd>
    </dl>
    <p className="text-sm text-platforma-subtle">{t("stock.purchaseSimulation.assumption")}</p>
  </section>;
}
