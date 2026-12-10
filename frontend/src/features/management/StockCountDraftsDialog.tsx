import { useMutation, useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";

import { saveCsv } from "../../api/analyticsExports";
import { normalizeAppError } from "../../api/appError";
import { stockCountApi, type StockCountDiscrepancy, type StockCountDraft, type StockCountScope, type StockMaterial } from "../../api/stock";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { Modal } from "../../components/ui/Modal";
import { Select } from "../../components/ui/Select";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/StateViews";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { Textarea } from "../../components/ui/Textarea";
import { formatDateTime } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";
import { FormShell } from "./FormShell";
import { CursorButtons, quantityStep, stockAmount, useStockError, useStockKey } from "./StockForms";

type Editor = "snapshot" | { draft: Id; revision: number };
type CountMaterial = Pick<StockMaterial, "id" | "name" | "unit">;

export function StockCountReviewDialog({ business, branch, branchName, timezone, onOpen, onClose }: {
  business: Id; branch: Id; branchName?: string; timezone?: string;
  onOpen: (row: StockCountDiscrepancy) => void; onClose: () => void;
}) {
  const { t, language } = useI18n();
  const [pages, setPages] = useState([0]);
  const query = useQuery({
    queryKey: ["stock-count-review", business, branch, pages.at(-1)],
    queryFn: ({ signal }) => stockCountApi.review(business, branch, pages.at(-1) || undefined, signal),
    retry: false, gcTime: 0,
  });
  const data = query.data;
  return <Modal open title={t("stockCount.review.title")} onClose={onClose}>
    {branchName && <p className="mb-3 text-sm text-platforma-subtle">{branchName}</p>}
    {query.isPending && <LoadingState />}
    {query.isError && <ErrorState inFlow error={query.error} onReadRetry={() => query.refetch()} />}
    {query.isSuccess && data?.state === "setup_required" && <StatusNotice tone="info" title={t("stockCount.setup")} />}
    {query.isSuccess && data?.state === "ready" && <>
      {data.items.length ? <ul className="divide-y divide-platforma-border">
        {data.items.map(row => <li key={row.id} className="flex flex-wrap items-start justify-between gap-2 py-3">
          <div className="min-w-0 break-words text-sm">
            <p className="font-semibold">{row.material.name}</p>
            <p className="text-platforma-subtle">
              {row.lot_code || t("stock.receiptReference", { id: row.receipt })} · {formatDateTime(row.observed_at, timezone, true, language)}
            </p>
            <p>{t("stockCount.difference")} · {Number(row.difference) > 0 ? "+" : ""}
              {stockAmount(row.difference, language)} {t(`stock.unit.${row.material.unit}`)}</p>
            {row.movement_changed && <p className="text-platforma-subtle">{t("stockCount.review.changed")}</p>}
          </div>
          <Button type="button" variant="secondary" onClick={() => onOpen(row)}>{t("stockCount.open", { id: row.id })}</Button>
        </li>)}
      </ul> : <EmptyState title={t("stockCount.review.empty")} />}
      <CursorButtons cursors={pages} next={data.next}
        previousPage={() => setPages(current => current.slice(0, -1))}
        nextPage={value => setPages(current => [...current, value])} />
    </>}
  </Modal>;
}

export function StockCountDraftsDialog({ business, branch, material, timezone, initialDraft, onClose }: {
  business: Id; branch: Id; material: CountMaterial; timezone?: string; initialDraft?: Id; onClose: () => void;
}) {
  const { t, language } = useI18n();
  const scope = { business, branch, material: material.id };
  const [selected, setSelected] = useState<Id | undefined>(initialDraft);
  const [editor, setEditor] = useState<Editor>();
  const [listPages, setListPages] = useState([0]);
  const [recordPages, setRecordPages] = useState([0]);
  const list = useQuery({
    queryKey: ["stock-count-drafts", scope, listPages.at(-1)],
    queryFn: ({ signal }) => stockCountApi.list(scope, listPages.at(-1) || undefined, signal),
    retry: false, gcTime: 0,
  });
  const detail = useQuery({
    queryKey: ["stock-count-detail", scope, selected, recordPages.at(-1)],
    queryFn: ({ signal }) => stockCountApi.detail(scope, selected!, recordPages.at(-1) || undefined, signal),
    enabled: selected !== undefined && list.data?.state === "ready" && list.isSuccess,
    retry: false, gcTime: 0,
  });
  const download = useMutation({
    mutationFn: async (draft: StockCountDraft) => saveCsv(
      await stockCountApi.export(scope, draft.id, draft.export_revision, recordPages.at(-1) || undefined),
      "stock-count-draft.csv",
    ),
  });
  const visible = detail.isSuccess ? detail.data : undefined;
  const open = (draft?: Id) => {
    setSelected(draft);
    setRecordPages([0]);
    download.reset();
  };
  if (editor === "snapshot") return <CaptureSnapshot scope={scope} material={material}
    onClose={() => setEditor(undefined)} onSave={draft => { setListPages([0]); open(draft); setEditor(undefined); }} />;
  if (editor) return <RecordObservation scope={scope} material={material} editor={editor}
    onClose={() => setEditor(undefined)} />;
  return <Modal open title={`${t("stockCount.title")} · ${material.name}`} onClose={onClose} size="lg">
    <div className="min-w-0 space-y-4">
      {list.isPending && <LoadingState />}
      {list.isError && <ErrorState error={list.error} onReadRetry={() => list.refetch()} />}
      {list.isSuccess && list.data.state === "setup_required" &&
        <StatusNotice tone="info" title={t("stockCount.setup")} />}
      {list.isSuccess && list.data.state === "ready" && <>
        {selected === undefined ? <>
          {list.data.can_manage && <Button onClick={() => setEditor("snapshot")}>{t("stockCount.capture")}</Button>}
          {!list.data.items.length ? <EmptyState title={t("stockCount.empty")} /> :
            <ul className="divide-y divide-platforma-border">{list.data.items.map(item => <li key={item.id}
              className="flex flex-wrap items-center justify-between gap-2 py-2">
              <div className="min-w-0 break-words">
                <p className="font-medium">{item.lot_code || t("stock.receiptReference", { id: item.receipt })}</p>
                <p className="text-sm text-platforma-subtle">{formatDateTime(item.created_at, timezone, true, language)}</p>
              </div>
              <Button variant="secondary" onClick={() => open(item.id)}>{t("stockCount.open", { id: item.id })}</Button>
            </li>)}</ul>}
          <CursorButtons cursors={listPages} next={list.data.next} previousPage={() => setListPages(listPages.slice(0, -1))}
            nextPage={value => setListPages([...listPages, value])} />
        </> : <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button variant="secondary" onClick={() => open()}>{t("stockCount.all")}</Button>
            <Button variant="secondary" isLoading={detail.isFetching} onClick={() => { download.reset(); void detail.refetch(); }}>
              {t("stockCount.refresh")}
            </Button>
          </div>
          {detail.isPending && <LoadingState />}
          {detail.isError && <ErrorState error={detail.error} onReadRetry={() => detail.refetch()} />}
          {visible && <CountEvidence draft={visible} material={material} timezone={timezone}
            observationAction={list.data.can_manage ? () => setEditor({ draft: visible.id, revision: visible.revision }) : undefined}
            onExport={() => download.mutate(visible)} exporting={download.isPending} />}
          {download.error && (normalizeAppError(download.error).status === 409 ?
            <StatusNotice tone="warning" title={t("stockCount.exportChanged")} /> : <ErrorState error={download.error} />)}
          {visible && <CursorButtons cursors={recordPages} next={visible.next}
            previousPage={() => { download.reset(); setRecordPages(recordPages.slice(0, -1)); }}
            nextPage={value => { download.reset(); setRecordPages([...recordPages, value]); }} />}
        </>}
      </>}
    </div>
  </Modal>;
}

function CountEvidence({ draft, material, timezone, observationAction, onExport, exporting }: {
  draft: StockCountDraft; material: CountMaterial; timezone?: string;
  observationAction?: () => void; onExport: () => void; exporting: boolean;
}) {
  const { t, language } = useI18n();
  const amount = (value: string | null) => value === null ? t("stock.detailUnknown") :
    `${stockAmount(value, language)} ${t(`stock.unit.${material.unit}`)}`;
  const actor = (value: string) => value || t("stockCount.unknownAuthor");
  return <section className="min-w-0 space-y-3">
    <h3 className="break-words font-semibold">{draft.lot_code || t("stock.receiptReference", { id: draft.receipt })}</h3>
    <p className="break-words text-sm text-platforma-subtle">
      {formatDateTime(draft.created_at, timezone, true, language)} · {actor(draft.created_by)}
    </p>
    {draft.movement_changed && <StatusNotice tone="warning"
      title={t(draft.lot_changed ? "stockCount.lotChanged" : "stockCount.movementChanged")} />}
    <dl className="grid gap-3 rounded-card bg-surface-muted p-3 sm:grid-cols-2">
      <div><dt className="text-sm text-platforma-subtle">{t("stockCount.snapshotQuantity")}</dt>
        <dd className="font-semibold tabular-nums">{amount(draft.snapshot_quantity)}</dd></div>
      <div><dt className="text-sm text-platforma-subtle">{t("stockCount.currentQuantity")}</dt>
        <dd className="font-semibold tabular-nums">{amount(draft.current_quantity)}</dd></div>
    </dl>
    <div className="flex flex-wrap gap-2">
      {observationAction && <Button onClick={observationAction}>{t("stockCount.record")}</Button>}
      <Button variant="secondary" isLoading={exporting} onClick={onExport}>{t("stockCount.csv")}</Button>
    </div>
    {!!draft.observations.length && <ul className="divide-y divide-platforma-border">
      {draft.observations.map(observation => <li key={observation.revision} className="min-w-0 space-y-1 break-words py-3">
        <p className="font-semibold">{t("stockCount.observation", { id: observation.revision })} · {amount(observation.quantity)}</p>
        <p className="text-sm">{t("stockCount.difference")} · {amount(observation.difference)}</p>
        <p className="text-sm text-platforma-subtle">
          {formatDateTime(observation.created_at, timezone, true, language)} · {actor(observation.created_by)}
        </p>
        {observation.note && <p className="text-sm">{observation.note}</p>}
      </li>)}
    </ul>}
  </section>;
}

function CaptureSnapshot({ scope, material, onClose, onSave }: {
  scope: StockCountScope; material: CountMaterial; onClose: () => void; onSave: (id: Id) => void;
}) {
  const { t } = useI18n();
  const [pages, setPages] = useState([0]);
  const [selected, setSelected] = useState<Id>();
  const savedId = useRef<Id | undefined>(undefined);
  const key = useStockKey();
  const query = useQuery({
    queryKey: ["stock", "count-snapshot-lots", scope, pages.at(-1)],
    queryFn: ({ signal }) => stockCountApi.lots(scope, pages.at(-1) ?? 0, signal),
    retry: false, gcTime: 0,
  });
  const lot = query.isSuccess ? query.data.items.find(item => item.id === selected) : undefined;
  return <FormShell title={`${t("stockCount.capture")} · ${material.name}`} submitLabel={t("stockCount.saveSnapshot")}
    onClose={() => savedId.current === undefined ? onClose() : onSave(savedId.current)}
    dirty={!!lot} queryKeys={["stock-count-drafts"]} canSubmit={!!lot}
    save={async () => {
      if (!lot) return;
      savedId.current = (await stockCountApi.create(scope, lot.id, key(lot.id))).id;
    }}>
    {query.isPending && <LoadingState />}
    {query.isError && <ErrorState error={query.error} onReadRetry={() => query.refetch()} />}
    {query.isSuccess && <>
      {!query.data.items.length ? <EmptyState title={t("stockCount.noLots")} /> :
        <Select label={t("stock.lotCode")} value={selected ?? ""}
          options={[{ value: "", label: t("stockCount.chooseLot") }, ...query.data.items.map(item => ({
            value: item.id, label: `${item.lot_code || t("stock.detailUnknown")} · ${t("stock.receiptReference", { id: item.receipt })}`,
          }))]} onChange={event => setSelected(Number(event.target.value) || undefined)} />}
      <CursorButtons cursors={pages} next={query.data.next} previousPage={() => { setSelected(undefined); setPages(pages.slice(0, -1)); }}
        nextPage={value => { setSelected(undefined); setPages([...pages, value]); }} />
    </>}
  </FormShell>;
}

function RecordObservation({ scope, material, editor, onClose }: {
  scope: StockCountScope; material: CountMaterial; editor: { draft: Id; revision: number }; onClose: () => void;
}) {
  const { t } = useI18n();
  const key = useStockKey();
  const errorMessage = useStockError();
  const [quantity, setQuantity] = useState("");
  const [note, setNote] = useState("");
  return <FormShell title={t("stockCount.record")} submitLabel={t("stockCount.saveObservation")} onClose={onClose}
    canSubmit={quantity !== "" && Number(quantity) >= 0} dirty={quantity !== "" || !!note}
    errorMessage={errorMessage} queryKeys={["stock-count-detail"]}
    save={() => stockCountApi.observe(scope, editor.draft, editor.revision, quantity, note,
      key([editor, quantity, note]))}>
    <Input type="number" min="0" step={quantityStep(material.unit)} required
      label={`${t("stockCount.physical")} · ${t(`stock.unit.${material.unit}`)}`}
      value={quantity} onChange={event => setQuantity(event.target.value)} />
    <Textarea label={t("stockCount.note")} maxLength={250} value={note} onChange={event => setNote(event.target.value)} />
  </FormShell>;
}
