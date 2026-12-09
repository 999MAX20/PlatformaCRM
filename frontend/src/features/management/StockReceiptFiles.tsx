import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { saveReportFile } from "../../api/analyticsExports";
import { fileAttachmentsApi } from "../../api/fileAttachments";
import { AttachmentScanStatus } from "../../components/crm/AttachmentScanStatus";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";
import type { FileAttachment, Id } from "../../types";

export function StockReceiptFiles({ business, receipt, canAdd, draftFile }: { business: Id; receipt: Id; canAdd: boolean; draftFile?: File }) {
  const { t } = useI18n();
  const panelId = useId();
  const [open, setOpen] = useState(Boolean(draftFile));
  const [file, setFile] = useState(draftFile);
  const [inputVersion, setInputVersion] = useState(0);
  const [page, setPage] = useState(1);
  const queryClient = useQueryClient();
  const key = ["file-attachments", "stock_receipt", business, receipt];
  const query = useQuery({
    queryKey: [...key, page],
    queryFn: ({ signal }) => fileAttachmentsApi.listPage({ business, entity_type: "stock_receipt", entity_id: receipt, page }, signal),
    enabled: open,
    refetchInterval: current => current.state.data?.results.some(item => !["infected", "clean"].includes(item.scan_status)) ? 10000 : false,
  });
  const upload = useMutation({
    mutationFn: (file: File) => fileAttachmentsApi.upload({ business, entityType: "stock_receipt", entityId: receipt, file }),
    onSuccess: async () => {
      setFile(undefined);
      setInputVersion(current => current + 1);
      setPage(1);
      await queryClient.invalidateQueries({ queryKey: key });
    },
  });
  const download = useMutation({
    mutationFn: async (item: FileAttachment) => saveReportFile(await fileAttachmentsApi.downloadBlob(item.id), item.original_name),
  });

  return <>
    {!draftFile && <Button type="button" variant="secondary" aria-expanded={open} aria-controls={panelId}
      onClick={() => setOpen(current => !current)}>{t("stock.receiptFiles.title", { id: receipt })}</Button>}
    <section id={panelId} aria-label={t("stock.receiptFiles.title", { id: receipt })} hidden={!open}
      className="mt-2 space-y-3 rounded-xl border border-platforma-border p-3">
      {open && (query.isPending ? <LoadingState /> : query.error ? <ErrorState error={query.error}
        onReadRetry={() => query.refetch()} retrying={query.isFetching} /> : <>
        {query.data.results.length ? <ul className="space-y-3">
          {query.data.results.map(item => <li key={item.id} className="min-w-0 flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 break-all">
              <p>{item.original_name}</p>
              <AttachmentScanStatus attachment={item} />
            </div>
            {item.download_url && <Button type="button" variant="secondary" disabled={download.isPending}
              onClick={() => download.mutate(item)}>{t("stock.receiptFiles.download")}</Button>}
          </li>)}
        </ul> : <p className="text-platforma-subtle">{t("stock.receiptFiles.empty")}</p>}
        {(query.data.previous || query.data.next) && <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" disabled={!query.data.previous}
            onClick={() => setPage(page - 1)}>{t("management.stock.previous")}</Button>
          <Button type="button" variant="secondary" disabled={!query.data.next}
            onClick={() => setPage(page + 1)}>{t("management.stock.next")}</Button>
        </div>}
        {download.error && <ErrorState error={download.error} />}
        {canAdd && <div className="space-y-2">
          <label htmlFor={`${panelId}-file`}>{t("stock.receiptFiles.file")}</label>
          <Input key={inputVersion} id={`${panelId}-file`} type="file" disabled={upload.isPending}
            onChange={event => { upload.reset(); setFile(event.currentTarget.files?.[0]); }} />
          {draftFile && file && <p className="break-all text-sm">{t("stock.receiptFiles.selected", { name: file.name })}</p>}
          <Button type="button" disabled={!file || upload.isPending}
            onClick={() => file && upload.mutate(file)}>{t("stock.receiptFiles.attach")}</Button>
          {upload.error && <ErrorState error={upload.error} />}
        </div>}
      </>)}
    </section>
  </>;
}
