import { useQuery } from "@tanstack/react-query";
import { ArrowRightLeft, Barcode, Calculator, CalendarClock, CalendarDays, ClipboardList, Factory, FileText, FileUp, History, Package, PackagePlus, Plus, QrCode, SlidersHorizontal, Tags } from "lucide-react";
import { lazy, Suspense, useState } from "react";
import { Link, useSearchParams } from "react-router";
import type { PurchasePreparation } from "../../api/procurement";
import { stockApi, stockExpiryPath, stockMovementHref, type StockContext, type StockMaterial, type StockTransferSuggestion } from "../../api/stock";
import { ActionMenu } from "../../components/ui/ActionMenu";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { Modal } from "../../components/ui/Modal";
import { Select } from "../../components/ui/Select";
import { ErrorState, ForbiddenState, LoadingState } from "../../components/ui/StateViews";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { useDebouncedValue } from "../../hooks/useDebouncedValue";
import { formatDate } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import { receiptDraftMaterialIds } from "../../lib/stockReceiptDraft";
import type { Id } from "../../types";
import { StockBarcodeReceiptDialog } from "./StockBarcodeReceiptDialog";
import { StockBranchLimitsEditor } from "./StockBranchLimitsEditor";
import { StockExpiryReport } from "./StockExpiryReport";
import { StockExcessDialog } from "./StockExcessDialog";
import { StockMaterialLabelDialog } from "./StockMaterialLabelDialog";
import { StockMaterialReceiptDocuments } from "./StockMaterialReceiptDocuments";
import { StockPurchaseSimulationDialog } from "./StockPurchaseSimulationDialog";
import { StockPreparedDemandDialog, type PlannedPurchaseAssumption, type StockUsageHistory } from "./StockPreparedDemandDialog";
import { StockCountDraftsDialog, StockCountReviewDialog } from "./StockCountDraftsDialog";
import { StockReceiptPreviewDialog } from "./StockReceiptPreviewDialog";
import { StockReceiptDraftQueueDialog } from "./StockReceiptDraftQueueDialog";
import { StockReceiptFiles } from "./StockReceiptFiles";
import { StockReceiptExpiryEditor, StockReceiptMetadataEditor, StockReceiptOpeningEditor } from "./StockReceiptExpiryEditor";
import { StockTransferDispatchDialog, StockTransferSuggestionsDialog, StockTransfersDialog } from "./StockTransfersDialog";
import { CursorButtons, MaterialEditor, MaterialGTINEditor, MaterialManufacturerEditor, MaterialStorageInstruction,
  MovementList, PurchasePackagingEditor, StockCountEditor, stockAmount, useStockReceiptSession, type ReceiptDocumentDraft } from "./StockForms";

type Editor = { kind: "add" | "count" | "count-review" | "receipt-preview" | "barcode-receipt" | "transfers" | "receipt-drafts" | "prepared-demand" } |
  ({ kind: "receipt-document" } & ReceiptDocumentDraft) |
  { kind: "receipt"; material: StockMaterial; fromDrafts?: boolean; verifiedContext?: StockContext } |
  { kind: "transfer"; material: StockMaterial; suggestion?: StockTransferSuggestion } |
  { kind: "count-drafts"; material: Pick<StockMaterial, "id" | "name" | "unit">; draft?: Id } |
  { kind: "history" | "purchase-prices" | "purchase-simulation" | "transfer-suggestions" | "purchase-packaging" | "manufacturer" |
    "label" | "branch-limits" | "material-documents" | "gtin" | "storage-instruction" | "excess-stock"; material: StockMaterial };

const PreparedDemandPurchaseRequest = lazy(() => import("../procurement/PreparedDemandPurchaseRequest"));

function stockId(value: string | null) {
  const id = Number(value);
  return value && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(id) ? id : undefined;
}

export function InternalStockPage({ business, timezone }: { business: Id; timezone?: string }) {
  const { t } = useI18n();
  const [selected, setSelected] = useState<Id>();
  const [params, setParams] = useSearchParams();
  const context = useQuery({ queryKey: ["stock", "context", business], queryFn: ({ signal }) => stockApi.context(business, signal) });
  if (context.isPending) return <LoadingState />;
  if (context.error) return <ErrorState error={context.error} onReadRetry={() => context.refetch()} retrying={context.isFetching} />;
  if (!context.data) return null;
  const { branches, categories, can_manage: canManage, can_view_receipt_files: canViewFiles } = context.data;
  const requestedBranch = stockId(params.get("branch"));
  const branch = branches.find(item => item.id === (requestedBranch ?? selected)) || branches[0];
  const label = params.get("label") ?? undefined;
  if (label !== undefined && params.has("branch") && !branches.some(item => item.id === requestedBranch)) {
    return <ForbiddenState />;
  }
  if (params.get("view") === "movement") {
    const branchId = stockId(params.get("branch"));
    const materialId = stockId(params.get("material"));
    const movement = stockId(params.get("movement"));
    const receipt = stockId(params.get("receipt"));
    if (!branchId || !branches.some(item => item.id === branchId) || !materialId || !movement ||
        (params.has("receipt") && !receipt)) return <ForbiddenState />;
    return <StockHistory key={params.toString()} business={business} branch={branchId} timezone={timezone}
      materialId={materialId} target={{ movement, receipt }} canViewFiles={canViewFiles} canAddFiles={canManage}
      historical={context.data.external_authority} onClose={() => {
        setSelected(branchId);
        setParams({}, { replace: true });
      }} />;
  }
  if (context.data.external_authority) {
    if (params.has("branch") && !branches.some(item => item.id === requestedBranch)) return <ForbiddenState />;
    return <StockExternalReceiptWorkspace key={branch?.id} business={business} branch={branch?.id} branches={branches}
      timezone={timezone} canPrepare={context.data.can_prepare_receipt === true}
      setBranch={id => setParams({ branch: String(id) })} />;
  }
  if (params.get("view") === "expiry") {
    const reportBranch = params.has("branch") ? branches.find(item => item.id === requestedBranch) : branch;
    if (!reportBranch && params.has("branch")) return <ForbiddenState />;
    if (reportBranch) return <StockExpiryReport key={reportBranch.id} business={business} branch={reportBranch.id}
      branches={branches} canAddReceiptSupplier={context.data.can_add_receipt_supplier === true}
      canAddReceiptDetails={context.data.can_add_receipt_details === true}
      setBranch={id => { setSelected(id); setParams({ view: "expiry", branch: String(id) }); }} />;
  }
  return <div className="space-y-5">
    {branch ? <StockCatalog key={`${business}:${branch.id}:${label ?? ""}`} business={business} timezone={timezone} branch={branch.id} branches={branches} categories={categories}
      canManage={canManage} canViewFiles={canViewFiles} canAddReceiptDetails={context.data.can_add_receipt_details === true}
      canViewPurchasePrices={context.data.can_view_receipt_cost === true}
      canViewPreparedDemand={context.data.can_view_prepared_demand === true}
      canManageManufacturer={context.data.can_manage_manufacturer_details === true}
      canManageGTIN={context.data.can_manage_gtin === true}
      canManageStorageInstruction={context.data.can_manage_storage_instruction === true}
      canAddReceiptCost={context.data.can_add_receipt_cost === true} canAddReceiptSupplier={context.data.can_add_receipt_supplier === true}
      canRequireReceiptLot={context.data.can_require_receipt_lot === true}
      canManagePurchasePackaging={context.data.can_manage_purchase_packaging === true}
      canManageLimits={context.data.can_manage_branch_limits === true}
      canCountLots={context.data.can_count_lots === true}
      label={label} canUseLabels={context.data.can_use_material_labels === true}
      clearLabel={() => setParams({ branch: String(branch.id) }, { replace: true })}
      setBranch={id => {
        setSelected(id);
        setParams(label === undefined ? { branch: String(id) } : { branch: String(id), label });
      }} /> : <section className="space-y-3"><h2 className="text-xl font-semibold">{t("management.stock.title")}</h2>
      <p className="text-sm text-platforma-subtle">{t("stock.noBranch")}</p></section>}
  </div>;
}

function StockExternalReceiptWorkspace({ business, branch, branches, timezone, canPrepare, setBranch }: {
  business: Id; branch?: Id; branches: { id: Id; name: string }[]; timezone?: string; canPrepare: boolean;
  setBranch: (id: Id) => void;
}) {
  const { t } = useI18n();
  const [draftOpen, setDraftOpen] = useState(false);
  return <section className="space-y-4">
    <h2 className="text-xl font-semibold">{t("management.stock.title")}</h2>
    <StatusNotice tone="info" title={t("stock.erpReadOnly")} description={t("stock.erpDraftInfo")} />
    {branch !== undefined && branches.length > 1 && <Select label={t("branches.branch")} value={branch}
      options={branches.map(item => ({ value: item.id, label: item.name }))}
      onChange={event => setBranch(Number(event.target.value))} />}
    {branch !== undefined && canPrepare && <Button variant="secondary" onClick={() => setDraftOpen(true)}>
      <FileUp size={17} aria-hidden />{t("stock.erpDraftOpen")}
    </Button>}
    {draftOpen && branch !== undefined && canPrepare && <StockReceiptPreviewDialog business={business} branch={branch}
      timezone={timezone} externalAuthority onClose={() => setDraftOpen(false)} />}
  </section>;
}

function StockCatalog({ business, timezone, branch, branches, categories, canManage, canViewFiles, canViewPurchasePrices, canViewPreparedDemand,
  canManageManufacturer, canManageGTIN, canManageStorageInstruction, canAddReceiptDetails,
  canAddReceiptCost, canAddReceiptSupplier, canRequireReceiptLot, canManagePurchasePackaging, canCountLots,
  label, clearLabel, canUseLabels, canManageLimits, setBranch }: {
  business: Id; timezone?: string; branch: Id; branches: { id: Id; name: string }[]; categories: string[]; canManage: boolean;
  canViewFiles?: boolean; canViewPurchasePrices: boolean; canViewPreparedDemand: boolean; canManageManufacturer: boolean; canManageGTIN: boolean;
  canManageStorageInstruction: boolean;
  canAddReceiptDetails: boolean; canAddReceiptCost: boolean; canAddReceiptSupplier: boolean;
  canRequireReceiptLot: boolean; canManagePurchasePackaging: boolean; canCountLots: boolean; setBranch: (id: Id) => void;
  label?: string; clearLabel: () => void; canUseLabels: boolean; canManageLimits: boolean;
}) {
  const { t, language } = useI18n();
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const [cursors, setCursors] = useState([0]);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [dispatched, setDispatched] = useState<Id>();
  const receiptSession = useStockReceiptSession();
  const receiptDrafts = canManage && receiptSession ? receiptDraftMaterialIds(receiptSession, business, branch) : [];
  const term = useDebouncedValue(search.trim(), 300);
  const query = useQuery({ queryKey: ["stock", "catalog", business, branch, term, category, cursors.at(-1), label],
    queryFn: ({ signal }) => stockApi.list(business, branch, term, category, cursors.at(-1) ?? 0, signal, label) });
  const rows = query.data?.items || [];
  const close = () => setEditor(null);
  const verifiedContext = editor?.kind === "receipt" ? editor.verifiedContext : undefined;
  const receiptDetails = canAddReceiptDetails && (!verifiedContext || verifiedContext.can_add_receipt_details === true);
  const receiptCost = canAddReceiptCost && (!verifiedContext || verifiedContext.can_add_receipt_cost === true);
  const receiptSupplier = canAddReceiptSupplier && (!verifiedContext || verifiedContext.can_add_receipt_supplier === true);
  const headers = ["management.name", "stock.category", "stock.unit", "management.stock.quantity", "management.actions"];
  return <section className="min-w-0 space-y-5">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-xl font-semibold">{t("management.stock.title")}</h2>
      <div className="flex flex-wrap items-center gap-2">
        <Link to={stockExpiryPath(branch)} className="platforma-focus-ring inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold text-platforma-text underline-offset-4 hover:underline">
          <CalendarClock size={17} aria-hidden />{t("stock.expiry.title")}
        </Link>
        {canViewPreparedDemand && <Button variant="secondary" onClick={() => setEditor({ kind: "prepared-demand" })}>
          <CalendarDays size={17} aria-hidden />{t("stock.preparedDemand.title")}
        </Button>}
        {branches.length > 1 && <Button variant="secondary" onClick={() => setEditor({ kind: "transfers" })}>
          <ArrowRightLeft size={17} aria-hidden />{t("stockTransfer.title")}
        </Button>}
        <Button variant="secondary" onClick={() => setEditor({ kind: "count-review" })}>
          <ClipboardList size={17} aria-hidden />{t("stockCount.review.title")}
        </Button>
        {canManage && <>
          {receiptDrafts.length > 0 && <Button variant="secondary" onClick={() => setEditor({ kind: "receipt-drafts" })}>
            <FileText size={17} aria-hidden />{t("stock.receiptQueueTitle")}
          </Button>}
          <Button variant="secondary" onClick={() => setEditor({ kind: "barcode-receipt" })}>
            <Barcode size={17} aria-hidden />{t("stock.barcodeReceipt.title")}
          </Button>
          <Button variant="secondary" onClick={() => setEditor({ kind: "receipt-preview" })}>
            <FileUp size={17} aria-hidden />{t("stockReceiptPreview.title")}
          </Button>
          <Button variant="secondary" disabled={!rows.length || query.isFetching} onClick={() => setEditor({ kind: "count" })}><ClipboardList size={17} aria-hidden />{t("stock.count")}</Button>
          <Button onClick={() => setEditor({ kind: "add" })}><Plus size={17} aria-hidden />{t("stock.add")}</Button>
        </>}
      </div>
    </header>
    {dispatched !== undefined && <StatusNotice tone="success" title={t("stockTransfer.dispatchedNotice", { id: dispatched })} />}
    {label !== undefined && <div className="flex flex-wrap items-center gap-2">
      <p className="text-sm text-platforma-subtle">{t("stock.label.filter")}</p>
      <Button type="button" variant="ghost" onClick={clearLabel}>{t("stock.label.clear")}</Button>
    </div>}
    <div className="management-toolbar">
      <div className="management-toolbar-search">
        <Input label={t("stock.search")} maxLength={128} value={search} onChange={event => { setSearch(event.target.value); setCursors([0]); }} />
      </div>
      <div className="management-toolbar-field management-toolbar-branch">
        <Select label={t("branches.branch")} value={branch} options={branches.map(item => ({ value: item.id, label: item.name }))} onChange={event => setBranch(Number(event.target.value))} />
      </div>
      <div className="management-toolbar-field">
        <Select label={t("stock.category")} value={category} options={[{ value: "", label: t("management.all") }, ...categories.map(value => ({ value, label: value }))]}
          onChange={event => { setCategory(event.target.value); setCursors([0]); }} />
      </div>
      <Button variant="secondary" className="self-end" onClick={() => { setSearch(""); setCategory(""); setCursors([0]); }}>{t("management.reset")}</Button>
    </div>
    {query.isPending ? <LoadingState /> : query.error ? <ErrorState error={query.error} onReadRetry={() => query.refetch()} retrying={query.isFetching} /> : rows.length ? <>
      <table className="management-table">
        <caption className="sr-only">{t("management.stock.title")}</caption>
        <thead><tr className="border-y border-platforma-border text-platforma-subtle">{headers.map(header => <th scope="col" key={header}>{t(header)}</th>)}</tr></thead>
        <tbody>{rows.map(row => <tr key={row.id} className="border-b border-platforma-border">
          <td data-label={t(headers[0])} className="break-words"><button type="button" onClick={() => setEditor({ kind: "history", material: row })}
            className="platforma-focus-ring management-cell-text text-left font-semibold hover:underline" title={row.name}>{row.name}</button>
            {(row.sku || row.barcode) && <p className="management-cell-text mt-1 text-xs text-platforma-subtle" title={[row.sku, row.barcode].filter(Boolean).join(" · ")}>{[row.sku, row.barcode].filter(Boolean).join(" · ")}</p>}
            {row.manufacturer_details?.name && <p className="mt-1 break-words text-xs text-platforma-subtle">
              {t("stock.manufacturer.name")} · {row.manufacturer_details.name}</p>}
            {row.manufacturer_details?.article && <p className="mt-1 break-words text-xs text-platforma-subtle">
              {t("stock.manufacturer.article")} · {row.manufacturer_details.article}</p>}
            {row.gtin_details?.number && <p className="mt-1 break-words text-xs text-platforma-subtle">
              GTIN · {row.gtin_details.number}</p>}
          </td>
          <td data-label={t(headers[1])}><span className="management-cell-text" title={row.category || undefined}>{row.category || "—"}</span></td>
          <td data-label={t(headers[2])}>{t(`stock.unit.${row.unit}`)}
            {row.purchase_packaging?.units_per_package && <span className="block text-xs text-platforma-subtle">{t("stock.purchasePackagingValue", {
              factor: stockAmount(row.purchase_packaging.units_per_package, language), unit: t(`stock.unit.${row.unit}`),
            })}</span>}
          </td>
          <td data-label={t(headers[3])} className="management-number">
            <span>{stockAmount(row.quantity, language)}</span>
            {row.quantity_without_expired_lots !== undefined && Number(row.quantity_without_expired_lots) < Number(row.quantity) &&
              <span className="block text-xs font-medium text-platforma-subtle">{t("stock.quantityWithoutExpiredLots", {
                quantity: stockAmount(row.quantity_without_expired_lots, language),
              })}</span>}
            {row.numbered_quantity !== undefined && <span className="block text-xs font-medium text-platforma-subtle">
              {t("stock.numberedQuantity", { quantity: stockAmount(row.numbered_quantity, language) })}
            </span>}
            {row.branch_limits && (row.branch_limits.minimum !== null || row.branch_limits.maximum !== null) &&
              <span className="block text-xs text-platforma-subtle">{t("stock.limits.summary", {
                min: row.branch_limits.minimum === null ? "—" : stockAmount(row.branch_limits.minimum, language),
                max: row.branch_limits.maximum === null ? "—" : stockAmount(row.branch_limits.maximum, language),
              })}</span>}
          </td>
          <td data-label={t(headers[4])}><ActionMenu label={`${t("management.actions")} · ${row.name}`} items={[
            { key: "history", label: t("stock.history"), icon: History, onSelect: () => setEditor({ kind: "history", material: row }) },
            ...(canViewFiles ? [{ key: "documents", label: t("stock.materialDocuments.title"), icon: FileText,
              onSelect: () => setEditor({ kind: "material-documents", material: row }) }] : []),
            ...(canViewPurchasePrices ? [{ key: "purchase-prices", label: t("stock.purchasePrices.title"), icon: Tags,
              onSelect: () => setEditor({ kind: "purchase-prices", material: row }) }] : []),
            ...(canViewPurchasePrices ? [{ key: "excess-stock", label: t("stock.excess.title"), icon: Calculator,
              onSelect: () => setEditor({ kind: "excess-stock", material: row }) }] : []),
            ...(canUseLabels ? [{ key: "label", label: t("stock.label.title"), icon: QrCode,
              onSelect: () => setEditor({ kind: "label", material: row }) }] : []),
            { key: "count-drafts", label: t("stockCount.title"), icon: ClipboardList,
              onSelect: () => setEditor({ kind: "count-drafts", material: row }) },
            ...(canManagePurchasePackaging ? [{ key: "purchase-packaging", label: t("stock.purchasePackaging"), icon: Package,
              onSelect: () => setEditor({ kind: "purchase-packaging", material: row }) }] : []),
            ...(canManageManufacturer ? [{ key: "manufacturer", label: t("stock.manufacturer.title"), icon: Factory,
              onSelect: () => setEditor({ kind: "manufacturer", material: row }) }] : []),
            ...(canManageGTIN ? [{ key: "gtin", label: "GTIN", icon: Barcode,
              onSelect: () => setEditor({ kind: "gtin", material: row }) }] : []),
            ...(row.storage_instruction ? [{ key: "storage-instruction", label: t("stock.storageInstruction.title"), icon: FileText,
              onSelect: () => setEditor({ kind: "storage-instruction", material: row }) }] : []),
            ...(canManageLimits ? [{ key: "branch-limits", label: t("stock.limits.title"), icon: SlidersHorizontal,
              onSelect: () => setEditor({ kind: "branch-limits", material: row }) }] : []),
            ...(canManage ? [{ key: "receipt", label: t("stock.receipt"), icon: PackagePlus, onSelect: () => setEditor({ kind: "receipt", material: row }) }] : []),
            ...(canManage ? [{ key: "purchase-simulation", label: t("stock.purchaseSimulation.title"), icon: Calculator,
              onSelect: () => setEditor({ kind: "purchase-simulation", material: row }) }] : []),
            ...(canAddReceiptDetails && branches.length > 1 && Number(row.quantity) > 0 ? [{
              key: "transfer", label: t("stockTransfer.dispatch"), icon: ArrowRightLeft, onSelect: () => setEditor({ kind: "transfer", material: row }),
            }] : []),
            ...(canAddReceiptDetails && branches.length > 1 ? [{
              key: "transfer-suggestions", label: t("stockTransfer.suggestions.title"), icon: ArrowRightLeft,
              onSelect: () => setEditor({ kind: "transfer-suggestions", material: row }),
            }] : []),
          ]} /></td>
        </tr>)}</tbody>
      </table>
      <CursorButtons cursors={cursors} next={query.data?.next ?? null} previousPage={() => setCursors(current => current.slice(0, -1))} nextPage={cursor => setCursors(current => [...current, cursor])} />
    </> : <div className="border-t border-platforma-border py-12 text-center text-sm text-platforma-subtle">{t(label !== undefined || term || category ? "management.noResults" : "stock.empty")}</div>}
    {editor?.kind === "label" && <StockMaterialLabelDialog business={business} branch={branch} material={editor.material}
      canIssue={canManage} onClose={close} />}
    {editor?.kind === "branch-limits" && <StockBranchLimitsEditor business={business} branch={branch}
      branchName={branches.find(item => item.id === branch)?.name} material={editor.material} onClose={close} />}
    {editor?.kind === "material-documents" && <StockMaterialReceiptDocuments business={business} branch={branch}
      branchName={branches.find(item => item.id === branch)?.name} material={editor.material} timezone={timezone} onClose={close} />}
    {canManage && editor?.kind === "purchase-simulation" && <StockPurchaseSimulationDialog business={business} branch={branch}
      branchName={branches.find(item => item.id === branch)?.name} material={editor.material} timezone={timezone} onClose={close} />}
    {canViewPurchasePrices && editor?.kind === "excess-stock" && <StockExcessDialog business={business} branch={branch}
      branchName={branches.find(item => item.id === branch)?.name} material={editor.material} onClose={close} />}
    {editor?.kind === "add" && <MaterialEditor business={business} branch={branch} categories={categories}
      canRequireReceiptLot={canRequireReceiptLot} onClose={close}
      onExisting={material => setEditor({ kind: "receipt", material })} />}
    {editor?.kind === "count" && <StockCountEditor business={business} branch={branch} rows={rows} kind="count"
      canCountLots={canCountLots} onClose={close} />}
    {canManagePurchasePackaging && editor?.kind === "purchase-packaging" && <PurchasePackagingEditor business={business}
      branch={branch} material={editor.material} onClose={close} />}
    {canManageManufacturer && editor?.kind === "manufacturer" && <MaterialManufacturerEditor business={business}
      branch={branch} material={editor.material} onClose={close} />}
    {canManageGTIN && editor?.kind === "gtin" && <MaterialGTINEditor business={business}
      branch={branch} material={editor.material} onClose={close} />}
    {editor?.kind === "storage-instruction" && <MaterialStorageInstruction business={business}
      branch={branch} material={editor.material} canEdit={canManageStorageInstruction} onClose={close} />}
    {canManage && receiptSession && editor?.kind === "receipt-drafts" && <StockReceiptDraftQueueDialog
      business={business} branch={branch} session={receiptSession} materialIds={receiptDrafts} onClose={close}
      onResume={(material, verifiedContext) => setEditor({ kind: "receipt", material, fromDrafts: true, verifiedContext })} />}
    {canManage && editor?.kind === "receipt" && <StockCountEditor key={`${receiptDetails}:${receiptCost}:${receiptSupplier}`}
      business={business} branch={branch} rows={[editor.material]} kind="receipt"
      requireDraft={editor.fromDrafts}
      canAddReceiptDetails={receiptDetails} canAddReceiptCost={receiptCost} canAddReceiptSupplier={receiptSupplier}
      onClose={editor.fromDrafts ? () => setEditor({ kind: "receipt-drafts" }) : close}
      onReceiptDocument={canViewFiles && (!verifiedContext || verifiedContext.can_view_receipt_files === true) ?
        draft => setEditor({ kind: "receipt-document", ...draft }) : undefined} />}
    {canManage && canViewFiles && editor?.kind === "receipt-document" && <Modal open
      title={t("stock.receiptFiles.title", { id: editor.receipt })} onClose={close}>
      <p role="status" className="mb-3 text-sm">{t("stock.receiptFiles.posted")}</p>
      <StockReceiptFiles business={business} receipt={editor.receipt} canAdd draftFile={editor.file} />
    </Modal>}
    {(editor?.kind === "history" || editor?.kind === "purchase-prices") && <StockHistory business={business} branch={branch} timezone={timezone}
      purchasePrices={editor.kind === "purchase-prices"} branchName={branches.find(item => item.id === branch)?.name}
      canViewFiles={canViewFiles} canAddFiles={canManage}
      materialId={editor.material.id} materialName={editor.material.name} onClose={close} />}
    {editor?.kind === "count-drafts" && <StockCountDraftsDialog business={business} branch={branch}
      material={editor.material} timezone={timezone} initialDraft={editor.draft} onClose={close} />}
    {editor?.kind === "count-review" && <StockCountReviewDialog business={business} branch={branch} timezone={timezone}
      branchName={branches.find(item => item.id === branch)?.name}
      onOpen={row => setEditor({ kind: "count-drafts", material: row.material, draft: row.id })} onClose={close} />}
    {canViewPreparedDemand && editor?.kind === "prepared-demand" && <PreparedDemandWorkspace business={business} branch={branch}
      branchName={branches.find(item => item.id === branch)?.name} timezone={timezone} canSimulate={canManage} onClose={close} />}
    {canManage && editor?.kind === "barcode-receipt" && <StockBarcodeReceiptDialog business={business} branch={branch}
      onClose={close} onChoose={material => setEditor({ kind: "receipt", material })} />}
    {editor?.kind === "receipt-preview" && <StockReceiptPreviewDialog business={business} branch={branch}
      timezone={timezone} onClose={close} />}
    {editor?.kind === "transfers" && <StockTransfersDialog business={business} branch={branch} timezone={timezone} onClose={close} />}
    {editor?.kind === "transfer-suggestions" && <StockTransferSuggestionsDialog business={business} branch={branch}
      material={editor.material} branchName={branches.find(item => item.id === branch)?.name} onClose={close}
      onChoose={suggestion => setEditor({ kind: "transfer", material: editor.material, suggestion })} />}
    {editor?.kind === "transfer" && <StockTransferDispatchDialog business={business} branch={editor.suggestion?.origin ?? branch} branches={branches}
      initialDestination={editor.suggestion ? branch : undefined} suggestion={editor.suggestion}
      material={editor.material} onClose={close} onDispatched={setDispatched} />}
  </section>;
}

function PreparedDemandWorkspace({ business, branch, branchName, timezone, canSimulate, onClose }: {
  business: Id; branch: Id; branchName?: string; timezone?: string; canSimulate: boolean; onClose: () => void;
}) {
  const [panel, setPanel] = useState<{ kind: "history"; history: StockUsageHistory } |
    { kind: "simulation"; assumption: PlannedPurchaseAssumption } | { kind: "request"; initial: PurchasePreparation }>();
  const [requestCreated, setRequestCreated] = useState(false);
  const back = () => setPanel(undefined);
  const history = panel?.kind === "history" ? panel.history : undefined;
  const simulation = canSimulate && panel?.kind === "simulation" ? panel.assumption : undefined;
  const request = panel?.kind === "request" ? panel.initial : undefined;
  return <>
    <StockPreparedDemandDialog business={business} branch={branch} branchName={branchName} open={!history && !simulation && !request}
      onOpenHistory={value => setPanel({ kind: "history", history: value })}
      requestCreated={requestCreated} onPrepareRequest={initial => { setRequestCreated(false); setPanel({ kind: "request", initial }); }}
      onSimulatePurchase={canSimulate ? value => setPanel({ kind: "simulation", assumption: value }) : undefined} onClose={onClose} />
    {history && <StockHistory business={business} branch={branch} branchName={branchName} timezone={timezone}
      materialId={history.material} materialName={history.name} usagePeriod={history} canAddFiles={false} onClose={back} />}
    {simulation && <StockPurchaseSimulationDialog business={business} branch={branch} branchName={branchName} timezone={timezone}
      material={simulation} plannedQuantity={simulation.quantity} onClose={back} />}
    {request && <Suspense fallback={<LoadingState />}><PreparedDemandPurchaseRequest business={business} branch={branch}
      name={branchName ?? String(branch)} initial={request} onCreated={() => setRequestCreated(true)} onClose={back} /></Suspense>}
  </>;
}

function StockHistory({ business, branch, branchName, timezone, materialId, materialName, target, purchasePrices, canViewFiles, canAddFiles,
  historical, usagePeriod, onClose }: {
  business: Id; branch: Id; timezone?: string; materialId: Id; materialName?: string;
  branchName?: string; purchasePrices?: boolean;
  target?: { movement: Id; receipt?: Id }; canViewFiles?: boolean; canAddFiles: boolean; historical?: boolean;
  usagePeriod?: { from: string; through: string }; onClose: () => void;
}) {
  const { t, language } = useI18n();
  const [cursors, setCursors] = useState([0]);
  const [lot, setLot] = useState<{ id: Id; code: string | null }>();
  const [receiptEditor, setReceiptEditor] = useState<{ kind: "expiry" | "lotCode" | "supplier" | "opening"; id: Id }>();
  const receipt = target?.receipt ?? lot?.id;
  const query = useQuery({
    queryKey: ["stock", "history", business, branch, materialId, receipt, target?.movement, cursors.at(-1), purchasePrices,
      usagePeriod?.from, usagePeriod?.through],
    queryFn: ({ signal }) => stockApi.history(business, branch, materialId,
      { before: cursors.at(-1) || undefined, receipt, movement: target?.movement, purchase_prices: purchasePrices || undefined,
        usage_from: usagePeriod?.from, usage_through: usagePeriod?.through }, signal),
    staleTime: usagePeriod ? 0 : undefined,
    gcTime: purchasePrices ? 0 : undefined,
  });
  const name = materialName ?? query.data?.items[0]?.name;
  const title = t(purchasePrices ? "stock.purchasePrices.title" : "stock.history");
  return <><Modal open title={name ? `${title} · ${name}` : title} onClose={onClose} fitVisualViewport={Boolean(usagePeriod)}>
    {(purchasePrices || usagePeriod) && branchName && <p className="mb-3 text-sm text-platforma-subtle">{branchName}</p>}
    {usagePeriod && <p className="mb-3 text-sm text-platforma-subtle">{t("stock.preparedDemand.historyPeriod", {
      from: formatDate(usagePeriod.from, "UTC", language), through: formatDate(usagePeriod.through, "UTC", language),
    })}</p>}
    {historical && <p className="mb-3 text-sm text-platforma-subtle">{t("stock.erpHistorical")}</p>}
    {target && receipt && <p className="mb-3 text-sm">{t("stock.receiptReference", { id: receipt })}</p>}
    {lot && <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <p role="status" className="min-w-0 break-words text-sm">
        {lot.code && `${lot.code} · `}{t("stock.receiptReference", { id: lot.id })}
      </p>
      <Button type="button" variant="secondary" onClick={() => { setLot(undefined); setCursors([0]); }}>
        {t("stock.allLotMovements")}
      </Button>
    </div>}
    {usagePeriod && query.fetchStatus === "paused" ? <ErrorState inFlow message={t("actions.errorNetwork")} /> :
      query.isPending || (usagePeriod && query.isFetching) ? <LoadingState /> :
      query.error ? <ErrorState error={query.error} onReadRetry={() => query.refetch()} /> : <>
      {purchasePrices && !query.data?.items.length ? <p className="text-sm text-platforma-subtle">{t("stock.purchasePrices.empty")}</p> :
        <MovementList items={query.data?.items || []} timezone={timezone} materialId={materialId}
        receiptActions={item => purchasePrices ? <Link className="platforma-focus-ring inline-flex min-h-11 items-center underline underline-offset-4"
          to={stockMovementHref(branch, materialId, item.id, null)} onClick={onClose}>
          {t("stock.receiptReference", { id: item.id })}
        </Link> : canViewFiles || item.can_clarify_expiry || item.can_clarify_lot_code ||
          item.can_clarify_supplier || item.can_record_receipt_opening ? <div className="w-full min-w-0 space-y-1">
          {item.can_clarify_expiry && <Button type="button" variant="secondary"
            onClick={() => setReceiptEditor({ kind: "expiry", id: item.id })}>{t("stock.expiryClarification.action")}</Button>}
          {item.can_clarify_lot_code && <Button type="button" variant="secondary"
            onClick={() => setReceiptEditor({ kind: "lotCode", id: item.id })}>{t("stock.lotClarification.action")}</Button>}
          {item.can_clarify_supplier && <Button type="button" variant="secondary"
            onClick={() => setReceiptEditor({ kind: "supplier", id: item.id })}>{t("stock.supplierClarification.action")}</Button>}
          {item.can_record_receipt_opening && <Button type="button" variant="secondary"
            onClick={() => setReceiptEditor({ kind: "opening", id: item.id })}>{t("stock.receiptOpening.action")}</Button>}
          {canViewFiles && <StockReceiptFiles business={business} receipt={item.id} canAdd={canAddFiles} />}
        </div> : null}
        onLotHistory={target || lot || purchasePrices || usagePeriod ? undefined : (id, code) => { setLot({ id, code }); setCursors([0]); }} />}
      <CursorButtons cursors={cursors} next={query.data?.next ?? null} previousPage={() => setCursors(current => current.slice(0, -1))} nextPage={cursor => setCursors(current => [...current, cursor])} />
    </>}
  </Modal>
    {receiptEditor?.kind === "expiry" && <StockReceiptExpiryEditor scope={{ business, branch, material: materialId }}
      receipt={receiptEditor.id} onClose={() => setReceiptEditor(undefined)} />}
    {(receiptEditor?.kind === "lotCode" || receiptEditor?.kind === "supplier") &&
      <StockReceiptMetadataEditor key={receiptEditor.kind} scope={{ business, branch, material: materialId }}
        receipt={receiptEditor.id} kind={receiptEditor.kind} onClose={() => setReceiptEditor(undefined)} />}
    {receiptEditor?.kind === "opening" && <StockReceiptOpeningEditor scope={{ business, branch, material: materialId }}
      receipt={receiptEditor.id} onClose={() => setReceiptEditor(undefined)} />}
  </>;
}
