import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { stockApi, stockMovementHref, type StockMaterial } from "../../api/stock";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { Modal } from "../../components/ui/Modal";
import { Select } from "../../components/ui/Select";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { formatDate } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";
import { CursorButtons, quantityStep, stockAmount, stockCost, useStockError } from "./StockForms";

export function StockExcessDialog({ business, branch, branchName, material, onClose }: {
  business: Id; branch: Id; branchName?: string; material: StockMaterial; onClose: () => void;
}) {
  const { t, language } = useI18n();
  const error = useStockError();
  const [cursors, setCursors] = useState([0]);
  const [receipt, setReceipt] = useState("");
  const [quantity, setQuantity] = useState("");
  const after = cursors.at(-1) ?? 0;
  const scope = { business, branch, material: material.id };
  const summary = useQuery({
    queryKey: ["stock", "excess-stock", business, branch, material.id, after],
    queryFn: ({ signal }) => stockApi.excessStock(scope, after, undefined, signal),
    retry: false,
  });
  const calculation = useMutation({
    mutationFn: (selection: { receipt: Id; quantity: string }) => stockApi.excessStock(scope, after, selection),
    onError: () => { void summary.refetch(); },
  });
  const data = summary.error ? undefined : calculation.data ?? summary.data;
  const estimate = data?.estimate;
  const selected = data?.items.find(item => String(item.receipt) === receipt);
  const amount = (value: string) => `${stockAmount(value, language)} ${t(`stock.unit.${material.unit}`)}`;
  const price = (value: string | null, currency: string | null) =>
    value !== null ? `${stockCost(value, language)} ${currency}` : t("stock.excess.priceUnknown");
  const movePage = (next: number[]) => {
    if (calculation.isPending) return;
    setCursors(next);
    setReceipt("");
    setQuantity("");
    calculation.reset();
  };

  return <Modal open title={t("stock.excess.title")} onClose={onClose} fitVisualViewport>
    <p className="mb-4 break-words font-semibold">{[material.name, branchName].filter(Boolean).join(" · ")}</p>
    {summary.isPending && <LoadingState />}
    {summary.error && <ErrorState inFlow error={summary.error} message={error(summary.error)} onReadRetry={() => summary.refetch()} />}
    {calculation.error && !summary.error && <ErrorState inFlow error={calculation.error} message={error(calculation.error)} />}
    {data && <div className="space-y-4">
      <dl className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-2 text-sm">
        <dt>{t("stock.excess.usable")}</dt><dd>{amount(data.usable_quantity)}</dd>
        <dt>{t("stock.excess.maximum")}</dt>
        <dd>{data.maximum === null ? t("stock.excess.maximumUnknown") : amount(data.maximum)}</dd>
        <dt>{t("stock.excess.surplus")}</dt>
        <dd>{data.excess_quantity === null ? "—" : amount(data.excess_quantity)}</dd>
      </dl>
      {data.excess_quantity !== null && Number(data.excess_quantity) > 0 && (data.items.length > 0 ?
        <form className="space-y-3" onSubmit={event => {
          event.preventDefault();
          if (selected) calculation.mutate({ receipt: selected.receipt, quantity });
        }}>
          <fieldset className="space-y-3" disabled={calculation.isPending}>
            <Select label={t("stock.excess.lot")} value={receipt} required
              options={[{ value: "", label: t("stock.excess.selectLot") }, ...data.items.map(item => ({
                value: String(item.receipt),
                label: [t("stock.receiptReference", { id: item.receipt }), item.lot_code, amount(item.quantity),
                  item.expires_on && formatDate(item.expires_on, "UTC", language)].filter(Boolean).join(" · "),
              }))]} onChange={event => { setReceipt(event.target.value); setQuantity(""); calculation.reset(); }} />
            <Input label={t("stock.excess.release")} type="number" min={quantityStep(material.unit)}
              step={quantityStep(material.unit)} max={selected?.maximum_release} disabled={!selected}
              value={quantity} required onChange={event => { setQuantity(event.target.value); calculation.reset(); }} />
          </fieldset>
          <Button type="submit" disabled={!selected || !quantity} isLoading={calculation.isPending}>
            {t("stock.purchaseSimulation.calculate")}
          </Button>
        </form> : <p className="text-sm text-platforma-subtle">{t("stock.excess.noLot")}</p>)}
      <CursorButtons cursors={cursors} next={data.next}
        previousPage={() => movePage(cursors.slice(0, -1))} nextPage={cursor => movePage([...cursors, cursor])} />
      {estimate && <section aria-live="polite" className="space-y-3 border-t border-platforma-border pt-4">
        <dl className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-2 text-sm">
          <dt>{t("stock.excess.usableAfter")}</dt><dd>{amount(estimate.usable_after)}</dd>
          {estimate.unit_cost !== null && <>
            <dt>{t("stock.excess.unitCost")}</dt><dd>{price(estimate.unit_cost, estimate.currency)}</dd>
          </>}
          <dt className="font-semibold">{t("stock.excess.value")}</dt>
          <dd className="font-semibold">{price(estimate.value, estimate.currency)}</dd>
        </dl>
        <Link className="platforma-focus-ring text-sm font-semibold text-brand-700 underline"
          to={stockMovementHref(branch, material.id, estimate.receipt, estimate.receipt)} onClick={onClose}>
          {t("stock.receiptReference", { id: estimate.receipt })}
        </Link>
      </section>}
    </div>}
  </Modal>;
}
