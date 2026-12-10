import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { stockApi, type StockMaterial } from "../../api/stock";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { Modal } from "../../components/ui/Modal";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";
import { CursorButtons } from "./StockForms";

export function StockBarcodeReceiptDialog({ business, branch, onChoose, onClose }: {
  business: Id; branch: Id; onChoose: (material: StockMaterial) => void; onClose: () => void;
}) {
  const { t } = useI18n();
  const [code, setCode] = useState("");
  const [submitted, setSubmitted] = useState("");
  const [cursors, setCursors] = useState([0]);
  const cursor = cursors.at(-1) ?? 0;
  const query = useQuery({
    queryKey: ["stock", "receipt-barcode", business, branch, submitted, cursor],
    queryFn: ({ signal }) => stockApi.receiptByBarcode(business, branch, submitted, cursor, signal),
    enabled: Boolean(submitted), gcTime: 0, retry: false,
  });

  return <Modal open title={t("stock.barcodeReceipt.title")} onClose={onClose} size="sm" fitVisualViewport>
    <form className="space-y-3" onSubmit={event => {
      event.preventDefault();
      const barcode = code.trim();
      if (barcode === submitted && cursor === 0) {
        if (barcode) void query.refetch();
        return;
      }
      setSubmitted(barcode);
      setCursors([0]);
    }}>
      <p className="text-sm text-platforma-subtle">{t("stock.barcodeReceipt.help")}</p>
      <Input ref={input => { input?.setAttribute("autofocus", ""); }}
        autoComplete="off" label={t("stock.barcode")} maxLength={80} value={code}
        onChange={event => { setCode(event.target.value); setSubmitted(""); }} />
      <Button type="submit" disabled={!code.trim() || query.isFetching}>{t("stock.barcodeReceipt.find")}</Button>
    </form>
    {submitted && <div className="mt-4 space-y-3">
      {query.isFetching && <LoadingState />}
      {query.isError && <ErrorState error={query.error} onReadRetry={() => query.refetch()} />}
      {query.isSuccess && !query.isFetching && (query.data.items.length ? <>
        {(query.data.items.length > 1 || cursor > 0 || query.data.next !== null) && <p role="status" className="text-sm">
          {t("stock.barcodeReceipt.multiple")}
        </p>}
        <ul className="space-y-2">
          {query.data.items.map(material => <li key={material.id}>
            <Button type="button" variant="secondary" className="h-auto min-h-11 w-full justify-start text-start whitespace-normal"
              onClick={() => onChoose(material)}>
              {material.name} · {material.sku || t("stock.barcodeReceipt.materialReference", { id: material.id })}
            </Button>
          </li>)}
        </ul>
        <CursorButtons cursors={cursors} next={query.data.next}
          previousPage={() => setCursors(current => current.slice(0, -1))}
          nextPage={value => setCursors(current => [...current, value])} />
      </> : <p role="status" className="text-sm text-platforma-subtle">{t("stock.barcodeReceipt.unknown")}</p>)}
    </div>}
  </Modal>;
}
