import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { stockApi, type StockMovement } from "../../api/stock";
import { Input } from "../../components/ui/Input";
import { Select } from "../../components/ui/Select";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/StateViews";
import { Textarea } from "../../components/ui/Textarea";
import { formatDate } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";
import { FormShell } from "./FormShell";
import { quantityStep, stockAmount, useStockError, useStockKey } from "./StockForms";

export function VisitStockReturnEditor({ business, appointment, movement, onClose, onDirtyChange, onPendingChange }: {
  business: Id; appointment: Id; movement: StockMovement;
  onClose: () => void; onDirtyChange: (dirty: boolean) => void; onPendingChange: (pending: boolean) => void;
}) {
  const { t, language } = useI18n();
  const [sourceId, setSourceId] = useState<Id>();
  const [quantity, setQuantity] = useState("");
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const key = useStockKey();
  const errorMessage = useStockError();
  const sources = useQuery({
    queryKey: ["stock", "return-sources", business, appointment, movement.id],
    queryFn: ({ signal }) => stockApi.returnSources(business, appointment, movement.id, signal),
    retry: false, gcTime: 0,
  });
  const items = sources.isSuccess ? sources.data.items : [];
  const item = items.find(option => option.id === sourceId) ?? (items.length === 1 ? items[0] : undefined);
  const label = (source: typeof items[number]) =>
    `${source.lot_code || t("stock.receiptReference", { id: source.receipt_id })} · ${stockAmount(source.remaining, language)} ${t(`stock.unit.${movement.unit}`)}`;
  const canSubmit = item !== undefined && confirmed && !!reason.trim() && Number(quantity) > 0 &&
    Number(quantity) <= Number(item.remaining);
  return <FormShell title={t("stock.returnMaterial")} submitLabel={t("stock.postReturn")} onClose={onClose}
    onDirtyChange={onDirtyChange} onPendingChange={onPendingChange}
    dirty={!!quantity || !!reason || confirmed} canSubmit={canSubmit}
    queryKeys={["stock", "material-costs", "finance-overview", "finance-profit-loss"]} errorMessage={errorMessage}
    save={() => {
      if (!item) return Promise.reject(new Error(t("stock.chooseReturnLot")));
      const payload = { source: item.id, quantity, reason: reason.trim(), physically_confirmed: confirmed };
      return stockApi.returnMaterial(business, appointment, payload, key(payload));
    }}>
    <div>
      <p className="font-semibold">{movement.name}</p>
      <p className="text-sm text-platforma-subtle">{t("stock.returnFrom", { id: movement.id })}</p>
    </div>
    {sources.isPending && <LoadingState />}
    {sources.isError && <ErrorState error={sources.error} onReadRetry={() => sources.refetch()} />}
    {sources.isSuccess && !items.length && <EmptyState title={t("stock.noReturnLots")} />}
    {items.length > 0 && <>
      <Select label={t("stock.lotCode")} value={item?.id || ""}
        options={[{ value: "", label: t("stock.chooseReturnLot") }, ...items.map(option => ({ value: option.id, label: label(option) }))]}
        onChange={event => { setSourceId(Number(event.target.value) || undefined); setQuantity(""); }} />
      {item?.expires_on && <p className="text-sm text-platforma-subtle">{t("stock.expiresOn")} · {formatDate(item.expires_on, "UTC", language)}</p>}
      <Input label={t("stock.returnQuantity")} type="number" min={quantityStep(movement.unit)}
        step={quantityStep(movement.unit)} max={item?.remaining} required disabled={!item}
        value={quantity} onChange={event => setQuantity(event.target.value)} />
      <Textarea label={t("stock.returnReason")} value={reason} required maxLength={250}
        onChange={event => setReason(event.target.value)} />
      <label className="flex min-h-11 items-start gap-2 text-sm">
        <input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)}
          className="mt-0.5 size-4 shrink-0 accent-brand-600" />
        <span>{t("stock.returnConfirmed")}</span>
      </label>
    </>}
  </FormShell>;
}
