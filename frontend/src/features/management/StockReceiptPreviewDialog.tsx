import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";

import { saveCsv } from "../../api/analyticsExports";
import { normalizeAppError } from "../../api/appError";
import { stockReceiptPreviewApi, type ReceiptPreview, type ReceiptPreviewInput } from "../../api/stockReceiptPreview";
import { useActionConfirm } from "../../components/actions/ActionConfirmProvider";
import { CrmPagination } from "../../components/crm/CrmPagination";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { Modal } from "../../components/ui/Modal";
import { ErrorState } from "../../components/ui/StateViews";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { dateInTimeZone, formatDate } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";
import { exactFinanceAmounts } from "../analytics/financeAmounts";
import { stockAmount, useStockKey } from "./StockForms";
import { StockReceiptMatchPicker } from "./StockReceiptMatchPicker";

const maxBytes = 512 * 1024;
const maxSelected = 50;
const template = "row_id,sku,unit,quantity,lot,expires_on,unit_cost\n";
type Result = { report: ReceiptPreview; input: ReceiptPreviewInput };

export function StockReceiptPreviewDialog({ business, branch, timezone, externalAuthority = false, onClose }: {
  business: Id; branch: Id; timezone?: string; externalAuthority?: boolean; onClose: () => void;
}) {
  const { t } = useI18n();
  const cache = useQueryClient();
  const confirm = useActionConfirm();
  const postingKey = useStockKey();
  const [fields, setFields] = useState({
    supplier: "", document_number: "", issued_on: timezone ? dateInTimeZone(new Date(), timezone) : "",
  });
  const [file, setFile] = useState<File>();
  const [fileError, setFileError] = useState<"size" | "format">();
  const [matchingRow, setMatchingRow] = useState<number>();
  const [reviewed, setReviewed] = useState<Result>();
  const [selected, setSelected] = useState<number[]>([]);
  const check = useMutation({
    gcTime: 0,
    mutationFn: async (source: File): Promise<Result | null> => {
      const scope = { business, branch, ...fields };
      if (/\.xlsx$/i.test(source.name)) {
        const input = { ...scope, xlsx: source };
        return { report: await stockReceiptPreviewApi.preview(input), input };
      }
      const bytes = await source.arrayBuffer();
      let csv: string;
      try {
        csv = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
      } catch {
        setFileError("format");
        return null;
      }
      const input = { ...scope, csv };
      return { report: await stockReceiptPreviewApi.preview(input), input };
    },
  });
  const download = useMutation({
    gcTime: 0,
    mutationFn: async (result: Result) => saveCsv(
      await stockReceiptPreviewApi.export(result.input, result.report.export_revision),
      result.report.erp_draft ? "stock-receipt-erp-draft.csv" : "stock-receipt-preview.csv",
    ),
  });
  const match = useMutation({
    gcTime: 0,
    mutationFn: async ({ result, row, material, key }: { result: Result; row: number; material: Id; key: string }) => ({
      input: result.input,
      report: await stockReceiptPreviewApi.match(result.input, row, material, result.report.export_revision, key),
    }),
    onSuccess: value => { setReviewed(value); setMatchingRow(undefined); setSelected([]); download.reset(); },
  });
  const post = useMutation({
    gcTime: 0,
    mutationFn: async ({ current, lines, token }: { current: Result; lines: number[]; token: string }) => ({
      input: current.input,
      report: await stockReceiptPreviewApi.post(current.input, lines, token, postingKey({ token, lines })),
    }),
    onSuccess: async value => {
      setReviewed(value);
      setSelected([]);
      setMatchingRow(undefined);
      download.reset();
      await cache.invalidateQueries({ queryKey: ["stock"] });
    },
  });
  const result = reviewed ?? check.data;
  const erpDraft = externalAuthority || result?.report.erp_draft === true;
  const busy = check.isPending || download.isPending || match.isPending || post.isPending;
  const ready = file && !fileError && fields.supplier.trim() && fields.document_number.trim() && fields.issued_on;
  const resetReview = () => {
    setMatchingRow(undefined);
    setReviewed(undefined);
    setSelected([]);
    match.reset();
    download.reset();
    post.reset();
  };
  const update = (field: keyof typeof fields, value: string) => {
    setFields({ ...fields, [field]: value });
    check.reset();
    resetReview();
  };
  return <Modal open title={t(erpDraft ? "stock.erpDraftOpen" : "stockReceiptPreview.title")} onClose={() => { if (!busy) onClose(); }}
    closeOnBackdrop={!busy} size="lg">
    <div className="min-w-0 space-y-4">
      <p className="text-sm text-platforma-subtle">{t(erpDraft ? "stock.erpDraftInfo" : "stockReceiptPreview.scope")}</p>
      <Button variant="secondary" onClick={() => saveCsv(
        new Blob([template], { type: "text/csv;charset=utf-8" }), "stock-receipt-template.csv",
      )}>{t("stockReceiptPreview.template")}</Button>
      <form className="space-y-3" onSubmit={event => {
        event.preventDefault();
        if (!ready || !file || busy) return;
        resetReview();
        check.mutate(file);
      }}>
        <fieldset className="min-w-0 space-y-3" disabled={busy}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Input label={t("stockReceiptPreview.supplier")} value={fields.supplier} required maxLength={80}
              onChange={event => update("supplier", event.target.value)} />
            <Input label={t("stockReceiptPreview.documentNumber")} value={fields.document_number} required maxLength={80}
              onChange={event => update("document_number", event.target.value)} />
            <Input label={t("stockReceiptPreview.issuedOn")} type="date" value={fields.issued_on} required
              onChange={event => update("issued_on", event.target.value)} />
            <label className="flex min-w-0 flex-col gap-1 text-sm">
              {t("stockReceiptPreview.file")}
              <input className="platforma-focus-ring min-h-11 w-full min-w-0 rounded-control border border-platforma-border p-2"
                type="file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                required onChange={event => {
                  const next = event.target.files?.[0];
                  setFile(next);
                  check.reset();
                  resetReview();
                  setFileError(!next ? undefined : next.size > maxBytes ? "size" : !/\.(csv|xlsx)$/i.test(next.name) ? "format" : undefined);
                }} />
            </label>
          </div>
        </fieldset>
        {fileError && <StatusNotice tone="warning" title={t(fileError === "size" ? "financeMigration.fileError.size" : "stockReceiptPreview.fileFormat")} />}
        <Button type="submit" isLoading={check.isPending} disabled={!ready || busy}>{t("stockReceiptPreview.check")}</Button>
      </form>
      {check.error && <ErrorState error={check.error} />}
      {post.data && <StatusNotice tone="success" title={t("stockReceiptPreview.postedSuccess", { count: post.data.report.movements.length })} />}
      {post.error && (normalizeAppError(post.error).code === "stock_erp_read_only"
        ? <StatusNotice tone="warning" title={t("stock.erpReadOnly")} description={t("stock.erpDraftInfo")} />
        : normalizeAppError(post.error).status === 409
        ? <StatusNotice tone="warning" title={t("stockReceiptPreview.postChanged")} />
        : <ErrorState error={post.error} />)}
      {result && <>
        <ReceiptPreviewResults report={result.report} selected={selected} selectionDisabled={erpDraft || busy || matchingRow !== undefined}
          onSelect={(row, checked) => setSelected(current => checked ? [...current, row] : current.filter(item => item !== row))}
          key={result.report.fingerprint}
          renderMatch={row => row.can_match && (matchingRow === row.row ?
            <StockReceiptMatchPicker key={row.row} business={business} branch={branch} busy={match.isPending}
              error={match.error} onCancel={() => { setMatchingRow(undefined); match.reset(); }}
              onChoose={(material, key) => match.mutate({ result, row: row.row, material, key })} /> :
            <Button type="button" variant="secondary" disabled={busy} onClick={() => { match.reset(); setMatchingRow(row.row); }}>
              {t(row.manual_match ? "stockReceiptPreview.reviewMatch" : "stockReceiptPreview.matchCatalog")}
            </Button>)} />
        <div className="flex flex-wrap gap-2">
          {result.report.document && <Button variant="secondary" disabled={busy} isLoading={download.isPending}
            onClick={() => download.mutate(result)}>{t("financeCashflow.export")}</Button>}
          {!erpDraft && result.report.posting_token && <Button disabled={busy || !selected.length || matchingRow !== undefined}
            isLoading={post.isPending} onClick={async () => {
              const token = result.report.posting_token;
              if (!token) return;
              const lines = [...selected].sort((left, right) => left - right);
              const action = await confirm({ title: t("stockReceiptPreview.postConfirm", { count: lines.length }),
                description: t("stockReceiptPreview.postConfirmDetails"), confirmLabel: t("stockReceiptPreview.post") });
              if (action.confirmed) post.mutate({ current: result, token, lines });
            }}>{t("stockReceiptPreview.postSelected", { count: selected.length })}</Button>}
        </div>
      </>}
      {download.error && (normalizeAppError(download.error).status === 409 ?
        <StatusNotice tone="warning" title={t("stockReceiptPreview.exportChanged")} /> : <ErrorState error={download.error} />)}
    </div>
  </Modal>;
}

function ReceiptPreviewResults({ report, selected, selectionDisabled, onSelect, renderMatch }: {
  report: ReceiptPreview; renderMatch: (row: ReceiptPreview["rows"][number]) => ReactNode;
  selected: number[]; selectionDisabled: boolean; onSelect: (row: number, checked: boolean) => void;
}) {
  const { t, language } = useI18n();
  const { money } = exactFinanceAmounts(language);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const rows = report.rows.slice((page - 1) * pageSize, page * pageSize);
  const document = report.document;
  const status = report.state === "empty" ? t("stockReceiptPreview.empty") :
    t("stockReceiptPreview.validCount", { count: report.matched, total: report.rows.length });
  return <section className="min-w-0 space-y-3" aria-label={t("stockReceiptPreview.results")}>
    {document && <StatusNotice tone={document.requires_review ? "warning" : "info"}
      title={t(`stockReceiptPreview.${document.state}`, { version: document.version })}
      description={document.latest_version > document.version ?
        t("stockReceiptPreview.newerVersion", { version: document.latest_version }) : undefined} />}
    <p className="text-sm font-semibold">{status}</p>
    {selected.length >= maxSelected && <p className="text-sm text-platforma-subtle">{t("stockReceiptPreview.selectedLimit")}</p>}
    <ul className="divide-y divide-platforma-border">{rows.map(row => {
      const posted = row.row_id && report.posted && Object.prototype.hasOwnProperty.call(report.posted, row.row_id)
        ? report.posted[row.row_id] : undefined;
      const checked = selected.includes(row.row);
      const reconciliation = row.receipt_reconciliation;
      const invoiceQuantity = row.quantity === null ? null : {
        quantity: stockAmount(row.quantity, language),
        unit: row.unit ? t(`stock.unit.${row.unit}`) : "",
      };
      return <li key={row.row} className="min-w-0 space-y-1 py-3">
        <p className="break-words text-sm font-semibold">
          {t("stockReceiptPreview.row", { row: row.row })}{row.sku && ` · ${row.sku}`}
        </p>
        {row.material && <p className="break-words text-sm">{row.material.name}</p>}
        {row.manual_match && <p className="break-words text-sm">
          {t("stockReceiptPreview.manualMatch", { sku: row.manual_match.selected_sku, revision: row.manual_match.revision })}
        </p>}
        <p className="flex flex-wrap gap-x-3 gap-y-1 text-sm text-platforma-subtle">
          {invoiceQuantity && <span>{posted ? t("stockReceiptPreview.invoicedQuantity", invoiceQuantity) :
            `${invoiceQuantity.quantity} ${invoiceQuantity.unit}`}</span>}
          {row.lot !== null && <span className="break-all">{t("stock.lotCode")} · {row.lot}</span>}
          {row.expires_on !== null && <span>{t("stock.expiresOn")} · {formatDate(row.expires_on, "UTC", language)}</span>}
          {row.unit_cost !== null && <span>{t("stock.unitCost")} · {money(row.unit_cost)}</span>}
        </p>
        {row.state === "matched" ? <p className="text-sm">{t("stockReceiptPreview.matched")}</p> :
          <ul className="space-y-1 text-sm text-platforma-subtle">{row.issues.map(issue =>
            <li key={issue}>{t(`stockReceiptPreview.issue.${issue}`)}</li>,
          )}</ul>}
        {posted ? <p className="text-sm font-semibold">{t("stockReceiptPreview.postedRow", {
          movement: posted.movement, revision: posted.version,
        })}</p> : renderMatch(row)}
        {reconciliation && <ul className="space-y-1 text-sm">
          {reconciliation.received_quantity !== null && reconciliation.received_unit && <li>{t("stockReceiptPreview.receivedQuantity", {
            quantity: stockAmount(reconciliation.received_quantity, language), unit: t(`stock.unit.${reconciliation.received_unit}`),
          })}</li>}
          <li>{reconciliation.difference === null ? t("stockReceiptPreview.reconciliationReview") :
            t("stockReceiptPreview.quantityDifference", {
              quantity: (Number(reconciliation.difference) > 0 ? "+" : "") + stockAmount(reconciliation.difference, language),
              unit: invoiceQuantity?.unit ?? "",
            })}</li>
        </ul>}
        {!posted && row.state === "matched" && report.posting_token && <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" className="size-4 shrink-0 accent-brand-600" checked={checked}
            disabled={selectionDisabled || (!checked && selected.length >= maxSelected)}
            onChange={event => onSelect(row.row, event.target.checked)} />
          {t("stockReceiptPreview.selectRow", { row: row.row })}
        </label>}
      </li>;
    })}</ul>
    {report.rows.length > 10 && <CrmPagination compact shown={rows.length} total={report.rows.length} page={page}
      pageSize={pageSize} onPageChange={setPage} onPageSizeChange={size => { setPageSize(size); setPage(1); }}
      previousLabel={t("pagination.previous")} nextLabel={t("pagination.next")} />}
  </section>;
}
