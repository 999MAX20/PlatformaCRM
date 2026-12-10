import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { saveCsv } from "../../api/analyticsExports";
import { normalizeAppError } from "../../api/appError";
import { defaultExpiryWindow, expiryStates, lotPriceStates, stockApi, type ExpiryState, type LotPriceState,
  type StockReceiptBatchField } from "../../api/stock";
import { Button } from "../../components/ui/Button";
import { Select } from "../../components/ui/Select";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";
import { CursorButtons, stockAmount } from "./StockForms";
import { StockReceiptMetadataBatchDialog } from "./StockReceiptMetadataBatchDialog";

const expiryWindows = [1, 7, 14, 30, 60, 90];

export function StockExpiryReport({ business, branch, branches, canAddReceiptSupplier, canAddReceiptDetails, setBranch }: {
  business: Id;
  branch: Id;
  branches: { id: Id; name: string }[];
  canAddReceiptSupplier: boolean;
  canAddReceiptDetails: boolean;
  setBranch: (id: Id) => void;
}) {
  const { t, language } = useI18n();
  const cache = useQueryClient();
  const [window, setWindow] = useState(defaultExpiryWindow);
  const [state, setState] = useState<ExpiryState | "">("");
  const [price, setPrice] = useState<LotPriceState | "">("");
  const [supplier, setSupplier] = useState<"missing" | "">("");
  const [restricted, setRestricted] = useState(false);
  const [lotMissing, setLotMissing] = useState(false);
  const [cursors, setCursors] = useState([0]);
  const [selectedReceipts, setSelectedReceipts] = useState<Id[]>([]);
  const [batch, setBatch] = useState<{ field: StockReceiptBatchField; receipts: { id: Id; material: string }[] }>();
  const [saved, setSaved] = useState<{ field: StockReceiptBatchField; count: number }>();
  const after = cursors.at(-1) ?? 0;
  const report = useQuery({
    queryKey: ["stock", "expiry", business, branch, window, state, price, supplier, restricted, lotMissing, after],
    queryFn: ({ signal }) => stockApi.expiry(business, branch, window, state, price, supplier, after, signal, restricted, lotMissing),
    retry: false,
    gcTime: 0,
    placeholderData: keepPreviousData,
  });
  const download = useMutation({ mutationFn: async (revision: string) => {
    const file = await stockApi.exportExpiry(business, branch, window, state, price, supplier, revision, restricted, lotMissing);
    saveCsv(file, `stock-expiry-${branch}.csv`);
  }});
  const changed = normalizeAppError(download.error).status === 409;
  const resetReportPage = () => { setCursors([0]); setSelectedReceipts([]); download.reset(); };
  const date = new Intl.DateTimeFormat(language, { dateStyle: "medium", timeZone: "UTC" });
  const dateLabel = (day: string) => date.format(new Date(`${day}T00:00:00Z`));
  const data = report.error || report.isPlaceholderData ? undefined : report.data;
  const canSelectSuppliers = canAddReceiptSupplier && supplier === "missing";
  const canSelectExpiries = canAddReceiptDetails && state === "unknown";
  const canSelectLotCodes = canAddReceiptDetails && lotMissing;
  const selectable = (data?.items ?? []).filter(row =>
    (canSelectSuppliers && row.supplier_status === "missing") ||
    (row.is_receipt && ((canSelectExpiries && !row.expires_on) || (canSelectLotCodes && !row.lot_code))));
  const currentSelection = selectable.filter(row => selectedReceipts.includes(row.receipt_id));
  const supplierReceipts = currentSelection.filter(row => row.supplier_status === "missing");
  const expiryReceipts = currentSelection.filter(row => row.is_receipt && !row.expires_on);
  const lotReceipts = currentSelection.filter(row => row.is_receipt && !row.lot_code);
  const openBatch = (field: StockReceiptBatchField, rows: typeof currentSelection) => {
    setSaved(undefined);
    setBatch({ field, receipts: rows.map(row => ({ id: row.receipt_id, material: row.material })) });
  };
  const canFilterPrice = !report.error && report.data?.cost_coverage != null;
  const money = data?.currency && new Intl.NumberFormat(language, { style: "currency", currency: data.currency, maximumFractionDigits: 4 });
  const percentage = new Intl.NumberFormat(language, { style: "percent", maximumFractionDigits: 1 });

  return <section className="min-w-0 space-y-5">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-xl font-semibold">{t("stock.expiry.title")}</h2>
      <Link to="/app/business/stock" className="platforma-focus-ring rounded text-sm font-semibold text-platforma-accent underline underline-offset-4">
        {t("management.stock.title")}
      </Link>
    </header>
    <p className="text-sm text-platforma-subtle">{t("stock.expiry.coverage")}</p>
    <div className="grid min-w-0 gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <Select label={t("branches.branch")} value={branch} options={branches.map(item => ({ value: item.id, label: item.name }))}
        onChange={event => setBranch(Number(event.target.value))} />
      <Select label={t("stock.expiry.window")} value={window} options={expiryWindows.map(value => ({ value, label: t("stock.expiry.days", { count: value }) }))}
        onChange={event => { setWindow(Number(event.target.value)); resetReportPage(); }} />
      <Select label={t("stock.expiry.state")} value={state} options={[{ value: "", label: t("management.all") },
        ...expiryStates.map(value => ({ value, label: t(`stock.expiry.${value}`) }))]}
        onChange={event => { setState(event.target.value as ExpiryState | ""); resetReportPage(); }} />
      {canFilterPrice && <Select label={t("stock.expiry.priceFilter")} value={price} disabled={download.isPending}
        options={[{ value: "", label: t("management.all") },
          ...lotPriceStates.map(value => ({ value, label: t(`stock.expiry.price.${value}`) }))]}
        onChange={event => { setPrice(event.target.value as LotPriceState | ""); resetReportPage(); }} />}
      {(report.data?.supplier_available || supplier) && <Select label={t("stock.receiptSupplier")} value={supplier}
        disabled={download.isPending} options={[{ value: "", label: t("management.all") },
          { value: "missing", label: t("stock.expiry.supplierMissing") }]}
        onChange={event => { setSupplier(event.target.value === "missing" ? "missing" : ""); resetReportPage(); }} />}
      <Select label={t("stock.expiry.usageFilter")} value={restricted ? "restricted" : ""} disabled={download.isPending}
        options={[{ value: "", label: t("management.all") },
          { value: "restricted", label: t("stock.expiry.restricted") }]}
        onChange={event => { setRestricted(event.target.value === "restricted"); resetReportPage(); }} />
      <Select label={t("stock.expiry.quality.lot_code")} value={lotMissing ? "missing" : ""} disabled={download.isPending}
        options={[{ value: "", label: t("management.all") },
          { value: "missing", label: t("stock.expiry.lotNumberMissing") }]}
        onChange={event => { setLotMissing(event.target.value === "missing"); resetReportPage(); }} />
    </div>
    {report.isFetching && !data && <LoadingState />}
    {report.error && <ErrorState error={report.error} onReadRetry={() => {
      if (price && normalizeAppError(report.error).status === 403) {
        setPrice("");
        resetReportPage();
      } else {
        void report.refetch();
      }
    }} retrying={report.isFetching} />}
    {saved && <StatusNotice tone="success" title={t(saved.field === "lot_code" ? "stock.lotBatch.saved"
      : saved.field === "expires_on" ? "stock.expiryBatch.saved" : "stock.supplierBatch.saved",
      { count: saved.count })} />}
    {data && <>
      {selectable.length > 0 && <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-platforma-subtle">{t("stock.supplierBatch.selected", { count: currentSelection.length })}</p>
        {canSelectSuppliers && <Button variant="secondary" disabled={supplierReceipts.length < 2 || report.isFetching}
          onClick={() => openBatch("supplier_name", supplierReceipts)}>{t("stock.supplierBatch.action")}</Button>}
        {canSelectExpiries && <Button variant="secondary" disabled={expiryReceipts.length < 2 || report.isFetching}
          onClick={() => openBatch("expires_on", expiryReceipts)}>{t("stock.expiryBatch.action")}</Button>}
        {canSelectLotCodes && <Button variant="secondary" disabled={lotReceipts.length < 2 || report.isFetching}
          onClick={() => openBatch("lot_code", lotReceipts)}>{t("stock.lotBatch.action")}</Button>}
      </div>}
      {data.export_available ? <div className="flex justify-end">
        <Button variant="secondary" isLoading={download.isPending} disabled={changed || report.isFetching}
          onClick={() => download.mutate(data.revision)}>{t("financeCashflow.export")}</Button>
      </div> : <StatusNotice tone="info" title={t("stock.expiry.exportLimit")} />}
      {download.error && (changed ? <div className="flex flex-wrap items-center gap-2">
        <StatusNotice tone="warning" title={t("financeBalances.changed")} />
        <Button variant="secondary" isLoading={report.isFetching} onClick={() => {
          void report.refetch().then(result => { if (!result.error) download.reset(); });
        }}>{t("common.retry")}</Button>
      </div> : <ErrorState error={download.error} />)}
      {price && data.cost_coverage && <p className="text-sm text-platforma-subtle">
        {t("stock.expiry.priceCoverage", data.cost_coverage)}
      </p>}
      <section className="space-y-2 rounded-xl border border-platforma-border p-4" aria-labelledby="stock-lot-quality">
        <h3 id="stock-lot-quality" className="font-semibold">{t("stock.expiry.quality.title")}</h3>
        {data.quality.applicable > 0 ? <>
          <p className="text-sm text-platforma-subtle">{t("stock.expiry.quality.summary", {
            known: data.quality.known, applicable: data.quality.applicable,
            share: percentage.format(data.quality.known / data.quality.applicable),
          })}</p>
          <dl className="grid gap-3 sm:grid-cols-3">
            {Object.entries(data.quality.fields).map(([field, counts]) => <div key={field} className="min-w-0">
              <dt className="font-medium">{t(`stock.expiry.quality.${field}`)}</dt>
              <dd className="text-sm text-platforma-subtle">{counts.applicable ? t("stock.expiry.quality.details", {
                known: counts.known, applicable: counts.applicable, missing: counts.applicable - counts.known,
              }) : t("stock.expiry.quality.empty")}</dd>
            </div>)}
          </dl>
        </> : <p className="text-sm text-platforma-subtle">{t("stock.expiry.quality.empty")}</p>}
      </section>
      <dl className="grid grid-cols-2 gap-3 rounded-xl border border-platforma-border p-4 sm:grid-cols-4">
        {expiryStates.map(value => <div key={value}>
          <dt className="text-sm text-platforma-subtle">{t(`stock.expiry.${value}`)}</dt>
          <dd className="mt-1 text-lg font-semibold tabular-nums">{data.totals[value]}</dd>
        </div>)}
      </dl>
      {money && (data.totals.expired + data.totals.expiring > 0) && <div className="rounded-xl border border-platforma-border p-4">
        <p className="font-semibold">{t("stock.expiry.risk")}{" · "}{data.totals.known_risk_cost == null
          ? t("stock.expiry.noCost") : money.format(Number(data.totals.known_risk_cost))}</p>
        <p className="mt-1 text-sm text-platforma-subtle">{t("stock.expiry.priced", {
          known: data.totals.priced_risk_lots ?? 0, count: data.totals.expired + data.totals.expiring,
        })}</p>
      </div>}
      {data.items.length === 0 ? <p className="py-6 text-center text-sm text-platforma-subtle">{t("stock.expiry.empty")}</p> :
        <ul className="divide-y divide-platforma-border border-y border-platforma-border">
          {data.items.map(lot => <li key={lot.receipt_id} className="grid min-w-0 gap-2 py-4 text-sm sm:grid-cols-[minmax(0,1.5fr)_1fr_1fr]">
            <div className="min-w-0">
              <p className="break-words font-semibold">{lot.material}</p>
              {selectable.includes(lot) && <label className="flex min-h-11 items-center gap-2">
                <input type="checkbox" className="size-4 shrink-0 accent-brand-600"
                  checked={selectedReceipts.includes(lot.receipt_id)}
                  onChange={event => {
                    const checked = event.target.checked;
                    setSelectedReceipts(current => checked ? [...current, lot.receipt_id]
                      : current.filter(id => id !== lot.receipt_id));
                  }} />
                {t("stock.supplierBatch.selectReceipt", { id: lot.receipt_id })}
              </label>}
              <p className="mt-1 break-words text-platforma-subtle">
                {[lot.sku, lot.lot_code, t("stock.receiptReference", { id: lot.receipt_id })].filter(Boolean).join(" · ")}
              </p>
              {lot.supplier_status && lot.supplier_status !== "not_applicable" &&
                <p className="mt-1 break-words text-platforma-subtle">{t("stock.receiptSupplier")} · {lot.supplier_name ?? t("stock.detailUnknown")}</p>}
            </div>
            <div>
              <p className="font-medium">{t(`stock.expiry.${lot.state}`)}</p>
              {lot.restriction === "required_lot_missing" &&
                <p className="mt-1 text-platforma-subtle">{t("stock.expiry.requiredLotMissing")}</p>}
              {lot.expires_on && <p className="mt-1 text-platforma-subtle">{dateLabel(lot.expires_on)}</p>}
              {lot.opened_on && <p className="mt-1 text-platforma-subtle">
                {t("stock.receiptOpening.openedOn")} · {dateLabel(lot.opened_on)}
              </p>}
            </div>
            <div className="sm:text-right">
              <p className="font-medium tabular-nums">{stockAmount(lot.quantity, language)} {t(`stock.unit.${lot.unit}`)}</p>
              {money && lot.unit_cost != null && <p className="mt-1 text-platforma-subtle">{t("stock.expiry.unitPrice", { amount: money.format(Number(lot.unit_cost)) })}</p>}
            </div>
          </li>)}
        </ul>}
      <CursorButtons cursors={cursors} next={data.next} previousPage={() => {
        setSelectedReceipts([]);
        setCursors(current => current.slice(0, -1));
      }} nextPage={cursor => {
        setSelectedReceipts([]);
        setCursors(current => [...current, cursor]);
      }} />
    </>}
    {batch && <StockReceiptMetadataBatchDialog business={business} branch={branch} field={batch.field} receipts={batch.receipts}
      onClose={() => setBatch(undefined)} onSaved={() => {
        setSaved({ field: batch.field, count: batch.receipts.length });
        setBatch(undefined);
        resetReportPage();
        void cache.invalidateQueries({ queryKey: ["stock"] });
      }} />}
  </section>;
}
