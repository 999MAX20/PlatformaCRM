import { useMutation, useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Link } from "react-router";
import { stockApi, stockMovementHref, type StockExcessLot, type StockExcessSelection, type StockMaterial } from "../../api/stock";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { Modal } from "../../components/ui/Modal";
import { Select } from "../../components/ui/Select";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { formatDate } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";
import { CursorButtons, quantityStep, stockAmount, stockCost, useStockError } from "./StockForms";

type SelectionRow = { key: number; lot?: StockExcessLot; quantity: string };

export function StockExcessDialog({ business, branch, branchName, material, onClose }: {
  business: Id; branch: Id; branchName?: string; material: StockMaterial; onClose: () => void;
}) {
  const { t, language } = useI18n();
  const error = useStockError();
  const [cursors, setCursors] = useState([0]);
  const [picks, setPicks] = useState<SelectionRow[]>([{ key: 0, quantity: "" }]);
  const nextPick = useRef(1);
  const after = cursors.at(-1) ?? 0;
  const scope = { business, branch, material: material.id };
  const summary = useQuery({
    queryKey: ["stock", "excess-stock", business, branch, material.id, after],
    queryFn: ({ signal }) => stockApi.excessStock(scope, after, undefined, signal),
    retry: false,
  });
  const calculation = useMutation({
    mutationFn: (lines: StockExcessSelection[]) => lines.length === 1 ? stockApi.excessStock(scope, after, lines[0]) :
      stockApi.excessStockBatch(scope, after, lines),
    onError: () => { void summary.refetch(); },
  });
  const data = summary.error ? undefined : calculation.data ?? summary.data;
  const estimate = data?.estimate;
  const batch = data?.batch_estimate;
  const lots = data?.items ?? [];
  const used = new Set(picks.flatMap(row => row.lot ? [row.lot.receipt] : []));
  const canAddLot = lots.some(item => !used.has(item.receipt)) || cursors.length > 1 || data?.next != null;
  const ready = picks.every(row => row.lot && row.quantity);
  const amount = (value: string) => `${stockAmount(value, language)} ${t(`stock.unit.${material.unit}`)}`;
  const price = (value: string | null, currency: string | null) =>
    value !== null ? `${stockCost(value, language)} ${currency}` : t("stock.excess.priceUnknown");
  const updatePick = (key: number, changes: Partial<SelectionRow>) => {
    setPicks(current => current.map(row => row.key === key ? { ...row, ...changes } : row));
    calculation.reset();
  };
  const movePage = (next: number[]) => {
    if (calculation.isPending) return;
    setCursors(next);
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
      {data.excess_quantity !== null && Number(data.excess_quantity) > 0 && (lots.length > 0 || used.size > 0 ?
        <form className="space-y-3" onSubmit={event => {
          event.preventDefault();
          if (ready) calculation.mutate(picks.flatMap(row => row.lot ? [{ receipt: row.lot.receipt, quantity: row.quantity }] : []));
        }}>
          <fieldset className="space-y-3" disabled={calculation.isPending}>
            {picks.map((row, index) => {
              const currentLot = lots.find(item => item.receipt === row.lot?.receipt) ?? row.lot;
              const available = lots.filter(item => item.receipt === currentLot?.receipt || !used.has(item.receipt));
              if (currentLot && !available.some(item => item.receipt === currentLot.receipt)) available.push(currentLot);
              return <div key={row.key} role="group" aria-label={t("stock.excess.pick", { number: index + 1 })}
                className={picks.length > 1 ? "space-y-2 border-b border-platforma-border pb-3" : "space-y-3"}>
                <Select label={t("stock.excess.lot")} value={currentLot ? String(currentLot.receipt) : ""} required
                  options={[{ value: "", label: t("stock.excess.selectLot") }, ...available.map(item => ({
                    value: String(item.receipt),
                    label: [t("stock.receiptReference", { id: item.receipt }), item.lot_code, amount(item.quantity),
                      item.expires_on && formatDate(item.expires_on, "UTC", language)].filter(Boolean).join(" · "),
                  }))]} onChange={event => updatePick(row.key, {
                    lot: available.find(item => String(item.receipt) === event.target.value), quantity: "",
                  })} />
                <Input label={t("stock.excess.release")} type="number" min={quantityStep(material.unit)}
                  step={quantityStep(material.unit)} max={currentLot?.maximum_release} disabled={!currentLot}
                  value={row.quantity} required onChange={event => updatePick(row.key, { quantity: event.target.value })} />
                {picks.length > 1 && <Button type="button" variant="ghost" onClick={() => {
                  setPicks(current => current.filter(item => item.key !== row.key));
                  calculation.reset();
                }}>{t("stock.excess.removePick")}</Button>}
              </div>;
            })}
          </fieldset>
          <div className="flex flex-wrap gap-2">
            {canAddLot && <Button type="button" variant="secondary"
              disabled={calculation.isPending || picks.length >= 50 || picks.some(row => !row.lot)} onClick={() => {
                const key = nextPick.current++;
                setPicks(current => [...current, { key, quantity: "" }]);
                calculation.reset();
              }}>{t("stock.excess.addPick")}</Button>}
            <Button type="submit" disabled={!ready} isLoading={calculation.isPending}>
              {t("stock.purchaseSimulation.calculate")}
            </Button>
          </div>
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
      {batch && <section aria-live="polite" className="space-y-3 border-t border-platforma-border pt-4">
        <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-2 text-sm">
          <dt>{t("stock.excess.release")}</dt><dd>{amount(batch.quantity)}</dd>
          <dt>{t("stock.excess.usableAfter")}</dt><dd>{amount(batch.usable_after)}</dd>
          <dt className="font-semibold">{t("stock.excess.value")}</dt>
          <dd className="font-semibold">{batch.value === null ? t("stock.excess.incompleteValue") : price(batch.value, batch.currency)}</dd>
          {batch.value === null && batch.known_value !== null && <>
            <dt>{t("stock.excess.knownValue")}</dt><dd>{price(batch.known_value, batch.currency)}</dd>
          </>}
          {Number(batch.unpriced_quantity) > 0 && <>
            <dt>{t("stock.excess.unpricedQuantity")}</dt><dd>{amount(batch.unpriced_quantity)}</dd>
          </>}
        </dl>
        <ul className="divide-y divide-platforma-border">{batch.lines.map(line =>
          <li key={line.receipt} className="flex flex-wrap items-baseline justify-between gap-2 py-2 text-sm">
            <Link className="platforma-focus-ring font-semibold text-brand-700 underline"
              to={stockMovementHref(branch, material.id, line.receipt, line.receipt)} onClick={onClose}>
              {t("stock.receiptReference", { id: line.receipt })}
            </Link>
            <p>{amount(line.quantity)} · {price(line.value, line.currency)}</p>
          </li>)}</ul>
      </section>}
    </div>}
  </Modal>;
}
