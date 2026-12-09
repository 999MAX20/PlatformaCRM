import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { saveReportFile } from "../../api/analyticsExports";
import { fileAttachmentsApi, type StockMaterialReceiptFile } from "../../api/fileAttachments";
import { stockMovementHref, type StockMaterial } from "../../api/stock";
import { AttachmentScanStatus } from "../../components/crm/AttachmentScanStatus";
import { Button } from "../../components/ui/Button";
import { Modal } from "../../components/ui/Modal";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { formatDateTime } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";

export function StockMaterialReceiptDocuments({ business, branch, branchName, material, timezone, onClose }: {
  business: Id; branch: Id; branchName?: string; material: StockMaterial; timezone?: string; onClose: () => void;
}) {
  const { t, language } = useI18n();
  const [page, setPage] = useState(1);
  const query = useQuery({
    queryKey: ["file-attachments", "stock-material-receipts", business, branch, material.id, page],
    queryFn: ({ signal }) => fileAttachmentsApi.stockMaterialReceipts({ business, branch, material: material.id }, page, signal),
    retry: false,
    gcTime: 0,
    refetchInterval: current => current.state.data?.results.some(file => file.scan_status === "pending" || file.scan_status === "scanning") ? 10000 : false,
  });
  const download = useMutation({
    mutationFn: async (file: StockMaterialReceiptFile) => saveReportFile(await fileAttachmentsApi.downloadBlob(file.id), file.original_name),
  });

  return <Modal open title={t("stock.materialDocuments.title")} onClose={onClose} size="md">
    <p className="mb-3 break-words font-medium">{[material.name, branchName].filter(Boolean).join(" · ")}</p>
    {query.isPending ? <LoadingState /> : query.error ? <ErrorState inFlow error={query.error}
      onReadRetry={() => query.refetch()} retrying={query.isFetching} /> : <>
      {query.data.results.length ? <ul className="divide-y divide-platforma-border">
        {query.data.results.map(file => <li key={file.id} className="flex min-w-0 flex-wrap items-start justify-between gap-2 py-3">
          <div className="min-w-0 break-words text-sm">
            <p className="font-semibold">{file.original_name}</p>
            <div className="flex flex-wrap gap-x-2 text-platforma-subtle">
              <Link className="platforma-focus-ring inline-flex min-h-11 items-center underline underline-offset-4" onClick={onClose}
                to={stockMovementHref(branch, material.id, file.entity_id, null)}>
                {t("stock.receiptReference", { id: file.entity_id })}
              </Link>
              <time className="my-auto" dateTime={file.created_at}>{formatDateTime(file.created_at, timezone, true, language)}</time>
            </div>
            <AttachmentScanStatus attachment={file} />
          </div>
          {file.download_url && <Button type="button" variant="secondary" disabled={download.isPending}
            onClick={() => download.mutate(file)}>{t("stock.receiptFiles.download")}</Button>}
        </li>)}
      </ul> : <p className="py-4 text-sm text-platforma-subtle">{t("stock.materialDocuments.empty")}</p>}
      {(query.data.previous || query.data.next) && <div className="mt-3 flex flex-wrap justify-end gap-2">
        <Button type="button" variant="secondary" disabled={!query.data.previous}
          onClick={() => setPage(current => current - 1)}>{t("management.stock.previous")}</Button>
        <Button type="button" variant="secondary" disabled={!query.data.next}
          onClick={() => setPage(current => current + 1)}>{t("management.stock.next")}</Button>
      </div>}
    </>}
    {download.error && <ErrorState inFlow error={download.error} />}
  </Modal>;
}
