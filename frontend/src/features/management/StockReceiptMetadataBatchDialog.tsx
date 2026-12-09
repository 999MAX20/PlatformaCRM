import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { stockApi, type StockReceiptBatchField, type StockReceiptBatchInput } from "../../api/stock";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { Modal } from "../../components/ui/Modal";
import { ErrorState } from "../../components/ui/StateViews";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { Textarea } from "../../components/ui/Textarea";
import { formatDate } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";
import { stockAmount, useStockKey } from "./StockForms";

export function StockReceiptMetadataBatchDialog({ business, branch, field, receipts, onClose, onSaved }: {
  business: Id;
  branch: Id;
  field: StockReceiptBatchField;
  receipts: { id: Id; material: string }[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t, language } = useI18n();
  const [value, setValue] = useState("");
  const [lotCodes, setLotCodes] = useState<Record<Id, string>>({});
  const [reason, setReason] = useState("");
  const key = useStockKey();
  const expiry = field === "expires_on";
  const lotNumbers = field === "lot_code";
  const labels = lotNumbers ? "stock.lotBatch" : expiry ? "stock.expiryBatch" : "stock.supplierBatch";
  const check = useMutation({ mutationFn: (data: StockReceiptBatchInput) => stockApi.previewReceiptMetadata(business, branch, data) });
  const save = useMutation({
    mutationFn: (data: StockReceiptBatchInput & { confirmation: string }) =>
      stockApi.confirmReceiptMetadata(business, branch, data, key(data)),
    onSuccess: onSaved,
  });
  const pending = check.isPending || save.isPending;
  const input: StockReceiptBatchInput = lotNumbers
    ? { field, lot_codes: receipts.map(({ id }) => ({ receipt: id, lot_code: lotCodes[id]?.trim() ?? "" })), reason: reason.trim() }
    : { field, receipts: receipts.map(({ id }) => id), value: value.trim(), reason: reason.trim() };
  const ready = Boolean(input.reason && (input.field === "lot_code"
    ? input.lot_codes.every(row => row.lot_code)
    : input.value));
  const confirmation = check.data?.confirmation;
  const resetPreview = () => { check.reset(); save.reset(); };

  return <Modal open title={t(`${labels}.action`)}
    onClose={() => { if (!save.isPending) onClose(); }}>
    <div className="space-y-3">
      <p className="text-sm text-platforma-subtle">{t("stock.supplierBatch.selected", { count: receipts.length })}</p>
      {lotNumbers ? receipts.map(({ id, material }) => <Input key={id}
        label={t("stock.lotBatch.numberFor", { material, id })} value={lotCodes[id] ?? ""} maxLength={80}
        required disabled={pending} onChange={event => {
          const code = event.target.value;
          setLotCodes(current => ({ ...current, [id]: code }));
          resetPreview();
        }} />) : <Input label={t(expiry ? "stock.expiresOn" : "stock.receiptSupplier")} type={expiry ? "date" : "text"}
        value={value} maxLength={80} required disabled={pending}
        onChange={event => { setValue(event.target.value); resetPreview(); }} />}
      <Textarea label={t(lotNumbers ? "stock.lotClarification.reason"
        : expiry ? "stock.expiryClarification.reason" : "stock.supplierClarification.reason")}
        value={reason} maxLength={250} required disabled={pending}
        onChange={event => { setReason(event.target.value); resetPreview(); }} />
      {check.error && <ErrorState inFlow error={check.error} />}
      {save.error && <ErrorState inFlow error={save.error} onReadRetry={() => { save.reset(); check.mutate(input); }} />}
      {check.data && <>
        <h3 className="font-semibold">{t("stock.supplierBatch.preview")}</h3>
        <ul aria-label={t("stock.supplierBatch.preview")} className="divide-y divide-platforma-border">
          {check.data.items.map(row => <li key={row.receipt} className="min-w-0 space-y-1 py-2 text-sm">
            <p className="break-words font-medium">{row.material}</p>
            <p className="break-words text-platforma-subtle">
              {[row.sku, row.lot_code, t("stock.receiptReference", { id: row.receipt })].filter(Boolean).join(" · ")}
              {" · "}{stockAmount(row.remaining, language)} {t(`stock.unit.${row.unit}`)}
            </p>
            <p className="break-words">
              {lotNumbers ? row.lot_code ?? lotCodes[row.receipt]
                : expiry ? formatDate(row.expires_on ?? value, "UTC", language) : row.supplier_name ?? value}
            </p>
            {(lotNumbers ? row.lot_code : expiry ? row.expires_on : row.supplier_name) &&
              <p className="text-platforma-subtle">{t(`${labels}.alreadyKnown`)}</p>}
            {row.used && <p className="text-platforma-subtle">{t("stock.expiryBatch.used")}</p>}
          </li>)}
        </ul>
        {!confirmation && <StatusNotice tone="warning" title={t(`${labels}.review`)} />}
      </>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="secondary" disabled={save.isPending} onClick={onClose}>{t("common.cancel")}</Button>
        <Button variant="secondary" disabled={pending || !ready} isLoading={check.isPending}
          onClick={() => { save.reset(); check.mutate(input); }}>{t("stock.supplierBatch.check")}</Button>
        {confirmation && <Button disabled={pending || Boolean(save.error)} isLoading={save.isPending}
          onClick={() => save.mutate({ ...input, confirmation })}>{t(`${labels}.save`)}</Button>}
      </div>
    </div>
  </Modal>;
}
