import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { normalizeAppError } from "../../api/appError";
import { stockTransferApi, type StockMaterial, type StockTransfer, type StockTransferReceipt, type StockTransferState,
  type StockTransferSuggestion } from "../../api/stock";
import { useActionConfirm } from "../../components/actions/ActionConfirmProvider";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { Modal } from "../../components/ui/Modal";
import { Select } from "../../components/ui/Select";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/StateViews";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { Textarea } from "../../components/ui/Textarea";
import { formatDate, formatDateTime } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";
import { FormShell } from "./FormShell";
import { CursorButtons, quantityStep, stockAmount, useStockError, useStockKey } from "./StockForms";

type DialogScope = { business: Id; branch: Id; onClose: () => void };
const stockChanges = ["stock", "material-costs", "finance-overview", "finance-profit-loss"];
const transferStates = ["in_transit", "received"] as const;

export function StockTransfersDialog({ business, branch, timezone, onClose }: DialogScope & { timezone?: string }) {
  const { t, language } = useI18n();
  const [state, setState] = useState<StockTransferState | "">("");
  const [cursors, setCursors] = useState([0]);
  const [receipt, setReceipt] = useState<StockTransfer>();
  const cache = useQueryClient();
  const key = useStockKey();
  const query = useQuery({
    queryKey: ["stock", "transfers", business, branch, state, cursors.at(-1)],
    queryFn: ({ signal }) => stockTransferApi.history(business, branch, state, cursors.at(-1) || undefined, signal),
    retry: false, gcTime: 0,
  });
  const receive = useMutation({
    mutationFn: ({ transfer, part }: { transfer: Id; part?: StockTransferReceipt }) =>
      stockTransferApi.receive(business, branch, transfer, key([business, branch, transfer, part]), part),
    onSuccess: async row => {
      setReceipt(row);
      await Promise.all(stockChanges.map(name => cache.invalidateQueries({ queryKey: [name] })));
    },
  });
  const data = query.data;
  return <Modal open size="lg" title={t("stockTransfer.title")} onClose={() => { if (!receive.isPending) onClose(); }}>
    <div className="space-y-3">
      {query.isPending && <LoadingState />}
      {query.error && <ErrorState inFlow error={query.error} onReadRetry={() => query.refetch()} />}
      {receive.error && <ErrorState inFlow error={receive.error}
        onReadRetry={normalizeAppError(receive.error).status === 409 ? async () => {
          const result = await query.refetch();
          if (!result.error) receive.reset();
        } : undefined} />}
      {receipt && <StatusNotice tone="success" title={t(receipt.state === "received"
        ? "stockTransfer.receivedNotice" : "stockTransfer.partialNotice", { id: receipt.id })} />}
      {data?.state === "setup_required" && <StatusNotice tone="info" title={t("stockTransfer.setup")} />}
      {data?.state === "ready" && <>
        <Select label={t("stockTransfer.status")} value={state} disabled={receive.isPending}
          options={[{ value: "", label: t("management.all") }, ...transferStates.map(value => ({
            value, label: t(`stockTransfer.${value}`),
          }))]} onChange={event => { setState(transferStates.find(value => value === event.target.value) ?? ""); setCursors([0]); }} />
        {data.items.length ? <ul className="divide-y divide-platforma-border">
          {data.items.map(row => <li key={row.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
            <div className="min-w-0">
              <h3 className="break-words font-semibold">{row.material} · {stockAmount(row.quantity, language)} {t(`stock.unit.${row.unit}`)}</h3>
              <p className="break-words text-sm">{row.origin_name} → {row.destination_name}</p>
              {row.lot_code && <p className="break-words text-sm text-platforma-subtle">{t("stock.lotCode")} · {row.lot_code}</p>}
              {row.expires_on && <p className="text-sm text-platforma-subtle">{t("stock.expiresOn")} · {formatDate(row.expires_on, "UTC", language)}</p>}
              <p className="text-sm text-platforma-subtle">№ {row.id} · {t(`stockTransfer.${row.state}`)} · {formatDateTime(row.received_at ?? row.dispatched_at, timezone, true, language)}</p>
              {row.state === "in_transit" && Number(row.received_quantity) > 0 &&
                <p className="text-sm text-platforma-subtle">{t("stockTransfer.progress", {
                  received: stockAmount(row.received_quantity, language),
                  remaining: stockAmount(row.in_transit_quantity, language),
                  unit: t(`stock.unit.${row.unit}`),
                })}</p>}
              <p className="break-words text-sm text-platforma-subtle">{row.reason}</p>
            </div>
            {data.can_manage && row.state === "in_transit" && row.destination === branch &&
              <TransferReceiptControl key={`${row.id}:${row.received_quantity}`} row={row}
                partialAvailable={data.partial_receipts_available === true} disabled={receive.isPending}
                saving={receive.isPending && receive.variables?.transfer === row.id}
                onReceive={part => receive.mutate({ transfer: row.id, part })} />}
          </li>)}
        </ul> : <EmptyState title={t("stockTransfer.empty")} />}
        <CursorButtons cursors={cursors} next={data.next}
          previousPage={() => setCursors(cursors.slice(0, -1))} nextPage={cursor => setCursors([...cursors, cursor])} />
      </>}
    </div>
  </Modal>;
}

function TransferReceiptControl({ row, partialAvailable, disabled, saving, onReceive }: {
  row: StockTransfer;
  partialAvailable: boolean;
  disabled: boolean;
  saving: boolean;
  onReceive: (part?: StockTransferReceipt) => void;
}) {
  const { t, language } = useI18n();
  const confirm = useActionConfirm();
  const [quantity, setQuantity] = useState(row.in_transit_quantity);
  const step = quantityStep(row.unit);
  const valid = /^(?:\d{1,9}(?:\.\d{1,3})?|\.\d{1,3})$/.test(quantity) &&
    Number(quantity) >= Number(step) && Number(quantity) <= Number(row.in_transit_quantity) &&
    (step !== "1" || Number.isInteger(Number(quantity)));

  return <div className="w-full max-w-56 space-y-2">
    {partialAvailable && <Input label={t("stockTransfer.receiveQuantity")} type="number" value={quantity}
      min={step} max={row.in_transit_quantity} step={step} disabled={disabled}
      onChange={event => setQuantity(event.target.value)} />}
    <Button variant="secondary" disabled={disabled || (partialAvailable && !valid)} isLoading={saving}
      onClick={async () => {
        const part = partialAvailable ? { quantity, expected_received: row.received_quantity } : undefined;
        const result = await confirm({ title: t("stockTransfer.confirmReceipt", { id: row.id }),
          description: part ? t("stockTransfer.confirmQuantity", {
            quantity: stockAmount(quantity, language), unit: t(`stock.unit.${row.unit}`),
          }) : t("stockTransfer.confirmDescription"),
          confirmLabel: t("stockTransfer.accept") });
        if (result.confirmed) onReceive(part);
      }}>{t("stockTransfer.accept")}</Button>
  </div>;
}

export function StockTransferSuggestionsDialog({ business, branch, branchName, material, onChoose, onClose }: DialogScope & {
  branchName?: string; material: StockMaterial; onChoose: (suggestion: StockTransferSuggestion) => void;
}) {
  const { t, language } = useI18n();
  const query = useQuery({
    queryKey: ["stock", "transfer-suggestions", business, branch, material.id],
    queryFn: ({ signal }) => stockTransferApi.suggestions(business, branch, material.id, signal),
    retry: false, gcTime: 0,
  });
  const data = query.data;
  const amount = (value: string) => `${stockAmount(value, language)} ${t(`stock.unit.${material.unit}`)}`;
  return <Modal open title={t("stockTransfer.suggestions.title")} onClose={onClose}>
    <p className="mb-3 break-words font-medium">{[material.name, branchName].filter(Boolean).join(" · ")}</p>
    {query.isPending ? <LoadingState /> : query.error ? <ErrorState inFlow error={query.error} onReadRetry={() => query.refetch()} /> :
      data?.shortage == null ? <EmptyState title={t("stockTransfer.suggestions.noMinimum")} /> : <div className="space-y-3">
        <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 text-sm">
          <dt>{t("stockTransfer.suggestions.shortage")}</dt><dd>{amount(data.shortage)}</dd>
          {data.in_transit != null && <><dt>{t("stockTransfer.suggestions.visibleTransit")}</dt><dd>{amount(data.in_transit)}</dd></>}
        </dl>
        {data.needs_review && <StatusNotice tone="warning" title={t("stockTransfer.suggestions.review")} />}
        {data.items.length ? <ul className="divide-y divide-platforma-border">
          {data.items.map(suggestion => <li key={suggestion.origin} className="flex flex-wrap items-start justify-between gap-2 py-3">
            <div className="min-w-0 break-words text-sm">
              <p className="font-semibold">{suggestion.origin_name} · {amount(suggestion.quantity)}</p>
              <p className="text-platforma-subtle">{suggestion.lot_code || t("stock.receiptReference", { id: suggestion.lot })}
                {suggestion.expires_on && ` · ${formatDate(suggestion.expires_on, "UTC", language)}`}</p>
            </div>
            <Button type="button" variant="secondary" onClick={() => onChoose(suggestion)}>
              {t("stockTransfer.suggestions.prepare")}
            </Button>
          </li>)}
        </ul> : <EmptyState title={t(Number(data.shortage) === 0 ? "stockTransfer.suggestions.sufficient" : "stockTransfer.suggestions.none")} />}
      </div>}
  </Modal>;
}

export function StockTransferDispatchDialog({ business, branch, branches, material, initialDestination, suggestion, onClose, onDispatched }: DialogScope & {
  branches: { id: Id; name: string }[]; material: StockMaterial; initialDestination?: Id; suggestion?: StockTransferSuggestion;
  onDispatched: (id: Id) => void;
}) {
  const { t, language } = useI18n();
  const origin = branches.find(item => item.id === branch);
  const [destination, setDestination] = useState<Id | undefined>(initialDestination);
  const [receipt, setReceipt] = useState<Id | undefined>(suggestion?.lot);
  const [quantity, setQuantity] = useState(suggestion?.quantity ?? "");
  const [suggestionRevision, setSuggestionRevision] = useState<number | undefined>(suggestion?.revision);
  const [reason, setReason] = useState("");
  const [cursors, setCursors] = useState(suggestion && suggestion.lot > 1 ? [0, suggestion.lot - 1] : [0]);
  const key = useStockKey();
  const message = useStockError();
  const lots = useQuery({
    queryKey: ["stock", "transfer-lots", business, branch, material.id, cursors.at(-1)],
    queryFn: ({ signal }) => stockTransferApi.lots(business, branch, material.id, cursors.at(-1) ?? 0, signal),
    retry: false, refetchOnWindowFocus: false, gcTime: 0,
  });
  const lot = lots.data?.items.find(row => row.receipt === receipt);
  const suggestionChanged = lots.data && suggestionRevision !== undefined && lots.data.revision !== suggestionRevision;
  const canSubmit = Boolean(lot && destination && reason.trim() && !lots.isFetching && !suggestionChanged &&
    Number(quantity) > 0 && Number(quantity) <= Number(lot.quantity));
  const updateLots = (next: number[]) => {
    setSuggestionRevision(undefined);
    setReceipt(undefined);
    setQuantity("");
    setCursors(next);
  };
  return <FormShell title={t("stockTransfer.dispatch")} onClose={onClose} canSubmit={canSubmit}
    submitLabel={t("stockTransfer.dispatch")} queryKeys={stockChanges} errorMessage={message} save={async () => {
      if (!destination || !lot || !lots.data || suggestionChanged) throw new Error(t("stockTransfer.chooseLot"));
      const payload = { destination, receipt: lot.receipt, revision: lots.data.revision, quantity, reason: reason.trim() };
      const result = await stockTransferApi.dispatch(business, branch, payload, key(payload));
      onDispatched(result.id);
      return result;
    }}>
    <p className="break-words font-semibold">{material.name}</p>
    {origin && <p className="text-sm text-platforma-subtle">{t("stockTransfer.origin")} · {origin.name}</p>}
    <Select label={t("stockTransfer.destination")} value={destination ?? ""}
      options={[{ value: "", label: t("stockTransfer.chooseBranch") }, ...branches.filter(item => item.id !== branch)
        .map(item => ({ value: item.id, label: item.name }))]}
      onChange={event => setDestination(Number(event.target.value) || undefined)} />
    {lots.isPending && <LoadingState />}
    {lots.error && <ErrorState inFlow error={lots.error} onReadRetry={() => lots.refetch()} />}
    {suggestionChanged && <StatusNotice tone="warning" title={t("stockTransfer.suggestions.changed")} />}
    {lots.data?.items.length === 0 && <EmptyState title={t("stockTransfer.noLots")} />}
    {!!lots.data?.items.length && <Select label={t("stock.lotCode")} value={receipt ?? ""}
      options={[{ value: "", label: t("stockTransfer.chooseLot") }, ...lots.data.items.map(row => ({
        value: row.receipt, label: `${row.lot_code || t("stock.receiptReference", { id: row.receipt })} · ${stockAmount(row.quantity, language)} ${t(`stock.unit.${material.unit}`)}`,
      }))]} onChange={event => { setSuggestionRevision(undefined); setReceipt(Number(event.target.value) || undefined); setQuantity(""); }} />}
    {lots.data && <div className="flex flex-wrap items-center justify-between gap-2">
      <Button variant="ghost" onClick={() => { updateLots(cursors); void lots.refetch(); }}>{t("stockTransfer.refreshLots")}</Button>
      <CursorButtons cursors={cursors} next={lots.data.next}
        previousPage={() => updateLots(cursors.slice(0, -1))} nextPage={cursor => updateLots([...cursors, cursor])} />
    </div>}
    {lot?.expires_on && <p className="text-sm text-platforma-subtle">{t("stock.expiresOn")} · {formatDate(lot.expires_on, "UTC", language)}</p>}
    <Input label={t("stockTransfer.quantity")} type="number" min={quantityStep(material.unit)} step={quantityStep(material.unit)}
      max={lot?.quantity} required disabled={!lot} value={quantity} onChange={event => setQuantity(event.target.value)} />
    <Textarea label={t("stockTransfer.reason")} maxLength={250} required value={reason} onChange={event => setReason(event.target.value)} />
  </FormShell>;
}
