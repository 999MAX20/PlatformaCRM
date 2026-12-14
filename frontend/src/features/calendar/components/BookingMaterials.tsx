import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronUp, Minus, Plus, Trash2 } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { stockApi, type StockMaterial } from "../../../api/stock";
import { ErrorState, LoadingState } from "../../../components/ui/StateViews";
import { useDebouncedValue } from "../../../hooks/useDebouncedValue";
import { useI18n } from "../../../lib/i18n";
import { CursorButtons, quantityStep, stockAmount } from "../../management/StockForms";
import type { PickedStock } from "../../management/VisitStockPanel";
import "./bookingMaterials.css";

type Selection = { picked: PickedStock; onChange?: (items: PickedStock) => void; disabled?: boolean };

function available(material: StockMaterial) {
  return (material.requires_receipt_lot && material.numbered_quantity) || material.quantity_without_expired_lots || material.quantity;
}

function StockCatalog({ business, branch, appointment, picked, disabled, onChange }: Selection & {
  business: number; branch: number; appointment?: number;
}) {
  const { t, language } = useI18n();
  const [term, setTerm] = useState("");
  const [cursors, setCursors] = useState([0]);
  const search = useDebouncedValue(term.trim(), 300);
  const cursor = cursors.at(-1) ?? 0;
  const catalog = useQuery({
    queryKey: ["stock", "booking-materials", business, branch, appointment, search, cursor],
    queryFn: ({ signal }) => appointment
      ? stockApi.available(business, appointment, search, cursor, signal)
      : stockApi.list(business, branch, search, "", cursor, signal),
    retry: false, gcTime: 0,
  });
  const current = term.trim() === search;
  return <>
    <label className="bm-search"><span>{t("booking.stock.search")}</span>
      <input type="search" value={term} disabled={disabled} placeholder={t("booking.stock.name")} maxLength={128}
        onChange={event => { setTerm(event.target.value); setCursors([0]); }} />
    </label>
    {!current || catalog.isPending ? <LoadingState /> : catalog.error
      ? <ErrorState inFlow error={catalog.error} onReadRetry={() => catalog.refetch()} /> : <>
      {catalog.data.items.map(material => {
        const selected = picked.find(row => row.material.id === material.id);
        const amount = available(material);
        const name = material.name;
        const add = () => {
          if (!onChange) return;
          if (!selected) onChange([...picked, { material, quantity: String(Math.min(1, Number(amount))) }]);
          else onChange(picked.map(row => row === selected
            ? { ...row, quantity: String(Math.min(Number(amount), (Math.round(Number(row.quantity) * 1000) + 1000) / 1000)) }
            : row));
        };
        return <div className="bm-row" key={material.id}>
          <div><strong>{name}</strong><small>{t("booking.stock.balance", {
            amount: stockAmount(amount, language), unit: t(`stock.unit.${material.unit}`),
          })}</small></div>
          {onChange && <button type="button" className="bm-icon" aria-label={t("booking.stock.add", { name })}
            disabled={disabled || Number(amount) <= Number(selected?.quantity || 0) || (!selected && picked.length >= 50)}
            onClick={add}><Plus size={18} aria-hidden /></button>}
        </div>;
      })}
      {!catalog.data.items.length && <p role="status" className="bk-empty">{t("stock.noAvailable")}</p>}
      {picked.length >= 50 && <small role="status">{t("booking.stock.limit")}</small>}
      <CursorButtons cursors={cursors} next={catalog.data.next ?? null}
        previousPage={() => setCursors(current => current.slice(0, -1))} nextPage={next => setCursors(current => [...current, next])} />
    </>}
  </>;
}

export function MaterialQuantities({ picked, disabled, onChange, review = false }: Selection & { review?: boolean }) {
  const { t, language } = useI18n();
  return picked.map(entry => {
    const { material, quantity, confirmedLot } = entry;
    const { name, id } = material;
    const unit = t(`stock.unit.${material.unit}`);
    const amount = confirmedLot?.quantity ?? available(material);
    const short = Number(quantity) > Number(amount);
    const update = (next: string) => onChange?.(picked.map(row => row === entry ? { ...row, quantity: next } : row));
    const adjust = (by: number) => {
      const next = (Math.round(Number(quantity) * 1000) + by * 1000) / 1000;
      if (next <= 0) onChange?.(picked.filter(row => row !== entry));
      else update(String(Math.min(next, by > 0 ? Number(amount) : next)));
    };
    return <div className="bm-row" key={id}>
      <div><strong>{name}</strong>
        {short ? <small role="alert" className="bm-short">{t("booking.stock.short", { amount: stockAmount(amount, language), unit })}</small>
          : <small>{review ? t("booking.stock.balance", { amount: stockAmount(amount, language), unit }) : unit}</small>}
      </div>
      {onChange ? <div className="bm-actions">
        <button type="button" className="bm-icon" aria-label={t("booking.stock.minus", { name })} disabled={disabled || !Number(quantity)}
          onClick={() => adjust(-1)}><Minus size={18} aria-hidden /></button>
        <input type="number" aria-label={`${name} · ${unit}`} inputMode={quantityStep(material.unit) === "1" ? "numeric" : "decimal"}
          value={quantity} required={review} min={quantityStep(material.unit)} step={quantityStep(material.unit)}
          max={review ? amount : undefined} disabled={disabled} onChange={event => update(event.target.value)} />
        <button type="button" className="bm-icon" aria-label={t("booking.stock.plus", { name })}
          disabled={disabled || Number(quantity) >= Number(amount)} onClick={() => adjust(1)}><Plus size={18} aria-hidden /></button>
        <button type="button" className="bm-icon" aria-label={t("booking.stock.remove", { name })}
          disabled={disabled} onClick={() => onChange(picked.filter(row => row !== entry))}><Trash2 size={18} aria-hidden /></button>
      </div> : <strong>{quantity && stockAmount(quantity, language)}</strong>}
    </div>;
  });
}

export function BookingMaterials({ business, branch, branchName, appointment, selectedPatient, catalog = true,
  kit, notice, actions, history, ...selection }: Selection & {
  business: number; branch: number; branchName: string; appointment?: number; selectedPatient?: boolean;
  catalog?: boolean; kit?: ReactNode; notice?: ReactNode; actions?: ReactNode; history?: ReactNode;
}) {
  const { t } = useI18n();
  const [collapsed, setCollapsed] = useState(false);
  const controls = useId();
  const hasItems = selection.picked.length > 0;
  const canCollapse = hasItems && catalog;
  return <div className="booking-materials">
    <div className="bk-dual bm-grid" data-selected={hasItems}>
      <section>
        <div className="bm-head"><h3>{t("stock.materials")}</h3>
          {canCollapse && <button type="button" className="bm-icon bm-toggle" aria-controls={controls} aria-expanded={!collapsed}
            aria-label={t(collapsed ? "booking.stock.expand" : "booking.stock.collapse")} onClick={() => setCollapsed(!collapsed)}>
            {collapsed ? <ChevronDown aria-hidden size={18} /> : <ChevronUp aria-hidden size={18} />}
          </button>}
        </div>
        {branchName && <small>{t("booking.stock.warehouse", { branch: branchName })}</small>}
        <div id={controls} className="bm-catalog" data-collapsed={canCollapse && collapsed}>
          {kit}
          {catalog && <StockCatalog business={business} branch={branch} appointment={appointment} {...selection} />}
        </div>
      </section>
      <section>
        <div className="bm-head"><h3>{t(selectedPatient && hasItems ? "booking.stock.prepared" : "booking.stock.picked")}</h3></div>
        {notice}
        {hasItems ? <MaterialQuantities {...selection} /> : !notice && <p className="bk-empty">{t("booking.stock.pickHint")}</p>}
        {hasItems && !appointment && selection.onChange && <small>{t("booking.stock.draft")}</small>}
        {actions}
      </section>
    </div>
    <section className="bm-history">
      <div className="bm-head"><h3>{t("booking.stock.history")}</h3></div>
      {history ?? <p className="bk-empty">{t("booking.stock.empty")}</p>}
    </section>
  </div>;
}
