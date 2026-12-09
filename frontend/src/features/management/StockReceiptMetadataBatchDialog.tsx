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
  receipts: Id[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t, language } = useI18n();
  const [value, setValue] = useState("");
  const [reason, setReason] = useState("");
  const key = useStockKey();
  const expiry = field === "expires_on";
  const check = useMutation({ mutationFn: (data: StockReceiptBatchInput) => stockApi.previewReceiptMetadata(business, branch, data) });
  const save = useMutation({
    mutationFn: (data: StockReceiptBatchInput & { confirmation: string }) =>
      stockApi.confirmReceiptMetadata(business, branch, data, key(data)),
    onSuccess: onSaved,
  });
  const pending = check.isPending || save.isPending;
  const input = { receipts, field, value: value.trim(), reason: reason.trim() };
  const confirmation = check.data?.confirmation;
  const resetPreview = () => { check.reset(); save.reset(); };

  return <Modal open title={t(expiry ? "stock.expiryBatch.action" : "stock.supplierBatch.action")}
    onClose={() => { if (!save.isPending) onClose(); }}>
    <div className="space-y-3">
      <p className="text-sm text-platforma-subtle">{t("stock.supplierBatch.selected", { count: receipts.length })}</p>
      <Input label={t(expiry ? "stock.expiresOn" : "stock.receiptSupplier")} type={expiry ? "date" : "text"}
        value={value} maxLength={80} required disabled={pending}
        onChange={event => { setValue(event.target.value); resetPreview(); }} />
      <Textarea label={t(expiry ? "stock.expiryClarification.reason" : "stock.supplierClarification.reason")}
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
              {expiry ? formatDate(row.expires_on ?? input.value, "UTC", language) : row.supplier_name ?? input.value}
            </p>
            {row.supplier_name && <p className="text-platforma-subtle">{t("stock.supplierBatch.alreadyKnown")}</p>}
            {row.expires_on && <p className="text-platforma-subtle">{t("stock.expiryBatch.alreadyKnown")}</p>}
            {row.used && <p className="text-platforma-subtle">{t("stock.expiryBatch.used")}</p>}
          </li>)}
        </ul>
        {!confirmation && <StatusNotice tone="warning" title={t(expiry ? "stock.expiryBatch.review" : "stock.supplierBatch.review")} />}
      </>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="secondary" disabled={save.isPending} onClick={onClose}>{t("common.cancel")}</Button>
        <Button variant="secondary" disabled={pending || !input.value || !input.reason} isLoading={check.isPending}
          onClick={() => { save.reset(); check.mutate(input); }}>{t("stock.supplierBatch.check")}</Button>
        {confirmation && <Button disabled={pending || Boolean(save.error)} isLoading={save.isPending}
          onClick={() => save.mutate({ ...input, confirmation })}>{t(expiry ? "stock.expiryBatch.save" : "stock.supplierBatch.save")}</Button>}
      </div>
    </div>
  </Modal>;
}
