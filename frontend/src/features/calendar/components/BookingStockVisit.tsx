import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { normalizeAppError } from "../../../api/appError";
import type { BookingPreparation } from "../../../api/bookingPreparation";
import { stockApi, type StockMaterial, type StockMovement } from "../../../api/stock";
import { Button } from "../../../components/ui/Button";
import { ErrorState, LoadingState } from "../../../components/ui/StateViews";
import { useI18n } from "../../../lib/i18n";
import { useActionConfirm } from "../../../components/actions/ActionConfirmProvider";
import { DraftGuard } from "../../../components/actions/DraftGuard";
import { Modal } from "../../../components/ui/Modal";
import { CursorButtons, MovementList, useStockError, useStockKey } from "../../management/StockForms";
import { VisitReceiptLotPicker, type PickedStock } from "../../management/VisitStockPanel";
import { VisitStockReturnEditor } from "../../management/VisitStockReturnEditor";
import { BookingMaterials, MaterialQuantities } from "./BookingMaterials";

type Scope = { business: number; branch: number; branchName: string; appointment: number };
type VisitProps = Scope & {
  canReadCatalog: boolean; upcoming: boolean; timezone?: string;
  preparation?: BookingPreparation["materials"]; discardPreparation?: ReactNode;
  onPreparationUsed: () => void; onDirtyChange: (value: boolean) => void; onPendingChange: (value: boolean) => void;
};

export function BookingStockVisit(props: VisitProps) {
  const { business, appointment, branch, timezone, preparation, onDirtyChange, onPendingChange } = props;
  const [cursors, setCursors] = useState([0]);
  const [returning, setReturning] = useState<StockMovement>();
  const [selectionDirty, setSelectionDirty] = useState(false);
  const [returnDirty, setReturnDirty] = useState(false);
  useEffect(() => {
    onDirtyChange(selectionDirty || returnDirty);
    return () => onDirtyChange(false);
  }, [selectionDirty, returnDirty, onDirtyChange]);
  const cursor = cursors.at(-1) || undefined;
  const history = useQuery({
    queryKey: ["stock", "visit", business, appointment, cursor ?? 0],
    queryFn: ({ signal }) => stockApi.visit(business, appointment, cursor, signal), retry: false,
  });
  if (history.isPending) return <LoadingState />;
  if (history.error) return <ErrorState inFlow error={history.error} onReadRetry={() => history.refetch()} />;
  const { items, next, can_consume, can_return } = history.data;
  return <>
    <VisitSelection key={`${branch}:${preparation?.token ?? ""}`} {...props} onDirtyChange={setSelectionDirty} canConsume={can_consume}
      onPosted={() => setCursors([0])} history={items.length || cursor ? <>
        <MovementList items={items} timezone={timezone} visit onReturn={can_return ? setReturning : undefined} />
        <CursorButtons cursors={cursors} next={next} previousPage={() => setCursors(cursors.slice(0, -1))}
          nextPage={value => setCursors([...cursors, value])} />
      </> : null} />
    {returning && <VisitStockReturnEditor business={business} appointment={appointment} movement={returning}
      onClose={() => setReturning(undefined)} onDirtyChange={setReturnDirty} onPendingChange={onPendingChange} />}
  </>;
}

function VisitSelection({ business, branch, appointment, branchName, preparation, canConsume, upcoming, canReadCatalog,
  onPosted, onPreparationUsed, discardPreparation, onDirtyChange, onPendingChange, history }: VisitProps & {
  canConsume: boolean; onPosted: () => void; history: ReactNode;
}) {
  const { t } = useI18n();
  const [changes, setChanges] = useState<PickedStock>();
  const [separate, setSeparate] = useState(false);
  const [review, setReview] = useState(false);
  const saved = preparation?.available && !separate ? preparation : undefined;
  const picked = changes ?? saved?.items ?? [];
  const dirty = changes !== undefined;
  const makeKey = useStockKey();
  useEffect(() => {
    onDirtyChange(dirty);
    return () => onDirtyChange(false);
  }, [dirty, onDirtyChange]);

  return <>
    <BookingMaterials business={business} branch={branch} branchName={branchName}
      appointment={canConsume ? appointment : undefined} catalog={canConsume || canReadCatalog}
      picked={picked} onChange={canConsume ? setChanges : undefined}
      notice={<>
        {preparation && !preparation.available && <p role="status">{t("medical.booking.saved.stockUnavailable")}</p>}
        {saved?.kit && <small>{t("stock.kit.versionLabel", { name: saved.kit.name, version: saved.kit.revision })}</small>}
        {!picked.length && <p className="bk-empty">{t(canConsume ? "booking.stock.pickHint" :
          upcoming ? "booking.stock.later" : "booking.stock.unavailable")}</p>}
        {!canConsume && !!picked.length && <small>{t("medical.booking.draft.stockPreparationWaiting")}</small>}
      </>}
      actions={((canConsume && (picked.length > 0 || preparation?.available || dirty)) || discardPreparation) && <div className="flex flex-wrap items-center gap-2">
        {canConsume && picked.length > 0 && <Button onClick={() => setReview(true)}>{t("stock.consume")}</Button>}
        {canConsume && preparation?.available && !dirty && <Button variant="secondary" onClick={() => setSeparate(!separate)}>
          {t(separate ? "booking.stock.restore" : "booking.stock.separate")}
        </Button>}
        {dirty && <Button variant="secondary" onClick={() => setChanges(undefined)}>{t("common.cancel")}</Button>}
        {!separate && discardPreparation}
      </div>} history={history} />
    {review && canConsume && <StockReview business={business} branch={branch} branchName={branchName}
      appointment={appointment} initial={picked} token={saved?.token} makeKey={makeKey}
      onPendingChange={onPendingChange} close={posted => {
        setReview(false);
        if (!posted) return;
        setChanges(undefined);
        setSeparate(false);
        onPosted();
        if (saved) onPreparationUsed();
      }} />}
  </>;
}

// The visit catalogue is the authority for usable stock, including mandatory lots.
// Stop paging once all selected IDs are found. Missing items have no available stock.
async function currentStock(business: number, appointment: number, ids: number[], signal: AbortSignal) {
  const remaining = new Set(ids);
  const rows = new Map<number, StockMaterial>();
  let cursor = 0;
  do {
    const page = await stockApi.available(business, appointment, "", cursor, signal);
    for (const item of page.items) if (remaining.delete(item.id)) rows.set(item.id, item);
    cursor = page.next ?? 0;
  } while (cursor && remaining.size);
  return rows;
}

function StockReview({ business, appointment, branchName, initial, token, onPendingChange, close, makeKey }: Scope & {
  initial: PickedStock; token?: string; onPendingChange: VisitProps["onPendingChange"];
  close: (posted: boolean) => void; makeKey: ReturnType<typeof useStockKey>;
}) {
  const { t } = useI18n();
  const cache = useQueryClient();
  const [draft, setDraft] = useState(initial);
  const formId = useId();
  const confirm = useActionConfirm();
  const posted = useRef(false);
  const submitting = useRef(false);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<unknown>();
  const message = useStockError();
  const ids = initial.map(item => item.material.id);
  const stock = useQuery({
    queryKey: ["stock", "booking-review", business, appointment, ids],
    queryFn: ({ signal }) => currentStock(business, appointment, ids, signal),
    gcTime: 0, retry: false, refetchOnWindowFocus: false,
  });
  const picked = draft.map(row => ({
    ...row,
    material: stock.data?.get(row.material.id) ?? {
      ...row.material, quantity: "0", numbered_quantity: "0", quantity_without_expired_lots: "0",
    },
  }));
  const canSubmit = !!stock.data && !stock.error && !stock.isFetching && picked.length > 0 &&
    picked.every(({ material, quantity, confirmedLot }) => Number(quantity) > 0 && Number(quantity) <= Number(material.quantity)
      && (!material.requires_receipt_lot || (confirmedLot && Number(quantity) <= Number(confirmedLot.quantity))));
  const refreshable = (error: unknown) => {
    const parsed = normalizeAppError(error);
    return parsed.code !== "booking_preparation_changed" && (parsed.status === 409 ||
      Object.values(parsed.fieldErrors).flat().some(value => ["stock_insufficient", "stock_confirmed_lot_unavailable"].includes(value)));
  };
  const cancel = async () => {
    if (submitting.current) return;
    if (draft !== initial && !(await confirm({ title: t("taskWorkspace.discardTitle"),
      description: t("actions.discardDescription"), cancelLabel: t("booking.stay"),
      confirmLabel: t("taskWorkspace.discard"), tone: "warning" })).confirmed) return;
    close(false);
  };
  const submit = async () => {
    if (!canSubmit || submitting.current) return;
    submitting.current = true;
    setPending(true);
    onPendingChange(true);
    setFailure(undefined);
    const lines = picked.map(({ material, quantity, confirmedLot }) => ({
      material: material.id, quantity, revision: material.revision,
      ...(confirmedLot ? { confirmed_receipt: confirmedLot.receipt_id } : {}),
    }));
    try {
      await stockApi.consume(business, appointment, lines, makeKey({ appointment, token, lines }), token);
      posted.current = true;
      await cache.invalidateQueries({ queryKey: ["stock"] });
      close(true);
    } catch (error) {
      setFailure(error);
      if (refreshable(error)) {
        setDraft(current => current.map(({ material, quantity }) => ({ material, quantity })));
        await cache.invalidateQueries({ queryKey: ["stock"] });
      }
    } finally {
      submitting.current = posted.current;
      setPending(false);
      onPendingChange(false);
    }
  };
  return <Modal open title={t("booking.stock.review")} className="bm-confirm" backdropClassName="p-3" fitVisualViewport
    onClose={() => void cancel()} closeOnBackdrop={false}
    footer={<div className="flex flex-wrap items-center justify-between gap-1.5">
      <Button type="button" variant="secondary" disabled={pending} onClick={() => void cancel()}>{t("booking.cancelEntry")}</Button>
      <Button type="submit" form={formId} isLoading={pending} disabled={!canSubmit || pending}>{t("stock.consume")}</Button>
    </div>}>
    <DraftGuard dirty={draft !== initial} pending={pending} saved={posted} />
    <form id={formId} onSubmit={event => { event.preventDefault(); event.stopPropagation(); void submit(); }}>
      <fieldset disabled={pending} className="min-w-0 booking-materials bm-review">
        {!!failure && (refreshable(failure)
          ? <p role="alert" className="bm-short">{t("booking.stock.check")}</p>
          : <ErrorState inFlow error={failure} message={normalizeAppError(failure).code === "booking_preparation_changed"
            ? t("medical.booking.saved.preparationChanged") : message(failure)} />)}
        <strong>{t("booking.stock.warehouse", { branch: branchName })}</strong>
        <small>{t("booking.stock.actual")}</small>
        {stock.isPending ? <LoadingState /> : stock.error ? <ErrorState inFlow error={stock.error} onReadRetry={() => stock.refetch()} /> : <>
          <MaterialQuantities picked={picked} onChange={setDraft} review />
          {picked.map(({ material, confirmedLot }) => material.requires_receipt_lot && <VisitReceiptLotPicker
            key={material.id} business={business} appointment={appointment} material={material} selection={confirmedLot} disabled={pending}
            select={lot => setDraft(picked.map(row => row.material.id === material.id ? { ...row, confirmedLot: lot } : row))} />)}
        </>}
      </fieldset>
    </form>
  </Modal>;
}
