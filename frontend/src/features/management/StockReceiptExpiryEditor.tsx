import { useState } from "react";

import { stockApi, type StockCountScope } from "../../api/stock";
import { Input } from "../../components/ui/Input";
import { Textarea } from "../../components/ui/Textarea";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";
import { FormShell } from "./FormShell";
import { useStockError, useStockKey } from "./StockForms";

export function StockReceiptExpiryEditor({ scope, receipt, onClose }: {
  scope: StockCountScope; receipt: Id; onClose: () => void;
}) {
  const { t } = useI18n();
  const [date, setDate] = useState("");
  const [reason, setReason] = useState("");
  const key = useStockKey();
  const errorMessage = useStockError();
  return <FormShell title={t("stock.expiryClarification.action")} onClose={onClose}
    queryKeys={["stock"]} errorMessage={errorMessage} fitVisualViewport
    canSubmit={Boolean(date && reason.trim())}
    save={() => {
      const data = { receipt, expires_on: date, reason: reason.trim() };
      return stockApi.clarifyExpiry(scope, data, key(data));
    }}>
    <p className="text-sm text-platforma-subtle">{t("stock.receiptReference", { id: receipt })}</p>
    <Input type="date" label={t("stock.expiresOn")} required value={date} onChange={event => setDate(event.target.value)} />
    <Textarea label={t("stock.expiryClarification.reason")} value={reason} required maxLength={250}
      onChange={event => setReason(event.target.value)} />
  </FormShell>;
}

export function StockReceiptMetadataEditor({ scope, receipt, kind, onClose }: {
  scope: StockCountScope; receipt: Id; kind: "lotCode" | "supplier"; onClose: () => void;
}) {
  const { t } = useI18n();
  const [value, setValue] = useState("");
  const [reason, setReason] = useState("");
  const key = useStockKey();
  const errorMessage = useStockError();
  const isSupplier = kind === "supplier";
  return <FormShell title={t(isSupplier ? "stock.supplierClarification.action" : "stock.lotClarification.action")} onClose={onClose}
    queryKeys={["stock"]} errorMessage={errorMessage} fitVisualViewport
    canSubmit={Boolean(value.trim() && reason.trim())}
    save={() => {
      const source = { receipt, reason: reason.trim() };
      if (isSupplier) {
        const data = { ...source, supplier_name: value.trim() };
        return stockApi.clarifySupplier(scope, data, key(data));
      }
      const data = { ...source, lot_code: value.trim() };
      return stockApi.clarifyLotCode(scope, data, key(data));
    }}>
    <p className="text-sm text-platforma-subtle">{t("stock.receiptReference", { id: receipt })}</p>
    <Input label={t(isSupplier ? "stock.receiptSupplier" : "stock.lotCode")} required value={value} maxLength={80}
      onChange={event => setValue(event.target.value)} />
    <Textarea label={t(isSupplier ? "stock.supplierClarification.reason" : "stock.lotClarification.reason")}
      value={reason} required maxLength={250}
      onChange={event => setReason(event.target.value)} />
  </FormShell>;
}

export function StockReceiptOpeningEditor({ scope, receipt, onClose }: {
  scope: StockCountScope; receipt: Id; onClose: () => void;
}) {
  const { t } = useI18n();
  const [openedOn, setOpenedOn] = useState("");
  const [usableThrough, setUsableThrough] = useState("");
  const [source, setSource] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const key = useStockKey();
  const errorMessage = useStockError();
  return <FormShell title={t("stock.receiptOpening.action")} onClose={onClose}
    queryKeys={["stock"]} errorMessage={errorMessage} fitVisualViewport
    canSubmit={Boolean(openedOn && usableThrough && source.trim() && confirmed && openedOn <= usableThrough)}
    save={() => {
      const data = { receipt, opened_on: openedOn, usable_through: usableThrough, source: source.trim(), whole_receipt_confirmed: confirmed };
      return stockApi.recordReceiptOpening(scope, data, key(data));
    }}>
    <p className="text-sm text-platforma-subtle">{t("stock.receiptReference", { id: receipt })}</p>
    <p className="text-sm text-platforma-subtle">{t("stock.receiptOpening.help")}</p>
    <Input type="date" label={t("stock.receiptOpening.openedOn")} required value={openedOn} onChange={event => setOpenedOn(event.target.value)} />
    <Input type="date" label={t("stock.receiptOpening.usableThrough")} min={openedOn || undefined}
      required value={usableThrough} onChange={event => setUsableThrough(event.target.value)} />
    <Input label={t("stock.receiptOpening.source")} required maxLength={180} value={source}
      onChange={event => setSource(event.target.value)} />
    <label className="flex min-h-11 items-center gap-2 text-sm">
      <input type="checkbox" className="size-4 shrink-0 accent-brand-600" checked={confirmed}
        onChange={event => setConfirmed(event.target.checked)} />
      {t("stock.receiptOpening.confirmed")}
    </label>
  </FormShell>;
}
