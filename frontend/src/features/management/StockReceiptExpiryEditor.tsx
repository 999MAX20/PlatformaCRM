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
