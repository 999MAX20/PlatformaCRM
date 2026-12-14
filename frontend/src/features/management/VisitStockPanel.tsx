import { useQuery } from "@tanstack/react-query";
import { Plus, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { normalizeAppError } from "../../api/appError";
import { stockApi, type StockKitIdentity, type StockLine, type StockMaterial, type StockMovement, type VisitReceiptLot } from "../../api/stock";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { Select } from "../../components/ui/Select";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { useDebouncedValue } from "../../hooks/useDebouncedValue";
import { formatDate } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";
import { FormShell } from "./FormShell";
import { CursorButtons, MovementList, quantityStep, stockAmount, useStockError, useStockKey } from "./StockForms";
import { VisitStockReturnEditor } from "./VisitStockReturnEditor";

type VisitProps = { business: Id; appointment: Id; timezone?: string };
type DraftState = { onDirtyChange: (dirty: boolean) => void; onPendingChange: (pending: boolean) => void };
export type PickedStock = { material: StockMaterial; quantity: string; confirmedLot?: VisitReceiptLot }[];

export function VisitStockPanel({ business, appointment, timezone, onDirtyChange, onPendingChange, showUnavailable = false, hideEmpty, preparation, discardPreparation, onPreparationUsed }: VisitProps & DraftState & {
  hideEmpty?: boolean;
  showUnavailable?: boolean; preparation?: { token: string; available: boolean; items: PickedStock; kit?: StockKitIdentity };
  discardPreparation?: ReactNode; onPreparationUsed?: () => void;
}) {
  const { t, language } = useI18n();
  const [editor, setEditor] = useState<{ picked?: PickedStock; token?: string } | null>(null);
  const [returning, setReturning] = useState<StockMovement>();
  const [cursors, setCursors] = useState([0]);
  const query = useQuery({ queryKey: ["stock", "visit", business, appointment, cursors.at(-1)],
    queryFn: ({ signal }) => stockApi.visit(business, appointment, cursors.at(-1) || undefined, signal), retry: false });
  const status = query.error && normalizeAppError(query.error).status;
  if (status === 403 || status === 404) return showUnavailable
    ? <ErrorState inFlow error={query.error} onReadRetry={() => query.refetch()} /> : null;
  if (hideEmpty && !query.error && query.data && !query.data.can_consume && !query.data.items.length &&
    !preparation && !editor && !returning && cursors.length === 1) return null;
  return <section className="entity-page-section space-y-3">
    <header className="flex flex-wrap items-center justify-between gap-2"><h2>{t("stock.used")}</h2>
      {query.data?.can_consume && <div className="flex flex-wrap gap-2">
        {preparation?.available && <Button variant="secondary" onClick={() => setEditor({ picked: preparation.items, token: preparation.token })}>{t("medical.booking.draft.openStockPreparation")}</Button>}
        <Button variant="secondary" onClick={() => setEditor({})}><Plus size={16} aria-hidden />{t("stock.consume")}</Button>
      </div>}
    </header>
    {preparation && <div className="flex flex-wrap items-start justify-between gap-2 rounded-card bg-surface-muted p-4 text-sm">
      <div className="min-w-0 space-y-1 break-words">
        {!preparation.available ? <p role="status">{t("medical.booking.saved.stockUnavailable")}</p> : <>
          {preparation.kit && <p className="font-medium">{t("stock.kit.versionLabel", {
            name: preparation.kit.name, version: preparation.kit.revision,
          })}</p>}
          {!query.data?.can_consume && <p role="status" className="text-platforma-subtle">{t("medical.booking.draft.stockPreparationWaiting")}</p>}
          <ul>{preparation.items.map(item => <li key={item.material.id}>
            {item.material.name}{item.quantity && ` · ${stockAmount(item.quantity, language)} ${t(`stock.unit.${item.material.unit}`)}`}
          </li>)}</ul>
        </>}
      </div>
      {discardPreparation}
    </div>}
    {query.isPending ? <LoadingState /> : query.error ? <ErrorState error={query.error} onReadRetry={() => query.refetch()} /> : <>
      <MovementList items={query.data?.items || []} timezone={timezone} visit
        onReturn={query.data?.can_return ? setReturning : undefined} />
      <CursorButtons cursors={cursors} next={query.data?.next ?? null} previousPage={() => setCursors(current => current.slice(0, -1))} nextPage={cursor => setCursors(current => [...current, cursor])} />
    </>}
    {editor && <VisitStockEditor business={business} appointment={appointment} initialPicked={editor.picked} preparationToken={editor.token}
      onClose={() => { if (editor.token) onPreparationUsed?.(); setEditor(null); }} onDirtyChange={onDirtyChange} onPendingChange={onPendingChange} />}
    {returning && <VisitStockReturnEditor business={business} appointment={appointment} movement={returning}
      onClose={() => setReturning(undefined)} onDirtyChange={onDirtyChange} onPendingChange={onPendingChange} />}
  </section>;
}

function VisitStockEditor({ business, appointment, initialPicked, preparationToken, onClose, onDirtyChange, onPendingChange }: VisitProps & DraftState & {
  initialPicked?: PickedStock; preparationToken?: string; onClose: () => void;
}) {
  const { t } = useI18n();
  const [picked, setPicked] = useState<PickedStock>(initialPicked || []);
  const makeKey = useStockKey();
  const errorMessage = useStockError();
  const lines: StockLine[] = picked.map(({ material, quantity, confirmedLot }) => ({
    material: material.id, revision: material.revision, quantity,
    ...(confirmedLot ? { confirmed_receipt: confirmedLot.receipt_id } : {}),
  }));
  return <FormShell title={t("stock.consume")} submitLabel={t("stock.post")} dirty={picked.length > 0}
    canSubmit={picked.length > 0 && picked.every(({ material, quantity, confirmedLot }) =>
      Boolean(quantity) && (!material.requires_receipt_lot || confirmedLot !== undefined))}
    onClose={onClose} onDirtyChange={onDirtyChange} onPendingChange={onPendingChange} queryKeys={["stock"]}
    errorMessage={error => normalizeAppError(error).code === "booking_preparation_changed" ? t("medical.booking.saved.preparationChanged") : errorMessage(error)} save={async () => {
      await stockApi.consume(business, appointment, lines, makeKey(lines), preparationToken);
    }}>
    <VisitStockPicker business={business} scope={{ appointment }} picked={picked} onChange={setPicked} />
  </FormShell>;
}

export function VisitStockPicker({ business, scope, picked, onChange, disabled = false }: {
  business: Id; scope: { appointment: Id } | { branch: Id }; picked: PickedStock;
  onChange: (picked: PickedStock) => void; disabled?: boolean;
}) {
  const { t, language } = useI18n();
  const [term, setTerm] = useState("");
  const [cursors, setCursors] = useState([0]);
  const search = useDebouncedValue(term.trim(), 300);
  const cursor = cursors.at(-1) ?? 0;
  const query = useQuery({ queryKey: ["stock", "visit-picker", business, scope, search, cursor], retry: false,
    queryFn: ({ signal }) => "appointment" in scope ? stockApi.available(business, scope.appointment, search, cursor, signal)
      : stockApi.list(business, scope.branch, search, "", cursor, signal) });
  const catalog = <>
    <Input label={t("stock.search")} maxLength={128} value={term} disabled={disabled} onChange={event => { setTerm(event.target.value); setCursors([0]); }} />
    {query.isPending ? <LoadingState /> : query.error ? <ErrorState error={query.error} onReadRetry={() => query.refetch()} /> : <>
      <div className="max-h-48 space-y-1 overflow-auto">
        {query.data?.items.map(material => <Button key={material.id} type="button" variant="ghost" className="w-full justify-start"
          disabled={disabled || Number(material.quantity) <= 0 || picked.length >= 50 || picked.some(entry => entry.material.id === material.id)}
          onClick={() => onChange([...picked, { material, quantity: "" }])}>
          <Plus size={14} aria-hidden />{material.name} · {stockAmount(material.quantity, language)} {t(`stock.unit.${material.unit}`)}
        </Button>)}
      </div>
      {!query.data?.items.length && <p className="text-sm text-platforma-subtle">{t("stock.noAvailable")}</p>}
      <CursorButtons cursors={cursors} next={query.data?.next ?? null} previousPage={() => setCursors(current => current.slice(0, -1))} nextPage={cursor => setCursors(current => [...current, cursor])} />
    </>}
  </>;
  const lines = <>
    {picked.map(({ material, quantity, confirmedLot }) => <div key={material.id} className="flex items-end gap-2">
      <div className="min-w-0 flex-1 space-y-2">
        {material.requires_receipt_lot && "appointment" in scope && <VisitReceiptLotPicker
          business={business} appointment={scope.appointment} material={material} selection={confirmedLot} disabled={disabled}
          select={lot => onChange(picked.map(item => item.material.id === material.id ? { ...item, confirmedLot: lot } : item))} />}
        <Input label={`${material.name} · ${t(`stock.unit.${material.unit}`)}`} type="number" required
          min={quantityStep(material.unit)} step={quantityStep(material.unit)} max={confirmedLot?.quantity ?? material.quantity}
          value={quantity} disabled={disabled}
          onChange={event => onChange(picked.map(item => item.material.id === material.id ? { ...item, quantity: event.target.value } : item))} />
      </div>
      <Button type="button" variant="ghost" disabled={disabled} aria-label={`${t("stock.removeLine")} · ${material.name}`} onClick={() => onChange(picked.filter(item => item.material.id !== material.id))}><X size={18} aria-hidden /></Button>
    </div>)}
  </>;
  if ("appointment" in scope) return <>{catalog}{lines}</>;
  return <div className="bk-dual bk-stock">
    <section className="space-y-2"><h3>{t("booking.materialsCatalog")}</h3>{catalog}</section>
    <section className="space-y-2"><h3>{t("booking.selectedMaterials")} · {picked.length}</h3>
      {picked.length ? lines : <p className="bk-empty">{t("booking.noMaterials")}</p>}
    </section>
  </div>;
}

export function VisitReceiptLotPicker({ business, appointment, material, selection, disabled, select }: {
  business: Id; appointment: Id; material: StockMaterial; selection?: VisitReceiptLot; disabled: boolean;
  select: (lot: VisitReceiptLot | undefined) => void;
}) {
  const { t, language } = useI18n();
  const [cursors, setCursors] = useState([0]);
  const after = cursors.at(-1) ?? 0;
  const query = useQuery({ queryKey: ["stock", "visit-receipt-lots", business, appointment, material.id, after],
    queryFn: ({ signal }) => stockApi.visitReceiptLots(business, appointment, material.id, after, signal), retry: false });
  if (query.isPending) return <LoadingState />;
  if (query.error) return <ErrorState inFlow error={query.error} onReadRetry={() => query.refetch()} />;
  const lots = query.data.items;
  if (!lots.length && !after) return <p className="text-sm text-platforma-subtle">{t("stock.noNumberedLots")}</p>;
  return <div className="space-y-2">
    <Select label={`${t("stock.confirmReceiptLot")} · ${material.name}`} value={selection ? String(selection.receipt_id) : ""}
      disabled={disabled} onChange={event => select(lots.find(lot => String(lot.receipt_id) === event.target.value))}
      options={[{ value: "", label: t("stock.chooseReceiptLot") }, ...lots.map(lot => ({
        value: String(lot.receipt_id),
        label: [lot.lot_code, t("stock.receiptReference", { id: lot.receipt_id }), stockAmount(lot.quantity, language),
          lot.expires_on && formatDate(lot.expires_on, "UTC", language)].filter(Boolean).join(" · "),
      }))]} />
    <CursorButtons cursors={cursors} next={query.data.next}
      previousPage={() => { select(undefined); setCursors(current => current.slice(0, -1)); }}
      nextPage={cursor => { select(undefined); setCursors(current => [...current, cursor]); }} />
  </div>;
}
