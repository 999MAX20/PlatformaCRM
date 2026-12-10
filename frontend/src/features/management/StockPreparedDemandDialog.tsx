import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { PurchasePreparation } from "../../api/procurement";
import { stockApi, type StockUnit } from "../../api/stock";
import { Button } from "../../components/ui/Button";
import { Modal } from "../../components/ui/Modal";
import { Select } from "../../components/ui/Select";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { formatDate } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";
import { CursorButtons, stockCost } from "./StockForms";

const horizons = [7, 14, 30];
const requestUnits: Partial<Record<StockUnit, string>> = { piece: "piece", pack: "package", ml: "ml", gram: "g" };

export type StockUsageHistory = { material: Id; name: string; from: string; through: string };
export type PlannedPurchaseAssumption = { id: Id; name: string; unit: StockUnit; quantity: string };

export function StockPreparedDemandDialog({ business, branch, branchName, open, onOpenHistory, onSimulatePurchase,
  requestCreated, onPrepareRequest, onClose }: {
  business: Id; branch: Id; branchName?: string; open: boolean;
  onOpenHistory: (history: StockUsageHistory) => void;
  onSimulatePurchase?: (assumption: PlannedPurchaseAssumption) => void;
  requestCreated: boolean; onPrepareRequest: (initial: PurchasePreparation) => void; onClose: () => void;
}) {
  const { t, language } = useI18n();
  const [days, setDays] = useState(7);
  const [cursors, setCursors] = useState([0]);
  const after = cursors.at(-1) ?? 0;
  const demand = useQuery({
    queryKey: ["stock", "prepared-demand", business, branch, days, after],
    queryFn: ({ signal }) => stockApi.preparedDemand(business, branch, days, after, signal),
    enabled: open,
    staleTime: 0,
    retry: false,
  });
  const result = demand.data;
  const quantityWithUnit = (quantity: string, unit: StockUnit) => `${stockCost(quantity, language)} ${t(`stock.unit.${unit}`)}`;

  return <Modal open={open} title={t("stock.preparedDemand.title")} onClose={onClose} fitVisualViewport>
    <div className="space-y-3">
      {branchName && <p className="break-words text-sm font-semibold">{branchName}</p>}
      {requestCreated && <StatusNotice tone="success" title={t("stock.preparedDemand.requestCreated")} />}
      <p className="text-sm text-platforma-subtle">{t("stock.preparedDemand.source")}</p>
      <Select label={t("stock.preparedDemand.horizon")} value={days}
        options={horizons.map(value => ({ value, label: t("stock.preparedDemand.days", { count: value }) }))}
        onChange={event => {
          setDays(Number(event.target.value));
          setCursors([0]);
        }} />
      {demand.fetchStatus === "paused" ? <ErrorState inFlow message={t("actions.errorNetwork")} /> :
        demand.isPending || demand.isFetching ? <LoadingState /> :
        demand.error ? <ErrorState inFlow error={demand.error} onReadRetry={() => demand.refetch()} retrying={demand.isFetching} /> :
        result && <div className="space-y-3">
          <p className="text-sm text-platforma-subtle">{t("stock.preparedDemand.period", {
            from: formatDate(result.from, "UTC", language), through: formatDate(result.through, "UTC", language),
          })}</p>
          <p className="text-sm text-platforma-subtle">{t("stock.preparedDemand.historyPeriod", {
            from: formatDate(result.history_from, "UTC", language), through: formatDate(result.history_through, "UTC", language),
          })}</p>
          <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 text-sm">
            <dt>{t("stock.preparedDemand.prepared")}</dt><dd>{result.prepared}</dd>
            <dt>{t("stock.preparedDemand.unprepared")}</dt><dd>{result.unprepared}</dd>
            {result.review > 0 && <><dt>{t("stock.preparedDemand.review")}</dt><dd>{result.review}</dd></>}
          </dl>
          {result.items.length > 0 ? <ul className="divide-y divide-platforma-border border-t border-platforma-border">
            {result.items.map(item => {
              const shortfall = item.known_shortfall_today;
              const requestUnit = requestUnits[item.unit];
              return <li key={item.material} className="grid gap-2 py-3 text-sm sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
                <div className="min-w-0">
                  <p className="break-words font-semibold">{item.name}</p>
                  {item.sku && <p className="break-all text-xs text-platforma-subtle">{item.sku}</p>}
                  {item.missing_records > 0 && <p className="text-xs text-platforma-subtle">
                    {t("stock.preparedDemand.missing", { count: item.missing_records })}
                  </p>}
                  {(item.history_issued_quantity !== null || item.history_returned_quantity !== null) && <Button type="button"
                    variant="secondary" className="mt-2" onClick={() => onOpenHistory({ material: item.material, name: item.name,
                      from: result.history_from, through: result.history_through })}>
                    {t("stock.preparedDemand.historyOpen")}
                  </Button>}
                </div>
                <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 gap-y-1">
                  <dt>{t("stock.preparedDemand.knownPlan")}</dt>
                  <dd>{item.known_quantity === null ? t("stock.preparedDemand.quantityUnknown") : quantityWithUnit(item.known_quantity, item.unit)}</dd>
                  <dt>{t("stock.preparedDemand.usableToday")}</dt>
                  <dd>{quantityWithUnit(item.usable_today, item.unit)}</dd>
                  {Number(item.expiring_quantity) > 0 && <>
                    <dt>{t("stock.preparedDemand.expiringInPeriod")}</dt>
                    <dd>{quantityWithUnit(item.expiring_quantity, item.unit)}</dd>
                  </>}
                  <dt>{t("stock.preparedDemand.visibleInbound")}</dt>
                  <dd>{item.visible_inbound_quantity === null ? t("stock.preparedDemand.inboundUnavailable") :
                    quantityWithUnit(item.visible_inbound_quantity, item.unit)}</dd>
                  {shortfall !== null && <>
                    <dt>{t("stock.preparedDemand.shortfallToday")}</dt>
                    <dd>{quantityWithUnit(shortfall, item.unit)}</dd>
                  </>}
                  <dt>{t("stock.preparedDemand.historyIssued")}</dt>
                  <dd>{item.history_issued_quantity === null ? t("stock.preparedDemand.historyNoRecord") :
                    quantityWithUnit(item.history_issued_quantity, item.unit)}</dd>
                  <dt>{t("stock.preparedDemand.historyReturned")}</dt>
                  <dd>{item.history_returned_quantity === null ? t("stock.preparedDemand.historyNoRecord") :
                    quantityWithUnit(item.history_returned_quantity, item.unit)}</dd>
                </dl>
                {onSimulatePurchase && shortfall !== null && Number(shortfall) > 0 &&
                  <Button type="button" variant="secondary" className="justify-self-start sm:col-start-2"
                    onClick={() => onSimulatePurchase({ id: item.material, name: item.name, unit: item.unit, quantity: shortfall })}>
                    {t("stock.purchaseSimulation.title")}
                  </Button>}
                {result.can_request_purchase && requestUnit && shortfall !== null && Number(shortfall) > 0 &&
                  <Button type="button" variant="secondary" className="justify-self-start sm:col-start-2"
                    onClick={() => onPrepareRequest({ material: item.name, specification: item.sku ? `SKU: ${item.sku}` : "",
                      quantity: shortfall, unit: requestUnit })}>{t("stock.preparedDemand.prepareRequest")}</Button>}
              </li>;
            })}
          </ul> : <p className="text-sm text-platforma-subtle">{t("stock.preparedDemand.empty")}</p>}
          <CursorButtons cursors={cursors} next={result.next}
            previousPage={() => setCursors(current => current.slice(0, -1))}
            nextPage={cursor => setCursors(current => [...current, cursor])} />
        </div>}
    </div>
  </Modal>;
}
