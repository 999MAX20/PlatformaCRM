import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { stockApi, type StockSupplierBatchInput } from "../../api/stock";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { Modal } from "../../components/ui/Modal";
import { ErrorState } from "../../components/ui/StateViews";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { Textarea } from "../../components/ui/Textarea";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";
import { stockAmount, useStockKey } from "./StockForms";

export function StockSupplierBatchDialog({ business, branch, receipts, onClose, onSaved }: {
  business: Id;
  branch: Id;
  receipts: Id[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t, language } = useI18n();
  const [supplier, setSupplier] = useState("");
  const [reason, setReason] = useState("");
  const key = useStockKey();
  const check = useMutation({ mutationFn: (data: StockSupplierBatchInput) => stockApi.previewSuppliers(business, branch, data) });
  const save = useMutation({
    mutationFn: (data: StockSupplierBatchInput & { confirmation: string }) =>
      stockApi.confirmSuppliers(business, branch, data, key(data)),
    onSuccess: onSaved,
  });
  const pending = check.isPending || save.isPending;
  const input = { receipts, supplier_name: supplier.trim(), reason: reason.trim() };
  const confirmation = check.data?.confirmation;
  const resetPreview = () => { check.reset(); save.reset(); };

  return <Modal open title={t("stock.supplierBatch.action")} onClose={() => { if (!save.isPending) onClose(); }}>
    <div className="space-y-3">
      <p className="text-sm text-platforma-subtle">{t("stock.supplierBatch.selected", { count: receipts.length })}</p>
      <Input label={t("stock.receiptSupplier")} value={supplier} maxLength={80} required disabled={pending}
        onChange={event => { setSupplier(event.target.value); resetPreview(); }} />
      <Textarea label={t("stock.supplierClarification.reason")} value={reason} maxLength={250} required disabled={pending}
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
            <p className="break-words">{row.supplier_name ?? check.data.supplier_name}</p>
            {row.supplier_name && <p className="text-platforma-subtle">{t("stock.supplierBatch.alreadyKnown")}</p>}
          </li>)}
        </ul>
        {!confirmation && <StatusNotice tone="warning" title={t("stock.supplierBatch.review")} />}
      </>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="secondary" disabled={save.isPending} onClick={onClose}>{t("common.cancel")}</Button>
        <Button variant="secondary" disabled={pending || !input.supplier_name || !input.reason} isLoading={check.isPending}
          onClick={() => { save.reset(); check.mutate(input); }}>{t("stock.supplierBatch.check")}</Button>
        {confirmation && <Button disabled={pending || Boolean(save.error)} isLoading={save.isPending}
          onClick={() => save.mutate({ ...input, confirmation })}>{t("stock.supplierBatch.save")}</Button>}
      </div>
    </div>
  </Modal>;
}
