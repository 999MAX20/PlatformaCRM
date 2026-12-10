import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { stockApi, type StockContext, type StockMaterial } from "../../api/stock";
import { Button } from "../../components/ui/Button";
import { Modal } from "../../components/ui/Modal";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { useI18n } from "../../lib/i18n";
import { tokenStorage } from "../../lib/storage";
import type { Id } from "../../types";
import { CursorButtons, useStockOnline } from "./StockForms";

const pageSize = 50;

export function StockReceiptDraftQueueDialog({ business, branch, session, materialIds, onResume, onClose }: {
  business: Id; branch: Id; session: string; materialIds: Id[];
  onResume: (material: StockMaterial, context?: StockContext) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const client = useQueryClient();
  const online = useStockOnline();
  const [cursors, setCursors] = useState([0]);
  const start = cursors.at(-1) ?? 0;
  const ids = materialIds.slice(start, start + pageSize);
  const catalog = useQuery({
    queryKey: ["stock", "receipt-draft-catalog", business, branch, session, ids],
    queryFn: ({ signal }) => stockApi.receiptDraftCatalog(business, branch, ids, signal),
    enabled: online && ids.length > 0,
    gcTime: 0,
    retry: false,
  });
  const open = useMutation({
    networkMode: "always",
    mutationFn: async (material: StockMaterial) => {
      if (!navigator.onLine) return { material };
      const generation = tokenStorage.getGeneration();
      const [context, exact] = await Promise.all([
        stockApi.context(business), stockApi.receiptDraftCatalog(business, branch, [material.id]),
      ]);
      if (generation !== tokenStorage.getGeneration() || !context.can_manage || context.external_authority ||
          !context.branches.some(item => item.id === branch) || !exact.items[0]) return null;
      return { context, material: exact.items[0] };
    },
  });
  const cached = online ? [] : client.getQueriesData<{ items: StockMaterial[] }>({
    queryKey: ["stock", "catalog", business, branch],
  }).flatMap(([, data]) => data?.items ?? []);
  const byId = new Map([...cached, ...(catalog.data?.items ?? [])].map(item => [item.id, item]));
  const error = open.error ?? catalog.error;
  function retryCatalog() {
    open.reset();
    return catalog.refetch();
  }

  return <Modal open title={t("stock.receiptQueueTitle")} onClose={onClose} fitVisualViewport>
    {!materialIds.length ? <p className="text-sm text-platforma-subtle">{t("stock.receiptQueueEmpty")}</p> :
      error ? <ErrorState inFlow error={error} onReadRetry={online ? retryCatalog : undefined} retrying={catalog.isFetching} /> :
      open.data === null || catalog.data?.state === "erp_authoritative" ?
        <StatusNotice tone="warning" title={t("stock.receiptQueueRestricted")} /> :
      online && catalog.isPending ? <LoadingState /> :
      <div className="min-w-0 space-y-3">
        {!online && <StatusNotice tone="info" title={t("stock.receiptQueueOffline")} />}
        <ul className="divide-y divide-platforma-border">
          {ids.map(id => {
            const material = byId.get(id);
            return <li key={id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2">
              <div className="min-w-0">
                <p className="break-words text-sm font-medium">{material?.name ?? t("stock.receiptQueueMaterial", { id })}</p>
                {material && <p className="break-all text-xs text-platforma-subtle">{material.sku || `#${id}`}</p>}
              </div>
              {material ? <Button type="button" variant="secondary"
                aria-label={t("stock.receiptQueueOpenName", { name: `${material.name} · ${material.sku || `#${id}`}` })}
                isLoading={open.isPending && open.variables?.id === id}
                disabled={open.isPending} onClick={() => open.mutate(material, { onSuccess: result => {
                  if (result) onResume(result.material, result.context);
                } })}>{t("stock.receiptQueueOpen")}</Button> :
                <p className="text-sm text-platforma-subtle">{t("stock.receiptQueueRestricted")}</p>}
            </li>;
          })}
        </ul>
        <CursorButtons cursors={cursors} next={start + pageSize < materialIds.length ? start + pageSize : null}
          previousPage={() => setCursors(current => current.slice(0, -1))}
          nextPage={next => setCursors(current => [...current, next])} />
      </div>}
  </Modal>;
}
