import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { QRCodeCanvas } from "qrcode.react";
import { useRef } from "react";
import { Link } from "react-router";
import { saveReportFile } from "../../api/analyticsExports";
import { stockApi, stockMaterialLabelPath, type StockMaterial } from "../../api/stock";
import { Button } from "../../components/ui/Button";
import { Modal } from "../../components/ui/Modal";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";

export function StockMaterialLabelDialog({ business, branch, material, canIssue, onClose }: {
  business: Id; branch: Id; material: StockMaterial; canIssue: boolean; onClose: () => void;
}) {
  const { t } = useI18n();
  const canvas = useRef<HTMLCanvasElement>(null);
  const scope = { business, branch, material: material.id };
  const key = ["stock", "material-label", business, branch, material.id];
  const client = useQueryClient();
  const label = useQuery({ queryKey: key, queryFn: ({ signal }) => stockApi.materialLabel(scope, signal), gcTime: 0, retry: false });
  const issue = useMutation({ mutationFn: () => stockApi.issueMaterialLabel(scope),
    onSuccess: result => client.setQueryData(key, result) });
  const path = label.data?.code ? stockMaterialLabelPath(label.data.code) : undefined;
  const download = useMutation({ mutationFn: async () => {
    const current = await stockApi.materialLabel(scope);
    const image = canvas.current;
    if (!current.code || current.code !== label.data?.code || !image) return;
    const png = await new Promise<Blob | null>(resolve => image.toBlob(resolve, "image/png"));
    if (!png) throw new Error(t("stock.label.downloadError"));
    saveReportFile(png, "platforma-stock-label.png");
  } });

  return <Modal open onClose={onClose} size="sm" title={t("stock.label.title")}>
    <div className="space-y-3">
      <p className="break-words font-semibold">{material.name}</p>
      {label.isPending ? <LoadingState /> : label.error ? <ErrorState inFlow error={label.error}
        onReadRetry={() => label.refetch()} retrying={label.isFetching} /> : path ? <>
        <QRCodeCanvas ref={canvas} value={new URL(path, window.location.origin).href} size={224} marginSize={4}
          level="M" role="img" aria-label={t("stock.label.title")} className="mx-auto h-auto max-w-full rounded-control" />
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" onClick={() => download.mutate()} isLoading={download.isPending}>{t("stock.label.download")}</Button>
          <Link to={`${path}&branch=${branch}`} onClick={onClose} className="rounded-sm text-sm font-semibold underline underline-offset-4">
            {t("stock.label.open")}
          </Link>
        </div>
        {download.error && <ErrorState error={download.error} inFlow />}
      </> : <>
        <p className="text-sm text-platforma-subtle">{t("stock.label.empty")}</p>
        {canIssue && <Button type="button" onClick={() => issue.mutate()} isLoading={issue.isPending}>{t("stock.label.issue")}</Button>}
        {issue.error && <ErrorState error={issue.error} inFlow />}
      </>}
    </div>
  </Modal>;
}
