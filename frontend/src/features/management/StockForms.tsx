import { useId, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { isAxiosError } from "axios";
import { Link } from "react-router";
import { normalizeAppError } from "../../api/appError";
import { readSessionIdentity } from "../../api/sessionIdentity";
import { stockApi, stockMovementHref, stockUnits, type StockLine, type StockMaterial, type StockMovement, type StockReceiptInput, type StockUnit } from "../../api/stock";
import { Button } from "../../components/ui/Button";
import { useActionConfirm } from "../../components/actions/ActionConfirmProvider";
import { useNotification } from "../../components/notifications/NotificationProvider";
import { Input } from "../../components/ui/Input";
import { Modal } from "../../components/ui/Modal";
import { Select } from "../../components/ui/Select";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { Textarea } from "../../components/ui/Textarea";
import { useDebouncedValue } from "../../hooks/useDebouncedValue";
import { formatDate, formatDateTime } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import { receiptDraftSlot, receiptRetryWindow, readReceiptDraft, writeReceiptDraft, type StockReceiptDraft } from "../../lib/stockReceiptDraft";
import { tokenStorage } from "../../lib/storage";
import type { Id } from "../../types";
import { useAuth } from "../auth/AuthProvider";
import { FormShell } from "./FormShell";
import { StockReceiptCamera } from "./StockReceiptCamera";

export function useStockKey() {
  const previous = useRef<{ payload: string; key: string } | null>(null);
  return (value: unknown) => {
    const payload = JSON.stringify(value);
    if (previous.current?.payload !== payload) previous.current = { payload, key: crypto.randomUUID() };
    return previous.current.key;
  };
}

export function useStockError() {
  const { t } = useI18n();
  return (error: unknown) => {
    const parsed = normalizeAppError(error);
    if (parsed.code === "stock_erp_read_only") return t("stock.erpReadOnly");
    if (parsed.code === "stock_receipt_expiry_review") return t("stock.expiryClarification.review");
    if (parsed.code === "stock_receipt_lot_code_review") return t("stock.lotClarification.review");
    if (parsed.code === "stock_receipt_supplier_review") return t("stock.supplierClarification.review");
    if (parsed.code === "stock_receipt_opening_review") return t("stock.receiptOpening.review");
    if (parsed.status === 409) return t("stock.changed");
    const code = Object.values(parsed.fieldErrors).flat().find(value => value.startsWith("stock_"));
    return code ? t(`stock.error.${code}`) : undefined;
  };
}

export function quantityStep(unit: StockUnit) {
  return unit === "ml" || unit === "gram" ? "0.001" : "1";
}

export function stockAmount(value: string, locale: string) {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 3 }).format(Number(value));
}

export function stockCost(value: string, locale: string) {
  const [whole, fraction] = value.split(".");
  const significantFraction = fraction?.replace(/0+$/, "");
  const decimalSeparator = new Intl.NumberFormat(locale).formatToParts(1.1).find(part => part.type === "decimal")?.value ?? ".";
  return `${BigInt(whole).toLocaleString(locale)}${significantFraction ? decimalSeparator + significantFraction : ""}`;
}

function packagedQuantity(count: string, factor: string, unit: StockUnit) {
  if (!/^\d{1,9}$/.test(count) || !/^(?:\d{1,9}(?:\.\d{1,3})?|\.\d{1,3})$/.test(factor)) return null;
  if (quantityStep(unit) === "1" && !Number.isInteger(Number(factor))) return null;
  const total = Number(count) * Math.round(Number(factor) * 1000);
  return total > 0 && total <= 999_999_999_999 ? String(total / 1000) : null;
}

function subscribeToConnection(refresh: () => void) {
  window.addEventListener("online", refresh);
  window.addEventListener("offline", refresh);
  return () => {
    window.removeEventListener("online", refresh);
    window.removeEventListener("offline", refresh);
  };
}

export function useStockOnline() {
  return useSyncExternalStore(subscribeToConnection, () => navigator.onLine);
}

export function useStockReceiptSession() {
  const { user } = useAuth();
  const identity = user ? readSessionIdentity(tokenStorage.getAccess()) : null;
  return identity?.sessionId && identity.userId === String(user?.id) ? identity.sessionId : null;
}

export function MaterialEditor({ business, branch, categories, canRequireReceiptLot, onClose, onExisting }: {
  business: Id; branch: Id; categories: string[]; canRequireReceiptLot: boolean;
  onClose: () => void; onExisting: (material: StockMaterial) => void;
}) {
  const { t } = useI18n();
  const [fields, setFields] = useState({ name: "", category: "", sku: "", barcode: "", unit: "" as StockUnit | "" });
  const [initial, setInitial] = useState("");
  const [firstReceipt, setFirstReceipt] = useState(false);
  const [lotRequired, setLotRequired] = useState(false);
  const categoryId = useId();
  const key = useStockKey();
  const message = useStockError();
  const name = fields.name.trim();
  const sku = fields.sku.trim();
  const searchName = useDebouncedValue(name);
  const searchSku = useDebouncedValue(sku);
  const searching = (searchName.length >= 2 || Boolean(searchSku)) && searchName === name && searchSku === sku;
  const duplicates = useQuery({
    queryKey: ["stock", "material-duplicates", business, branch, searchName, searchSku], enabled: searching, retry: false, gcTime: 0,
    queryFn: async ({ signal }) => {
      const terms = [...new Set([searchName.length >= 2 ? searchName : "", searchSku].filter(Boolean))];
      const pages = await Promise.all(terms.map(term => stockApi.list(business, branch, term, "", 0, signal)));
      const normalize = (value: string) => value.normalize("NFKC").trim().toLowerCase();
      const matches = pages.flatMap(page => page.items).filter(row => normalize(row.name) === normalize(searchName) ||
        Boolean(searchSku && normalize(row.sku) === normalize(searchSku)));
      return [...new Map(matches.map(row => [row.id, row])).values()];
    },
  });
  const similar = searching && duplicates.isSuccess ? duplicates.data : [];
  return <FormShell title={t("stock.add")} submitLabel={firstReceipt ? t("stock.firstReceiptSubmit") : undefined} fitVisualViewport
    canSubmit={Boolean(fields.unit) && (!firstReceipt || Number(initial) > 0)} queryKeys={["stock"]} onClose={onClose} errorMessage={message} save={() => {
    if (!fields.unit) throw new Error(t("stock.chooseUnit"));
    const quantity = firstReceipt ? { first_receipt_quantity: initial } : initial !== "" ? { initial } : {};
    const body = { ...fields, unit: fields.unit, ...quantity, ...(lotRequired ? { requires_receipt_lot: true } : {}) };
    return stockApi.add(business, branch, body, key(body));
  }}>
    <Input label={t("management.name")} required maxLength={180} value={fields.name} onChange={event => setFields({ ...fields, name: event.target.value })} />
    <div className="grid gap-3 sm:grid-cols-2">
      <Select label={t("stock.unit")} value={fields.unit}
        options={[{ value: "", label: t("stock.chooseUnit") }, ...stockUnits.map(value => ({ value, label: t(`stock.unit.${value}`) }))]}
        onChange={event => setFields({ ...fields, unit: stockUnits.find(value => value === event.target.value) ?? "" })} />
      <Input label={t("stock.category")} list={categoryId} maxLength={80} value={fields.category} onChange={event => setFields({ ...fields, category: event.target.value })} />
      <datalist id={categoryId}>{categories.map(category => <option key={category} value={category} />)}</datalist>
      <Input label={t("stock.sku")} maxLength={80} value={fields.sku} onChange={event => setFields({ ...fields, sku: event.target.value })} />
      <Input label={t("stock.barcode")} maxLength={80} value={fields.barcode} onChange={event => setFields({ ...fields, barcode: event.target.value })} />
    </div>
    {(canRequireReceiptLot || lotRequired) && <div className="space-y-1">
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" className="size-4 accent-brand-600" checked={lotRequired}
          onChange={event => setLotRequired(event.target.checked)} />
        {t("stock.requireReceiptLot")}
      </label>
      {lotRequired && <p className="text-sm text-platforma-subtle">{t("stock.requireReceiptLotHelp")}</p>}
    </div>}
    {similar.length > 0 && <div className="space-y-2 rounded-control border border-platforma-border p-3" aria-live="polite">
      <p className="font-medium">{t("stock.materialMatches")}</p>
      <ul className="max-h-48 space-y-2 overflow-y-auto">{similar.map(row => <li className="flex flex-wrap items-center justify-between gap-2" key={row.id}>
        <p className="min-w-0 break-words text-sm">{row.name} · {[row.sku, t(`stock.unit.${row.unit}`)].filter(Boolean).join(" · ")}</p>
        <Button variant="secondary" type="button" onClick={() => onExisting(row)}
          aria-label={t("stock.useExistingReceipt", { name: row.name, sku: row.sku || row.id })}>{t("stock.receipt")}</Button>
      </li>)}</ul>
    </div>}
    <label className="flex min-h-11 items-center gap-2 text-sm">
      <input type="checkbox" className="size-4 accent-brand-600" checked={firstReceipt}
        onChange={event => setFirstReceipt(event.target.checked)} />
      {t("stock.firstReceipt")}
    </label>
    <Input label={t(firstReceipt ? "stock.incoming" : "stock.initial")} type="number" required={firstReceipt}
      min={firstReceipt && fields.unit ? quantityStep(fields.unit) : "0"} max="999999999.999" disabled={!fields.unit}
      step={fields.unit ? quantityStep(fields.unit) : undefined} value={initial} onChange={event => setInitial(event.target.value)} />
  </FormShell>;
}

type ReceiptMode = "quick" | "standard" | "advanced";
export type ReceiptDocumentDraft = { receipt: Id; file: File };

export function MaterialManufacturerEditor({ business, branch, material, onClose }: {
  business: Id; branch: Id; material: StockMaterial; onClose: () => void;
}) {
  const { t } = useI18n();
  const details = material.manufacturer_details;
  const [name, setName] = useState(details?.name ?? "");
  const [article, setArticle] = useState(details?.article ?? "");
  const changed = name.trim() !== (details?.name ?? "") || article.trim() !== (details?.article ?? "");
  const key = useStockKey();
  const error = useStockError();
  return <FormShell title={t("stock.manufacturer.title")} onClose={onClose} canSubmit={changed} dirty={changed}
    queryKeys={["stock"]} errorMessage={error} save={() => {
      const values = { name: name.trim(), article: article.trim(), expected_revision: details?.revision ?? 0 };
      return stockApi.saveManufacturer({ business, branch, material: material.id }, values, key(values));
    }}>
    <p className="break-words font-semibold">{material.name}</p>
    <Input label={t("stock.manufacturer.name")} maxLength={120} value={name} onChange={event => setName(event.target.value)} />
    <Input label={t("stock.manufacturer.article")} maxLength={80} value={article} onChange={event => setArticle(event.target.value)} />
  </FormShell>;
}

export function MaterialGTINEditor({ business, branch, material, onClose }: {
  business: Id; branch: Id; material: StockMaterial; onClose: () => void;
}) {
  const { t } = useI18n();
  const details = material.gtin_details;
  const [number, setNumber] = useState(details?.number ?? "");
  const changed = number.trim() !== (details?.number ?? "");
  const key = useStockKey();
  const error = useStockError();
  return <FormShell title="GTIN" onClose={onClose} canSubmit={changed} dirty={changed}
    queryKeys={["stock"]} errorMessage={error} save={() => {
      const values = { number: number.trim(), expected_revision: details?.revision ?? 0 };
      return stockApi.saveGTIN({ business, branch, material: material.id }, values, key(values));
    }}>
    <p className="break-words font-semibold">{material.name}</p>
    <Input label="GTIN" inputMode="numeric" autoComplete="off" aria-describedby="stock-gtin-hint"
      value={number} onChange={event => setNumber(event.target.value)} />
    <p id="stock-gtin-hint" className="text-sm text-platforma-subtle">{t("stock.gtin.hint")}</p>
  </FormShell>;
}

export function MaterialStorageInstruction({ business, branch, material, canEdit, onClose }: {
  business: Id; branch: Id; material: StockMaterial; canEdit: boolean; onClose: () => void;
}) {
  const { t } = useI18n();
  const saved = material.storage_instruction;
  const [instructions, setInstructions] = useState(saved?.instructions ?? "");
  const [source, setSource] = useState(saved?.source ?? "");
  const key = useStockKey();
  const error = useStockError();
  const title = t("stock.storageInstruction.title");
  if (!canEdit) {
    return <Modal open title={title} onClose={onClose}>
      <h3 className="break-words font-semibold">{material.name}</h3>
      {saved?.instructions ? <dl className="mt-4 space-y-3 text-sm">
        <div>
          <dt className="font-semibold">{t("stock.storageInstruction.instructions")}</dt>
          <dd className="whitespace-pre-wrap break-words">{saved.instructions}</dd>
        </div>
        <div>
          <dt className="font-semibold">{t("stock.storageInstruction.source")}</dt>
          <dd className="break-words">{saved.source}</dd>
        </div>
      </dl> : <p className="mt-4 text-sm text-platforma-subtle">{t("stock.storageInstruction.empty")}</p>}
    </Modal>;
  }
  const changed = instructions.trim() !== (saved?.instructions ?? "") || source.trim() !== (saved?.source ?? "");
  return <FormShell title={title} onClose={onClose} canSubmit={changed} dirty={changed}
    queryKeys={["stock"]} errorMessage={error} save={() => {
      const values = { instructions: instructions.trim(), source: source.trim(), expected_revision: saved?.revision ?? 0 };
      return stockApi.saveStorageInstruction({ business, branch, material: material.id }, values, key(values));
    }}>
    <p className="break-words font-semibold">{material.name}</p>
    <Textarea label={t("stock.storageInstruction.instructions")} rows={3} maxLength={500} value={instructions}
      onChange={event => setInstructions(event.target.value)} />
    <Input label={t("stock.storageInstruction.source")} maxLength={160} value={source}
      onChange={event => setSource(event.target.value)} />
  </FormShell>;
}

export function PurchasePackagingEditor({ business, branch, material, onClose }: {
  business: Id; branch: Id; material: StockMaterial; onClose: () => void;
}) {
  const { t } = useI18n();
  const key = useStockKey();
  const message = useStockError();
  const cache = useQueryClient();
  const original = material.purchase_packaging?.units_per_package ?? "";
  const [value, setValue] = useState(original);
  const unit = quantityStep(material.unit);
  return <FormShell title={t("stock.purchasePackaging")} fitVisualViewport onClose={onClose} queryKeys={["stock"]}
    canSubmit={Number(value) !== Number(original) && (value === "" || packagedQuantity("1", value, material.unit) !== null)}
    errorMessage={message} save={async () => {
      const body = { expected_revision: material.purchase_packaging?.revision ?? 0, units_per_package: value || null };
      try {
        return await stockApi.savePurchasePackaging({ business, branch, material: material.id }, body, key(body));
      } catch (error) {
        if (normalizeAppError(error).status === 409) await cache.invalidateQueries({ queryKey: ["stock", "catalog", business] });
        throw error;
      }
    }}>
    <p className="font-medium">{material.name}</p>
    <Input label={t("stock.unitsPerPackage", { unit: t(`stock.unit.${material.unit}`) })} type="number"
      min={unit} step={unit} max="999999999.999" value={value} onChange={event => setValue(event.target.value)} />
    <p className="text-sm text-platforma-subtle">{t("stock.purchasePackagingHelp")}</p>
  </FormShell>;
}

type StockCountEditorProps = {
  business: Id; branch: Id; rows: StockMaterial[]; kind: "count" | "receipt";
  canAddReceiptDetails?: boolean; canAddReceiptCost?: boolean; canAddReceiptSupplier?: boolean; canCountLots?: boolean; onClose: () => void;
  onReceiptDocument?: (draft: ReceiptDocumentDraft) => void;
  requireDraft?: boolean;
};

export function StockCountEditor(props: StockCountEditorProps) {
  const session = useStockReceiptSession();
  const { t } = useI18n();
  const { business, branch, rows, kind, onClose, canAddReceiptDetails, canAddReceiptCost, canAddReceiptSupplier } = props;
  const material = kind === "receipt" && rows.length === 1 ? rows[0] : undefined;
  const slot = material && session ? receiptDraftSlot(session, business, branch, material.id) : null;
  const saved = useQuery({
    queryKey: ["receipt-draft", slot, canAddReceiptDetails, canAddReceiptCost, canAddReceiptSupplier],
    queryFn: () => readReceiptDraft(slot!, material!.id, Boolean(canAddReceiptDetails), Boolean(canAddReceiptCost), canAddReceiptSupplier),
    enabled: !!slot, networkMode: "always", gcTime: 0, staleTime: Infinity, retry: false,
  });
  if (slot && saved.isPending) return <Modal open title={t("stock.receipt")} onClose={onClose}><LoadingState /></Modal>;
  if (props.requireDraft && !saved.data && !saved.isError) {
    return <Modal open title={t("stock.receipt")} onClose={onClose}>
      <StatusNotice tone="warning" title={t("stock.receiptQueueRestricted")} />
    </Modal>;
  }
  return <StockMovementForm key={slot ?? kind} {...props} draftSlot={slot}
    restored={saved.data ?? null} locked={saved.isError} />;
}

function StockMovementForm({ business, branch, rows, kind, canAddReceiptDetails = false, canAddReceiptCost = false,
  canAddReceiptSupplier = false, canCountLots = false, onClose, onReceiptDocument, draftSlot, restored, locked }: StockCountEditorProps & {
  draftSlot: string | null; restored: { draft: StockReceiptDraft; stored: boolean } | null; locked: boolean;
}) {
  const { t, language } = useI18n();
  const { user } = useAuth();
  const confirm = useActionConfirm();
  const showNotification = useNotification();
  const cache = useQueryClient();
  const online = useStockOnline();
  const showDetails = kind === "receipt" && canAddReceiptDetails;
  const material = kind === "receipt" && rows.length === 1 ? rows[0] : undefined;
  const canPrepareFile = Boolean(material && showDetails && onReceiptDocument);
  const [file, setFile] = useState<File>();
  const [cameraVersion, setCameraVersion] = useState(0);
  const fileInput = useRef<HTMLInputElement>(null);
  const postedDocument = useRef<ReceiptDocumentDraft | undefined>(undefined);
  const [localDraft, setLocalDraft] = useState(restored?.draft ?? null);
  const [draftStored, setDraftStored] = useState(restored?.stored ?? false);
  const [requireSavedAttempt, setRequireSavedAttempt] = useState(Boolean(restored));
  const [storageError, setStorageError] = useState(Boolean(restored && !restored.stored));
  const [pendingStorageError, setPendingStorageError] = useState(false);
  const [draftLocked, setDraftLocked] = useState(locked);
  const [storing, setStoring] = useState(false);
  const [staleReceipt, setStaleReceipt] = useState(Boolean(
    restored?.draft.needsRefresh && restored.draft.line.revision === material?.revision,
  ));
  const firstSentAt = localDraft?.firstSentAt ?? null;
  const awaitingReceipt = firstSentAt !== null;
  const expiredRetry = firstSentAt !== null && Date.now() - firstSentAt >= receiptRetryWindow;
  const receiptPreference = `platforma.stock.receipt-mode:${business}:${user?.id ?? ""}`;
  const [receiptMode, setReceiptMode] = useState<ReceiptMode>(() => {
    try {
      const preference = user ? localStorage.getItem(receiptPreference) : null;
      if (canPrepareFile && preference === "advanced") return "advanced";
      if (showDetails && (localDraft?.line.receipt_details || preference === "standard" || preference === "advanced")) return "standard";
    } catch {
      // The form still works with session-only settings.
    }
    return "quick";
  });
  const [originalRows] = useState(rows);
  const [values, setValues] = useState<Record<number, string>>(() => localDraft ? {[localDraft.line.material]: localDraft.line.quantity} : {});
  const [inPackages, setInPackages] = useState(localDraft?.line.units_per_package !== undefined);
  const [unitsPerPackage, setUnitsPerPackage] = useState(() =>
    localDraft?.line.units_per_package ?? material?.purchase_packaging?.units_per_package ?? "");
  const [details, setDetails] = useState<Record<number, StockReceiptInput>>(() => localDraft?.line.receipt_details
    ? { [localDraft.line.material]: localDraft.line.receipt_details } : {});
  const [lotCounts, setLotCounts] = useState<Record<number, Record<number, string>>>({});
  const [reason, setReason] = useState(localDraft?.reason ?? "");
  const key = useStockKey();
  const message = useStockError();
  const hasDecrease = (row: StockMaterial) => Boolean(values[row.id]) && Number(values[row.id]) < Number(row.quantity);
  function reportReceiptExpiryValidity(form: HTMLFormElement | null) {
    return form?.querySelector<HTMLInputElement>('input[type="date"]:invalid')?.reportValidity() ?? true;
  }
  function chooseReceiptMode(mode: ReceiptMode, form: HTMLFormElement | null) {
    if (mode === "quick" && !reportReceiptExpiryValidity(form)) return;
    setReceiptMode(mode);
    if (!user) return;
    try {
      localStorage.setItem(receiptPreference, mode);
    } catch {
      // Keep the selected mode for the current form.
    }
  }
  function updateDetails(rowId: Id, field: keyof StockReceiptInput, value: string) {
    setDetails(current => ({ ...current, [rowId]: { ...current[rowId], [field]: value } }));
  }
  function enteredDetails(value?: StockReceiptInput) {
    return showDetails ? Object.entries(value ?? {}).filter(([field, text]) =>
      text.trim() && (field !== "unit_cost" || canAddReceiptCost) && (field !== "supplier_name" || canAddReceiptSupplier)) : [];
  }
  const enteredLines: StockLine[] = originalRows.filter(row => values[row.id] !== undefined && values[row.id] !== "")
    .map(row => {
      const line = { material: row.id, quantity: values[row.id], revision: row.revision,
        ...(inPackages && { units_per_package: unitsPerPackage }) };
      const entered = enteredDetails(details[row.id]);
      const removals = canCountLots && hasDecrease(row) ? Object.entries(lotCounts[row.id] ?? {})
        .filter(([, quantity]) => Number(quantity) > 0)
        .map(([id, quantity]) => ({ receipt_id: Number(id), quantity })) : [];
      if (removals.length) return { ...line, lot_removals: removals };
      return entered.length ? { ...line, receipt_details: Object.fromEntries(entered) } : line;
    });
  const sameDraftInput = Boolean(localDraft && enteredLines.length === 1 &&
    JSON.stringify([localDraft.line, localDraft.reason]) ===
    JSON.stringify([{ ...enteredLines[0], revision: localDraft.line.revision }, reason]));
  // A catalog refresh is not an edit. Preserve the original command on an exact retry.
  const matchesDraft = sameDraftInput && !localDraft?.needsRefresh;
  const lines = localDraft && (awaitingReceipt || matchesDraft) ? [localDraft.line] : enteredLines;
  const needsReason = lines.some(line => line.lot_removals?.length);
  const packaged = inPackages && material ? packagedQuantity(values[material.id] ?? "", unitsPerPackage, material.unit) : null;
  const valid = lines.length > 0 && (!needsReason || Boolean(reason.trim())) && (!inPackages || packaged !== null);
  function receiptDraft(firstSentAt: number | null) {
    return {
      line: lines[0], reason, firstSentAt,
      key: matchesDraft && localDraft ? localDraft.key : key({ lines, reason }),
    };
  }
  async function storeLocally(form: HTMLFormElement | null) {
    if (staleReceipt || !reportReceiptExpiryValidity(form)) return;
    const draft = receiptDraft(null);
    setStoring(true);
    const stored = await writeReceiptDraft(draftSlot, draft);
    setStoring(false);
    setStorageError(!stored);
    if (stored) {
      setPendingStorageError(false);
      setRequireSavedAttempt(true);
      setDraftStored(true);
      setLocalDraft(draft);
    }
  }
  async function clearLocalCopy() {
    if (!(await confirm({ title: t("stock.receiptDraftClearTitle"),
      description: t("stock.receiptDraftClearDescription"), confirmLabel: t("actions.discardChanges"), tone: "warning" })).confirmed) return;
    const removed = !draftSlot || await writeReceiptDraft(draftSlot, null);
    setStorageError(!removed);
    if (!removed) return;
    setDraftLocked(false);
    setDraftStored(false);
    setRequireSavedAttempt(false);
    setPendingStorageError(false);
    setStaleReceipt(false);
    if (awaitingReceipt) onClose();
    else setLocalDraft(null);
  }
  return <FormShell title={t(`stock.${kind}`)} submitLabel={t(awaitingReceipt ? "stock.receiptRetry" : "stock.post")}
    fitVisualViewport={kind === "receipt"} dirty={Boolean(file)}
    canSubmit={valid && !storing && !draftLocked && (!material || (online && !expiredRetry && !staleReceipt))} queryKeys={["stock"]}
    localDraftSaved={draftStored && (awaitingReceipt || sameDraftInput) && !file}
    errorMessage={staleReceipt || pendingStorageError ? () =>
      t(staleReceipt ? "stock.receiptRefresh" : "stock.receiptDraftPendingUnavailable") : message} onClose={() => {
      if (storing) return;
      if (postedDocument.current && onReceiptDocument) onReceiptDocument(postedDocument.current);
      else onClose();
    }}
    save={async () => {
      const draft = material && (awaitingReceipt ? localDraft : receiptDraft(Date.now()));
      if (draft?.firstSentAt != null && Date.now() - draft.firstSentAt >= receiptRetryWindow) throw new Error(t("stock.receiptRetryExpired"));
      const generation = tokenStorage.getGeneration();
      if (draft) {
        const stored = await writeReceiptDraft(draftSlot, draft);
        if (generation !== tokenStorage.getGeneration()) throw new Error(t("stock.receiptAccessLost"));
        setStorageError(!stored);
        setPendingStorageError(requireSavedAttempt && !stored);
        if (requireSavedAttempt && !stored) throw new Error(t("stock.receiptDraftPendingUnavailable"));
        if (stored) setRequireSavedAttempt(true);
        setDraftStored(stored);
        setLocalDraft(draft);
      }
      try {
        const result = await stockApi.move(business, branch, kind, lines, reason, draft?.key ?? key({ lines, reason }));
        if (draft && generation === tokenStorage.getGeneration()) {
          await writeReceiptDraft(draftSlot, null);
          if (canPrepareFile && file && result.items.length === 1) {
            postedDocument.current = { file, receipt: result.items[0].id };
          }
        }
        return result;
      } catch (error) {
        if (draft && generation === tokenStorage.getGeneration()) {
          const { status } = normalizeAppError(error);
          if (status === 401 || status === 403 || status === 404) {
            await writeReceiptDraft(draftSlot, null);
            setLocalDraft(null);
            setDraftStored(false);
            setValues({});
            setDetails({});
            setReason("");
            showNotification({ tone: "danger", title: t("stock.receiptAccessLost"),
              description: t("stock.receiptAccessLostDetail") });
            onClose();
            void cache.invalidateQueries({ queryKey: ["stock", "context", business] });
          } else if (status === 400 || status === 422 ||
              (status === 409 && isAxiosError(error) && error.response?.data?.code === "stock_changed")) {
            const rejected = { ...draft, firstSentAt: null, needsRefresh: status === 409 };
            const stored = await writeReceiptDraft(draftSlot, rejected);
            setStorageError(!stored);
            setDraftStored(stored);
            setLocalDraft(rejected);
            if (status === 409) {
              setStaleReceipt(true);
              void cache.invalidateQueries({ queryKey: ["stock", "catalog", business, branch] });
            }
          }
        }
        if (receiptMode === "quick" && lines.some(line => line.receipt_details)) setReceiptMode("standard");
        throw error;
      }
    }}>
    {kind === "count" && <p className="text-sm text-platforma-subtle">{t("stock.countHelp")}</p>}
    {material?.requires_receipt_lot && <p className="text-sm text-platforma-subtle">{t("stock.requireReceiptLotHelp")}</p>}
    {material && <div className="space-y-2 text-sm text-platforma-subtle" role="status">
      {!online && <p>{t("stock.receiptOffline")}</p>}
      {awaitingReceipt ? <p>{t(expiredRetry ? "stock.receiptRetryExpired" : "stock.receiptUnconfirmed")}</p> :
        localDraft && (localDraft.line.revision !== material.revision
          ? <p>{t("stock.receiptDraftUpdated")}</p>
          : draftStored && sameDraftInput && <p>{t("stock.receiptDraftSaved")}</p>)}
      {storageError && <p>{t(pendingStorageError ? "stock.receiptDraftPendingUnavailable" : "stock.receiptDraftUnavailable")}</p>}
      {draftLocked && <p>{t("stock.receiptDraftLocked")}</p>}
    </div>}
    {material && <div className="flex flex-wrap gap-2">
      {!awaitingReceipt && <Button type="button" variant="secondary" disabled={!valid || draftLocked || staleReceipt} isLoading={storing}
        onClick={event => void storeLocally(event.currentTarget.form)}>
        {t("stock.receiptSaveDraft")}
      </Button>}
      {(localDraft || draftLocked) && <Button type="button" variant="ghost" disabled={storing} onClick={() => void clearLocalCopy()}>
        {t("stock.receiptDraftClear")}
      </Button>}
    </div>}
    {showDetails && <div role="group" aria-label={t("stock.receiptDetails")} className="flex flex-wrap gap-2">
      <Button type="button" variant={receiptMode === "quick" ? "primary" : "secondary"}
        aria-pressed={receiptMode === "quick"} onClick={event => chooseReceiptMode("quick", event.currentTarget.form)}>{t("stock.receiptQuick")}</Button>
      <Button type="button" variant={receiptMode === "standard" ? "primary" : "secondary"}
        aria-pressed={receiptMode === "standard"} onClick={event => chooseReceiptMode("standard", event.currentTarget.form)}>{t("stock.receiptStandard")}</Button>
      {canPrepareFile && <Button type="button" variant={receiptMode === "advanced" ? "primary" : "secondary"}
        aria-pressed={receiptMode === "advanced"} onClick={event => chooseReceiptMode("advanced", event.currentTarget.form)}>{t("stock.receiptAdvanced")}</Button>}
    </div>}
    {showDetails && receiptMode === "quick" && Object.values(details).some(value => enteredDetails(value).length) &&
      <p className="text-sm text-platforma-subtle">{t("stock.receiptDetailsKept")}</p>}
    {material && <label className="flex min-h-11 items-center gap-2 text-sm">
      <input type="checkbox" checked={inPackages} disabled={awaitingReceipt} onChange={event => setInPackages(event.target.checked)} />
      {t("stock.receiptInPackages")}
    </label>}
    <div className="max-h-[50vh] space-y-3 overflow-y-auto">
      {originalRows.map(row => <div key={row.id} className="grid gap-2 border-b border-platforma-border pb-3 sm:grid-cols-2 sm:items-end">
        <div><span className="font-medium">{row.name}</span><p className="text-sm text-platforma-subtle">{t("management.stock.quantity")} {stockAmount(row.quantity, language)} {t(`stock.unit.${row.unit}`)}</p></div>
        <Input label={`${t(inPackages ? "stock.packageCount" : kind === "count" ? "stock.actual" : "stock.incoming")} · ${row.name}`}
          type="number" min={kind === "count" ? "0" : inPackages ? "1" : quantityStep(row.unit)}
          step={inPackages ? "1" : quantityStep(row.unit)} max={inPackages ? "999999999" : "999999999.999"} readOnly={awaitingReceipt}
          value={values[row.id] ?? ""} onChange={event => setValues(current => ({ ...current, [row.id]: event.target.value }))} />
        {inPackages && <div className="min-w-0 space-y-1 sm:col-span-2">
          <Input label={t("stock.unitsPerPackage", { unit: t(`stock.unit.${row.unit}`) })} type="number"
            min={quantityStep(row.unit)} step={quantityStep(row.unit)} max="999999999.999" required readOnly={awaitingReceipt}
            value={unitsPerPackage} onChange={event => setUnitsPerPackage(event.target.value)} />
          {packaged !== null ? <p className="text-sm" role="status">{t("stock.packagedReceiptTotal", {
            amount: stockAmount(packaged, language), unit: t(`stock.unit.${row.unit}`),
          })}</p> : unitsPerPackage && values[row.id] && <p className="text-sm text-platforma-subtle" role="status">{t("stock.error.stock_packaging_factor")}</p>}
        </div>}
        {canCountLots && hasDecrease(row) && <CountLotFields business={business} branch={branch} material={row}
          counts={lotCounts[row.id]} setCount={(lot, quantity) => setLotCounts(current => ({
            ...current, [row.id]: { ...current[row.id], [lot]: quantity },
          }))} />}
        {showDetails && receiptMode !== "quick" &&
          <div className="grid min-w-0 gap-3 sm:col-span-2 sm:grid-cols-2">
            {canAddReceiptSupplier && <Input label={t("stock.receiptSupplier")} maxLength={80}
              value={details[row.id]?.supplier_name ?? ""} readOnly={awaitingReceipt}
              onChange={event => updateDetails(row.id, "supplier_name", event.target.value)} />}
            <Input label={t("stock.lotCode")} maxLength={80} value={details[row.id]?.lot_code ?? ""} readOnly={awaitingReceipt}
              onChange={event => updateDetails(row.id, "lot_code", event.target.value)} />
            <Input label={t("stock.expiresOn")} type="date" value={details[row.id]?.expires_on ?? ""} readOnly={awaitingReceipt}
              onChange={event => updateDetails(row.id, "expires_on", event.target.value)} />
            {canAddReceiptCost && <Input label={`${inPackages ? t("stock.packageUnitCost", { unit: t(`stock.unit.${row.unit}`) }) : t("stock.unitCost")} (KZT)`} type="number" min="0" max="9999999999.9999" step="0.0001" readOnly={awaitingReceipt}
              value={details[row.id]?.unit_cost ?? ""} onChange={event => updateDetails(row.id, "unit_cost", event.target.value)} />}
          </div>}
      </div>)}
    </div>
    <Input label={t("stock.reason")} required={needsReason} value={reason} maxLength={250} readOnly={awaitingReceipt} onChange={event => setReason(event.target.value)} />
    {canPrepareFile && (receiptMode === "advanced" || file) && <div className="space-y-2">
      {receiptMode === "advanced" && <>
        <StockReceiptCamera key={cameraVersion} onPhoto={photo => {
          if (fileInput.current) fileInput.current.value = "";
          setFile(photo);
        }} />
        <Input ref={fileInput} label={t("stock.receiptFiles.file")} type="file"
          onChange={event => {
            setCameraVersion(current => current + 1);
            setFile(event.currentTarget.files?.[0]);
          }} />
      </>}
      {file && <p className="break-all text-sm">{t("stock.receiptFiles.selected", { name: file.name })}</p>}
      <p className="text-sm text-platforma-subtle">{t("stock.receiptFiles.afterPost")}</p>
      {file && <Button type="button" variant="ghost" onClick={() => {
        if (fileInput.current) fileInput.current.value = "";
        setFile(undefined);
      }}>{t("stock.receiptFiles.removeSelection")}</Button>}
    </div>}
  </FormShell>;
}

function CountLotFields({ business, branch, material, counts, setCount }: {
  business: Id; branch: Id; material: StockMaterial; counts?: Record<number, string>;
  setCount: (id: Id, value: string) => void;
}) {
  const { t, language } = useI18n();
  const [cursors, setCursors] = useState([0]);
  const cursor = cursors.at(-1) ?? 0;
  const query = useQuery({
    queryKey: ["stock", "count-lots", business, branch, material.id, cursor],
    queryFn: ({ signal }) => stockApi.countLots(business, branch, material.id, cursor, signal),
    retry: false,
  });
  if (query.isPending) return <LoadingState />;
  if (query.error) return <ErrorState error={query.error} onReadRetry={() => query.refetch()} />;
  if (!query.data?.items.length && !cursor) return null;
  return <fieldset className="min-w-0 space-y-2 sm:col-span-2">
    <legend className="text-sm font-medium">{t("stock.countLots")}</legend>
    {query.data?.items.map(lot => <Input key={lot.receipt_id}
      label={`${lot.lot_code || t("stock.receiptReference", { id: lot.receipt_id })} · ${stockAmount(lot.quantity, language)} ${t(`stock.unit.${material.unit}`)}`}
      type="number" min="0" max={lot.quantity} step={quantityStep(material.unit)}
      value={counts?.[lot.receipt_id] ?? ""} onChange={event => setCount(lot.receipt_id, event.target.value)} />)}
    <CursorButtons cursors={cursors} next={query.data?.next ?? null}
      previousPage={() => setCursors(current => current.slice(0, -1))}
      nextPage={after => setCursors(current => [...current, after])} />
  </fieldset>;
}

export function MovementList({ items, timezone, materialId, visit = false, onReturn, onLotHistory, receiptActions }: {
  items: StockMovement[]; timezone?: string; materialId?: Id; visit?: boolean; onReturn?: (item: StockMovement) => void;
  onLotHistory?: (id: Id, code: string | null) => void;
  receiptActions?: (item: StockMovement) => ReactNode;
}) {
  const { t, language } = useI18n();
  if (!items.length) return <p className="text-sm text-platforma-subtle">{t(visit ? "stock.noVisit" : "stock.noHistory")}</p>;
  const lotButton = (id: Id, code: string | null) => <button type="button"
    className="platforma-focus-ring min-h-11 text-start text-platforma-text underline underline-offset-4"
    onClick={() => onLotHistory?.(id, code)}>{t("stock.lotMovementHistory", { id })}</button>;
  return <ul className="divide-y divide-platforma-border">
    {items.map(item => <li key={item.id} className="flex flex-wrap items-start justify-between gap-2 py-3 text-sm">
      <div className="min-w-0 break-words">
        <p className="font-medium">{visit ? item.name : t(`stock.kind.${item.kind}`)}</p>
        <p className="text-platforma-subtle">{formatDateTime(item.created_at, timezone, true, language)}{item.actor && ` · ${item.actor}`}</p>
        {item.kind === "return" && <p className="text-platforma-subtle">
          {visit && t("stock.kind.return")}
          {visit && item.source_movement && " · "}
          {item.source_movement && t("stock.returnFrom", { id: item.source_movement })}
        </p>}
        {item.reason && <p className="text-platforma-subtle">{item.reason}</p>}
        {item.transfer_origin && materialId !== undefined && <Link
          className="platforma-focus-ring inline-flex min-h-11 items-center text-platforma-text underline underline-offset-4"
          to={stockMovementHref(item.transfer_origin.branch, materialId, item.transfer_origin.receipt, item.transfer_origin.receipt)}>
          {t("stock.transferOriginReceipt", { id: item.transfer_origin.receipt })}
        </Link>}
        {item.receipt_packaging && <p className="text-platforma-subtle">{t("stock.packagingRecorded", {
          count: stockAmount(String(item.receipt_packaging.package_count), language),
          factor: stockAmount(item.receipt_packaging.units_per_package, language), unit: t(`stock.unit.${item.unit}`),
        })}</p>}
        {item.receipt_details && <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-platforma-subtle">
          {item.receipt_details.supplier_name !== undefined && <>
            <dt>{t("stock.receiptSupplier")}</dt>
            <dd className="break-words">{item.receipt_details.supplier_name ?? t("stock.detailUnknown")}
              {item.supplier_clarified && <div>{t("stock.supplierClarification.recorded")}</div>}
            </dd>
          </>}
          <dt>{t("stock.lotCode")}</dt><dd className="break-words">{item.receipt_details.lot_code ?? t("stock.detailUnknown")}
            {onLotHistory && item.lot_receipt_id != null && <div>{lotButton(item.lot_receipt_id, item.receipt_details.lot_code)}</div>}
            {item.lot_code_clarified && <div>{t("stock.lotClarification.recorded")}</div>}
          </dd>
          <dt>{t("stock.expiresOn")}</dt><dd>{item.receipt_details.expires_on
            ? formatDate(item.receipt_details.expires_on, "UTC", language) : t("stock.detailUnknown")}
            {item.expiry_clarified && <div>{t("stock.expiryClarification.recorded")}</div>}
          </dd>
          {item.receipt_opening && <>
            <dt>{t("stock.receiptOpening.openedOn")}</dt><dd>{formatDate(item.receipt_opening.opened_on, "UTC", language)}</dd>
            <dt>{t("stock.receiptOpening.originalExpiry")}</dt><dd>{formatDate(item.receipt_opening.original_expires_on, "UTC", language)}</dd>
            <dt>{t("stock.receiptOpening.usableThrough")}</dt><dd>{formatDate(item.receipt_opening.usable_through, "UTC", language)}</dd>
            <dt>{t("stock.receiptOpening.source")}</dt><dd className="break-words">{item.receipt_opening.source}</dd>
          </>}
          {item.receipt_details.unit_cost !== undefined && <>
            <dt>{t("stock.unitCost")}</dt><dd>{item.receipt_details.unit_cost !== null && item.receipt_details.currency
              ? new Intl.NumberFormat(language, { style: "currency", currency: item.receipt_details.currency, maximumFractionDigits: 4 }).format(Number(item.receipt_details.unit_cost))
              : t("stock.detailUnknown")}</dd>
          </>}
        </dl>}
        {Boolean(item.lot_allocations?.length) && <ul className="mt-2 space-y-1 text-platforma-subtle">
          {item.lot_allocations?.map(lot => <li key={lot.receipt_id ?? "untracked"}>
            {lot.lot_code || (lot.receipt_id ? t("stock.receiptReference", { id: lot.receipt_id }) : t("stock.untrackedLot"))}
            {" · "}{stockAmount(lot.quantity, language)} {t(`stock.unit.${item.unit}`)}
            {onLotHistory && lot.receipt_id != null && <div>{lotButton(lot.receipt_id, lot.lot_code)}</div>}
          </li>)}
        </ul>}
        {item.cost_status && <p className="mt-2 text-platforma-subtle" data-testid="stock-consumption-cost">
          {t(`stock.consumptionCost.${item.cost_status}`)}
          {item.recorded_cost != null && <span className="ml-2 font-medium tabular-nums">
            {new Intl.NumberFormat(language, { style: "currency", currency: "KZT", maximumFractionDigits: 7 }).format(Number(item.recorded_cost))}
          </span>}
        </p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="tabular-nums">
          {(!visit || item.kind === "return") && Number(item.lot_delta ?? item.delta) > 0 ? "+" : ""}
          {stockAmount(visit ? String(Math.abs(Number(item.delta))) : (item.lot_delta ?? item.delta), language)} {t(`stock.unit.${item.unit}`)}
        </span>
        {onReturn && item.kind === "consumption" && item.lot_allocations?.some(lot => lot.receipt_id !== null) &&
          <Button type="button" variant="secondary" onClick={() => onReturn(item)}>{t("stock.returnMaterial")}</Button>}
      </div>
      {item.kind === "receipt" && receiptActions && receiptActions(item)}
    </li>)}
  </ul>;
}

export function CursorButtons({ cursors, next, previousPage, nextPage }: { cursors: number[]; next: number | null; previousPage: () => void; nextPage: (cursor: number) => void }) {
  const { t } = useI18n();
  return cursors.length > 1 || next !== null ? <div className="flex flex-wrap justify-end gap-2">
    <Button type="button" variant="secondary" disabled={cursors.length === 1} onClick={previousPage}>{t("management.stock.previous")}</Button>
    <Button type="button" variant="secondary" disabled={next === null} onClick={() => next !== null && nextPage(next)}>{t("management.stock.next")}</Button>
  </div> : null;
}
